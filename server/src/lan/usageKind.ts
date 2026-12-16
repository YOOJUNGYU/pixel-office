// What tokens were spent on: one tool call → its kind, one model call's tokens → shares per kind.
import type { UsageKind } from '../../../core/src/messages.js';
import { USAGE_CACHE_LOSS_MIN, USAGE_IMAGE_TOKENS } from '../constants.js';
import { classifyShell, shellEdit, shellZone } from './session.js';

export type Shares = Partial<Record<UsageKind, number>>;

/** Per-file state, kept with the fold: `pend` = estimated tokens the next model call will read
 *  (tool results, its own last output); `next` (Codex) = results of calls made by the response still counting. */
export interface KindFold {
  /** Everything attributed so far (sums to the file's billable total). */
  sum: Shares;
  calls: Record<string, [kind: UsageKind, turn: number]>;
  turn: number;
  pend: Shares;
  next: Shares;
  /** The context's size at the last model call (none yet: undefined). */
  ctx?: number;
  /** Codex: the first tool the current response called. */
  out?: UsageKind;
  /** The last shell command's kind: polling a running one counts as the same work. */
  shell: UsageKind;
}
export const newKinds = (): KindFold => ({
  sum: {},
  calls: {},
  turn: 0,
  pend: {},
  next: {},
  shell: 'run',
});

const EDIT = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'apply_patch']);
const READ = new Set(['Read', 'NotebookRead', 'Grep', 'Glob', 'LS', 'view_image']);
const SHELL = new Set(['Bash', 'PowerShell', 'shell', 'exec_command', 'local_shell_call']);
const POLL = new Set(['BashOutput', 'TaskOutput', 'KillShell', 'Monitor', 'write_stdin']);
const WEB = /^(?:WebSearch|WebFetch|web_search|web__run)$|web_?search|web_?fetch|tavily|firecrawl/i;
/** Browser drivers: an agent looking at the running app. */
const BROWSER = /playwright|puppeteer|chrome|browser|devtools|selenium/i;
/** Documents, tables, logs and pictures, as opposed to source code. */
const DATA_FILE =
  /\.(?:csv|tsv|xlsx?|pdf|hwpx?|docx?|pptx?|parquet|jsonl|log|md|mdx|txt|png|jpe?g|gif|webp)\b/i;
const DATA_CMD = /\b(?:psql|mysql|sqlite3|duckdb|mongosh|redis-cli|jq|bq)\b/;
const REMOTE_URL = /\b(?:curl|wget)\b[^|;&]*https?:\/\/(?!localhost\b|127\.|0\.0\.0\.0|\[::1\]|\$)/;

function shellKind(cmd: string): UsageKind {
  if (shellEdit(cmd) !== null) return 'code';
  if (REMOTE_URL.test(cmd)) return 'web';
  const reads = classifyShell(cmd) === 'library';
  const zone = reads ? 'run' : shellZone(cmd);
  if (zone === 'test') return 'test';
  if (zone === 'run' && (DATA_CMD.test(cmd) || DATA_FILE.test(cmd))) return 'data';
  return reads ? 'read' : 'run';
}

/** A tool call's kind; `cmd` = its shell command, `file` = the file it reads. */
export function toolKind(k: KindFold, name: string, cmd: string, file: string): UsageKind {
  if (SHELL.has(name)) return (k.shell = shellKind(cmd));
  if (POLL.has(name)) return k.shell;
  if (EDIT.has(name)) return 'code';
  if (READ.has(name)) return name === 'view_image' || DATA_FILE.test(file) ? 'data' : 'read';
  if (WEB.test(name)) return 'web';
  return BROWSER.test(name) ? 'test' : 'other';
}

export const addShares = (to: Shares, d: Shares, sign = 1): void => {
  for (const [k, n] of Object.entries(d) as Array<[UsageKind, number]>)
    to[k] = (to[k] ?? 0) + sign * n;
};

/** A new model call: calls nobody answered (interrupted) are forgotten. */
export function nextTurn(k: KindFold): void {
  k.turn++;
  for (const [id, [, turn]] of Object.entries(k.calls)) if (turn < k.turn - 1) delete k.calls[id];
}

/** A tool result: its estimated tokens wait for the model call that reads it. */
export function noteResult(k: KindFold, callId: string, content: unknown, codex: boolean): void {
  const call = k.calls[callId];
  if (!call) return;
  delete k.calls[callId];
  addShares(codex && call[1] === k.turn ? k.next : k.pend, { [call[0]]: sizeOf(content) });
}
function sizeOf(content: unknown): number {
  if (typeof content === 'string') return estimate(content);
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const b of content as Array<{ type?: unknown; text?: unknown } | null>) {
    if (typeof b?.text === 'string') n += estimate(b.text);
    else if (b?.type === 'image' || b?.type === 'input_image') n += USAGE_IMAGE_TOKENS;
  }
  return n;
}
/** ponytail: no tokenizer — code runs about 3 characters a token, Korean about 1. */
function estimate(text: string): number {
  let wide = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) > 0x7f) wide++;
  return Math.ceil((text.length - wide) / 3) + wide;
}

/** Splits the `incoming` tokens a model call read anew. What the cache lost (`ctx` was bigger than
 *  what was `cached`: it expired, or the context was compacted) and a file's first call (system
 *  prompt, tools, instructions) = context; then what waited — tool results and the call before's
 *  own output — by size; the rest (prompts, reminders) = chat. */
export function takePending(k: KindFold, incoming: number, cached: number): Shares {
  const lost = k.ctx === undefined ? incoming : k.ctx - cached;
  const context = lost > USAGE_CACHE_LOSS_MIN || k.ctx === undefined ? Math.min(incoming, lost) : 0;
  const out: Shares = { context };
  let rest = incoming - context;
  const waiting = Object.values(k.pend).reduce((a, b) => a + b, 0);
  const scale = waiting > rest ? rest / waiting : 1;
  for (const [kind, n] of Object.entries(k.pend) as Array<[UsageKind, number]>) {
    const part = Math.floor(n * scale);
    out[kind] = (out[kind] ?? 0) + part;
    rest -= part;
  }
  addShares(out, { chat: rest });
  k.ctx = incoming + cached;
  k.pend = k.next;
  k.next = {};
  return out;
}
