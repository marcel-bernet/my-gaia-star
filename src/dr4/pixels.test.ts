import { describe, expect, it } from 'vitest';
import imageVotable from './fixtures/dr4-live-epoch-image.vot?raw';
import imageVotable1d from './fixtures/dr4-live-epoch-image-1d.vot?raw';
import imageVotableShort from './fixtures/dr4-live-epoch-image-short.vot?raw';
import { AC_SPAN_MAS, choosePass, fromImageVotable } from './pixels';

// The first three passes of Gaia DR4 5188146598932119680 (G = 12.9), from ESA's DataLink.
describe('DR4 epoch image (raw pixels)', () => {
  const passes = [...fromImageVotable(imageVotable).values()];

  it('has one set of windows per pass: the Sky Mapper and the AF CCDs it crossed', () => {
    expect(passes).toHaveLength(3);
    expect(passes[0].windows.map(w => w.ccd)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    // On the third pass the star missed the ninth CCD: no window, not an error.
    expect(passes[2].windows.map(w => w.ccd)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (const p of passes) {
      expect(p.ccdRow).toBeGreaterThanOrEqual(1);
      expect(p.ccdRow).toBeLessThanOrEqual(7);
    }
  });

  it('cuts the windows to the sizes ESA lists (2-D windows for a star this bright)', () => {
    const [sm, af1, af2, , , , , , , af9] = passes[0].windows;
    expect([sm.nAl, sm.nAc]).toEqual([40, 6]);
    expect([af1.nAl, af1.nAc]).toEqual([18, 6]);
    for (const w of [af2, af9]) expect([w.nAl, w.nAc]).toEqual([18, 12]);
    for (const w of passes[0].windows) expect(w.samples).toHaveLength(w.nAl * w.nAc);
    // Gaia's samples are 59 mas along the scan and 177 mas across it (the Sky Mapper's are twice as wide).
    expect(af2.sizeAl).toBeCloseTo(58.9, 0);
    expect(af2.sizeAc).toBeCloseTo(176.8, 0);
    expect(sm.sizeAl).toBeCloseTo(117.9, 0);
  });

  it('keeps the across-scan index fastest: the star sits in the middle of its window', () => {
    for (const p of passes) {
      const w = p.windows[1]; // AF1, 18 x 6
      let best = 0;
      w.samples.forEach((v, i) => {
        if (v > w.samples[best]) best = i;
      });
      const al = Math.floor(best / w.nAc);
      const ac = best % w.nAc;
      expect(al).toBeGreaterThan(3);
      expect(al).toBeLessThan(w.nAl - 4);
      expect(ac).toBeGreaterThan(0);
      expect(ac).toBeLessThan(w.nAc - 1);
      expect(w.samples[best]).toBeGreaterThan(1000); // a G = 12.9 star: thousands of electrons
    }
  });

  it('skips passes that lack window sizes rather than guessing', () => {
    expect(fromImageVotable(imageVotable.replace(/name="n_samp_al"/, 'name="x"')).size).toBe(0);
  });

  // Gaia DR4 144040081984729856 (G = 14.9): a fainter star, so 1-D windows and no across-scan sample sizes.
  it('reads the 1-D windows of a fainter star, spanning the same sky across the scan', () => {
    const passes1d = fromImageVotable(imageVotable1d);
    expect(passes1d.size).toBe(1); // the second pass has no sample geometry: left out, not guessed
    const [pass] = [...passes1d.values()];
    const [sm, af1, af2] = pass.windows;
    expect([sm.nAl, sm.nAc]).toEqual([20, 3]);
    expect([af1.nAl, af1.nAc]).toEqual([12, 1]);
    expect([af2.nAl, af2.nAc]).toEqual([18, 1]);
    for (const w of pass.windows) {
      expect(w.samples).toHaveLength(w.nAl * w.nAc);
      expect(w.sizeAc * w.nAc).toBeCloseTo(AC_SPAN_MAS, 0);
    }
  });

  it('shows the pixels of the cleanest pass that has them', () => {
    const pixels = fromImageVotable(imageVotable);
    const [a, b, c] = [...pixels.keys()];
    const passes = [
      { id: 'none', nUsed: 99 }, // no pixels for this one: never chosen
      { id: a, nUsed: 5 },
      { id: b, nUsed: 8 },
      { id: c, nUsed: 8 }, // ties go to the earlier pass
    ];
    expect(choosePass(passes, pixels)).toBe(2);
    expect(choosePass(passes, null)).toBe(-1);
    expect(choosePass(passes, undefined)).toBe(-1);
    expect(choosePass([{ id: 'none', nUsed: 1 }], pixels)).toBe(-1);
  });

  // Gaia DR4 1526647400970422144: the table lists all nine AF windows, but on most passes the sample array ends after AF8.
  it('keeps the windows that were sent when ESA lists one it never sent', () => {
    const passes = [...fromImageVotable(imageVotableShort).values()];
    expect(passes).toHaveLength(6); // the star is not lost: this used to fail the whole download
    const cut = passes.filter(p => p.windows.length === 9);
    expect(cut.length).toBeGreaterThan(0);
    for (const p of cut) {
      expect(p.windows.map(w => w.ccd)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
      // The windows are still aligned: the star sits inside the last one that was sent.
      const w = p.windows[8];
      let best = 0;
      w.samples.forEach((v, i) => {
        if (v > w.samples[best]) best = i;
      });
      const al = Math.floor(best / w.nAc);
      expect(al).toBeGreaterThan(2);
      expect(al).toBeLessThan(w.nAl - 3);
    }
  });
});
