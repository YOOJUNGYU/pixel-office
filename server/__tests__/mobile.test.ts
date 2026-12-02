import { spawn } from 'node:child_process';
import { generateKeyPairSync, randomUUID, X509Certificate } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { get as httpsGet } from 'node:https';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';

import { afterEach, expect, it, vi } from 'vitest';
import * as webpush from 'web-push';
import { WebSocket } from 'ws';

import { FileStateAdapter } from '../src/fileStateAdapter.js';
import { createHttpServer } from '../src/httpServer.js';
import { TranscriptService } from '../src/lan/transcript.js';
import { MobileDevices, validSubscription } from '../src/mobile/devices.js';
import { localPeerAddress, peerIdentity } from '../src/mobile/netbird.js';
import { MobilePrompts } from '../src/mobile/prompts.js';
import { mobileServer } from '../src/mobile/server.js';

vi.mock('web-push', { spy: true });

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'po-mobile-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('reuses the local NetBird identity and signs only the peer IP certificate', async () => {
  expect(localPeerAddress('0.0.0.0')).toBe(false);
  expect(localPeerAddress('127.0.0.1')).toBe(false);
  const dir = temp();
  const ip = '100.80.12.34';
  const identity = await peerIdentity(dir, ip);
  const ca = new X509Certificate(identity.ca);
  const leaf = new X509Certificate(identity.cert);
  expect(ca.ca).toBe(true);
  expect(leaf.ca).toBe(false);
  expect(leaf.verify(ca.publicKey)).toBe(true);
  expect(leaf.checkIP(ip)).toBe(ip);
  expect(leaf.checkIP('100.80.12.35')).toBeUndefined();
  expect(await peerIdentity(dir, ip)).toEqual(identity);
});
it('enrolls only newly issued roots, preserves existing trust, and avoids repeated OS prompts', async () => {
  const dir = temp();
  const ip = '100.80.12.34';
  const enrollment = {
    previous: '',
    trusted: vi.fn(async (): Promise<'absent' | 'trusted'> => 'absent'),
    remember: vi.fn(async (fingerprint: string) => {
      enrollment.previous = fingerprint;
    }),
    register: vi.fn(async (_root: X509Certificate) => {}),
  };
  const legacy = await peerIdentity(dir, ip);
  enrollment.trusted.mockResolvedValueOnce('trusted');
  expect(await peerIdentity(dir, ip, enrollment)).toEqual(legacy);
  expect(enrollment.register).not.toHaveBeenCalled();
  enrollment.previous = '';
  const fresh = await peerIdentity(dir, ip, enrollment);
  expect(fresh.ca).not.toBe(legacy.ca);
  expect(enrollment.register.mock.calls[0][0].fingerprint256).toBe(
    new X509Certificate(fresh.ca).fingerprint256,
  );
  expect(await peerIdentity(dir, ip, enrollment)).toEqual(fresh);
  expect(enrollment.register).toHaveBeenCalledTimes(1);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  enrollment.register.mockRejectedValueOnce(new Error('declined'));
  const rotated = await peerIdentity(dir, '100.80.12.35', enrollment);
  expect(await peerIdentity(dir, '100.80.12.35', enrollment)).toEqual(rotated);
  expect(enrollment.register).toHaveBeenCalledTimes(2);
});

it('exports the same public CA on desktop and phone and reports host trust separately', async () => {
  const dir = temp();
  writeFileSync(path.join(dir, 'mobile.html'), '<title>phone</title>');
  const host = '127.0.0.1';
  const identity = await peerIdentity(dir, host);
  const devices = new MobileDevices(dir);
  const transcripts = new TranscriptService({ transcriptOf: () => undefined });
  const opts = {
    origin: 'https://' + host,
    host,
    port: 0,
    identity,
    devices,
    prompts: new MobilePrompts(() => undefined),
    snapshot: () => ({}),
  };
  const desktop = await createHttpServer({
    adapter: new FileStateAdapter(),
    logger: false,
    port: 0,
    staticDir: dir,
    transcripts,
    mobile: async (pairing) => (pairing ? opts : undefined),
  });
  const base = 'http://127.0.0.1:' + String(desktop.port);
  try {
    expect((await fetch(base + '/api/mobile/certificate')).status).toBe(404);
    const pair = await fetch(base + '/api/mobile/pairing', { method: 'POST' });
    expect(pair.status).toBe(200);
    const ca = await fetch(base + '/api/mobile/certificate');
    const der = Buffer.from(await ca.arrayBuffer());
    const fingerprint = new X509Certificate(der).fingerprint256;
    expect(await pair.json()).toMatchObject({
      certificateFingerprint: fingerprint,
      publicCertificate: der.toString('base64url'),
    });
    const trust = () => fetch(base + '/api/mobile/certificate/trust').then((r) => r.json());
    const canReadStore = typeof tls.getCACertificates === 'function';
    expect(await trust()).toEqual({ fingerprint, status: canReadStore ? 'absent' : 'unknown' });
    if (canReadStore && process.platform === 'linux') {
      // A private OpenSSL store models installing the cert after opening the PWA.
      const trustFile = path.join(dir, 'trusted.pem');
      writeFileSync(trustFile, identity.ca);
      vi.stubEnv('SSL_CERT_FILE', trustFile);
      expect(await trust()).toEqual({ fingerprint, status: 'trusted' });
      writeFileSync(trustFile, '');
      expect(await trust()).toEqual({ fingerprint, status: 'absent' });
    }
    const denied = await fetch(base + '/api/mobile/certificate', {
      headers: { Origin: 'https://other.example' },
    });
    expect(denied.status).toBe(403);
    // Allowed folders for phone sessions: picked from a folder listing, kept in config.json.
    vi.stubEnv('HOME', dir);
    mkdirSync(path.join(dir, 'proj'));
    mkdirSync(path.join(dir, '.hidden'));
    const browse = (await (
      await fetch(base + '/api/mobile/browse?path=' + encodeURIComponent(dir))
    ).json()) as { dirs: string[] };
    expect(browse).toMatchObject({ path: dir, parent: path.dirname(dir), home: dir, more: false });
    expect(browse.dirs).toContain('proj');
    expect(browse.dirs).not.toContain('.hidden');
    expect(await (await fetch(base + '/api/mobile/browse?path=relative')).json()).toMatchObject({
      path: dir,
    });
    expect((await fetch(base + '/api/mobile/browse?path=/nope/none')).status).toBe(404);
    const setRoots = (roots: unknown) =>
      fetch(base + '/api/mobile/folders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roots }),
      });
    expect((await setRoots(['relative'])).status).toBe(400);
    expect(await (await setRoots(['/nope/none'])).json()).toEqual({
      error: 'missing',
      path: '/nope/none',
    });
    const proj = path.join(dir, 'proj');
    expect(await (await setRoots([proj + '/', proj])).json()).toEqual({ roots: [proj] });
    expect(await (await fetch(base + '/api/mobile/folders')).json()).toEqual({ roots: [proj] });
    const phone = await mobileServer(
      opts,
      dir,
      transcripts,
      () => false,
      () => {},
    );
    try {
      const download = await phone.app.inject({ url: '/PixelOffice-CA.cer', headers: { host } });
      expect(download.statusCode).toBe(200);
      expect(download.headers['content-disposition']).toContain('PixelOffice-CA.cer');
      expect(download.headers['x-pixeloffice-fingerprint']).toBe(fingerprint);
      expect(download.rawPayload).toEqual(der);
      expect(
        (await phone.app.inject({ url: '/api/mobile/certificate/trust', headers: { host } }))
          .statusCode,
      ).toBe(404);
      const address = phone.app.server.address();
      if (!address || typeof address === 'string') throw new Error('port');
      const status = await new Promise((resolve) => {
        httpsGet(
          {
            hostname: host,
            port: address.port,
            path: '/api/device',
            ca: identity.ca,
            headers: { host },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        ).on('error', (err) => resolve(err.message));
      });
      expect(status).toBe(401); // trusted TLS, device approval still required
    } finally {
      await phone.app.close();
    }
  } finally {
    await desktop.app.close();
    transcripts.stop();
  }
});
it('pairs once with an attempt limit, persists a hashed credential and key, and revokes both access and push', () => {
  const dir = temp();
  const devices = new MobileDevices(dir);
  const first = devices.issue();
  expect(devices.issue(true)).toEqual(first);
  const code = first.code;
  for (let i = 0; i < 8; i++) expect(devices.pair('bad', 'phone')).toBeUndefined();
  expect(devices.pair(code, 'phone')).toBeUndefined();
  const fresh = devices.issue().code;
  const token = devices.pair(fresh, 'phone')!;
  expect(devices.pair(fresh, 'phone')).toBeUndefined();
  expect(readFileSync(path.join(dir, 'mobile-devices.json'), 'utf8')).not.toContain(token);
  const cookie = '__Host-po-device=' + token;
  expect(devices.identify(cookie)).toBeUndefined();
  const [request] = devices.list().pending;
  expect(request.verification).toMatch(/^\d{6}$/);
  expect(devices.waiting(cookie)).toMatchObject({ verification: request.verification });
  expect(new MobileDevices(dir).waiting(cookie)).toBeUndefined();
  expect(devices.decide(request.id, true)).toBe(true);
  expect(devices.identify(cookie)).toBe(request.id);
  expect(devices.decide(request.id, true)).toBe(false);
  expect(devices.list().approved).toMatchObject([{ label: 'phone' }]);
  const restarted = new MobileDevices(dir);
  expect(restarted.publicKey).toEqual(devices.publicKey);
  expect(restarted.identify(cookie)).toEqual(devices.identify(cookie));
  restarted.clear();
  expect(restarted.identify(cookie)).toBeUndefined();
});

it('rejects expired and denied requests and revokes previously paired legacy credentials', async () => {
  vi.useFakeTimers();
  const dir = temp();
  const devices = new MobileDevices(dir);
  const token = devices.pair(devices.issue().code, 'phone');
  const cookie = '__Host-po-device=' + token;
  const id = devices.list().pending[0].id;
  vi.advanceTimersByTime(300_000);
  expect(devices.decide(id, true)).toBe(false);
  expect(devices.waiting(cookie)).toBeUndefined();
  expect(devices.identify(cookie)).toBeUndefined();
  const denied = '__Host-po-device=' + devices.pair(devices.issue().code, 'tablet');
  const next = devices.list().pending[0].id;
  expect(devices.decide(next, false)).toBe(true);
  expect(devices.decide(next, true)).toBe(false);
  expect(devices.identify(denied)).toBeUndefined();
  const file = path.join(dir, 'mobile-devices.json');
  const { vapid } = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(
    file,
    JSON.stringify({ vapid, devices: { [id]: { subscription: { endpoint: 'legacy' } } } }),
  );
  const upgraded = new MobileDevices(dir);
  expect(upgraded.identify(cookie)).toBeUndefined();
  expect(upgraded.list().approved).toEqual([]);
  expect(upgraded.publicKey).toBe(vapid.publicKey);
  const send = vi.mocked(webpush.sendNotification);
  await upgraded.notify('done', 'test', 'test', 'turn-1', 'https://office.example.org');
  expect(send).not.toHaveBeenCalled();
});

it('delivers encrypted completion payloads only to subscribed phones and expires a gone endpoint', async () => {
  const devices = new MobileDevices(temp());
  const token = devices.pair(devices.issue().code, 'phone');
  devices.decide(devices.list().pending[0].id, true);
  const id = devices.identify('__Host-po-device=' + token)!;
  const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).publicKey.export({
    format: 'jwk',
  });
  const p256dh = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(key.x!, 'base64url'),
    Buffer.from(key.y!, 'base64url'),
  ]).toString('base64url');
  const sub = {
    endpoint: 'https://web.push.apple.com/test',
    keys: { auth: Buffer.alloc(16).toString('base64url'), p256dh },
  };
  expect(validSubscription(sub)).toBe(true);
  expect(validSubscription({ ...sub, endpoint: 'https://127.0.0.1/internal' })).toBe(false);
  devices.subscribe(id, sub);
  devices.pair(devices.issue().code, 're-paired phone');
  const replacement = devices.list().pending[0].id;
  devices.decide(replacement, true);
  devices.subscribe(replacement, sub);
  expect(devices.subscribed(id)).toBe(false);
  const send = vi
    .mocked(webpush.sendNotification)
    .mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
  await devices.notify('waiting', 'test', 'Claude #1', 'question-1', 'https://office.example.org', {
    title: '로그인 버그 수정',
    folder: 'app',
    detail: 'x'.repeat(500),
  });
  const wait = JSON.parse(String(send.mock.calls[0][1]));
  expect(wait.detail).toHaveLength(180);
  expect(wait).toMatchObject({
    kind: 'waiting',
    id: 'test',
    label: 'Claude #1',
    title: '로그인 버그 수정',
    folder: 'app',
    eventId: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  send.mockRejectedValue({ statusCode: 410 });
  await devices.notify('done', 'test', 'Claude #1', 'turn-1', 'https://office.example.org');
  expect(send).toHaveBeenCalledWith(
    sub,
    expect.stringContaining('"kind":"done"'),
    expect.objectContaining({ vapidDetails: expect.anything() }),
  );
  expect(send).toHaveBeenCalledTimes(2);
  expect(devices.subscribed(replacement)).toBe(false);
});

// Use a test CLI in a private PATH. No real conversation or model invocation is involved.
it.skipIf(process.platform === 'win32')(
  'passes a multiline prompt as one literal argument, and coalesces retries',
  async () => {
    const dir = temp();
    const call = path.join(dir, 'calls');
    writeFileSync(
      path.join(dir, 'codex'),
      '#!' +
        process.execPath +
        '\nrequire("node:fs").appendFileSync(process.env.PO_TEST_CALL, JSON.stringify(process.argv.slice(2))+"\\n");',
      { mode: 0o700 },
    );
    vi.stubEnv('PO_TEST_CALL', call);
    vi.stubEnv('PATH', dir + path.delimiter + process.env.PATH);
    const id = randomUUID();
    const prompts = new MobilePrompts((key) =>
      key === 'usage:' + id
        ? { kind: 'main', provider: 'codex', file: 'test', title: '', folder: '', num: 1 }
        : undefined,
    );
    expect(prompts.mode('missing')).toBe('read');
    const text = '-v\n두 번째 줄 $HOME "글"';
    const request = randomUUID();
    const send = () => prompts.send('paired', request, 'usage:' + id, text);
    expect(await Promise.all([send(), send()])).toEqual(['queued', 'queued']);
    expect(JSON.parse(readFileSync(call, 'utf8'))).toEqual([
      'queue',
      '--thread',
      id,
      '--resume',
      '--message=' + text,
    ]);
    await expect(prompts.send('paired', request, 'usage:' + id, 'different')).rejects.toThrow(
      'conflict',
    );
  },
);

it.skipIf(process.platform === 'win32')(
  'resumes a Claude session without a channel headless, in its folder and permission mode',
  async () => {
    const dir = temp();
    const call = path.join(dir, 'calls');
    writeFileSync(
      path.join(dir, 'claude'),
      '#!' +
        process.execPath +
        '\nconst fs=require("node:fs");fs.writeFileSync(process.env.PO_TEST_CALL, JSON.stringify({argv:process.argv.slice(2),cwd:process.cwd(),stdin:fs.readFileSync(0,"utf8")}));',
      { mode: 0o700 },
    );
    vi.stubEnv('PO_TEST_CALL', call);
    vi.stubEnv('PATH', dir + path.delimiter + process.env.PATH);
    const id = randomUUID();
    const file = path.join(dir, id + '.jsonl');
    writeFileSync(
      file,
      JSON.stringify({ type: 'user', cwd: dir, permissionMode: 'acceptEdits' }) + '\n',
    );
    let working = false;
    const prompts = new MobilePrompts(
      (key) =>
        key === id
          ? { kind: 'main', provider: 'claude', file, title: '', folder: '', num: 1 }
          : undefined,
      {
        state: () => (working ? 'working' : 'idle'),
        roots: () => [dir],
        logFile: path.join(dir, 'log'),
      },
    );
    expect(prompts.mode(id)).toBe('resume');
    working = true;
    await expect(prompts.send('paired', randomUUID(), id, 'hi')).rejects.toThrow('busy');
    working = false;
    expect(await prompts.send('paired', randomUUID(), id, '두 줄\n$HOME')).toBe('resumed');
    expect(JSON.parse(readFileSync(call, 'utf8'))).toEqual({
      argv: ['-p', '--resume', id, '--permission-mode', 'acceptEdits'],
      cwd: realpathSync(dir),
      stdin: '두 줄\n$HOME',
    });
    // A new session: only a folder inside an allowed root, never a path from the phone.
    expect(await new MobilePrompts(() => undefined).folders()).toEqual({
      configured: false,
      folders: [],
    });
    const proj = path.join(dir, 'proj');
    mkdirSync(path.join(proj, 'inner'), { recursive: true });
    mkdirSync(path.join(dir, '.hidden'));
    symlinkSync(tmpdir(), path.join(dir, 'link'));
    const { folders: roots } = await prompts.folders();
    expect(roots).toEqual([{ id: roots[0].id, name: dir, path: dir }]);
    const { folders: subs } = await prompts.folders(roots[0].id);
    expect(subs).toEqual([{ id: roots[0].id + '/proj', name: 'proj', path: proj }]);
    expect((await prompts.folders(subs[0].id)).folders.map((f) => f.name)).toEqual(['inner']);
    const r = roots[0].id;
    for (const bad of [r + '/..', r + '/', 'nope', r + '/proj/../..', r + '/link', r + '/x'])
      await expect(prompts.folders(bad)).rejects.toThrow('missing-folder');
    const folder = subs[0];
    await expect(
      prompts.start('paired', randomUUID(), 'nope', 'claude', 'acceptEdits', 'x'),
    ).rejects.toThrow('missing-folder');
    await expect(
      prompts.start('paired', randomUUID(), folder.id, 'claude', 'bypassPermissions', 'x'),
    ).rejects.toThrow('missing-folder');
    expect(await prompts.start('paired', randomUUID(), folder.id, 'claude', 'plan', '새 일')).toBe(
      'started',
    );
    const made = JSON.parse(readFileSync(call, 'utf8'));
    expect(made.argv).toEqual(['-p', '--session-id', made.argv[2], '--permission-mode', 'plan']);
    expect(made).toMatchObject({ cwd: realpathSync(proj), stdin: '새 일' });
  },
);

it('serves a separate phone shell, authenticates reads, restricts origin and routes, and closes revoked sockets', async () => {
  const dir = temp();
  writeFileSync(path.join(dir, 'mobile.html'), '<title>phone</title>');
  const devices = new MobileDevices(dir);
  const origin = 'https://phone.example.org';
  const headers = { host: 'phone.example.org', origin };
  const transcripts = new TranscriptService({ transcriptOf: () => undefined });
  const { app, disconnect } = await mobileServer(
    {
      origin,
      port: 0,
      devices,
      prompts: new MobilePrompts(() => undefined),
      snapshot: () => ({ type: 'officeSnapshot' }),
    },
    dir,
    transcripts,
    () => false,
    () => {},
  );
  try {
    expect((await app.inject({ url: '/', headers })).body).toContain('phone');
    expect((await app.inject({ url: '/api/device', headers })).statusCode).toBe(401);
    expect(
      (await app.inject({ url: '/api/device', headers: { ...headers, host: 'other.example.org' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/pair',
          headers: { ...headers, origin: 'https://other.example.org' },
          payload: { code: devices.issue().code, label: 'My phone' },
        })
      ).statusCode,
    ).toBe(403);
    const pair = await app.inject({
      method: 'POST',
      url: '/api/pair',
      headers,
      payload: { code: devices.issue().code, label: 'My phone' },
    });
    expect(pair.statusCode).toBe(202);
    expect(pair.headers['set-cookie']).toContain('HttpOnly; Secure; SameSite=Strict');
    const auth = { ...headers, cookie: String(pair.headers['set-cookie']).split(';')[0] };
    const [request] = devices.list().pending;
    const status = await app.inject({ url: '/api/device', headers: auth });
    expect(status.statusCode).toBe(202);
    expect(status.json()).toEqual({ status: 'pending', verification: request.verification });
    for (const url of ['/api/prompt', '/api/push']) {
      expect(
        (await app.inject({ method: 'POST', url, headers: auth, payload: {} })).statusCode,
      ).toBe(401);
    }
    expect((await app.inject({ url: '/api/prompt?id=test', headers: auth })).statusCode).toBe(401);
    const addr = app.server.address();
    if (!addr || typeof addr === 'string') throw new Error('port');
    const wsUrl = 'ws://127.0.0.1:' + addr.port + '/ws/mobile';
    const pendingSocket = new WebSocket(wsUrl, { headers: auth });
    await expect(
      new Promise<void>((resolve, reject) =>
        pendingSocket.once('open', resolve).once('error', reject),
      ),
    ).rejects.toThrow('401');
    devices.decide(request.id, true);
    expect((await app.inject({ url: '/api/device', headers: auth })).json().pushKey).toBe(
      devices.publicKey,
    );
    for (const url of ['/ws', '/api/quit', '/api/mobile/pairing', '/api/mobile/devices']) {
      expect((await app.inject({ method: 'POST', url, headers: auth })).statusCode).toBe(404);
    }
    const denied = new WebSocket(wsUrl, { headers });
    await expect(
      new Promise<void>((resolve, reject) => denied.once('open', resolve).once('error', reject)),
    ).rejects.toThrow('401');
    const ws = new WebSocket(wsUrl, { headers: auth });
    const first = await new Promise<string>((resolve, reject) =>
      ws.once('message', (m) => resolve(m.toString())).once('error', reject),
    );
    expect(JSON.parse(first).type).toBe('officeAccess');
    const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
    const otherCookie = '__Host-po-device=' + devices.pair(devices.issue().code, 'other');
    devices.decide(devices.list().pending[0].id, true);
    const other = new WebSocket(wsUrl, { headers: { ...headers, cookie: otherCookie } });
    await new Promise<void>((resolve, reject) =>
      other.once('message', () => resolve()).once('error', reject),
    );
    devices.revoke(request.id);
    disconnect(request.id);
    await closed;
    expect(other.readyState).toBe(WebSocket.OPEN);
    expect(
      (await app.inject({ url: '/api/device', headers: { ...headers, cookie: otherCookie } }))
        .statusCode,
    ).toBe(200);
    other.close();
    expect((await app.inject({ url: '/api/device', headers: auth })).statusCode).toBe(401);
  } finally {
    disconnect();
    transcripts.stop();
    await app.close();
  }
});

// The bundled channel (dist/cli.js mobile-channel), as Claude Code drives it over stdio.
const CHANNEL_BUNDLE = path.join(__dirname, '../../dist/cli.js');
it.skipIf(!existsSync(CHANNEL_BUNDLE) || process.platform === 'win32')(
  'relays a tool approval through the channel: listed with the token only, answered once',
  async () => {
    const home = temp();
    const id = randomUUID();
    const child = spawn(process.execPath, [CHANNEL_BUNDLE, 'mobile-channel', id], {
      env: { ...process.env, HOME: home },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const lines: string[] = [];
    child.stdout.setEncoding('utf8').on('data', (d: string) => lines.push(...d.split('\n')));
    const send = (msg: unknown) => child.stdin.write(JSON.stringify(msg) + '\n');
    try {
      send({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      });
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      send({
        jsonrpc: '2.0',
        method: 'notifications/claude/channel/permission_request',
        params: {
          request_id: 'abcde',
          tool_name: 'Bash',
          description: 'List files',
          input_preview: '{"command":"ls"}',
        },
      });
      const file = path.join(home, '.pixel-office', 'channels', id + '.json');
      await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 5000 });
      expect(lines.join('')).toContain('claude/channel/permission');
      const { port, token } = JSON.parse(readFileSync(file, 'utf8'));
      const url = `http://127.0.0.1:${String(port)}/permission`;
      const auth = { authorization: 'Bearer ' + token };
      expect((await fetch(url)).status).toBe(403);
      await vi.waitFor(async () =>
        expect(await (await fetch(url, { headers: auth })).json()).toEqual([
          {
            request_id: 'abcde',
            tool_name: 'Bash',
            description: 'List files',
            input_preview: '{"command":"ls"}',
          },
        ]),
      );
      const answer = (behavior: string) =>
        fetch(url, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ request_id: 'abcde', behavior }),
        });
      expect((await answer('allow')).status).toBe(204);
      expect((await answer('allow')).status).toBe(409);
      await vi.waitFor(() =>
        expect(lines.map((l) => (l ? JSON.parse(l) : null))).toContainEqual({
          jsonrpc: '2.0',
          method: 'notifications/claude/channel/permission',
          params: { request_id: 'abcde', behavior: 'allow' },
        }),
      );
    } finally {
      child.kill();
    }
  },
);

it.skipIf(!existsSync(CHANNEL_BUNDLE) || process.platform === 'win32')(
  'hands an AskUserQuestion hook to the phone: single/multi/own answers, or quiet when the PC answers',
  async () => {
    const home = temp();
    const id = randomUUID();
    const env = { ...process.env, HOME: home };
    const channel = spawn(process.execPath, [CHANNEL_BUNDLE, 'mobile-channel', id], {
      env,
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const send = (msg: unknown) => channel.stdin.write(JSON.stringify(msg) + '\n');
    const questions = [
      {
        question: '어느 쪽?',
        header: '선택',
        multiSelect: false,
        options: [
          { label: 'A', description: '' },
          { label: 'B', description: 'b' },
        ],
      },
      {
        question: 'Which ones?',
        header: 'Multi',
        multiSelect: true,
        options: [
          { label: 'x', description: '' },
          { label: 'y', description: '' },
        ],
      },
    ];
    const transcript = path.join(home, 't.jsonl');
    writeFileSync(transcript, '{}\n');
    const hook = () => {
      const child = spawn(process.execPath, [CHANNEL_BUNDLE, 'mobile-question'], {
        env,
        stdio: ['pipe', 'pipe', 'inherit'],
      });
      let out = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
      child.stdin.end(
        JSON.stringify({
          session_id: id,
          transcript_path: transcript,
          hook_event_name: 'PermissionRequest',
          tool_name: 'AskUserQuestion',
          tool_input: { questions },
        }),
      );
      return new Promise<string>((resolve) => child.once('exit', () => resolve(out)));
    };
    try {
      send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 'x' } });
      send({ jsonrpc: '2.0', method: 'notifications/initialized' });
      const file = path.join(home, '.pixel-office', 'channels', id + '.json');
      await vi.waitFor(() => expect(existsSync(file)).toBe(true), { timeout: 5000 });
      const { port, token } = JSON.parse(readFileSync(file, 'utf8'));
      const url = `http://127.0.0.1:${String(port)}/question`;
      const auth = { authorization: 'Bearer ' + token };
      const listed = async () =>
        (await (await fetch(url, { headers: auth })).json()) as {
          request_id: string;
          questions: unknown;
        }[];
      const answer = (request_id: string, answers: unknown) =>
        fetch(url, {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ request_id, answers }),
        });

      // The phone answers first: the hook prints the decision with Claude's answers.
      const first = hook();
      let asked: { request_id: string; questions: unknown }[] = [];
      await vi.waitFor(async () => expect((asked = await listed())).toHaveLength(1), {
        timeout: 5000,
      });
      expect(asked[0].questions).toEqual(questions);
      expect((await fetch(url)).status).toBe(403);
      expect((await answer(asked[0].request_id, { '어느 쪽?': 'A' })).status).toBe(409);
      const answers = { '어느 쪽?': '직접 쓴 답', 'Which ones?': 'x, y' };
      expect((await answer(asked[0].request_id, answers)).status).toBe(204);
      expect(JSON.parse(await first)).toEqual({
        hookSpecificOutput: {
          hookEventName: 'PermissionRequest',
          decision: { behavior: 'allow', updatedInput: { questions, answers } },
        },
      });
      expect(await listed()).toEqual([]);

      // The PC answers first: the transcript records it, the hook leaves quietly.
      const second = hook();
      await vi.waitFor(async () => expect(await listed()).toHaveLength(1), { timeout: 5000 });
      appendFileSync(
        transcript,
        JSON.stringify({ type: 'user', content: [{ tool_use_id: 't1', text: '"어느 쪽?"="B"' }] }) +
          '\n',
      );
      expect(await second).toBe('');
      await vi.waitFor(async () => expect(await listed()).toEqual([]));
    } finally {
      channel.kill();
    }
  },
);

it('serves the session input API to this PC only (the transcript window)', async () => {
  const desktop = await createHttpServer({
    adapter: new FileStateAdapter(),
    logger: false,
    port: 0,
    prompts: new MobilePrompts(() => undefined, { roots: () => [] }),
  });
  const base = 'http://127.0.0.1:' + String(desktop.port);
  try {
    expect(await (await fetch(base + '/api/prompt?id=x')).json()).toEqual({ mode: 'read' });
    expect(await (await fetch(base + '/api/folders')).json()).toMatchObject({ configured: false });
    const foreign = await fetch(base + '/api/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ id: 'x', text: 'hi', request: randomUUID() }),
    });
    expect(foreign.status).toBe(403);
    const readOnly = await fetch(base + '/api/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'x', text: 'hi', request: randomUUID() }),
    });
    expect(await readOnly.json()).toEqual({ error: 'read-only' });
  } finally {
    await desktop.app.close();
  }
});
