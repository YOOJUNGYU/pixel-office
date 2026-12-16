import { X509Certificate } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';

import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import type { FastifyInstance } from 'fastify';
import Fastify from 'fastify';

import { WS_CLOSE_REPLACED } from '../../core/src/constants.js';
import type { UsageRange } from '../../core/src/messages.js';
import type {
  AssetCache,
  ClientMessageContext,
  ReloadAssetsSideEffect,
  ViewModeControl,
} from './clientMessageHandler.js';
import {
  directoryMessage,
  handleClientMessage,
  handleTranscriptMessage,
  layoutMessage,
  officeAccessMessage,
  officesMessage,
  profileMessage,
  roomsMessage,
  snapshotMessage,
} from './clientMessageHandler.js';
import { readConfig, writeConfig } from './configPersistence.js';
import {
  AVATAR_SEND_DELAY_MS,
  LOOPBACK_ADDRESSES,
  LOOPBACK_HOSTNAMES,
  MOBILE_FOLDER_LIST_MAX,
  MOBILE_FOLDER_PATH_MAX,
  MOBILE_FOLDER_ROOTS_MAX,
  PING_APP,
  SNAPSHOT_INTERVAL_MS,
  SOCKET_DROP_POLL_MS,
  USAGE_QUERY_MAX,
  WS_CLOSE_FORBIDDEN,
} from './constants.js';
import type { FileStateAdapter } from './fileStateAdapter.js';
import type { LanService } from './lan/office.js';
import { programSampler } from './lan/programs.js';
import { systemSampler } from './lan/systemLoad.js';
import { openTerminal, terminalLaunch } from './lan/terminal.js';
import type { TranscriptService } from './lan/transcript.js';
import type { Updater } from './lan/updater.js';
import { APP_VERSION } from './lan/updater.js';
import type { UsageIndex } from './lan/usage.js';
import { roomColorsOf, sanitizeLayout } from './layoutPersistence.js';
import { localPeerAddress, systemTrust } from './mobile/netbird.js';
import { promptRoutes } from './mobile/promptRoutes.js';
import type { MobilePrompts } from './mobile/prompts.js';
import type { MobileOptions } from './mobile/server.js';
import { mobileServer } from './mobile/server.js';

/** Options for creating the HTTP + WebSocket server. */
export interface HttpServerOptions {
  /** Host to bind to. Default: '127.0.0.1' */
  host?: string;
  /** Port to listen on. Default: 0 (auto-assign) */
  port?: number;
  /** Persisted user settings. */
  adapter: FileStateAdapter;
  /** Path to SPA dist directory for static serving */
  staticDir?: string;
  /** Cached assets loaded at startup */
  assetCache?: AssetCache;
  /** Invoked when an external asset directory is added/removed. */
  onReloadAssets?: ReloadAssetsSideEffect;
  /** Request logging. Default true; tests turn it off. */
  logger?: boolean;
  /** LAN office: officeSnapshot every second, profile messages. */
  lan?: LanService;
  /** `POST /api/quit` from this PC: shut everything down. */
  onQuit?: () => void;
  /** Settings → 완전 종료 (`quitApp`): quit without the updater's reopen marker. */
  onQuitApp?: () => void;
  /** The desktop page's mode (first-start chooser; usage = off the LAN). Absent in tests. */
  viewMode?: ViewModeControl;
  /** Update check/install; its messages go to every (loopback) socket. */
  updater?: Updater;
  /** Start at login. */
  autostart?: ClientMessageContext['autostart'];
  /** This PC's agent transcripts, per socket (closed with it). */
  transcripts?: TranscriptService;
  /** Token usage (local only): the page's usage panel data. */
  usage?: UsageIndex;
  mobile?: (pairing: boolean) => Promise<MobileOptions | undefined>;
  /** Session input for the transcript windows (same API as the phone's, loopback only). */
  prompts?: MobilePrompts;
  /** `GET /api/health?waiting`: a page showing "server is off" is polling (it reloads by itself). */
  onWaitingPage?: () => void;
  /** Internet public office relay: status for the handshake, admin kick. */
  relay?: ClientMessageContext['relay'];
  /** Lounge arcade hall of fame on the relay. */
  arcade?: ClientMessageContext['arcade'];
}

const USAGE_RANGES: readonly string[] = ['7d', '30d', 'all'];

/** Result of createHttpServer(). */
export interface HttpServerHandle {
  app: FastifyInstance;
  port: number;
  /** Close every UI socket with this code (app quit). */
  closeClients: (code: number) => void;
  /** Send to every UI socket (not the transcript popouts). */
  broadcast: (msg: Record<string, unknown>) => void;
  /** Cut every WebSocket still open after `graceMs` (see PixelAgentsServer.stop). */
  dropSockets: (graceMs: number) => Promise<void>;
}

/** The parts of a request isLoopback reads (a FastifyRequest satisfies it). */
export interface LoopbackRequest {
  socket: { remoteAddress?: string };
  headers: { host?: string; origin?: string };
}

const startTime = Date.now();

/** Host part of a Host header or URL authority ("localhost:47801" -> "localhost",
 *  "[::1]:47801" -> "[::1]"), lower-cased; null when unparseable. */
function hostnameOf(authority: string | undefined): string | null {
  if (!authority) return null;
  try {
    return new URL(`http://${authority}`).hostname;
  } catch {
    return null;
  }
}

/** Origin's host:port, or null when the Origin is not a parseable URL. */
function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/**
 * Whether a connection comes from a browser on THIS machine, and so may change
 * things (save layout, settings). All three must hold:
 * - the peer address is loopback,
 * - the Host header names a loopback host (defeats DNS rebinding: a rebound
 *   page sends its own name as Host),
 * - the Origin, when present, is the same host (defeats another local site
 *   opening a socket to us).
 */
export function isLoopback(req: LoopbackRequest): boolean {
  const addr = req.socket.remoteAddress ?? '';
  if (!(LOOPBACK_ADDRESSES as readonly string[]).includes(addr)) return false;
  const hostname = hostnameOf(req.headers.host);
  if (hostname === null || !(LOOPBACK_HOSTNAMES as readonly string[]).includes(hostname)) {
    return false;
  }
  const { origin } = req.headers;
  return origin === undefined || originHost(origin) === req.headers.host?.toLowerCase();
}

/**
 * Create a Fastify server with health check, SPA serving and WebSocket support.
 *
 * All Fastify-specific code lives in this file.
 */
export async function createHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
  const app = Fastify({ logger: options.logger ?? true });

  await app.register(fastifyWebsocket);

  const { lan } = options;
  // The UI is for this PC's browser only. Defence in depth behind the 127.0.0.1
  // bind: anything else gets 403 (/ws closes with WS_CLOSE_FORBIDDEN instead).
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Frame-Options', 'SAMEORIGIN');
    if (request.url.split('?')[0] === '/ws' || isLoopback(request)) return;
    return reply.code(403).send({ error: 'forbidden' });
  });

  if (options.staticDir) {
    await app.register(fastifyStatic, {
      root: options.staticDir,
      prefix: '/',
    });
    // HTML5 history fallback: serve index.html for unmatched routes
    app.setNotFoundHandler((_req, reply) => {
      reply.sendFile('index.html');
    });
  }

  app.get('/api/health', async (req) => {
    if ((req.query as Record<string, unknown>).waiting !== undefined) options.onWaitingPage?.();
    return {
      status: 'ok',
      uptime: Math.floor((Date.now() - startTime) / 1000),
      pid: process.pid,
      version: APP_VERSION,
    };
  });

  // Single-instance probe (cli.checkExisting probes 127.0.0.1).
  app.get('/api/ping', async () => ({ app: PING_APP }));

  // Used by the uninstaller (loopback only, like every route).
  app.post('/api/quit', async () => {
    options.onQuit?.(); // the caller delays the exit so this reply goes out first
    return { ok: true };
  });

  const clients = new Set<WsLike>();
  /** Popout transcript windows (/ws/transcript): never replace the page, get only their
   *  transcripts and the snapshot tick (for the agent's status line). */
  const popouts = new Set<WsLike>();
  /** Pages whose usage panel is open → the range each one shows. */
  const usageRanges = new Map<WsLike, UsageRange>();
  const sendUsage = (c: WsLike, range: UsageRange): void => {
    if (options.usage) safeSend(c, { type: 'usageLoaded', ...options.usage.report(range) });
  };
  /** The latest findSessions per socket: an older full-text search still running goes stale. */
  const searches = new WeakMap<WsLike, number>();
  let searchSeq = 0;
  const findSessions = (socket: WsLike, msg: Record<string, unknown>): void => {
    const usage = options.usage;
    if (!usage || typeof msg.q !== 'string' || msg.q.length > USAGE_QUERY_MAX) return;
    const q = msg.q;
    const body = msg.body === true;
    const seq = ++searchSeq;
    searches.set(socket, seq);
    const after =
      body && typeof msg.after === 'string' && msg.after.length <= 80 ? msg.after : undefined;
    const reply = (r: { sessions: unknown[]; more: boolean; next?: string }) =>
      safeSend(socket, { type: 'sessionsFound', q, body, ...(after && { after }), ...r });
    if (!body) return reply(usage.find(q));
    usage
      .search(q, () => searches.get(socket) !== seq, after)
      .then((r) => {
        if (searches.get(socket) === seq) reply(r);
      })
      .catch((err: unknown) => console.error('[Pixel Office] session search failed:', err));
  };
  /** openUsage / closeUsage / findSessions (the page's usage panel); true when `msg` was one. */
  const onUsageMessage = (socket: WsLike, msg: Record<string, unknown>): boolean => {
    if (msg.type === 'findSessions') {
      findSessions(socket, msg);
      return true;
    }
    if (msg.type === 'closeUsage') {
      usageRanges.delete(socket);
      return true;
    }
    if (msg.type !== 'openUsage') return false;
    const range = msg.range as UsageRange;
    if (USAGE_RANGES.includes(range)) {
      usageRanges.set(socket, range);
      sendUsage(socket, range);
    }
    return true;
  };
  if (options.usage)
    options.usage.onChanged = () => {
      for (const [c, range] of usageRanges) sendUsage(c, range);
    };
  if (lan) {
    // A team joined without a name learns it when a member announces it: re-send then.
    let lastOffices = JSON.stringify(officesMessage(lan));
    let lastRooms = JSON.stringify(roomsMessage(lan));
    // ponytail: advances only while a usage panel is open, so its first value after a pause
    // averages the whole pause; the next second is exact.
    const sampleSystem = systemSampler();
    const samplePrograms = programSampler();
    const timer = setInterval(() => {
      // The room on screen: host upkeep, or a takeover when the host is gone.
      try {
        const n = lan.tickRoom(Date.now());
        if (n) lan.roomNotice(n);
      } catch (err) {
        console.error('[Pixel Office] Room tick failed:', err);
      }
      const offices = JSON.stringify(officesMessage(lan));
      const officesChanged = offices !== lastOffices;
      lastOffices = offices;
      // Full public office: personal mode, and the page says why.
      try {
        if (lan.leaveFullPublic()) {
          for (const c of clients) safeSend(c, { type: 'officeNotice', reason: 'publicFull' });
          onOfficesChanged(true);
        }
      } catch (err) {
        console.error('[Pixel Office] Failed to leave the full public office:', err);
      }
      const rooms = JSON.stringify(roomsMessage(lan));
      const roomsChanged = rooms !== lastRooms;
      lastRooms = rooms;
      for (const c of clients) {
        if (officesChanged) safeSend(c, officesMessage(lan));
        if (roomsChanged) safeSend(c, roomsMessage(lan));
        try {
          safeSend(c, snapshotMessage(lan));
          safeSend(c, directoryMessage(lan));
        } catch (err) {
          console.error('[Pixel Office] officeSnapshot failed:', err);
        }
      }
      if (popouts.size) {
        const snap = snapshotMessage(lan);
        for (const c of popouts) safeSend(c, snap);
      }
      if (options.usage && usageRanges.size) {
        const limits = options.usage.limits();
        const now = {
          type: 'usageNow',
          today: options.usage.today(),
          scanning: options.usage.scanning,
          ...(limits.length > 0 && { limits }),
          system: { ...sampleSystem(), programs: samplePrograms() },
        };
        for (const c of usageRanges.keys()) safeSend(c, now);
      }
    }, SNAPSHOT_INTERVAL_MS);
    // Kicked (→ personal: its own layout) or now the room's host: the pages say so.
    lan.roomNotice = (n) => {
      for (const c of clients) safeSend(c, { type: 'officeNotice', ...n });
      onOfficesChanged(n.reason === 'kicked');
    };
    // A peer's avatar moved: one extra snapshot, coalesced to ≤ 5 per second.
    let push: NodeJS.Timeout | null = null;
    lan.peerMoved = () => {
      push ??= setTimeout(() => {
        push = null;
        for (const c of clients) safeSend(c, snapshotMessage(lan));
      }, AVATAR_SEND_DELAY_MS);
    };
    app.addHook('onClose', async () => {
      clearInterval(timer);
      if (push) clearTimeout(push);
    });
    // Shared layouts: checked against the bundled default; a peer's newer one of the
    // office on screen is drawn at once (the editor keeps unsaved edits, useExtensionMessages).
    lan.checkLayout = (raw) => {
      const def = options.assetCache?.defaultLayout ?? null;
      return sanitizeLayout(raw, roomColorsOf(def), def);
    };
    lan.layoutChanged = (channel) => {
      if (channel !== lan.profile.activeView || lan.personal) return;
      const msg = layoutMessage(options.assetCache ?? null, lan);
      for (const c of clients) safeSend(c, msg);
    };
  }
  const onProfileSaved = (): void => {
    if (!lan) return;
    for (const c of clients) safeSend(c, profileMessage(lan, true));
  };

  const onOfficesChanged = (layoutChanged: boolean): void => {
    if (!lan) return;
    // Personal mode on/off: its own layout first, so the page refits to it on officesState.
    const layout = layoutChanged ? layoutMessage(options.assetCache ?? null, lan) : null;
    for (const c of clients) {
      if (layout) safeSend(c, layout);
      safeSend(c, officesMessage(lan));
      safeSend(c, snapshotMessage(lan)); // the switched office now, not on the next tick
    }
  };

  const { updater } = options;
  if (updater) {
    updater.broadcast = (msg) => {
      for (const c of clients) safeSend(c, msg);
    };
  }

  app.get('/ws', { websocket: true }, (socket, request) => {
    // Another PC, a foreign Host (DNS rebinding) or a cross-origin page.
    const privileged = isLoopback(request);
    if (!privileged) {
      socket.close(WS_CLOSE_FORBIDDEN, 'forbidden');
      return;
    }
    // One UI at a time (browser tab or PWA): the newest window wins, older ones stop.
    for (const c of clients) c.close(WS_CLOSE_REPLACED, 'replaced');
    clients.clear();
    clients.add(socket);
    socket.on('close', () => {
      clients.delete(socket);
      usageRanges.delete(socket);
      searches.delete(socket); // a running full-text search goes stale and stops
      options.transcripts?.close(socket);
    });
    // Every connection learns the server version at once, a reconnect too (no new
    // handshake): a page left open across an update reloads into the new version, and the
    // mode it should be in (viewMode).
    safeSend(socket, officeAccessMessage(options.viewMode));

    socket.on('message', (data: Buffer | string) => {
      try {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (onUsageMessage(socket, msg)) return;
        handleClientMessage(msg, (m) => safeSend(socket, m), {
          adapter: options.adapter,
          cache: options.assetCache ?? null,
          onReloadAssets: options.onReloadAssets,
          privileged, // always true here; handleClientMessage's gate stays as a safety net
          lan,
          onProfileSaved,
          onOfficesChanged,
          updater,
          autostart: options.autostart,
          onQuitApp: options.onQuitApp,
          viewMode: options.viewMode,
          transcripts: options.transcripts,
          client: socket,
          relay: options.relay,
          arcade: options.arcade,
        });
      } catch {
        // Malformed JSON, ignore
      }
    });
  });

  app.get('/ws/transcript', { websocket: true }, (socket, request) => {
    if (!isLoopback(request)) {
      socket.close(WS_CLOSE_FORBIDDEN, 'forbidden');
      return;
    }
    popouts.add(socket);
    socket.on('close', () => {
      popouts.delete(socket);
      options.transcripts?.close(socket);
    });
    safeSend(socket, { type: 'officeAccess', readOnly: false, version: APP_VERSION });
    if (lan) safeSend(socket, snapshotMessage(lan));
    socket.on('message', (data: Buffer | string) => {
      try {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (options.transcripts)
          handleTranscriptMessage(msg, (m) => safeSend(socket, m), options.transcripts, socket);
      } catch {
        // Malformed JSON, ignore
      }
    });
  });

  let phone: Awaited<ReturnType<typeof mobileServer>> | undefined;
  let mobile: MobileOptions | undefined;
  let closing = false;
  async function connectPhone(pairing: boolean) {
    if (closing || !options.mobile || !options.staticDir || !options.transcripts) return;
    if (
      phone &&
      mobile &&
      (!mobile.identity ||
        (localPeerAddress(mobile.host!) &&
          Date.parse(new X509Certificate(mobile.identity.cert).validTo) > Date.now() + 86400000))
    )
      return;
    if (phone) {
      phone.disconnect();
      await phone.app.close();
      phone = undefined;
      mobile = undefined;
    }
    const next = await options.mobile(pairing);
    if (!next || closing) return;
    phone = await mobileServer(
      next,
      options.staticDir,
      options.transcripts,
      onUsageMessage,
      (socket) => {
        usageRanges.delete(socket);
        searches.delete(socket);
      },
    );
    mobile = next;
  }
  let connecting: Promise<void> | undefined;
  function ensurePhone(pairing: boolean) {
    connecting ??= connectPhone(pairing)
      .catch((err) => {
        console.error('[Pixel Office] Could not start the mobile listener:', err);
      })
      .finally(() => {
        connecting = undefined;
      });
    return connecting;
  }
  if (options.prompts) promptRoutes(app, options.prompts, () => 'desktop');
  // [터미널에서 열기]: this PC only (the loopback gate above), never on the phone listener.
  const transcripts = options.transcripts;
  if (transcripts) {
    app.post<{ Body: { id?: unknown } }>('/api/terminal', async (req, reply) => {
      const id = typeof req.body?.id === 'string' ? req.body.id : '';
      const src = transcripts.source.transcriptOf(id);
      if (!src?.resume) return reply.code(404).send({ error: 'unknown' });
      const launch = terminalLaunch({ file: src.file, provider: src.provider, ...src.resume });
      const error = typeof launch === 'string' ? launch : await openTerminal(launch);
      return error ? reply.code(400).send({ error }) : { ok: true };
    });
  }
  if (options.mobile) {
    // Pairing codes and host trust-store inspection are desktop-only.
    app.post<{ Querystring: { reuse?: string } }>('/api/mobile/pairing', async (req, reply) => {
      await connecting;
      await ensurePhone(true);
      if (!phone || !mobile) return reply.code(503).send({ enabled: false });
      const ca = mobile.identity && new X509Certificate(mobile.identity.ca);
      return reply.header('Cache-Control', 'no-store').send({
        origin: mobile.origin,
        ...(ca && {
          certificateFingerprint: ca.fingerprint256,
          publicCertificate: ca.raw.toString('base64url'),
        }),
        ...mobile.devices.issue(req.query.reuse === '1'),
      });
    });
    app.get('/api/mobile/certificate/trust', async (_, reply) => {
      if (!mobile?.identity) return reply.code(404).send();
      const fingerprint = new X509Certificate(mobile.identity.ca).fingerprint256;
      return reply
        .header('Cache-Control', 'no-store')
        .send({ fingerprint, status: await systemTrust(fingerprint) });
    });
    app.get('/api/mobile/certificate', async (_, reply) => {
      if (!mobile?.identity) return reply.code(404).send();
      return reply
        .header('Cache-Control', 'no-store')
        .header('Content-Disposition', 'attachment; filename="PixelOffice-CA.cer"')
        .type('application/pkix-cert')
        .send(new X509Certificate(mobile.identity.ca).raw);
    });
    app.get('/api/mobile/devices', async (_, reply) =>
      mobile
        ? reply.header('Cache-Control', 'no-store').send(mobile.devices.list())
        : reply.code(503).send(),
    );
    app.post('/api/mobile/devices', async (req, reply) => {
      if (!mobile || !phone) return reply.code(503).send();
      const { id, action } = (req.body ?? {}) as Record<string, unknown>;
      if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) return reply.code(400).send();
      if (action === 'revoke') {
        if (!mobile.devices.revoke(id)) return reply.code(404).send();
        phone.disconnect(id);
      } else if (action === 'approve' || action === 'deny') {
        if (!mobile.devices.decide(id, action === 'approve')) return reply.code(404).send();
      } else return reply.code(400).send();
      return { ok: true };
    });
    // The top folders a phone may start new sessions in (and below): set on this PC only.
    app.get('/api/mobile/folders', async (_, reply) =>
      reply.header('Cache-Control', 'no-store').send({ roots: readConfig().mobileFolders }),
    );
    // The folder picker for those roots: subfolders of one folder (home by default) and the
    // places to start from (drives / WSL on Windows, / elsewhere). This PC's user only.
    app.get<{ Querystring: { path?: string } }>('/api/mobile/browse', async (req, reply) => {
      const raw = req.query.path;
      const dir =
        typeof raw === 'string' && raw.length <= MOBILE_FOLDER_PATH_MAX && path.isAbsolute(raw)
          ? path.resolve(raw)
          : homedir();
      const starts =
        process.platform === 'win32'
          ? [
              ...[...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => d + ':\\').filter((d) => existsSync(d)),
              ...(existsSync('\\\\wsl.localhost\\') ? ['\\\\wsl.localhost\\'] : []),
            ]
          : ['/'];
      try {
        const all = (await readdir(dir, { withFileTypes: true }))
          .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
          .map((d) => d.name)
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
        const parent = path.dirname(dir);
        return reply.header('Cache-Control', 'no-store').send({
          path: dir,
          parent: parent === dir ? null : parent,
          dirs: all.slice(0, MOBILE_FOLDER_LIST_MAX),
          more: all.length > MOBILE_FOLDER_LIST_MAX,
          home: homedir(),
          starts,
        });
      } catch {
        return reply.code(404).send({ error: 'missing', path: dir });
      }
    });
    app.post('/api/mobile/folders', async (req, reply) => {
      const { roots } = (req.body ?? {}) as Record<string, unknown>;
      if (
        !Array.isArray(roots) ||
        roots.length > MOBILE_FOLDER_ROOTS_MAX ||
        roots.some(
          (r) =>
            typeof r !== 'string' ||
            r.length > MOBILE_FOLDER_PATH_MAX ||
            r.includes('\0') ||
            !path.isAbsolute(r),
        )
      )
        return reply.code(400).send({ error: 'invalid' });
      const clean = [...new Set((roots as string[]).map((r) => path.resolve(r)))];
      for (const r of clean)
        if (
          !(await stat(r).then(
            (s) => s.isDirectory(),
            () => false,
          ))
        )
          return reply.code(400).send({ error: 'missing', path: r });
      const cfg = readConfig();
      cfg.mobileFolders = clean;
      if (!writeConfig(cfg)) return reply.code(500).send();
      return { roots: clean };
    });
    app.post('/api/mobile/revoke', async (_, reply) => {
      if (!mobile || !phone) return reply.code(503).send();
      mobile.devices.clear();
      phone.disconnect();
      return { ok: true };
    });
    app.addHook('onReady', async () => {
      void ensurePhone(false);
    });
    const retry = setInterval(() => {
      void ensurePhone(false);
    }, 30000);
    retry.unref();
    app.addHook('onClose', async () => {
      closing = true;
      clearInterval(retry);
      await connecting;
      phone?.disconnect();
      await phone?.app.close();
    });
  } else {
    app.post('/api/mobile/pairing', async (_, reply) => reply.code(503).send({ enabled: false }));
  }

  await app.listen({ host: options.host ?? '127.0.0.1', port: options.port ?? 0 });
  const address = app.server.address();
  const port = typeof address === 'object' ? (address?.port ?? 0) : 0;

  return {
    app,
    port,
    closeClients: (code) => {
      for (const c of [...clients, ...popouts]) c.close(code, 'quit');
    },
    broadcast: (msg) => {
      for (const c of clients) safeSend(c, msg);
    },
    dropSockets: async (graceMs) => {
      const open = () => [...app.websocketServer.clients].filter((c) => c.readyState !== c.CLOSED);
      const end = Date.now() + graceMs;
      while (open().length && Date.now() < end)
        await new Promise((r) => setTimeout(r, SOCKET_DROP_POLL_MS));
      for (const c of open()) c.terminate();
      phone?.disconnect();
    },
  };
}

interface WsLike {
  send: (data: string) => void;
  close: (code?: number, reason?: string) => void;
  readyState: number;
}

function safeSend(socket: WsLike, message: Record<string, unknown>): void {
  // WebSocket.OPEN = 1
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(message));
  }
}
