/**
 * Where a star's DR4 epoch data comes from: ESA's archive, through our gateway
 * (VITE_API_BASE) or the epoch proxy (VITE_DR4_PROXY), because ESA sends no
 * CORS headers and a browser cannot call it directly. Only the star's own
 * measurements are ever shown: no stand-in, example or schematic data.
 * See docs/DATA_ACCESS.md and proxy/.
 */
import { apiEnabled, apiEpochAstrometry, apiEpochImage } from '../api/client';
import { DR4_PROXY as PROXY, DR4_RELEASE } from '../config';
import { abortable, oncePerKey } from '../lib/cache';
import type { Star } from '../sky/gaia';
import { fromVotable, type EpochAstrometry } from './epoch';
import { fromImageVotable, type PixelTransit } from './pixels';

/** True when this build can fetch a star's own DR4 data (our gateway or the epoch proxy). */
export const dr4Connected = () => Boolean(PROXY) || apiEnabled();
export const dr4IsOut = (now = new Date()) => now >= DR4_RELEASE;
export const daysToDr4 = (now = new Date()) => Math.max(0, Math.ceil((DR4_RELEASE.getTime() - now.getTime()) / 86400e3));
/** True for the first 24 hours after the release. */
export const isReleaseDay = (now = new Date()) => dr4IsOut(now) && now.getTime() - DR4_RELEASE.getTime() < 86400e3;

export type Dr4Result =
  { kind: 'live'; data: EpochAstrometry } | { kind: 'none'; reason: 'not-yet' | 'no-proxy' | 'not-found' | 'error' };

/**
 * This star's own DR4 epoch astrometry, when it can be had. DR4 keeps most
 * DR3 source_ids; for the rest, the proxy is expected to resolve them through
 * DR4's DR3 cross-match table and answer 404 if there is no match.
 */
export async function epochAstrometryFor(star: Pick<Star, 'id'>, signal?: AbortSignal): Promise<Dr4Result> {
  if (!dr4IsOut()) return { kind: 'none', reason: 'not-yet' };
  if (!PROXY && !apiEnabled()) return { kind: 'none', reason: 'no-proxy' };
  try {
    const data = await abortable(fetchLive(star.id), signal);
    return data ? { kind: 'live', data } : { kind: 'none', reason: 'not-found' };
  } catch (e) {
    if (signal?.aborted) throw e;
    console.warn(e);
    return { kind: 'none', reason: 'error' };
  }
}

/** Stars whose epoch data has already arrived this session (null: DR4 has none). */
const loaded = new Map<string, EpochAstrometry | null>();

const listeners = new Set<() => void>();
/** Called whenever any epoch product finishes loading, so every part of the page can show it. */
export function onEpochLoaded(fn: () => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
const announce = () => listeners.forEach(fn => fn());

/**
 * The star's epoch astrometry if it has already been fetched, else undefined.
 * Never starts a fetch: ESA's archive needs 30 s or more per star, so the page
 * asks for it only when the visitor does (the button in Dr4Section).
 */
export function epochAstrometryIfLoaded(id: string): Dr4Result | undefined {
  const data = loaded.get(id);
  if (data === undefined) return undefined;
  return data ? { kind: 'live', data } : { kind: 'none', reason: 'not-found' };
}

/** One star's epoch astrometry from the proxy, fetched once; null if DR4 has none. */
const fetchLive = oncePerKey(async (id: string) => {
  const data = await download(id);
  loaded.set(id, data);
  announce();
  return data;
});

async function download(id: string): Promise<EpochAstrometry | null> {
  if (apiEnabled()) {
    const votable = await apiEpochAstrometry(id);
    return votable === null ? null : (fromVotable(votable)[0] ?? null);
  }
  const r = await fetch(`${PROXY!.replace(/\/$/, '')}/epoch-astrometry/${id}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`DR4 proxy: HTTP ${r.status}`);
  return fromVotable(await r.text())[0] ?? null;
}

// ---- The raw pixels (a second, heavier product: ~1 MB, 30 s or more) -----------------

const pixelsLoaded = new Map<string, Map<string, PixelTransit> | null>();

/** The star's pixel windows by transit id if already fetched (null: none exist), else undefined. */
export const epochImageIfLoaded = (id: string) => pixelsLoaded.get(id);

/** One star's pixel windows, fetched once; null if DR4 has none. Throws if the archive can't be reached. */
export const epochImageFor = (id: string, signal?: AbortSignal) => abortable(fetchPixels(id), signal);

const fetchPixels = oncePerKey(async (id: string) => {
  let xml: string | null;
  if (apiEnabled()) xml = await apiEpochImage(id);
  else if (PROXY) {
    const r = await fetch(`${PROXY.replace(/\/$/, '')}/epoch-image/${id}`);
    if (r.status === 404) xml = null;
    else if (!r.ok) throw new Error(`DR4 proxy: HTTP ${r.status}`);
    else xml = await r.text();
  } else xml = null;
  const data = xml === null ? null : fromImageVotable(xml);
  pixelsLoaded.set(id, data);
  announce();
  return data;
});
