import { describe, expect, it } from 'vitest';

import { codexUsage } from '../../src/lan/liveness.js';
import { terminalLaunch } from '../../src/lan/terminal.js';

const ID = '01a25984-4b4e-7ee0-969e-767b7e21f334';
const WSL_FILE = `\\\\wsl.localhost\\Ubuntu\\home\\u\\.claude\\projects\\p\\${ID}.jsonl`;

describe('terminalLaunch', () => {
  it('WSL session: wsl.exe in its distro and cwd, claude --resume', () => {
    const l = terminalLaunch(
      { file: WSL_FILE, provider: 'claude', session: ID, cwd: '/home/u/a b' },
      'win32',
    );
    expect(l).toEqual({
      command: 'cmd',
      args: [
        '/d',
        '/c',
        'start',
        '',
        'wsl.exe',
        '-d',
        'Ubuntu',
        '--cd',
        '/home/u/a b',
        '-e',
        'bash',
        '-lic',
        `claude --resume ${ID}; exec bash -l`,
      ],
    });
  });
  it('Windows session: PowerShell in its cwd, codex resume', () => {
    const l = terminalLaunch(
      { file: 'C:\\Users\\u\\.codex\\x.jsonl', provider: 'codex', session: ID, cwd: 'C:\\w' },
      'win32',
    );
    expect(l).toEqual({
      command: 'cmd',
      args: [
        '/d',
        '/c',
        'start',
        '',
        'powershell.exe',
        '-NoLogo',
        '-NoExit',
        '-Command',
        'codex',
        'resume',
        ID,
      ],
      cwd: 'C:\\w',
    });
  });
  it('refuses a non-UUID session and drops a cwd cmd.exe would expand', () => {
    expect(
      terminalLaunch({ file: WSL_FILE, provider: 'claude', session: 'x & calc' }, 'win32'),
    ).toBe('bad');
    const l = terminalLaunch(
      { file: WSL_FILE, provider: 'claude', session: ID, cwd: '/home/%PATH%' },
      'win32',
    );
    expect(typeof l !== 'string' && l.args).not.toContain('--cd');
  });
  it('macOS: Terminal.app gets the command as argv', () => {
    const l = terminalLaunch(
      { file: '/Users/u/.claude/x.jsonl', provider: 'claude', session: ID, cwd: "/a'b" },
      'darwin',
    );
    expect(typeof l !== 'string' && l.args.at(-1)).toBe(`cd '/a'\\''b' && claude --resume ${ID}`);
  });
  it('plain Linux is unsupported', () => {
    expect(terminalLaunch({ file: '/x.jsonl', provider: 'claude', session: ID }, 'linux', {})).toBe(
      'unsupported',
    );
  });
});

describe('codexUsage', () => {
  const stat = (pid: number, ppid: number, ticks: number, rss: number) =>
    `t ${pid} (codex) S ${ppid} 0 0 0 0 0 0 0 0 0 ${ticks} 0 0 0 0 0 0 0 0 0 ${rss}`;
  it('maps a rollout holder tree to its session; skips one holding several', () => {
    const out = [
      'clk 100 4096',
      stat(10, 1, 100, 10),
      stat(11, 10, 50, 5), // child of the holder, also holding it
      stat(20, 1, 999, 999),
      `r 10 /home/u/.codex/sessions/2026/12/09/rollout-2026-12-09T15-36-12-${ID}.jsonl`,
      `r 11 /home/u/.codex/sessions/2026/12/09/rollout-2026-12-09T15-36-12-${ID}.jsonl`,
      'r 20 /x/rollout-a-11111111-1111-1111-1111-111111111111.jsonl',
      'r 20 /x/rollout-b-22222222-2222-2222-2222-222222222222.jsonl',
    ].join('\n');
    const m = codexUsage(out);
    expect([...m.keys()]).toEqual([ID]);
    expect(m.get(ID)).toEqual({ cpuSec: 1.5, mem: 15 * 4096 });
  });
});
