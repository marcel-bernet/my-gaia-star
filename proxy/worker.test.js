import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker, { coneQuery, parseConeBody, parseCsv, radiusFor, toStar } from './worker.js';

const HEADER = 'source_id,ra,dec,phot_g_mean_mag,bp_rp,parallax,parallax_error,pmra,pmdec,radial_velocity,teff,d';
const row = (id, g = '15.5', rv = '') => `${id},45.1,0.2,${g},0.9,1.5,0.02,3,-4,${rv},5800,0.01`;
const csv = (...rows) => [HEADER, ...rows].join('\n');

const ctx = { waitUntil: () => {} };
const env = { ALLOWED_ORIGIN: 'https://site.example' };

/** Calls the Worker; `upstream` answers each outgoing request and records it. */
function setup(upstream) {
  const calls = [];
  vi.stubGlobal('fetch', async (url, init) => {
    const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : undefined;
    calls.push({ url: String(url), body });
    return upstream(String(url), body);
  });
  const store = new Map();
  vi.stubGlobal('caches', {
    default: {
      match: async req => store.get(req.url)?.clone(),
      put: async (req, res) => void store.set(req.url, res),
    },
  });
  const call = (path, init) => worker.fetch(new Request(`https://gw.example${path}`, init), env, ctx);
  return { calls, call };
}

const post = (body, type = 'application/json') => ({
  method: 'POST',
  headers: { 'Content-Type': type },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

afterEach(() => vi.unstubAllGlobals());

describe('parsing', () => {
  it('keeps 19-digit ids exact', () => {
    const [r] = parseCsv(csv(row('5188146598932119680')));
    expect(r.source_id).toBe('5188146598932119680');
    expect(toStar(r)).toMatchObject({ id: '5188146598932119680', g: 15.5, rv: null, plx: 1.5, teff: 5800 });
  });

  it('drops rows the site cannot draw, and reads quoted text', () => {
    expect(toStar({ source_id: '1', ra: '1', dec: '1', phot_g_mean_mag: '' })).toBeNull();
    expect(parseCsv('a,b\n"x, y",2')[0]).toEqual({ a: 'x, y', b: '2' });
  });

  it('treats an HTML or VOTable error page as unavailable, not as no stars', () => {
    expect(() => parseCsv('<VOTABLE version="1.2">')).toThrow();
  });

  it('accepts only well-formed cone requests', () => {
    expect(parseConeBody('{"ra":10,"dec":-5,"depth":"faint"}')).toEqual({ ra: 10, dec: -5, depth: 'faint' });
    for (const bad of [
      'nope',
      '[]',
      '{"ra":360,"dec":0,"depth":"all"}',
      '{"ra":1,"dec":91,"depth":"all"}',
      '{"ra":"1","dec":0,"depth":"all"}',
      '{"ra":1,"dec":0,"depth":"naked-eye"}',
      '{"ra":1,"dec":0,"depth":"toString"}',
      '{"ra":1,"dec":0,"depth":"all","radius":99}',
    ])
      expect(parseConeBody(bad), bad).toBeNull();
  });

  it('builds the cone query from numbers only, capped at 400 rows', () => {
    const q = coneQuery(45, -0.5, 0.3, 19);
    expect(q).toContain('TOP 400');
    expect(q).toContain("CIRCLE('ICRS',45.000000,-0.500000,0.300000)");
    expect(q).toContain('phot_g_mean_mag<19');
    expect(coneQuery(45, 0, 0.1, null)).not.toContain('phot_g_mean_mag<');
  });

  it('grows the radius for sparse bright cones, up to a limit', () => {
    expect(radiusFor(0.25, 400, 400, 1.5)).toBe(0.25);
    expect(radiusFor(0.25, 25, 400, 1.5)).toBeGreaterThan(0.25);
    expect(radiusFor(0.25, 0, 400, 1.5)).toBe(1.5);
  });
});

describe('POST /v1/cone', () => {
  it('answers with stars, never cached, with CORS for the site only', async () => {
    const { call } = setup(() => new Response(csv(row('1'), row('2')), { status: 200 }));
    const res = await call('/v1/cone', post({ ra: 45, dec: 0, depth: 'faint' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://site.example');
    expect((await res.json()).stars.map(s => s.id)).toEqual(['1', '2']);
  });

  it('asks again with a wider cone when a bright probe finds few stars', async () => {
    const { calls, call } = setup(() => new Response(csv(row('1', '9')), { status: 200 }));
    await call('/v1/cone', post({ ra: 45, dec: 0, depth: 'bright' }));
    expect(calls).toHaveLength(2);
    expect(calls[1].body.QUERY).toContain('1.5');
  });

  it('refuses bad requests without calling ESA', async () => {
    const { calls, call } = setup(() => new Response(''));
    expect((await call('/v1/cone', post('{"ra":1}'))).status).toBe(400);
    expect((await call('/v1/cone', post({ ra: 1, dec: 1, depth: 'all' }, 'text/plain'))).status).toBe(415);
    expect((await call('/v1/cone', post('x'.repeat(2000)))).status).toBe(400);
    expect((await call('/v1/cone')).status).toBe(405);
    expect(calls).toHaveLength(0);
  });

  it('says only "unavailable" when ESA fails, with no detail', async () => {
    const { call } = setup(() => new Response('SELECT secret FROM somewhere', { status: 500 }));
    const res = await call('/v1/cone', post({ ra: 1, dec: 1, depth: 'all' }));
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('Gaia archive unavailable');
  });
});

describe('GET endpoints', () => {
  it('returns a star, cached for a year, and fetches it from ESA once', async () => {
    const { calls, call } = setup(() => new Response(csv(row('4295806720')), { status: 200 }));
    const a = await call('/v1/stars/4295806720');
    expect((await a.json()).star.id).toBe('4295806720');
    expect(a.headers.get('Cache-Control')).toBe('public, max-age=31536000');
    await call('/v1/stars/4295806720');
    expect(calls).toHaveLength(1);
  });

  it('answers 404 with a null star when DR4 has no such source', async () => {
    const { call } = setup(() => new Response(HEADER, { status: 200 }));
    const res = await call('/v1/stars/42');
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ star: null });
  });

  it('only accepts digit ids', async () => {
    const { calls, call } = setup(() => new Response(''));
    for (const p of ['/v1/stars/1;DROP', '/v1/stars/12345678901234567890', '/v1/stars/', '/v1/nothing/1'])
      expect((await call(p)).status, p).toBe(404);
    expect(calls).toHaveLength(0);
  });

  it('looks the star up in SIMBAD under its DR3 id as well as its own', async () => {
    const { calls, call } = setup(url =>
      url.includes('gea.esac')
        ? new Response('dr3_source_id\n111', { status: 200 })
        : new Response('main_id,nbref,otype\n"HD  1",77,"SB?"', { status: 200 }),
    );
    const res = await call('/v1/literature/222');
    expect(await res.json()).toEqual({ known: true, name: 'HD 1', papers: 77, type: 'SB?' });
    const adql = calls.at(-1).body.QUERY;
    for (const id of ["'Gaia DR3 111'", "'Gaia DR3 222'", "'Gaia DR4 222'"]) expect(adql).toContain(id);
  });

  it('says "not known" when SIMBAD has nothing, and survives a missing cross-match', async () => {
    const { call } = setup(url =>
      url.includes('gea.esac') ? new Response('boom', { status: 500 }) : new Response('main_id,nbref,otype', { status: 200 }),
    );
    expect(await (await call('/v1/literature/222')).json()).toEqual({ known: false });
  });

  it('answers 503, not an unhandled error, when an upstream fails in a GET', async () => {
    const { call } = setup(() => new Response('boom', { status: 500 }));
    for (const p of ['/v1/stars/1', '/v1/literature/1', '/v1/epoch-astrometry/1']) {
      const res = await call(p);
      expect(res.status, p).toBe(503);
      expect(await res.text()).toBe('Gaia archive unavailable');
    }
  });

  it('retries ESA DataLink after a failed attempt, and gives up after three', async () => {
    let n = 0;
    const flaky = setup(() => {
      if (++n < 2) throw new TypeError('connection closed');
      return new Response('<VOTABLE><STREAM>AAAA</STREAM>', { status: 200 });
    });
    expect((await flaky.call('/v1/epoch-astrometry/9')).status).toBe(200);
    expect(flaky.calls).toHaveLength(2);

    const down = setup(() => new Response('boom', { status: 500 }));
    expect((await down.call('/v1/epoch-astrometry/10')).status).toBe(503);
    expect(down.calls).toHaveLength(3);
  });

  it('serves the raw pixels (EPOCH_IMAGE) the same way', async () => {
    const { calls, call } = setup(() => new Response('<VOTABLE><STREAM>AAAA</STREAM>', { status: 200 }));
    const res = await call('/v1/epoch-image/12');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=31536000');
    expect(calls[0].url).toContain('RETRIEVAL_TYPE=EPOCH_IMAGE');
  });

  it('does not retry a clear "no data" answer', async () => {
    const { calls, call } = setup(() => new Response('<VOTABLE></VOTABLE>', { status: 200 }));
    expect((await call('/v1/epoch-astrometry/11')).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it('passes epoch astrometry through as a VOTable, and maps "no data" to 404', async () => {
    const { calls, call } = setup((url, body) => {
      expect(body).toBeUndefined();
      return new Response(
        url.includes('ID=7&') || url.endsWith('ID=7') ? '<VOTABLE><STREAM>AAAA</STREAM>' : '<VOTABLE></VOTABLE>',
        {
          status: 200,
        },
      );
    });
    const ok = await call('/v1/epoch-astrometry/7');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Content-Type')).toBe('application/x-votable+xml');
    expect(calls[0].url).toContain('RETRIEVAL_TYPE=EPOCH_ASTROMETRY');
    expect(calls[0].url).toContain('RELEASE=Gaia+DR4');
    expect((await call('/v1/epoch-astrometry/8')).status).toBe(404);
    expect((await call('/epoch-astrometry/7')).status).toBe(200); // unversioned path still works
  });
});

describe('CORS preflight', () => {
  beforeEach(() => setup(() => new Response('')));
  it('allows POST and Content-Type, caches the preflight, never credentials', async () => {
    const res = await worker.fetch(new Request('https://gw.example/v1/cone', { method: 'OPTIONS' }), env, ctx);
    expect(res.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(res.headers.get('Access-Control-Allow-Headers')).toBe('Content-Type');
    expect(res.headers.get('Access-Control-Max-Age')).toBe('86400');
    expect(res.headers.get('Access-Control-Allow-Credentials')).toBeNull();
  });
});
