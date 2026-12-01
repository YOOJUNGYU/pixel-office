import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync, statSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { LAYOUT_FILE_DIR } from '../constants.js';
import { domainOf } from '../lan/liveness.js';
import { lastMatch, type TranscriptSource } from '../lan/scanner.js';
import { channelAddress, uuid } from './claudeChannel.js';

const run = promisify(execFile);
type Lookup = (id: string) => TranscriptSource | undefined;

function target(lookup: Lookup, id: string) {
  const key = id.replace(/^usage:/, '');
  if (!uuid.test(key)) return;
  const source = lookup(id);
  if (!source || source.kind !== 'main') return;
  const domain = domainOf(source.file);
  const wslHome =
    domain !== 'local'
      ? /^(\\\\wsl(?:\.localhost|\$)\\[^\\]+\\home\\([^\\]+))\\\.(?:claude|codex)\\/i.exec(
          source.file,
        )
      : null;
  if (domain !== 'local' && !wslHome) return;
  if (source.provider === 'claude') {
    const channel = channelAddress(key, wslHome?.[1]);
    if (channel) return { mode: 'channel' as const, channel, domain };
  }
  const rest = { key, domain, user: wslHome?.[2], file: source.file };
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
function cli(
  name: 'codex' | 'claude',
  t: Exclude<Target, { mode: 'channel' }>,
  args: string[],
  cwd?: string,
) {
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

export class MobilePrompts {
  // Keep a receipt across socket reconnects and rapid double-submits, scoped to this device.
  private receipts = new Map<
    string,
    { id: string; text: string; result: Promise<string>; at: number }
  >();
  private busy = new Set<string>();
  /** Headless Claude runs still working, per session: one at a time. */
  private running = new Map<string, ChildProcess>();
  constructor(
    private lookup: Lookup,
    /** The session is mid-turn on the PC (a second agent must not work beside it). */
    private working: (session: string) => boolean = () => false,
    private logFile = path.join(homedir(), LAYOUT_FILE_DIR, 'mobile-claude.log'),
  ) {}
  mode(id: string) {
    return target(this.lookup, id)?.mode ?? 'read';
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
      (t.mode === 'resume' && this.working(session)) ||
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
      const { port, token } = t.channel;
      const base = 'http://127.0.0.1:' + port.toString();
      const challenge = '/challenge/' + randomBytes(16).toString('hex');
      const proof = createHmac('sha256', token).update(challenge).digest('hex');
      if (t.domain === 'local') {
        const opts = { signal: AbortSignal.timeout(5000), redirect: 'error' as const };
        const check = await fetch(base + challenge, opts);
        if (!check.ok || (await check.text()) !== proof) throw new Error('channel-offline');
        const res = await fetch(base, {
          ...opts,
          method: 'POST',
          headers: { authorization: 'Bearer ' + token },
          body: text,
        });
        if (!res.ok) throw new Error('channel-offline');
      } else {
        // WSL distributions may use a separate loopback network. Run curl in the channel's
        // distro; the prompt travels on stdin and is never interpreted by a shell.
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
        const deliver = run(
          'wsl.exe',
          [...args, '-H', 'Authorization: Bearer ' + token, '--data-binary', '@-', base],
          { windowsHide: true, timeout: 6000 },
        );
        deliver.child.stdin?.on('error', () => {});
        deliver.child.stdin?.end(text);
        await deliver;
      }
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
    const c = cli('claude', t, args, dir);
    let log: number;
    try {
      log = openSync(this.logFile, statSync(this.logFile).size > LOG_MAX_BYTES ? 'w' : 'a', 0o600);
    } catch {
      log = openSync(this.logFile, 'a', 0o600);
    }
    let child: ChildProcess;
    try {
      child = spawn(c.command, c.args, {
        cwd: t.domain === 'local' ? dir : undefined,
        stdio: ['pipe', log, log],
        windowsHide: true,
      });
    } finally {
      closeSync(log);
    }
    this.running.set(t.key, child);
    const done = new Promise<number>((resolve) => {
      child.once('error', () => resolve(-1));
      child.once('exit', (code) => resolve(code ?? 1));
    }).finally(() => this.running.delete(t.key));
    child.stdin?.on('error', () => {});
    child.stdin?.end(text);
    // A missing CLI, a bad flag or an unknown session fails at once; a turn runs on in the background.
    const early = await Promise.race([
      done,
      new Promise<null>((resolve) => setTimeout(resolve, EARLY_EXIT_MS, null).unref()),
    ]);
    if (early === -1) throw new Error('missing-cli');
    if (early !== null && early !== 0) throw new Error('delivery-failed');
    return 'resumed';
  }
}
