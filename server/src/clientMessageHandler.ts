import { isGameId, peerLabel } from '../../core/src/lan.js';
import type {
  ClientMessage,
  OfficeErrorReason,
  RelayKickReason,
  ViewMode,
} from '../../core/src/messages.js';
import { isPeerId } from '../../core/src/relay.js';
import type { LoadedAssets, LoadedCharacterSprites, LoadedPetSprites } from './assetLoader.js';
import { readConfig, writeConfig } from './configPersistence.js';
import { RELAY_ADMIN_TOKEN_MAX } from './constants.js';
import type { FileStateAdapter } from './fileStateAdapter.js';
import type { ArcadeClient } from './lan/arcade.js';
import type { AutostartState } from './lan/autostart.js';
import type { LanService } from './lan/office.js';
import { validateProfileUpdate } from './lan/profile.js';
import type { RelayStatus } from './lan/relay.js';
import type { TranscriptService } from './lan/transcript.js';
import type { Updater } from './lan/updater.js';
import { APP_VERSION } from './lan/updater.js';
import {
  readLayoutFromFile,
  roomColorsOf,
  sanitizeLayout,
  writeLayoutToFile,
} from './layoutPersistence.js';

type WsSend = (message: Record<string, unknown>) => void;

/**
 * Reload server-side assets after an external-asset-directory change and
 * re-broadcast the updated sprites to the requesting client. Provided by cli.ts,
 * which owns the dist root needed to re-run the loaders.
 */
export type ReloadAssetsSideEffect = (send: WsSend) => Promise<void> | void;

/** Cached assets loaded at server startup. Sent to each WebSocket client on webviewReady. */
export interface AssetCache {
  characters: LoadedCharacterSprites | null;
  pets: LoadedPetSprites | null;
  floorTiles: string[][][] | null;
  wallTiles: string[][][][] | null;
  carpetTiles: string[][][][] | null;
  furniture: LoadedAssets | null;
  defaultLayout: Record<string, unknown> | null;
  /** Bundled personal-mode default (smaller office); absent in tests that don't need it. */
  personalLayout?: Record<string, unknown> | null;
}

export interface ClientMessageContext {
  adapter: FileStateAdapter;
  cache: AssetCache | null;
  /** Reload assets after an external-asset-directory change. Needs the dist root, known only to cli.ts. */
  onReloadAssets?: ReloadAssetsSideEffect;
  /**
   * Whether this client may change ANYTHING (httpServer.isLoopback). The HTTP
   * server only accepts loopback sockets, so this is a safety net: an
   * unprivileged client is read-only — it may load the office (`webviewReady`)
   * and every other message is refused at the top of handleClientMessage.
   * Defaults to false so a caller that forgets to pass it gets the safe answer.
   */
  privileged?: boolean;
  /** LAN office (profile + agents). Absent in tests that only exercise layout/settings. */
  lan?: LanService;
  /** After a successful saveProfile: re-send profileLoaded to every privileged client. */
  onProfileSaved?: () => void;
  /** After an office change: officesState + a fresh snapshot to every client, and
   *  layoutLoaded first when personal mode was switched on or off (its own layout). */
  onOfficesChanged?: (layoutChanged: boolean) => void;
  /** GitHub Releases update check/install. Absent in tests. */
  updater?: Updater;
  /** Start at login (lan/autostart.ts). Absent in tests that don't exercise it. */
  autostart?: {
    get(): AutostartState;
    set(enabled: boolean): Promise<AutostartState>;
  };
  /** Settings → 완전 종료. Absent in tests. */
  onQuitApp?: () => void;
  /** The desktop page's mode (cli.ts: config.json + LAN on/off). Absent in tests. */
  viewMode?: ViewModeControl;
  /** Live transcripts of this PC's agents, keyed by `client`. Absent in tests. */
  transcripts?: TranscriptService;
  /** The socket itself: a transcript subscription belongs to it (falls back to `send`). */
  client?: object;
  /** The relay's arcade hall of fame (lan/arcade.ts). Absent = no relay: runs are unranked. */
  arcade?: ArcadeClient | null;
  /** Internet public office relay (cli.ts). Absent = no relay ('off'). */
  relay?: {
    status(): RelayStatus;
    /** `token` = the admin token from config.json, read by the handler. */
    kick(id: string, token: string): Promise<{ ok: boolean; reason?: RelayKickReason }>;
  };
}

export interface ViewModeControl {
  /** undefined = not chosen yet (the page shows the chooser). */
  get(): ViewMode | undefined;
  set(mode: ViewMode): void;
}

/** First message on every /ws connection (and the setViewMode answer). */
export function officeAccessMessage(viewMode?: ViewModeControl) {
  const mode = viewMode?.get();
  return {
    type: 'officeAccess',
    readOnly: false,
    version: APP_VERSION,
    ...(mode && { viewMode: mode }),
  } as const;
}

/** relayState for the page (handshake and every change). */
export function relayStateMessage({ state, retryInMs }: RelayStatus) {
  return {
    type: 'relayState',
    state,
    ...(retryInMs !== undefined && { retryInMs: Math.round(retryInMs) }), // schema: integer
  } as const;
}

// ── Setting keys ──
const KEY_ALWAYS_SHOW_LABELS = 'pixel-agents.alwaysShowLabels';
const KEY_NOTIFY_PRESENCE = 'pixel-agents.notifyPresence';
const KEY_NOTIFY_AGENTS = 'pixel-agents.notifyAgents';
const KEY_RELAY_ADMIN_TOKEN = 'pixel-agents.relayAdminToken';

/**
 * Handle an incoming ClientMessage from a WebSocket client. The server is the
 * authority for assets, layout and settings; each connecting client receives
 * the full state on webviewReady.
 */
export function handleClientMessage(
  msg: Record<string, unknown>,
  send: WsSend,
  ctx: ClientMessageContext,
): void {
  const { adapter } = ctx;

  // Safety net: non-loopback is read-only. Refused HERE, once, rather than per message, so
  // a message type added later is privileged by default.
  if (!ctx.privileged && msg.type !== 'webviewReady') {
    refuseReadOnly(msg, send, ctx);
    return;
  }

  switch (msg.type) {
    case 'webviewReady':
      handleWebviewReady(send, ctx);
      break;

    case 'saveLayout': {
      // Personal: this PC's own file. Public/team: the shared layout of the active view,
      // a new version every PC there adopts (lan/peerNet.ts pushes it).
      const personal = ctx.lan?.personal === true;
      const def = defaultLayoutFor(ctx.cache, personal);
      const layout = sanitizeLayout(msg.layout, roomColorsOf(def), def);
      if (!layout) console.warn('[Pixel Office] Refused an invalid layout save.');
      const ok =
        layout &&
        (personal ? writeLayoutToFile(layout, true) : ctx.lan?.saveSharedLayout(layout) === true);
      send({ type: ok ? 'layoutSaved' : 'layoutSaveRejected' });
      break;
    }

    case 'setAlwaysShowLabels':
      adapter.setSetting(KEY_ALWAYS_SHOW_LABELS, msg.enabled);
      break;

    // OS notifications (lan/notify.ts reads them from config.json when it has news).
    case 'setNotifications':
      if (typeof msg.presence === 'boolean') adapter.setSetting(KEY_NOTIFY_PRESENCE, msg.presence);
      if (typeof msg.agents === 'boolean') adapter.setSetting(KEY_NOTIFY_AGENTS, msg.agents);
      break;

    case 'addExternalAssetDirectory': {
      const newPath = msg.path as string | undefined;
      if (!newPath) break;
      const cfg = readConfig();
      if (!cfg.externalAssetDirectories.includes(newPath)) {
        cfg.externalAssetDirectories.push(newPath);
        writeConfig(cfg);
      }
      send({ type: 'externalAssetDirectoriesUpdated', dirs: cfg.externalAssetDirectories });
      void ctx.onReloadAssets?.(send);
      break;
    }

    case 'removeExternalAssetDirectory': {
      const removePath = msg.path as string | undefined;
      if (!removePath) break;
      const cfg = readConfig();
      cfg.externalAssetDirectories = cfg.externalAssetDirectories.filter((d) => d !== removePath);
      writeConfig(cfg);
      send({ type: 'externalAssetDirectoriesUpdated', dirs: cfg.externalAssetDirectories });
      void ctx.onReloadAssets?.(send);
      break;
    }

    case 'saveProfile': {
      if (!ctx.lan) break;
      const update = validateProfileUpdate(msg.profile);
      if (!update) {
        send(profileMessage(ctx.lan, true));
        break;
      }
      if (ctx.lan.nicknameTaken(update.nickname)) {
        send({ type: 'profileError', reason: 'nicknameTaken' });
        send(profileMessage(ctx.lan, true));
        break;
      }
      try {
        ctx.lan.saveProfile(update);
      } catch (err) {
        console.error('[Pixel Office] Failed to save profile:', err);
        send(profileMessage(ctx.lan, true));
        break;
      }
      ctx.onProfileSaved?.();
      break;
    }

    case 'createOffice':
    case 'joinOffice':
    case 'leaveOffice':
    case 'setActiveView':
      if (ctx.lan) handleOfficeChange(msg, send, ctx.lan, ctx.onOfficesChanged);
      break;

    // Host powers: the change, or why not (kick: the unchanged state).
    case 'setRoom': {
      if (!ctx.lan) break;
      const err = ctx.lan.setRoom(msg);
      if (err) send(officeError(err));
      else ctx.onOfficesChanged?.(false);
      break;
    }
    case 'kickMember':
      if (!ctx.lan) break;
      if (ctx.lan.kickMember(msg.peerId)) ctx.onOfficesChanged?.(false);
      else send(officesMessage(ctx.lan));
      break;

    case 'sendChat':
    case 'deleteChat':
      if (!ctx.lan) break;
      if (msg.type === 'sendChat') ctx.lan.sendChat(msg.text);
      else ctx.lan.deleteChat();
      send(snapshotMessage(ctx.lan)); // my bubble changes now, not on the next tick
      break;

    case 'moveAvatar':
      ctx.lan?.moveAvatar(msg); // no answer: the page moved it already
      break;

    case 'agentSeats':
      ctx.lan?.setSeats(msg.seats); // goes out with the next presence
      break;

    // Results reach privileged sockets via updater.broadcast.
    case 'installUpdate':
      void ctx.updater?.install();
      break;

    case 'checkUpdate':
      void ctx.updater?.check(true);
      break;

    case 'setAutostart': {
      const autostart = ctx.autostart;
      if (!autostart || typeof msg.enabled !== 'boolean') break;
      void autostart.set(msg.enabled).then((state) => send(autostartMessage(state)));
      break;
    }

    case 'quitApp':
      ctx.onQuitApp?.();
      break;

    // Answered with officeAccess: the page reloads into the mode it names.
    case 'setViewMode':
      if (ctx.viewMode && (msg.mode === 'office' || msg.mode === 'usage')) {
        ctx.viewMode.set(msg.mode);
        send(officeAccessMessage(ctx.viewMode));
      }
      break;

    // The token stays in config.json: the page only learns whether one is set.
    case 'setRelayAdminToken':
      if (typeof msg.token === 'string' && msg.token.length <= RELAY_ADMIN_TOKEN_MAX)
        adapter.setSetting(KEY_RELAY_ADMIN_TOKEN, msg.token);
      send(settingsSnapshot(ctx));
      break;

    // Lounge arcade: tickets, runs and boards go from this server to the relay, never from
    // the browser. Answers go to the asking socket only.
    case 'arcadeStart': {
      if (!isGameId(msg.game)) break;
      const game = msg.game;
      const req = Number.isSafeInteger(msg.req) ? msg.req : 0;
      const id = ctx.lan?.self().id;
      void (id && ctx.arcade ? ctx.arcade.start(id, game) : Promise.resolve(null)).then((ticket) =>
        send({ type: 'arcadeTicket', game, req, ...(ticket && { ticket }) }),
      );
      break;
    }
    case 'submitScore': {
      if (!isGameId(msg.game) || !ctx.lan) break;
      const game = msg.game;
      const self = ctx.lan.self();
      const arcade = ctx.arcade;
      void (async () => {
        const r = arcade
          ? await arcade.submit({
              id: self.id,
              name: peerLabel(self),
              game,
              ticket: msg.ticket,
              inputs: msg.inputs,
            })
          : ({ ok: false, reason: 'network' } as const);
        send({ type: 'arcadeResult', game, ...r });
        const boards = await arcade?.board();
        send({ type: 'arcadeBoard', ...(boards && { boards }) });
      })();
      break;
    }
    case 'openArcade':
      void (ctx.arcade?.board() ?? Promise.resolve(null)).then((boards) =>
        send({ type: 'arcadeBoard', ...(boards && { boards }) }),
      );
      break;

    // The kick request goes from this server to the relay, never from the browser.
    case 'relayKick': {
      const result = (r: { ok: boolean; reason?: RelayKickReason }) =>
        send({ type: 'relayKickResult', ...r });
      const token = adapter.getSetting(KEY_RELAY_ADMIN_TOKEN, '');
      if (!token) result({ ok: false, reason: 'noToken' });
      else if (!isPeerId(msg.peerId) || !ctx.relay) result({ ok: false, reason: 'bad' });
      else void ctx.relay.kick(msg.peerId, token).then(result);
      break;
    }

    // This PC's agent transcript: answers go to this socket only (TranscriptService).
    case 'openTranscript':
    case 'loadTranscriptBefore':
    case 'closeTranscript':
      if (ctx.transcripts) handleTranscriptMessage(msg, send, ctx.transcripts, ctx.client ?? send);
      break;

    default:
      break;
  }
}

/** Office messages: a refused one re-sends the true state to the sender only. */
function handleOfficeChange(
  msg: Record<string, unknown>,
  send: WsSend,
  lan: LanService,
  onChanged?: (layoutChanged: boolean) => void,
): void {
  let ok = false;
  const wasView = lan.profile.activeView;
  try {
    switch (msg.type) {
      case 'createOffice': {
        const err = lan.createOffice(msg.name, msg.password, msg.handover === true);
        if (err && err !== 'handover') send(officeError(err));
        ok = err === null;
        break;
      }
      case 'joinOffice':
        // Answered later: the room's host lets this PC in (or not) over the LAN.
        lan.joinOffice(
          msg.tag,
          msg.password,
          (err) => {
            if (err && err !== 'handover') send(officeError(err));
            if (err === null || err === 'alreadyJoined')
              onChanged?.(lan.profile.activeView !== wasView); // alreadyJoined switched the view
            else send(officesMessage(lan));
          },
          msg.handover === true,
        );
        return;
      case 'leaveOffice':
        ok = lan.leaveOffice(msg.tag, msg.handover === true);
        break;
      case 'setActiveView':
        ok = lan.setActiveView(msg.view, msg.handover === true);
        break;
    }
  } catch (err) {
    console.error('[Pixel Office] Failed to save offices:', err);
  }
  if (ok)
    onChanged?.(lan.profile.activeView !== wasView); // each office has its own layout
  else send(officesMessage(lan));
}

const officeError = (reason: OfficeErrorReason) => ({ type: 'officeError', reason }) as const;

/** roomsState: rooms heard on this LAN (never secrets or codes). Privileged clients only. */
export function roomsMessage(lan: LanService) {
  return { type: 'roomsState', rooms: lan.rooms() } as const;
}

/** officesState: names only, never secrets (my own room's code to me, its host).
 *  Privileged clients only. */
export function officesMessage(lan: LanService) {
  return {
    type: 'officesState',
    offices: lan.officeList(),
    activeView: lan.profile.activeView,
  } as const;
}

function autostartMessage(state: AutostartState) {
  return { type: 'autostartState', ...state } as const;
}

/** profileLoaded. Manual peer IPs are LAN-internal: privileged clients only. */
export function profileMessage(lan: LanService, privileged: boolean) {
  const { nickname, palette, hueShift, pet, tagColors, statusColors, outfit, manualPeers } =
    lan.profile;
  return {
    type: 'profileLoaded',
    profile: {
      nickname,
      palette,
      hueShift,
      ...(pet && { pet }),
      ...(tagColors && { tagColors }),
      ...(statusColors && { statusColors }),
      ...(outfit && { outfit }),
      manualPeers: privileged ? manualPeers : [],
    },
    canEdit: privileged,
    account: lan.account,
    firstRun: !lan.profile.setUp,
  } as const;
}

/** officeSnapshot of the office this PC's browser has chosen. */
/** openTranscript / loadTranscriptBefore / closeTranscript of one socket (`client`): the page's
 *  /ws and a popout window's /ws/transcript alike. Anything else is ignored. */
export function handleTranscriptMessage(
  msg: Record<string, unknown>,
  send: (m: Record<string, unknown>) => void,
  transcripts: TranscriptService,
  client: object,
): void {
  const id = typeof msg.id === 'string' ? msg.id : undefined;
  if (msg.type === 'openTranscript' && id) void transcripts.open(client, id, send);
  else if (msg.type === 'loadTranscriptBefore' && id && typeof msg.before === 'number')
    void transcripts.before(client, id, msg.before, send);
  else if (msg.type === 'closeTranscript') transcripts.close(client, id);
}

export function snapshotMessage(lan: LanService) {
  const view = lan.profile.activeView;
  return {
    type: 'officeSnapshot',
    agents: lan.office(view),
    people: lan.people(view),
    selfPeerId: lan.profile.peerId,
  } as const;
}

/** peopleDirectory: who the panel lists per area (never the office or its agents). */
export function directoryMessage(lan: LanService) {
  return { type: 'peopleDirectory', ...lan.directory() } as const;
}

/** The bundled default of a mode: the small personal office, else the shared one. */
function defaultLayoutFor(cache: AssetCache | null, personal: boolean) {
  return (personal ? cache?.personalLayout : cache?.defaultLayout) ?? null;
}

/** layoutLoaded for the view this PC is in: personal → its saved layout; public/team →
 *  the newest shared layout of that office (the same on every PC there); else the
 *  mode's bundled default; rooms normalized (a saved file that fails the checks is sent as is). */
export function layoutMessage(cache: AssetCache | null, lan?: LanService) {
  const personal = lan?.personal === true;
  const def = defaultLayoutFor(cache, personal);
  const raw =
    (personal ? readLayoutFromFile(true) : lan?.layouts.layout(lan.profile.activeView)) ?? def;
  const layout = raw && (sanitizeLayout(raw, roomColorsOf(def), def) ?? raw);
  return { type: 'layoutLoaded', layout } as const;
}

function handleWebviewReady(send: WsSend, ctx: ClientMessageContext): void {
  const { cache } = ctx;

  // 0. Access, first: a read-only office hides every control that would send
  // a change (all refused by refuseReadOnly), so it must know before it draws them.
  send({ ...officeAccessMessage(ctx.viewMode), readOnly: ctx.privileged !== true });

  // 1. Assets (from server cache, loaded at startup via pngjs)
  if (cache) {
    if (cache.characters) {
      send({ type: 'characterSpritesLoaded', characters: cache.characters.characters });
    }
    if (cache.pets) {
      send({
        type: 'petSpritesLoaded',
        pets: cache.pets.pets,
        petNames: cache.pets.manifests.map((m) => m.name),
        petIds: cache.pets.manifests.map((m) => m.id),
      });
    }
    if (cache.floorTiles) {
      send({ type: 'floorTilesLoaded', sprites: cache.floorTiles });
    }
    if (cache.wallTiles) {
      send({ type: 'wallTilesLoaded', sets: cache.wallTiles });
    }
    if (cache.carpetTiles) {
      send({ type: 'carpetTilesLoaded', sets: cache.carpetTiles });
    }
    if (cache.furniture) {
      send({
        type: 'furnitureAssetsLoaded',
        catalog: cache.furniture.catalog,
        sprites: Object.fromEntries(cache.furniture.sprites),
      });
    }
  }

  // 2. Settings
  send(settingsSnapshot(ctx));
  if (ctx.lan) send(profileMessage(ctx.lan, ctx.privileged === true));
  if (ctx.lan && ctx.privileged) {
    send(officesMessage(ctx.lan));
    send(roomsMessage(ctx.lan));
  }

  // 3. Layout last: the webview builds the office once it arrives.
  send(layoutMessage(cache, ctx.lan));

  // 4. Agents right away rather than on the next 1 s tick.
  if (ctx.lan && ctx.privileged) {
    send(snapshotMessage(ctx.lan));
    send(directoryMessage(ctx.lan));
  }

  // 5. Start-at-login checkbox and update banner: this PC's browser only.
  if (ctx.privileged && ctx.autostart) send(autostartMessage(ctx.autostart.get()));
  if (ctx.privileged) send(relayStateMessage(ctx.relay?.status() ?? { state: 'off' }));
  const update = ctx.privileged ? ctx.updater?.availableMessage() : null;
  if (update) {
    send(update);
    if (ctx.updater?.status) send(ctx.updater.status);
  }
}

/**
 * The settingsLoaded snapshot: sent on connect, and re-sent to a read-only
 * client whose setting change was refused, so its optimistic toggle snaps back.
 * Local paths: a read-only client (safety net) gets no asset dirs.
 */
function settingsSnapshot(ctx: ClientMessageContext) {
  const { adapter } = ctx;
  return {
    type: 'settingsLoaded',
    alwaysShowLabels: adapter.getSetting(KEY_ALWAYS_SHOW_LABELS, false),
    externalAssetDirectories: externalAssetDirectoriesFor(ctx),
    notifyPresence: adapter.getSetting(KEY_NOTIFY_PRESENCE, true),
    notifyAgents: adapter.getSetting(KEY_NOTIFY_AGENTS, true),
    relayAdmin: adapter.getSetting(KEY_RELAY_ADMIN_TOKEN, '') !== '',
  } as const;
}

/** Absolute paths: only a privileged (loopback) client may see them. */
function externalAssetDirectoriesFor(ctx: ClientMessageContext): string[] {
  return ctx.privileged ? readConfig().externalAssetDirectories : [];
}

/** Client message types this server knows. Refusal logging buckets by these
 *  only, so untrusted input can't grow the set below or flood the log. */
const KNOWN_CLIENT_TYPES: ReadonlySet<string> = new Set<ClientMessage['type']>([
  'webviewReady',
  'saveLayout',
  'setAlwaysShowLabels',
  'addExternalAssetDirectory',
  'removeExternalAssetDirectory',
  'setNotifications',
  'saveProfile',
  'installUpdate',
  'checkUpdate',
  'setAutostart',
  'quitApp',
  'setViewMode',
  'createOffice',
  'joinOffice',
  'leaveOffice',
  'setActiveView',
  'setRelayAdminToken',
  'relayKick',
  'setRoom',
  'kickMember',
  'arcadeStart',
  'submitScore',
  'openArcade',
]);
const UNKNOWN_REFUSAL_KEY = 'unknown';

/** Refusal-log buckets already reported, so a read-only client that keeps
 *  sending logs once per known type (plus one 'unknown' bucket), not per message.
 *  @internal exported for the bounded-growth test. */
export const reportedRefusals = new Set<string>();

/**
 * Drop a message from a read-only (non-loopback) client. Where the UI changes
 * optimistically before the server answers, the refused client is re-sent the
 * real state so the control snaps back.
 */
function refuseReadOnly(
  msg: Record<string, unknown>,
  send: WsSend,
  ctx: ClientMessageContext,
): void {
  const key =
    typeof msg.type === 'string' && KNOWN_CLIENT_TYPES.has(msg.type)
      ? msg.type
      : UNKNOWN_REFUSAL_KEY;
  if (!reportedRefusals.has(key)) {
    reportedRefusals.add(key);
    console.warn(
      `[Pixel Office] Ignoring ${key} message from a read-only client. Changes are only accepted from http://localhost on this PC.`,
    );
  }
  switch (msg.type) {
    case 'setAlwaysShowLabels':
    case 'setNotifications':
      send(settingsSnapshot(ctx));
      return;
    case 'addExternalAssetDirectory':
    case 'removeExternalAssetDirectory':
      send({
        type: 'externalAssetDirectoriesUpdated',
        dirs: externalAssetDirectoriesFor(ctx),
      });
      return;
    case 'saveProfile':
      if (ctx.lan) send(profileMessage(ctx.lan, false));
      return;
    case 'setRelayAdminToken':
      send(settingsSnapshot(ctx));
      return;
  }
}
