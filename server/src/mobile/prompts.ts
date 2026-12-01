import { execFile } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import { promisify } from 'node:util';

import { domainOf } from '../lan/liveness.js';
import type { TranscriptSource } from '../lan/scanner.js';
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
    return channel
      ? { mode: 'channel' as const, channel, domain }
      : { mode: 'channel-required' as const };
  }
  return { mode: 'queue' as const, key, domain, user: wslHome?.[2] };
}

export class MobilePrompts {
  // Keep a receipt across socket reconnects and rapid double-submits, scoped to this device.
  private receipts = new Map<
    string,
    { id: string; text: string; result: Promise<string>; at: number }
  >();
  private busy = new Set<string>();
  constructor(private lookup: Lookup) {}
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
    if (!t || t.mode === 'channel-required') throw new Error('read-only');
    const session = id.replace(/^usage:/, '');
    if (this.busy.has(session) || this.receipts.size >= 256) throw new Error('busy');
    this.busy.add(session);
    const result = this.deliver(t, text).finally(() => this.busy.delete(session));
    this.receipts.set(key, { id, text, result, at: Date.now() });
    return result;
  }
  private async deliver(
    t: Exclude<NonNullable<ReturnType<typeof target>>, { mode: 'channel-required' }>,
    text: string,
  ) {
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
    let command = 'codex';
    let args = ['queue', '--thread', t.key, '--resume', '--message=' + text];
    if (t.domain !== 'local') {
      // Execute in the distro's default account, only for that account's own transcripts.
      if (!t.user) throw new Error('unsupported-account');
      command = 'wsl.exe';
      args = [
        '-d',
        t.domain,
        '--exec',
        'bash',
        '-lc',
        'test "$(id -un)" = "$1" || exit 1; shift; if ! command -v codex >/dev/null && [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi; exec codex "$@"',
        'pixel-office',
        t.user,
        ...args,
      ];
    } else if (process.platform === 'win32') {
      // npm's Windows launcher is a .cmd file. Invoke its JS entry directly, without cmd.exe.
      const dirs = (process.env.PATH ?? '').split(path.delimiter);
      const exe = dirs.map((d) => path.join(d, 'codex.exe')).find((f) => existsSync(f));
      const js = dirs
        .map((d) => path.join(d, 'node_modules/@openai/codex/bin/codex.js'))
        .find((f) => existsSync(f));
      if (exe) command = exe;
      else if (js) {
        command = process.execPath;
        args.unshift(js);
      } else throw new Error('missing-cli');
    }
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
}
