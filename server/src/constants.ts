/** Valid explicit TCP port range for --port. */
export const MIN_PORT = 1;
export const MAX_PORT = 65_535;

/** Account name when neither the OS login nor the hostname is usable. */
export const ACCOUNT_FALLBACK = 'PC';

/** Default HTTP bind address: the UI is served to this PC's browser only. */
export const LAN_HTTP_HOST = '127.0.0.1';

/** Host-header names a privileged (loopback) browser may use. See httpServer.isLoopback. */
export const LOOPBACK_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'] as const;
/** Remote addresses that count as this machine. */
export const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', '::ffff:127.0.0.1'] as const;

/** /ws close code for any connection that is not isLoopback (another PC, a
 *  foreign Host or Origin). WebSocket connects bypass CORS, so this also rejects
 *  drive-by web pages. */
export const WS_CLOSE_FORBIDDEN = 4003;

// ── Layout/Config Persistence ──────────────────────────────
/** Data directory under the user's home (layout.json, config.json). */
export const LAYOUT_FILE_DIR = '.pixel-office';
export const LAYOUT_FILE_NAME = 'layout.json';
/** Personal mode's own layout (editing one office never changes the other). */
export const PERSONAL_LAYOUT_FILE_NAME = 'layout-personal.json';
/** Shared (public + team) office layouts, synced with peers: { channels: { [view]: {rev, by, layout} } }. */
export const SHARED_LAYOUT_FILE_NAME = 'layout-shared.json';
/** Bundled personal default (scripts/generate-lan-layout.mjs --personal). */
export const PERSONAL_DEFAULT_LAYOUT_FILE = 'default-layout-personal.json';
export const LAYOUT_REVISION_KEY = 'layoutRevision';
export const CONFIG_FILE_NAME = 'config.json';

// ── LAN session state ──────────────────────────────────────
/** A room change must hold this long before the agent moves. */
export const ROOM_DEBOUNCE_MS = 3_000;
/** Non-exempt tool pending this long with no new line => waiting for approval. */
export const PERMISSION_DELAY_MS = 7_000;
/** Text-only turn with no tool pending this long => idle. */
export const TEXT_IDLE_DELAY_MS = 5_000;

// ── LAN transcript scanner ─────────────────────────────────
/** Main session hidden once its transcript is unchanged this long. */
export const SESSION_TTL_MS = 30 * 60_000;
/** Subagent transcript unchanged this long => removed. */
export const CHILD_IDLE_TTL_MS = 120_000;
/** Subagent hidden this long after its turn ended. */
export const CHILD_ENDED_HIDE_MS = 10_000;
/** A subagent talks with its parent this long (task handed over, result reported, SendMessage).
 *  Shorter than CHILD_ENDED_HIDE_MS, so a finished child still shows while it reports. */
export const TALK_MS = 5_000;
/** A failed tool result shows on the agent (AgentView.fail) this long. */
export const FAIL_SHOW_MS = 8_000;
/** Claude transcripts don't say the context window: 200k, or the 1M one once more is in use. */
export const CLAUDE_CONTEXT_WINDOW = 200_000;
export const CLAUDE_CONTEXT_WINDOW_LARGE = 1_000_000;
/** A transcript line stamped further ahead than this (a skewed clock) counts as read now. */
export const LINE_CLOCK_SLACK_MS = 60_000;
/** A SendMessage whose recipient's transcript isn't tracked yet waits this long for it (discover cycle). */
export const TALK_PENDING_MS = 15_000;
/** Bytes replayed from the end of a newly found transcript. */
export const TAIL_BYTES = 64 * 1024;
/** A restart looks this far back before the tail for background shells still running. */
export const SHELL_SCAN_BYTES = 32 * 1024 * 1024;
/** How far before the tail a Claude transcript is searched for its last permissionMode (a long
 *  autonomous turn writes none for MBs; without it every long command looks like a prompt). */
export const PERMISSION_MODE_SCAN_BYTES = 16 * 1024 * 1024;
/** Max bytes read to find a Codex rollout's first (session_meta) line. */
export const CODEX_META_MAX_BYTES = 256 * 1024;
export const DISCOVER_INTERVAL_MS = 10_000;
export const POLL_INTERVAL_MS = 1_000;
export const WSL_LIST_TIMEOUT_MS = 3_000;
/** Claude's live-session registry: `<CLAUDE_CONFIG_DIR>/sessions/<pid>.json` (sibling of `projects`). */
export const CLAUDE_SESSIONS_DIR_NAME = 'sessions';
/** One `wsl.exe` per running distro per discover cycle checks the registry pids in that distro. */
export const WSL_PROC_TIMEOUT_MS = 3_000;
/** Most output the process-tree dump (one stat line per process) may give: ~16k processes. */
export const PROC_TREE_MAX_BYTES = 8 * 1024 * 1024;
/** The usage panel's program list: a new reading this long after the last one ended. */
export const PROGRAMS_INTERVAL_MS = 15_000;
export const PROGRAMS_TIMEOUT_MS = 15_000;
/** An older list (the panel was closed, readings fail) is not shown any more. */
export const PROGRAMS_STALE_MS = 60_000;
/** Programs sent per ranking (CPU, memory). */
export const PROGRAMS_MAX = 50;
/** A Codex session whose turn ended (task_complete / turn_aborted) leaves after this since its last line. */
export const CODEX_ENDED_TTL_MS = 10 * 60_000;
/** A Codex shell nobody polled for this long leaves: Codex records an exit only when the model
 *  polls the process again (write_stdin), so an unpolled one would otherwise run forever. */
export const CODEX_SHELL_IDLE_MS = 3 * 60_000;
/** A burn tier (AgentView.heat.burn) stays this long after the rate drops below it, so a rate
 *  hovering at a threshold neither flickers nor sends a presence change every second. */
export const HEAT_BURN_HOLD_MS = 30_000;

// ── LAN office wiring ──────────────────────────────────────
/** `GET /api/ping` answer that marks a running Pixel Office (single-instance check). */
export const PING_APP = 'pixel-office';
export const PING_TIMEOUT_MS = 1_000;
/** officeSnapshot push interval per WebSocket. */
export const SNAPSHOT_INTERVAL_MS = 1_000;
/** `POST /api/quit`: delay before exit so the reply reaches the caller. */
export const QUIT_DELAY_MS = 100;
/** On stop, how long pages get to take the quit close frame (4010) before their sockets are cut.
 *  A restart cuts at once: a tab the browser froze in the background, or a phone out of reach,
 *  never answers a close frame, and ws waits 30 s for each before the port is free. */
export const QUIT_SOCKET_GRACE_MS = 1000;
export const SOCKET_DROP_POLL_MS = 50;
/** `--open` at start: wait this long for a "server is off" page's health poll (webview polls every 1 s) before opening a window. */
export const OPEN_WAIT_MS = 1_500;

// ── Updates (GitHub Releases) ──────────────────────────────
/** First automatic update check, this long after the server listens; then every UPDATE_RECHECK_MS. */
export const UPDATE_FIRST_CHECK_MS = 300;
export const UPDATE_RECHECK_MS = 6 * 60 * 60_000;
export const UPDATE_API_TIMEOUT_MS = 15_000;
export const UPDATE_DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
/** After an installer launch, further installUpdate requests are ignored this long (UAC cancel can retry after). */
export const INSTALL_RELAUNCH_GUARD_MS = 60_000;
/** Downloaded installers, under the data directory. */
export const UPDATES_DIR_NAME = 'updates';
/** In UPDATES_DIR_NAME: written on [Update], read (and deleted) by the next start — whether to open a window. */
export const REOPEN_MARKER_NAME = 'reopen';
/** An older marker is stale (the update never ran): ignored. */
export const REOPEN_MARKER_TTL_MS = 30 * 60_000;
/** `PIXEL_OFFICE_NO_PEERS=1`: no UDP peers (tests must never broadcast on the real LAN). */
export const NO_PEERS_ENV = 'PIXEL_OFFICE_NO_PEERS';
/** Test only: two instances on one host. `PIXEL_OFFICE_UDP_PORT=47810` binds that UDP port and
 *  `PIXEL_OFFICE_UDP_TARGETS=127.0.0.1:47811` replaces broadcast + manual peers ("host:port", comma-separated). */
export const UDP_PORT_ENV = 'PIXEL_OFFICE_UDP_PORT';
export const UDP_TARGETS_ENV = 'PIXEL_OFFICE_UDP_TARGETS';
/** Opt in to prereleases (rc testing): `PIXEL_OFFICE_ALLOW_PRERELEASE=1`. */
export const ALLOW_PRERELEASE_ENV = 'PIXEL_OFFICE_ALLOW_PRERELEASE';

// ── Silent app updates (~/.pixel-office/app/<version>/ = a release's dist/) ──
/** Tests only: releases API URL on 127.0.0.1/localhost; downloads then come from that origin. */
export const UPDATE_API_ENV = 'PIXEL_OFFICE_UPDATE_API';
/** Dev/tests: restart into a staged update on Linux too (default there: next start). */
export const UPDATE_RESPAWN_ENV = 'PIXEL_OFFICE_UPDATE_RESPAWN';
export const APP_DIR_NAME = 'app';
/** In APP_DIR_NAME: `bad-<version>` = failed to start once, never booted again. */
export const APP_BAD_PREFIX = 'bad-';
/** Inside each bundle: {version, node} (node = the exact runtime it was built for). */
export const APP_MANIFEST_NAME = 'app.json';
/** Newest versions kept in APP_DIR_NAME (the running one is never removed). */
export const APP_KEEP_VERSIONS = 2;
export const APP_BUNDLE_MAX_BYTES = 100 * 1024 * 1024;
export const APP_BUNDLE_MAX_UNPACKED_BYTES = 400 * 1024 * 1024;
/** An updated bundle not listening this long after boot gets a strike (generous: AV scans at login). */
export const APP_BOOT_TIMEOUT_MS = 180_000;
/** In APP_DIR_NAME: `strikes-<version>` = failures the bundle itself caused since it last proved healthy. */
export const APP_STRIKES_PREFIX = 'strikes-';
/** This many strikes in a row → `bad-<version>`. */
export const APP_MAX_STRIKES = 2;
/** Running this long after listening without a crash proves a version healthy (strikes cleared). */
export const APP_HEALTHY_MS = 3 * 60_000;
/** A failed stage (download, checksum, rename…) of a version is not retried for this long. */
export const UPDATE_STAGE_BACKOFF_MS = 24 * 60 * 60_000;
/** Renaming the unpacked bundle into place: tries (Windows AV may hold a handle) and the delay between. */
export const APP_RENAME_TRIES = 5;
export const APP_RENAME_RETRY_MS = 500;
/** Exit code of a restart into an update / a failed boot: non-zero so launchd's KeepAlive respawns us. */
export const UPDATE_RESTART_EXIT_CODE = 75;
/** launchd sets XPC_SERVICE_NAME to the job label in the jobs it starts. */
export const MAC_AGENT_LABEL = 'com.pixeloffice.agent';

// ── Start at login (lan/autostart.ts) ──────────────────────
/** Installed Windows layout: `<install dir>\PixelOffice.exe` (scripts/package/launcher) next to node.exe. */
export const WIN_LAUNCHER_NAME = 'PixelOffice.exe';
/** The launcher of installs up to 1.0.3 (wscript + VBS), kept for those still on that installer. */
export const WIN_LEGACY_LAUNCHER_NAME = 'launch.vbs';
/** Per-user Startup folder under %APPDATA%, and the shortcut placed there. */
export const WIN_STARTUP_SUBDIR = ['Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'];
export const WIN_STARTUP_LINK_NAME = 'Pixel Office.lnk';
export const WIN_DEFAULT_SYSTEM_ROOT = 'C:\\Windows';
export const AUTOSTART_EXEC_TIMEOUT_MS = 15_000;
/** Installed macOS layout: the LaunchAgent template sits next to node in Contents/Resources. */
export const MAC_AGENT_PLIST_NAME = 'com.pixeloffice.agent.plist';
export const MAC_LAUNCH_AGENTS_SUBDIR = ['Library', 'LaunchAgents'];
/** Marker in the data dir: the user turned start-at-login off; a silent update must not undo it. */
export const AUTOSTART_OFF_MARKER = 'autostart-off';

// ── Tray icon (lan/tray.ts) ────────────────────────────────
/** `PIXEL_OFFICE_NO_TRAY=1`: no tray helper (tests, CI smoke runs). */
export const NO_TRAY_ENV = 'PIXEL_OFFICE_NO_TRAY';
/** Set for the helper by `--tray-check`: build the icon, print `ready`, exit. */
export const TRAY_SMOKE_ENV = 'PO_TRAY_SMOKE';
/** Windows tray helper (scripts/package/tray/PixelOfficeTray.cs), installed next to node.exe. */
export const WIN_TRAY_EXE_NAME = 'PixelOfficeTray.exe';
/** macOS: the icon the installer puts next to node. */
export const MAC_TRAY_ICON_NAME = 'AppIcon.icns';
export const MAC_OSASCRIPT = '/usr/bin/osascript';
/** `--tray-check`: a cold first start (AV scan, .NET JIT) can be slow. */
export const TRAY_CHECK_TIMEOUT_MS = 60_000;

// ── v2 wire crypto (lan/crypto.ts) ─────────────────────────
/** HKDF salts/infos: public-office pair keys and team-office keys. */
export const PUB_KEY_SALT = 'pixel-office/v2/pub';
export const TEAM_KEY_SALT = 'pixel-office/v2/team';
export const TEAM_KEY_INFO = 'key';
/** HMAC message whose first TEAM_TAG_BYTES identify a team on the wire. */
export const TEAM_TAG_INFO = 'tag';
export const TEAM_TAG_BYTES = 8;
export const KEY_BYTES = 32;
export const X25519_PUBLIC_KEY_BYTES = 32;
/** SPKI DER header that wraps a raw 32-byte X25519 public key. */
export const X25519_SPKI_PREFIX = '302a300506032b656e032100';
export const GCM_NONCE_BYTES = 12;
export const GCM_TAG_BYTES = 16;
/** Room (team office) secret: 13 random bytes (104 bits). */
export const INVITE_SECRET_BYTES = 13;

// ── v2 peer protocol / offices (lan/peerNet.ts, lan/profile.ts) ──
/** Every PeerNet datagram fits this on the wire: below 1472 (1500 MTU − IP/UDP) and
 *  typical VPN MTUs, so nothing relies on IP fragments (some networks drop them). */
export const MAX_DATAGRAM_BYTES = 1_200;
/** Deflated presence bytes per `pub`/`team` part (a pub with 64-char ids still fits MAX_DATAGRAM_BYTES). */
export const PRESENCE_PART_BYTES = 420;
/** Parts per presence; fitPacket trims trailing views until it fits (with room for seq/office). */
export const MAX_PRESENCE_PARTS = 48;
export const PRESENCE_MAX_COMPRESSED = MAX_PRESENCE_PARTS * PRESENCE_PART_BYTES - 512;
/** Presence JSON cap before deflate (the receiver inflates at most MAX_PACKET_BYTES). */
export const PRESENCE_MAX_JSON = 58_000;
/** A split presence must complete within this; otherwise the last complete one stays. */
export const PRESENCE_ASSEMBLY_MS = 2_000;
/** Split presences being assembled at once (one per channel + sender). */
export const MAX_PRESENCE_ASSEMBLIES = 256;
// Shared layouts (lan/peerNet.ts): a PC with a newer layout pushes it to lagging peers.
/** Deflated layout bytes per `pub`/`team` layout part (same budget as a presence part). */
export const LAYOUT_PART_BYTES = PRESENCE_PART_BYTES;
/** Parts per layout (~200 KB deflated; a 128×128 office is far less). */
export const MAX_LAYOUT_PARTS = 512;
/** Inflated layout JSON cap. */
export const MAX_LAYOUT_JSON = 8_000_000;
/** A lagging peer (or a team channel) gets the layout again at most this often. */
export const LAYOUT_PUSH_MS = 5_000;
/** An unfinished layout assembly is dropped after this (a later push starts over). */
export const LAYOUT_ASSEMBLY_MS = 30_000;
/** TOFU pins: peer id → public key (0600), oldest dropped past MAX_KNOWN_PEERS. */
export const KNOWN_PEERS_FILE_NAME = 'known-peers.json';
export const MAX_KNOWN_PEERS = 1_000;
/** New pins are written at most this often (a hello flood must not hammer the disk). */
export const PIN_SAVE_DELAY_MS = 1_000;
/** Watchers (PCs outside the public office) tracked at once; further new ids are ignored. */
export const MAX_HELLO_PEERS = 256;
/** People in one office per network, this PC included (user decision 1.0.75): the public
 *  office tracks at most this many − 1 other PCs heard over UDP (the relay never counts),
 *  a room's host admits no one past it. */
export const OFFICE_MAX_PEOPLE = 20;
/** A room's max people setting range (upper bound = OFFICE_MAX_PEOPLE). */
export const ROOM_MIN_PEOPLE = 2;
/** Kicked ids a room remembers (oldest dropped). */
export const ROOM_MAX_KICKED = 20;
/** A room member not heard this long is gone: the host drops it from the order, and a silent
 *  host is taken over by its successor (also counted from when the room came on screen). */
export const ROOM_HOST_GONE_MS = 30_000;
/** The oldest app version that keeps room state: only such members can become host. */
export const ROOM_STATE_MIN_VER = '1.0.80';
/** A room's access code, code points. */
export const MAX_ROOM_PASSWORD = 32;
/** The public office counts as full for this PC once, this long after it entered it, the
 *  LAN has more public PCs than it holds and none of them takes this PC's presence. */
export const PUBLIC_FULL_GRACE_MS = 10_000;
/** A join waits this long for the host's answer (asks re-sent every send tick). */
export const ROOM_JOIN_TIMEOUT_MS = 6_000;
/** The host answers one ask per requester at most this often, ROOM_ASKS_PER_SEC in all. */
export const ROOM_ASK_GAP_MS = 900;
export const ROOM_ASKS_PER_SEC = 10;
/** A room's host label on the wire, code points. */
export const MAX_ROOM_HOST = 48;
/** A received hello is answered with a unicast hello at most this often per peer (< PEER_TTL_MS). */
export const HELLO_REPLY_MS = 2_000;
/** Distinct once-only UDP warnings (ids/addresses come from the network); then logging stops. */
export const MAX_WARN_KEYS = 256;
/** Replay guard: last seq per (channel, sender) is remembered this long. */
export const SEQ_MEMORY_MS = 10 * 60_000;
export const MAX_OFFICES = 1;
export const MAX_OFFICE_NAME = 20;
/** Avatar moves: presence to peers (and snapshots of peers' moves to the UI) coalesce to ≤ 5 per second. */
export const AVATAR_SEND_DELAY_MS = 200;
/** Avatar moves are written to profile.json at most this often. */
export const AVATAR_SAVE_DELAY_MS = 2_000;

// ── App window (lan/appWindow.ts) ──────────────────────────
/** Chromium web app id length: first 16 bytes of the (double) SHA-256, as letters a-p. */
export const WEB_APP_ID_BYTES = 16;

// ── OS notifications (lan/notify.ts, through the tray helper) ──
/** A peer gone this long is reported as left; back sooner = nothing (presence TTL is ~5 s). */
export const PRESENCE_LEAVE_GRACE_MS = 10_000;
/** After a view switch / start, people seen this soon after the first tick count as already there. */
export const PRESENCE_SETTLE_MS = 5_000;
/** Peer names (untrusted) are clipped to this many code points in a notification. */
export const NOTIFY_NAME_MAX = 40;
/** An agent's waiting context (command, file…) is clipped to this many code points. */
export const NOTIFY_CONTEXT_MAX = 60;
/** Whole notification body; Windows balloon text is capped at 255 chars. */
export const NOTIFY_BODY_MAX = 250;
/** A session's title (or prompt) in a single-agent notification. */
export const NOTIFY_TITLE_MAX = 60;
/** …and per line when several agents are merged into one notification. */
export const NOTIFY_TITLE_SHORT_MAX = 24;
/** A turn-ending error's message kept for the notification (code points before clipping). */
export const ERROR_TEXT_MAX = 200;
/** A session's first prompt is kept (local only) up to this many chars as its fallback title. */
export const SESSION_PROMPT_MAX = 200;
/** A session title in this PC's own bubble header (AgentView.title, local only), code points. */
export { VIEW_TITLE_MAX } from '../../core/src/lan.js';
/** Transcript panel: one entry's text is clipped to this many chars (meta lines: the second). */
export const TRANSCRIPT_ENTRY_MAX_CHARS = 200_000;
export const TRANSCRIPT_META_MAX_CHARS = 500;
export const TRANSCRIPT_PAGE_BYTES = 512 * 1024;
/** An open transcript is re-checked for new lines this often. */
/** Transcripts one UI socket may follow at once (dialogs / popout windows); past it the oldest closes. */
export const TRANSCRIPT_MAX_OPEN = 8;
export const TRANSCRIPT_POLL_MS = 1000;

/** Internet public-office relay (Cloudflare Worker). '' = off. */
export const RELAY_URL = 'wss://pixel-office-relay.pixel-office-relay.workers.dev/ws';
export const RELAY_URL_ENV = 'PIXEL_OFFICE_RELAY_URL';
/** setRelayAdminToken: longest token accepted (asyncapi maxLength). */
export const RELAY_ADMIN_TOKEN_MAX = 256;
export const RELAY_MIN_SEND_MS = 1_000;
export const RELAY_RETRY_MIN_MS = 5_000;
export const RELAY_RETRY_MAX_MS = 5 * 60_000;
export const RELAY_RETRY_FULL_MS = 5 * 60_000;
/** Spread for `full` retries, so a crowd turned away together does not return together. */
export const RELAY_RETRY_FULL_JITTER_MS = 60_000;
/** Spread of budget-reset reconnects (0..this) so every PC does not return at once. */
export const RELAY_RETRY_JITTER_MS = 10 * 60_000;
/** Text 'ping' (the relay answers 'pong' without waking). */
export const RELAY_PING_MS = 30_000;
/** No message (pong included) for this long on an open relay socket = half-open: drop it. */
export const RELAY_PONG_TIMEOUT_MS = 2 * RELAY_PING_MS;
/** A socket not open after this long is abandoned (blackholed host). */
export const RELAY_CONNECT_TIMEOUT_MS = 15_000;

/** Token usage: burn rate is averaged over this window. */
/** findSessions: longest query accepted (asyncapi maxLength). */
export const USAGE_QUERY_MAX = 100;
/** Session list: at most this many rows per answer (newest first). */
export const USAGE_FIND_MAX = 100;
/** Full-text search, per page ([더 찾기] continues): stop after this many matching sessions,
 *  or this many bytes read. */
export const USAGE_SEARCH_MAX_HITS = 30;
export const USAGE_SEARCH_MAX_BYTES = 512 * 1024 * 1024;
/** Full-text search: a transcript is read in pieces of this size (whole lines each). */
export const USAGE_SEARCH_CHUNK_BYTES = 8 * 1024 * 1024;
/** Characters of context either side of a search match in its snippet. */
export const USAGE_SNIPPET_CONTEXT = 50;
/** Session activity: a gap between two transcript lines up to this counts as active time. */
export const USAGE_ACTIVE_GAP_MS = 5 * 60_000;
export const USAGE_RATE_WINDOW_MS = 120_000;
/** Token usage: a tool result of at least this many tokens (chars / USAGE_CHARS_PER_TOKEN) is "big". */
export const USAGE_BIG_RESULT_TOKENS = 50_000;
export const USAGE_CHARS_PER_TOKEN = 4;
/** Token usage by kind: what one picture in a tool result is taken to cost. */
export const USAGE_IMAGE_TOKENS = 1_500;
/** A call that finds this many fewer cached tokens than the context had re-read an expired cache. */
export const USAGE_CACHE_LOSS_MIN = 2_000;
/** Claude prompt cache lifetimes: the default, and the 1-hour one (a call that wrote
 *  `cache_creation.ephemeral_1h_input_tokens`). */
export const CLAUDE_CACHE_TTL_MS = 5 * 60_000;
export const CLAUDE_CACHE_TTL_LONG_MS = 60 * 60_000;
/** Token usage: Claude message ids kept per file whatever their age (snapshots of one message). */
export const USAGE_MSG_KEEP = 64;
/** Token usage index: file name in the data dir, full rescan period, stored format, write coalescing. */
export const USAGE_FILE = 'usage.json';
export const USAGE_RESCAN_MS = 600_000;
export const USAGE_VERSION = 1;
export const USAGE_SAVE_DELAY_MS = 5_000;
/** Token usage: bytes read per step while folding a transcript (the loop yields between steps). */
export const USAGE_READ_CHUNK_BYTES = 8 * 1024 * 1024;

// ── Lounge arcade (lan/arcade.ts: the relay keeps the hall of fame) ──
/** Each relay call gives up after this long (the run is then unranked). */
export const ARCADE_HTTP_TIMEOUT_MS = 10_000;
/** The board is re-read from the relay at most this often (every read costs relay budget). */
export const ARCADE_BOARD_CACHE_MS = 10_000;

/** agentSeats: rows kept, view-id length (the seat uid shape is core SEAT_ID). */
export const MAX_SEAT_REPORT = 256;
export const MAX_SEAT_VIEW_ID = 200;

// ── Phone new sessions: allowed folders (config.json mobileFolders) ──
/** Most allowed top folders the desktop may set. */
export const MOBILE_FOLDER_ROOTS_MAX = 20;
/** Longest allowed folder path / phone folder id. */
export const MOBILE_FOLDER_PATH_MAX = 1024;
/** Most subfolders listed at once on the phone. */
export const MOBILE_FOLDER_LIST_MAX = 300;
