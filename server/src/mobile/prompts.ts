import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, existsSync, openSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

import type { Provider } from '../../../core/src/lan.js';
import { LAYOUT_FILE_DIR } from '../constants.js';
import { domainOf } from '../lan/liveness.js';
import { lastMatch, type TranscriptSource } from '../lan/scanner.js';
import { channelAddress, type PermissionRequest, uuid } from './claudeChannel.js';

const run = promisify(execFile);
type Lookup = (id: string) => TranscriptSource | undefined;

/** Where a transcript lives: this OS, or a WSL distro's own account (only its home's files). */
function place(file: string) {
  const domain = domainOf(file);
  if (domain === 'local') return { domain };
  const wslHome =
    /^(\\\\wsl(?:\.localhost|\$)\\[^\\]+\\home\\([^\\]+))\\\.(?:claude|codex)\\/i.exec(file);
  return wslHome ? { domain, home: wslHome[1], user: wslHome[2] } : undefined;
}
type Place = { domain: string; user?: string };

function target(lookup: Lookup, id: string) {
  const key = id.replace(/^usage:/, '');
  if (!uuid.test(key)) return;
  const source = lookup(id);
  if (!source || source.kind !== 'main') return;
  const at = place(source.file);
  if (!at) return;
  if (source.provider === 'claude') {
    const channel = channelAddress(key, at.home);
    if (channel) return { mode: 'channel' as const, channel, domain: at.domain };
  }
  const rest = { key, domain: at.domain, user: at.user, file: source.file };
  return source.provider === 'claude'
    ? { mode: 'resume' as const, ...rest }
    : { mode: 'queue' as const, ...rest };
}
type Target = NonNullable<ReturnType<typeof target>>;

// Claude's own permission modes; anything else in a transcript is not passed on.
const CLAUDE_MODES = new Set([
  'default',
  'acceptEdits',
  'plan',
  'bypassPermissions',
  'auto',
  'dontAsk',
]);
const MODE_RE = /"permissionMode":"(\w+)"/g;
const CWD_RE = /"cwd":"((?:[^"\\]|\\.)*)"/g;
const LOG_MAX_BYTES = 1 << 20;
// A new session's permission mode, chosen on the phone (bypassPermissions is never offered).
const NEW_MODES = new Set(['default', 'acceptEdits', 'plan']);
const FOLDER_SCAN = 60;
const FOLDER_MAX = 15;
const MAX_RUNNING = 4;
interface Folder {
  id: string;
  dir: string;
  domain: string;
  user?: string;
}
const EARLY_EXIT_MS = 3000;
// Runs the CLI as the distro's default account, only for that account's own transcripts.
const WSL_SCRIPT =
  'test "$(id -un)" = "$1" || exit 1; c=$2; shift 2; PATH="$HOME/.local/bin:$PATH"; ' +
  'if ! command -v "$c" >/dev/null && [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi; exec "$c" "$@"';
const JS_ENTRY = {
  codex: 'node_modules/@openai/codex/bin/codex.js',
  claude: 'node_modules/@anthropic-ai/claude-code/cli.js',
};

/** The CLI to run for `t`: inside its WSL distro, or this OS's install (npm's Windows launcher
 *  is a .cmd file, so its JS entry is run directly, without cmd.exe). */
function cli(name: Provider, t: Place, args: string[], cwd?: string) {
  if (t.domain !== 'local') {
    if (!t.user) throw new Error('unsupported-account');
    const at = cwd ? ['--cd', cwd] : [];
    return {
      command: 'wsl.exe',
      args: [
        '-d',
        t.domain,
        ...at,
        '--exec',
        'bash',
        '-lc',
        WSL_SCRIPT,
        'pixel-office',
        t.user,
        name,
        ...args,
      ],
    };
  }
  const dirs = [
    ...(process.env.PATH ?? '').split(path.delimiter),
    path.join(homedir(), '.local', 'bin'),
  ];
  if (process.platform === 'win32') {
    const exe = dirs.map((d) => path.join(d, name + '.exe')).find((f) => existsSync(f));
    if (exe) return { command: exe, args };
    const js = dirs.map((d) => path.join(d, JS_ENTRY[name])).find((f) => existsSync(f));
    if (js) return { command: process.execPath, args: [js, ...args] };
    throw new Error('missing-cli');
  }
  // A login agent's PATH is minimal: fall back to the native installer's ~/.local/bin.
  const found = dirs.map((d) => path.join(d, name)).find((f) => existsSync(f));
  return { command: found ?? name, args };
}

type ChannelTarget = Extract<Target, { mode: 'channel' }>;
/** One authenticated call to a session's channel. The listener must first prove it holds the
 *  token (HMAC of a fresh challenge), so a process that took over the port never sees it. WSL
 *  distributions may use a separate loopback network: curl runs in the channel's distro, the
 *  body travels on stdin and is never interpreted by a shell. */
async function channelCall(t: ChannelTarget, route: '/' | '/permission', body?: string) {
  const { port, token } = t.channel;
  const base = 'http://127.0.0.1:' + port.toString();
  const challenge = '/challenge/' + randomBytes(16).toString('hex');
  const proof = createHmac('sha256', token).update(challenge).digest('hex');
  if (t.domain === 'local') {
    const opts = { signal: AbortSignal.timeout(5000), redirect: 'error' as const };
    const check = await fetch(base + challenge, opts);
    if (!check.ok || (await check.text()) !== proof) throw new Error('channel-offline');
    const res = await fetch(base + route, {
      ...opts,
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: 'Bearer ' + token },
      body,
    });
    if (!res.ok) throw new Error('channel-offline');
    return res.text();
  }
  const args = [
    '-d',
    t.domain,
    '--exec',
    'curl',
    '--noproxy',
    '*',
    '--fail',
    '--silent',
    '--max-time',
    '5',
  ];
  const check = await run('wsl.exe', [...args, base + challenge], {
    windowsHide: true,
    timeout: 6000,
    maxBuffer: 512,
  });
  if (check.stdout !== proof) throw new Error('channel-offline');
  const call = run(
    'wsl.exe',
    [
      ...args,
      '-H',
      'Authorization: Bearer ' + token,
      ...(body === undefined ? [] : ['--data-binary', '@-']),
      base + route,
    ],
    { windowsHide: true, timeout: 6000, maxBuffer: 65536 },
  );
  call.child.stdin?.on('error', () => {});
  call.child.stdin?.end(body ?? '');
  return (await call).stdout;
}

export class MobilePrompts {
  // Keep a receipt across socket reconnects and rapid double-submits, scoped to this device.
  private receipts = new Map<
    string,
    { id: string; text: string; result: Promise<string>; at: number }
  >();
  private busy = new Set<string>();
  /** Headless Claude runs still working, per session: one at a time. */
  private running = new Map<string, ChildProcess>();
  /** Folders offered for a new session (from the last `folders()`), by id. */
  private known = new Map<string, Folder>();
  constructor(
    private lookup: Lookup,
    private opts: {
      /** The session's live state on the PC (none = no agent shows it). A busy one never gets a
       *  second agent beside it. */
      state?: (session: string) => 'working' | 'waiting' | 'idle' | undefined;
      /** Main transcripts of recent sessions, newest first. */
      recent?: () => { file: string; provider: Provider }[];
      logFile?: string;
    } = {},
  ) {}
  private busyOnPc(session: string) {
    const s = this.opts.state?.(session);
    return s === 'working' || s === 'waiting';
  }
  /** What the phone's composer shows for a session. */
  async status(id: string) {
    const mode = target(this.lookup, id)?.mode ?? 'read';
    const state = this.opts.state?.(id.replace(/^usage:/, ''));
    return {
      mode,
      ...(state && { state }),
      ...(state === 'waiting' && { requests: await this.requests(id) }),
    };
  }
  mode(id: string) {
    return target(this.lookup, id)?.mode ?? 'read';
  }
  /** Tool approvals the session's channel relayed and still waits on (none without a channel). */
  async requests(id: string): Promise<PermissionRequest[]> {
    const t = target(this.lookup, id);
    if (t?.mode !== 'channel') return [];
    try {
      const list: unknown = JSON.parse(await channelCall(t, '/permission'));
      return Array.isArray(list) ? (list as PermissionRequest[]) : [];
    } catch {
      return [];
    }
  }
  async decide(id: string, requestId: string, behavior: 'allow' | 'deny') {
    const t = target(this.lookup, id);
    if (t?.mode !== 'channel') throw new Error('read-only');
    await channelCall(t, '/permission', JSON.stringify({ request_id: requestId, behavior }));
  }
  async send(device: string, request: string, id: string, text: string) {
    const key = device + request;
    for (const [k, r] of this.receipts) if (Date.now() - r.at > 600000) this.receipts.delete(k);
    const old = this.receipts.get(key);
    if (old) {
      if (old.id !== id || old.text !== text) throw new Error('request-conflict');
      return old.result;
    }
    const t = target(this.lookup, id);
    if (!t) throw new Error('read-only');
    const session = id.replace(/^usage:/, '');
    if (
      this.busy.has(session) ||
      this.running.has(session) ||
      (t.mode === 'resume' && this.busyOnPc(session)) ||
      this.receipts.size >= 256
    )
      throw new Error('busy');
    this.busy.add(session);
    const result = this.deliver(t, text).finally(() => this.busy.delete(session));
    this.receipts.set(key, { id, text, result, at: Date.now() });
    return result;
  }
  private async deliver(t: Target, text: string) {
    if (t.mode === 'channel') {
      await channelCall(t, '/', text);
      return 'channel';
    }
    if (t.mode === 'resume') return this.resume(t, text);
    const { command, args } = cli('codex', t, [
      'queue',
      '--thread',
      t.key,
      '--resume',
      '--message=' + text,
    ]);
    const { stdout, stderr } = await run(command, args, {
      timeout: 20000,
      maxBuffer: 65536,
      windowsHide: true,
    });
    // queue persists the prompt even when the optional wake-up fails.
    return /warn.*resum|resum.*fail|failed to (wake|start)/i.test(stdout + stderr)
      ? 'queued-offline'
      : 'queued';
  }
  /** A Claude session without a channel: `claude -p --resume` in the session's folder, with the
   *  session's own permission mode, appends the turn to the same transcript (the phone follows
   *  it there). A terminal still showing the session does not see this turn. */
  private async resume(t: Extract<Target, { mode: 'resume' }>, text: string) {
    const end = (await stat(t.file)).size;
    const [cwd, mode] = await Promise.all([
      lastMatch(t.file, end, CWD_RE),
      lastMatch(t.file, end, MODE_RE),
    ]);
    const dir = cwd && (JSON.parse('"' + cwd + '"') as string);
    if (!dir || (t.domain === 'local' && !existsSync(dir))) throw new Error('missing-folder');
    const args = ['-p', '--resume', t.key];
    if (mode && CLAUDE_MODES.has(mode)) args.push('--permission-mode', mode);
    await this.launch('claude', t, args, dir, text, t.key);
    return 'resumed';
  }
  /** Runs `name` in `dir` with the prompt on stdin, in the background (output to the log).
   *  A missing CLI, a bad flag or an unknown session fails at once; a turn runs on. */
  private async launch(
    name: Provider,
    at: Place,
    args: string[],
    dir: string,
    text: string,
    key: string,
  ) {
    const c = cli(name, at, args, dir);
    const file = this.opts.logFile ?? path.join(homedir(), LAYOUT_FILE_DIR, 'mobile-agents.log');
    let log: number;
    try {
      log = openSync(file, statSync(file).size > LOG_MAX_BYTES ? 'w' : 'a', 0o600);
    } catch {
      log = openSync(file, 'a', 0o600);
    }
    let child: ChildProcess;
    try {
      child = spawn(c.command, c.args, {
        cwd: at.domain === 'local' ? dir : undefined,
        stdio: ['pipe', log, log],
        windowsHide: true,
      });
    } finally {
      closeSync(log);
    }
    this.running.set(key, child);
    const done = new Promise<number>((resolve) => {
      child.once('error', () => resolve(-1));
      child.once('exit', (code) => resolve(code ?? 1));
    }).finally(() => this.running.delete(key));
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
    const early = await Promise.race([
      done,
      new Promise<null>((resolve) => setTimeout(resolve, EARLY_EXIT_MS, null).unref()),
    ]);
    if (early === -1) throw new Error('missing-cli');
    if (early !== null && early !== 0) throw new Error('delivery-failed');
  }
  /** The working folders of recent sessions (never a path from the phone), newest first. */
  async folders() {
    const seen = new Map<string, Folder>();
    for (const { file } of (this.opts.recent?.() ?? []).slice(0, FOLDER_SCAN)) {
      if (seen.size >= FOLDER_MAX) break;
      const at = place(file);
      if (!at || (at.domain !== 'local' && !at.user)) continue;
      const cwd = await stat(file)
        .then((st) => lastMatch(file, st.size, CWD_RE))
        .catch(() => null);
      const dir = cwd && (JSON.parse('"' + cwd + '"') as string);
      if (!dir || (at.domain === 'local' && !existsSync(dir))) continue;
      const id = createHash('sha256')
        .update(at.domain + '\0' + dir)
        .digest('hex')
        .slice(0, 16);
      if (!seen.has(id)) seen.set(id, { id, dir, domain: at.domain, user: at.user });
    }
    this.known = seen;
    return [...seen.values()].map(({ id, dir, domain }) => ({
      id,
      path: dir,
      where: domain === 'local' ? '' : domain,
    }));
  }
  /** A new session in a folder from `folders()`: Claude `-p --session-id`, Codex `exec`. */
  async start(
    device: string,
    request: string,
    folder: string,
    provider: Provider,
    mode: string,
    text: string,
  ) {
    const key = device + request;
    const old = this.receipts.get(key);
    const id = 'new:' + folder + provider + mode;
    if (old) {
      if (old.id !== id || old.text !== text) throw new Error('request-conflict');
      return old.result;
    }
    if (!this.known.has(folder)) await this.folders();
    const f = this.known.get(folder);
    if (!f || !NEW_MODES.has(mode)) throw new Error('missing-folder');
    if (this.running.size >= MAX_RUNNING || this.receipts.size >= 256) throw new Error('busy');
    const session = randomUUID();
    const args =
      provider === 'claude'
        ? ['-p', '--session-id', session, '--permission-mode', mode]
        : [
            'exec',
            '--skip-git-repo-check',
            '--sandbox',
            mode === 'acceptEdits' ? 'workspace-write' : 'read-only',
            '-',
          ];
    const result = this.launch(provider, f, args, f.dir, text, session).then(() => 'started');
    this.receipts.set(key, { id, text, result, at: Date.now() });
    return result;
  }
}
