// Session id, start folder and the resume command, each with a copy button (session window), and
// the one-click copy of the command (session rows). LOCAL ONLY: from this PC's usage index.
import { useState } from 'react';

import { OFFICE_COPIED_MS } from '../constants.js';
import { t } from '../i18n.js';
import { post } from '../mobile/api.js';
import { copyText, resumeCommand } from './resume.js';

/** [터미널에서 열기]: the PC opens WSL bash / PowerShell / Terminal.app already resuming it. */
function OpenTerminal({ id }: { id: string }) {
  const [done, setDone] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      data-open-terminal
      disabled={busy}
      title={t('resume.openTip')}
      onClick={() => {
        setBusy(true);
        void post('terminal', { id })
          .then(
            (r) => r.ok,
            () => false,
          )
          .then((ok) => {
            setBusy(false);
            setDone(ok);
            setTimeout(() => setDone(null), OFFICE_COPIED_MS);
          });
      }}
      className="self-start text-xs bg-btn-bg border-2 border-border rounded-none px-6 py-1 cursor-pointer hover:bg-btn-hover"
    >
      {done === null ? t('resume.open') : done ? t('resume.opened') : t('resume.openFailed')}
    </button>
  );
}

/** [복사] that says 복사됨 / 복사 실패 for a moment. `icon` = a compact ⧉ for a list row. */
export function CopyButton({
  text,
  title,
  icon,
  className = '',
}: {
  text: string;
  title?: string;
  icon?: boolean;
  className?: string;
}) {
  const [done, setDone] = useState<boolean | null>(null);
  return (
    <button
      type="button"
      data-copy={text}
      title={title}
      aria-label={title ?? t('resume.copy')}
      onClick={(e) => {
        e.stopPropagation();
        void copyText(text).then((ok) => {
          setDone(ok);
          setTimeout(() => setDone(null), OFFICE_COPIED_MS);
        });
      }}
      className={`shrink-0 text-xs bg-btn-bg border-2 border-border rounded-none cursor-pointer hover:bg-btn-hover ${icon ? 'px-4 leading-none py-1' : 'px-6 py-1'} ${className}`}
    >
      {done === null
        ? icon
          ? '⧉'
          : t('resume.copy')
        : done
          ? icon
            ? '✓'
            : t('resume.copied')
          : t('resume.failed')}
    </button>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-start gap-6 min-w-0">
      <span className="w-[84px] shrink-0 text-text-muted">{label}</span>
      <span className={`flex-1 min-w-0 break-all select-text ${mono ? 'font-mono' : ''}`}>
        {value}
      </span>
      <CopyButton text={value} />
    </div>
  );
}

/** The session window's strip under its header. */
export function ResumeDetails({
  provider,
  session,
  cwd,
  terminalId,
}: {
  provider: string;
  session: string;
  cwd?: string;
  terminalId?: string;
}) {
  return (
    <div
      data-resume={session}
      className="flex flex-col gap-4 px-8 py-6 border-b-2 border-border text-xs"
    >
      <Row label={t('resume.id')} value={session} mono />
      {cwd && <Row label={t('resume.cwd')} value={cwd} mono />}
      <Row label={t('resume.cmd')} value={resumeCommand(provider, session, cwd)} mono />
      <span className="text-text-muted">{t('resume.note')}</span>
      {terminalId && <OpenTerminal id={terminalId} />}
    </div>
  );
}
