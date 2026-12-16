import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { USAGE_FILE } from '../../src/constants.js';
import { UsageIndex } from '../../src/lan/usage.js';
import { newKinds, toolKind } from '../../src/lan/usageKind.js';
import { billable, foldLine, newFold } from '../../src/lan/usageLine.js';

const NOW = new Date(2026, 10, 12, 12).getTime(); // a Thursday
const DAY = 86_400_000;
const iso = (ts: number) => new Date(ts).toISOString();
const use = (id: string, name: string, input: object) => ({ type: 'tool_use', id, name, input });
const call = (id: string, u: [number, number, number], content: object[] = [], ts = NOW) =>
  JSON.stringify({
    type: 'assistant',
    timestamp: iso(ts),
    cwd: '/w/proj',
    message: {
      id,
      model: 'claude-x',
      usage: {
        cache_creation_input_tokens: u[0],
        cache_read_input_tokens: u[1],
        output_tokens: u[2],
      },
      content,
    },
  });
const result = (id: string, content: string) =>
  JSON.stringify({
    type: 'user',
    timestamp: iso(NOW),
    message: { content: [{ type: 'tool_result', tool_use_id: id, content }] },
  });
const used = (s: object) => Object.fromEntries(Object.entries(s).filter(([, n]) => n));

describe('toolKind', () => {
  const kind = (name: string, cmd = '', file = '') => toolKind(newKinds(), name, cmd, file);
  it.each([
    ['Edit', '', 'code'],
    ['Grep', '', 'read'],
    ['WebSearch', '', 'web'],
    ['mcp__playwright__browser_click', '', 'test'],
    ['mcp__linear__get_issue', '', 'other'],
    ['Bash', 'cat src/a.ts | head', 'read'],
    ['Bash', "sed -i 's/a/b/' src/a.ts", 'code'],
    ['Bash', 'npm run build && npx playwright test', 'test'],
    ['Bash', 'curl -s http://localhost:3000/health', 'test'],
    ['Bash', 'curl -s https://example.com/doc', 'web'],
    ['Bash', 'psql -c "select 1"', 'data'],
    ['Bash', 'python3 pdf.py report.pdf', 'data'],
    ['Bash', 'git commit -m x', 'run'],
  ])('%s %s → %s', (name, cmd, want) => expect(kind(name, cmd)).toBe(want));
  it('Read by its file; polling a command counts as that command', () => {
    expect(kind('Read', '', '/w/a.ts')).toBe('read');
    expect(kind('Read', '', '/w/a.xlsx')).toBe('data');
    const k = newKinds();
    toolKind(k, 'Bash', 'npm test', '');
    expect(toolKind(k, 'BashOutput', '', '')).toBe('test');
  });
});

describe('tokens by kind', () => {
  it('Claude: first call = context, then results, own output, an expired cache', () => {
    const f = newFold('claude');
    foldLine(f, call('m1', [10_000, 0, 50]), NOW); // text first: chat until the tool shows
    foldLine(f, call('m1', [10_000, 0, 50], [use('t1', 'Read', { file_path: 'a.ts' })]), NOW);
    expect(used(f.kinds!.sum)).toEqual({ context: 10_000, read: 50 });
    foldLine(f, result('t1', 'x'.repeat(900)), NOW); // ≈ 300 tokens
    foldLine(f, call('m2', [400, 10_000, 20]), NOW);
    // 300 + the 50 it wrote itself are reading, 50 unexplained + the answer are chat
    expect(used(f.kinds!.sum)).toEqual({ context: 10_000, read: 400, chat: 70 });
    foldLine(f, call('m3', [10_420, 0, 0]), NOW); // nothing cached any more
    expect(f.kinds!.sum.context).toBe(20_400);
    const sum = Object.values(f.kinds!.sum).reduce((a, b) => a + b, 0);
    expect(sum).toBe(billable(f.total));
  });

  it('Codex: a result that beat its own token report waits for the next one', () => {
    const f = newFold('codex');
    const item = (payload: object) =>
      JSON.stringify({ type: 'response_item', timestamp: iso(NOW), payload });
    const count = (input: number, cached: number, output: number) =>
      JSON.stringify({
        type: 'event_msg',
        timestamp: iso(NOW),
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: input,
              cached_input_tokens: cached,
              output_tokens: output,
            },
          },
        },
      });
    const args = JSON.stringify({ cmd: 'npm test' });
    foldLine(
      f,
      item({ type: 'function_call', name: 'exec_command', call_id: 'c', arguments: args }),
      NOW,
    );
    foldLine(f, item({ type: 'function_call_output', call_id: 'c', output: 'x'.repeat(300) }), NOW);
    foldLine(f, count(5_000, 0, 10), NOW);
    expect(used(f.kinds!.sum)).toEqual({ context: 5_000, test: 10 });
    foldLine(f, count(10_200, 5_000, 10), NOW); // + 200 new, 110 of them the test's
    expect(used(f.kinds!.sum)).toEqual({ context: 5_000, test: 120, chat: 90 });
  });
});

describe('UsageIndex: kinds, previous period, comparison', () => {
  let tmp: string;
  const file = () => path.join(tmp, 'projects', 'p', 's1.jsonl');
  const dir = () => path.join(tmp, 'data');
  const mk = () =>
    new UsageIndex({
      dir: dir(),
      roots: () => ({ claude: [path.join(tmp, 'projects')], codex: [] }),
      now: () => NOW,
    });
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-kind-'));
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    const at = (days: number, n: number) =>
      call(`m${String(days)}`, [n, 0, 0], [], NOW - days * DAY);
    // Thursday: Wed of this week, Tue + Sat of last week, the 20th of last month
    fs.writeFileSync(file(), [at(23, 1000), at(9, 100), at(5, 10), at(1, 7)].join('\n') + '\n');
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('reports the period before and the calendar week / month', async () => {
    const u = mk();
    await u.scanAll();
    const r = u.report('7d');
    expect(r.totals.billable).toBe(17);
    expect(r.days.map((d) => d.sessions)).toEqual([0, 1, 0, 0, 0, 1, 0]);
    expect(r.prev?.totals.billable).toBe(100);
    expect(r.prev?.days).toHaveLength(7);
    expect(r.compare.week).toEqual({ cur: [0, 0, 7, 0], prev: [0, 100, 0, 0, 0, 10, 0] });
    expect(r.compare.month.cur).toHaveLength(12);
    expect(r.compare.month.prev).toHaveLength(31);
    expect(r.compare.month.prev[19]).toBe(1000);
    expect(u.report('all').prev).toBeUndefined();
    expect(u.report('all').kinds.reduce((a, k) => a + k.billable, 0)).toBe(1117);
  });

  it('sorts a history written before kinds once; a rewritten file is not counted twice', async () => {
    const u = mk();
    await u.scanAll();
    u.flush();
    const want = u.report('all').kinds;
    const p = path.join(dir(), USAGE_FILE);
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    delete j.work;
    fs.writeFileSync(p, JSON.stringify(j));
    const v = mk();
    v.load();
    expect(v.report('all').kinds).toEqual([]);
    await v.scanAll();
    await v.scanAll();
    expect(v.report('all').kinds).toEqual(want);
    fs.writeFileSync(file(), call('z', [5, 0, 0]) + '\n');
    await v.scanAll();
    expect(v.report('all').kinds.reduce((a, k) => a + k.billable, 0)).toBe(5);
  });
});
