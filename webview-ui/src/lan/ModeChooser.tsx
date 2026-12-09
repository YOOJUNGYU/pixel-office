// First start: pick the office or the usage-only page, side by side, each with a screenshot of
// what it looks like. Shown while the server has no mode yet (officeAccess without viewMode).
import { useEffect, useState } from 'react';

import { t, useLang } from '../i18n.js';
import { transport } from '../transport/index.js';
import type { ViewMode } from './viewMode.js';
import { applyServerViewMode, switchViewMode } from './viewMode.js';

function Choice({ mode, lang }: { mode: ViewMode; lang: string }) {
  return (
    <button
      type="button"
      data-choose-mode={mode}
      onClick={() => switchViewMode(mode)}
      className="pixel-panel flex-1 min-w-0 flex flex-col gap-10 p-12 text-left cursor-pointer hover:border-accent focus-visible:border-accent"
    >
      <span className="text-lg">{t(`modeChoice.${mode}.title`)}</span>
      <img
        src={`${import.meta.env.BASE_URL}mode/${mode}-${lang}.jpg`}
        alt={t(`modeChoice.${mode}.alt`)}
        className="w-full aspect-[16/10] object-cover object-top border-2 border-border bg-bg-dark"
        style={{ imageRendering: 'auto' }}
      />
      <span className="text-sm text-text-muted whitespace-pre-line">
        {t(`modeChoice.${mode}.body`)}
      </span>
    </button>
  );
}

/** Mounted beside the page (office or usage-only); also hands each officeAccess to viewMode. */
export function ModeChooser() {
  const lang = useLang();
  const [show, setShow] = useState(false);
  useEffect(
    () =>
      transport.onMessage((m) => {
        if (m.type === 'officeAccess') setShow(applyServerViewMode(m.viewMode));
      }),
    [],
  );
  if (!show) return null;
  return (
    <div
      role="dialog"
      aria-labelledby="mode-choice-title"
      data-mode-chooser
      className="fixed inset-0 z-90 flex items-center justify-center bg-bg-dark p-16 overflow-auto"
    >
      <div className="w-full max-w-[1100px] flex flex-col gap-16">
        <div className="text-center flex flex-col gap-6">
          <h1 id="mode-choice-title" className="text-xl m-0">
            {t('modeChoice.title')}
          </h1>
          <p className="m-0 text-sm text-text-muted">{t('modeChoice.sub')}</p>
        </div>
        <div className="flex gap-16 items-stretch">
          <Choice mode="office" lang={lang} />
          <Choice mode="usage" lang={lang} />
        </div>
      </div>
    </div>
  );
}
