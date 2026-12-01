import { useEffect, useRef, useState } from 'react';

import { Button } from '../components/ui/Button.js';
import { t } from '../i18n.js';
import { dismissInstall, promptInstall, shouldOfferInstall, useInstallMode } from '../pwa.js';

export function MobileInstall() {
  const mode = useInstallMode(false, 'mobile');
  const [open, setOpen] = useState(shouldOfferInstall);
  const [pending, setPending] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const visible = open && mode !== 'hidden';
  useEffect(() => {
    if (!visible) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [visible]);

  function dismiss() {
    setOpen(false);
    dismissInstall();
  }

  async function install() {
    if (pending) return;
    if (mode !== 'prompt') {
      setOpen(true);
      return;
    }
    // The browser requires prompt() during the tap, before any asynchronous work.
    setPending(true);
    setIncomplete(false);
    const prompted = promptInstall();
    dismiss();
    if (!(await prompted)) {
      setIncomplete(true);
      setOpen(true);
    }
    setPending(false);
  }

  if (mode === 'hidden') return null;
  return (
    <>
      <button type="button" disabled={pending} onClick={() => void install()}>
        {mode === 'prompt' ? t('mobile.install') : t('mobile.installHelp')}
      </button>
      {visible && (
        <dialog
          ref={dialog}
          className="mobile-install-dialog pixel-panel"
          aria-labelledby="mobile-install-title"
          aria-describedby="mobile-install-help"
          onCancel={(event) => {
            event.preventDefault();
            dismiss();
          }}
        >
          <h2 id="mobile-install-title">{t('mobile.installTitle')}</h2>
          <p id="mobile-install-help">
            {mode === 'prompt'
              ? t('mobile.installNative')
              : mode === 'connection'
                ? t('mobile.installConnection')
                : mode === 'safari'
                  ? t('mobile.installApple')
                  : t('mobile.installMenu')}
          </p>
          {incomplete && <p role="status">{t('mobile.installIncomplete')}</p>}
          {(mode !== 'prompt' || incomplete) && <p>{t('mobile.installTrust')}</p>}
          <div className="mobile-install-actions">
            <a
              className="mobile-certificate-guide"
              href={t('mobile.setupGuideUrl') + '#mobile-certificate'}
              target="_blank"
              rel="noreferrer"
            >
              {t('mobile.certificateGuide')}
            </a>
            <Button size="sm" onClick={dismiss}>
              {t('install.later')}
            </Button>
            {mode === 'prompt' && (
              <Button size="sm" variant="accent" onClick={() => void install()}>
                {t('mobile.install')}
              </Button>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
