/**
 * Catalogue gateway for My Gaia Star: a Cloudflare Worker (free tier is plenty).
 *
 * Why it exists: ESA's Gaia archive (Gaia DR4, public since 2 Dec 2026) sends
 * no CORS headers, so a browser cannot query it. This is the small server-side
 * hop that docs/BACKEND.md describes: it speaks the site's v1 contract
 * (src/api/contract.ts) and owns every query, so the browser never sends ADQL
 * and cannot ask for a big one.
 *
 *   POST /v1/cone                  { ra, dec, depth }  →  { stars: [...] }     never cached
 *   GET  /v1/stars/<source_id>                         →  { star: {...}|null } cached 1 year
 *   GET  /v1/literature/<source_id>                    →  { known, ... }       cached 1 day
 *   GET  /v1/epoch-astrometry/<source_id>              →  VOTable (BINARY2) | 404, cached 1 year
 *   GET  /v1/epoch-image/<source_id>                   →  VOTable (BINARY2), the raw pixel windows, ~1 MB | 404, cached 1 year
 *
 * (`/epoch-astrometry/<id>` without `/v1` still works, for builds that set
 * VITE_DR4_PROXY.)
 *
 * Privacy: cone requests carry the visitor's zenith. They are answered with
 * `Cache-Control: no-store`, and this Worker never logs request bodies.
 * Cloudflare's own logs: leave Workers Logs and Logpush off for this Worker.
 *
 * Deploy:  cd proxy && npx wrangler deploy     (settings in proxy/wrangler.toml)
 * Then build the site with VITE_API_BASE=https://my-gaia-star-dr4.<you>.workers.dev
 */
const TAP = 'https://gea.esac.esa.int/tap-server/tap/sync';
const DATALINK = 'https://gea.esac.esa.int/data-server/data';
const SIMBAD = ['https://simbad.cds.unistra.fr/simbad/sim-tap/sync', 'https://simbad.harvard.edu/simbad/sim-tap/sync'];
const USER_AGENT = 'my-gaia-star-gateway (+https://github.com/marcel-bernet/my-gaia-star)';

const MAX_STARS = 400;
const YEAR = 365 * 86400;
const DAY = 86400;
const SOURCE_ID = /^\d{1,19}$/;
const PRODUCTS = { 'epoch-astrometry': 'EPOCH_ASTROMETRY', 'epoch-image': 'EPOCH_IMAGE' };

/** What each depth means. The client never sends a radius or a magnitude. */
export const DEPTHS = {
  all: { radius: 400 / 3600, maxMag: null },
  faint: { radius: 0.3, maxMag: 19 },
  // Bright stars are sparse, so the radius is grown until about MAX_STARS are in it.
  bright: { radius: 0.25, maxMag: 13, grow: { want: MAX_STARS, maxRadius: 1.5 } },
};

const COLUMNS = 'source_id,ra,dec,phot_g_mean_mag,bp_rp,parallax,parallax_error,pmra,pmdec,radial_velocity,teff';

// ---- Small helpers --------------------------------------------------------------

class Unavailable extends Error {}

/** One CSV line → cells (TAP quotes text that needs it). */
function csvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"'; // an escaped quote
        i++;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/** CSV with a header → array of {column: text}. Text is kept: 19-digit ids must not become numbers. */
export function parseCsv(text) {
  const [header, ...rows] = text.split(/\r?\n/).filter(l => l.trim() !== '');
  if (!header || header.startsWith('<')) throw new Unavailable('not a CSV answer');
  const names = csvLine(header).map(s => s.trim());
  return rows.map(l => Object.fromEntries(csvLine(l).map((v, i) => [names[i], v])));
}

const num = v => {
  if (v === undefined || v === null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** A TAP row → the contract's Star, or null if it lacks what the site needs. */
export function toStar(r) {
  const ra = num(r.ra);
  const dec = num(r.dec);
  const g = num(r.phot_g_mean_mag);
  if (!SOURCE_ID.test(r.source_id ?? '') || ra === null || dec === null || g === null) return null;
  return {
    id: r.source_id,
    ra: ((ra % 360) + 360) % 360,
    dec,
    g,
    bpRp: num(r.bp_rp),
    plx: num(r.parallax),
    plxErr: num(r.parallax_error),
    pmRa: num(r.pmra),
    pmDec: num(r.pmdec),
    rv: num(r.radial_velocity),
    teff: num(r.teff),
  };
}

/**
 * Runs one ADQL query on ESA's TAP. ADQL has no bound parameters, so every
 * value interpolated into a query is built by the callers below from a number
 * we just validated (toFixed) or an id matched against SOURCE_ID: nothing
 * from a request is ever pasted in as text.
 */
async function tap(adql) {
  const res = await fetch(TAP, {
    method: 'POST',
    headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: adql }),
    signal: AbortSignal.timeout(25_000),
  }).catch(e => {
    throw new Unavailable(String(e));
  });
  const body = await res.text();
  if (!res.ok) throw new Unavailable(`ESA TAP: HTTP ${res.status}`);
  return parseCsv(body);
}

// ---- Operations ---------------------------------------------------------------------

export function coneQuery(ra, dec, radius, maxMag) {
  const c = `CIRCLE('ICRS',${ra.toFixed(6)},${dec.toFixed(6)},${radius.toFixed(6)})`;
  const where = [`1=CONTAINS(POINT('ICRS',ra,dec),${c})`];
  if (maxMag !== null) where.push(`phot_g_mean_mag<${maxMag}`);
  return (
    `SELECT TOP ${MAX_STARS} ${COLUMNS},DISTANCE(POINT('ICRS',ra,dec),POINT('ICRS',${ra.toFixed(6)},${dec.toFixed(6)})) AS d ` +
    `FROM gaiadr4.gaia_source WHERE ${where.join(' AND ')} ORDER BY d`
  );
}

/** The radius that should hold `want` stars, given `got` in a probe of radius `r`. */
export function radiusFor(r, got, want, max) {
  if (got >= want) return r;
  return Math.min(max, r * Math.sqrt(want / Math.max(got, 1)) * 1.15);
}

async function cone(ra, dec, depth) {
  const spec = DEPTHS[depth];
  let rows = await tap(coneQuery(ra, dec, spec.radius, spec.maxMag));
  if (spec.grow) {
    const r = radiusFor(spec.radius, rows.length, spec.grow.want, spec.grow.maxRadius);
    if (r > spec.radius) rows = await tap(coneQuery(ra, dec, r, spec.maxMag));
  }
  return rows.map(toStar).filter(Boolean);
}

async function starById(id) {
  const rows = await tap(`SELECT ${COLUMNS} FROM gaiadr4.gaia_source WHERE source_id=${id}`);
  return rows.map(toStar).find(s => s && s.id === id) ?? null;
}

/**
 * SIMBAD indexes Gaia stars by DR3 (and, in time, DR4) identifier. Most DR4
 * source_ids are DR3 ones too; for the rest, DR4's own cross-match table gives
 * the DR3 id. Both are asked for.
 */
async function literature(id) {
  const ids = new Set([id]);
  try {
    const rows = await tap(`SELECT dr3_source_id FROM gaiadr4.dr3_neighbourhood WHERE source_id=${id} AND probable_match='true'`);
    for (const r of rows) if (SOURCE_ID.test(r.dr3_source_id ?? '')) ids.add(r.dr3_source_id);
  } catch {
    // No cross-match: the id itself is still tried.
  }
  const names = [...ids].flatMap(i => [`'Gaia DR3 ${i}'`, `'Gaia DR4 ${i}'`]);
  const adql =
    'SELECT b.main_id, b.nbref, b.otype FROM basic AS b JOIN ident AS i ON i.oidref = b.oid ' +
    `WHERE i.id IN (${names.join(',')}) ORDER BY nbref DESC`;
  let lastError;
  for (const url of SIMBAD) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'User-Agent': USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ REQUEST: 'doQuery', LANG: 'ADQL', FORMAT: 'csv', QUERY: adql }),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) throw new Unavailable(`SIMBAD: HTTP ${res.status}`);
      const [row] = parseCsv(await res.text());
      if (!row) return { known: false };
      return {
        known: true,
        name: row.main_id.replace(/\s+/g, ' ').trim().slice(0, 200),
        papers: Number(row.nbref) || 0,
        type: row.otype ? row.otype.slice(0, 40) : null,
      };
    } catch (e) {
      lastError = e;
    }
  }
  throw new Unavailable(String(lastError));
}

/**
 * ESA's DataLink is flaky in release week: a request often dies after ~10 s
 * and the identical retry succeeds in ~40 s. So: up to 3 tries inside one
 * overall budget (the site waits 110 s), retrying only on network errors and
 * 5xx. "No data" is an answer, not an error.
 */
const DATALINK_TRIES = 3;
const DATALINK_BUDGET_MS = 100_000;

async function datalink(product, id) {
  const params = new URLSearchParams({ RETRIEVAL_TYPE: product, ID: id, RELEASE: 'Gaia DR4', FORMAT: 'votable' });
  const deadline = Date.now() + DATALINK_BUDGET_MS;
  let lastError = new Unavailable('DataLink down');
  for (let attempt = 1; attempt <= DATALINK_TRIES; attempt++) {
    const left = deadline - Date.now();
    if (left < 5_000) break;
    try {
      const upstream = await fetch(`${DATALINK}?${params}`, {
        headers: { 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(Math.min(left, 75_000)),
      });
      const body = await upstream.text();
      // DataLink answers "no data" with an empty table (or an error page): that is a 404.
      if (!upstream.ok && upstream.status >= 500 && !body.includes('No data')) throw new Unavailable('DataLink down');
      return !upstream.ok || !body.includes('<STREAM') ? null : body;
    } catch (e) {
      lastError = e instanceof Unavailable ? e : new Unavailable(String(e));
      if (attempt < DATALINK_TRIES) await new Promise(r => setTimeout(r, 500));
    }
  }
  throw lastError;
}

/** Validates a cone request body; returns null if anything is off. Unknown fields are refused. */
export function parseConeBody(text) {
  let b;
  try {
    b = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return null;
  if (Object.keys(b).some(k => !['ra', 'dec', 'depth'].includes(k))) return null;
  const { ra, dec, depth } = b;
  if (typeof ra !== 'number' || typeof dec !== 'number' || !Number.isFinite(ra) || !Number.isFinite(dec)) return null;
  if (ra < 0 || ra >= 360 || dec < -90 || dec > 90) return null;
  if (typeof depth !== 'string' || !Object.hasOwn(DEPTHS, depth)) return null;
  return { ra, dec, depth };
}

// ---- HTTP ---------------------------------------------------------------------------

const json = (data, status, headers) =>
  new Response(JSON.stringify(data), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

const cacheFor = seconds => `public, max-age=${seconds}`;

export default {
  async fetch(request, env, ctx) {
    const origin = env.ALLOWED_ORIGIN || '*';
    const base = {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'",
    };
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          ...base,
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      });
    }
    const url = new URL(request.url);
    // Accept the versioned path, and the old unversioned one for the epoch proxy.
    const path = url.pathname.replace(/^\/v1(?=\/)/, '');

    try {
      if (path === '/cone') {
        if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: base });
        if (!/^application\/json\b/.test(request.headers.get('Content-Type') ?? ''))
          return new Response('Expected JSON', { status: 415, headers: base });
        const text = await request.text();
        const req = text.length <= 1024 ? parseConeBody(text) : null;
        if (!req) return new Response('Bad request', { status: 400, headers: base });
        return json({ stars: await cone(req.ra, req.dec, req.depth) }, 200, { ...base, 'Cache-Control': 'no-store' });
      }

      if (request.method !== 'GET') return new Response('Method not allowed', { status: 405, headers: base });
      const m = path.match(/^\/([a-z-]+)\/(\d{1,19})$/);
      if (!m) return new Response('Not found', { status: 404, headers: base });
      const [, kind, id] = m;

      const cacheable = async (seconds, produce) => {
        const cache = caches.default;
        // The cache key never includes the caller: one entry per star and kind.
        const key = new Request(`${url.origin}/v1/${kind}/${id}`);
        let res = await cache.match(key);
        if (!res) {
          res = await produce();
          if (res.status === 200 || res.status === 404) {
            res.headers.set('Cache-Control', cacheFor(res.status === 404 ? Math.min(seconds, DAY) : seconds));
            ctx.waitUntil(cache.put(key, res.clone()));
          }
        }
        const out = new Response(res.body, res);
        for (const [k, v] of Object.entries(base)) out.headers.set(k, v);
        return out;
      };

      if (kind === 'stars') {
        return await cacheable(YEAR, async () => {
          const star = await starById(id);
          return json({ star }, star ? 200 : 404, {});
        });
      }
      if (kind === 'literature') {
        return await cacheable(DAY, async () => json(await literature(id), 200, {}));
      }
      if (PRODUCTS[kind]) {
        return await cacheable(YEAR, async () => {
          const body = await datalink(PRODUCTS[kind], id);
          return body === null
            ? new Response('No DR4 epoch data for this source', { status: 404, headers: { 'Content-Type': 'text/plain' } })
            : new Response(body, { status: 200, headers: { 'Content-Type': 'application/x-votable+xml' } });
        });
      }
      return new Response('Not found', { status: 404, headers: base });
    } catch (e) {
      if (!(e instanceof Unavailable)) console.error('gateway error', e instanceof Error ? e.name : 'unknown');
      // No detail to the client: a status and a short message.
      return new Response('Gaia archive unavailable', { status: 503, headers: { ...base, 'Retry-After': '60' } });
    }
  },
};
