import type { FastifyInstance, FastifyRequest } from 'fastify';

import { uuid } from './claudeChannel.js';
import type { MobilePrompts } from './prompts.js';

/** The session input API (prompt, approvals, answers, new sessions): the phone listener and the
 *  desktop's loopback server share it. `deviceOf` scopes the double-submit receipts. */
export function promptRoutes(
  app: FastifyInstance,
  prompts: MobilePrompts,
  deviceOf: (req: FastifyRequest) => string,
) {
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
        status: await prompts.send(deviceOf(req), request, id, text),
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
      const device = deviceOf(req);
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
}
