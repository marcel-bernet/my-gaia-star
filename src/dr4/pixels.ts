/**
 * The raw pixels Gaia recorded on every pass over a star (DR4 `epoch_image`).
 *
 * On each pass, each CCD the star crosses sends down a small window of
 * samples around it: one from the Sky Mapper (SM, which first spots the star)
 * and nine from the astrometric field (AF1–AF9). ESA's VOTable has one row per
 * pass; the SM samples are in `sm_samples` and the nine AF windows follow each
 * other in `af19_samples`. `n_samp_al`/`n_samp_ac` (ten entries each: SM, then
 * AF1–AF9) say how many samples each window has along and across the scan, with
 * the across-scan index running fastest; a CCD the star missed has zero samples
 * and no window, and a window whose samples are missing from the end of the
 * array (listed, never sent) is left out. Values are electrons, bias removed.
 * Only 1-D windows (fainter stars) have a single across-scan sample.
 */
import { parseVotableRows } from './epoch';

export interface PixelWindow {
  /** 0 = Sky Mapper, 1–9 = astrometric-field CCDs AF1–AF9. */
  ccd: number;
  /** Samples along and across the scan. */
  nAl: number;
  nAc: number;
  /** One sample's size on the sky, milliarcseconds. */
  sizeAl: number;
  sizeAc: number;
  /** Electrons, at index `al * nAc + ac`. */
  samples: Float32Array;
}

export interface PixelTransit {
  /** The same id as the pass in the epoch astrometry. */
  id: string;
  /** Row of the focal plane the star crossed (1–7). */
  ccdRow: number;
  windows: PixelWindow[];
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Every window covers the same ~2121 mas across the scan (12 pixels of 176.8
 * mas). A 1-D window (fainter stars) has one sample across, whose size ESA
 * lists as 0: it is the whole span.
 */
export const AC_SPAN_MAS = 2121.4;

/** Epoch-image VOTable → the pixel windows of each pass, by transit id. */
export function fromImageVotable(xml: string): Map<string, PixelTransit> {
  const out = new Map<string, PixelTransit>();
  for (const r of parseVotableRows(xml)) {
    const sm = r.sm_samples as number[] | null;
    const af = r.af19_samples as number[] | null;
    const al = r.n_samp_al as number[] | null;
    const ac = r.n_samp_ac as number[] | null;
    const sizesAl = r.sample_size_al as number[] | null;
    const sizesAc = r.sample_size_ac as number[] | null;
    if (!sm || !af || !al || !ac || !sizesAl || !sizesAc || al.length !== ac.length) continue;

    const windows: PixelWindow[] = [];
    const next = { sm: 0, af: 0 };
    let usable = true;
    for (let ccd = 0; ccd < al.length; ccd++) {
      const n = al[ccd] * ac[ccd];
      // A CCD the star missed on this pass sends no window (zero samples, no sizes).
      if (n === 0) continue;
      const [from, source] = ccd === 0 ? [next.sm, sm] : [next.af, af];
      if (ccd === 0) next.sm += n;
      else next.af += n;
      // ESA sometimes lists a window (usually AF9) whose samples were never sent: the array just ends
      // early. The windows before it are intact (checked on real data), so keep those and stop here.
      if (from + n > source.length) {
        if (ccd === 0) usable = false;
        break;
      }
      const samples = source.slice(from, from + n);
      const sizeAl = num(sizesAl[ccd]);
      const sizeAc = num(sizesAc[ccd]);
      // Some passes carry no sample geometry at all: they cannot be drawn to scale, so they are left out.
      if (sizeAl === null || sizeAc === null) {
        usable = false;
        break;
      }
      windows.push({
        ccd,
        nAl: al[ccd],
        nAc: ac[ccd],
        sizeAl,
        sizeAc: sizeAc > 0 ? sizeAc : AC_SPAN_MAS / ac[ccd],
        samples: Float32Array.from(samples),
      });
    }
    if (!usable) continue;
    const id = String(r.transit_id);
    out.set(id, { id, ccdRow: Number(r.ccd_row), windows });
  }
  return out;
}

/**
 * Which pass to show the pixels of: of those whose pixels came down, the one
 * the astrometric solution used most CCDs of (the cleanest), the earliest on a
 * tie. `-1` when none has pixels. `passes` is `transitPoints(...)`.
 */
export function choosePass(passes: { id: string; nUsed: number }[], pixels: Map<string, PixelTransit> | null | undefined) {
  let best = -1;
  passes.forEach((p, i) => {
    if (!pixels?.has(p.id)) return;
    if (best < 0 || p.nUsed > passes[best].nUsed) best = i;
  });
  return best;
}
