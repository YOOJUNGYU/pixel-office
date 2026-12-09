// Opens a session in a terminal window on this PC, already resuming it: WSL bash for a session
// inside a WSL distro, PowerShell for a Windows one, Terminal.app on macOS. LOCAL ONLY (the
// loopback page's [터미널에서 열기]); only the session id (a UUID) and its cwd are used.
import { spawn } from 'node:child_process';

import type { Provider } from '../../../core/src/lan.js';
import { domainOf } from './liveness.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DISTRO_RE = /^[\w.-]+$/;
// cmd.exe expands %VAR% even inside quotes, and a quote would end the argument.
const CMD_SAFE_RE = /^[^"%\r\n]+$/;

export interface Launch {
  command: string;
  args: string[];
  cwd?: string;
}

const resumeArgs = (provider: Provider, session: string) =>
  provider === 'codex' ? ['resume', session] : ['--resume', session];
const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** What to spawn for `session` (transcript at `file`, started in `cwd`); a string = why not. */
export function terminalLaunch(
  src: { file: string; provider: Provider; session: string; cwd?: string },
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): Launch | string {
  if (!UUID_RE.test(src.session)) return 'bad';
  const name = src.provider === 'codex' ? 'codex' : 'claude';
  const run = [name, ...resumeArgs(src.provider, src.session)];
  const cwd = src.cwd && CMD_SAFE_RE.test(src.cwd) ? src.cwd : undefined;
  // A WSL session (from Windows), or this dev server itself running inside WSL.
  const distro =
    platform === 'win32'
      ? domainOf(src.file) === 'local'
        ? undefined
        : domainOf(src.file)
      : platform === 'linux'
        ? env.WSL_DISTRO_NAME
        : undefined;
  if (platform === 'win32' || distro) {
    // `start` gives the new process a console window of its own (the server's is hidden); every
    // argument is fixed or checked above, nothing is spliced into a script.
    const cmd = platform === 'win32' ? 'cmd' : 'cmd.exe';
    if (distro) {
      if (!DISTRO_RE.test(distro)) return 'bad';
      return {
        command: cmd,
        // A login + interactive bash reads .profile/.bashrc (nvm, ~/.local/bin); bash stays open
        // when the CLI exits.
        args: [
          '/d',
          '/c',
          'start',
          '',
          'wsl.exe',
          '-d',
          distro,
          ...(cwd?.startsWith('/') ? ['--cd', cwd] : []),
          '-e',
          'bash',
          '-lic',
          `${run.join(' ')}; exec bash -l`,
        ],
      };
    }
    // PowerShell joins the words after -Command into its command line.
    return {
      command: cmd,
      args: ['/d', '/c', 'start', '', 'powershell.exe', '-NoLogo', '-NoExit', '-Command', ...run],
      ...(cwd && /^[A-Za-z]:\\/.test(cwd) && { cwd }),
    };
  }
  if (platform === 'darwin') {
    const line = `${src.cwd ? `cd ${shQuote(src.cwd)} && ` : ''}${run.join(' ')}`;
    return {
      command: 'osascript',
      args: [
        '-e',
        'on run argv',
        '-e',
        'tell application "Terminal"',
        '-e',
        'activate',
        '-e',
        'do script (item 1 of argv)',
        '-e',
        'end tell',
        '-e',
        'end run',
        line,
      ],
    };
  }
  return 'unsupported';
}

/** Spawns it; resolves to an error reason, or undefined once the window is on its way. */
export function openTerminal(l: Launch): Promise<string | undefined> {
  return new Promise((resolve) => {
    try {
      const child = spawn(l.command, l.args, {
        cwd: l.cwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: true, // hides cmd's own console only: `start` opens a new visible one
      });
      child.on('error', () => resolve('spawn'));
      child.on('spawn', () => resolve(undefined));
      child.unref();
    } catch {
      resolve('spawn');
    }
  });
}
