// Local token usage history: incremental scan of every transcript, day/project/model buckets,
// persisted to ~/.pixel-office/usage.json. LOCAL ONLY — never on the wire.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

import type { Provider } from '../../../core/src/lan.js';
import type {
  UsageKind,
  UsageLimit,
  UsageLoaded,
  UsageTopSession as SessionRow,
} from '../../../core/src/messages.js';
import {
  USAGE_FILE,
  USAGE_FIND_MAX,
  USAGE_RATE_WINDOW_MS,
  USAGE_READ_CHUNK_BYTES,
  USAGE_SAVE_DELAY_MS,
  USAGE_SEARCH_CHUNK_BYTES,
  USAGE_SEARCH_MAX_BYTES,
  USAGE_SEARCH_MAX_HITS,
  USAGE_SNIPPET_CONTEXT,
  USAGE_VERSION,
  VIEW_TITLE_MAX,
} from '../constants.js';
import { codexSessionMeta } from './codexParser.js';
import type { Roots } from './roots.js';
import type { TranscriptSource } from './scanner.js';
import { folderOf } from './session.js';
import { parseLines } from './transcript.js';
import { addDays, dayKey, dayRange, dayStart } from './usageDays.js';
import { addShares, type Shares } from './usageKind.js';
import {
  type Activity,
  billable,
  cacheLeft,
  type FileFold,
  foldActivity,
  foldLine,
  newActivity,
  newFold,
  rateOf,
  type Tally,
} from './usageLine.js';

export type UsageRange = '7d' | '30d' | 'all';
export interface FileUsage {
  tokens: number;
  rate: number;
  model: string;
  big: { n: number; last: number };
  /** Claude: seconds the prompt cache has left, 0 = expired/unknown. */
  cache: number;
}

interface FileEntry {
  size: number;
  mtimeMs: number;
  offset: number;
  key: string;
  sub?: true;
  fold: FileFold;
  /** Tombstone: never read or counted (duplicate root, malformed stored entry). */
  skip?: true;
}
interface SessionEntry {
  provider: Provider;
  folder: string;
  title: string;
  model: string;
  firstTs: number;
  lastTs: number;
  tally: Tally;
  mainFile?: string;
  /** Activity: tool calls and edits of every file, active time of the main file only. */
  act?: { ms: number; tools: number; edits: number };
}
/** A day's tokens by kind and the sessions that spent any (`s`: a set). */
interface Work {
  k: Shares;
  s: Record<string, 1>;
}
type Days = Record<string, Record<string, Record<string, Record<string, Tally>>>>;
interface Candidate {
  file: string;
  provider: Provider;
  key?: string; // Claude: known from the path; Codex: read from the first line
  sub?: true;
}

const TOP_SESSIONS = 10;
const TOP_PROJECTS = 8;
const zero = (): Tally => ({ input: 0, output: 0, cacheCreate: 0, cacheRead: 0 });
const addTo = (a: Tally, d: Tally) => {
  a.input += d.input;
  a.output += d.output;
  a.cacheCreate += d.cacheCreate;
  a.cacheRead += d.cacheRead;
};
const dirents = (d: string) =>
  fs.promises.readdir(d, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
// Prototype-free maps: a folder or session named `__proto__`/`constructor` is just a key.
const nul = <T>(): Record<string, T> => Object.create(null);
const wrap = <T>(src: unknown, depth: number): Record<string, T> => {
  const out = nul<T>();
  if (src && typeof src === 'object')
    for (const [k, v] of Object.entries(src)) out[k] = (depth > 1 ? wrap(v, depth - 1) : v) as T;
  return out;
};
const yieldLoop = () => new Promise<void>((r) => setImmediate(r));

export class UsageIndex {
  onChanged?: () => void;
  private files: Record<string, FileEntry> = {};
  private sessions: Record<string, SessionEntry> = nul();
  private days: Days = nul();
  private work: Record<string, Work> = nul();
  private readOnly = false; // usage.json unreadable: never overwrite it
  private busy = false;
  private scan?: Promise<void>;
  private readonly inFlight = new Set<string>();
  private readonly chunk: number;
  private dirty = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly file: string;
  private readonly roots: () => Roots;
  private readonly now: () => number;

  constructor(opts: { dir: string; roots: () => Roots; now?: () => number; chunkBytes?: number }) {
    this.chunk = opts.chunkBytes ?? USAGE_READ_CHUNK_BYTES;
    this.file = path.join(opts.dir, USAGE_FILE);
    this.roots = opts.roots;
    this.now = opts.now ?? Date.now;
  }

  get scanning(): boolean {
    return this.busy;
  }

  load(): void {
    let text: string;
    try {
      text = fs.readFileSync(this.file, 'utf-8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.readOnly = true; // the history may be intact: a rescan + flush must not replace it
        console.error('[Pixel Office] Cannot read usage, history is not saved this run:', err);
      }
      return; // none yet
    }
    let tag = 'corrupt';
    try {
      const j = JSON.parse(text);
      tag = String(j?.version);
      // v0 never held history (no sessions): rescan. Add a migration here when v2 exists.
      if (j?.version === USAGE_VERSION && j.sessions) {
        for (const [f, e] of Object.entries<FileEntry>(j.files ?? {})) {
          const ok = e && typeof e.offset === 'number' && e.fold && typeof e.fold === 'object';
          // A bad entry's buckets are already counted: re-reading from 0 would double them, so it
          // becomes a tombstone at its stored size.
          this.files[f] = ok
            ? e
            : {
                size: Number(e?.size) || 0,
                mtimeMs: 0,
                offset: 0,
                key: String(e?.key ?? ''),
                fold: newFold('claude'),
                skip: true,
              };
        }
        this.sessions = wrap(j.sessions, 1);
        this.days = wrap(j.days, 4);
        if (j.work && typeof j.work === 'object')
          for (const [day, w] of Object.entries<Partial<Work>>(j.work))
            this.work[day] = { k: { ...w?.k }, s: wrap(w?.s, 1) };
        // Written by a version without it: count every file again (backfillKinds).
        else for (const e of Object.values(this.files)) delete e.fold.kinds;
        return;
      }
    } catch {
      // fall through: keep the unreadable file, start empty
    }
    try {
      // the history may be unrecoverable (Claude deletes old transcripts): never overwrite it
      fs.renameSync(this.file, `${this.file}.bak-${tag}-${Date.now()}`);
    } catch {
      // read-only dir: the next flush fails too
    }
  }

  save(): void {
    if (!this.dirty || this.timer || this.readOnly) return;
    this.timer = setTimeout(() => this.flush(), USAGE_SAVE_DELAY_MS);
    this.timer.unref();
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.dirty || this.readOnly) return;
    this.dirty = false;
    // ponytail: an idle file's dedupe state (byMsg/recent) is dropped; a snapshot of the same
    // message arriving later than the rate window is not real (snapshots come within seconds).
    const cut = this.now() - USAGE_RATE_WINDOW_MS;
    for (const e of Object.values(this.files))
      if (e.fold.lastTs < cut) {
        e.fold.byMsg = {};
        e.fold.recent = [];
      }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify({
          version: USAGE_VERSION,
          files: this.files,
          sessions: this.sessions,
          days: this.days,
          work: this.work,
        }),
        'utf-8',
      );
      fs.renameSync(tmp, this.file);
    } catch (err) {
      this.dirty = true;
      console.error('[Pixel Office] Failed to write usage:', err);
    }
  }

  /** One scan at a time: an overlapping caller gets the running one. */
  scanAll(): Promise<void> {
    if (this.scan) return this.scan;
    this.busy = true;
    return (this.scan = this.doScan().finally(() => {
      this.busy = false;
      this.scan = undefined;
      this.onChanged?.(); // after busy clears: the pushed report says scanning:false
    }));
  }

  private async doScan(): Promise<void> {
    try {
      const { claude, codex } = this.roots();
      const seen = new Set<string>();
      const listed: string[] = [];
      const take = async (c: Candidate) => {
        seen.add(c.file);
        await this.ingest(c);
        await yieldLoop();
      };
      for (const root of claude) {
        const projs = await dirents(root);
        if (projs.length) listed.push(root);
        for (const proj of projs) {
          if (!proj.isDirectory()) continue;
          const projDir = path.join(root, proj.name);
          for (const e of await dirents(projDir)) {
            if (e.isFile() && e.name.endsWith('.jsonl'))
              await take({
                file: path.join(projDir, e.name),
                provider: 'claude',
                key: path.basename(e.name, '.jsonl'),
              });
            else if (e.isDirectory()) {
              const subDir = path.join(projDir, e.name, 'subagents');
              for (const s of await dirents(subDir))
                if (s.isFile() && s.name.endsWith('.jsonl'))
                  await take({
                    file: path.join(subDir, s.name),
                    provider: 'claude',
                    key: e.name,
                    sub: true,
                  });
            }
          }
        }
      }
      for (const root of codex) {
        const years = await dirents(root);
        if (years.length) listed.push(root);
        for (const y of years)
          for (const m of y.isDirectory() ? await dirents(path.join(root, y.name)) : [])
            for (const d of m.isDirectory() ? await dirents(path.join(root, y.name, m.name)) : []) {
              const dir = path.join(root, y.name, m.name, d.name);
              for (const e of d.isDirectory() ? await dirents(dir) : [])
                if (e.isFile() && e.name.endsWith('.jsonl'))
                  await take({ file: path.join(dir, e.name), provider: 'codex' });
            }
      }
      // Forget offsets of vanished files, but only under roots that listed: an unreachable root
      // (stopped WSL distro) must not make its files count twice when it comes back.
      for (const f of Object.keys(this.files))
        if (!seen.has(f) && listed.some((r) => f.startsWith(r + path.sep))) {
          delete this.files[f];
          this.dirty = true;
        }
    } finally {
      // (busy is cleared by scanAll)
    }
  }

  async refresh(files: string[]): Promise<void> {
    for (const file of files) {
      const c = this.files[file] ? undefined : this.classify(file);
      const e = this.files[file];
      const cand: Candidate | undefined = e
        ? { file, provider: e.fold.provider, key: e.key, sub: e.sub }
        : c;
      if (cand) await this.ingest(cand);
    }
  }

  fileUsage(file: string): FileUsage | undefined {
    const e = this.files[file];
    if (!e || e.skip) return undefined;
    return {
      tokens: billable(e.fold.total),
      rate: Math.max(0, rateOf(e.fold, this.now())),
      model: e.fold.model,
      big: e.fold.big,
      cache: cacheLeft(e.fold, this.now()),
    };
  }

  /** The newest rate-limit windows any transcript reported (Codex), still open now.
   *  ponytail: scans every file per call (1/s while the panel is open); index it if that shows. */
  limits(): UsageLimit[] {
    let best: FileFold['limits'];
    for (const e of Object.values(this.files))
      if (!e.skip && (e.fold.limits?.ts ?? 0) > (best?.ts ?? 0)) best = e.fold.limits;
    if (!best || !Array.isArray(best.windows)) return [];
    const now = this.now();
    return best.windows
      .filter((w) => w && w.resetsAt > now && w.min > 0 && Number.isFinite(w.pct))
      .map((w) => ({
        provider: 'codex' as const,
        windowMin: Math.floor(w.min),
        usedPct: Math.max(0, w.pct),
        resetsInSec: Math.max(1, Math.round((w.resetsAt - now) / 1000)),
        ageSec: Math.max(0, Math.round((now - best.ts) / 1000)),
      }));
  }

  sumOf(key: string): number {
    const s = this.sessions[key];
    return s ? billable(s.tally) : 0;
  }

  keyOf(file: string): string | undefined {
    const e = this.files[file];
    return e?.skip ? undefined : e?.key;
  }

  fileOf(
    key: string,
  ): { file: string; provider: Provider; title: string; folder: string } | undefined {
    const s = this.sessions[key];
    return s?.mainFile && fs.existsSync(s.mainFile)
      ? { file: s.mainFile, provider: s.provider, title: s.title, folder: s.folder }
      : undefined;
  }

  /** The session id and full working directory `--resume` needs (absent: cwd not seen yet). */
  resumeOf(key: string): { session: string; cwd: string } | undefined {
    const main = this.sessions[key]?.mainFile;
    const cwd = main ? this.files[main]?.fold.cwd : undefined;
    return cwd ? { session: key, cwd } : undefined;
  }

  today(): number {
    const day = this.days[dayKey(this.now())] ?? {};
    let sum = 0;
    for (const f of Object.values(day))
      for (const m of Object.values(f)) for (const t of Object.values(m)) sum += billable(t);
    return sum;
  }

  report(range: UsageRange): Omit<UsageLoaded, 'type'> {
    const today = dayKey(this.now());
    const first = range === 'all' ? ([...Object.keys(this.days), today].sort()[0] as string) : '';
    const span = range === '7d' ? 7 : range === '30d' ? 30 : 0;
    const dates = dayRange(span ? addDays(today, -(span - 1)) : first, today);
    const startMs = dayStart(dates[0] ?? today);
    const projects = new Map<string, number>();
    const models = new Map<string, number>();
    const providers = new Map<string, number>();
    const bump = (m: Map<string, number>, k: string, n: number) => m.set(k, (m.get(k) ?? 0) + n);
    const kinds: Shares = {};
    for (const day of dates) {
      addShares(kinds, this.work[day]?.k ?? {});
      for (const [folder, fm] of Object.entries(this.days[day] ?? {}))
        for (const [model, mm] of Object.entries(fm))
          for (const [provider, tally] of Object.entries(mm)) {
            const b = billable(tally);
            bump(projects, folder, b);
            bump(models, model, b);
            bump(providers, provider, b);
          }
    }
    const inRange = Object.entries(this.sessions).filter(([, s]) => s.lastTs >= startMs);
    const ranked = (m: Map<string, number>) =>
      [...m].filter(([, b]) => b > 0).sort((a, b) => b[1] - a[1]);
    return {
      range,
      scanning: this.busy,
      ...this.period(dates),
      ...(span && {
        prev: this.period(dayRange(addDays(dates[0], -span), addDays(dates[0], -1))),
      }),
      compare: this.compare(today),
      kinds: (Object.entries(kinds) as Array<[UsageKind, number]>)
        .filter(([, b]) => b > 0)
        .sort((a, b) => b[1] - a[1])
        .map(([kind, billable]) => ({ kind, billable })),
      projects: ranked(projects)
        .slice(0, TOP_PROJECTS)
        .map(([name, billable]) => ({ name, billable })),
      models: ranked(models).map(([model, billable]) => ({ model, billable })),
      providers: ranked(providers).map(([provider, billable]) => ({ provider, billable })),
      top: inRange
        .sort((a, b) => billable(b[1].tally) - billable(a[1].tally))
        .slice(0, TOP_SESSIONS)
        .map(([key, s]) => this.row(key, s)),
    };
  }

  /** Daily tallies and totals of some consecutive dates. */
  private period(dates: string[]): Pick<UsageLoaded, 'days' | 'totals'> {
    const from = dayStart(dates[0]);
    const to = dayStart(addDays(dates[dates.length - 1], 1));
    const active = new Map(dates.map((d) => [d, new Set(Object.keys(this.work[d]?.s ?? {}))]));
    let sessions = 0;
    for (const [key, s] of Object.entries(this.sessions)) {
      active.get(dayKey(s.lastTs))?.add(key); // also sessions whose transcript is gone
      if (s.lastTs >= from && (s.firstTs || s.lastTs) < to) sessions++;
    }
    const sum = zero();
    const days = dates.map((day) => {
      const t = zero();
      for (const f of Object.values(this.days[day] ?? {}))
        for (const m of Object.values(f)) for (const p of Object.values(m)) addTo(t, p);
      addTo(sum, t);
      return { day, ...t, sessions: active.get(day)?.size ?? 0 };
    });
    return { days, totals: { billable: billable(sum), ...sum, sessions } };
  }

  /** Tokens per day: this week (from Monday) and month so far, the whole ones before them. */
  private compare(today: string): UsageLoaded['compare'] {
    const perDay = (from: string, to: string) => this.period(dayRange(from, to)).days.map(billable);
    const monday = addDays(today, -((new Date(dayStart(today)).getDay() + 6) % 7));
    const first = `${today.slice(0, 8)}01`;
    const lastMonth = addDays(first, -1);
    return {
      week: { cur: perDay(monday, today), prev: perDay(addDays(monday, -7), addDays(monday, -1)) },
      month: {
        cur: perDay(first, today),
        prev: perDay(`${lastMonth.slice(0, 8)}01`, lastMonth),
      },
    };
  }

  private addWork(ts: number, key: string, k: Shares): void {
    const w = (this.work[dayKey(ts)] ??= { k: {}, s: nul() });
    w.s[key] = 1;
    addShares(w.k, k);
  }

  /** A file folded before tokens had kinds: fold what was already read again, once, for them. */
  private async backfillKinds(e: FileEntry, file: string): Promise<void> {
    const f = newFold(e.fold.provider);
    const found: Array<[number, Shares]> = [];
    const now = this.now();
    try {
      await this.eachLine(file, e.offset, (line) => {
        const r = foldLine(f, line, now);
        if (r?.k) found.push([r.kts ?? r.ts, r.k]);
      });
    } catch {
      return; // unreadable now: the next scan tries again
    }
    for (const [ts, k] of found) this.addWork(ts, e.key, k);
    e.fold.kinds = f.kinds;
    this.dirty = true;
  }

  /** Every whole line of a file's first `size` bytes, yielding between chunks. */
  private async eachLine(file: string, size: number, use: (line: string) => void): Promise<void> {
    let pending: Buffer = Buffer.alloc(0); // whole bytes: no UTF-8 split across chunks
    let pos = 0;
    const fh = await fs.promises.open(file, 'r');
    try {
      while (pos < size) {
        const buf = Buffer.alloc(Math.min(this.chunk, size - pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const data = Buffer.concat([pending, buf.subarray(0, bytesRead)]);
        const end = data.lastIndexOf(10) + 1;
        pending = data.subarray(end);
        for (const line of data.subarray(0, end).toString('utf8').split('\n')) if (line) use(line);
        await yieldLoop();
      }
    } finally {
      await fh.close();
    }
  }

  private addAct(s: SessionEntry, e: FileEntry, from: Activity, to: Activity): void {
    const a = (s.act ??= { ms: 0, tools: 0, edits: 0 });
    if (!e.sub) a.ms += to.ms - from.ms;
    a.tools += to.tools - from.tools;
    a.edits += to.edits - from.edits;
  }

  /** A file folded before activity existed: count it over what was already read, once. */
  private async backfill(e: FileEntry, file: string): Promise<void> {
    const act = newActivity();
    e.fold.act = act; // set first: a failed read is not retried (ponytail: undercounts that file)
    const s = this.sessions[e.key];
    // Spans folded before 1.0.65 took undated lines as the scan time: redo them from dated ones.
    let first = 0;
    let last = 0;
    try {
      await this.eachLine(file, e.offset, (line) => {
        const ts = foldRaw(act, e.fold.provider, line);
        if (ts === undefined) return;
        if (!first || ts < first) first = ts;
        if (ts > last) last = ts;
      });
    } catch {
      // gone: keep what was counted
    }
    if (last) {
      e.fold.firstTs = first;
      e.fold.lastTs = last;
    }
    if (s) {
      this.addAct(s, e, newActivity(), act);
      const folds = Object.values(this.files).filter(
        (f) => !f.skip && f.key === e.key && f.fold.lastTs,
      );
      if (folds.length) {
        s.firstTs = Math.min(...folds.map((f) => f.fold.firstTs || f.fold.lastTs));
        s.lastTs = Math.max(...folds.map((f) => f.fold.lastTs));
      }
    }
    this.dirty = true;
  }

  /** Sessions whose title or folder contains `q` (all when empty), newest first. */
  find(q: string): { sessions: SessionRow[]; more: boolean } {
    const needle = q.trim().toLowerCase();
    const all = Object.entries(this.sessions)
      .filter(
        ([, s]) =>
          s.mainFile &&
          (!needle ||
            s.title.toLowerCase().includes(needle) ||
            s.folder.toLowerCase().includes(needle)),
      )
      .sort((a, b) => b[1].lastTs - a[1].lastTs);
    return {
      sessions: all.slice(0, USAGE_FIND_MAX).map(([key, s]) => this.row(key, s)),
      more: all.length > USAGE_FIND_MAX,
    };
  }

  /** Sessions whose prompts or replies contain `q`, newest first, each with a snippet of its
   *  latest match. One page stops at USAGE_SEARCH_MAX_HITS sessions or USAGE_SEARCH_MAX_BYTES
   *  read (`more`, `next` = the cursor to pass as `after` for the next page: sessions older
   *  than the last one read), or when `stale()` says a newer search replaced this one. */
  async search(
    q: string,
    stale: () => boolean,
    after?: string,
  ): Promise<{ sessions: SessionRow[]; more: boolean; next?: string }> {
    const needle = q.trim().toLowerCase();
    const out: SessionRow[] = [];
    if (!needle) return { sessions: out, more: false };
    const [ts, key] = parseCursor(after);
    const order = Object.entries(this.sessions)
      .filter(
        ([k, s]) =>
          s.mainFile && (ts === undefined || s.lastTs < ts || (s.lastTs === ts && k < key!)),
      )
      .sort((a, b) => b[1].lastTs - a[1].lastTs || (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0));
    let budget = USAGE_SEARCH_MAX_BYTES;
    let next: string | undefined;
    for (const [k, s] of order) {
      if (stale()) return { sessions: out, more: false };
      if (out.length >= USAGE_SEARCH_MAX_HITS || budget <= 0)
        return { sessions: out, more: true, next };
      let size: number;
      try {
        size = (await fs.promises.stat(s.mainFile!)).size;
      } catch {
        next = s.lastTs.toString() + ':' + k;
        continue; // deleted
      }
      // A file over what is left waits for the next page, unless the page has read nothing yet.
      if (size > budget && budget < USAGE_SEARCH_MAX_BYTES)
        return { sessions: out, more: true, next };
      budget -= size;
      const snippet = await snippetIn(s.provider, s.mainFile!, needle, stale).catch(
        () => undefined,
      );
      next = s.lastTs.toString() + ':' + k;
      if (snippet !== undefined) out.push({ ...this.row(k, s), snippet });
      await yieldLoop();
    }
    return { sessions: out, more: false };
  }

  private row(key: string, s: SessionEntry): SessionRow {
    return {
      key,
      provider: s.provider,
      title: s.title,
      folder: s.folder,
      ...(s.mainFile &&
        this.files[s.mainFile]?.fold.cwd && { cwd: this.files[s.mainFile].fold.cwd }),
      lastTs: s.lastTs,
      billable: billable(s.tally),
      exists: !!s.mainFile && fs.existsSync(s.mainFile),
      ...(s.act && {
        activeMin: Math.round(s.act.ms / 60_000),
        tools: s.act.tools,
        edits: s.act.edits,
      }),
    };
  }

  /** A path under one of the roots → how to read it; undefined = outside the roots (never read). */
  private classify(file: string): Candidate | undefined {
    const { claude, codex } = this.roots();
    const rel = (root: string) => {
      const r = path.relative(root, file);
      return r && !r.startsWith('..') && !path.isAbsolute(r) && r.endsWith('.jsonl')
        ? r.split(path.sep)
        : undefined;
    };
    for (const root of claude) {
      const p = rel(root);
      if (p?.length === 2) return { file, provider: 'claude', key: path.basename(p[1], '.jsonl') };
      if (p?.length === 4 && p[2] === 'subagents')
        return { file, provider: 'claude', key: p[1], sub: true };
    }
    for (const root of codex) if (rel(root)) return { file, provider: 'codex' };
    return undefined;
  }

  private bucket(ts: number, fold: FileFold, model: string): Tally {
    const m = (this.days[dayKey(ts)] ??= nul());
    const f = (m[folderOf(fold.cwd) || '?'] ??= nul());
    const mm = (f[model || 'unknown'] ??= nul());
    return (mm[fold.provider] ??= zero());
  }

  /** Reads the appended whole lines of one file. True when it folded anything. */
  private async ingest(c: Candidate): Promise<boolean> {
    if (this.inFlight.has(c.file)) return false; // another caller is reading it right now
    this.inFlight.add(c.file);
    try {
      return await this.ingestFile(c);
    } finally {
      this.inFlight.delete(c.file);
    }
  }

  private async ingestFile(c: Candidate): Promise<boolean> {
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(c.file);
    } catch {
      return false;
    }
    let e = this.files[c.file];
    if (e?.skip) {
      // ponytail: a tombstone follows the file's size without reading it (the other root's copy
      // is the one counted); a grown file never un-skips.
      if (st.size !== e.size) {
        e.size = st.size;
        e.mtimeMs = st.mtimeMs;
        this.dirty = true;
      }
      return false;
    }
    // A shrunk file is re-read from 0 below: backfilling its old offset would count it twice.
    if (e && !e.fold.act && st.size >= e.offset) await this.backfill(e, c.file);
    if (e && !e.fold.kinds && st.size >= e.offset) await this.backfillKinds(e, c.file);
    if (e && st.size === e.size) return false;
    if (e && st.size < e.offset) {
      // rewritten: take the old fold back out (ponytail: all of it from the day of its last line)
      const s = this.sessions[e.key];
      if (s && e.fold.act) this.addAct(s, e, e.fold.act, newActivity());
      const neg = {
        input: -e.fold.total.input,
        output: -e.fold.total.output,
        cacheCreate: -e.fold.total.cacheCreate,
        cacheRead: -e.fold.total.cacheRead,
      };
      addTo(this.bucket(e.fold.lastTs || this.now(), e.fold, e.fold.model), neg);
      if (s) addTo(s.tally, neg);
      if (e.fold.kinds)
        addShares(
          (this.work[dayKey(e.fold.lastTs || this.now())] ??= { k: {}, s: nul() }).k,
          e.fold.kinds.sum,
          -1,
        );
      e.fold = newFold(e.fold.provider);
      e.offset = 0;
    }
    let any = false;
    let fh: fs.promises.FileHandle;
    try {
      fh = await fs.promises.open(c.file, 'r');
    } catch {
      return false;
    }
    try {
      let pos = e?.offset ?? 0;
      let pending: Buffer = Buffer.alloc(0); // bytes after the last newline (whole bytes: no split UTF-8)
      while (pos < st.size) {
        const buf = Buffer.alloc(Math.min(this.chunk, st.size - pos));
        const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
        if (!bytesRead) break;
        pos += bytesRead;
        const data = Buffer.concat([pending, buf.subarray(0, bytesRead)]);
        const end = data.lastIndexOf(10) + 1;
        pending = data.subarray(end);
        if (!end) continue;
        if (!e) {
          const made = this.register(c, data.subarray(0, data.indexOf(10)).toString('utf8'));
          if (!made) {
            this.files[c.file] = {
              size: st.size,
              mtimeMs: st.mtimeMs,
              offset: st.size,
              key: c.key ?? '',
              fold: newFold(c.provider),
              skip: true,
            };
            this.dirty = true;
            return false;
          }
          e = made;
        }
        if (this.fold(e, c.file, data.subarray(0, end))) any = true;
        e.offset += end;
        await yieldLoop(); // a huge transcript must not block the event loop
      }
    } catch {
      // vanished mid-read: what was folded is kept (offset only moved past whole lines)
    } finally {
      await fh.close();
    }
    if (e) {
      e.size = st.size;
      e.mtimeMs = st.mtimeMs;
      this.dirty = true;
    }
    return any;
  }

  /** New file: pick its session key and take its entry, unless the same file is tracked via another root. */
  private register(c: Candidate, firstLine: string): FileEntry | undefined {
    let key = c.key;
    let sub = c.sub;
    if (!key) {
      const meta = codexSessionMeta(firstLine);
      key = meta ? (meta.parentId ?? meta.id) : path.basename(c.file, '.jsonl');
      if (meta?.parentId) sub = true;
    }
    const base = path.basename(c.file);
    for (const [f, o] of Object.entries(this.files))
      if (!o.skip && o.key === key && path.basename(f) === base) return undefined;
    return (this.files[c.file] = {
      size: 0,
      mtimeMs: 0,
      offset: 0,
      key,
      ...(sub ? { sub: true as const } : {}),
      fold: newFold(c.provider),
    });
  }

  private fold(e: FileEntry, file: string, whole: Buffer): boolean {
    const now = this.now();
    const s = (this.sessions[e.key] ??= {
      provider: e.fold.provider,
      folder: '',
      title: '',
      model: '',
      firstTs: 0,
      lastTs: 0,
      tally: zero(),
    });
    let any = false;
    const before = { ...(e.fold.act ?? newActivity()) };
    for (const line of whole.toString('utf8').split('\n')) {
      if (!line) continue;
      const r = foldLine(e.fold, line, now);
      if (!r) continue;
      any = true;
      addTo(this.bucket(r.ts, e.fold, r.model || e.fold.model), r.d);
      addTo(s.tally, r.d);
      if (r.k) this.addWork(r.kts ?? r.ts, e.key, r.k);
    }
    if (e.fold.act) this.addAct(s, e, before, e.fold.act);
    const f = e.fold;
    if (f.firstTs && (!s.firstTs || f.firstTs < s.firstTs)) s.firstTs = f.firstTs;
    s.lastTs = Math.max(s.lastTs, f.lastTs);
    if (f.model) s.model = f.model;
    if (!e.sub) {
      s.mainFile = file;
      s.title = Array.from(f.title).slice(0, VIEW_TITLE_MAX).join('');
      if (f.cwd) s.folder = folderOf(f.cwd);
    } else if (!s.folder && f.cwd) s.folder = folderOf(f.cwd);
    return any;
  }
}

/** One line into an activity (backfill: no token tally); its own time, if dated. */
function foldRaw(a: Activity, provider: Provider, line: string): number | undefined {
  if (!line) return undefined;
  try {
    const r = JSON.parse(line) as unknown;
    if (!r || typeof r !== 'object') return undefined;
    const o = r as Record<string, unknown>;
    foldActivity(a, provider, o);
    const ts = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN;
    return Number.isFinite(ts) ? ts : undefined;
  } catch {
    return undefined; // not JSON
  }
}

/** The latest prompt/reply of a transcript containing `needle` (lower case): ±context chars. */
const parseCursor = (c?: string): [number | undefined, string | undefined] => {
  const m = c ? /^(\d+):(.+)$/.exec(c) : null;
  return m ? [Number(m[1]), m[2]] : [undefined, undefined];
};

/** The latest match in a transcript, read in USAGE_SEARCH_CHUNK_BYTES pieces of whole lines so
 *  a huge session is searched without holding it (or the event loop) at once. */
async function snippetIn(
  provider: Provider,
  file: string,
  needle: string,
  stale: () => boolean,
): Promise<string | undefined> {
  const fh = await fs.promises.open(file, 'r');
  const decoder = new StringDecoder('utf8');
  const buf = Buffer.alloc(USAGE_SEARCH_CHUNK_BYTES);
  let carry = '';
  let found: string | undefined;
  try {
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, null);
      const text = carry + (bytesRead ? decoder.write(buf.subarray(0, bytesRead)) : decoder.end());
      const cut = bytesRead ? text.lastIndexOf('\n') + 1 : text.length;
      carry = text.slice(cut);
      found = findSnippet(provider, text.slice(0, cut), needle) ?? found;
      if (!bytesRead || stale()) return found;
      await yieldLoop();
    }
  } finally {
    await fh.close();
  }
}

export function findSnippet(provider: Provider, text: string, needle: string): string | undefined {
  // Cheap rejects on the raw JSON lines: the needle as JSON escapes it (quotes, backslashes).
  const raw = JSON.stringify(needle).slice(1, -1);
  if (!text.toLowerCase().includes(raw)) return undefined;
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].toLowerCase().includes(raw)) continue;
    for (const e of parseLines(provider, [lines[i]]).reverse()) {
      if (e.kind !== 'user' && e.kind !== 'assistant') continue;
      const flat = e.text.replace(/\s+/g, ' ');
      const at = flat.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      const from = Math.max(0, at - USAGE_SNIPPET_CONTEXT);
      const to = Math.min(flat.length, at + needle.length + USAGE_SNIPPET_CONTEXT);
      return `${from > 0 ? '…' : ''}${flat.slice(from, to)}${to < flat.length ? '…' : ''}`;
    }
  }
  return undefined;
}

/** Transcript source for the popout: `usage:<key>` = a finished session out of the index (the
 *  key is only looked up, never used as a path); any other id goes to the live scanner. */
export function usageTranscriptSource(
  scanner: { transcriptOf(id: string): TranscriptSource | undefined },
  usage: Pick<UsageIndex, 'fileOf' | 'keyOf' | 'resumeOf'>,
): { transcriptOf(id: string): TranscriptSource | undefined } {
  return {
    transcriptOf: (id) => {
      if (!id.startsWith('usage:')) {
        const src = scanner.transcriptOf(id);
        // A shell's own output (`parse`) is no session to resume.
        const key = src && !src.parse ? usage.keyOf(src.file) : undefined;
        const resume = key ? usage.resumeOf(key) : undefined;
        return src && resume ? { ...src, resume } : src;
      }
      const key = id.slice('usage:'.length);
      const f = usage.fileOf(key);
      const resume = usage.resumeOf(key);
      return f && { ...f, kind: 'main', num: 0, ...(resume && { resume }) };
    },
  };
}
