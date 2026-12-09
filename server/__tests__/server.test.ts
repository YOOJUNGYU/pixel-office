import * as net from 'net';
import { afterEach, describe, expect, it } from 'vitest';

import { PixelAgentsServer } from '../src/server.js';

describe('PixelAgentsServer', () => {
  const server = new PixelAgentsServer();

  afterEach(async () => {
    await server.stop();
  });

  it('starts on an ephemeral port and answers the health check', async () => {
    const { port } = await server.start({ logger: false });
    expect(port).toBeGreaterThan(0);
    const res = await fetch(`http://127.0.0.1:${port.toString()}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', pid: process.pid });
  });

  it('reports a "server is off" page polling /api/health?waiting (cli.ts skips --open)', async () => {
    let waiting = 0;
    const { port } = await server.start({ logger: false, onWaitingPage: () => waiting++ });
    await fetch(`http://127.0.0.1:${port.toString()}/api/health`);
    expect(waiting).toBe(0);
    expect((await fetch(`http://127.0.0.1:${port.toString()}/api/health?waiting=1`)).ok).toBe(true);
    expect(waiting).toBe(1);
  });

  it('stops listening on stop()', async () => {
    const { port } = await server.start({ logger: false });
    await server.stop();
    await expect(fetch(`http://127.0.0.1:${port.toString()}/api/health`)).rejects.toThrow();
  });

  // A tab the browser froze, or a phone out of reach, never answers a close frame: ws waited
  // 30 s for it, so an update restart left the pages on 다시 연결 중 that long.
  it.each([false, true])(
    'stop(quit=%s) does not wait on a socket that never answers',
    async (quit) => {
      const { port } = await server.start({ logger: false });
      const raw = net.connect(port, '127.0.0.1');
      raw.on('error', () => {});
      raw.write(
        `GET /ws HTTP/1.1\r\nHost: localhost:${port.toString()}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
      await new Promise<void>((r) => raw.once('data', () => r()));
      const t = Date.now();
      await server.stop(quit);
      expect(Date.now() - t).toBeLessThan(3000);
      raw.destroy();
    },
  );
});
