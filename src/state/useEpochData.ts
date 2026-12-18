/**
 * A star's own DR4 data: the passes (epoch astrometry) and the raw pixels.
 * ESA's archive needs 30 s or more for each, so nothing is fetched until
 * `load()` is called (or, with `auto`, a few seconds after the star is
 * selected, unless the visitor moves on first), and then both are asked for
 * at once. Everything that
 * has arrived is kept for the session, and every user of this hook (the DR4
 * section, the observation record) sees it as soon as it lands.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  dr4Connected,
  dr4IsOut,
  epochAstrometryFor,
  epochAstrometryIfLoaded,
  epochImageFor,
  epochImageIfLoaded,
  onEpochLoaded,
  type Dr4Result,
} from '../dr4/source';
import type { PixelTransit } from '../dr4/pixels';
import { DR4_AUTO_LOAD_MS } from '../config';
import type { Star } from '../sky/gaia';

export interface EpochData {
  status: Dr4Result | null;
  /** The pixel windows by pass: undefined = not loaded, null = ESA has none. */
  pixels: Map<string, PixelTransit> | null | undefined;
  /** True when this build can fetch (the visitor then asks with `load`). */
  needsClick: boolean;
  fetching: boolean;
  pixFetching: boolean;
  pixError: boolean;
  /** When the current request started (ms), for the progress bars. */
  since: number;
  /** Both products at once. */
  load: () => void;
  /** Only the pixels (after they failed). */
  loadPixels: () => void;
  cancel: () => void;
}

export function useEpochData(star: Star, { auto = false }: { auto?: boolean } = {}): EpochData {
  const needsClick = dr4IsOut() && dr4Connected();
  const [status, setStatus] = useState<Dr4Result | null>(null);
  const [pixels, setPixels] = useState<Map<string, PixelTransit> | null | undefined>(undefined);
  const [fetching, setFetching] = useState(false);
  const [pixFetching, setPixFetching] = useState(false);
  const [pixError, setPixError] = useState(false);
  const [since, setSince] = useState(0);
  const ctl = useRef<AbortController | null>(null);

  // A new star: forget the last one's state and show whatever is already loaded.
  useEffect(() => {
    setFetching(false);
    setPixFetching(false);
    setPixError(false);
    setStatus(needsClick ? (epochAstrometryIfLoaded(star.id) ?? null) : null);
    setPixels(epochImageIfLoaded(star.id));
    if (!needsClick) {
      const c = new AbortController();
      epochAstrometryFor(star, c.signal).then(setStatus, () => {});
      return () => c.abort();
    }
    return () => ctl.current?.abort();
  }, [star, needsClick]);

  // Something loaded elsewhere (the record dialog, say): show it here too.
  useEffect(
    () =>
      onEpochLoaded(() => {
        const a = epochAstrometryIfLoaded(star.id);
        if (a) setStatus(a);
        const p = epochImageIfLoaded(star.id);
        if (p !== undefined) setPixels(p);
      }),
    [star.id],
  );

  const loadPixels = useCallback(() => {
    const c = ctl.current && !ctl.current.signal.aborted ? ctl.current : new AbortController();
    ctl.current = c;
    setPixError(false);
    setPixFetching(true);
    epochImageFor(star.id, c.signal).then(
      d => {
        if (c.signal.aborted) return;
        setPixels(d);
        setPixFetching(false);
      },
      e => {
        if (c.signal.aborted) return;
        console.warn(e);
        setPixError(true);
        setPixFetching(false);
      },
    );
  }, [star.id]);

  const load = useCallback(() => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setSince(Date.now());
    setStatus(null);
    setFetching(true);
    epochAstrometryFor(star, c.signal).then(
      r => {
        if (c.signal.aborted) return;
        setStatus(r);
        setFetching(false);
      },
      () => {}, // cancelled
    );
    loadPixels(); // the same click: both downloads run side by side
  }, [star, loadPixels]);

  const cancel = useCallback(() => {
    ctl.current?.abort();
    setFetching(false);
    setPixFetching(false);
  }, []);

  // With `auto`: a few seconds after this star is shown, start loading what is not loaded yet.
  // Picking another star first cancels it, so flicking through stars costs ESA nothing.
  const latest = useRef({ load, loadPixels });
  useEffect(() => {
    latest.current = { load, loadPixels };
  });
  useEffect(() => {
    if (!auto || !needsClick) return;
    const timer = setTimeout(() => {
      if (!epochAstrometryIfLoaded(star.id)) latest.current.load();
      else if (epochImageIfLoaded(star.id) === undefined) latest.current.loadPixels();
    }, DR4_AUTO_LOAD_MS);
    return () => clearTimeout(timer);
  }, [auto, needsClick, star.id]);

  return { status, pixels, needsClick, fetching, pixFetching, pixError, since, load, loadPixels, cancel };
}
