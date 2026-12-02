// OS notifications, decided here on the server (so they work with no window open):
// - join/leave of the public office: diff of consecutive ticks' people by peerId;
// - this PC's own main agents: waiting for an answer (❗ / ask), all work finished (once,
//   never for a subagent/shell alone), stopped on an error; a user interrupt says nothing.
//   The phone's alerts come from the same events (onAgent), so both always agree;
// Pure watchers driven by `Notifier.tick` every SNAPSHOT_INTERVAL_MS (cli.ts); the
// body goes to the tray helper (tray.ts, base64 on its stdin) or, without one, the log.
import type { AgentView } from '../../../core/src/lan.js';
import { peerLabel, PUBLIC_VIEW } from '../../../core/src/lan.js';
import {
  NOTIFY_BODY_MAX,
  NOTIFY_CONTEXT_MAX,
  NOTIFY_NAME_MAX,
  NOTIFY_TITLE_MAX,
  NOTIFY_TITLE_SHORT_MAX,
  PRESENCE_LEAVE_GRACE_MS,
  PRESENCE_SETTLE_MS,
  SESSION_TTL_MS,
} from '../constants.js';
import type { AgentInfo, NotificationView, Scanner } from './scanner.js';

interface Person {
  peerId: string;
  account: string;
  nickname: string;
  self: boolean;
}

export interface PresenceChange {
  joined: string[];
  left: string[];
}

/** Clip to `max` code points (… when cut), whitespace runs → one space. */
export const clip = (s: string, max: number): string => {
  const cps = [...s.replace(/\s+/g, ' ').trim()];
  return cps.length > max ? `${cps.slice(0, max - 1).join('')}…` : cps.join('');
};

/**
 * Public office only. No timers: a leave is reported by the first tick at least
 * PRESENCE_LEAVE_GRACE_MS after it, dropped if the peer is back by then. After a
 * reset (start, view switch) people who show up within PRESENCE_SETTLE_MS of the
 * first tick are the baseline (peers are rediscovered over a few seconds).
 */
export class PresenceWatcher {
  view: string | null = null;
  /** peerId → label of the last tick; null = take the next one as the baseline. */
  private known: Map<string, string> | null = null;
  private since = 0;
  /** Gone but not reported yet. */
  private gone = new Map<string, { label: string; since: number }>();

  reset(view: string | null): void {
    this.view = view;
    this.known = null;
    this.gone.clear();
  }

  apply(people: Person[], now: number): PresenceChange {
    const out: PresenceChange = { joined: [], left: [] };
    if (this.view !== PUBLIC_VIEW) return out;
    const cur = new Map(people.filter((p) => !p.self).map((p) => [p.peerId, peerLabel(p)]));
    const known = this.known;
    this.known = cur;
    if (!known) {
      this.since = now;
      return out;
    }
    const settling = now - this.since < PRESENCE_SETTLE_MS;
    for (const [id, label] of cur) {
      if (known.has(id) || settling) continue;
      if (!this.gone.delete(id)) out.joined.push(label);
    }
    for (const [id, label] of known) if (!cur.has(id)) this.gone.set(id, { label, since: now });
    for (const [id, g] of this.gone) {
      if (cur.has(id)) this.gone.delete(id);
      else if (now - g.since >= PRESENCE_LEAVE_GRACE_MS) {
        out.left.push(g.label);
        this.gone.delete(id);
      }
    }
    return out;
  }
}

export interface AgentEvent {
  kind: 'waiting' | 'done' | 'error';
  /** `Claude #1`, as the office's name tag. */
  label: string;
  /** waiting: what it waits on (command, file…); error: the error message; '' if none. */
  context: string;
  /** done: the provider's completion time (a stable key for the phone), else unset. */
  at?: number;
  /** LOCAL ONLY (Scanner.info): session title / prompt and project folder. */
  title?: string;
  folder?: string;
  /** done: the agent's last reply (LOCAL ONLY), for the phone's alert body. */
  reply?: string;
}

const waiting = (v: AgentView): boolean => v.permission || v.act === 'ask';
/** Done = idle in the lounge: the room is debounced (ROOM_DEBOUNCE_MS), so a new turn
 *  starting right away never shows as finished — the same moment the office shows it. */
const idle = (v: AgentView): boolean => v.room === 'lounge' && v.act === 'idle';

interface Seen {
  waiting: boolean;
  idle: boolean;
  completedAt?: number;
  stopped: boolean;
}

/**
 * This PC's main agents (subagents/shells are not announced themselves). An agent seen
 * for the first time is the baseline (also everything at start); a closed session just
 * disappears. waiting: false→true once per wait. A turn's end is the main's OWN busy→idle
 * or its completion marker moving (a turn quicker than a tick), once per turn:
 * - stopped on an error → error (whatever its children do: nothing will pick them up);
 * - stopped by the user (Esc / aborted) → nothing (they are at the PC);
 * - else done, only when every subagent/shell of that session is idle or gone by then. A
 *   child finishing never announces anything: the main picks its result up and goes on,
 *   so the session is done when that later turn of the main ends.
 */
export class AgentWatcher {
  private last = new Map<string, Seen>();

  private readonly requests = new Map<string, { seen: Set<string>; lastSeen: number }>();
  constructor(private readonly startedAt = Date.now()) {}

  apply(
    views: NotificationView[],
    info: (id: string) => AgentInfo | undefined = () => undefined,
    nowMs = Date.now(),
  ): (AgentEvent & { id: string; requestKey?: string })[] {
    const out: (AgentEvent & { id: string; requestKey?: string })[] = [];
    const next = new Map<string, Seen>();
    // ponytail: a turn that ends while a child runs and is never resumed says nothing (Claude resumes on the child's result)
    const busyKids = new Set(views.filter((c) => !idle(c)).map((c) => c.parentId));
    for (const v of views) {
      // a peer's agent (an office snapshot entry carries `peer`) is never ours to announce
      if (v.kind !== 'main' || 'peer' in v) continue;
      const now: Seen = {
        waiting: waiting(v),
        idle: idle(v),
        completedAt: v.completedAt,
        stopped: !!v.stopped,
      };
      const prev = this.last.get(v.id);
      next.set(v.id, now);
      let newWait = now.waiting && !!prev && !prev.waiting;
      let history = this.requests.get(v.id);
      if (history) history.lastSeen = nowMs;
      if (now.waiting && v.request) {
        if (!history) {
          history = { seen: new Set(), lastSeen: nowMs };
          this.requests.set(v.id, history);
        }
        newWait = !history.seen.has(v.request.key) && v.request.at >= this.startedAt;
        history.seen.add(v.request.key);
      }
      if (!prev && !newWait) continue;
      const label = `${v.provider === 'claude' ? 'Claude' : 'Codex'} #${v.num.toString()}`;
      const ended =
        !!prev &&
        now.idle &&
        (!prev.idle ||
          (now.completedAt !== undefined && now.completedAt !== prev.completedAt) ||
          (now.stopped && !prev.stopped));
      const kind = newWait
        ? 'waiting'
        : !ended
          ? null
          : v.stopped
            ? v.stopped.error
              ? 'error'
              : null
            : busyKids.has(v.id)
              ? null
              : 'done';
      if (!kind) continue;
      const { title, folder } = info(v.id) ?? {};
      out.push({
        id: v.id,
        ...(newWait && v.request && { requestKey: v.request.key }),
        kind,
        label,
        context:
          kind === 'waiting' && v.permission
            ? v.target
            : kind === 'error'
              ? (v.stopped?.text ?? '')
              : '',
        ...(kind !== 'waiting' && v.completedAt !== undefined && { at: v.completedAt }),
        ...(kind === 'done' && v.reason && { reply: v.reason }),
        ...(title && { title }),
        ...(folder && { folder }),
      });
    }
    for (const [id, history] of this.requests)
      if (!next.has(id) && nowMs - history.lastSeen > SESSION_TTL_MS) this.requests.delete(id);
    this.last = next;
    return out;
  }
}

export type NotifyLang = 'ko' | 'en';

export function presenceText(lang: NotifyLang, c: PresenceChange): string[] {
  const out: string[] = [];
  for (const [names, verbKo, verbEn] of [
    [c.joined, '접속했습니다', 'joined'],
    [c.left, '나갔습니다', 'left'],
  ] as const) {
    if (names.length === 0) continue;
    const who =
      names.length === 1
        ? clip(names[0], NOTIFY_NAME_MAX)
        : lang === 'ko'
          ? `${names.length.toString()}명`
          : `${names.length.toString()} people`;
    out.push(
      lang === 'ko' ? `${who}${names.length === 1 ? ' 님' : ''}이 ${verbKo}` : `${who} ${verbEn}`,
    );
  }
  return out;
}

/**
 * One agent event. With a title: `Claude #1 · folder` + newline + `title — 응답을 기다립니다`;
 * `short` (several merged): one line `Claude #1 · short title — …`. No title: the label
 * (+ folder) and the verb on one line.
 */
export function agentText(lang: NotifyLang, e: AgentEvent, short = false): string {
  const ctx = e.context ? ` (${clip(e.context, NOTIFY_CONTEXT_MAX)})` : '';
  const head = e.folder ? `${e.label} · ${clip(e.folder, NOTIFY_NAME_MAX)}` : e.label;
  const ko = lang === 'ko';
  const verb =
    (e.kind === 'waiting'
      ? ko
        ? '응답을 기다립니다'
        : 'waiting for you'
      : e.kind === 'error'
        ? ko
          ? '오류로 멈췄습니다'
          : 'stopped on an error'
        : ko
          ? '작업을 마쳤습니다'
          : 'finished') + (e.kind === 'done' ? '' : ctx);
  if (!e.title) {
    if (ko) return `${head} — ${verb}`;
    const en = {
      waiting: 'is waiting for you',
      done: 'finished its work',
      error: 'stopped on an error',
    };
    return `${head} ${en[e.kind]}${e.kind === 'done' ? '' : ctx}`;
  }
  return short
    ? `${e.label} · ${clip(e.title, NOTIFY_TITLE_SHORT_MAX)} — ${verb}`
    : `${head}\n${clip(e.title, NOTIFY_TITLE_MAX)} — ${verb}`;
}

export interface NotifySettings {
  presence: boolean;
  agents: boolean;
}

export class Notifier {
  private readonly presence = new PresenceWatcher();
  private readonly agents: AgentWatcher;

  constructor(
    private readonly src: {
      view(): string;
      people(view: string): Person[];
      /** This PC's own agents: the Scanner itself (a class with private fields, so only a
       *  real Scanner fits — never the office snapshot with peers' agents). */
      local: Scanner;
      settings(): NotifySettings;
    },
    private readonly out: { lang: NotifyLang; notify(body: string): boolean },
    /** Every agent event, whatever the desktop settings (the phone has its own switch). */
    private readonly onAgent?: (
      kind: AgentEvent['kind'],
      id: string,
      label: string,
      key: string,
      note: { title?: string; folder?: string; detail?: string },
    ) => void,
  ) {
    this.agents = new AgentWatcher(src.local.observedSince);
  }

  /** One tick: watchers always run (so turning a setting on never fires stale news). */
  tick(now = Date.now()): void {
    const view = this.src.view();
    if (view !== this.presence.view) this.presence.reset(view); // start / another office: new baseline
    const people = this.src.people(view);
    const change = this.presence.apply(people, now);
    const { local } = this.src;
    const events = this.agents.apply(local.notificationViews(), (id) => local.info(id), now);
    if (change.joined.length + change.left.length + events.length === 0) return;
    for (const event of events)
      this.onAgent?.(
        event.kind,
        event.id,
        event.label,
        event.requestKey ?? String(event.at ?? now),
        {
          title: event.title,
          folder: event.folder,
          detail: event.kind === 'done' ? event.reply : event.context,
        },
      );
    const { lang } = this.out;
    const settings = this.src.settings();
    for (const body of settings.presence ? presenceText(lang, change) : []) this.send(body);
    if (settings.agents && events.length > 0) {
      this.send(events.map((e) => agentText(lang, e, events.length > 1)).join('\n'));
    }
  }

  private send(body: string): void {
    const text = [...body].slice(0, NOTIFY_BODY_MAX).join('');
    if (!this.out.notify(text)) console.log(`[Pixel Office] 알림: ${text}`);
  }
}
