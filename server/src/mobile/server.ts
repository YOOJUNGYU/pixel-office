import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';

import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import Fastify from 'fastify';
import type { WebSocket } from 'ws';

import { handleTranscriptMessage } from '../clientMessageHandler.js';
import { SNAPSHOT_INTERVAL_MS } from '../constants.js';
import type { TranscriptService } from '../lan/transcript.js';
import { uuid } from './claudeChannel.js';
import { MobileDevices, validSubscription } from './devices.js';
import type { MobileIdentity } from './netbird.js';
import { MobilePrompts } from './prompts.js';

export interface MobileOptions {
  origin: string;
  port: number;
  host?: string;
  identity?: MobileIdentity;
  cert?: string;
  key?: string;
  devices: MobileDevices;
  prompts: MobilePrompts;
  snapshot(): Record<string, unknown>;
}

export async function mobileServer(
  options: MobileOptions,
  staticDir: string,
  transcripts: TranscriptService,
  usageMessage: (socket: WebSocket, msg: Record<string, unknown>) => boolean,
  remove: (socket: WebSocket) => void,
) {
  const { devices, prompts } = options;
  const origin = new URL(options.origin);
  if (origin.protocol !== 'https:' || origin.origin !== options.origin)
    throw new Error(
      'PIXEL_OFFICE_MOBILE_ORIGIN must be an HTTPS origin (without a trailing slash)',
    );
  const host = options.host ?? '127.0.0.1';
  if (
    !!options.key !== !!options.cert ||
    (host !== '127.0.0.1' && !options.key && !options.identity)
  )
    throw new Error('A mobile network listener requires both a TLS certificate and private key');
  const tls = options.identity
    ? { https: { cert: options.identity.cert, key: options.identity.key } }
    : options.cert && options.key
      ? { https: { cert: readFileSync(options.cert), key: readFileSync(options.key) } }
      : {};
  const app = Fastify({ bodyLimit: 65536, ...tls });
  await app.register(fastifyWebsocket, { options: { maxPayload: 8192 } });
  const sockets = new Map<WebSocket, string>();
  app.addHook('onRequest', async (req, reply) => {
    const ws = req.headers.upgrade?.toLowerCase() === 'websocket';
    if (
      req.headers.host !== origin.host ||
      ((ws || req.method === 'POST') && req.headers.origin !== origin.origin)
    )
      return reply.code(403).send();
    reply
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY');
    if (req.url.startsWith('/api/') || ws) reply.header('Cache-Control', 'no-store');
  });
  app.addHook('preHandler', async (req, reply) => {
    const url = req.routeOptions.url ?? '';
    if (
      (url.startsWith('/api/') || url === '/ws/mobile') &&
      url !== '/api/pair' &&
      url !== '/api/device' &&
      !devices.identify(req.headers.cookie)
    )
      return reply.code(401).send();
  });
  // Only the phone shell and its static dependencies are published by this listener.
  await app.register(fastifyStatic, { root: staticDir, serve: false });
  app.get('/', (_, reply) => reply.sendFile('mobile.html'));
  if (options.identity) {
    const ca = new X509Certificate(options.identity.ca);
    app.get('/PixelOffice-CA.cer', (_, reply) =>
      reply
        .type('application/pkix-cert')
        .header('Cache-Control', 'no-store')
        .header('X-PixelOffice-Fingerprint', ca.fingerprint256)
        .header('Content-Disposition', 'attachment; filename="PixelOffice-CA.cer"')
        .send(ca.raw),
    );
  }
  for (const file of ['mobile.webmanifest', 'mobile-sw.js', 'apple-touch-icon.png'])
    app.get('/' + file, (_, reply) => reply.sendFile(file));
  for (const dir of ['assets', 'icons', 'fonts'])
    app.get('/' + dir + '/:file', (req, reply) => {
      const { file } = req.params as { file: string };
      if (!/^[\w.-]+\.(?:js|css|png|woff2)$/.test(file)) return reply.code(404).send();
      return reply.sendFile(dir + '/' + file);
    });

  app.post('/api/pair', (req, reply) => {
    const { code, label } = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 64 ||
      /[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(label)
    )
      return reply.code(400).send();
    const token = devices.pair(code, label.trim());
    if (!token) return reply.code(403).send();
    return reply
      .header(
        'Set-Cookie',
        '__Host-po-device=' +
          token +
          '; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000',
      )
      .code(202)
      .send({ status: 'pending' });
  });
  app.get('/api/device', (req, reply) => {
    const id = devices.identify(req.headers.cookie);
    if (id) return { pushKey: devices.publicKey, subscribed: devices.subscribed(id) };
    const pending = devices.waiting(req.headers.cookie);
    if (pending)
      return reply.code(202).send({ status: 'pending', verification: pending.verification });
    return reply.code(401).send();
  });
  app.post('/api/push', (req, reply) => {
    const subscription = (req.body as { subscription?: unknown } | null)?.subscription;
    if (subscription !== null && !validSubscription(subscription)) return reply.code(400).send();
    const device = devices.identify(req.headers.cookie)!;
    devices.subscribe(device, subscription ?? undefined);
    return subscription
      ? devices.test(device, options.origin).then((sent) => ({ ok: true, sent }))
      : { ok: true };
  });
  app.get('/api/prompt', (req) => prompts.status(String((req.query as { id?: string }).id ?? '')));
  app.post('/api/permission', async (req, reply) => {
    const { id, request, behavior } = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof id !== 'string' ||
      typeof request !== 'string' ||
      !/^[a-z]{5}$/.test(request) ||
      (behavior !== 'allow' && behavior !== 'deny')
    )
      return reply.code(400).send();
    try {
      await prompts.decide(id, request, behavior);
      return { ok: true };
    } catch {
      return reply.code(409).send({ error: 'delivery-failed' });
    }
  });
  app.post('/api/answer', async (req, reply) => {
    const { id, request, answers } = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof id !== 'string' ||
      typeof request !== 'string' ||
      !/^[a-z]{5}$/.test(request) ||
      !answers ||
      typeof answers !== 'object' ||
      Object.values(answers).some((a) => typeof a !== 'string')
    )
      return reply.code(400).send();
    try {
      await prompts.answer(id, request, answers as Record<string, string>);
      return { ok: true };
    } catch {
      return reply.code(409).send({ error: 'delivery-failed' });
    }
  });
  app.post('/api/prompt', async (req, reply) => {
    const { id, text, request } = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof id !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.includes('\0') ||
      Buffer.byteLength(text) > 24000 ||
      typeof request !== 'string' ||
      !uuid.test(request)
    )
      return reply.code(400).send();
    try {
      return {
        status: await prompts.send(devices.identify(req.headers.cookie)!, request, id, text),
      };
    } catch (err) {
      const reason = err instanceof Error ? err.message : '';
      return reply.code(409).send({
        error: [
          'busy',
          'request-conflict',
          'read-only',
          'missing-cli',
          'unsupported-account',
          'missing-folder',
        ].includes(reason)
          ? reason
          : 'delivery-failed',
      });
    }
  });
  app.get('/api/folders', async (req, reply) => {
    const { at } = req.query as { at?: unknown };
    if (at !== undefined && typeof at !== 'string') return reply.code(400).send();
    try {
      return await prompts.folders(at);
    } catch {
      return reply.code(404).send({ error: 'missing-folder' });
    }
  });
  app.post('/api/session', async (req, reply) => {
    const { folder, provider, mode, text, request } = (req.body ?? {}) as Record<string, unknown>;
    if (
      typeof folder !== 'string' ||
      (provider !== 'claude' && provider !== 'codex') ||
      typeof mode !== 'string' ||
      typeof text !== 'string' ||
      !text.trim() ||
      text.includes('\0') ||
      Buffer.byteLength(text) > 24000 ||
      typeof request !== 'string' ||
      !uuid.test(request)
    )
      return reply.code(400).send();
    try {
      const device = devices.identify(req.headers.cookie)!;
      return { status: await prompts.start(device, request, folder, provider, mode, text) };
    } catch (err) {
      const reason = err instanceof Error ? err.message : '';
      return reply.code(409).send({
        error: [
          'busy',
          'request-conflict',
          'missing-cli',
          'unsupported-account',
          'missing-folder',
        ].includes(reason)
          ? reason
          : 'delivery-failed',
      });
    }
  });
  app.get('/ws/mobile', { websocket: true }, (socket, req) => {
    const id = devices.identify(req.headers.cookie);
    if (!id) return socket.terminate();
    sockets.set(socket, id);
    const send = (msg: Record<string, unknown>) => {
      if (socket.readyState === 1) socket.send(JSON.stringify(msg));
    };
    send({ type: 'officeAccess', readOnly: true });
    send(options.snapshot());
    socket.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (!usageMessage(socket, msg)) handleTranscriptMessage(msg, send, transcripts, socket);
      } catch {
        /* ignore malformed read requests */
      }
    });
    socket.on('close', () => {
      sockets.delete(socket);
      transcripts.close(socket);
      remove(socket);
    });
  });
  const timer = setInterval(() => {
    if (!sockets.size) return;
    const snap = JSON.stringify(options.snapshot());
    for (const s of sockets.keys()) if (s.readyState === 1) s.send(snap);
  }, SNAPSHOT_INTERVAL_MS);
  const disconnect = (id?: string) => {
    for (const [socket, owner] of sockets) if (id === undefined || owner === id) socket.terminate();
  };
  app.addHook('onClose', async () => clearInterval(timer));
  try {
    await app.listen({ host, port: options.port });
  } catch (err) {
    clearInterval(timer);
    throw err;
  }
  return { app, disconnect };
}
