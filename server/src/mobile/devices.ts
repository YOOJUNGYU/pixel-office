import { createHash, randomBytes, randomInt } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

import type { PushSubscription } from 'web-push';
import * as webpush from 'web-push';

interface Device {
  label: string;
  approvedAt: number;
  subscription?: PushSubscription;
}
interface Pending {
  label: string;
  verification: string;
  expiresAt: number;
}
interface State {
  version: 2;
  vapid: ReturnType<typeof webpush.generateVAPIDKeys>;
  devices: Record<string, Device>;
}

/** What a phone alert says about the session (LOCAL session info: the phone is this PC's own). */
export interface PhoneNote {
  title?: string;
  folder?: string;
  detail?: string;
}
const clip = (s: string | undefined, n: number) => {
  const flat = (s ?? '').replace(/\s+/g, ' ').trim();
  return [...flat].length > n ? [...flat].slice(0, n - 1).join('') + '…' : flat || undefined;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** One file per installation, replaced atomically. Only hashes of phone credentials are stored. */
export class MobileDevices {
  private readonly file: string;
  private state: State;
  private readonly pending = new Map<string, Pending>();
  private pairing?: { code: string; expires: number; attempts: number };
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.file = path.join(dir, 'mobile-devices.json');
    if (existsSync(this.file)) {
      this.state = JSON.parse(readFileSync(this.file, 'utf8'));
      // Credentials from code-only pairing never received desktop approval.
      if (this.state.version !== 2) this.save({ version: 2, vapid: this.state.vapid, devices: {} });
    } else {
      this.state = { version: 2, vapid: webpush.generateVAPIDKeys(), devices: {} };
      this.save(this.state);
    }
  }
  private save(next: State) {
    writeFileSync(this.file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    renameSync(this.file + '.tmp', this.file);
    this.state = next;
  }
  issue(reuse = false) {
    const now = Date.now();
    if (!reuse || !this.pairing || this.pairing.expires <= now || this.pairing.attempts <= 0) {
      const code = randomInt(100_000_000).toString().padStart(8, '0');
      this.pairing = { code, expires: now + 300_000, attempts: 8 };
    }
    return { code: this.pairing.code, expiresAt: this.pairing.expires };
  }
  pair(code: unknown, label: string) {
    const p = this.pairing;
    if (!p || p.expires <= Date.now() || p.attempts-- <= 0 || code !== p.code) return;
    this.pairing = undefined;
    const token = randomBytes(32).toString('base64url');
    this.prune();
    const inUse = new Set(Array.from(this.pending.values(), (request) => request.verification));
    let verification: string;
    do {
      verification = randomInt(1_000_000).toString().padStart(6, '0');
    } while (inUse.has(verification));
    this.pending.set(hash(token), {
      label,
      verification,
      expiresAt: Date.now() + 300_000,
    });
    return token;
  }
  private cookieId(cookie?: string) {
    const token = /(?:^|;\s*)__Host-po-device=([\w-]{43})(?:;|$)/.exec(cookie ?? '')?.[1];
    if (!token) return;
    return hash(token);
  }
  private prune() {
    for (const [id, request] of this.pending)
      if (request.expiresAt <= Date.now()) this.pending.delete(id);
  }
  waiting(cookie?: string) {
    this.prune();
    const id = this.cookieId(cookie);
    return id && this.pending.get(id);
  }
  list() {
    this.prune();
    return {
      activeCode:
        this.pairing && this.pairing.expires > Date.now() && this.pairing.attempts > 0
          ? this.pairing.code
          : null,
      pending: Array.from(this.pending, ([id, request]) => ({ id, ...request })),
      approved: Object.entries(this.state.devices).map(([id, { label, approvedAt }]) => ({
        id,
        label,
        approvedAt,
      })),
    };
  }
  decide(id: string, approve: boolean) {
    this.prune();
    const request = this.pending.get(id);
    if (!request) return false;
    if (approve)
      this.save({
        ...this.state,
        devices: {
          ...this.state.devices,
          [id]: { label: request.label, approvedAt: Date.now() },
        },
      });
    this.pending.delete(id);
    return true;
  }
  revoke(id: string) {
    if (!Object.hasOwn(this.state.devices, id)) return false;
    const devices = { ...this.state.devices };
    delete devices[id];
    this.save({ ...this.state, devices });
    return true;
  }
  identify(cookie?: string) {
    const id = this.cookieId(cookie);
    if (!id) return;
    return Object.hasOwn(this.state.devices, id) ? id : undefined;
  }
  clear() {
    this.pending.clear();
    this.pairing = undefined;
    this.save({ ...this.state, devices: {} });
  }
  get publicKey() {
    return this.state.vapid.publicKey;
  }
  subscribed(id: string) {
    return !!this.state.devices[id]?.subscription;
  }
  subscribe(id: string, subscription?: PushSubscription) {
    if (!this.state.devices[id]) return;
    const devices = { ...this.state.devices };
    // A re-paired browser may hand back its existing Web Push subscription.
    if (subscription) {
      for (const [key, device] of Object.entries(devices))
        if (key !== id && device.subscription?.endpoint === subscription.endpoint)
          devices[key] = { ...device, subscription: undefined };
    }
    devices[id] = { ...devices[id], subscription };
    this.save({ ...this.state, devices });
  }
  async notify(
    kind: 'done' | 'waiting' | 'error',
    id: string,
    label: string,
    key: string,
    subject: string,
    note: PhoneNote = {},
  ) {
    const eventId = hash(JSON.stringify([kind, id, key]));
    // A push payload must stay well under 4 KB: clip what the session says about itself.
    const payload = JSON.stringify({
      id,
      label,
      kind,
      eventId,
      title: clip(note.title, 80),
      folder: clip(note.folder, 60),
      detail: clip(note.detail, 180),
    });
    const endpoints = new Set<string>();
    await Promise.all(
      Object.entries(this.state.devices)
        .reverse()
        .map(async ([device, { subscription }]) => {
          if (!subscription || endpoints.has(subscription.endpoint)) return;
          endpoints.add(subscription.endpoint);
          await this.push(device, subscription, payload, eventId, subject);
        }),
    );
  }
  /** One confirmation to the device that just turned alerts on: proves the whole push path. */
  async test(device: string, subject: string) {
    const subscription = this.state.devices[device]?.subscription;
    if (!subscription) return false;
    const eventId = hash('test' + device + Date.now().toString());
    return this.push(
      device,
      subscription,
      JSON.stringify({ kind: 'test', eventId }),
      eventId,
      subject,
    );
  }
  private async push(
    device: string,
    subscription: PushSubscription,
    payload: string,
    eventId: string,
    subject: string,
  ) {
    try {
      await webpush.sendNotification(subscription, payload, {
        topic: eventId.slice(0, 32),
        TTL: 3600,
        timeout: 12000,
        vapidDetails: { subject, ...this.state.vapid },
      });
      return true;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      if (
        (status === 404 || status === 410) &&
        this.state.devices[device]?.subscription === subscription
      )
        this.subscribe(device);
      else console.warn('[Pixel Office] Mobile push delivery failed', status ?? 'network');
      return false;
    }
  }
}

/** Push URLs are supplied by a browser. Only send to the browser vendors' delivery services. */
export function validSubscription(value: unknown): value is PushSubscription {
  if (!value || typeof value !== 'object') return false;
  const s = value as Partial<PushSubscription>;
  if (
    typeof s.endpoint !== 'string' ||
    s.endpoint.length > 2048 ||
    !s.keys ||
    !/^[A-Za-z0-9_-]{87}$/.test(s.keys.p256dh) ||
    !/^[A-Za-z0-9_-]{22}$/.test(s.keys.auth)
  )
    return false;
  try {
    const u = new URL(s.endpoint);
    return (
      u.protocol === 'https:' &&
      !u.username &&
      !u.password &&
      !u.port &&
      (u.hostname === 'fcm.googleapis.com' ||
        u.hostname === 'updates.push.services.mozilla.com' ||
        u.hostname === 'web.push.apple.com' ||
        u.hostname.endsWith('.push.apple.com') ||
        u.hostname.endsWith('.notify.windows.com'))
    );
  } catch {
    return false;
  }
}
