/**
 * Page 2 of the observation record: everything Gaia DR4 measured of this star.
 * The same figures as the star's page (the passes, the path across the sky,
 * what the fit leaves over, the raw pixels of one pass), set on the same white
 * sheet with dark plates framed in ink. Only real measurements are drawn.
 *
 * Only made when the star's epoch astrometry has been loaded (the dialog asks
 * for it); the pixels are included when they have been too.
 */
import { RELEASE } from '../config';
import { fitFiveParameters, transitPoints, type EpochAstrometry } from '../dr4/epoch';
import { choosePass, type PixelTransit } from '../dr4/pixels';
import {
  drawPixels,
  drawResiduals,
  drawSkyPath,
  drawTimeline,
  FULL_PATH,
  LOOP_PATH,
  needsZoom,
  pathExtent,
  pathHeight,
  pixelsHeight,
} from '../draw/dr4';
import { INK, INK_2, INK_3, MONO, SANS, SHEET, SIGNAL, SIGNAL_INK } from '../draw/theme';
import { formatLongDate } from '../format';
import type { Lang, T } from '../i18n';
import { starName } from '../names/name';
import type { Star } from '../sky/gaia';
import type { Literature } from '../sky/simbad';
import { caption, figTitle, fontsReady, kicker, M, PAGE_H, PAGE_W, plate, rule, W, wrap, drawFooter, type Ctx } from './render';

export interface EpochPageInput {
  star: Star;
  /** Already formatted: "28 July 2025, 12:29 · Barcelona, Spain". */
  subtitle: string;
  /** SIMBAD result, or null if it couldn't be checked (the page then hedges). */
  literature: Literature | null;
  data: EpochAstrometry;
  /** undefined / null: no pixels came down; the page then goes without that figure. */
  pixels: Map<string, PixelTransit> | null | undefined;
  /** DR4's release date, formatted. */
  releaseDate: string;
  made: Date;
  t: T;
  lang: Lang;
}

/** Draws into a plate at `scale`, so the web figures (made for ~350 px) keep their proportions at print size. */
function scaledPlate(ctx: Ctx, x: number, y: number, w: number, h: number, vw: number, draw: (vw: number, vh: number) => void) {
  const s = w / vw;
  return plate(ctx, x, y, w, h, () => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    draw(vw, h / s);
    ctx.restore();
  });
}

const pass = (n: number, lang: Lang, digits: number) =>
  new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n);

export async function renderEpochPage(input: EpochPageInput): Promise<HTMLCanvasElement> {
  await fontsReady();
  const { star, subtitle, data, pixels, made, t, lang } = input;
  const canvas = document.createElement('canvas');
  canvas.width = PAGE_W;
  canvas.height = PAGE_H;
  const ctx = canvas.getContext('2d')!;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = SHEET;
  ctx.fillRect(0, 0, PAGE_W, PAGE_H);

  const pts = transitPoints(data);
  const fit = fitFiveParameters(data);
  const sel = choosePass(pts, pixels);
  const shown = sel >= 0 ? pts[sel] : null;
  const picked = shown ? pixels!.get(shown.id)! : null;
  const accent = SIGNAL;

  // ---- Header
  kicker(ctx, `My Gaia Star · ${t('cert.epoch.record')}`, M, 150);
  kicker(ctx, formatLongDate(made, lang), M + W, 150, INK_3, 'right');
  rule(ctx, 172, M, W, true);
  ctx.textAlign = 'left';
  ctx.fillStyle = INK;
  ctx.font = `500 70px ${MONO}`;
  let y = 250;
  for (const line of wrap(ctx, t('dr4.title'), W).slice(0, 1)) ctx.fillText(line, M, y);
  y += 56;
  ctx.font = `400 28px ${SANS}`;
  ctx.fillStyle = INK_2;
  ctx.fillText(subtitle, M, y);
  y += 38;
  ctx.font = `400 24px ${MONO}`;
  ctx.fillStyle = INK;
  ctx.fillText(`Gaia ${RELEASE} ${star.id}`, M, y);
  ctx.font = `italic 500 30px ${SANS}`;
  ctx.fillStyle = SIGNAL_INK;
  for (const line of wrap(ctx, `“${starName(star.id, lang)}”`, W).slice(0, 2)) {
    y += 38;
    ctx.fillText(line, M, y);
  }

  // ---- The note: has anyone looked at these?
  y = drawNote(ctx, input, pts.length, y + 30);

  // ---- Table 2: four numbers
  y += 32;
  if (fit) {
    const stats: [string, string][] = [
      [t('cert.epoch.stat.passes'), `${pts.length}`],
      [t('cert.epoch.stat.parallax'), `${pass(fit.parallax, lang, 3)} ± ${pass(fit.errors[2], lang, 3)} mas`],
      [t('cert.epoch.stat.pm'), `${pass(Math.hypot(fit.pmRa, fit.pmDec), lang, 1)} mas/yr`],
      [t('cert.epoch.stat.rms'), `${pass(fit.rms, lang, 2)} mas`],
    ];
    const colW = W / 4;
    stats.forEach(([label, value], i) => {
      const x = M + i * colW;
      rule(ctx, y, x, colW - 28);
      kicker(ctx, label, x, y + 32);
      ctx.font = `500 30px ${MONO}`;
      ctx.fillStyle = INK;
      ctx.textAlign = 'left';
      ctx.fillText(value, x, y + 72);
    });
    y += 104;
  }
  y += 30;

  // ---- Fig. 5: every pass
  const selected = sel >= 0 ? sel : null;
  figTitle(ctx, 5, t('dr4.timeline'), M, y, t);
  const tlH = 120;
  await scaledPlate(ctx, M, y + 22, W, tlH, 700, (vw, vh) => drawTimeline(ctx, vw, vh, pts, selected, accent));
  y += 22 + tlH + 34;
  const tlLines = caption(
    ctx,
    t('cert.epoch.cap.timeline', { n: pts.length }) + (picked ? ` ${t('cert.epoch.cap.sel')}` : ''),
    M,
    y,
    W,
    2,
  );
  y += tlLines * 29 + 26;

  // ---- Fig. 6: the path across the sky
  if (fit) {
    figTitle(ctx, 6, t('dr4.wobble'), M, y, t);
    const zoomed = needsZoom(fit);
    const gap = 36;
    const pw = zoomed ? (W - gap) / 2 : W;
    const vw = zoomed ? 352 : 700;
    const hMax = zoomed ? 185 : 160;
    const vh = Math.max(
      pathHeight(pathExtent(data, fit, pts, FULL_PATH), vw, 170, hMax),
      zoomed ? pathHeight(pathExtent(data, fit, pts, LOOP_PATH), vw, 170, hMax) : 0,
    );
    const ph = Math.round(vh * (pw / vw));
    await scaledPlate(ctx, M, y + 22, pw, ph, vw, (w, h) => drawSkyPath(ctx, w, h, data, fit, pts, selected, FULL_PATH, accent));
    if (zoomed)
      await scaledPlate(ctx, M + pw + gap, y + 22, pw, ph, vw, (w, h) =>
        drawSkyPath(ctx, w, h, data, fit, pts, selected, LOOP_PATH, accent),
      );
    y += 22 + ph + 34;
    const pathLines = caption(ctx, t(zoomed ? 'cert.epoch.cap.path.zoomed' : 'cert.epoch.cap.path.plain'), M, y, W, 2);
    y += pathLines * 29 + 26;

    // ---- Fig. 7 (residuals) beside Fig. 8 (pixels). The pixel plate takes the height that is left,
    // at its true proportions; the residuals fill the width it leaves. Without pixels, the residuals span the page.
    const pixVw = 420;
    const room = PAGE_H - 100 - 70 - (y + 22) - 36 - 5 * 29; // plate height, above the caption and the footer
    const perWidth = picked ? pixelsHeight(picked, pixVw) / pixVw : 0;
    const pixW = picked ? Math.min((W - gap) / 2, room / perWidth) : 0;
    const rowH = picked ? Math.round(pixW * perWidth) : Math.min(230, room);
    const rw = picked ? W - gap - pixW : W;
    figTitle(ctx, 7, t('dr4.residuals'), M, y, t);
    if (picked) figTitle(ctx, 8, t('dr4.pixels'), M + rw + gap, y, t);
    await scaledPlate(ctx, M, y + 22, rw, rowH, rw / 2, (w, h) => drawResiduals(ctx, w, h, fit, pts, selected, accent));
    if (picked)
      await scaledPlate(ctx, M + rw + gap, y + 22, pixW, rowH, pixVw, w => drawPixels(ctx, w, pixelsHeight(picked, w), picked));
    const capY = y + 22 + rowH + 36;
    caption(ctx, t('cert.epoch.cap.residuals', { rms: pass(fit.rms, lang, 2) }), M, capY, rw, 3);
    if (picked) {
      const when = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(passDate(shown!.year));
      const sample = t(picked.windows.some(w => w.ccd > 0 && w.nAc > 1) ? 'dr4.pixels.sample.2d' : 'dr4.pixels.sample.1d');
      caption(ctx, t('cert.epoch.cap.pixels', { date: when, sample }), M + rw + gap, capY, pixW, 5);
    }
  }

  drawFooter(ctx, { t }, PAGE_H - 100);
  return canvas;
}

const passDate = (year: number) => new Date(Date.UTC(Math.floor(year), 0, 1) + (year - Math.floor(year)) * 365.25 * 86400e3);

/** The ruled note under the title: "very probably the first person" (orange) or the honest alternative. Returns the y below it. */
function drawNote(ctx: Ctx, { literature, releaseDate, t }: EpochPageInput, passes: number, y: number): number {
  const first = literature !== null && !literature.known;
  const statement = first
    ? t('cert.epoch.first.title')
    : literature?.known
      ? t('cert.epoch.known.title', { name: literature.name })
      : t('cert.epoch.unsure.title');
  const detail = first
    ? t('cert.epoch.first.body', { n: passes, date: releaseDate })
    : literature?.known
      ? t('cert.epoch.known.body', {
          papers: literature.papers === 1 ? t('papers.one') : t('papers.many', { n: literature.papers }),
          date: releaseDate,
        })
      : t('cert.epoch.unsure.body', { date: releaseDate });
  ctx.font = `500 34px ${SANS}`;
  const stLines = wrap(ctx, statement, W - 70).slice(0, 2);
  ctx.font = `400 23px ${SANS}`;
  const dtLines = wrap(ctx, detail, W - 70).slice(0, 2);
  const boxH = 46 + (first ? 34 : 0) + stLines.length * 50 + dtLines.length * 32 + 20;
  ctx.fillStyle = first ? SIGNAL_INK : INK_3;
  ctx.fillRect(M, y, 5, boxH);
  let by = y + 54;
  if (first) {
    kicker(ctx, t('first.badge'), M + 36, by - 8, SIGNAL_INK);
    by += 34;
  }
  ctx.font = `500 34px ${SANS}`;
  ctx.fillStyle = INK;
  ctx.textAlign = 'left';
  for (const l of stLines) {
    ctx.fillText(l, M + 36, by);
    by += 50;
  }
  ctx.font = `400 23px ${SANS}`;
  ctx.fillStyle = INK_2;
  for (const l of dtLines) {
    ctx.fillText(l, M + 36, by - 8);
    by += 32;
  }
  return y + boxH;
}
