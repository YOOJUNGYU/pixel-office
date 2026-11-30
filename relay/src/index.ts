// Cloudflare Worker + the one Durable Object "hub": a thin shell around the pure decisions
// in hub.ts (and arcade.ts). The Worker checks the admin token and forwards /ws, /admin/*
// and /arcade/* to the hub.
import { DurableObject } from 'cloudflare:workers';

import {
  ARCADE_BOARD_PATH,
  ARCADE_BOARD_SIZE,
  ARCADE_START_PATH,
  ARCADE_SUBMIT_PATH,
  type ArcadeError,
  type ArcadeRow,
  parseArcadeStart,
  parseArcadeSubmit,
} from '../../core/src/arcade.js';
import { GAME_IDS } from '../../core/src/lan.js';
import {
  closeReason,
  isPeerId,
  isPublicKey,
  RELAY_CLOSE,
  RELAY_PATH,
  type RelayCloseKind,
  type RelayDown,
} from '../../core/src/relay.js';
import {
  checkTicket,
  hmacHex,
  judge,
  placeScore,
  ticketMessage,
  USED_PREFIX,
  usedExpiredEnd,
  usedKey,
} from './arcade.js';
import {
  admit,
  authorized,
  charge,
  type Conn,
  currentClient,
  DEFAULT_LIMITS,
  exhausted,
  type HubState,
  isSilent,
  kick,
  lastActive,
  type Limits,
  msToReset,
  netTag,
  newState,
  OLD_CLIENT_RETRY_MS,
  onFrame,
  pruneBans,
  REQUEST_WEIGHT,
  toHex,
  unban,
} from './hub.js';

interface Env {
  HUB: DurableObjectNamespace<Hub>;
  ADMIN_TOKEN?: string;
  MAX_PEERS?: string | number;
  DAILY_BUDGET?: string | number;
  MAX_FRAMES_PER_MIN?: string | number;
  ABUSE_BAN_MIN?: string | number;
  KICK_HOURS?: string | number;
}

/** Messages (budget units) between two writes of HubState to storage. */
const RELAY_BUDGET_FLUSH = 50;
const STATE_KEY = 'state';
const SALT_KEY = 'salt';
const SALT_BYTES = 32;
/** Longest `hours` for /admin/kick: keeps `until` finite. */
const MAX_KICK_HOURS = 8760;
/** Close code for a socket the hub dropped as silent (WebSocket "going away"). */
const SILENT_CLOSE = 1001;
const ADMIN = '/admin/';
const ARCADE = '/arcade/';
const ARCADE_KEY = 'arcadeKey';
const BOARD_KEY = 'board:';
/** Largest /arcade/* body read (a long run's inputs are a few hundred KB of JSON). */
const ARCADE_MAX_BODY = 2 * 1024 * 1024;
/** Expired used-ticket keys deleted per submit (lazy, bounded). */
const USED_PRUNE_BATCH = 20;
const BANS = `${ADMIN}bans/`;

/** Socket attachment; `gone` = the hub closed it itself (its leave was already sent). */
type Att = Conn & { gone?: boolean };
type Live = { ws: WebSocket; c: Att };

function limits(env: Env): Limits {
  const pick = (v: string | number | undefined, d: number): number => {
    const n = Number(v);
    return v !== undefined && Number.isFinite(n) && n > 0 ? n : d;
  };
  const d = DEFAULT_LIMITS;
  return {
    maxPeers: pick(env.MAX_PEERS, d.maxPeers),
    dailyBudget: pick(env.DAILY_BUDGET, d.dailyBudget),
    maxFramesPerMin: pick(env.MAX_FRAMES_PER_MIN, d.maxFramesPerMin),
    abuseBanMin: pick(env.ABUSE_BAN_MIN, d.abuseBanMin),
    kickHours: pick(env.KICK_HOURS, d.kickHours),
  };
}

const json = (body: unknown, status = 200): Response => Response.json(body, { status });
const send = (ws: WebSocket, m: RelayDown): void => {
  try {
    ws.send(JSON.stringify(m));
  } catch {
    // closing socket: its webSocketClose cleans up
  }
};

export class Hub extends DurableObject<Env> {
  private s: HubState = newState(Date.now());
  private readonly l: Limits;
  private unsaved = 0;
  private salt = '';
  private arcadeKey = '';

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.l = limits(env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    void ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get<HubState>(STATE_KEY);
      if (saved) this.s = saved;
      let salt = await ctx.storage.get<string>(SALT_KEY);
      if (!salt) {
        salt = toHex(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
        await ctx.storage.put(SALT_KEY, salt);
      }
      this.salt = salt;
      let key = await ctx.storage.get<string>(ARCADE_KEY);
      if (!key) {
        key = toHex(crypto.getRandomValues(new Uint8Array(SALT_BYTES)));
        await ctx.storage.put(ARCADE_KEY, key);
      }
      this.arcadeKey = key;
      pruneBans(this.s, Date.now());
    });
  }

  private save(): void {
    this.unsaved = 0;
    this.ctx.storage.put(STATE_KEY, this.s).catch((e) => console.error('[relay] save failed', e));
  }

  /** Counts `n` messages; true when this charge used up the budget (everyone was closed). */
  private spend(n: number, now: number): boolean {
    const was = exhausted(this.s, this.l);
    charge(this.s, n, now);
    // ponytail: 잠들기 직전 최대 49 건 미기록, 예산 95% 여유로 흡수
    this.unsaved += n;
    if (this.unsaved >= RELAY_BUDGET_FLUSH) this.save();
    if (was || !exhausted(this.s, this.l)) return false;
    this.save();
    const ms = msToReset(now);
    for (const x of this.live()) this.drop(x, 'budget', ms, false);
    return true;
  }

  private live(): Live[] {
    const out: Live[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const c = ws.deserializeAttachment() as Att | null;
      if (c && !c.gone) out.push({ ws, c });
    }
    return out;
  }

  /** Closes a socket with a relay code; others get `leave` unless `announce` is false. */
  private drop(x: Live, kind: RelayCloseKind, ms?: number, announce = true): void {
    x.c.gone = true;
    x.ws.serializeAttachment(x.c);
    try {
      x.ws.close(RELAY_CLOSE[kind], closeReason(kind, ms));
    } catch {
      // already closed
    }
    if (announce) for (const o of this.live()) send(o.ws, { t: 'leave', id: x.c.id });
  }

  /**
   * Drops sockets not heard for SILENT_DROP_MS (a PC that slept or lost its network without a
   * FIN: pings are auto-answered and never wake the hub, so nothing else would notice). Runs
   * on the events the hub already handles. Limit: with nobody sending anything it waits for
   * the next event — then nobody's view changes either, and an upgrade sweeps before admit
   * and the roster, so a joiner never sees a ghost.
   */
  private sweep(now: number, except?: WebSocket): void {
    for (const x of this.live()) {
      if (x.ws === except) continue;
      const pingAt = this.ctx.getWebSocketAutoResponseTimestamp(x.ws)?.getTime();
      if (!isSilent(lastActive(x.c, pingAt), now)) continue;
      x.c.gone = true;
      x.ws.serializeAttachment(x.c);
      try {
        x.ws.close(SILENT_CLOSE, 'silent');
      } catch {
        // already closed
      }
      for (const o of this.live()) send(o.ws, { t: 'leave', id: x.c.id });
    }
  }

  override async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const now = Date.now();
    this.spend(REQUEST_WEIGHT, now);
    if (url.pathname === RELAY_PATH) return this.upgrade(req, url, now);
    if (url.pathname.startsWith(ARCADE)) return this.arcade(req, url.pathname, now);
    return this.admin(req, url, now);
  }

  private async arcade(req: Request, path: string, now: number): Promise<Response> {
    const err = (error: ArcadeError, status = 400): Response => json({ error }, status);
    if (exhausted(this.s, this.l)) return err('budget', 503);
    if (path === ARCADE_BOARD_PATH) {
      if (req.method !== 'GET') return json({ error: 'method' }, 405);
      const saved = await this.ctx.storage.get<ArcadeRow[]>(GAME_IDS.map((g) => BOARD_KEY + g));
      const boards = Object.fromEntries(GAME_IDS.map((g) => [g, saved.get(BOARD_KEY + g) ?? []]));
      return json({ boards });
    }
    if (path !== ARCADE_START_PATH && path !== ARCADE_SUBMIT_PATH)
      return json({ error: 'not found' }, 404);
    if (req.method !== 'POST') return json({ error: 'method' }, 405);
    let body: unknown;
    try {
      const text = await req.text();
      if (text.length > ARCADE_MAX_BODY) return err('bad');
      body = JSON.parse(text);
    } catch {
      return err('bad');
    }
    if (path === ARCADE_START_PATH) {
      const st = parseArcadeStart(body);
      if (!st) return err('bad');
      const seed = crypto.getRandomValues(new Uint32Array(1))[0];
      const sig = await hmacHex(this.arcadeKey, ticketMessage(st.id, st.game, seed, now));
      return json({ seed, issued: now, sig });
    }
    const sub = parseArcadeSubmit(body);
    if (!sub) return err('bad');
    const bad = await checkTicket(sub, this.arcadeKey, now);
    if (bad) return err(bad);
    // Only a storage await between the used check and the put: the input gate holds a second
    // submit of the same ticket until both are done (a crypto await here would let it in).
    const key = usedKey(sub.issued, sub.sig);
    if ((await this.ctx.storage.get(key)) !== undefined) return err('used');
    void this.ctx.storage.put(key, now);
    await this.pruneUsed(now);
    const v = judge(sub, now);
    if ('error' in v) return err(v.error);
    const bk = BOARD_KEY + sub.game;
    const board = (await this.ctx.storage.get<ArcadeRow[]>(bk)) ?? [];
    const r = placeScore(
      board,
      { id: sub.id, name: sub.name, score: v.score, at: now },
      ARCADE_BOARD_SIZE,
    );
    if (r.changed) {
      await this.ctx.storage.put(bk, r.board);
      // Everyone on the relay sees the new board at once (outgoing frames are free).
      for (const x of this.live()) send(x.ws, { t: 'arcade', game: sub.game, rows: r.board });
    }
    return json({ score: r.score, best: r.best, rank: r.rank });
  }

  private async pruneUsed(now: number): Promise<void> {
    const old = await this.ctx.storage.list({
      prefix: USED_PREFIX,
      end: usedExpiredEnd(now),
      limit: USED_PRUNE_BATCH,
    });
    if (old.size) await this.ctx.storage.delete([...old.keys()]);
  }

  private refuse(kind: RelayCloseKind, ms?: number): Response {
    return refuseSocket(kind, ms);
  }

  private async upgrade(req: Request, url: URL, now: number): Promise<Response> {
    // The only await, before admit: from admit to the attachment write nothing may interleave
    // (another upgrade could pass the maxPeers / same-id checks in between).
    const ip = req.headers.get('CF-Connecting-IP');
    const net = ip ? await netTag(ip, this.salt) : undefined;
    pruneBans(this.s, now);
    this.sweep(now);
    const id = url.searchParams.get('id') ?? '';
    const pk = url.searchParams.get('pk') ?? '';
    let live = this.live();
    const verdict = admit(
      this.s,
      live.map((x) => x.c),
      id,
      pk,
      now,
      this.l,
    );
    if (!verdict.ok) return this.refuse(verdict.kind, verdict.ms);
    if (verdict.replace) {
      const old = live.find((x) => x.c === verdict.replace);
      if (old) this.drop(old, 'replaced');
      live = live.filter((x) => x !== old);
    }
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    this.ctx.acceptWebSocket(server);
    const me: Att = { id, pk, win: now, n: 0, at: now, ...(net && { net }) };
    server.serializeAttachment(me);
    // The roster stays small (ids, keys, nets: well under the frame cap with maxPeers on);
    // each person follows in its own frame (outgoing is free).
    send(server, {
      t: 'roster',
      ...(net && { you: net }),
      peers: live.map((x) => ({ id: x.c.id, pk: x.c.pk, ...(x.c.net && { net: x.c.net }) })),
    });
    for (const x of live) if (x.c.p) send(server, { t: 'person', id: x.c.id, p: x.c.p });
    for (const o of live) send(o.ws, { t: 'join', id, pk, ...(net && { net }) });
    return new Response(null, { status: 101, webSocket: client });
  }

  private async admin(req: Request, url: URL, now: number): Promise<Response> {
    this.sweep(now);
    const path = url.pathname;
    if (req.method === 'POST' && path === `${ADMIN}kick`) {
      let body: { id?: unknown; hours?: unknown };
      try {
        body = await req.json();
      } catch {
        return json({ error: 'bad json' }, 400);
      }
      const hours = body?.hours ?? this.l.kickHours;
      if (!isPeerId(body?.id) || typeof hours !== 'number' || !Number.isFinite(hours) || hours <= 0)
        return json({ error: 'bad id or hours' }, 400);

      const id = body.id;
      const until = kick(this.s, id, Math.min(hours, MAX_KICK_HOURS), now);
      this.save();
      for (const x of this.live()) if (x.c.id === id) this.drop(x, 'kicked', until - now);
      return json({ until });
    }
    if (req.method === 'GET' && path === `${ADMIN}bans`) {
      pruneBans(this.s, now);
      return json({ bans: this.s.bans });
    }
    if (req.method === 'DELETE' && path.startsWith(BANS)) {
      let id: string;
      try {
        id = decodeURIComponent(path.slice(BANS.length));
      } catch {
        return json({ error: 'bad id' }, 400);
      }
      const ok = unban(this.s, id);
      if (ok) this.save();
      return json({ ok });
    }
    if (req.method === 'GET' && path === `${ADMIN}stats`)
      return json({
        peers: this.live().length,
        used: this.s.used,
        budget: this.l.dailyBudget,
        day: this.s.day,
      });
    return json({ error: 'not found' }, 404);
  }

  override async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    const me = ws.deserializeAttachment() as Att | null;
    if (!me || me.gone) return;
    const now = Date.now();
    if (this.spend(1, now)) return;
    this.sweep(now, ws);
    const live = this.live();
    const r = onFrame(
      this.s,
      me,
      typeof msg === 'string' ? msg : '',
      live.map((x) => x.c),
      now,
      this.l,
    );
    if ('close' in r) {
      this.save();
      this.drop({ ws, c: me }, r.close, r.ms);
      return;
    }
    ws.serializeAttachment(me);
    if ('person' in r) {
      for (const o of live) if (o.ws !== ws) send(o.ws, { t: 'person', id: me.id, p: r.person });
      return;
    }
    for (const [to, w] of r.deliver) {
      const target = live.find((x) => x.c.id === to);
      if (target) send(target.ws, { t: 'w', w });
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    this.gone(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.gone(ws);
  }

  /** The client went away: tell the rest, unless the hub closed it (leave already sent). */
  private gone(ws: WebSocket): void {
    const c = ws.deserializeAttachment() as Att | null;
    if (c && !c.gone) {
      const rest = this.live().filter((x) => x.ws !== ws);
      if (!rest.some((x) => x.c.id === c.id))
        for (const o of rest) send(o.ws, { t: 'leave', id: c.id });
    }
    try {
      ws.close();
    } catch {
      // already closed
    }
  }
}

/** Rejected upgrades are still accepted, then closed, so the client can read the code. */
function refuseSocket(kind: RelayCloseKind, ms?: number): Response {
  const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
  server.accept();
  server.close(RELAY_CLOSE[kind], closeReason(kind, ms));
  return new Response(null, { status: 101, webSocket: client });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const { pathname } = new URL(req.url);
    if (pathname === RELAY_PATH) {
      if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        return new Response('expected websocket', { status: 426 });
      const q = new URL(req.url).searchParams;
      if (!isPeerId(q.get('id')) || !isPublicKey(q.get('pk')))
        return new Response('bad id or pk', { status: 400 });
      // PCs ≤ 1.0.63 send their whole presence on every change (a billed message a second each):
      // refused here, before the hub (no DO request, no budget), as `kicked` with a day's wait —
      // their client retries `bad` every ≤ 5 min, `kicked` after `ms`. They keep the LAN and
      // update themselves; their chip reads "kicked" meanwhile.
      if (!currentClient(q.get('v'))) return refuseSocket('kicked', OLD_CLIENT_RETRY_MS);
    } else if (pathname.startsWith(ADMIN)) {
      if (!authorized(req.headers.get('Authorization'), env.ADMIN_TOKEN ?? ''))
        return new Response('unauthorized', { status: 401 });
    } else if (!pathname.startsWith(ARCADE)) return new Response('not found', { status: 404 });
    return env.HUB.get(env.HUB.idFromName('hub')).fetch(req);
  },
} satisfies ExportedHandler<Env>;
