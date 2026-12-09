// The usage panel's 세션 tab: this PC's past sessions, newest first, filtered by title/folder or
// (대화 내용까지) by what was said in them. A row opens its transcript; a body hit opens it at
// the match. LOCAL ONLY: findSessions → sessionsFound on the page's own socket.
import { useEffect, useRef, useState } from 'react';

import type { SessionsFound, UsageTopSession } from '../../../core/src/messages.js';
import {
  LAN_PROVIDER_BADGE_FG,
  LAN_PROVIDER_COLORS,
  SESSION_FIND_DEBOUNCE_MS,
  SESSION_RANK_INDENT_PX,
} from '../constants.js';
import { t } from '../i18n.js';
import { transport } from '../transport/index.js';
import { useLiveState } from './liveSessions.js';
import { Loading } from './Loading.js';
import { OpenTerminal } from './ResumeInfo.js';
import type { LiveState } from './transcript.js';
import { openPopout } from './transcriptWindows.js';
import { tokensText } from './usageSignals.js';

/** Active minutes as `1시간 20분` / `20분`. */
function activeText(min: number): string {
  const h = Math.floor(min / 60);
  return h
    ? t('sessions.hm', { h: String(h), m: String(min % 60) })
    : t('sessions.m', { m: String(min) });
}

const shortDate = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1)}/${String(d.getDate())}`;
};

export function SessionFinder() {
  const [q, setQ] = useState('');
  const [body, setBody] = useState(false);
  const [found, setFound] = useState<SessionsFound | null>(null);
  const asked = useRef({ q: '', body: false });
  /** The page [더 찾기] asked for (its cursor), until it arrives. */
  const [paging, setPaging] = useState<string | null>(null);
  const pagingRef = useRef<string | null>(null);

  useEffect(() => {
    const offMsg = transport.onMessage((msg) => {
      if (msg.type !== 'sessionsFound') return;
      // Only the answer to the latest question (a slow full-text search may trail).
      if (msg.q !== asked.current.q || msg.body !== asked.current.body) return;
      if (!msg.after) return setFound(msg);
      // A further page: appended to what is shown.
      if (msg.after !== pagingRef.current) return;
      pagingRef.current = null;
      setPaging(null);
      setFound((old) => (old ? { ...msg, sessions: [...old.sessions, ...msg.sessions] } : msg));
    });
    // A reconnect drops a pending answer (the server forgets the socket's search): ask again.
    const offState = transport.onStateChange((st) => {
      if (st === 'connected') transport.send({ type: 'findSessions', ...asked.current });
    });
    return () => {
      offMsg();
      offState();
    };
  }, []);
  useEffect(() => {
    const ask = { q: q.trim(), body: body && !!q.trim() };
    const timer = setTimeout(() => {
      asked.current = ask;
      pagingRef.current = null;
      setPaging(null);
      transport.send({ type: 'findSessions', ...ask });
    }, SESSION_FIND_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q, body]);

  const busy = !found || found.q !== q.trim() || found.body !== (body && !!q.trim());
  return (
    <div data-session-finder className="flex flex-col gap-8">
      {/* Stays at the top of the panel's scroll area; the negative margins cover its padding so
          rows scroll under it, not past it. */}
      <div
        data-session-search
        className="sticky top-0 z-10 flex items-center gap-8 -mx-12 -mt-12 px-12 pt-12 pb-8 bg-bg border-b-2 border-border"
      >
        <input
          type="search"
          value={q}
          maxLength={100}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.stopPropagation()}
          placeholder={t(body ? 'sessions.placeholderBody' : 'sessions.placeholder')}
          className="flex-1 min-w-0 px-6 py-2 text-sm bg-bg-dark text-text border-2 border-border rounded-none"
        />
        <label className="flex items-center gap-4 shrink-0 text-xs cursor-pointer select-none">
          <input type="checkbox" checked={body} onChange={(e) => setBody(e.target.checked)} />
          {t('sessions.body')}
        </label>
      </div>
      {busy && <Loading text={t('sessions.searching')} />}
      {found && !busy && found.sessions.length === 0 && (
        <div className="text-xs text-text-muted">{t('sessions.none')}</div>
      )}
      <div className="flex flex-col">
        {found?.sessions.map((s) => (
          <SessionRow key={s.key} s={s} find={found.body ? found.q : undefined} />
        ))}
      </div>
      {found?.next && !busy && (
        <button
          type="button"
          data-session-more
          disabled={paging !== null}
          onClick={() => {
            pagingRef.current = found.next!;
            setPaging(found.next!);
            transport.send({ type: 'findSessions', ...asked.current, after: found.next });
          }}
          className="self-start px-8 py-2 text-xs bg-btn-bg border-2 border-border rounded-none cursor-pointer hover:bg-btn-hover disabled:opacity-60"
        >
          {paging !== null
            ? t('sessions.searching')
            : t('sessions.findMore', { date: shortDate(Number(found.next.split(':')[0])) })}
        </button>
      )}
      {found?.more && !found.next && !busy && (
        <div className="text-xs text-text-muted">{t('sessions.more')}</div>
      )}
    </div>
  );
}

const LIVE_COLOR: Record<LiveState, string> = {
  working: 'var(--transcript-status-working)',
  waiting: 'var(--transcript-status-waiting)',
  done: 'var(--transcript-status-done)',
};

/** One session: provider, title, folder, date, tokens; activity and a search snippet below. */
export function SessionRow({
  s,
  rank,
  find,
}: {
  s: UsageTopSession;
  rank?: number;
  find?: string;
}) {
  const d = new Date(s.lastTs);
  const live = useLiveState(s.key);
  const stats =
    s.activeMin !== undefined && (s.tools || s.activeMin)
      ? [
          activeText(s.activeMin),
          t('sessions.tools', { n: String(s.tools ?? 0) }),
          t('sessions.edits', { n: String(s.edits ?? 0) }),
        ].join(' · ')
      : '';
  // [열기] opens a terminal on this PC: never on the phone (no hover, and not its PC).
  const canOpen = s.exists && document.documentElement.dataset.mobile !== 'true';
  const open = () => openPopout(`usage:${s.key}`, find);
  return (
    // A div, not a <button>: the [열기] button sits inside the row, as tall as its lines.
    <div
      role="button"
      tabIndex={0}
      data-session-row={s.key}
      onClick={open}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        open();
      }}
      title={s.exists ? undefined : t('usage.deleted')}
      className={`group flex items-stretch gap-6 w-full min-w-0 py-2 text-left text-sm cursor-pointer hover:bg-btn-hover ${s.exists ? '' : 'opacity-50'}`}
    >
      <span className="flex flex-col flex-1 min-w-0">
        <span className="flex items-center gap-6 w-full min-w-0">
          {rank !== undefined && (
            <span className="w-[20px] shrink-0 text-right text-text-muted font-mono">{rank}</span>
          )}
          <span
            className="shrink-0 px-2 text-2xs font-bold leading-normal"
            style={{
              background:
                s.provider === 'claude' || s.provider === 'codex'
                  ? LAN_PROVIDER_COLORS[s.provider]
                  : undefined,
              color: LAN_PROVIDER_BADGE_FG,
            }}
          >
            {s.provider === 'codex' ? 'Codex' : 'Claude'}
          </span>
          {live && (
            <span
              data-session-live={live}
              className={`shrink-0 px-2 text-2xs font-bold leading-normal border-2 ${live === 'working' ? 'transcript-status-busy' : ''}`}
              style={{ color: LIVE_COLOR[live], borderColor: LIVE_COLOR[live] }}
            >
              {t(`sessions.live.${live}`)}
            </span>
          )}
          <span className="truncate" title={s.exists ? s.title || s.folder : undefined}>
            {s.title || s.folder}
          </span>
          {s.title && s.folder && (
            <span className="shrink-0 max-w-[25%] truncate text-xs text-text-muted">
              {s.folder}
            </span>
          )}
          <span className="flex-1" />
          <span className="w-[56px] shrink-0 text-right font-mono">{tokensText(s.billable)}</span>
        </span>
        <span
          className="flex flex-col w-full min-w-0 text-xs text-text-muted"
          style={{ paddingLeft: rank !== undefined ? SESSION_RANK_INDENT_PX : 0 }}
        >
          <span className="flex gap-6 w-full min-w-0">
            <span data-session-stats className="flex-1 min-w-0 truncate">
              {stats}
            </span>
            <span data-session-date className="shrink-0">
              {`${String(d.getMonth() + 1)}/${String(d.getDate())}`}
            </span>
          </span>
          {s.snippet && (
            <span data-session-snippet className="truncate text-text">
              {s.snippet}
            </span>
          )}
        </span>
      </span>
      {canOpen && (
        <OpenTerminal
          id={`usage:${s.key}`}
          short
          className="self-stretch px-12 text-sm invisible group-hover:visible group-focus-within:visible"
        />
      )}
    </div>
  );
}
