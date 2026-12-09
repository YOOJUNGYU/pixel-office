// Is a Claude session still open? Claude writes `sessions/<pid>.json` per running
// process and removes it on a clean exit; a crashed/killed one leaves it behind, so the
// pid (and its start time) is checked — only when the pid lives in the checker's own
// pid namespace (`pidDomain`).
import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import * as path from 'node:path';

import {
  CLAUDE_SESSIONS_DIR_NAME,
  PROC_TREE_MAX_BYTES,
  WSL_PROC_TIMEOUT_MS,
} from '../constants.js';

export interface RegEntry {
  pid: number;
  sessionId: string;
  /** Linux /proc/<pid>/stat field 22 when the process started (absent: not checked). */
  procStart?: string;
  /** Where the pid lives, e.g. `linux:<machine-id>:pid:[4026532223]`. Claude Desktop runs in
   *  another pid namespace than the terminal, so the same number there is another process. */
  pidDomain?: string;
  /** When that Claude process started (ms epoch): background shells from before it died with
   *  the previous one. */
  startedAt?: number;
}

export type PidState = 'alive' | 'dead' | 'unknown';
/** CPU time and memory of a registry pid and every process under it (its shells, tools). */
export interface ProcSample {
  /** Seconds of CPU used so far: own + reaped children's, of the whole tree. */
  cpuSec: number;
  /** Resident memory of the live tree, bytes. */
  mem: number;
}
/** Pid verdicts; `usage` = samples of the alive pids whose tree could be read. */
export type PidResult = Map<number, PidState> & { usage?: Map<number, ProcSample> };
/** `domain` = 'local' or a WSL distro name (checked from Windows through wsl.exe). */
export type CheckPids = (domain: string, entries: RegEntry[]) => Promise<PidResult>;

/** The checker's own pid domain: Linux pid namespace (`pid:[…]`) + machine id. */
export interface SelfDomain {
  ns: string;
  machine?: string;
}

const PID_RE = /^\d{1,10}$/;
const START_RE = /^\d{1,20}$/;
const WSL_ROOT_RE = /^\\\\wsl(?:\.localhost|\$)\\([^\\]+)\\/i;
const LINUX_DOMAIN_RE = /^linux:([0-9a-f-]*):(pid:\[\d+\])$/i;
const normId = (x: string) => x.replace(/-/g, '').toLowerCase();

/** The WSL distro of a `\\wsl.localhost\<distro>\…` root, else 'local'. */
export function domainOf(root: string): string {
  return WSL_ROOT_RE.exec(root)?.[1] ?? 'local';
}

/**
 * Whether a registry pid can be judged from `self`: a `linux:<machine>:pid:[ns]`
 * domain in the same namespace (and machine, when both are known). No domain,
 * another format (Windows/macOS-native) or another namespace: no — unknown.
 */
export function sameDomain(pidDomain: string | undefined, self: SelfDomain | null): boolean {
  const m = pidDomain ? LINUX_DOMAIN_RE.exec(pidDomain) : null;
  if (!m || !self || m[2] !== self.ns) return false;
  return !m[1] || !self.machine || normId(m[1]) === normId(self.machine);
}

/** Registry entries next to a Claude `projects` root (odd files are skipped); null = no readable registry. */
export async function readRegistry(projectsRoot: string): Promise<RegEntry[] | null> {
  const dir = path.join(path.dirname(projectsRoot), CLAUDE_SESSIONS_DIR_NAME);
  const names = await readdir(dir).catch(() => null);
  if (!names) return null;
  const out: RegEntry[] = [];
  for (const name of names) {
    if (!/^\d{1,10}\.json$/.test(name)) continue;
    try {
      const j = JSON.parse(await readFile(path.join(dir, name), 'utf8')) as Record<string, unknown>;
      const pid = String(j.pid);
      if (!PID_RE.test(pid) || typeof j.sessionId !== 'string') continue;
      out.push({
        pid: Number(pid),
        sessionId: j.sessionId,
        procStart:
          typeof j.procStart === 'string' && START_RE.test(j.procStart) ? j.procStart : undefined,
        pidDomain: typeof j.pidDomain === 'string' ? j.pidDomain : undefined,
        startedAt:
          typeof j.startedAt === 'number' && Number.isFinite(j.startedAt) ? j.startedAt : undefined,
      });
    } catch {
      // half-written or foreign file
    }
  }
  return out;
}

/** Field 22 (starttime) of a /proc/<pid>/stat line; `comm` may hold spaces and parens. */
export function statStart(stat: string): string | null {
  const rest = stat
    .slice(stat.lastIndexOf(')') + 2)
    .trim()
    .split(' ');
  return rest[19] ?? null; // fields from 3 on
}

/**
 * Output of the WSL check script: first "self <pid ns> <machine id>", then
 * "<pid> <stat after comm>" or "<pid> -" per line.
 */
export function parseWslProc(out: string): {
  self: SelfDomain | null;
  procs: Map<number, string | null>;
} {
  const procs = new Map<number, string | null>();
  let self: SelfDomain | null = null;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('self ')) {
      const [, ns, machine] = line.trim().split(' ');
      if (ns?.startsWith('pid:[')) self = { ns, machine: machine || undefined };
      continue;
    }
    const sp = line.indexOf(' ');
    const pid = line.slice(0, sp);
    if (sp < 0 || !PID_RE.test(pid)) continue;
    const rest = line.slice(sp + 1).trim();
    procs.set(Number(pid), rest === '-' ? null : (rest.split(' ')[19] ?? null));
  }
  return { self, procs };
}

/** A pid that exists: dead when its start time differs from the registry's (a reused pid). */
const judge = (e: RegEntry, start: string | null | undefined): PidState =>
  start === null
    ? 'dead'
    : e.procStart !== undefined && start !== undefined && start !== e.procStart
      ? 'dead'
      : 'alive';

/** This process's pid domain (Linux only; elsewhere the registry's format is unknown). */
async function localDomain(): Promise<SelfDomain | null> {
  const ns = await readlink('/proc/self/ns/pid').catch(() => null);
  if (!ns) return null;
  const machine = (await readFile('/etc/machine-id', 'utf8').catch(() => '')).trim();
  return { ns, machine: machine || undefined };
}

export async function checkLocal(
  entries: RegEntry[],
  self: SelfDomain | null,
): Promise<Map<number, PidState>> {
  const out = new Map<number, PidState>();
  for (const e of entries) {
    if (!sameDomain(e.pidDomain, self)) {
      out.set(e.pid, 'unknown'); // another pid namespace (Claude Desktop) or format: TTL
      continue;
    }
    try {
      process.kill(e.pid, 0);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EPERM') {
        out.set(e.pid, 'dead');
        continue;
      }
    }
    const stat = await readFile(`/proc/${String(e.pid)}/stat`, 'utf8').catch(() => null);
    out.set(e.pid, judge(e, stat === null ? null : statStart(stat)));
  }
  return out;
}

// Every process's stat line, read by the shell's own `read` (no process per file): the
// trees under the registry pids. Rides the liveness check that runs anyway (no extra wsl.exe).
const TREE_SCRIPT =
  'echo "clk $(getconf CLK_TCK) $(getconf PAGESIZE)"; ' +
  'for f in /proc/[0-9]*/stat; do read -r l < "$f" && echo "t $l"; done 2>/dev/null';

// Pids arrive as arguments ("$@"), never inside the script text.
const WSL_SCRIPT =
  'echo "self $(readlink /proc/self/ns/pid) $(cat /etc/machine-id 2>/dev/null)"; ' +
  'for p in "$@"; do s=$(cat /proc/$p/stat 2>/dev/null) && echo "$p ${s##*) }" || echo "$p -"; done; ' +
  TREE_SCRIPT;

/**
 * CPU seconds and resident bytes of each root's process tree, from TREE_SCRIPT output
 * (`clk <hz> <page>`, then `t <stat line>` per process). CPU = utime+stime+cutime+cstime
 * of every process in the tree, so a child's time stays counted after it is reaped.
 */
export function treeUsage(out: string, roots: number[]): Map<number, ProcSample> {
  let hz = 0;
  let page = 0;
  const procs = new Map<number, { ppid: number; ticks: number; rss: number }>();
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith('clk ')) {
      [hz, page] = line.slice(4).trim().split(' ').map(Number);
      continue;
    }
    if (!line.startsWith('t ')) continue;
    const pid = Number(line.slice(2, line.indexOf(' ', 2)));
    const f = line
      .slice(line.lastIndexOf(')') + 2)
      .trim()
      .split(' '); // fields from 3 on
    if (!Number.isInteger(pid) || f.length < 22) continue;
    procs.set(pid, {
      ppid: Number(f[1]),
      ticks: Number(f[11]) + Number(f[12]) + Number(f[13]) + Number(f[14]),
      rss: Number(f[21]),
    });
  }
  const out2 = new Map<number, ProcSample>();
  if (!(hz > 0) || !(page > 0)) return out2;
  const kids = new Map<number, number[]>();
  for (const [pid, p] of procs) kids.set(p.ppid, [...(kids.get(p.ppid) ?? []), pid]);
  for (const root of roots) {
    if (!procs.has(root)) continue;
    let ticks = 0;
    let rss = 0;
    const todo = [root];
    const seen = new Set<number>();
    while (todo.length) {
      const pid = todo.pop()!;
      if (seen.has(pid)) continue;
      seen.add(pid);
      const p = procs.get(pid);
      if (!p) continue;
      ticks += p.ticks || 0;
      rss += p.rss || 0;
      todo.push(...(kids.get(pid) ?? []));
    }
    out2.set(root, { cpuSec: ticks / hz, mem: rss * page });
  }
  return out2;
}

const alivePids = (m: Map<number, PidState>) =>
  [...m].filter(([, st]) => st === 'alive').map(([pid]) => pid);

/** Judge the entries from a WSL check's output (unknown for anything it can't vouch for). */
export function judgeWsl(entries: RegEntry[], stdout: string | null): PidResult {
  const out: PidResult = new Map<number, PidState>();
  const { self, procs } = stdout === null ? { self: null, procs: new Map() } : parseWslProc(stdout);
  for (const e of entries) {
    const known = sameDomain(e.pidDomain, self) && procs.has(e.pid);
    out.set(e.pid, known ? judge(e, procs.get(e.pid) as string | null) : 'unknown');
  }
  if (stdout !== null) out.usage = treeUsage(stdout, alivePids(out));
  return out;
}

function checkWsl(distro: string, entries: RegEntry[]): Promise<PidResult> {
  const pids = [...new Set(entries.map((e) => String(e.pid)))].filter((p) => PID_RE.test(p));
  return new Promise((resolve) => {
    execFile(
      'wsl.exe',
      ['-d', distro, '-e', 'sh', '-c', WSL_SCRIPT, 'sh', ...pids],
      { timeout: WSL_PROC_TIMEOUT_MS, windowsHide: true, maxBuffer: PROC_TREE_MAX_BYTES },
      (err, stdout) => resolve(judgeWsl(entries, err ? null : String(stdout))),
    );
  });
}

/** This Linux host's trees (the same script WSL runs; nothing when no pid is alive here). */
function localUsage(roots: number[]): Promise<Map<number, ProcSample> | undefined> {
  if (roots.length === 0) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile(
      'sh',
      ['-c', TREE_SCRIPT],
      { timeout: WSL_PROC_TIMEOUT_MS, maxBuffer: PROC_TREE_MAX_BYTES },
      (err, stdout) => resolve(err ? undefined : treeUsage(String(stdout), roots)),
    );
  });
}

export const checkPids: CheckPids = async (domain, entries) => {
  if (domain !== 'local') return checkWsl(domain, entries);
  const out: PidResult = await checkLocal(
    entries,
    process.platform === 'linux' ? await localDomain() : null,
  );
  out.usage = await localUsage(alivePids(out));
  return out;
};
