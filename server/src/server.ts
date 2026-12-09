import type { FastifyInstance } from 'fastify';

import { WS_CLOSE_APP_QUIT } from '../../core/src/constants.js';
import type {
  AssetCache,
  ClientMessageContext,
  ReloadAssetsSideEffect,
  ViewModeControl,
} from './clientMessageHandler.js';
import { QUIT_SOCKET_GRACE_MS } from './constants.js';
import { FileStateAdapter } from './fileStateAdapter.js';
import { createHttpServer } from './httpServer.js';
import type { LanService } from './lan/office.js';
import type { TranscriptService } from './lan/transcript.js';
import type { Updater } from './lan/updater.js';
import type { UsageIndex } from './lan/usage.js';
import type { MobilePrompts } from './mobile/prompts.js';
import type { MobileOptions } from './mobile/server.js';

/**
 * Pixel Office server: serves the SPA and streams office state over WebSocket.
 *
 * Routes (via Fastify in httpServer.ts):
 * - `GET /api/health` -- health check
 * - `GET /api/ping` -- `{app:'pixel-office'}` single-instance probe
 * - `POST /api/quit` -- shut down (this PC only)
 * - `GET /ws` -- WebSocket protocol channel (writes only from a loopback browser)
 * - `GET /*` -- the SPA
 */
export class PixelAgentsServer {
  private app: FastifyInstance | null = null;
  private closeClients: ((code: number) => void) | null = null;
  private dropSockets: ((graceMs: number) => Promise<void>) | null = null;
  private sendAll: ((msg: Record<string, unknown>) => void) | null = null;

  /** Start listening. Resolves with the bound port. */
  async start(options?: {
    host?: string;
    port?: number;
    staticDir?: string;
    assetCache?: AssetCache;
    onReloadAssets?: ReloadAssetsSideEffect;
    adapter?: FileStateAdapter;
    logger?: boolean;
    lan?: LanService;
    onQuit?: () => void;
    onQuitApp?: () => void;
    viewMode?: ViewModeControl;
    updater?: Updater;
    autostart?: ClientMessageContext['autostart'];
    onWaitingPage?: () => void;
    transcripts?: TranscriptService;
    usage?: UsageIndex;
    mobile?: (pairing: boolean) => Promise<MobileOptions | undefined>;
    prompts?: MobilePrompts;
    relay?: ClientMessageContext['relay'];
    arcade?: ClientMessageContext['arcade'];
  }): Promise<{ port: number }> {
    const { app, port, closeClients, broadcast, dropSockets } = await createHttpServer({
      host: options?.host,
      port: options?.port,
      adapter: options?.adapter ?? new FileStateAdapter(),
      staticDir: options?.staticDir,
      assetCache: options?.assetCache,
      onReloadAssets: options?.onReloadAssets,
      logger: options?.logger,
      lan: options?.lan,
      onQuit: options?.onQuit,
      onQuitApp: options?.onQuitApp,
      viewMode: options?.viewMode,
      updater: options?.updater,
      autostart: options?.autostart,
      onWaitingPage: options?.onWaitingPage,
      transcripts: options?.transcripts,
      usage: options?.usage,
      mobile: options?.mobile,
      prompts: options?.prompts,
      relay: options?.relay,
      arcade: options?.arcade,
    });
    this.app = app;
    this.closeClients = closeClients;
    this.dropSockets = dropSockets;
    this.sendAll = broadcast;
    return { port };
  }

  /** Send to every UI socket; a no-op before start(). */
  broadcast(msg: Record<string, unknown>): void {
    this.sendAll?.(msg);
  }

  /** Stop the server. `quit`: the user quit the app — pages get WS_CLOSE_APP_QUIT and stop reconnecting. */
  async stop(quit = false): Promise<void> {
    if (quit) this.closeClients?.(WS_CLOSE_APP_QUIT);
    // Never wait on close handshakes (QUIT_SOCKET_GRACE_MS): an update restart used to go dark
    // 30–60 s while the pages showed 다시 연결 중.
    await this.dropSockets?.(quit ? QUIT_SOCKET_GRACE_MS : 0);
    await this.app?.close();
    this.app = null;
  }
}
