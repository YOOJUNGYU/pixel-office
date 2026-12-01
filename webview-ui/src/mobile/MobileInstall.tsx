import { useEffect, useRef, useState } from 'react';

import { Button } from '../components/ui/Button.js';
import { t } from '../i18n.js';
import { dismissInstall, promptInstall, shouldOfferInstall, useInstallMode } from '../pwa.js';

export function MobileInstall() {
  const mode = useInstallMode(false, 'mobile');
  const [open, setOpen] = useState(shouldOfferInstall);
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
    if (mode !== 'prompt') {
      setOpen(true);
      return;
    }
    // The browser requires prompt() during the tap, before any asynchronous work.
    const prompted = promptInstall();
    dismiss();
    if (!(await prompted)) setOpen(true);
  }

  if (mode === 'hidden') return null;
  return (
    <>
      <button type="button" onClick={() => void install()}>
        {t('mobile.install')}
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
              : mode === 'safari'
                ? t('mobile.installApple')
                : t('mobile.installMenu')}
          </p>
          <div className="mobile-install-actions">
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
