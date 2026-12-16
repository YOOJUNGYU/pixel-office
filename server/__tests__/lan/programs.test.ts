import { describe, expect, it } from 'vitest';

import {
  parseProcStats,
  parsePs,
  parseTypeperf,
  programSampler,
  topPrograms,
} from '../../src/lan/programs.js';

describe('programs (usage panel)', () => {
  it('typeperf: #n instances are one program, _Total and Idle are none, blanks are 0', () => {
    const cpu = (n: string) => `"\\\\PC\\Process(${n})\\% Processor Time"`;
    const mem = (n: string) => `"\\\\PC\\Process(${n})\\Working Set - Private"`;
    const names = ['_Total', 'Idle', 'chrome', 'chrome#1', 'a, b', 'gone'];
    const out = [
      '',
      ['"(PDH-CSV 4.0)"', ...names.map(cpu), ...names.map(mem)].join(','),
      '"12/16/2026 09:52:37.993","2000","1500","100","50","20"," ","9000","8","300","200","50"," "',
      '종료하는 중입니다.',
    ].join('\r\n');
    expect(topPrograms(parseTypeperf(out), 10)).toEqual([
      { name: 'chrome', cpu: 15, mem: 500 },
      { name: 'a, b', cpu: 2, mem: 50 },
      { name: 'gone', cpu: 0, mem: 0 },
    ]);
    expect(parseTypeperf('Error: No valid counters.\r\n')).toEqual([]);
  });

  it('Linux: CPU since the previous reading, per pid and start time', () => {
    const stat = (pid: number, name: string, ut: number, start: number) =>
      `t ${pid} (${name}) S 1 1 1 0 -1 0 0 0 0 0 ${ut} 0 0 0 20 0 1 0 ${start} 999 10 0`;
    const first = parseProcStats(`clk 100 4096\n${stat(5, 'a (b) c', 100, 7)}`, new Map(), 0);
    expect(first.procs).toEqual([{ name: 'a (b) c', cpu: 0, mem: 40960 }]);
    const next = parseProcStats(
      `clk 100 4096\n${stat(5, 'a (b) c', 300, 7)}\n${stat(6, 'new', 900, 8)}`,
      first.seen,
      4,
    );
    expect(next.procs.map((p) => p.cpu)).toEqual([50, 0]);
  });

  it('macOS ps: names with spaces, KiB', () => {
    expect(parsePs('  12.5  2048 Google Chrome He\n')).toEqual([
      { name: 'Google Chrome He', cpu: 12.5, mem: 2048 * 1024 },
    ]);
  });

  it('a small CPU user with the most memory is kept', () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ name: `p${i}`, cpu: 100, mem: 1 }));
    const top = topPrograms([...many, { name: 'big', cpu: 0, mem: 1e9 }], 10);
    expect(top.length).toBeLessThan(100);
    expect(top.at(-1)?.name).toBe('big');
  });

  it.runIf(process.platform === 'linux')('reads this machine', async () => {
    const sample = programSampler();
    expect(sample()).toBeUndefined();
    await expect.poll(sample, { timeout: 5_000, interval: 300 }).toBeDefined();
    expect(sample()!.some((p) => p.mem > 0)).toBe(true);
  });
});
