import { useCallback, useEffect, useMemo, useState } from 'react';
import { fitFiveParameters, transitPoints, type EpochAstrometry } from '../dr4/epoch';
import {
  drawPixels,
  drawResiduals,
  pixelsHeight,
  drawSkyPath,
  drawTimeline,
  FULL_PATH,
  needsZoom,
  pathExtent,
  pathHeight,
  timelineYearAt,
  LOOP_PATH,
} from '../draw/dr4';
import { daysToDr4, dr4Connected, dr4IsOut, isReleaseDay } from '../dr4/source';
import { DR4_AUTO_LOAD_MS, DR4_RELEASE } from '../config';
import { useEpochData } from '../state/useEpochData';
import FetchProgress from './FetchProgress';

import { SIGNAL } from '../draw/theme';
import { formatLongDate } from '../format';
import { useI18n } from '../i18n';
import type { Star } from '../sky/gaia';
import CanvasArt, { type Draw } from './CanvasArt';
import Figure, { FIGURE_W } from './Figure';

export default function Dr4Section({ star, firstFig }: { star: Star; firstFig: number }) {
  const { t, lang } = useI18n();
  const { status, pixels, needsClick, fetching, pixFetching, pixError, since, load, loadPixels, cancel } = useEpochData(star, {
    auto: true,
  });
  const [sel, setSel] = useState<number | null>(null);

  // Only the star's own measurements are ever drawn.
  const data: EpochAstrometry | null = status?.kind === 'live' ? status.data : null;
  const live = data;
  const accent = SIGNAL;
  const pts = useMemo(() => (data ? transitPoints(data) : []), [data]);
  const fit = useMemo(() => (data ? fitFiveParameters(data) : null), [data]);
  useEffect(() => setSel(null), [data]);

  const drawPassTimeline = useCallback<Draw>((ctx, w, h) => drawTimeline(ctx, w, h, pts, sel, accent), [pts, sel, accent]);
  const selPt = sel !== null ? pts[sel] : null;
  const shown = selPt ?? pts[0];
  const pass = shown && pixels ? pixels.get(shown.id) : undefined;
  const drawPixelWindows = useCallback<Draw>((ctx, w, h) => pass && drawPixels(ctx, w, h, pass), [pass]);
  const zoomed = fit !== null && needsZoom(fit);
  const fullH = useMemo(
    () => (data && fit ? pathHeight(pathExtent(data, fit, pts, FULL_PATH), FIGURE_W) : 260),
    [data, fit, pts],
  );
  const nearH = useMemo(
    () => (data && fit && zoomed ? pathHeight(pathExtent(data, fit, pts, LOOP_PATH), FIGURE_W) : 0),
    [data, fit, pts, zoomed],
  );
  const drawFullPath = useCallback<Draw>(
    (ctx, w, h) => {
      if (data && fit) drawSkyPath(ctx, w, h, data, fit, pts, sel, FULL_PATH, accent);
    },
    [data, fit, pts, sel, accent],
  );
  const drawLoopPath = useCallback<Draw>(
    (ctx, w, h) => {
      if (data && fit) drawSkyPath(ctx, w, h, data, fit, pts, sel, LOOP_PATH, accent);
    },
    [data, fit, pts, sel, accent],
  );
  const drawResidualPlot = useCallback<Draw>(
    (ctx, w, h) => {
      if (fit) drawResiduals(ctx, w, h, fit, pts, sel, accent);
    },
    [fit, pts, sel, accent],
  );

  const pickTransit = (x: number) => {
    const year = timelineYearAt(x, FIGURE_W);
    let best = 0;
    pts.forEach((p, i) => {
      if (Math.abs(p.year - year) < Math.abs(pts[best].year - year)) best = i;
    });
    setSel(best);
  };
  const step = (d: number) => setSel(s => (pts.length ? ((s ?? (d > 0 ? -1 : 0)) + d + pts.length) % pts.length : null));

  const nf = (n: number, digits = 2) =>
    new Intl.NumberFormat(lang, { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(n);
  const releaseDate = formatLongDate(DR4_RELEASE, lang);
  const out = dr4IsOut();
  const days = daysToDr4();
  // Before the release: a countdown. On release day: "Today". After that: nothing.
  const badge = !out ? t('dr4.countdown', { n: days }) : isReleaseDay() ? t('dr4.today') : null;
  const passDate = (y: number) =>
    new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(yearToDate(y)) + ' UTC';
  const yearToDate = (y: number) => new Date(Date.UTC(Math.floor(y), 0, 1) + (y - Math.floor(y)) * 365.25 * 86400e3);
  const wobbly = fit !== null && fit.uwe > 1.4;

  let fig = firstFig - 1;
  const nextFig = () => ++fig;
  return (
    <section className="dr4" aria-labelledby="dr4-title">
      <header className="dr4-head">
        <p className="kicker">
          {t(out ? 'dr4.kicker.out' : 'dr4.kicker')} {badge && <span className="countdown mono">{badge}</span>}
        </p>
        <h2 id="dr4-title">{t('dr4.title')}</h2>
        <p className="lede">{t(out ? 'dr4.lead.out' : 'dr4.lead', { date: releaseDate })}</p>
        <p className="note">
          {live
            ? t('dr4.live')
            : status?.kind === 'none' && status.reason === 'not-found'
              ? t('dr4.notFound')
              : status?.kind === 'none' && status.reason === 'error'
                ? t('dr4.error')
                : out && dr4Connected()
                  ? fetching
                    ? t('dr4.loading')
                    : t('dr4.idle', { s: DR4_AUTO_LOAD_MS / 1000 })
                  : t(out ? 'dr4.standin.out' : 'dr4.standin')}
        </p>
        {needsClick && (!status || (status.kind === 'none' && status.reason === 'error')) && (
          <div className="dr4-load">
            {fetching ? (
              <FetchProgress since={since} onCancel={cancel} />
            ) : (
              <button className="primary" onClick={load}>
                {t(status?.kind === 'none' && status.reason === 'error' ? 'dr4.retry' : 'dr4.load')}
              </button>
            )}
          </div>
        )}
      </header>

      {data && (
        <>
          <Figure n={nextFig()} title={t('dr4.timeline')} caption={t('dr4.timeline.caption', { n: pts.length })}>
            <CanvasArt width={FIGURE_W} height={92} draw={drawPassTimeline} label={t('dr4.timeline')} onPick={pickTransit} />
            <div className="transit-readout">
              <button className="icon-btn small" onClick={() => step(-1)} aria-label="←">
                ←
              </button>
              <span className="mono">
                {selPt
                  ? t('dr4.transit', {
                      date:
                        new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(
                          yearToDate(selPt.year),
                        ) + ' UTC',
                      psi: nf(selPt.psi, 1),
                      used: selPt.nUsed,
                      ccd: selPt.nCcd,
                    })
                  : '—'}
              </span>
              <button className="icon-btn small" onClick={() => step(1)} aria-label="→">
                →
              </button>
            </div>
          </Figure>

          <Figure
            n={nextFig()}
            kicker={t('dr4.pixels.kicker')}
            title={t('dr4.pixels')}
            caption={
              pass
                ? t('dr4.pixels.caption', {
                    date: passDate(shown.year),
                    sample: t(pass.windows.some(w => w.ccd > 0 && w.nAc > 1) ? 'dr4.pixels.sample.2d' : 'dr4.pixels.sample.1d'),
                  })
                : pixels === undefined
                  ? t('dr4.pixels.hint')
                  : null
            }
          >
            {pass ? (
              <div className="plate pixels">
                <CanvasArt
                  width={FIGURE_W}
                  height={pixelsHeight(pass, FIGURE_W)}
                  draw={drawPixelWindows}
                  label={t('dr4.pixels')}
                />
              </div>
            ) : pixels === undefined ? (
              <div className="dr4-load">
                {pixError && <p className="note">{t('dr4.pixels.error')}</p>}
                {pixFetching ? (
                  <FetchProgress label={t('dr4.pixels.loading')} since={since} onCancel={cancel} />
                ) : (
                  <button className="primary" onClick={loadPixels}>
                    {t(pixError ? 'dr4.retry' : 'dr4.pixels.load')}
                  </button>
                )}
              </div>
            ) : (
              <p className="note">{t(pixels === null ? 'dr4.pixels.none' : 'dr4.pixels.nopass')}</p>
            )}
          </Figure>

          {fit && (
            <Figure
              n={nextFig()}
              title={t('dr4.wobble')}
              caption={
                <>
                  {t('dr4.wobble.caption')}
                  {zoomed && <> {t('dr4.wobble.zoomed')}</>}
                </>
              }
            >
              <div className="plate">
                {zoomed && <p className="panel-label mono">a · {t('dr4.wobble.full')}</p>}
                <CanvasArt width={FIGURE_W} height={fullH} draw={drawFullPath} label={t('dr4.wobble')} />
              </div>
              {zoomed && (
                <div className="plate">
                  <p className="panel-label mono">b · {t('dr4.wobble.year')}</p>
                  <CanvasArt width={FIGURE_W} height={nearH} draw={drawLoopPath} label={t('dr4.wobble.year')} />
                </div>
              )}
            </Figure>
          )}

          {fit && (
            <Figure
              n={nextFig()}
              title={t('dr4.residuals')}
              caption={
                wobbly ? t('dr4.residuals.wobble', { uwe: nf(fit.uwe, 1) }) : t('dr4.residuals.single', { rms: nf(fit.rms) })
              }
            >
              <CanvasArt width={FIGURE_W} height={150} draw={drawResidualPlot} label={t('dr4.residuals')} />
            </Figure>
          )}
        </>
      )}
    </section>
  );
}
