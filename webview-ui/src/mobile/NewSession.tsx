import { useEffect, useRef, useState } from 'react';

import { t } from '../i18n.js';

interface Folder {
  id: string;
  path: string;
  where: string;
}
const MODES = ['acceptEdits', 'default', 'plan'] as const;

/** Start a new Claude/Codex session on the PC, in a recent session's folder only. */
export function NewSession() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [folder, setFolder] = useState('');
  const [provider, setProvider] = useState<'claude' | 'codex'>('claude');
  const [mode, setMode] = useState<(typeof MODES)[number]>('acceptEdits');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ key: string; request: string } | null>(null);
  useEffect(() => {
    if (!open) return;
    dialog.current?.showModal();
    setFolders(null);
    const controller = new AbortController();
    void fetch('/api/folders', { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(({ folders: list }: { folders: Folder[] }) => {
        setFolders(list);
        setFolder((f) => (list.some((x) => x.id === f) ? f : (list[0]?.id ?? '')));
      })
      .catch(() => !controller.signal.aborted && setFolders([]));
    return () => controller.abort();
  }, [open]);
  async function start() {
    if (busy || !folder || !text.trim()) return;
    setBusy(true);
    setStatus('');
    const key = JSON.stringify([folder, provider, mode, text]);
    if (attempt.current?.key !== key) attempt.current = { key, request: crypto.randomUUID() };
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder, provider, mode, text, request: attempt.current.request }),
      });
      if (!res.ok) {
        const { error } = await res.json().catch(() => ({ error: '' }));
        attempt.current = null;
        setStatus(
          error === 'busy'
            ? t('mobile.newBusy')
            : error === 'missing-cli'
              ? t('mobile.newMissingCli')
              : error === 'missing-folder'
                ? t('mobile.folderMissing')
                : t('mobile.deliveryError'),
        );
        return;
      }
      attempt.current = null;
      setText('');
      setStatus(t('mobile.newStarted'));
    } catch {
      setStatus(t('mobile.noResponse'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <button
        type="button"
        className="mobile-icon-button"
        aria-label={t('mobile.newSession')}
        title={t('mobile.newSession')}
        onClick={() => {
          setStatus('');
          setOpen(true);
        }}
      >
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="mobile-install-dialog mobile-new-session pixel-panel"
          aria-labelledby="new-session-title"
          onClose={() => setOpen(false)}
        >
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void start();
            }}
          >
            <h2 id="new-session-title">{t('mobile.newSession')}</h2>
            <fieldset>
              <legend>{t('mobile.newAgent')}</legend>
              {(['claude', 'codex'] as const).map((p) => (
                <label key={p}>
                  <input
                    type="radio"
                    name="provider"
                    checked={provider === p}
                    onChange={() => setProvider(p)}
                  />
                  {p === 'claude' ? 'Claude' : 'Codex'}
                </label>
              ))}
            </fieldset>
            <label htmlFor="new-folder">{t('mobile.newFolder')}</label>
            {folders === null ? (
              <p className="mobile-note">{t('mobile.checkingInput')}</p>
            ) : folders.length ? (
              <select id="new-folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {(f.where ? f.where + ' · ' : '') + f.path}
                  </option>
                ))}
              </select>
            ) : (
              <p className="mobile-note">{t('mobile.newNoFolders')}</p>
            )}
            <label htmlFor="new-mode">{t('mobile.newMode')}</label>
            <select
              id="new-mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as (typeof MODES)[number])}
            >
              {MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`mobile.mode.${m}`)}
                </option>
              ))}
            </select>
            <label htmlFor="new-prompt">{t('mobile.prompt')}</label>
            <textarea
              id="new-prompt"
              value={text}
              maxLength={6000}
              rows={4}
              disabled={busy}
              placeholder={t('mobile.placeholder')}
              onChange={(e) => setText(e.target.value)}
            />
            {status && <p role="status">{status}</p>}
            <div className="mobile-install-actions">
              <button type="button" onClick={() => dialog.current?.close()}>
                {t('mobile.close')}
              </button>
              <button disabled={busy || !folder || !text.trim()}>
                {busy ? t('mobile.sending') : t('mobile.newStart')}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
