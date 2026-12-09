// Desktop "usage only" mode: the page is the usage panel alone, like the phone (no office,
// no characters). Chosen per viewer and kept in localStorage, so the next start opens in it.
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { ThemeToggle } from '../components/ZoomControls.js';
import { PIP_HEIGHT_PX, PIP_WIDTH_PX, VIEW_MODE_KEY } from '../constants.js';
import { t, useLang } from '../i18n.js';
import { NewSession } from '../mobile/NewSession.js';
import { UsagePanel } from './UsagePanel.js';
import type { ViewMode } from './viewMode.js';

/** Switch the page's mode: remembered, then a reload starts the other UI from scratch. */
export function ViewModeButton({ to }: { to: ViewMode }) {
  useLang();
  const label = t(to === 'usage' ? 'viewMode.toUsage' : 'viewMode.toOffice');
  return (
    <button
      data-view-mode={to}
      onClick={() => {
        try {
          localStorage.setItem(VIEW_MODE_KEY, to);
        } catch {
          return; // storage blocked: the reload would come back in the same mode
        }
        location.reload();
      }}
      title={label}
      className="shrink-0 bg-bg-dark border-0 border-l-2 border-border rounded-none px-10 text-xs text-text-muted hover:text-text cursor-pointer"
    >
      {label}
    </button>
  );
}

/** Chrome/Edge desktop: an always-on-top window above every app (Document Picture-in-Picture). */
interface PipApi {
  requestWindow(o: { width: number; height: number }): Promise<Window>;
}
const pipApi = (window as { documentPictureInPicture?: PipApi }).documentPictureInPicture;

/** The page's styles and theme into the small window (the theme kept in step while it is open). */
function dressPip(pip: Window): () => void {
  for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
    const copy = node.cloneNode(true) as HTMLLinkElement;
    if (node instanceof HTMLLinkElement) copy.href = node.href; // absolute: pip has no base URL
    pip.document.head.append(copy);
  }
  const root = document.documentElement;
  const sync = () => {
    for (const a of ['data-theme', 'lang']) {
      const v = root.getAttribute(a);
      if (v === null) pip.document.documentElement.removeAttribute(a);
      else pip.document.documentElement.setAttribute(a, v);
    }
  };
  sync();
  const watch = new MutationObserver(sync);
  watch.observe(root, { attributes: true, attributeFilter: ['data-theme', 'lang'] });
  return () => watch.disconnect();
}

export function UsageOnly() {
  useLang();
  const [pip, setPip] = useState<Window | null>(null);
  useEffect(() => {
    if (!pip) return;
    const undress = dressPip(pip);
    const gone = () => setPip(null);
    pip.addEventListener('pagehide', gone);
    return () => {
      undress();
      pip.removeEventListener('pagehide', gone);
    };
  }, [pip]);
  // One panel at a time: both would share this page's socket, and closing one ends the usage feed.
  const panel = (extra?: ReactNode) => (
    <UsagePanel headerExtra={extra} nowFooter={<NewSession />} />
  );
  return (
    <div className="fixed inset-0 flex justify-center bg-bg p-8">
      <div className="w-full max-w-[1100px] h-full">
        {pip ? (
          <div className="pixel-panel h-full flex flex-col items-center justify-center gap-12 text-sm">
            <span>{t('pip.showing')}</span>
            <button data-pip-back onClick={() => pip.close()} className="px-12 py-4 text-xs">
              {t('pip.back')}
            </button>
            {createPortal(<div className="fixed inset-0 bg-bg">{panel()}</div>, pip.document.body)}
          </div>
        ) : (
          panel(
            <>
              {pipApi && (
                <button
                  data-pip-open
                  title={t('pip.tip')}
                  onClick={() =>
                    void pipApi
                      .requestWindow({ width: PIP_WIDTH_PX, height: PIP_HEIGHT_PX })
                      .then(setPip)
                      .catch((err: unknown) => console.error('[Webview] PiP failed:', err))
                  }
                  className="shrink-0 bg-bg-dark border-0 border-l-2 border-border rounded-none px-10 text-xs text-text-muted hover:text-text cursor-pointer"
                >
                  {t('pip.open')}
                </button>
              )}
              <ViewModeButton to="office" />
              <span className="flex items-center px-4 border-l-2 border-border">
                <ThemeToggle />
              </span>
            </>,
          )
        )}
      </div>
    </div>
  );
}
