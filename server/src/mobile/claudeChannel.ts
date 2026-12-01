// A one-way Claude Code MCP channel. Launching with an explicit UUID ties the channel and
// transcript to the same conversation. The rendezvous file is private to the OS user.
import { spawn } from 'node:child_process';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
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
  const server = createServer(async (req, res) => {
    if (ready && req.method === 'GET' && /^\/challenge\/[0-9a-f]{32}$/.test(req.url ?? '')) {
      res.end(createHmac('sha256', token).update(req.url!).digest('hex'));
      return;
    }
    if (
      !ready ||
      (req.url !== '/' && req.url !== '/permission') ||
      req.headers.authorization !== 'Bearer ' + token
    )
      return res.writeHead(403).end();
    for (const [id, p] of pending) if (Date.now() - p.at > PERMISSION_TTL_MS) pending.delete(id);
    if (req.method === 'GET' && req.url === '/permission') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify([...pending.values()].map(({ at: _, ...p }) => p)));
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
        if (typeof p.request_id === 'string' && /^[a-z]{5}$/.test(p.request_id)) {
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
  const child = spawn(
    'claude',
    [
      resume ? '--resume' : '--session-id',
      id,
      '--mcp-config',
      JSON.stringify(config),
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
