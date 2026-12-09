import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { PUBLIC_VIEW } from '../../../core/src/lan.js';
import { HEAT_BURN_HOLD_MS, TAIL_BYTES, VIEW_TITLE_MAX } from '../../src/constants.js';
import { createIdentity } from '../../src/lan/crypto.js';
import type { CheckPids, PidState } from '../../src/lan/liveness.js';
import {
  checkLocal,
  domainOf,
  judgeWsl,
  parseWslProc,
  sameDomain,
  statStart,
  treeUsage,
} from '../../src/lan/liveness.js';
import { AgentWatcher, Notifier } from '../../src/lan/notify.js';
import { LanService } from '../../src/lan/office.js';
import { redactView } from '../../src/lan/redact.js';
import { discoverRoots, Scanner, wslSessionsToCheck } from '../../src/lan/scanner.js';
import { newSession } from '../../src/lan/session.js';

const assistant = (content: unknown[]) =>
  JSON.stringify({ type: 'assistant', message: { content } }) + '\n';
const edit = (file: string) =>
  assistant([{ type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: `/x/${file}` } }]);

let dir: string;
let proj: string;
let t: number;
let scanner: Scanner;
const ago = (p: string, ms: number) => utimesSync(p, (t - ms) / 1000, (t - ms) / 1000);
const advance = async (ms: number) => {
  t += ms;
  await scanner.poll();
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'scan-'));
  proj = join(dir, 'claude', 'proj-a');
  mkdirSync(proj, { recursive: true });
  t = Date.now();
  scanner = new Scanner({ claude: [join(dir, 'claude')], codex: [join(dir, 'codex')] }, () => t);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('Scanner', () => {
  it('notifies PC and phone once per Claude question, through metadata, replay and parallel results', async () => {
    const file = join(proj, 'desktop.jsonl');
    const ask = (id: string) =>
      assistant([{ type: 'tool_use', name: 'AskUserQuestion', id, input: { questions: [] } }]);
    const result = (id: string) =>
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'OK' }] },
      }) + '\n';
    const calls: string[] = [];
    const messages: string[] = [];
    let desktopEnabled = true;
    const n = new Notifier(
      {
        view: () => PUBLIC_VIEW,
        people: () => [],
        local: scanner,
        settings: () => ({ presence: false, agents: desktopEnabled }),
      },
      {
        lang: 'ko',
        notify(msg) {
          messages.push(msg);
          return true;
        },
      },
      (_kind, id, _label, key) => calls.push(id + '/' + key),
    );
    writeFileSync(file, ask('baseline'));
    await scanner.discover();
    n.tick(t);
    expect(calls).toEqual([]);
    const step = async (text: string) => {
      appendFileSync(file, text);
      await advance(1000);
      n.tick(t);
    };
    await step(result('baseline') + ask('question-1'));
    await step(
      JSON.stringify({
        type: 'user',
        isMeta: true,
        message: { content: '<system-reminder>status</system-reminder>' },
      }) + '\n',
    );
    await step(edit('example.ts') + result('e1') + ask('question-1'));
    await step(result('question-1'));
    await step(ask('question-1'));
    expect(scanner.notificationViews()[0].request).toBeUndefined();
    expect(messages).toHaveLength(1);
    desktopEnabled = false;
    await step(ask('question-2'));
    await step(ask('question-3')); // a new request even with no non-waiting tick between
    expect(calls).toEqual(['desktop/question-1', 'desktop/question-2', 'desktop/question-3']);
    expect(messages).toHaveLength(1);
  });

  it('reports a quick main turn even between polls, once for both Claude completion markers', async () => {
    const file = join(proj, 'phone.jsonl');
    const done =
      JSON.stringify({
        type: 'system',
        subtype: 'turn_duration',
        timestamp: new Date(t).toISOString(),
      }) + '\n';
    writeFileSync(file, done);
    const watcher = new AgentWatcher(scanner.observedSince);
    const tick = () => watcher.apply(scanner.notificationViews()).map((e) => e.kind + ':' + e.id);
    await scanner.discover();
    expect(tick()).toEqual([]);
    t += 100;
    appendFileSync(
      file,
      JSON.stringify({ type: 'user', message: { content: 'next' } }) +
        '\n' +
        JSON.stringify({
          type: 'assistant',
          message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ready' }] },
        }) +
        '\n' +
        done,
    );
    await scanner.poll();
    await scanner.poll();
    expect(tick()).toEqual(['done:phone']);
    expect(tick()).toEqual([]);
  });

  it('a Claude API error stops the turn as an error; Esc as an interrupt', async () => {
    const file = join(proj, 'err.jsonl');
    writeFileSync(file, JSON.stringify({ type: 'user', message: { content: 'go' } }) + '\n');
    const watcher = new AgentWatcher(scanner.observedSince);
    const tick = () =>
      watcher.apply(scanner.notificationViews()).map((e) => e.kind + ':' + e.context);
    await scanner.discover();
    tick();
    t += 100;
    appendFileSync(
      file,
      JSON.stringify({
        type: 'assistant',
        isApiErrorMessage: true,
        error: 'server_error',
        message: {
          stop_reason: 'stop_sequence',
          content: [{ type: 'text', text: 'API Error: Connection lost mid-response.' }],
        },
      }) + '\n',
    );
    await scanner.poll();
    expect(tick()).toEqual(['error:API Error: Connection lost mid-response.']);
    appendFileSync(
      file,
      JSON.stringify({ type: 'user', message: { content: 'again' } }) +
        '\n' +
        JSON.stringify({ type: 'user', message: { content: '[Request interrupted by user]' } }) +
        '\n',
    );
    await scanner.poll();
    expect(tick()).toEqual([]);
  });

  it('ignores files older than TTL, numbers fresh ones from 1', async () => {
    writeFileSync(join(proj, 'old.jsonl'), edit('a.ts'));
    ago(join(proj, 'old.jsonl'), 40 * 60_000);
    writeFileSync(join(proj, 'new.jsonl'), edit('a.ts'));
    await scanner.discover();
    expect(scanner.views().map((v) => [v.id, v.num])).toEqual([['new', 1]]);
  });

  it('finds a live Codex rollout in an old day dir (resumed / days-long session)', async () => {
    const day = join(dir, 'codex', '2020', '01', '05');
    mkdirSync(day, { recursive: true });
    writeFileSync(
      join(day, 'rollout-old.jsonl'),
      JSON.stringify({ type: 'session_meta', payload: { id: 'cx-old', cwd: '/w/r' } }) +
        '\n' +
        JSON.stringify({ type: 'event_msg', payload: { type: 'task_started' } }) +
        '\n',
    );
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['cx-old']);
  });

  it('reads only the tail of a large file', async () => {
    const grep = assistant([
      { type: 'text', text: 'OLD reason' },
      { type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } },
    ]);
    const p = join(proj, 'big.jsonl');
    const noise = JSON.stringify({ type: 'progress', pad: 'x'.repeat(1000) }) + '\n';
    const head = grep.repeat(Math.ceil((2 * 1024 * 1024) / grep.length));
    // the tail window holds only noise + Edit: a full parse would leave reason 'OLD reason'
    writeFileSync(p, head + noise.repeat(100) + edit('login.ts'));
    await scanner.discover();
    await advance(3_000);
    const [v] = scanner.views();
    expect(v).toMatchObject({ room: 'coding', act: 'edit', target: 'login.ts', reason: '' });
  });

  it('buffers a line split across polls (incl. split multibyte char)', async () => {
    const p = join(proj, 's.jsonl');
    writeFileSync(p, '');
    await scanner.discover();
    const line = Buffer.from(edit('한글.ts'));
    const cut = line.indexOf(Buffer.from('한')) + 1; // mid-character
    appendFileSync(p, line.subarray(0, cut));
    await scanner.poll();
    appendFileSync(p, line.subarray(cut));
    await scanner.poll();
    await advance(3_000);
    expect(scanner.views()[0]).toMatchObject({ room: 'coding', act: 'edit', target: '한글.ts' });
  });

  it('registers subagents with parentId', async () => {
    mkdirSync(join(proj, 'sid', 'subagents'), { recursive: true });
    writeFileSync(join(proj, 'sid', 'subagents', 'agent-x.jsonl'), edit('a.ts'));
    await scanner.discover();
    expect(scanner.views()).toMatchObject([
      { id: 'sid/sub/agent-x', kind: 'subagent', parentId: 'sid', num: 0 },
    ]);
  });

  it('hides a subagent 10s after its turn ended', async () => {
    mkdirSync(join(proj, 'sid', 'subagents'), { recursive: true });
    const p = join(proj, 'sid', 'subagents', 'agent-x.jsonl');
    writeFileSync(p, edit('a.ts'));
    await scanner.discover();
    appendFileSync(p, JSON.stringify({ type: 'system', subtype: 'turn_duration' }) + '\n');
    await advance(1_000);
    expect(scanner.views()).toHaveLength(1);
    await advance(10_000);
    expect(scanner.views()).toHaveLength(0);
  });

  it('a subagent talks with its parent: just started, reporting back, and on a SendMessage', async () => {
    const talk = (id = 'agent-a1') => scanner.views().find((v) => v.id === `m/sub/${id}`)?.talk;
    writeFileSync(join(proj, 'm.jsonl'), edit('a.ts'));
    mkdirSync(join(proj, 'm', 'subagents'), { recursive: true });
    const old = join(proj, 'm', 'subagents', 'agent-old.jsonl');
    writeFileSync(old, edit('a.ts'));
    await scanner.discover(); // first scan: already running before we looked, no talk
    expect(talk('agent-old')).toBeUndefined();

    const p = join(proj, 'm', 'subagents', 'agent-a1.jsonl');
    writeFileSync(p, edit('b.ts'));
    await scanner.discover(); // task just handed over
    expect(talk()).toBe(true);
    await advance(5_000);
    expect(talk()).toBeUndefined();

    appendFileSync(p, JSON.stringify({ type: 'system', subtype: 'turn_duration' }) + '\n');
    await advance(1_000); // done: reports back
    expect(talk()).toBe(true);
    await advance(5_000);
    expect(talk()).toBeUndefined();

    appendFileSync(
      join(proj, 'm.jsonl'),
      assistant([
        { type: 'tool_use', id: 's', name: 'SendMessage', input: { to: 'a1', message: 'hi' } },
      ]),
    );
    await advance(1_000);
    expect(talk()).toBe(true);
  });

  it('reuses the smallest free num', async () => {
    writeFileSync(join(proj, 'a.jsonl'), edit('a.ts'));
    await scanner.discover();
    writeFileSync(join(proj, 'b.jsonl'), edit('b.ts'));
    await scanner.discover();
    ago(join(proj, 'a.jsonl'), 40 * 60_000);
    await scanner.poll();
    writeFileSync(join(proj, 'c.jsonl'), edit('c.ts'));
    await scanner.discover();
    const nums = Object.fromEntries(scanner.views().map((v) => [v.id, v.num]));
    expect(nums).toEqual({ b: 2, c: 1 });
  });

  it('session titles: Scanner.info has them, peers get the title but never the prompt or folder', async () => {
    const line = (o: unknown) => JSON.stringify(o) + '\n';
    writeFileSync(
      join(proj, 'cl.jsonl'),
      line({ type: 'user', cwd: '/w/secret-repo', message: { content: 'SECRET prompt text' } }) +
        line({ type: 'ai-title', aiTitle: 'AUTO title' }) +
        line({ type: 'custom-title', customTitle: 'MY secret title' }) +
        edit('a.ts'),
    );
    const d = new Date(t);
    const day = join(
      dir,
      'codex',
      String(d.getFullYear()),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    );
    mkdirSync(day, { recursive: true });
    writeFileSync(
      join(day, 'rollout-x.jsonl'),
      line({ type: 'session_meta', payload: { id: 'cx', cwd: '/w/codex-repo' } }) +
        line({
          type: 'response_item',
          payload: {
            type: 'message',
            role: 'user',
            content: [{ type: 'input_text', text: 'CODEX prompt' }],
          },
        }),
    );
    await scanner.discover();
    expect(scanner.info('cl')).toEqual({ title: 'MY secret title', folder: 'secret-repo' });
    expect(scanner.info('cx')).toEqual({ title: 'CODEX prompt', folder: 'codex-repo' });
    // a title that is only the prompt stays home: peers get no title until the session is named
    expect(scanner.views(true).find((v) => v.id === 'cx')).not.toHaveProperty('title');
    expect(scanner.views().find((v) => v.id === 'cx')?.title).toBe('CODEX prompt');
    // the index appears / is renamed (appended): re-read on change, last line wins
    const idx = join(dir, 'session_index.jsonl');
    // Resuming an old thread does not move its name to the tail of the index.
    writeFileSync(
      idx,
      line({ id: 'cx', thread_name: 'Old name' }) +
        line({ id: 'other', thread_name: 'Another session' }).repeat(7000),
    );
    await scanner.discover();
    expect(scanner.views(true).find((v) => v.id === 'cx')?.title).toBe('Old name');
    appendFileSync(idx, line({ id: 'cx', thread_name: 'CODEX thread' }));
    ago(idx, -5_000); // a different mtime, as a real append gives
    await scanner.discover();
    expect(scanner.info('cx')?.title).toBe('CODEX thread');
    // the bubble header's title: this PC's snapshot and LAN peers (since 1.0.65) alike
    const own = Object.fromEntries(scanner.views().map((v) => [v.id, v.title]));
    expect(own).toMatchObject({ cl: 'MY secret title', cx: 'CODEX thread' });
    const brief = Object.fromEntries(scanner.views(true).map((v) => [v.id, v.title]));
    expect(brief).toMatchObject({ cl: 'MY secret title', cx: 'CODEX thread' });

    for (const channel of [PUBLIC_VIEW, 'team-tag']) {
      const lan = new LanService(
        {
          peerId: 'me',
          nickname: '',
          palette: 0,
          hueShift: 0,
          manualPeers: [],
          identity: (({ publicKey, privateKeyPem }) => ({ publicKey, privateKeyPem }))(
            createIdentity('me'),
          ),
          offices: [],
          activeView: PUBLIC_VIEW,
          setUp: false,
          nicknameSince: 0,
        },
        scanner,
      );
      const sent = JSON.stringify(lan.packet(channel));
      expect(sent).toContain('"provider":"codex"'); // the views are there
      expect(sent).toContain('MY secret title'); // the session title only
      expect(sent).not.toMatch(
        /SECRET prompt|secret-repo|AUTO title|CODEX prompt|codex-repo|Old name/,
      );
    }
    expect(JSON.stringify(scanner.views(true))).not.toContain(proj);
  });

  it('a long title is clipped for the bubble header', async () => {
    const line = (o: unknown) => JSON.stringify(o) + '\n';
    writeFileSync(
      join(proj, 'long.jsonl'),
      line({ type: 'custom-title', customTitle: '가'.repeat(100) }) + edit('a.ts'),
    );
    await scanner.discover();
    const title = scanner.views().find((v) => v.id === 'long')?.title ?? '';
    expect(Array.from(title)).toHaveLength(VIEW_TITLE_MAX);
    expect(title.endsWith('…')).toBe(true);
  });

  describe('transcriptOf', () => {
    const line = (o: unknown) => JSON.stringify(o) + '\n';

    it('main session → its file, title and folder', async () => {
      const f = join(proj, 'cl.jsonl');
      writeFileSync(
        f,
        line({ type: 'user', cwd: '/w/my-repo', message: { content: 'hello prompt' } }) +
          edit('a.ts'),
      );
      await scanner.discover();
      expect(scanner.transcriptOf('cl')).toEqual({
        file: f,
        provider: 'claude',
        kind: 'main',
        num: 1,
        title: 'hello prompt',
        folder: 'my-repo',
        context: expect.any(Function),
      });
    });

    it('subagent → its own file, parent num', async () => {
      writeFileSync(join(proj, 'sid.jsonl'), edit('a.ts'));
      mkdirSync(join(proj, 'sid', 'subagents'), { recursive: true });
      const f = join(proj, 'sid', 'subagents', 'agent-x.jsonl');
      writeFileSync(
        f,
        line({ type: 'user', cwd: '/w/sub-repo', message: { content: 'sub task' } }) + edit('b.ts'),
      );
      await scanner.discover();
      expect(scanner.transcriptOf('sid/sub/agent-x')).toMatchObject({
        file: f,
        kind: 'subagent',
        num: 1,
        title: 'sub task',
        folder: 'sub-repo',
      });
    });

    it('shell id → the session that started it', async () => {
      const f = join(proj, 'sh.jsonl');
      writeFileSync(
        f,
        assistant([
          {
            type: 'tool_use',
            id: 'b1',
            name: 'Bash',
            input: { command: 'npm run dev', run_in_background: true },
          },
        ]) +
          line({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'b1',
                  content: 'Command running in background with ID: bg1',
                },
              ],
            },
          }),
      );
      await scanner.discover();
      expect(scanner.views().map((v) => v.id)).toContain('sh/sh/bg1');
      expect(scanner.transcriptOf('sh/sh/bg1')).toMatchObject({ file: f, kind: 'shell', num: 1 });
    });

    it.each([
      'Command did not complete within its 120s timeout and was moved to the background (ID: bg9). Output is being written to: /tmp/x/tasks/bg9.output.',
      'Command was manually backgrounded by user with ID: bg9. Output is being written to: /tmp/x/tasks/bg9.output.',
    ])('a Bash call backgrounded later is a shell too: %s', async (content) => {
      const f = join(proj, 'late.jsonl');
      writeFileSync(
        f,
        assistant([{ type: 'tool_use', id: 'b9', name: 'Bash', input: { command: 'npm test' } }]) +
          line({
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: 'b9', content }] },
          }),
      );
      await scanner.discover();
      expect(scanner.views().map((v) => v.id)).toContain('late/sh/bg9');
    });

    it('claude shell with an output file → that file, read as plain text, titled by its command', async () => {
      const out = join(proj, 'tasks', 'bg2.output');
      const f = join(proj, 'sh2.jsonl');
      writeFileSync(
        f,
        assistant([
          {
            type: 'tool_use',
            id: 'b2',
            name: 'Bash',
            input: { command: 'npm run dev', run_in_background: true },
          },
        ]) +
          line({
            type: 'user',
            message: {
              content: [
                {
                  type: 'tool_result',
                  tool_use_id: 'b2',
                  content: `Command running in background with ID: bg2. Output is being written to: ${out}. You will be notified.`,
                },
              ],
            },
          }),
      );
      await scanner.discover();
      const src = scanner.transcriptOf('sh2/sh/bg2');
      expect(src).toMatchObject({ file: out, kind: 'shell', title: 'npm run dev' });
      expect(src?.parse?.()(['a', '', 'b'])).toEqual([{ kind: 'result', text: 'a\n\nb' }]);
      // Views never carry the command's output file.
      expect(JSON.stringify(scanner.views())).not.toContain('bg2.output');
    });

    it('unknown id → undefined', async () => {
      writeFileSync(join(proj, 'cl.jsonl'), edit('a.ts'));
      await scanner.discover();
      expect(scanner.transcriptOf('some-peer-session')).toBeUndefined();
      expect(scanner.transcriptOf('some-peer-session/sh/x')).toBeUndefined();
    });
  });

  it('finds codex rollouts in today dir, subagent id from meta', async () => {
    const d = new Date(t);
    const day = join(
      dir,
      'codex',
      String(d.getFullYear()),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    );
    mkdirSync(day, { recursive: true });
    const meta = (id: string, parent?: string) =>
      JSON.stringify({
        type: 'session_meta',
        payload: {
          id,
          source: parent ? { subagent: { thread_spawn: { parent_thread_id: parent } } } : 'cli',
        },
      }) + '\n';
    writeFileSync(join(day, 'rollout-a.jsonl'), meta('m1'));
    writeFileSync(join(day, 'rollout-b.jsonl'), meta('c1', 'm1'));
    await scanner.discover();
    const views = scanner.views().sort((a, b) => a.id.localeCompare(b.id));
    expect(views).toMatchObject([
      { id: 'm1', provider: 'codex', kind: 'main', num: 1 },
      { id: 'm1/sub/c1', kind: 'subagent', parentId: 'm1' },
    ]);
  });

  it('subagents inherit the parent session bypassPermissions mode', async () => {
    writeFileSync(
      join(proj, 'm.jsonl'),
      '{"type":"permission-mode","permissionMode":"bypassPermissions","sessionId":"m"}\n',
    );
    mkdirSync(join(proj, 'm', 'subagents'), { recursive: true });
    writeFileSync(
      join(proj, 'm', 'subagents', 'agent-x.jsonl'),
      assistant([{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }]),
    );
    await scanner.discover();
    await advance(30_000);
    const sub = scanner.views().find((v) => v.kind === 'subagent');
    expect(sub).toMatchObject({ room: 'server', permission: false });
  });

  it.each(['auto', 'dontAsk'])(
    'permission mode %s never guesses an approval prompt (no "waiting" for a long command)',
    async (mode) => {
      writeFileSync(
        join(proj, 'm.jsonl'),
        `{"type":"permission-mode","permissionMode":"${mode}","sessionId":"m"}\n` +
          assistant([{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }]),
      );
      await scanner.discover();
      await advance(30_000);
      expect(scanner.views()[0]).toMatchObject({ room: 'server', permission: false });
    },
  );

  it('finds the permission mode written long before the replayed tail', async () => {
    writeFileSync(
      join(proj, 'm.jsonl'),
      '{"type":"permission-mode","permissionMode":"auto","sessionId":"m"}\n' +
        `{"type":"system","content":"${'x'.repeat(TAIL_BYTES * 3)}"}\n` +
        assistant([{ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }]),
    );
    await scanner.discover();
    await advance(30_000);
    expect(scanner.views()[0]).toMatchObject({ room: 'server', permission: false });
  });

  it('re-reads roots each discover and drops files under a vanished root', async () => {
    writeFileSync(join(proj, 'a.jsonl'), edit('a.ts'));
    let roots = { claude: [join(dir, 'claude')], codex: [] as string[] };
    const s = new Scanner(
      async () => roots,
      () => t,
    );
    await s.discover();
    expect(s.views()).toHaveLength(1);
    roots = { claude: [], codex: [] };
    await s.discover();
    expect(s.views()).toEqual([]);
  });

  it('never throws when a root is missing', async () => {
    const s = new Scanner({ claude: ['/nonexistent/x'], codex: ['/nonexistent/y'] });
    await s.discover();
    await s.poll();
    expect(s.views()).toEqual([]);
  });
});

describe('discoverRoots', () => {
  it('uses CLAUDE_CONFIG_DIR / CODEX_HOME', async () => {
    expect(
      await discoverRoots({ CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/x' }, 'linux', '/h'),
    ).toEqual({ claude: ['/c/projects'], codex: ['/x/sessions'] });
  });

  it('adds existing WSL roots on win32', async () => {
    const dirs: Record<string, string[]> = {
      '\\\\wsl.localhost\\Ubuntu\\home': ['me'],
      '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects': [],
    };
    const readdir = async (p: string) => {
      if (!dirs[p]) throw new Error('ENOENT');
      return dirs[p];
    };
    const roots = await discoverRoots({}, 'win32', 'C:\\Users\\me', {
      listDistros: async () => ['Ubuntu'],
      readdir,
    });
    expect(roots).toEqual({
      claude: [
        'C:\\Users\\me\\.claude\\projects',
        '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects',
      ],
      codex: ['C:\\Users\\me\\.codex\\sessions'],
    });
  });

  it('skips docker-desktop distros (only running distros are listed)', async () => {
    const seen: string[] = [];
    const roots = await discoverRoots({}, 'win32', 'C:\\Users\\me', {
      listDistros: async () => ['docker-desktop', 'docker-desktop-data', 'Ubuntu'],
      readdir: async (p: string) => {
        seen.push(p);
        throw new Error('ENOENT');
      },
    });
    expect(roots.claude).toEqual(['C:\\Users\\me\\.claude\\projects']);
    expect(seen.some((p) => p.includes('docker-desktop'))).toBe(false);
    expect(seen.some((p) => p.includes('Ubuntu'))).toBe(true);
  });

  it('parses wsl.exe -l -q UTF-16LE output', async () => {
    const { parseWslList } = await import('../../src/lan/scanner.js');
    expect(parseWslList(Buffer.from('\uFEFFUbuntu\r\nDebian\r\n', 'utf16le'))).toEqual([
      'Ubuntu',
      'Debian',
    ]);
  });
});

describe('session lifecycle', () => {
  const line = (o: unknown) => JSON.stringify(o) + '\n';
  const bg = (tool: string, id: string) =>
    assistant([
      {
        type: 'tool_use',
        id: tool,
        name: 'Bash',
        input: { command: 'e2e', run_in_background: true },
      },
    ]) +
    line({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: tool,
            content: `Command running in background with ID: ${id}`,
          },
        ],
      },
    });
  const note = (id: string) =>
    `<task-notification> <task-id>${id}</task-id> <status>failed</status> </task-notification>`;

  it('a restart finds shells started before the tail; ended ones stay gone', async () => {
    const f = join(proj, 'long.jsonl');
    const pad = line({ type: 'system', content: 'x'.repeat(TAIL_BYTES) });
    writeFileSync(
      f,
      bg('t1', 'devsrv') +
        bg('t2', 'done1') +
        line({ type: 'queue-operation', operation: 'enqueue', content: note('done1') }) +
        pad +
        pad +
        edit('a.ts'),
    );
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['long', 'long/sh/devsrv']);
  });

  it('a shell that ends mid-turn (queued notification, no user message) leaves', async () => {
    const f = join(proj, 's.jsonl');
    writeFileSync(f, bg('t1', 'bga') + bg('t2', 'bgb'));
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['s', 's/sh/bga', 's/sh/bgb']);
    appendFileSync(
      f,
      line({ type: 'queue-operation', operation: 'enqueue', content: note('bga') }),
    );
    appendFileSync(
      f,
      line({ type: 'attachment', attachment: { type: 'queued_command', prompt: note('bgb') } }),
    );
    await advance(1_000);
    expect(scanner.views().map((v) => v.id)).toEqual(['s']);
  });

  it('batched notifications in one user message end every shell', async () => {
    const f = join(proj, 's.jsonl');
    writeFileSync(f, bg('t1', 'bga') + bg('t2', 'bgb'));
    await scanner.discover();
    appendFileSync(f, line({ type: 'user', message: { content: note('bga') + note('bgb') } }));
    await advance(1_000);
    expect(scanner.views().map((v) => v.id)).toEqual(['s']);
  });

  it('a transcript moved to another project dir (worktree) keeps one agent, same number, shells', async () => {
    const f = join(proj, 's.jsonl');
    writeFileSync(f, bg('t1', 'bga'));
    await scanner.discover();
    const moved = join(dir, 'claude', 'proj-b');
    mkdirSync(moved);
    renameSync(f, join(moved, 's.jsonl'));
    appendFileSync(join(moved, 's.jsonl'), edit('x.ts'));
    await scanner.discover();
    await advance(1_000);
    const views = scanner.views();
    expect(views.map((v) => v.id)).toEqual(['s', 's/sh/bga']);
    expect(views[0]).toMatchObject({ num: 1, act: 'edit' });
  });
});

describe('closed sessions (Claude sessions/<pid>.json registry)', () => {
  const reg = (pid: number, sessionId: string, procStart?: string) => {
    mkdirSync(join(dir, 'sessions'), { recursive: true });
    writeFileSync(
      join(dir, 'sessions', `${pid}.json`),
      JSON.stringify({ pid, sessionId, procStart }),
    );
  };
  let state: PidState | 'throw';
  const pids: CheckPids = async (_domain, entries) => {
    if (state === 'throw') throw new Error('wsl.exe timed out');
    return new Map(entries.map((e) => [e.pid, state as PidState]));
  };
  beforeEach(() => {
    state = 'alive';
    scanner = new Scanner(
      { claude: [join(dir, 'claude')], codex: [join(dir, 'codex')] },
      () => t,
      pids,
    );
  });

  it('shells started before the live process started died with the old one', async () => {
    const at = (ms: number) => new Date(ms).toISOString();
    const shell = (tool: string, id: string, ms: number) =>
      JSON.stringify({
        type: 'assistant',
        timestamp: at(ms),
        message: {
          content: [
            {
              type: 'tool_use',
              id: tool,
              name: 'Bash',
              input: { command: 'npm run dev', run_in_background: true },
            },
          ],
        },
      }) +
      '\n' +
      JSON.stringify({
        type: 'user',
        timestamp: at(ms),
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: tool,
              content: `Command running in background with ID: ${id}`,
            },
          ],
        },
      }) +
      '\n';
    writeFileSync(
      join(proj, 'rs.jsonl'),
      shell('t1', 'old', t - 60_000) + shell('t2', 'new', t - 1_000),
    );
    mkdirSync(join(dir, 'sessions'), { recursive: true });
    writeFileSync(
      join(dir, 'sessions', '200.json'),
      JSON.stringify({ pid: 200, sessionId: 'rs', startedAt: t - 30_000 }),
    );
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['rs', 'rs/sh/new']);
  });

  it('a live session stays; once its pid is dead it leaves on the next poll, with its subagents', async () => {
    writeFileSync(join(proj, 's1.jsonl'), edit('a.ts'));
    mkdirSync(join(proj, 's1', 'subagents'), { recursive: true });
    writeFileSync(join(proj, 's1', 'subagents', 'agent-x.jsonl'), edit('b.ts'));
    writeFileSync(join(proj, 'other.jsonl'), edit('c.ts')); // no registry entry: TTL as before
    reg(100, 's1');
    await scanner.discover();
    await advance(1_000);
    expect(
      scanner
        .views()
        .map((v) => v.id)
        .sort(),
    ).toEqual(['other', 's1', 's1/sub/agent-x']);
    state = 'dead';
    await scanner.discover();
    await advance(1_000);
    expect(scanner.views().map((v) => v.id)).toEqual(['other']);
  });

  it('closed transcripts are not re-read every cycle; a changed one is looked at again', async () => {
    const p = join(proj, 's1.jsonl');
    writeFileSync(p, edit('a.ts'));
    reg(100, 's1');
    state = 'dead';
    await scanner.discover();
    expect(scanner.views()).toEqual([]);
    rmSync(p); // gone: a later cycle must not even need it
    writeFileSync(p, edit('a.ts'));
    ago(p, 0);
    state = 'alive'; // resumed by a new process
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['s1']);
  });

  it('a finished session whose registry entry is gone (clean exit) leaves; a busy one stays', async () => {
    writeFileSync(
      join(proj, 'done.jsonl'),
      edit('a.ts') + JSON.stringify({ type: 'system', subtype: 'turn_duration' }) + '\n',
    );
    writeFileSync(join(proj, 'busy.jsonl'), edit('b.ts'));
    reg(100, 'done');
    await scanner.discover();
    await advance(1_000);
    expect(
      scanner
        .views()
        .map((v) => v.id)
        .sort(),
    ).toEqual(['busy', 'done']);
    rmSync(join(dir, 'sessions', '100.json'));
    await scanner.discover();
    await advance(1_000);
    expect(scanner.views().map((v) => v.id)).toEqual(['busy']);
  });

  it('no registry at all (older Claude): a finished session stays until the TTL', async () => {
    writeFileSync(
      join(proj, 'done.jsonl'),
      edit('a.ts') + JSON.stringify({ type: 'system', subtype: 'turn_duration' }) + '\n',
    );
    await scanner.discover();
    await scanner.discover();
    await advance(1_000);
    expect(scanner.views().map((v) => v.id)).toEqual(['done']);
  });

  it('a failed check never closes anything (falls back to the TTL)', async () => {
    writeFileSync(join(proj, 's1.jsonl'), edit('a.ts'));
    reg(100, 's1');
    for (const s of ['throw', 'unknown'] as const) {
      state = s;
      await scanner.discover();
      await advance(1_000);
      expect(scanner.views().map((v) => v.id)).toEqual(['s1']);
    }
  });

  it('one live process of a resumed session keeps it open', async () => {
    writeFileSync(join(proj, 's1.jsonl'), edit('a.ts'));
    reg(100, 's1');
    reg(200, 's1');
    const mixed: CheckPids = async (_d, entries) =>
      new Map(entries.map((e) => [e.pid, e.pid === 200 ? 'alive' : 'dead']));
    scanner = new Scanner({ claude: [join(dir, 'claude')], codex: [] }, () => t, mixed);
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['s1']);
  });

  it('a finished Codex turn leaves after 10 minutes, a running one after 30', async () => {
    const d = new Date(t);
    const day = join(
      dir,
      'codex',
      String(d.getFullYear()),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    );
    mkdirSync(day, { recursive: true });
    const meta = (id: string) =>
      JSON.stringify({ type: 'session_meta', payload: { id, source: 'cli' } }) + '\n';
    const done = JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } }) + '\n';
    writeFileSync(join(day, 'rollout-done.jsonl'), meta('done') + done);
    writeFileSync(join(day, 'rollout-busy.jsonl'), meta('busy'));
    ago(join(day, 'rollout-done.jsonl'), 11 * 60_000);
    ago(join(day, 'rollout-busy.jsonl'), 11 * 60_000);
    await scanner.discover();
    expect(scanner.views().map((v) => v.id)).toEqual(['busy']);
  });
});

describe('liveness', () => {
  const NS = 'pid:[4026532223]';
  const self = { ns: NS, machine: '975a0eb4-24d3-43f9-98183fb66dd8a2bb' };
  const dom = (ns = NS) => `linux:975a0eb424d343f998183fb66dd8a2bb:${ns}`;

  it('sameDomain: same namespace (and machine) only; other formats are unknown', () => {
    expect(sameDomain(dom(), self)).toBe(true);
    expect(sameDomain(dom('pid:[4026532222]'), self)).toBe(false); // Claude Desktop's namespace
    expect(sameDomain('linux:ffff:' + NS, self)).toBe(false); // another machine
    expect(sameDomain(undefined, self)).toBe(false); // older Claude: no domain
    expect(sameDomain('win32:1234', self)).toBe(false);
    expect(sameDomain(dom(), null)).toBe(false); // checker's domain unknown (macOS/Windows)
  });

  it('statStart/parseWslProc read field 22, even with spaces and parens in comm', () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3)); // field 3 = '3'
    expect(statStart(`42 (a) b (c)) ${fields.join(' ')}`)).toBe('22');
    const out = `self ${NS} 975a0eb424d343f998183fb66dd8a2bb\n10 ${fields.join(' ')}\r\n11 -\nnot a line\n`;
    const r = parseWslProc(out);
    expect(r.self).toEqual({ ns: NS, machine: '975a0eb424d343f998183fb66dd8a2bb' });
    expect([...r.procs]).toEqual([
      [10, '22'],
      [11, null],
    ]);
  });

  it('judgeWsl: only same-namespace pids are judged; a failed call keeps everything', () => {
    const fields = Array.from({ length: 50 }, (_, i) => String(i + 3));
    const out = `self ${NS} 975a0eb424d343f998183fb66dd8a2bb\n10 ${fields.join(' ')}\n11 -\n12 -\n`;
    const entries = [
      { pid: 10, sessionId: 'a', pidDomain: dom(), procStart: '22' },
      { pid: 11, sessionId: 'b', pidDomain: dom() },
      { pid: 12, sessionId: 'desktop', pidDomain: dom('pid:[4026532222]') },
      { pid: 10, sessionId: 'reused', pidDomain: dom(), procStart: '99' },
    ];
    const st = judgeWsl(entries.slice(0, 3), out);
    expect([...st]).toEqual([
      [10, 'alive'],
      [11, 'dead'],
      [12, 'unknown'],
    ]);
    expect(judgeWsl([entries[3]], out).get(10)).toBe('dead'); // reused pid: other start time
    expect([...judgeWsl(entries.slice(0, 2), null).values()]).toEqual(['unknown', 'unknown']);
  });

  it('checkLocal: a reused pid with another start time is dead; this process is alive', async () => {
    if (process.platform !== 'linux') return;
    const ns = readlinkSync('/proc/self/ns/pid');
    const me = { ns };
    const domain = `linux::${ns}`;
    const real = statStart(readFileSync(`/proc/${process.pid}/stat`, 'utf8'))!;
    const entry = { pid: process.pid, sessionId: 's', pidDomain: domain };
    expect((await checkLocal([{ ...entry, procStart: real }], me)).get(process.pid)).toBe('alive');
    expect((await checkLocal([{ ...entry, procStart: `${real}9` }], me)).get(process.pid)).toBe(
      'dead',
    );
    expect((await checkLocal([{ ...entry, pid: 999_999_999 }], me)).get(999_999_999)).toBe('dead');
    // another namespace (or no pidDomain): never judged
    const other = { ...entry, pidDomain: 'linux::pid:[1]' };
    expect((await checkLocal([other], me)).get(process.pid)).toBe('unknown');
    expect((await checkLocal([{ pid: process.pid, sessionId: 's' }], me)).get(process.pid)).toBe(
      'unknown',
    );
  });

  it('domainOf: WSL roots by distro, everything else local', () => {
    expect(domainOf('\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects')).toBe('Ubuntu');
    expect(domainOf('\\\\wsl$\\Debian\\root\\.claude\\projects')).toBe('Debian');
    expect(domainOf('/home/me/.claude/projects')).toBe('local');
  });
});

describe('process tree CPU/memory', () => {
  // utime stime cutime cstime = fields 14-17, rss = 24 (rest index 11-14, 21)
  const st = (pid: number, ppid: number, ticks: number, rss: number) =>
    `t ${pid} (a b) S ${ppid} ${'0 '.repeat(9)}${ticks} 0 0 0 ${'0 '.repeat(6)}${rss} 0`;

  it('treeUsage: sums a root and everything under it, not its siblings', () => {
    const out = [
      'clk 100 4096',
      st(1, 0, 999, 999),
      st(10, 1, 200, 100),
      st(11, 10, 50, 10),
      st(12, 11, 50, 10),
      st(20, 1, 300, 300),
    ].join('\n');
    const m = treeUsage(out, [10, 20, 99]);
    expect(m.get(10)).toEqual({ cpuSec: 3, mem: 120 * 4096 });
    expect(m.get(20)).toEqual({ cpuSec: 3, mem: 300 * 4096 });
    expect(m.has(99)).toBe(false); // gone
    expect(treeUsage(st(10, 1, 1, 1), [10]).size).toBe(0); // no clk line: nothing
  });

  it('a main session gets CPU % between two checks and memory; peers (brief) never', async () => {
    mkdirSync(join(dir, 'sessions'), { recursive: true });
    writeFileSync(join(dir, 'sessions', '100.json'), JSON.stringify({ pid: 100, sessionId: 'p1' }));
    writeFileSync(join(proj, 'p1.jsonl'), edit('a.ts'));
    let now = t;
    let cpuSec = 10;
    const pids: CheckPids = async (_d, entries) =>
      Object.assign(new Map(entries.map((e) => [e.pid, 'alive' as const])), {
        usage: new Map([[100, { cpuSec, mem: 1000 }]]),
      });
    const s = new Scanner({ claude: [join(dir, 'claude')], codex: [] }, () => now, pids, 4);
    await s.discover();
    await s.poll();
    expect(s.views()[0].proc).toEqual({ mem: 1000 }); // first check: no CPU % yet
    now += 10_000;
    cpuSec += 20; // two of four cores over 10 s
    await s.discover();
    expect(s.views()[0].proc).toEqual({ cpu: 50, mem: 1000 });
    expect(s.views(true)[0].proc).toBeUndefined();
  });
});

describe('WSL liveness checks only for shown sessions', () => {
  it('no WSL session shown: no wsl.exe (the injected checker is never called)', async () => {
    const calls: string[] = [];
    const pids: CheckPids = async (domain, entries) => {
      calls.push(domain);
      return new Map(entries.map((e) => [e.pid, 'alive' as const]));
    };
    const root = '\\\\wsl.localhost\\Ubuntu\\home\\me\\.claude\\projects';
    const s = new Scanner({ claude: [root], codex: [] }, () => t, pids);
    await s.discover();
    await s.discover();
    expect(calls).toEqual([]);
  });

  it('wslSessionsToCheck: shown Claude sessions (and parents of subagents) per distro only', () => {
    const w = (d: string, f: string) =>
      `\\\\wsl.localhost\\${d}\\home\\me\\.claude\\projects\\p\\${f}`;
    const m = wslSessionsToCheck([
      [w('Ubuntu', 'a.jsonl'), newSession('claude', 'a', 'main', 0)],
      [w('Ubuntu', 'a/subagents/x.jsonl'), newSession('claude', 'b/sub/x', 'subagent', 0, 'b')],
      [w('Debian', 'c.jsonl'), newSession('codex', 'c', 'main', 0)],
      ['/home/me/.claude/projects/p/d.jsonl', newSession('claude', 'd', 'main', 0)],
    ]);
    expect([...m].map(([d, ids]) => [d, [...ids]])).toEqual([['Ubuntu', ['a', 'b']]]);
  });

  describe('usage signals', () => {
    const stub = {
      fileUsage: () => ({
        tokens: 500_000,
        rate: 20_000,
        model: 'claude-opus-4-7',
        big: { n: 0, last: 0 },
        cache: 0,
      }),
      sumOf: (k: string) => (k === 'sid' ? 777 : 0),
      keyOf: () => 'sid',
    };
    const shellLine =
      assistant([
        {
          type: 'tool_use',
          id: 'b1',
          name: 'Bash',
          input: { command: 'npm run dev', run_in_background: true },
        },
      ]) +
      JSON.stringify({
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'b1',
              content: 'Command running in background with ID: bg1',
            },
          ],
        },
      }) +
      '\n';

    it('main + subagent get usage, sum only with a child; shells get none', async () => {
      writeFileSync(join(proj, 'sid.jsonl'), shellLine);
      mkdirSync(join(proj, 'sid', 'subagents'), { recursive: true });
      writeFileSync(join(proj, 'sid', 'subagents', 'agent-x.jsonl'), edit('a.ts'));
      scanner.usage = stub;
      await scanner.discover();
      const vs = scanner.views();
      const m = vs.find((v) => v.kind === 'main');
      expect(m?.usage).toEqual({
        tokens: 500_000,
        rate: 20_000,
        model: 'claude-opus-4-7',
        sum: 777,
      });
      expect(vs.find((v) => v.kind === 'subagent')?.usage).toEqual({
        tokens: 500_000,
        rate: 20_000,
        model: 'claude-opus-4-7',
      });
      const shells = vs.filter((v) => v.kind === 'shell');
      expect(shells.length).toBeGreaterThan(0);
      expect(shells.every((v) => v.usage === undefined)).toBe(true);
      // peers get the same totals (redactView keeps tokens/rate/model/sum)
      expect(scanner.views(true).find((v) => v.kind === 'main')?.usage?.tokens).toBe(
        m?.usage?.tokens,
      );
      expect(scanner.liveFiles()).toHaveLength(2);
      expect(scanner.rootsNow().claude).toEqual([join(dir, 'claude')]);
    });

    it('the prompt cache countdown is local only, absent once expired', async () => {
      writeFileSync(join(proj, 'sid.jsonl'), edit('a.ts'));
      let cache = 90;
      scanner.usage = { ...stub, fileUsage: () => ({ ...stub.fileUsage(), cache }) };
      await scanner.discover();
      expect(scanner.views()[0].usage?.cache).toBe(90);
      expect(redactView(scanner.views(true)[0]).usage).not.toHaveProperty('cache');
      cache = 0;
      expect(scanner.views()[0].usage).not.toHaveProperty('cache');
    });

    it('heat goes to peers too; the burn tier is held for HEAT_BURN_HOLD_MS', async () => {
      writeFileSync(join(proj, 'sid.jsonl'), edit('a.ts'));
      let rate = 80_000;
      scanner.usage = { ...stub, fileUsage: () => ({ ...stub.fileUsage(), rate }) };
      await scanner.discover();
      expect(scanner.views(true)[0].heat).toEqual({ size: 1, burn: 3 });
      expect(scanner.views()[0].heat).toEqual({ size: 1, burn: 3 });
      rate = 0;
      t += HEAT_BURN_HOLD_MS - 1;
      expect(scanner.views(true)[0].heat).toEqual({ size: 1, burn: 3 });
      t += 1;
      expect(scanner.views(true)[0].heat).toEqual({ size: 1, burn: 0 });
    });

    it('a lone main has no sum', async () => {
      writeFileSync(join(proj, 'sid.jsonl'), edit('a.ts'));
      scanner.usage = stub;
      await scanner.discover();
      expect(scanner.views()[0].usage).not.toHaveProperty('sum');
    });
  });
});
