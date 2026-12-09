// LAN shared model + validation of untrusted peer packets.

export type Room = 'coding' | 'library' | 'server' | 'lounge';
export const ROOM_LABELS: Record<Room, string> = {
  coding: '코딩실',
  library: '자료실',
  server: '서버실',
  lounge: '대기실',
};
/** The four fixed rooms, in layout order. */
export const ROOM_ORDER: readonly Room[] = ['coding', 'library', 'server', 'lounge'];

/** 서버실 work zones (what kind of shell command), in quadrant order: top-left, top-right,
 *  bottom-left, bottom-right of the room. Older peers send none (= run). */
export const SERVER_ZONES = ['test', 'build', 'git', 'run'] as const;
export type ServerZone = (typeof SERVER_ZONES)[number];
const ZONE_SET = new Set<string>(SERVER_ZONES);

/** 서버실's bounding box in tiles and its zone midlines — whole tiles, on a floor seam (an odd
 *  width/height puts the middle column/row right/down) — or null when there are no 서버실 tiles. */
export interface ServerZoneBox {
  c0: number;
  c1: number;
  r0: number;
  r1: number;
  midC: number;
  midR: number;
}

const boxCache = new WeakMap<Array<string | null>, ServerZoneBox | null>();
export function serverZoneBox(layout: {
  cols: number;
  areaTiles?: Array<string | null>;
}): ServerZoneBox | null {
  const tiles = layout.areaTiles ?? [];
  const hit = boxCache.get(tiles);
  if (hit !== undefined) return hit;
  const label = ROOM_LABELS.server;
  const { cols } = layout;
  let [c0, c1, r0, r1] = [Infinity, -1, Infinity, -1];
  tiles.forEach((l, i) => {
    if (l !== label) return;
    const c = i % cols;
    const r = (i - c) / cols;
    c0 = Math.min(c0, c);
    c1 = Math.max(c1, c);
    r0 = Math.min(r0, r);
    r1 = Math.max(r1, r);
  });
  const box =
    c1 < 0
      ? null
      : { c0, c1, r0, r1, midC: Math.ceil((c0 + c1 + 1) / 2), midR: Math.ceil((r0 + r1 + 1) / 2) };
  boxCache.set(tiles, box);
  return box;
}

const zoneCache = new WeakMap<Array<string | null>, Array<ServerZone | null>>();
/**
 * Per tile index, the 서버실 zone of that tile, else null: the room's bounding box split in
 * half both ways (serverZoneBox). Derived from the room tiles alone, so every layout (edited,
 * shared, older) has the zones. Cached per areaTiles array.
 */
export function serverZoneTiles(layout: {
  cols: number;
  areaTiles?: Array<string | null>;
}): Array<ServerZone | null> {
  const tiles = layout.areaTiles ?? [];
  const hit = zoneCache.get(tiles);
  if (hit) return hit;
  const box = serverZoneBox(layout);
  const label = ROOM_LABELS.server;
  const out = tiles.map((l, i) => {
    if (l !== label || !box) return null;
    const c = i % layout.cols;
    const r = (i - c) / layout.cols;
    return SERVER_ZONES[(r < box.midR ? 0 : 2) + (c < box.midC ? 0 : 1)];
  });
  zoneCache.set(tiles, out);
  return out;
}

/** Layout grid limits (editor expansion, layout validation on server and webview). */
export const MAX_LAYOUT_COLS = 128;
export const MAX_LAYOUT_ROWS = 128;

/** The fields of a layout normalizeRoomAreas reads/writes (the rest passes through). */
export interface RoomAreasLayout {
  cols: number;
  rows: number;
  areas?: Array<{ label: string; color: string }>;
  areaTiles?: Array<string | null>;
}

const HEX_RGB = /^#[0-9a-f]{6}$/i;

/** Room overlay colors of the bundled default layout: the last-resort color of a missing room. */
/* eslint-disable pixel-agents/no-inline-colors -- shared default, used by server and webview */
export const ROOM_DEFAULT_COLORS: Readonly<Record<Room, string>> = {
  coding: '#48dbfb',
  library: '#1dd1a1',
  server: '#ff6b6b',
  lounge: '#feca57',
};
/* eslint-enable pixel-agents/no-inline-colors */

/** A layout grid worth building: v1, cols/rows integers within MAX_LAYOUT_COLS×ROWS,
 *  `tiles` exactly cols*rows long, `furniture` an array. Cheap: never walks the
 *  arrays, so a hostile huge cols×rows is refused before anything allocates. */
export function isLayoutGrid(
  x: unknown,
): x is { version: 1; cols: number; rows: number; tiles: unknown[]; furniture: unknown[] } {
  if (!isObj(x) || x.version !== 1) return false;
  const { cols, rows } = x;
  return (
    int(cols, 1, MAX_LAYOUT_COLS) !== null &&
    int(rows, 1, MAX_LAYOUT_ROWS) !== null &&
    Array.isArray(x.tiles) &&
    x.tiles.length === (cols as number) * (rows as number) &&
    Array.isArray(x.furniture)
  );
}

/**
 * Exactly the four fixed rooms: `areas` = the four definitions in ROOM_ORDER
 * (a room's existing valid color is kept, a missing room gets a valid
 * `colors[room]`, else ROOM_DEFAULT_COLORS — never an empty color),
 * `areaTiles` = cols*rows labels with everything but the four room labels
 * cleared (a missing or mis-sized array becomes all null). Never throws on odd
 * `areas`/`areaTiles`; cols/rows must already be validated.
 */
export function normalizeRoomAreas<T extends RoomAreasLayout>(
  layout: T,
  colors: Partial<Record<Room, string>> = {},
): T {
  const have = new Map<string, string>();
  for (const a of Array.isArray(layout.areas) ? (layout.areas as unknown[]) : []) {
    if (isObj(a) && typeof a.label === 'string' && typeof a.color === 'string') {
      if (HEX_RGB.test(a.color) && !have.has(a.label)) have.set(a.label, a.color);
    }
  }
  const areas = ROOM_ORDER.map((r) => ({
    label: ROOM_LABELS[r],
    color:
      have.get(ROOM_LABELS[r]) ??
      (HEX_RGB.test(colors[r] ?? '') ? colors[r]! : ROOM_DEFAULT_COLORS[r]),
  }));
  const labels = new Set<unknown>(Object.values(ROOM_LABELS));
  const n = layout.cols * layout.rows;
  const src: unknown[] =
    Array.isArray(layout.areaTiles) && layout.areaTiles.length === n ? layout.areaTiles : [];
  const areaTiles = Array.from({ length: n }, (_, i) =>
    labels.has(src[i]) ? (src[i] as string) : null,
  );
  return { ...layout, areas, areaTiles };
}

/**
 * Rooms come only from the bundled default layout (the editor has no area tool):
 * a normalized layout with a room that has no tiles takes that room's tiles from
 * `fallback` (the default layout) when both grids are the same size, on tiles
 * that carry no other room. Otherwise the layout is returned as is.
 */
export function fillMissingRooms<T extends RoomAreasLayout>(layout: T, fallback: unknown): T {
  if (!isObj(fallback) || fallback.cols !== layout.cols || fallback.rows !== layout.rows) {
    return layout;
  }
  const src = fallback.areaTiles;
  const tiles = layout.areaTiles;
  if (!Array.isArray(src) || !Array.isArray(tiles) || src.length !== tiles.length) return layout;
  const missing = new Set<unknown>(
    ROOM_ORDER.map((r) => ROOM_LABELS[r]).filter((l) => !tiles.includes(l)),
  );
  if (missing.size === 0) return layout;
  const areaTiles = tiles.map((t, i) =>
    t === null && missing.has(src[i]) ? (src[i] as string) : t,
  );
  return { ...layout, areaTiles };
}

/**
 * Furniture the office works by — seats (chairs, sofas, benches), desks and tables, PCs and
 * arcade cabinets — belongs to the bundled default layout: users cannot place, move,
 * rotate or remove it (editor), and every served/saved layout gets the default's set.
 */
const FIXED_FURNITURE = /ARCADE_|^PC(_|:|$)|DESK|CHAIR|SOFA|BENCH|TABLE/;
export const isFixedFurniture = (type: unknown): boolean =>
  typeof type === 'string' && FIXED_FURNITURE.test(type);

/**
 * `layout` with exactly the default's fixed furniture (isFixedFurniture) at the default's
 * spots and orientations, so a saved or shared layout picks up a new default's seats,
 * desks and cabinets by itself. Decor is kept; a fixed item keeps its other fields
 * (colour) when its uid matches. Only when both grids are the same size; else as is.
 */
export function pinFixedFurniture<
  T extends { cols?: unknown; rows?: unknown; furniture?: unknown },
>(layout: T, def: unknown): T {
  if (
    !isObj(def) ||
    def.cols !== layout.cols ||
    def.rows !== layout.rows ||
    !Array.isArray(def.furniture) ||
    !Array.isArray(layout.furniture)
  )
    return layout;
  const items = layout.furniture as unknown[];
  const prev = new Map<unknown, Obj>();
  for (const f of items) if (isObj(f) && isFixedFurniture(f.type)) prev.set(f.uid, f);
  const pinned = (def.furniture as unknown[]).flatMap((d) => {
    if (!isObj(d) || !isFixedFurniture(d.type)) return [];
    const p = prev.get(d.uid);
    return [p ? { ...p, type: d.type, col: d.col, row: d.row } : d];
  });
  const decor = items.filter((f) => !(isObj(f) && isFixedFurniture(f.type)));
  return { ...layout, furniture: [...decor, ...pinned] };
}

/** Bundled pets a profile may pick as its character (unknown ids → the human palette). */
export const PET_IDS = ['claudio', 'gitcat'] as const;
export type PetId = (typeof PET_IDS)[number];
export const isPetId = (x: unknown): x is PetId => (PET_IDS as readonly unknown[]).includes(x);

/** Arcade games in the lounge (`core/src/games/`); scores are refereed and kept by the relay. */
export const GAME_IDS = ['cable', 'bugs', 'breaker', 'drone', 'merge', 'tower'] as const;
export type GameId = (typeof GAME_IDS)[number];
export const isGameId = (x: unknown): x is GameId => (GAME_IDS as readonly unknown[]).includes(x);
/** Highest score a board row may hold (larger ones are dropped). */
export const GAME_SCORE_MAX = 99_999_999;
/** Arcade cabinet furniture type → its game (`ARCADE_CABLE` → cable); else null. */
export function arcadeGameOf(type: string): GameId | null {
  const id = type.startsWith('ARCADE_') ? type.slice('ARCADE_'.length).toLowerCase() : '';
  return isGameId(id) ? id : null;
}
export const ACTS = [
  'idle',
  'edit',
  'read',
  'search',
  'find',
  'web',
  'fetch',
  'mcp',
  'run',
  'delegate',
  'ask',
  'image',
  'tool',
] as const;
/** What an agent is doing; each viewer renders it in their own language. */
export type Act = (typeof ACTS)[number];
export type Lang = 'ko' | 'en';
export type Provider = 'claude' | 'codex';
export type ViewKind = 'main' | 'subagent' | 'shell';

export interface AgentView {
  /** unique within a peer. main=session id, subagent=`${parentId}/sub/${name}`, shell=`${parentId}/sh/${shellId}` */
  id: string;
  provider: Provider;
  kind: ViewKind;
  /** #n for main, 0 for children */
  num: number;
  /** children only */
  parentId?: string;
  room: Room;
  /** waiting for approval/input */
  permission: boolean;
  act: Act;
  /** what the act is applied to (file, pattern, command…), <=120 chars, '' if none */
  target: string;
  /** <=200 chars, '' if none */
  reason: string;
  /** The owner hides its work: act/target/reason are blanked; room, kind and permission stay. */
  hidden?: true;
  /** Public-office presence (any path): target, reason and the work signals are left out;
   *  act, room and waiting stay. Older peers ignore it. */
  quiet?: true;
  /** 서버실 only: which work zone the command belongs to (absent = run; older peers). */
  zone?: ServerZone;
  /** Children only: talking with its parent right now (handed a task, reporting back, or a
   *  SendMessage to it); viewers show the two face to face. Older peers ignore it. */
  talk?: true;
  /** Seconds since the current act started, from the session's own line timestamps (not
   *  when it was read). A receiver ages it by its own clock. Absent when idle/hidden. */
  ageSec?: number;
  /** Task list progress (TodoWrite / update_plan): counts only, never the items. */
  todo?: AgentTodo;
  /** A tool result just failed; the sender sets it for FAIL_SHOW_MS only. */
  fail?: true;
  /** LOCAL ONLY (never on the brief/peer path): the turn stopped on an API/provider error. */
  halted?: true;
  /** Lines added / removed by this session's edits so far (counts only). */
  diff?: AgentDiff;
  /** LOCAL ONLY (never on the brief/peer path): CPU % (100 = every core of the machine, over the last check;
   *  absent on the first one) and resident bytes of a Claude or Codex main session's process tree. */
  proc?: { cpu?: number; mem: number };
  /** Context window use (LAN peers since 1.0.65; the relay never carries views). */
  ctx?: { used: number; window: number };
  /** The session's title (≤ VIEW_TITLE_MAX code points) for the bubble header; LAN peers since
   *  1.0.65 (their target/reason, i.e. the work itself, still stay home). */
  title?: string;
  /** Token usage. LAN peers since 1.0.65 get tokens/rate/model/sum only (`parseView`). */
  usage?: AgentUsage;
  /** The seat this agent's own PC sat it in (its layout seat uid), shared on the LAN so every
   *  viewer seats it there too (when free; the smaller peer id wins a clash). */
  seat?: string;
  /** Token usage as two small tiers, shared with peers (public and team offices): the
   *  character's size and its burn effect. Absent = 0/0. Older peers ignore it. */
  heat?: AgentHeat;
}
export interface AgentHeat {
  size: 0 | 1 | 2; // billable total: none / HEAT_SIZE_TOKENS[0] / [1]
  burn: 0 | 1 | 2 | 3; // billable per minute: none / blue / gold / red (HEAT_BURN_RATES)
}
/** A session's billable tokens at which its character grows 1.5x / 2x. */
export const HEAT_SIZE_TOKENS = [300_000, 1_000_000] as const;
/** Billable tokens per minute at which the blue, gold and red burn effects start. */
export const HEAT_BURN_RATES = [15_000, 40_000, 75_000] as const;

export function heatOf(tokens: number, rate: number): AgentHeat {
  const size = tokens >= HEAT_SIZE_TOKENS[1] ? 2 : tokens >= HEAT_SIZE_TOKENS[0] ? 1 : 0;
  const burn =
    rate >= HEAT_BURN_RATES[2]
      ? 3
      : rate >= HEAT_BURN_RATES[1]
        ? 2
        : rate >= HEAT_BURN_RATES[0]
          ? 1
          : 0;
  return { size, burn };
}
export interface AgentUsage {
  tokens: number; // this file's billable total
  rate: number; // billable per minute, last USAGE_RATE_WINDOW_MS
  model?: string; // last assistant model id
  sum?: number; // main only, when it has children: own + all children billable
  big?: { n: number; last: number }; // count of results >= threshold so far, size of the last
  cache?: number; // Claude: seconds until the prompt cache expires (absent = expired/unknown)
}
export interface AgentDiff {
  add: number;
  del: number;
}
export const DIFF_MAX = 10_000_000;
/** Results flagged as errors that are not the tool failing: the user said no, a hook or the
 *  sandbox refused it. */
const NOT_A_FAILURE =
  /^(?:The user doesn't want to proceed|Permission to use |\S+ hook error:)|Refusing to run it/;
/** Probes that exit 1 for "not found / different", not for breaking. */
const PROBES = new Set([
  'grep',
  'egrep',
  'fgrep',
  'zgrep',
  'rg',
  'ag',
  'diff',
  'cmp',
  'test',
  '[',
  'command',
  'which',
  'type',
  'pgrep',
]);

/** The exit code in a shell result: Claude's "Exit code N" lead, Codex's `"exit_code":N`. */
export function exitCodeOf(text: string): number | undefined {
  const m = /^Exit code (\d+)/.exec(text) ?? /"exit_code"\s*:\s*(-?\d+)/.exec(text);
  return m ? Number(m[1]) : undefined;
}

/** First program of a shell command, past `cd …&&` and `VAR=x` prefixes (basename). */
export function firstProgram(cmd: string): string {
  let rest = cmd.trim();
  // `VAR=x` assignments and `cd dir &&` / `cd dir;` steps, in any order
  for (let prev = ''; prev !== rest;) {
    prev = rest;
    rest = rest.replace(/^\w+=\S*\s+/, '').replace(/^cd\s+[^;&|]+(?:&&|;)\s*/, '');
  }
  const tok = rest.split(/\s+/)[0] ?? '';
  return (
    tok
      .replace(/^["'(]+/, '')
      .split(/[\\/]/)
      .pop() ?? ''
  );
}

/** Whether an error-flagged result (Claude is_error, or a non-zero exit) is a real failure. */
export function isFailure(text: string, command = ''): boolean {
  if (NOT_A_FAILURE.test(text)) return false;
  const code = exitCodeOf(text);
  if (code === 0) return false;
  const prog = firstProgram(command);
  if (code === 1 && (PROBES.has(prog) || /^git\s+(?:diff|grep)\b/.test(command.trim())))
    return false;
  return true;
}

export interface AgentTodo {
  done: number;
  total: number;
}
/** Bounds of the optional AgentView fields (larger values are dropped on receive). */
export const AGE_MAX_SEC = 7 * 24 * 3600;
export const TODO_MAX = 999;
export interface PeerInfo {
  id: string;
  /** OS login account name: fixed, always shown. */
  account: string;
  /** Optional, '' = none. */
  nickname: string;
  /** When this nickname was set (ms epoch): the earlier one keeps a clashing nickname. Absent = unknown (loses). */
  nickSince?: number;
  palette: number;
  hueShift: number;
  /** Pet character instead of the `palette` human; absent = human. Unknown ids are dropped. */
  pet?: PetId;
  /** Avatar name tag colours; absent = the default tag. */
  tagColors?: TagColors;
  /** Status message tag colours; absent = the default tag. */
  statusColors?: StatusColors;
  /** App version (`1.0.45`); absent = a peer ≤ 1.0.44 or a malformed value. */
  ver?: string;
  /** Wardrobe look (≥ 1.0.64); absent = the palette character. Older peers ignore it. */
  outfit?: Outfit;
}

/** Wardrobe slots an outfit names a part for (the underwear follows the body). */
export const OUTFIT_SLOTS = [
  'hair',
  'beard',
  'top',
  'jacket',
  'pants',
  'shoes',
  'full',
  'hat',
  'necklace',
  'lanyard',
  'earrings',
  'shades',
  'hairshades',
  'watch',
] as const;
export type OutfitSlot = (typeof OUTFIT_SLOTS)[number];
/** Colour keys an outfit may set: the body's, the eyes' and an outfit's tie, then every slot. */
export const OUTFIT_COLOR_KEYS = ['skin', 'eyes', 'lashes', 'tie', ...OUTFIT_SLOTS] as const;
export type OutfitColorKey = (typeof OUTFIT_COLOR_KEYS)[number];

/** A person's wardrobe look: part ids and colours only (what they mean is the webview's). */
export interface Outfit {
  body: string;
  eyes?: string;
  parts?: Partial<Record<OutfitSlot, string>>;
  colors?: Partial<Record<OutfitColorKey, string>>;
}

const OUTFIT_ID = /^[a-z0-9_-]{1,32}$/;

/** Untrusted outfit → a fresh, valid one (unknown slots/keys and bad values dropped), else undefined. */
export function parseOutfit(raw: unknown): Outfit | undefined {
  if (!isObj(raw) || typeof raw.body !== 'string' || !OUTFIT_ID.test(raw.body)) return undefined;
  const out: Outfit = { body: raw.body };
  if (typeof raw.eyes === 'string' && OUTFIT_ID.test(raw.eyes)) out.eyes = raw.eyes;
  if (isObj(raw.parts)) {
    const parts: Outfit['parts'] = {};
    for (const k of OUTFIT_SLOTS) {
      const v = raw.parts[k];
      if (typeof v === 'string' && OUTFIT_ID.test(v)) parts[k] = v;
    }
    if (Object.keys(parts).length) out.parts = parts;
  }
  if (isObj(raw.colors)) {
    const colors: Outfit['colors'] = {};
    for (const k of OUTFIT_COLOR_KEYS) {
      const v = raw.colors[k];
      if (typeof v === 'string' && HEX_COLOR.test(v)) colors[k] = v.toLowerCase();
    }
    if (Object.keys(colors).length) out.colors = colors;
  }
  return out;
}

/** A semver-like app version as sent in PeerInfo.ver. */
export const VERSION_PATTERN = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.-]{1,20})?$/;

/** A person's avatar name tag colours (`#RRGGBB`, upper case), chosen in the profile. */
export interface TagColors {
  bg: string;
  fg: string;
}

const HEX_COLOR = /^#[0-9A-F]{6}$/i;

/** A person's status message tag colours (`#RRGGBB`, upper case), chosen in the profile. */
export interface StatusColors {
  bg: string;
  fg: string;
  border: string;
}

/** Untrusted status tag colours → all three valid hex colours (upper-cased), else undefined. */
export function parseStatusColors(raw: unknown): StatusColors | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { bg, fg, border } = raw as Record<string, unknown>;
  const ok = (c: unknown): c is string => typeof c === 'string' && HEX_COLOR.test(c);
  return ok(bg) && ok(fg) && ok(border)
    ? { bg: bg.toUpperCase(), fg: fg.toUpperCase(), border: border.toUpperCase() }
    : undefined;
}

/** Untrusted tag colours → both valid hex colours (upper-cased), else undefined. */
export function parseTagColors(raw: unknown): TagColors | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { bg, fg } = raw as Record<string, unknown>;
  return typeof bg === 'string' &&
    typeof fg === 'string' &&
    HEX_COLOR.test(bg) &&
    HEX_COLOR.test(fg)
    ? { bg: bg.toUpperCase(), fg: fg.toUpperCase() }
    : undefined;
}
/** This PC's chat bubble (shown above its avatar), in every presence of its channel until replaced or deleted. */
export interface PeerChat {
  /** Random CHAT_ID_LENGTH chars; a new id = a new bubble. */
  id: string;
  /** Sanitised (cleanChatText), 1..CHAT_MAX_CHARS code points. */
  text: string;
  /** Sender's send time (ms epoch). */
  ts: number;
}
/** Which way an avatar faces. */
export const AVATAR_DIRS = ['down', 'up', 'left', 'right'] as const;
export type AvatarDir = (typeof AVATAR_DIRS)[number];
/** A person's avatar: a tile of the sender's own layout (integers, 0..MAX_LAYOUT_COLS-1 / ROWS-1) and facing. */
export interface AvatarPos {
  col: number;
  row: number;
  dir: AvatarDir;
}
export interface PeerPacket {
  v: 1;
  peer: PeerInfo;
  views: AgentView[];
  /** Absent = not chatting. Older peers ignore it. */
  chat?: PeerChat;
  /** Where this PC's avatar stands; absent = not placed yet (receivers pick a spot). */
  avatar?: AvatarPos;
  /** Which shared layout of this channel the PC has (≥ 1.0.14; absent = an older PC). */
  layout?: LayoutRev;
  /** Over the relay: the sender is in personal mode (listed in that area). Older PCs ignore it. */
  personal?: true;
}

/**
 * A shared (public/team) office layout version. The newest wins everywhere: higher
 * `rev`, then the larger `by` (author peer id). rev 0 = the bundled default (by '', h '').
 * `h` = the first LAYOUT_HASH_HEX hex chars of SHA-256 of the layout JSON a PC sends.
 */
export interface LayoutRev {
  rev: number;
  by: string;
  h: string;
}
export const LAYOUT_HASH_HEX = 16;
export const DEFAULT_LAYOUT_REV: LayoutRev = { rev: 0, by: '', h: '' };
const LAYOUT_HASH = new RegExp(`^[0-9a-f]{${String(LAYOUT_HASH_HEX)}}$`);

/** a is newer than b. */
export const newerLayout = (a: LayoutRev, b: LayoutRev): boolean =>
  a.rev !== b.rev ? a.rev > b.rev : a.by > b.by;

/** Untrusted layout version → a fresh LayoutRev, else null. */
export function parseLayoutRev(raw: unknown): LayoutRev | null {
  if (!isObj(raw)) return null;
  const { rev, by, h } = raw;
  if (!Number.isSafeInteger(rev) || (rev as number) < 0) return null;
  if (rev === 0) return by === '' && h === '' ? { ...DEFAULT_LAYOUT_REV } : null;
  if (typeof by !== 'string' || by.length < 1 || by.length > MAX_PEER_ID) return null;
  if (typeof h !== 'string' || !LAYOUT_HASH.test(h)) return null;
  return { rev: rev as number, by, h };
}
/** key=`${peer.id}:${id}` */
export interface OfficeAgent extends AgentView {
  key: string;
  parentKey?: string;
  peer: PeerInfo;
}

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const HOSTNAME = /^[a-zA-Z0-9.-]{1,253}$/;

/** A manual peer address: plain IPv4 or hostname (no scheme, port or IPv6). Server and profile form share it. */
export function isValidManualPeer(s: string): boolean {
  return IPV4.test(s) ? s.split('.').every((n) => Number(n) <= 255) : HOSTNAME.test(s);
}

/** Nickname identity for the uniqueness rule: NFC, trimmed, inner whitespace
 *  collapsed, case-insensitive. '' = unset (exempt from the rule). */
export const nicknameKey = (s: string): string =>
  s.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

/** The label everywhere a PC is named: the fixed account, then the optional
 *  nickname (left out when it just repeats the account). */
export const peerLabel = (p: { account: string; nickname: string }): string =>
  p.nickname && nicknameKey(p.nickname) !== nicknameKey(p.account)
    ? `${p.account} (${p.nickname})`
    : p.account;

export const MAX_ACCOUNT = 32;
/** Length of the peer-id prefix shown to tell same-looking PCs apart (and as a 0.3.x account stand-in). */
export const SHORT_PEER_ID = 4;

const CONTROL_OR_FORMAT = /\p{C}/u;

/** At most `max` code points (never splits a surrogate pair). */
export const takeCodePoints = (s: string, max: number): string =>
  Array.from(s).slice(0, max).join('');

/** A displayable account name (trimmed, 1..MAX_ACCOUNT code points, no control/bidi/format chars), else null. */
export function cleanAccount(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const s = x.trim();
  const n = Array.from(s).length;
  return n >= 1 && n <= MAX_ACCOUNT && !CONTROL_OR_FORMAT.test(s) ? s : null;
}

/** A received session title made displayable (as chat text), ≤ VIEW_TITLE_MAX code points. */
export function cleanTitle(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const s = takeCodePoints(
    x
      .slice(0, 4 * VIEW_TITLE_MAX)
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\p{C}/gu, '')
      .replace(/\s+/g, ' ')
      .trim(),
    VIEW_TITLE_MAX,
  ).trim();
  return s || null;
}

/** A received nickname made displayable: control/bidi/format chars removed, trimmed. */
export const cleanNickname = (s: string): string => s.replace(/\p{C}/gu, '').trim();

// ── Chat ──
export const CHAT_MAX_CHARS = 100;
/** One message per this interval (webview and server). */
export const CHAT_MIN_INTERVAL_MS = 2_000;
export const CHAT_ID_LENGTH = 8;
const CHAT_ID = /^[0-9a-z]{8}$/i;
/** Raw input looked at before sanitising (bounds the work on hostile input). */
const CHAT_RAW_MAX = 4 * CHAT_MAX_CHARS;

/** Chat text made displayable: line breaks/tabs → space, other control/bidi/format
 *  chars removed, whitespace collapsed, trimmed, ≤ CHAT_MAX_CHARS code points; '' → null. */
export function cleanChatText(x: unknown): string | null {
  if (typeof x !== 'string') return null;
  const s = takeCodePoints(
    x
      .slice(0, CHAT_RAW_MAX)
      .replace(/\p{Cc}/gu, ' ')
      .replace(/\p{C}/gu, '')
      .replace(/\s+/g, ' ')
      .trim(),
    CHAT_MAX_CHARS,
  ).trim();
  return s === '' ? null : s;
}

/** Untrusted chat → a fresh PeerChat, else null. Pre-avatar senders' `col`/`row` are ignored. */
export function parseChat(raw: unknown): PeerChat | null {
  if (!isObj(raw)) return null;
  const text = cleanChatText(raw.text);
  const { id, ts } = raw;
  if (typeof id !== 'string' || !CHAT_ID.test(id) || text === null) return null;
  if (typeof ts !== 'number' || !Number.isSafeInteger(ts) || ts < 0) return null;
  return { id, text, ts };
}

export const isAvatarDir = (x: unknown): x is AvatarDir =>
  (AVATAR_DIRS as readonly unknown[]).includes(x);

/**
 * Untrusted avatar → a fresh AvatarPos, else null. `strict` (this PC's own
 * `moveAvatar`): integer tiles within the grid limits. Otherwise (peers, saved
 * file): finite numbers rounded and clamped into the grid limits.
 */
export function parseAvatar(raw: unknown, strict = false): AvatarPos | null {
  if (!isObj(raw) || !isAvatarDir(raw.dir)) return null;
  const tile = (x: unknown, max: number): number | null =>
    strict
      ? int(x, 0, max)
      : typeof x === 'number' && Number.isFinite(x)
        ? Math.min(Math.max(Math.round(x), 0), max)
        : null;
  const col = tile(raw.col, MAX_LAYOUT_COLS - 1);
  const row = tile(raw.row, MAX_LAYOUT_ROWS - 1);
  return col === null || row === null ? null : { col, row, dir: raw.dir };
}

/** The office everyone on the LAN shares; any other view is a team office tag. */
export const PUBLIC_VIEW = 'public';
/** This PC alone, offline: no datagram in or out, the small personal layout. Never a team tag (11 chars). */
export const PERSONAL_VIEW = 'personal';
export const LAN_UDP_PORT = 47800;
export const LAN_HTTP_PORT = 47801;
export const MAX_PACKET_BYTES = 60_000;
const MAX_VIEWS = 50;
const MAX_PEER_ID = 64;
const MAX_NICKNAME = 20;
const MAX_ID = 200;
const MAX_TARGET = 120;
/** A view's session title, in code points (server VIEW_TITLE_MAX). */
export const VIEW_TITLE_MAX = 60;
const MAX_MODEL = 64;
const MODEL_ID = /^[\w.:/@[\]-]+$/;
/** A layout seat uid (chair uid, `:n` for more seats): agentSeats and AgentView.seat. */
export const SEAT_ID = /^[\w.:-]{1,64}$/;
const TOKENS_MAX = 1e13;
const MAX_REASON = 200;

const ROOMS = new Set<string>(ROOM_ORDER);
const PROVIDERS = new Set<string>(['claude', 'codex']);
const KINDS = new Set<string>(['main', 'subagent', 'shell']);
const ACT_SET = new Set<string>(ACTS);

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const str = (x: unknown, max: number): string | null =>
  typeof x === 'string' ? x.slice(0, max) : null;
const int = (x: unknown, min: number, max: number): number | null =>
  typeof x === 'number' && Number.isInteger(x) && x >= min && x <= max ? x : null;

function parseView(raw: unknown): AgentView | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, MAX_ID);
  const num = int(raw.num, 0, 1_000_000);
  const target = str(raw.target, MAX_TARGET);
  const reason = str(raw.reason, MAX_REASON);
  if (id === null || num === null || target === null || reason === null) return null;
  if (!PROVIDERS.has(raw.provider as string) || !KINDS.has(raw.kind as string)) return null;
  if (!ROOMS.has(raw.room as string) || typeof raw.permission !== 'boolean') return null;
  if (!ACT_SET.has(raw.act as string)) return null;
  const view: AgentView = {
    id,
    provider: raw.provider as Provider,
    kind: raw.kind as ViewKind,
    num,
    room: raw.room as Room,
    permission: raw.permission,
    act: raw.act as Act,
    target,
    reason,
  };
  if (raw.hidden === true) view.hidden = true;
  if (raw.quiet === true) view.quiet = true;
  if (raw.talk === true) view.talk = true;
  if (view.room === 'server' && ZONE_SET.has(raw.zone as string))
    view.zone = raw.zone as ServerZone;
  // Optional fields: a bad one is dropped alone, the view stays.
  const age = int(raw.ageSec, 0, AGE_MAX_SEC);
  if (age !== null) view.ageSec = age;
  if (isObj(raw.todo)) {
    const done = int(raw.todo.done, 0, TODO_MAX);
    const total = int(raw.todo.total, 1, TODO_MAX);
    if (done !== null && total !== null && done <= total) view.todo = { done, total };
  }
  if (raw.fail === true) view.fail = true;
  if (isObj(raw.diff)) {
    const add = int(raw.diff.add, 0, DIFF_MAX);
    const del = int(raw.diff.del, 0, DIFF_MAX);
    if (add !== null && del !== null && add + del > 0) view.diff = { add, del };
  }
  if (isObj(raw.heat)) {
    const size = int(raw.heat.size, 0, 2);
    const burn = int(raw.heat.burn, 0, 3);
    if (size !== null && burn !== null && size + burn > 0) view.heat = { size, burn } as AgentHeat;
  }
  const title = cleanTitle(raw.title);
  if (title) view.title = title;
  if (isObj(raw.usage)) {
    const tokens = int(raw.usage.tokens, 0, TOKENS_MAX);
    const rate =
      typeof raw.usage.rate === 'number' && raw.usage.rate >= 0 && raw.usage.rate <= TOKENS_MAX
        ? raw.usage.rate
        : null;
    if (tokens !== null && rate !== null) {
      const u: AgentUsage = { tokens, rate };
      const model = str(raw.usage.model, MAX_MODEL);
      if (model && MODEL_ID.test(model)) u.model = model;
      const sum = int(raw.usage.sum, 0, TOKENS_MAX);
      if (sum !== null) u.sum = sum;
      view.usage = u;
    }
  }
  if (isObj(raw.ctx)) {
    const window = int(raw.ctx.window, 1, TOKENS_MAX);
    const used = int(raw.ctx.used, 0, TOKENS_MAX);
    if (window !== null && used !== null) view.ctx = { used, window };
  }
  if (typeof raw.seat === 'string' && SEAT_ID.test(raw.seat)) view.seat = raw.seat;
  if (raw.parentId !== undefined) {
    const parentId = str(raw.parentId, MAX_ID);
    if (parentId === null) return null;
    if (view.kind !== 'main') view.parentId = parentId;
  }
  return view;
}

/** Untrusted peer info (a presence's `peer`, a card's `peer`) → fresh PeerInfo, else null. */
export function parsePeerInfo(raw: unknown): PeerInfo | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id, Infinity);
  const rawNickname = str(raw.nickname, MAX_NICKNAME);
  const palette = int(raw.palette, 0, 5);
  const hueShift = int(raw.hueShift, 0, 360);
  if (!id || id.length > MAX_PEER_ID || rawNickname === null) return null;
  if (palette === null || hueShift === null) return null;
  let nickname = cleanNickname(rawNickname);
  let account = cleanAccount(raw.account);
  if (account === null) {
    // 0.3.x peers send no account: their nickname (or short id) stands in, shown once.
    account = cleanAccount(nickname) ?? id.slice(0, SHORT_PEER_ID);
    nickname = '';
  }
  const peer: PeerInfo = { id, account, nickname, palette, hueShift };
  if (isPetId(raw.pet)) peer.pet = raw.pet;
  const tagColors = parseTagColors(raw.tagColors);
  if (tagColors) peer.tagColors = tagColors;
  const statusColors = parseStatusColors(raw.statusColors);
  if (statusColors) peer.statusColors = statusColors;
  const outfit = parseOutfit(raw.outfit);
  if (outfit) peer.outfit = outfit;
  const since = raw.nickSince;
  if (typeof since === 'number' && Number.isSafeInteger(since) && since >= 0) {
    peer.nickSince = since;
  }
  if (typeof raw.ver === 'string' && VERSION_PATTERN.test(raw.ver)) peer.ver = raw.ver;
  return peer;
}

/** Parse untrusted UDP text. Never throws; returns a freshly built object or null. */
export function parsePeerPacket(text: string): PeerPacket | null {
  if (typeof text !== 'string' || text.length > MAX_PACKET_BYTES) return null;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isObj(raw) || raw.v !== 1 || !isObj(raw.peer) || !Array.isArray(raw.views)) return null;
    const peer = parsePeerInfo(raw.peer);
    if (!peer) return null;
    const views: AgentView[] = [];
    for (const r of raw.views.slice(0, MAX_VIEWS)) {
      const v = parseView(r);
      if (!v) return null;
      views.push(v);
    }
    const chat = parseChat(raw.chat);
    const avatar = parseAvatar(raw.avatar);
    const layout = parseLayoutRev(raw.layout);
    return {
      v: 1,
      peer,
      views,
      ...(chat && { chat }),
      ...(avatar && { avatar }),
      ...(layout && { layout }),
      ...(raw.personal === true && { personal: true as const }),
    };
  } catch {
    return null;
  }
}

/** A user line someone typed: not an injected tag (`<task-notification>`, `<command-…>`,
 *  `<system-reminder>` …), an interrupt marker, a caveat or an AGENTS.md dump. */
export const isPrompt = (text: string): boolean => {
  const t = text.trim();
  return !!t && !/^(<|\[Request interrupted|Caveat:|# AGENTS\.md)/.test(t);
};
