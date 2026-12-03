import * as path from 'node:path';

import type { Act, Room } from '../../../core/src/lan.js';
import { isFailure } from '../../../core/src/lan.js';
import {
  CLAUDE_CONTEXT_WINDOW,
  CLAUDE_CONTEXT_WINDOW_LARGE,
  ERROR_TEXT_MAX,
  FAIL_SHOW_MS,
} from '../constants.js';
import type { SessionState } from './session.js';
import {
  addDiff,
  classifyShell,
  isPrompt,
  lineDiff,
  lineTime,
  notePrompt,
  programName,
  setActivity,
  setIdle,
  setThinking,
  shellEdit,
  shellZone,
  todoOf,
} from './session.js';

type Input = Record<string, unknown>;
interface Block {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  input?: Input;
  tool_use_id?: string;
  content?: unknown;
  is_error?: unknown;
}

interface Turn {
  tools: Map<
    string,
    { name: string; input: Input; target: string; brief: string; resolved?: boolean }
  >;
}
/** per-session turn memory (tool_use ids of the current turn) */
const turns = new WeakMap<SessionState, Turn>();
const turnOf = (s: SessionState): Turn => {
  let t = turns.get(s);
  if (!t) turns.set(s, (t = { tools: new Map() }));
  return t;
};

/** Permission modes that never stop for an approval prompt (`auto`: a classifier decides,
 *  `dontAsk`: refused instead of asked) — a silent tool there is just a long one. */
const NO_PROMPT_MODES = new Set(['bypassPermissions', 'auto', 'dontAsk']);
export const setPermissionMode = (s: SessionState, mode: string): void => {
  s.bypass = NO_PROMPT_MODES.has(mode);
};
/** A Bash result that left a shell running: `run_in_background`, a call past its timeout that
 *  Claude moved to the background, or one the user backgrounded by hand (Ctrl+B). */
const BG_RE =
  /^Command (?:running in background with ID|did not complete within .*? moved to the background \(ID|was manually backgrounded by user with ID): ([\w-]+)/;
const TASK_ID_RE = /<task-id>([^<]+)<\/task-id>/;
const OUTPUT_RE = /Output is being written to: (.+?\.output)(?=[.\s]|$)/;
const DONE_RE = /<status>(completed|failed|killed)<\/status>/;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
/** Whitespace collapsed, at most `n` chars; a cut ends in … so the viewer knows. */
const clip = (v: string, n: number): string => {
  const t = v.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const basename = (p: unknown): string => str(p).split(/[\\/]/).pop() ?? '';
const textOf = (c: unknown): string =>
  typeof c === 'string'
    ? c
    : Array.isArray(c)
      ? c.map((b: Block) => (b?.type === 'text' ? str(b.text) : '')).join('\n')
      : '';

/** [room, act, target, exempt, brief (default target)] */
function describe(name: string, i: Input): [Room, Act, string, boolean, string?] {
  switch (name) {
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return ['coding', 'edit', basename(i.file_path ?? i.notebook_path), false];
    case 'Read':
      return ['library', 'read', basename(i.file_path), false];
    case 'Grep':
      return ['library', 'search', str(i.pattern), false];
    case 'Glob':
      return ['library', 'find', str(i.pattern), false];
    case 'WebSearch':
      return ['library', 'web', str(i.query), false];
    case 'WebFetch':
      return ['library', 'fetch', str(i.url), false];
    case 'Bash':
    case 'PowerShell': {
      const room = name === 'Bash' ? classifyShell(str(i.command)) : 'server';
      if (room === 'coding') {
        // editing through the shell: shown like an Edit, by the file when it can be told
        const file = shellEdit(str(i.command)) || str(i.description);
        return ['coding', 'edit', file || str(i.command).slice(0, 80), false];
      }
      return [
        room,
        room === 'library' ? 'read' : 'run',
        str(i.description) || str(i.command).slice(0, 80),
        false,
        str(i.description) || programName(str(i.command)),
      ];
    }
    case 'Task':
    case 'Agent':
      return ['lounge', 'delegate', str(i.description), true];
    case 'AskUserQuestion':
    case 'ExitPlanMode':
      return ['lounge', 'ask', '', true];
    // Keeping the plan / task list: part of the coding work.
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate':
      return ['coding', 'tool', name, false];
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) return ['library', 'mcp', `${mcp[1]}:${mcp[2]}`, false];
  // Everything else (Skill, ToolSearch, LSP, BashOutput, Monitor, EnterPlanMode, new tools):
  // looking things up — never left in the room of the previous step.
  return ['library', 'tool', name, false];
}

function onAssistant(s: SessionState, content: Block[], now: number, more = false): void {
  let sawTool = false;
  for (const b of content) {
    if (b?.type === 'text' && str(b.text).trim()) {
      s.reason = clip(str(b.text), 200);
    } else if (b?.type === 'tool_use' && typeof b.name === 'string') {
      sawTool = true;
      if (b.id && turnOf(s).tools.get(b.id)?.resolved) continue;
      const input = b.input && typeof b.input === 'object' ? b.input : {};
      if (b.name === 'KillShell' || b.name === 'TaskStop') {
        s.shells.delete(str(input.shell_id ?? input.task_id));
        continue;
      }
      if (b.name === 'SendMessage' && str(input.to)) s.talkTo = { to: str(input.to), at: now };
      // ponytail: TaskCreate/TaskUpdate (delta-only task tools) not counted — no local sample to pin their shape
      if (b.name === 'TodoWrite' && Array.isArray(input.todos))
        s.todo = todoOf(input.todos.map((x) => str((x as { status?: unknown } | null)?.status)));
      const [room, act, target, exempt, brief = target] = describe(b.name, input);
      const clipped = clip(target, 120);
      const briefClipped = clip(brief, 120);
      if (b.id)
        turnOf(s).tools.set(b.id, { name: b.name, input, target: clipped, brief: briefClipped });
      if (s.act === 'ask' && s.permission && act !== 'ask') continue;
      setActivity(s, room, act, clipped, now, briefClipped);
      if (room === 'server') s.zone = shellZone(str(input.command));
      if (b.name === 'AskUserQuestion' || b.name === 'ExitPlanMode') s.permission = true;
      s.pendingTool = { id: b.id, at: s.lineAt, name: b.name, since: now, exempt };
    }
  }
  // A text the model follows with a tool (`stop_reason: 'tool_use'`; Claude Desktop writes no
  // turn_duration, so a long think after it looked like the turn's end) is never the reply.
  // Dated by the line itself: a replayed tail (a Desktop session re-opened by an appended
  // non-turn line) must not come back busy and then announce the old reply as a new "done".
  if (!sawTool && !more && content.some((b) => b?.type === 'text')) s.textOnlyAt = s.lineAt;
}

/** Background tasks that finished (`<task-notification>`s, several may come batched) leave. */
function endShells(s: SessionState, text: string): void {
  for (const part of text.split('<task-notification>')) {
    const id = TASK_ID_RE.exec(part)?.[1];
    if (id && DONE_RE.test(part)) s.shells.delete(id);
  }
}

function onUser(s: SessionState, content: unknown, now: number, meta: boolean): void {
  const results = Array.isArray(content)
    ? (content as Block[]).filter((b) => b?.type === 'tool_result')
    : [];
  if (results.length) {
    // Parallel tool results and Desktop metadata can arrive while a question is still open.
    if (
      !s.pendingTool?.id ||
      results.some((r) => !r.tool_use_id || r.tool_use_id === s.pendingTool?.id)
    ) {
      s.pendingTool = null;
      if (s.act === 'ask') setThinking(s, now);
      s.permission = false;
    }
    for (const r of results) {
      const text = textOf(r.content);
      const id = BG_RE.exec(text.trimStart())?.[1];
      const call = turnOf(s).tools.get(str(r.tool_use_id));
      if (call) call.resolved = true;
      const command = call?.name === 'Bash' ? str(call.input.command) : '';
      if (r.is_error === true && isFailure(text, command)) s.failUntil = now + FAIL_SHOW_MS;
      if (call && r.is_error !== true) addDiff(s, editDiff(call.name, call.input));
      if (id && call?.name === 'Bash') {
        s.shells.set(id, {
          target: call.target,
          brief: call.brief,
          since: s.lineAt,
          zone: shellZone(str(call.input.command)),
          command: str(call.input.command),
          output: shellOutput(OUTPUT_RE.exec(text)?.[1], id),
        });
      }
    }
    return;
  }
  const text = textOf(content);
  if (!meta) notePrompt(s, text);
  endShells(s, text);
  // Esc: no turn_duration follows
  if (text.trimStart().startsWith('[Request interrupted')) {
    s.stopped = { error: false, text: '' };
    return setIdle(s, now);
  }
  if (meta || !isPrompt(text)) return;
  // new turn
  s.pendingTool = null;
  s.turnEnded = false;
  s.completedAt = undefined;
  s.stopped = undefined;
  s.permission = false;
  s.textOnlyAt = null;
  s.reason = '';
  turnOf(s).tools.clear();
  // A prompt from the user: thinking until the first tool (or the reply) shows up.
  setThinking(s, now);
}

const tokens = (v: unknown): number => (typeof v === 'number' && v >= 0 ? Math.floor(v) : 0);

/** The context now = everything the last call read (fresh + cache written + cache read). */
function noteUsage(s: SessionState, u: Record<string, unknown> | undefined): void {
  if (!u) return;
  const used =
    tokens(u.input_tokens) +
    tokens(u.cache_creation_input_tokens) +
    tokens(u.cache_read_input_tokens);
  if (!used) return;
  // ponytail: the window is guessed (not in the transcript); a 1M model below 200k shows as 200k
  const big =
    used > CLAUDE_CONTEXT_WINDOW || s.local.context?.window === CLAUDE_CONTEXT_WINDOW_LARGE;
  s.local.context = { used, window: big ? CLAUDE_CONTEXT_WINDOW_LARGE : CLAUDE_CONTEXT_WINDOW };
}

/** Lines an edit tool changed (counted once its result came back without an error). */
function editDiff(name: string, input: Input): { add: number; del: number } {
  if (name === 'Edit') return lineDiff(str(input.old_string), str(input.new_string));
  if (name === 'Write') return lineDiff('', str(input.content)); // ponytail: an overwrite's old lines are unknown
  if (name === 'MultiEdit' && Array.isArray(input.edits)) {
    const d = { add: 0, del: 0 };
    for (const e of input.edits as Input[]) {
      const one = lineDiff(str(e?.old_string), str(e?.new_string));
      d.add += one.add;
      d.del += one.del;
    }
    return d;
  }
  return { add: 0, del: 0 };
}

/** Apply one line of a Claude Code session JSONL to the session state. */
export function applyClaudeLine(s: SessionState, line: string, now: number): void {
  let rec: {
    type?: string;
    subtype?: string;
    message?: { content?: unknown; usage?: Record<string, unknown>; stop_reason?: unknown };
    permissionMode?: unknown;
    isMeta?: unknown;
    isApiErrorMessage?: unknown;
    cwd?: unknown;
    customTitle?: unknown;
    aiTitle?: unknown;
    timestamp?: unknown;
    content?: unknown;
    attachment?: { prompt?: unknown };
  };
  try {
    rec = JSON.parse(line);
  } catch {
    return;
  }
  if (!rec || typeof rec !== 'object') return;
  s.lastLineAt = now;
  s.lineAt = lineTime(rec.timestamp, now);
  // `permission-mode` records and user records carry the current mode
  if (typeof rec.permissionMode === 'string') setPermissionMode(s, rec.permissionMode);
  // local only (notifications): cwd, titles — see SessionState.local
  if (typeof rec.cwd === 'string') s.local.cwd = rec.cwd;
  if (rec.type === 'custom-title' && typeof rec.customTitle === 'string') {
    s.local.customTitle = rec.customTitle.trim();
  } else if (rec.type === 'ai-title' && typeof rec.aiTitle === 'string') {
    s.local.aiTitle = rec.aiTitle.trim();
  }
  // A task that ends mid-turn is queued: its notification is only in a `queue-operation`
  // (`content`) and a `queued_command` attachment (`prompt`), never a user message.
  for (const text of [rec.content, rec.attachment?.prompt]) {
    if (typeof text === 'string') endShells(s, text);
  }
  const content = rec.message?.content;
  if (rec.type === 'assistant') noteUsage(s, rec.message?.usage);
  if (rec.type === 'assistant' && Array.isArray(content)) {
    onAssistant(s, content, now, rec.message?.stop_reason === 'tool_use');
    if (rec.message?.stop_reason === 'end_turn') s.completedAt ??= s.lineAt;
    // Claude Code gave up on the API (retries exhausted, auth, overload…): the turn stops here.
    if (rec.isApiErrorMessage === true) {
      s.stopped = { error: true, text: textOf(content).slice(0, ERROR_TEXT_MAX) };
      setIdle(s, now);
      s.completedAt ??= s.lineAt;
    }
  } else if (rec.type === 'user') onUser(s, content, now, rec.isMeta === true);
  else if (rec.type === 'system' && rec.subtype === 'turn_duration') {
    setIdle(s, now);
    s.completedAt ??= s.lineAt;
  }
}

/** Claude's background-shell output file, only in its own shape (absolute, `tasks/<id>.output`):
 *  the path comes from transcript text, so nothing else is ever opened through it. */
export function shellOutput(file: string | undefined, id: string): string | undefined {
  if (!file || !path.isAbsolute(file)) return undefined;
  if (path.basename(file) !== `${id}.output`) return undefined;
  return path.basename(path.dirname(file)) === 'tasks' ? file : undefined;
}

/** A Linux path from a WSL session, as this (Windows) PC reaches it: through the same
 *  `\\wsl.localhost\<distro>` (or `\\wsl$\<distro>`) share the session file was found on.
 *  Anything else is returned as is. */
export function hostPath(sessionFile: string, file: string): string {
  const share = /^(\\\\wsl(?:\.localhost|\$)\\[^\\]+)\\/i.exec(sessionFile)?.[1];
  return share && file.startsWith('/') ? share + file.replace(/\//g, '\\') : file;
}
