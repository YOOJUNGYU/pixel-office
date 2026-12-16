// Which programs use this PC's CPU and memory, for the usage panel (LOCAL ONLY). Processes of
// one name count as one program (a browser's dozens of processes are one row). Read by the OS's
// own tool, only while a usage panel is open: Windows `typeperf` (never PowerShell: endpoint AV
// flags it), Linux /proc, macOS `ps`.
import { execFile } from 'node:child_process';
import { cpus } from 'node:os';

import type { ProgramLoad } from '../../../core/src/messages.js';
import {
  PROC_TREE_MAX_BYTES,
  PROGRAMS_INTERVAL_MS,
  PROGRAMS_MAX,
  PROGRAMS_STALE_MS,
  PROGRAMS_TIMEOUT_MS,
} from '../constants.js';
import { TREE_SCRIPT } from './liveness.js';

/** One process: `cpu` in % of ONE core (100 = a whole core). */
interface Proc {
  name: string;
  cpu: number;
  mem: number;
}

// ponytail: English counter names; a Windows whose counters are translated and refuses these
// gets no list (the names would have to be read from the Perflib registry key by index).
const TYPEPERF_ARGS = [
  '\\Process(*)\\% Processor Time',
  '\\Process(*)\\Working Set - Private',
  '-sc',
  '1',
];
const INSTANCE_RE = /\\Process\((.+)\)\\(% Processor Time|Working Set - Private)$/i;

const csvCells = (line: string): string[] =>
  [...line.matchAll(/"([^"]*)"/g)].map((m) => m[1] ?? '');

/** typeperf's CSV: a header row of counter paths, then one row of values. */
export function parseTypeperf(out: string): Proc[] {
  const rows = out
    .split(/\r?\n/)
    .map(csvCells)
    .filter((r) => r.length > 2);
  const [head, values] = rows;
  if (!head || !values) return [];
  const byInstance = new Map<string, Proc>();
  head.forEach((path, i) => {
    const m = INSTANCE_RE.exec(path);
    if (!m || m[1] === '_Total' || m[1] === 'Idle') return;
    const p = byInstance.get(m[1]) ?? { name: m[1].replace(/#\d+$/, ''), cpu: 0, mem: 0 };
    const v = Number(values[i]) || 0; // a process that just ended has a blank cell
    if (m[2].startsWith('%')) p.cpu = v;
    else p.mem = v;
    byInstance.set(m[1], p);
  });
  return [...byInstance.values()];
}

/** macOS `ps -Aceo pcpu=,rss=,comm=`: rss in KiB. */
export function parsePs(out: string): Proc[] {
  return out.split('\n').flatMap((line) => {
    const m = /^\s*([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
    return m ? [{ name: m[3], cpu: Number(m[1]), mem: Number(m[2]) * 1024 }] : [];
  });
}

/** `pid:start` → CPU seconds so far. */
type CpuSeconds = Map<string, number>;

/** TREE_SCRIPT output; CPU % is since `prev` (`sec` ago), a process not in it counts as 0. */
export function parseProcStats(
  out: string,
  prev: CpuSeconds,
  sec: number,
): { procs: Proc[]; seen: CpuSeconds } {
  const clk = /^clk (\d+) (\d+)/m.exec(out);
  const seen: CpuSeconds = new Map();
  const procs: Proc[] = [];
  if (!clk) return { procs, seen };
  for (const line of out.split('\n')) {
    const m = /^t (\d+) \((.*)\) (.+)$/.exec(line);
    if (!m) continue;
    const f = m[3].split(' '); // fields from 3 on
    const key = `${m[1]}:${f[19]}`;
    const cpuSec = (Number(f[11]) + Number(f[12])) / Number(clk[1]);
    seen.set(key, cpuSec);
    const used = cpuSec - (prev.get(key) ?? cpuSec);
    procs.push({
      name: m[2],
      cpu: sec > 0 ? (Math.max(0, used) / sec) * 100 : 0,
      mem: Number(f[21]) * Number(clk[2]),
    });
  }
  return { procs, seen };
}

/** Summed per name, CPU as a share of the whole PC; the top users of either, CPU first. */
export function topPrograms(procs: Proc[], cores: number): ProgramLoad[] {
  const byName = new Map<string, ProgramLoad>();
  for (const { name, cpu, mem } of procs) {
    const p = byName.get(name) ?? { name, cpu: 0, mem: 0 };
    p.cpu += cpu / cores;
    p.mem += mem;
    byName.set(name, p);
  }
  const all = [...byName.values()].map((p) => ({
    name: p.name,
    cpu: Math.min(100, Math.round(p.cpu * 10) / 10),
    mem: Math.round(p.mem),
  }));
  const byCpu = all.sort((a, b) => b.cpu - a.cpu || b.mem - a.mem);
  const byMem = [...all].sort((a, b) => b.mem - a.mem);
  const keep = new Set([...byCpu.slice(0, PROGRAMS_MAX), ...byMem.slice(0, PROGRAMS_MAX)]);
  return byCpu.filter((p) => keep.has(p));
}

// ponytail: typeperf writes the OEM code page; Korean is the only non-UTF-8 one handled, other
// languages' non-ASCII program names come out garbled.
function decode(b: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('euc-kr').decode(b);
  }
}

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      {
        encoding: 'buffer',
        timeout: PROGRAMS_TIMEOUT_MS,
        maxBuffer: PROC_TREE_MAX_BYTES,
        windowsHide: true,
        env: { ...process.env, LC_ALL: 'C' }, // ps: a decimal point, not a comma
      },
      (err, stdout) => {
        if (err) reject(err);
        else resolve(decode(stdout));
      },
    );
  });
}

/**
 * Each call returns the latest list and starts a new reading when the last is
 * PROGRAMS_INTERVAL_MS old (never two at once). undefined = still reading the first one,
 * [] = this PC can't be read.
 */
export function programSampler(): () => ProgramLoad[] | undefined {
  const cores = Math.max(1, cpus().length);
  let list: ProgramLoad[] | undefined;
  let listAt = 0;
  let nextAt = 0;
  let busy = false;
  let prev: CpuSeconds = new Map();
  let prevAt = 0;

  /** undefined = only a baseline so far (Linux: CPU needs two readings). */
  const read = async (): Promise<Proc[] | undefined> => {
    if (process.platform === 'win32') return parseTypeperf(await run('typeperf', TYPEPERF_ARGS));
    if (process.platform === 'darwin')
      return parsePs(await run('ps', ['-Aceo', 'pcpu=,rss=,comm=']));
    const out = await run('sh', ['-c', TREE_SCRIPT]);
    const at = Date.now();
    const baseline = at - prevAt > PROGRAMS_STALE_MS;
    const { procs, seen } = parseProcStats(out, prev, (at - prevAt) / 1000);
    prev = seen;
    prevAt = at;
    return baseline && procs.length ? undefined : procs;
  };

  const refresh = async (): Promise<void> => {
    busy = true;
    try {
      const procs = await read();
      if (!procs) return; // the next call reads again at once
      if (procs.length === 0) throw new Error('no processes in the output');
      list = topPrograms(procs, cores);
      listAt = Date.now();
      nextAt = listAt + PROGRAMS_INTERVAL_MS;
    } catch (err) {
      if (!list || Date.now() - listAt > PROGRAMS_STALE_MS) {
        if (list?.length !== 0) console.warn('[Pixel Office] Cannot read programs:', err);
        list = [];
      }
      nextAt = Date.now() + PROGRAMS_INTERVAL_MS;
    } finally {
      busy = false;
    }
  };

  return () => {
    const now = Date.now();
    // The panel was closed for a while: what it showed then is no answer now.
    if (list?.length && now - listAt > PROGRAMS_STALE_MS) list = undefined;
    if (!busy && now >= nextAt) void refresh();
    return list;
  };
}
