import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';

/** What ESA's archive usually needs for one star, seconds (measured in release week: 30–40). */
const EXPECTED_S = 40;

/**
 * The archive sends nothing until it is done, so there is no true percentage.
 * The bar is an honest estimate: it fills as the usual wait passes and then
 * stays just short of full, with the real elapsed seconds beside it.
 * `since` is when the request started (so two bars for one click agree).
 */
export default function FetchProgress({ onCancel, label, since }: { onCancel?: () => void; label?: string; since?: number }) {
  const { t } = useI18n();
  const [start] = useState(() => since ?? Date.now());
  const [s, setS] = useState(() => Math.floor((Date.now() - start) / 1000));
  useEffect(() => {
    const id = setInterval(() => setS(Math.floor((Date.now() - start) / 1000)), 250);
    return () => clearInterval(id);
  }, [start]);
  const pct = Math.min(95, 100 * (1 - Math.exp(-s / (EXPECTED_S * 0.75))));
  return (
    <div className="fetch-progress">
      <div
        className="bar"
        role="progressbar"
        aria-label={label ?? t('dr4.loading.label')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      <p className="mono hint">
        {t('dr4.waited', { s })} {s > 60 && `· ${t('dr4.slow')}`}
        {onCancel && (
          <button className="link" onClick={onCancel}>
            {t('dr4.cancel')}
          </button>
        )}
      </p>
    </div>
  );
}
