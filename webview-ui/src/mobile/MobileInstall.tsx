import { useEffect, useRef, useState } from 'react';

import { Button } from '../components/ui/Button.js';
import { t } from '../i18n.js';
import { dismissInstall, promptInstall, shouldOfferInstall, useInstallMode } from '../pwa.js';

export function MobileInstall() {
  const mode = useInstallMode(false, 'mobile');
  const [open, setOpen] = useState(false);
  const [offerConnectionHelp, setOfferConnectionHelp] = useState(shouldOfferInstall);
  const [pending, setPending] = useState(false);
  const [incomplete, setIncomplete] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const visible = mode !== 'hidden' && (open || (offerConnectionHelp && mode === 'connection'));
  const [fingerprint, setFingerprint] = useState('');
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    void fetch('/PixelOffice-CA.cer', { method: 'HEAD', signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted)
          setFingerprint(res.ok ? (res.headers.get('X-PixelOffice-Fingerprint') ?? '') : '');
      })
      .catch(() => {
        if (!controller.signal.aborted) setFingerprint('');
      });
    return () => controller.abort();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, [visible]);

  function dismiss() {
    setOpen(false);
    setOfferConnectionHelp(false);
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
      <button
        type="button"
        className="mobile-icon-button"
        disabled={pending}
        aria-label={t('mobile.install')}
        title={t('mobile.install')}
        onClick={() => void install()}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
        </svg>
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
          {fingerprint && (
            <details className="mobile-cert-steps" open={mode === 'connection' || undefined}>
              <summary>{t('mobile.certificateGuide')}</summary>
              <p>{t('mobile.compareCA')}</p>
              <code className="break-all select-text">{fingerprint}</code>
              <a
                className="mobile-certificate-guide"
                href="/PixelOffice-CA.cer"
                download="PixelOffice-CA.cer"
              >
                {t('mobile.phoneDownloadCA')}
              </a>
              <h3>Android</h3>
              <p>{t('mobile.androidCA')}</p>
              <h3>iPhone</h3>
              <p>{t('mobile.iphoneCA')}</p>
              <p>{t('mobile.reopenAfterCA')}</p>
            </details>
          )}
          {mode === 'connection' && !fingerprint && <p>{t('mobile.installTrust')}</p>}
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
