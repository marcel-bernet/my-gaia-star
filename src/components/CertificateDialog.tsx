import { useEffect, useMemo, useRef, useState } from 'react';
import type { Result } from '../types';
import { downloadPdf, downloadPng } from '../certificate/download';
import { renderEpochPage } from '../certificate/epochPage';
import { renderCertificate, type Dr4Summary } from '../certificate/render';
import { fitFiveParameters, transitPoints } from '../dr4/epoch';
import { DR4_RELEASE, RELEASE } from '../config';
import { useEpochData } from '../state/useEpochData';
import FetchProgress from './FetchProgress';
import type { Literature } from '../sky/simbad';
import { formatLongDate } from '../format';
import { useI18n } from '../i18n';
import type { Star } from '../sky/gaia';
import { formatMoment } from '../sky/time';
import Dialog from './Dialog';
import LangSwitch from './LangSwitch';

interface Props {
  star: Star;
  result: Result;
  placeName: string;
  /** SIMBAD result; null if it couldn't be checked, and the page then hedges. */
  literature: Literature | null;
  onClose: () => void;
}

export default function CertificateDialog({ star, result, placeName, literature, onClose }: Props) {
  const { t, lang } = useI18n();
  // null = the default title, which follows the language.
  const [title, setTitle] = useState<string | null>(null);
  const shownTitle = title ?? t('cert.defaultTitle');
  const [dedication, setDedication] = useState('');
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [busy, setBusy] = useState(false);
  const preview = useRef<HTMLDivElement>(null);
  // The star's own DR4 passes and pixels: loaded on the visitor's request (here or in the DR4 section).
  const epoch = useEpochData(star);
  const data = epoch.status?.kind === 'live' ? epoch.status.data : null;
  const dr4 = useMemo<Dr4Summary | null>(() => {
    const fit = data && fitFiveParameters(data);
    return data && fit
      ? { years: transitPoints(data).map(p => p.year), parallax: fit.parallax, parallaxErr: fit.errors[2] }
      : null;
  }, [data]);
  const loading = epoch.fetching || epoch.pixFetching;
  const [includeEpoch, setIncludeEpoch] = useState(true);
  const [page, setPage] = useState<1 | 2>(1);
  const [epochCanvas, setEpochCanvas] = useState<HTMLCanvasElement | null>(null);
  const subtitle = `${formatMoment(result.frame.date, result.zone, lang)} · ${placeName}`;

  // Redraw shortly after typing stops.
  useEffect(() => {
    let live = true;
    const id = setTimeout(async () => {
      const c = await renderCertificate({
        star,
        frame: result.frame,
        title: shownTitle.trim() || t('cert.defaultTitle'),
        dedication,
        literature,
        dr4,
        dr4Date: formatLongDate(DR4_RELEASE, lang),
        made: new Date(),
        subtitle,
        t,
        lang,
      });
      if (live) setCanvas(c);
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [star, result, shownTitle, dedication, subtitle, literature, dr4, t, lang]);

  // Page 2, drawn from the star's own epoch data (and pixels, once they are in).
  useEffect(() => {
    if (!data) return setEpochCanvas(null);
    let live = true;
    renderEpochPage({
      star,
      subtitle,
      literature,
      data,
      pixels: epoch.pixels,
      releaseDate: formatLongDate(DR4_RELEASE, lang),
      made: new Date(),
      t,
      lang,
    }).then(c => live && setEpochCanvas(c));
    return () => {
      live = false;
    };
  }, [star, subtitle, literature, data, epoch.pixels, t, lang]);

  const pages = [canvas, includeEpoch ? epochCanvas : null].filter((c): c is HTMLCanvasElement => c !== null);
  const shownPage = page === 2 && pages.length > 1 ? pages[1] : canvas;
  useEffect(() => {
    const host = preview.current;
    if (!host || !shownPage) return;
    host.replaceChildren(shownPage);
  }, [shownPage]);

  const filename = `gaia-${RELEASE.toLowerCase()}-${star.id}`;
  const save = async (kind: 'pdf' | 'png') => {
    if (!canvas) return;
    setBusy(true);
    try {
      if (kind === 'pdf') await downloadPdf(pages, `${filename}.pdf`);
      else await downloadPng(pages, `${filename}.png`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog title={t('cert.title')} onClose={onClose} wide actions={<LangSwitch />}>
      <div className="cert">
        <div className="cert-form">
          <label className="field">
            <span className="label">{t('cert.field.title')}</span>
            <input value={shownTitle} maxLength={60} onChange={e => setTitle(e.target.value)} />
          </label>
          <label className="field">
            <span className="label">{t('cert.field.dedication')}</span>
            <textarea value={dedication} maxLength={140} rows={3} onChange={e => setDedication(e.target.value)} />
          </label>
          {epoch.needsClick && (
            <div className="cert-epoch">
              {data ? (
                <label className="check">
                  <input type="checkbox" checked={includeEpoch} onChange={e => setIncludeEpoch(e.target.checked)} />{' '}
                  {t('cert.epoch.include')}
                </label>
              ) : loading ? (
                <FetchProgress since={epoch.since} onCancel={epoch.cancel} />
              ) : (
                <>
                  <p className="hint">
                    {t(epoch.status?.kind === 'none' && epoch.status.reason === 'error' ? 'dr4.error' : 'cert.epoch.offer')}
                  </p>
                  <button className="secondary" onClick={epoch.load}>
                    {t(epoch.status?.kind === 'none' && epoch.status.reason === 'error' ? 'dr4.retry' : 'cert.epoch.add')}
                  </button>
                </>
              )}
              {data && loading && <FetchProgress since={epoch.since} label={t('dr4.pixels.loading')} />}
            </div>
          )}
          <button className="primary" onClick={() => save('pdf')} disabled={!canvas || busy || loading}>
            {canvas ? t('cert.pdf') : t('cert.making')}
          </button>
          <button className="secondary" onClick={() => save('png')} disabled={!canvas || busy || loading}>
            {t('cert.png')}
          </button>
        </div>
        <div className="cert-view">
          {pages.length > 1 && (
            <div className="cert-pages" role="tablist">
              {[1, 2].map(n => (
                <button
                  key={n}
                  role="tab"
                  aria-selected={page === n}
                  className="secondary small"
                  onClick={() => setPage(n as 1 | 2)}
                >
                  {t('cert.page', { n })}
                </button>
              ))}
            </div>
          )}
          <div className="cert-preview" aria-live="polite">
            {!canvas && <span className="spinner" />}
            {/* Holds the rendered canvas; React never renders children into it. */}
            <div className="cert-canvas" ref={preview} />
          </div>
        </div>
      </div>
    </Dialog>
  );
}
