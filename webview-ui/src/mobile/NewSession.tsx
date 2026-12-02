import './mobile.css';

import { useEffect, useRef, useState } from 'react';

import { t } from '../i18n.js';

interface Folder {
  id: string;
  name: string;
  path: string;
}
const MODES = ['acceptEdits', 'default', 'plan'] as const;

/** One folder row: tap the name to pick it, › to open it and pick below. */
function FolderRow({
  f,
  picked,
  onPick,
  onOpen,
}: {
  f: Folder;
  picked: boolean;
  onPick: () => void;
  onOpen?: () => void;
}) {
  return (
    <li className="mobile-folder-row">
      <button type="button" aria-pressed={picked} onClick={onPick}>
        {f.name}
      </button>
      {onOpen && (
        <button
          type="button"
          className="mobile-folder-open"
          aria-label={t('mobile.openFolder', { name: f.name })}
          onClick={onOpen}
        >
          ›
        </button>
      )}
    </li>
  );
}

/** Start a new Claude/Codex session on the PC, in a folder under one the desktop allowed.
 *  The trigger is a full-width row under the live agents (usage panel). */
export function NewSession() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  // Opened folders, outermost first; empty = the allowed roots.
  const [trail, setTrail] = useState<Folder[]>([]);
  const [list, setList] = useState<{ configured: boolean; folders: Folder[] } | null>(null);
  const [folder, setFolder] = useState<Folder | null>(null);
  const [provider, setProvider] = useState<'claude' | 'codex'>('claude');
  const [mode, setMode] = useState<(typeof MODES)[number]>('acceptEdits');
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const attempt = useRef<{ key: string; request: string } | null>(null);
  const at = trail.at(-1);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    setList(null);
    const controller = new AbortController();
    void fetch('/api/folders' + (at ? '?at=' + encodeURIComponent(at.id) : ''), {
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(setList)
      .catch(() => {
        if (controller.signal.aborted) return;
        if (!at) return setList({ configured: true, folders: [] });
        // Gone or no longer allowed: back to the roots.
        setStatus(t('mobile.newFolderGone'));
        setFolder(null);
        setTrail([]);
      });
    return () => controller.abort();
  }, [open, at]);
  async function start() {
    if (busy || !folder || !text.trim()) return;
    setBusy(true);
    setStatus('');
    const key = JSON.stringify([folder.id, provider, mode, text]);
    if (attempt.current?.key !== key) attempt.current = { key, request: crypto.randomUUID() };
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          folder: folder.id,
          provider,
          mode,
          text,
          request: attempt.current.request,
        }),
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
                ? t('mobile.newFolderGone')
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
        className="mobile-new-session-row"
        onClick={() => {
          setStatus('');
          setOpen(true);
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M12 5v14M5 12h14" />
        </svg>
        {t('mobile.newSession')}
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
            <span id="new-folder">{t('mobile.newFolder')}</span>
            <div className="mobile-folders" role="group" aria-labelledby="new-folder">
              <ul>
                {at && (
                  <li className="mobile-folder-row">
                    <button
                      type="button"
                      className="mobile-folder-open"
                      aria-label={t('mobile.folderUp')}
                      onClick={() => setTrail(trail.slice(0, -1))}
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      aria-pressed={folder?.id === at.id}
                      onClick={() => setFolder(at)}
                    >
                      {at.path}
                    </button>
                  </li>
                )}
                {list?.folders.map((f) => (
                  <FolderRow
                    key={f.id}
                    f={f}
                    picked={folder?.id === f.id}
                    onPick={() => setFolder(f)}
                    onOpen={() => setTrail([...trail, f])}
                  />
                ))}
              </ul>
              {list === null ? (
                <p className="mobile-note">{t('mobile.checkingInput')}</p>
              ) : !list.configured ? (
                <p className="mobile-note">{t('mobile.newNoRoots')}</p>
              ) : (
                !list.folders.length && <p className="mobile-note">{t('mobile.newEmptyFolder')}</p>
              )}
            </div>
            {folder && (
              <p className="mobile-note">{t('mobile.newPicked', { path: folder.path })}</p>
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
            <textarea
              id="new-prompt"
              aria-label={t('mobile.newPrompt')}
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
