#!/usr/bin/env node
/**
 * Standalone CLI entry point.
 *
 * Starts the Fastify server with SPA serving and WebSocket. Loads all assets
 * (PNGs -> SpriteData) on startup and caches them in memory. Each connecting
 * WebSocket client receives the full state on webviewReady.
 */
import { existsSync } from 'node:fs';

import * as os from 'os';
import * as path from 'path';

import { LAN_HTTP_PORT, LAN_UDP_PORT } from '../../core/src/lan.js';
import type { ViewMode } from '../../core/src/messages.js';
import {
  buildAssetCache,
  loadAllCharacters,
  loadAllFurniture,
  loadAllPets,
} from './assetReload.js';
import type {
  AssetCache,
  ReloadAssetsSideEffect,
  ViewModeControl,
} from './clientMessageHandler.js';
import { relayStateMessage } from './clientMessageHandler.js';
import { readConfig, writeConfig } from './configPersistence.js';
import {
  LAN_HTTP_HOST,
  LAYOUT_FILE_DIR,
  MAX_PORT,
  MIN_PORT,
  NO_PEERS_ENV,
  OPEN_WAIT_MS,
  QUIT_DELAY_MS,
  SNAPSHOT_INTERVAL_MS,
  UDP_PORT_ENV,
  UDP_TARGETS_ENV,
  UPDATE_RESTART_EXIT_CODE,
  USAGE_RESCAN_MS,
} from './constants.js';
import { bootUpdated, reportListening, respawnSelf, restartMode } from './lan/appBundle.js';
import { openOffice } from './lan/appWindow.js';
import { arcadeClient } from './lan/arcade.js';
import { applyInstallerChoice, getAutostart, setAutostart } from './lan/autostart.js';
import { Notifier } from './lan/notify.js';
import { buildOffice } from './lan/office.js';
import { checkExisting, LanService } from './lan/office.js';
import { PeerNet } from './lan/peerNet.js';
import { KnownPeers, loadProfile } from './lan/profile.js';
import { Relay, relayKick, relayUrl } from './lan/relay.js';
import { discoverRoots, Scanner } from './lan/scanner.js';
import { trustSystemCa } from './lan/systemCa.js';
import { TranscriptService } from './lan/transcript.js';
import { startTray, trayCheck } from './lan/tray.js';
import {
  APP_VERSION,
  checkForUpdate,
  consumeReopenMarker,
  downloadAndRun,
  stageAppUpdate,
  Updater,
  writeReopenMarker,
} from './lan/updater.js';
import { UsageIndex, usageTranscriptSource } from './lan/usage.js';
import { launchMobileClaude, runChannel, runQuestion } from './mobile/claudeChannel.js';
import { desktopEnrollment, setupDesktopEnrollment } from './mobile/desktopEnrollment.js';
import { MobileDevices, type PhoneNote } from './mobile/devices.js';
import { autoTlsFile, netbirdAddress, peerIdentity } from './mobile/netbird.js';
import { MobilePrompts } from './mobile/prompts.js';
import type { MobileOptions } from './mobile/server.js';
import { PixelAgentsServer } from './server.js';

// ── Argument parsing ──────────────────────────────────────────

export interface CliArgs {
  port: number;
  host: string;
  /** Open the office (installed app / app window / default browser) once it is up. */
  open: boolean;
  /** Installer hook: set start-at-login and exit (no server). */
  autostart?: AutostartMode;
  /** CI/support: start the tray helper once in smoke mode, exit 0 if it came up. */
  trayCheck?: boolean;
}

const AUTOSTART_MODES = ['on', 'off', 'default'] as const;
type AutostartMode = (typeof AUTOSTART_MODES)[number];

/** Thrown by parseArgs on an invalid --port. Kept separate from process.exit so
 *  the parsing logic stays a pure, unit-testable function. */
export class CliArgsError extends Error {}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { host: LAN_HTTP_HOST, port: LAN_HTTP_PORT, open: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port' || argv[i] === '-p') {
      const raw = argv[i + 1];
      if (raw === undefined) {
        throw new CliArgsError(
          `Missing value for ${argv[i]}: expected an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < MIN_PORT || parsed > MAX_PORT) {
        throw new CliArgsError(
          `Invalid --port "${raw}": must be an integer between ${MIN_PORT} and ${MAX_PORT}.`,
        );
      }
      args.port = parsed;
      i++;
    } else if (argv[i] === '--host' && argv[i + 1]) {
      args.host = argv[i + 1];
      i++;
    } else if (argv[i] === '--open') {
      args.open = true;
    } else if (argv[i] === '--autostart') {
      const mode = argv[i + 1];
      if (!AUTOSTART_MODES.includes(mode as AutostartMode)) {
        throw new CliArgsError(`Invalid --autostart "${mode ?? ''}": expected on, off or default.`);
      }
      args.autostart = mode as AutostartMode;
      i++;
    } else if (argv[i] === '--tray-check') {
      args.trayCheck = true;
    } else if (argv[i] === '--help') {
      console.log(`Usage: pixel-office [options]

Options:
  --port, -p <number>   Port to listen on (default: ${LAN_HTTP_PORT})
  --host <string>       Host to bind to (default: ${LAN_HTTP_HOST}; the UI only serves this PC's browser)
  --open                Open the office (installed app or app window on Windows)
  --autostart <mode>    Set start at login (on|off|default) and exit — used by the installer
  --tray-check          Start the tray icon helper once (smoke test) and exit 0 if it works
  --help                Show this help message`);
      process.exit(0);
    }
  }
  return args;
}

// ── Main ──────────────────────────────────────────────────────

/**
 * `boot` = this is the installed cli.js: first hand over to a newer silently
 * updated version in ~/.pixel-office/app (bootUpdated), which runs main(false).
 */
export async function main(boot = true): Promise<void> {
  if (process.argv[2] === 'mobile-channel') return runChannel(process.argv[3]);
  if (process.argv[2] === 'mobile-claude') return launchMobileClaude(process.argv.slice(3));
  if (process.argv[2] === 'mobile-question') return runQuestion();
  if (process.argv[2] === '--setup-mobile-trust') {
    await setupDesktopEnrollment(path.join(os.homedir(), LAYOUT_FILE_DIR));
    return;
  }
  trustSystemCa(); // before any HTTPS (relay, updater); also for a booted bundle
  let args: CliArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[Pixel Office] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  if (args.autostart) {
    const state = await applyInstallerChoice(args.autostart);
    console.log(`[Pixel Office] start at login: ${JSON.stringify(state)}`);
    process.exit(0);
  }

  if (args.trayCheck) {
    const ok = await trayCheck();
    console.log(`[Pixel Office] tray helper: ${ok ? 'ready' : 'FAILED'}`);
    process.exit(ok ? 0 : 1);
  }

  if (boot && bootUpdated(APP_VERSION)) return;

  // One office per PC: a second launch just (re)opens the browser.
  // Trailing '/': also the PWA manifest id, from which the installed app's id is derived.
  const localUrl = `http://localhost:${args.port.toString()}/`;
  if (await checkExisting(args.port)) {
    console.log(`[Pixel Office] 이미 실행 중입니다: ${localUrl}`);
    if (args.open) openOffice(localUrl);
    process.exit(0);
  }

  // dist/ contains both the CLI bundle and the assets/ + webview/ directories
  const distRoot = __dirname;
  const staticDir = path.join(distRoot, 'webview');

  // External asset directories are merged at startup too, so directories added
  // in a previous session survive a restart.
  console.log('[Pixel Office] Loading assets...');
  const assetCache: AssetCache = await buildAssetCache(
    distRoot,
    readConfig().externalAssetDirectories,
  );
  const charCount = assetCache.characters?.characters.length ?? 0;
  const petCount = assetCache.pets?.pets.length ?? 0;
  const furnitureCount = assetCache.furniture?.catalog.length ?? 0;
  console.log(
    `[Pixel Office] Assets loaded: ${charCount} characters, ${petCount} pets, ${furnitureCount} furniture items`,
  );

  const server = new PixelAgentsServer();

  // LAN: local transcripts -> UDP peers; peers -> officeSnapshot.
  const scanner = new Scanner(() => discoverRoots());
  scanner.start();
  // Token usage (local only): history on disk, live per-file numbers for my views.
  const usage = new UsageIndex({
    dir: path.join(os.homedir(), LAYOUT_FILE_DIR),
    roots: () => scanner.rootsNow(),
  });
  usage.load();
  scanner.usage = usage;
  // First full scan after the first discover pass (rootsNow() is empty before it).
  const usageScan = (): void =>
    void usage.scanAll().catch((err) => console.error('[Pixel Office] usage scan failed:', err));
  void scanner.ready.then(usageScan, (err) =>
    console.error('[Pixel Office] first discover failed:', err),
  );
  setInterval(usageScan, USAGE_RESCAN_MS).unref();
  const sources = usageTranscriptSource(scanner, usage);
  const transcripts = new TranscriptService(sources);
  const lan = new LanService(loadProfile(), scanner);
  const origin = process.env.PIXEL_OFFICE_MOBILE_ORIGIN?.replace(/\/$/, '');
  const mobileDir = path.join(os.homedir(), LAYOUT_FILE_DIR);
  const port = Number(process.env.PIXEL_OFFICE_MOBILE_PORT ?? 47802);
  // The native launcher also runs staged app updates which bypass the OS installer.
  const nativeDesktop = !origin && getAutostart().supported;
  let devices =
    origin || existsSync(path.join(mobileDir, autoTlsFile))
      ? new MobileDevices(mobileDir)
      : undefined;
  let pushOrigin = origin || 'https://yoojungyu.github.io/pixel-office/';
  // Session input (prompts, approvals, answers, new sessions): one instance for the phone and
  // the desktop page, so a session's busy/running guard covers both.
  const prompts = new MobilePrompts((id) => sources.transcriptOf(id), {
    state: (id) => {
      const v = scanner.views().find((x) => x.id === id);
      return (
        v && (v.permission || v.act === 'ask' ? 'waiting' : v.act === 'idle' ? 'idle' : 'working')
      );
    },
    roots: () => readConfig().mobileFolders,
  });
  const mobile = async (pairing: boolean): Promise<MobileOptions | undefined> => {
    let connection: Pick<MobileOptions, 'origin' | 'host' | 'key' | 'cert' | 'identity'>;
    if (origin) {
      connection = {
        origin,
        host: process.env.PIXEL_OFFICE_MOBILE_HOST,
        cert: process.env.PIXEL_OFFICE_MOBILE_CERT,
        key: process.env.PIXEL_OFFICE_MOBILE_KEY,
      };
    } else {
      if (!nativeDesktop && !pairing && !existsSync(path.join(mobileDir, autoTlsFile))) return;
      const ip = await netbirdAddress();
      if (!ip) return;
      connection = {
        origin: 'https://' + ip + ':' + String(port),
        host: ip,
        identity: await peerIdentity(
          mobileDir,
          ip,
          nativeDesktop ? await desktopEnrollment(mobileDir) : undefined,
        ),
      };
    }
    devices ??= new MobileDevices(mobileDir);
    pushOrigin = connection.origin;
    return {
      ...connection,
      port,
      devices,
      prompts,
      snapshot: () => ({
        type: 'officeSnapshot',
        selfPeerId: lan.self().id,
        agents: buildOffice(lan.self(), scanner.views(), []),
      }),
    };
  };
  function notifyPhone(
    kind: 'done' | 'waiting' | 'error',
    id: string,
    label: string,
    key: string,
    note: PhoneNote,
  ) {
    if (devices)
      void devices
        .notify(kind, id, label, key, pushOrigin, note)
        .catch((err) => console.error('[Pixel Office] mobile notification:', err));
  }
  const pins = new KnownPeers();
  const udpPort = Number(process.env[UDP_PORT_ENV]) || LAN_UDP_PORT;
  const udpTargets = process.env[UDP_TARGETS_ENV]?.split(',').filter(Boolean);
  const noPeers = process.env[NO_PEERS_ENV] === '1';
  // Internet public office: none in tests (NO_PEERS) or without a relay URL (status 'off').
  // Its callbacks reach peerNet, created right below and before anything can connect.
  const url = noPeers ? '' : relayUrl(process.env);
  const arcade = arcadeClient(url);
  const relay = url
    ? new Relay({
        url,
        id: lan.profile.peerId,
        pk: lan.profile.identity.publicKey,
        version: APP_VERSION,
        onDown: (f) => {
          if (f.t !== 'arcade') return peerNet.relayDown(f);
          // A new score on the hall of fame: every page's boards (cabinet champions, arcade panel).
          void arcade?.pushed(f.game, f.rows).then((boards) => {
            if (boards) server.broadcast({ type: 'arcadeBoard', boards });
          });
        },
        onOpen: () => peerNet.relayOpened(),
        onClosed: () => peerNet.relayClosed(),
        onStatus: (s) => server.broadcast(relayStateMessage(s)),
      })
    : null;
  const peerNet = new PeerNet({
    port: udpPort,
    ...(udpTargets?.length && { targets: () => udpTargets }),
    identity: { id: lan.profile.peerId, ...lan.profile.identity },
    getPacket: (channel) => lan.packet(channel),
    manualPeers: () => lan.profile.manualPeers,
    offices: () => lan.teamChannels(),
    hostedRoom: () => lan.hostedRoom(),
    offline: () => lan.personal,
    onAvatar: () => lan.peerMoved(),
    onRoom: (tag, room) => {
      const n = lan.receiveRoom(tag, room);
      if (n) lan.roomNotice(n);
    },
    onAdmit: (tag, id) => lan.admitted(tag, id),
    layouts: {
      rev: (channel) => lan.layouts.rev(channel),
      blob: (channel) => lan.layouts.blob(channel),
      receive: (channel, rev, text) => lan.receiveLayout(channel, rev, text),
    },
    pins,
    ...(relay && { relay }),
  });
  // The desktop page's mode (config.json): usage = this PC stays off the LAN and the relay.
  // Not chosen yet: a PC set up before the chooser existed keeps its LAN until it picks; a new
  // one waits for the choice.
  const storedMode = (): ViewMode | undefined => readConfig().standalone.viewMode || undefined;
  const lanWanted = (): boolean =>
    !noPeers && (storedMode() ?? (lan.profile.setUp ? 'office' : 'usage')) === 'office';
  let lanOn = false;
  const setLan = async (on: boolean): Promise<void> => {
    if (on === lanOn) return;
    lanOn = on;
    if (!on) {
      peerNet.stop();
      relay?.want(false);
      console.log('[Pixel Office] 사용량 모드: LAN·릴레이 연결을 끊었습니다');
      return;
    }
    try {
      await peerNet.start();
    } catch (err) {
      // No UDP: PCs on this LAN are not seen, but the internet public office (relay) still works.
      peerNet.runWithoutUdp();
      console.warn(
        `[Pixel Office] UDP ${udpPort.toString()} 포트를 열 수 없어 이 LAN 의 다른 PC 는 보이지 않습니다 (인터넷 공개 오피스는 동작합니다): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    lan.net = peerNet;
  };
  await setLan(lanWanted());
  const viewMode: ViewModeControl = {
    get: storedMode,
    set: (mode) => {
      const config = readConfig();
      config.standalone.viewMode = mode;
      writeConfig(config);
      void setLan(lanWanted());
    },
  };

  let shuttingDown = false;
  /** Quit and come back as the silently updated version (appBundle.restartMode). */
  const restartIntoUpdate = (): boolean => {
    const mode = restartMode();
    if (mode === 'none') return false;
    void shutdown(false, mode);
    return true;
  };
  const updater = new Updater(APP_VERSION, {
    check: (c) => checkForUpdate(c),
    install: downloadAndRun,
    markReopen: () => writeReopenMarker(),
    stage: (v, app) => stageAppUpdate(v, app),
    restart: restartIntoUpdate,
  });

  /** `quit` = the user quit the app (tray, Settings): open pages stop reconnecting. */
  const shutdown = async (quit = false, restart?: 'launchd' | 'respawn'): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log('\nShutting down...');
    scanner.stop();
    transcripts.stop();
    peerNet.stop();
    relay?.stop();
    pins.flush();
    usage.flush();
    updater.stop();
    await server.stop(quit);
    // An update restart: our ports are free now. launchd respawns a non-zero exit;
    // elsewhere the installed cli.js is started again (it boots the new version).
    if (restart === 'respawn') respawnSelf();
    if (restart === 'launchd') process.exit(UPDATE_RESTART_EXIT_CODE);
    // Exit 0 = clean: the macOS LaunchAgent (KeepAlive SuccessfulExit=false) does not respawn.
    process.exit(0);
  };
  // Tray / Settings → 완전 종료. Never the updater's reopen marker (that is /api/quit only).
  const quitApp = (): void => void shutdown(true);

  // Re-run the loaders (bundled + external dirs) after an external-asset-
  // directory change, then re-send the updated sprites to the requesting
  // client. Mutates assetCache in place so open sockets and future handshakes
  // both observe the new assets. Only characters/pets/furniture can come from
  // external dirs, so only those three are reloaded.
  const onReloadAssets: ReloadAssetsSideEffect = async (send): Promise<void> => {
    const externalDirs = readConfig().externalAssetDirectories;
    const [characters, pets, furniture] = await Promise.all([
      loadAllCharacters(distRoot, externalDirs),
      loadAllPets(distRoot, externalDirs),
      loadAllFurniture(distRoot, externalDirs),
    ]);
    assetCache.characters = characters;
    assetCache.pets = pets;
    assetCache.furniture = furniture;
    if (characters) {
      send({ type: 'characterSpritesLoaded', characters: characters.characters });
    }
    if (pets) {
      send({
        type: 'petSpritesLoaded',
        pets: pets.pets,
        petNames: pets.manifests.map((m) => m.name),
        petIds: pets.manifests.map((m) => m.id),
      });
    }
    if (furniture) {
      send({
        type: 'furnitureAssetsLoaded',
        catalog: furniture.catalog,
        sprites: Object.fromEntries(furniture.sprites),
      });
    }
    console.log('[Pixel Office] Assets reloaded (external directory change)');
  };

  let pageWaiting = false;
  try {
    const { port } = await server.start({
      host: args.host,
      port: args.port,
      staticDir,
      assetCache,
      onReloadAssets,
      lan,
      onQuit: () => {
        updater.onQuit();
        setTimeout(() => void shutdown(), QUIT_DELAY_MS);
      },
      onQuitApp: quitApp,
      viewMode,
      onWaitingPage: () => {
        pageWaiting = true;
      },
      updater,
      autostart: { get: () => getAutostart(), set: (on) => setAutostart(on) },
      transcripts,
      mobile,
      prompts,
      usage,
      arcade,
      relay: relay
        ? {
            status: () => relay.status,
            kick: (id, token) => relayKick(url, token, id),
          }
        : undefined,
    });
    reportListening();
    updater.start();
    // After an in-app update no window is opened: an open one reconnects and reloads
    // itself into the new version, and a closed one was closed on purpose.
    const afterUpdate = consumeReopenMarker();
    // A wildcard bind address is a bind target, not an address you can browse to.
    const displayHost =
      args.host === '0.0.0.0' || args.host === '::' || args.host === '' ? 'localhost' : args.host;
    console.log(`\n  Pixel Office running at http://${displayHost}:${port}\n`);
    if (!afterUpdate && args.open) {
      // Started from the page's [시작] (pixeloffice://start → the Mac app runs --open): that page
      // polls /api/health?waiting and reloads into the office, so don't open a second window.
      setTimeout(() => {
        if (!pageWaiting) openOffice(localUrl);
      }, OPEN_WAIT_MS);
    }
    // Only the instance that owns the server gets here (a second launch exited above).
    const tray = startTray({ onOpen: () => openOffice(localUrl), onQuit: quitApp });
    // OS notifications (join/leave, my agents): decided here, so no window needs to be open.
    const notifier = new Notifier(
      {
        view: () => lan.profile.activeView,
        people: (view) => lan.people(view),
        local: scanner,
        settings: () => {
          const s = readConfig().standalone;
          // Usage mode: off the LAN, so nobody joins or leaves.
          return { presence: s.notifyPresence && lanOn, agents: s.notifyAgents };
        },
      },
      tray,
      (kind, id, label, key, note) => notifyPhone(kind, id, label, key, note),
    );
    setInterval(() => {
      void (async () => {
        try {
          await usage.refresh(scanner.liveFiles());
          usage.save();
        } catch (err) {
          console.error('[Pixel Office] usage refresh failed:', err);
        }
      })();
      try {
        notifier.tick();
      } catch (err) {
        console.error('[Pixel Office] notification tick failed:', err);
      }
    }, SNAPSHOT_INTERVAL_MS).unref();

    process.on('SIGINT', () => void shutdown());
    process.on('SIGTERM', () => void shutdown());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(
        `[Pixel Office] ${args.port.toString()} 포트를 다른 프로그램이 쓰고 있습니다. 그 프로그램을 끄거나 --port 로 다른 포트를 지정하세요.`,
      );
      // Not a crash: exit 0 so the macOS LaunchAgent (KeepAlive SuccessfulExit=false)
      // does not respawn into the same busy port every 10 s.
      process.exit(0);
    } else {
      console.error('[Pixel Office] 서버를 시작하지 못했습니다:', err);
    }
    process.exit(1);
  }
}

// Only auto-run when executed directly (`node dist/cli.js`), not when imported
// for its exports (e.g. `parseArgs` in tests).
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
