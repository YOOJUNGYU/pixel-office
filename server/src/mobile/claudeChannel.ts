// A one-way Claude Code MCP channel. Launching with an explicit UUID ties the channel and
// transcript to the same conversation. The rendezvous file is private to the OS user.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, request, type ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';

export interface PermissionRequest {
  request_id: string;
  tool_name: string;
  description: string;
  input_preview: string;
}
const PERMISSION_TTL_MS = 30 * 60_000;
const PERMISSION_MAX = 16;

/** One AskUserQuestion question, as Claude asked it (answers are keyed by `question`). */
export interface Question {
  question: string;
  header: string;
  multiSelect: boolean;
  options: { label: string; description: string }[];
}
/** A question set the session's PermissionRequest hook is holding for the phone. */
export interface QuestionRequest {
  request_id: string;
  questions: Question[];
}
const QUESTIONS_MAX = 4;
const OPTIONS_MAX = 8;
const QUESTION_TEXT_MAX = 2000;
const ANSWER_MAX = 4000;
/** How long the hook may wait for the phone (Claude Code's hook timeout, seconds). */
const QUESTION_HOOK_TIMEOUT_S = 6 * 3600;
const QUESTION_POLL_MS = 1000;

const text = (v: unknown, max: number) =>
  typeof v === 'string' && v.length <= max ? v : undefined;
/** Claude's AskUserQuestion `questions`, strictly: anything odd → undefined (the PC answers). */
export function parseQuestions(raw: unknown): Question[] | undefined {
  if (!Array.isArray(raw) || !raw.length || raw.length > QUESTIONS_MAX) return;
  const out: Question[] = [];
  for (const q of raw as Record<string, unknown>[]) {
    const question = text(q?.question, QUESTION_TEXT_MAX);
    if (!question || !Array.isArray(q.options) || q.options.length > OPTIONS_MAX) return;
    const options = [];
    for (const o of q.options as Record<string, unknown>[]) {
      const label = text(o?.label, QUESTION_TEXT_MAX);
      if (!label) return;
      options.push({ label, description: text(o.description, QUESTION_TEXT_MAX) ?? '' });
    }
    out.push({
      question,
      header: text(q.header, 100) ?? '',
      multiSelect: q.multiSelect === true,
      options,
    });
  }
  return out;
}
/** The phone's answers: exactly one non-empty string per question. */
export function parseAnswers(raw: unknown, questions: Question[]) {
  if (!raw || typeof raw !== 'object') return;
  const answers: Record<string, string> = {};
  for (const { question } of questions) {
    const a = text((raw as Record<string, unknown>)[question], ANSWER_MAX)?.trim();
    if (!a) return;
    answers[question] = a;
  }
  return Object.keys(raw).length === questions.length ? answers : undefined;
}
const shortId = () =>
  Array.from(randomBytes(5), (b) => 'abcdefghijkmnopqrstuvwxyz'[b % 25]).join('');

export const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const dir = (home = homedir()) => path.join(home, '.pixel-office', 'channels');
const file = (id: string, home?: string) => path.join(dir(home), id + '.json');

export function channelAddress(id: string, home?: string) {
  if (!uuid.test(id)) return;
  try {
    const { port, token } = JSON.parse(readFileSync(file(id, home), 'utf8'));
    if (Number.isInteger(port) && port > 0 && port <= 65535 && /^[\w-]{43}$/.test(token))
      return { port: port as number, token: token as string };
  } catch {
    /* channel is not running */
  }
}

export async function runChannel(id: string) {
  if (!uuid.test(id)) throw new Error('Expected session UUID');
  const token = randomBytes(32).toString('base64url');
  const output = (msg: unknown) =>
    new Promise<void>((resolve, reject) =>
      process.stdout.write(JSON.stringify(msg) + '\n', (err) => (err ? reject(err) : resolve())),
    );
  let ready = false;
  // Tool approvals Claude relayed to this channel (permission relay), by request_id.
  const pending = new Map<string, PermissionRequest & { at: number }>();
  // AskUserQuestion sets the hook holds open (its response waits for the phone's answers).
  const asks = new Map<string, { q: QuestionRequest; res: ServerResponse }>();
  const server = createServer(async (req, res) => {
    if (ready && req.method === 'GET' && /^\/challenge\/[0-9a-f]{32}$/.test(req.url ?? '')) {
      res.end(createHmac('sha256', token).update(req.url!).digest('hex'));
      return;
    }
    if (
      !ready ||
      !['/', '/permission', '/question', '/ask'].includes(req.url ?? '') ||
      req.headers.authorization !== 'Bearer ' + token
    )
      return res.writeHead(403).end();
    for (const [id, p] of pending) if (Date.now() - p.at > PERMISSION_TTL_MS) pending.delete(id);
    if (req.method === 'GET' && req.url === '/permission') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify([...pending.values()].map(({ at: _, ...p }) => p)));
    }
    if (req.method === 'GET' && req.url === '/question') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify([...asks.values()].map(({ q }) => q)));
    }
    if (req.method !== 'POST') return res.writeHead(403).end();
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 32768) return res.writeHead(413).end();
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks).toString();
      if (req.url === '/ask') {
        const questions = parseQuestions((JSON.parse(body) as Record<string, unknown>).questions);
        if (!questions) return res.writeHead(400).end();
        // One question at a time per session: an older set was answered on the PC.
        for (const [id, a] of asks) {
          asks.delete(id);
          a.res.writeHead(409).end();
        }
        const id = shortId();
        asks.set(id, { q: { request_id: id, questions }, res });
        res.once('close', () => {
          if (asks.get(id)?.res === res) asks.delete(id);
        });
        return;
      }
      if (req.url === '/question') {
        const { request_id: id, answers } = JSON.parse(body) as Record<string, unknown>;
        const ask = typeof id === 'string' ? asks.get(id) : undefined;
        const valid = ask && parseAnswers(answers, ask.q.questions);
        if (!ask || !valid) return res.writeHead(409).end();
        asks.delete(id as string);
        ask.res.setHeader('Content-Type', 'application/json');
        ask.res.end(JSON.stringify(valid));
        return res.writeHead(204).end();
      }
      if (req.url === '/permission') {
        const { request_id: id, behavior } = JSON.parse(body) as Record<string, unknown>;
        if (
          typeof id !== 'string' ||
          !pending.has(id) ||
          (behavior !== 'allow' && behavior !== 'deny')
        )
          return res.writeHead(409).end();
        pending.delete(id);
        await output({
          jsonrpc: '2.0',
          method: 'notifications/claude/channel/permission',
          params: { request_id: id, behavior },
        });
        return res.writeHead(204).end();
      }
      await output({
        jsonrpc: '2.0',
        method: 'notifications/claude/channel',
        params: { content: body },
      });
      res.writeHead(204).end();
    } catch {
      res.writeHead(503).end();
    }
  });
  await new Promise<void>((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  );
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing channel port');
  mkdirSync(dir(), { recursive: true, mode: 0o700 });
  try {
    for await (const line of createInterface({ input: process.stdin })) {
      const msg = JSON.parse(line);
      if (msg.method === 'notifications/claude/channel/permission_request') {
        const p = msg.params ?? {};
        const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : '');
        // A question is answered through the hook (answers, not allow/deny).
        if (
          typeof p.request_id === 'string' &&
          /^[a-z]{5}$/.test(p.request_id) &&
          p.tool_name !== 'AskUserQuestion'
        ) {
          pending.set(p.request_id, {
            request_id: p.request_id,
            tool_name: str(p.tool_name, 64),
            description: str(p.description, 500),
            input_preview: str(p.input_preview, 2000),
            at: Date.now(),
          });
          while (pending.size > PERMISSION_MAX) pending.delete(pending.keys().next().value!);
        }
      }
      if (msg.method === 'notifications/initialized') {
        ready = true;
        writeFileSync(file(id), JSON.stringify({ port: address.port, token }), { mode: 0o600 });
      }
      if (msg.id === undefined) continue;
      const result =
        msg.method === 'initialize'
          ? {
              protocolVersion: msg.params.protocolVersion,
              // Permission relay: only this PC's paired, desktop-approved phones can answer
              // (the mobile listener authenticates them; the channel takes the bearer token).
              capabilities: {
                experimental: { 'claude/channel': {}, 'claude/channel/permission': {} },
              },
              serverInfo: { name: 'pixel-office', version: '1.0.0' },
              instructions:
                'Messages from the pixel-office channel are follow-up prompts from the paired phone.',
            }
          : msg.method === 'ping'
            ? {}
            : undefined;
      await output({
        jsonrpc: '2.0',
        id: msg.id,
        ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }),
      });
    }
  } finally {
    for (const a of asks.values()) a.res.destroy();
    server.close();
    if (channelAddress(id)?.token === token) unlinkSync(file(id));
  }
}

export async function launchMobileClaude(args: string[]) {
  const resume = args.length === 2 && args[0] === '--resume' && uuid.test(args[1]);
  if (args.length && !resume) throw new Error('Usage: mobile-claude [--resume UUID]');
  const id = resume ? args[1] : randomUUID();
  const config = {
    mcpServers: {
      'pixel-office': { command: process.execPath, args: [process.argv[1], 'mobile-channel', id] },
    },
  };
  // Questions (AskUserQuestion) go to the phone through a PermissionRequest hook: the PC's
  // dialog stays open beside it, whichever answers first wins. Forward slashes: the hook runs
  // in a shell (Git Bash on Windows).
  const quote = (p: string) => '"' + p.replace(/\\/g, '/') + '"';
  const settings = {
    hooks: {
      PermissionRequest: [
        {
          matcher: 'AskUserQuestion',
          hooks: [
            {
              type: 'command',
              command: quote(process.execPath) + ' ' + quote(process.argv[1]) + ' mobile-question',
              timeout: QUESTION_HOOK_TIMEOUT_S,
            },
          ],
        },
      ],
    },
  };
  const child = spawn(
    'claude',
    [
      resume ? '--resume' : '--session-id',
      id,
      '--mcp-config',
      JSON.stringify(config),
      '--settings',
      JSON.stringify(settings),
      '--dangerously-load-development-channels',
      'server:pixel-office',
    ],
    { stdio: 'inherit' },
  );
  process.exitCode = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

/** Resolves once the transcript records an answer to `question` (the PC answered first). */
function answeredOnPc(file: unknown, question: string) {
  return new Promise<void>((resolve) => {
    if (typeof file !== 'string') return;
    let at: number;
    try {
      at = statSync(file).size;
    } catch {
      return;
    }
    const needle = JSON.stringify(question).slice(1, -1);
    let carry = '';
    const timer = setInterval(() => {
      try {
        const size = statSync(file).size;
        if (size <= at) return;
        const buf = Buffer.alloc(size - at);
        const fd = openSync(file, 'r');
        try {
          readSync(fd, buf, 0, buf.length, at);
        } finally {
          closeSync(fd);
        }
        at = size;
        const lines = (carry + buf.toString()).split('\n');
        carry = lines.pop()!;
        if (lines.some((l) => l.includes('"tool_use_id"') && l.includes(needle))) {
          clearInterval(timer);
          resolve();
        }
      } catch {
        /* transcript rotated or unreadable: keep waiting for the phone */
      }
    }, QUESTION_POLL_MS);
    timer.unref();
  });
}

/** The PermissionRequest hook for AskUserQuestion (`cli.js mobile-question`): hands the
 *  questions to this session's channel and waits for the phone. Printing nothing leaves the
 *  PC's dialog as the only answer (no channel, odd input, PC answered first, channel gone). */
export async function runQuestion() {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  const input = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
  const ch = typeof input.session_id === 'string' && channelAddress(input.session_id);
  const toolInput = input.tool_input as Record<string, unknown> | undefined;
  const questions = parseQuestions(toolInput?.questions);
  if (!ch || input.tool_name !== 'AskUserQuestion' || !questions) return;
  const base = 'http://127.0.0.1:' + ch.port.toString();
  // Same proof as the phone's calls: the listener must hold the token before it gets it.
  const challenge = '/challenge/' + randomBytes(16).toString('hex');
  const proof = await fetch(base + challenge, { signal: AbortSignal.timeout(5000) })
    .then((r) => r.text())
    .catch(() => '');
  if (proof !== createHmac('sha256', ch.token).update(challenge).digest('hex')) return;
  const answers = await new Promise<Record<string, string> | null>((resolve) => {
    // node:http, not fetch: the answer may take hours and fetch gives up on headers at 300 s.
    const req = request(
      base + '/ask',
      {
        method: 'POST',
        headers: { authorization: 'Bearer ' + ch.token, 'content-type': 'application/json' },
      },
      (res) => {
        const body: Buffer[] = [];
        res.on('data', (c: Buffer) => body.push(c));
        res.on('end', () => {
          try {
            resolve(
              res.statusCode === 200
                ? (parseAnswers(JSON.parse(Buffer.concat(body).toString()), questions) ?? null)
                : null,
            );
          } catch {
            resolve(null);
          }
        });
        res.on('error', () => resolve(null));
      },
    );
    req.on('error', () => resolve(null));
    req.end(JSON.stringify({ questions }));
    void answeredOnPc(input.transcript_path, questions[0].question).then(() => {
      req.destroy();
      resolve(null);
    });
  });
  if (answers)
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow', updatedInput: { ...toolInput, answers } },
        },
      }),
    );
  process.exit(0);
}
