import type { CSSProperties, ReactNode, RefObject } from 'react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { OfficeAgent } from '../../../core/src/lan.js';
import type { TranscriptEntry } from '../../../core/src/messages.js';
import {
  ACTIVITY_STRIP_HEIGHT_PX,
  ACTIVITY_STRIP_MINUTES,
  ACTIVITY_STRIP_TICK_MS,
  CONTEXT_WARN_PCT,
  LAN_KIND_BADGES,
  LAN_PROVIDER_BADGE_FG,
  LAN_PROVIDER_COLORS,
  LEGEND_GAP_PX,
  LEGEND_MAP_H_PX,
  TRANSCRIPT_FOLD_LINES,
  TRANSCRIPT_JUMP_MARGIN_PX,
  TRANSCRIPT_MINIMAP_MIN_MARK_PX,
  TRANSCRIPT_MINIMAP_WIDTH_PX,
  TRANSCRIPT_ZOOM_DEFAULT,
  TRANSCRIPT_ZOOM_KEY,
  TRANSCRIPT_ZOOM_MAX,
  TRANSCRIPT_ZOOM_MIN,
  TRANSCRIPT_ZOOM_STEP,
} from '../constants.js';
import { t, useLang } from '../i18n.js';
import { isPromptEntry, type MapMark, mapMark, STRIP_ORDER, stripCells } from './activityStrip.js';
import { badgeColors } from './badgeColors.js';
import type { Family } from './highlight.js';
import { highlight, languageOf } from './highlight.js';
import { SignalText } from './SignalText.js';
import type { TranscriptState, TranscriptStatus } from './transcript.js';
import { clampZoom, contextText, foldText, isAtBottom, jumpTarget } from './transcript.js';
import {
  headingText,
  prettyResult,
  splitFences,
  splitInline,
  toolFields,
} from './transcriptFormat.js';

const BYTES_PER_KB = 1024;
const PRE = 'm-0 px-8 py-6 font-mono text-xs leading-relaxed pixel-scrollbar border-2 [tab-size:2]';
/** Code from a reply keeps its lines (scrolls sideways); tool input / output wraps to the panel. */
const PRE_LINES = 'whitespace-pre overflow-x-auto';
const PRE_WRAP = 'whitespace-pre-wrap break-words';
const CODE_STYLE = { background: 'var(--transcript-code-bg)' };

export interface TranscriptPanelProps {
  state: TranscriptState;
  /** What the agent is doing now, and (working) its activity line. */
  status: TranscriptStatus;
  activity: string;
  /** Its live view (elapsed time, task count, failure), when it is in the office. */
  agent?: OfficeAgent;
  onClose(): void;
  onLoadEarlier(): void;
  /** Text to find (a session search hit): matching entries are marked, earlier pages load until
   *  one is found, and the latest one is scrolled to. */
  find?: string;
}

/**
 * One of my agents' full session transcript, filling its popout window: header (badge, #n,
 * provider, title, folder, zoom, ×), a
 * status line, then every entry. Opens at the bottom, follows new entries while scrolled
 * to the bottom (else a "new below" button), loads earlier pages at the top (and by
 * itself while it does not fill the panel) and keeps the reading position when they
 * arrive. Memoized.
 */
export const TranscriptPanel = memo(function TranscriptPanel({
  state,
  status,
  activity,
  agent,
  onClose,
  onLoadEarlier,
  find: findInit,
}: TranscriptPanelProps) {
  useLang();
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const prev = useRef({ len: 0, start: 0 });
  /** scrollHeight at the last layout: an earlier page shifts the view by what it added. */
  const lastHeight = useRef(0);
  const [newBelow, setNewBelow] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const { info, entries } = state;
  const [zoom, setZoom] = useState(readZoom);
  const changeZoom = (z: number) => {
    const v = clampZoom(z);
    setZoom(v);
    store(TRANSCRIPT_ZOOM_KEY, String(v));
  };

  // Entries changed: keep the reading position, follow the bottom, or flag new ones below.
  const { start, error, more, loading } = state;
  const len = entries.length;
  // Entry keys stay with their entry when an earlier page goes in on top (open folds stay put).
  const [keys, setKeys] = useState({ start, len, base: 0 });
  if (keys.start !== start || keys.len !== len) {
    const added = start < keys.start ? len - keys.len : 0;
    setKeys({ start, len, base: keys.base + added });
  }
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const p = prev.current;
    if (p.len > 0 && start < p.start) {
      // Earlier entries went in on top: keep the one being read in place.
      el.scrollTop += el.scrollHeight - lastHeight.current;
    } else if (atBottom.current) {
      el.scrollTop = el.scrollHeight;
    } else if (len > p.len) {
      setNewBelow(true);
    }
    prev.current = { len, start };
    // No scrollbar yet, so no scroll to the top: fetch the earlier page now.
    if (more && !loading && el.scrollHeight <= el.clientHeight) onLoadEarlier();
  }, [len, start, error, more, loading, onLoadEarlier, zoom, mapOpen]);
  // After every layout (declared last, so after the correction above).
  useLayoutEffect(() => {
    if (scroller.current) lastHeight.current = scroller.current.scrollHeight;
  });

  // Alt+↑/↓: previous / next prompt I typed (an earlier page is fetched past the first one).
  const [mineOnly, setMineOnly] = useState(false);
  const jumpRef = useRef<(dir: 1 | -1) => void>(() => {});
  const jumpTo = (sel: string, dir: 1 | -1) => {
    const el = scroller.current;
    if (!el) return;
    const top0 = el.getBoundingClientRect().top - el.scrollTop;
    const tops = [...el.querySelectorAll(sel)].map((n) => n.getBoundingClientRect().top - top0);
    const y = jumpTarget(tops, el.scrollTop, dir, TRANSCRIPT_JUMP_MARGIN_PX);
    if (y !== null) el.scrollTop = y;
    else if (dir < 0 && more && !loading) onLoadEarlier();
  };
  jumpRef.current = (dir) => jumpTo('[data-prompt]', dir);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      jumpRef.current(e.key === 'ArrowUp' ? -1 : 1);
    };
    // Capture phase: the panel's own onKeyDown stops propagation (keys never walk my avatar), so a
    // bubbling window listener never heard Alt+↑/↓ once the panel had focus.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // Find: mark matches, load earlier pages until one is there, then show the latest once.
  const [find, setFind] = useState(findInit?.trim().toLowerCase() ?? '');
  const isMatch = (e: TranscriptEntry) => !!find && e.text.toLowerCase().includes(find);
  const matches = useMemo(
    () => (find ? entries.filter((e) => e.text.toLowerCase().includes(find)).length : 0),
    [entries, find],
  );
  const shownFind = useRef(false);
  useEffect(() => {
    if (!find || shownFind.current || loading || !info) return;
    if (matches === 0) {
      if (more) onLoadEarlier();
      return;
    }
    shownFind.current = true;
    const hits = scroller.current?.querySelectorAll('[data-find]');
    const last = hits?.[hits.length - 1];
    if (last) {
      atBottom.current = false;
      last.scrollIntoView({ block: 'center' });
    }
  }, [find, matches, more, loading, info, onLoadEarlier]);
  const shell = info?.kind === 'shell';
  const mobile = document.documentElement.dataset.mobile === 'true';
  // The phone header hosts the map toggle (Mobile.tsx `mobile-header-slot`); found after mount.
  const [mapSlot, setMapSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (mobile) setMapSlot(document.getElementById('mobile-header-slot'));
  }, [mobile]);
  const shown = useMemo(
    () =>
      entries
        .map((e, i) => ({ e, i }))
        .filter(
          ({ e }) =>
            (e.text || e.kind === 'tool' || e.kind === 'result') && (!mineOnly || isPromptEntry(e)),
        ),
    [entries, mineOnly],
  );

  const toBottom = () => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
    setNewBelow(false);
  };

  return (
    <div
      data-transcript-panel={state.id}
      className="pixel-panel flex flex-col w-full h-full min-w-0 min-h-0"
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        // Keys pressed in the panel scroll it; they never move my avatar.
        e.stopPropagation();
        if (e.key === 'Escape') onClose();
      }}
    >
      <div className="flex items-center gap-6 px-8 py-4 border-b-2 border-border min-w-0 select-none">
        {info && (
          <>
            <span
              className="shrink-0 px-2 text-2xs font-bold leading-normal"
              style={badgeColors(info.kind)}
            >
              {LAN_KIND_BADGES[info.kind].text}
            </span>
            {info.num > 0 && <span className="shrink-0 text-sm font-bold">#{info.num}</span>}
            <span
              className="shrink-0 px-2 text-2xs font-bold leading-normal"
              style={{
                background: LAN_PROVIDER_COLORS[info.provider],
                color: LAN_PROVIDER_BADGE_FG,
              }}
            >
              {info.provider === 'claude' ? 'Claude' : 'Codex'}
            </span>
            <span className="truncate text-sm" title={info.title}>
              {info.title}
            </span>
            <span
              className="shrink-0 max-w-[30%] truncate text-xs text-text-muted"
              title={info.folder}
            >
              {info.folder}
            </span>
          </>
        )}
        {info && !shell && (
          <button
            type="button"
            aria-pressed={mineOnly}
            data-mine-only={mineOnly}
            title={t('transcript.mineOnlyTip')}
            onClick={() => setMineOnly((v) => !v)}
            className={`shrink-0 border-2 rounded-none px-6 py-1 text-xs cursor-pointer ${
              mineOnly
                ? 'bg-active-bg border-accent'
                : 'bg-btn-bg border-transparent hover:bg-btn-hover'
            }`}
          >
            {t('transcript.mineOnly')}
          </button>
        )}
        <ZoomControl zoom={zoom} onChange={changeZoom} />
        <button
          type="button"
          className="shrink-0 px-6 text-base text-text-muted hover:text-text cursor-pointer bg-transparent border-0"
          title={t('transcript.close')}
          aria-label={t('transcript.close')}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      {find && (
        <div
          data-find-bar
          className="flex items-center gap-6 px-8 py-2 border-b-2 border-border text-xs select-none"
        >
          <span className="truncate">{t('transcript.find', { q: find, n: String(matches) })}</span>
          {(['up', 'down'] as const).map((d) => (
            <button
              key={d}
              type="button"
              title={t(`transcript.find.${d}`)}
              aria-label={t(`transcript.find.${d}`)}
              onClick={() => jumpTo('[data-find]', d === 'up' ? -1 : 1)}
              className="shrink-0 px-6 bg-btn-bg border-0 cursor-pointer hover:bg-btn-hover"
            >
              {d === 'up' ? '↑' : '↓'}
            </button>
          ))}
          <button
            type="button"
            title={t('transcript.find.clear')}
            aria-label={t('transcript.find.clear')}
            onClick={() => setFind('')}
            className="ml-auto shrink-0 px-6 bg-transparent border-0 text-text-muted hover:text-text cursor-pointer"
          >
            ×
          </button>
        </div>
      )}
      <StatusBar status={status} activity={activity} agent={agent} context={state.context} />
      {info && info.kind !== 'shell' && <ActivityStrip entries={entries} more={state.more} />}
      {mobile && info && !shell && (
        <>
          {mapSlot &&
            createPortal(
              <button
                type="button"
                className="mobile-map-toggle"
                aria-expanded={mapOpen}
                aria-controls="session-map"
                onClick={() => setMapOpen(!mapOpen)}
              >
                {t('transcript.mapTitle')}
                <span aria-hidden="true">{mapOpen ? '▴' : '▾'}</span>
              </button>,
              mapSlot,
            )}
          <div id="session-map" className="mobile-map-panel" hidden={!mapOpen}>
            {mapOpen && <Minimap scroller={scroller} content={content} horizontal />}
          </div>
        </>
      )}
      <div className="relative flex-1 min-h-0">
        <div
          ref={scroller}
          tabIndex={0}
          className="absolute inset-y-0 left-0 overflow-y-auto pixel-scrollbar px-8 py-6 text-sm leading-normal"
          style={{ right: shell || mobile ? 0 : TRANSCRIPT_MINIMAP_WIDTH_PX }}
          onScroll={(e) => {
            const el = e.currentTarget;
            atBottom.current = isAtBottom(el.scrollTop, el.clientHeight, el.scrollHeight);
            if (atBottom.current) setNewBelow(false);
            lastHeight.current = el.scrollHeight;
            if (el.scrollTop === 0 && more && !loading) onLoadEarlier();
          }}
        >
          {/* Content zoom only (CSS zoom re-flows the text, unlike a transform). */}
          <div ref={content} className="flex flex-col gap-8" style={{ zoom: zoom / 100 }}>
            {loading && (
              <Note>{t(entries.length ? 'transcript.loadingEarlier' : 'transcript.loading')}</Note>
            )}
            {info && !more && !loading && <Note>{t('transcript.start')}</Note>}
            {info?.kind === 'shell' ? (
              <ShellOutput entries={entries} />
            ) : (
              shown.map(({ e, i }) => (
                <div
                  key={i - keys.base}
                  data-entry-kind={e.kind}
                  data-prompt={isPromptEntry(e) || undefined}
                  data-mark={mapMark(e) ?? ''}
                  data-find={isMatch(e) || undefined}
                  className={isMatch(e) ? 'outline-2 outline-accent outline-offset-2' : undefined}
                >
                  <Entry e={e} />
                </div>
              ))
            )}
            {error && <Note>{t(`transcript.${error}`)}</Note>}
          </div>
        </div>
        {!mobile && !shell && <Minimap scroller={scroller} content={content} />}
        {newBelow && (
          <button
            type="button"
            className="absolute left-1/2 -translate-x-1/2 bottom-8 pixel-panel px-8 py-2 text-xs cursor-pointer"
            onClick={toBottom}
          >
            {t('transcript.newBelow')}
          </button>
        )}
      </div>
    </div>
  );
});

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the setting just is not kept.
  }
}

function readZoom(): number {
  try {
    return clampZoom(Number(localStorage.getItem(TRANSCRIPT_ZOOM_KEY) ?? TRANSCRIPT_ZOOM_DEFAULT));
  } catch {
    return TRANSCRIPT_ZOOM_DEFAULT;
  }
}

const STATUS_COLOR: Record<TranscriptStatus, string> = {
  thinking: 'var(--transcript-status-thinking)',
  working: 'var(--transcript-status-working)',
  waiting: 'var(--transcript-status-waiting)',
  idle: 'var(--color-text-muted)',
  ended: 'var(--color-text-muted)',
};

/** The agent's live state under the header: a (pulsing while busy) dot and a label. */
function StatusBar({
  status,
  activity,
  agent,
  context,
}: {
  status: TranscriptStatus;
  activity: string;
  agent?: OfficeAgent;
  context?: { used: number; window: number };
}) {
  const ctx = context && contextText(context);
  const busy = status === 'thinking' || status === 'working' || status === 'waiting';
  return (
    <div
      role="status"
      data-transcript-status={status}
      className={`flex items-center gap-8 px-10 py-4 border-b-2 border-border text-base min-w-0 ${busy ? 'transcript-status-busy' : ''}`}
      style={{ '--status-color': STATUS_COLOR[status] } as CSSProperties}
    >
      <span
        className={`shrink-0 w-[10px] h-[10px] ${busy ? 'pixel-pulse' : ''}`}
        style={{ background: STATUS_COLOR[status] }}
      />
      <span className="shrink-0 font-bold" style={{ color: STATUS_COLOR[status] }}>
        {t(`transcript.status.${status}`)}
      </span>
      {status === 'working' && activity && (
        <span className="truncate text-sm text-text" title={activity}>
          {activity}
        </span>
      )}
      {((agent && status !== 'ended') || ctx) && (
        <span className="ml-auto shrink-0 flex items-center gap-8 text-sm">
          {agent && status !== 'ended' && <SignalText a={agent} />}
          {ctx && (
            <span
              data-context={ctx.pct}
              className="shrink-0 text-text-muted"
              title={t('transcript.context')}
              style={
                ctx.pct >= CONTEXT_WARN_PCT
                  ? { color: 'var(--transcript-status-waiting)', fontWeight: 'bold' }
                  : undefined
              }
            >
              {t('transcript.context')} {ctx.text}
            </span>
          )}
        </span>
      )}
    </div>
  );
}

const markColor = (m: MapMark) => (m === 'reply' ? 'var(--color-text-muted)' : `var(--strip-${m})`);
/** On the minimap a reply has its own mark, so `think` there is thinking alone. */
const markLabel = (m: MapMark) =>
  t(m === 'reply' ? 'strip.reply' : m === 'think' ? 'strip.thinking' : `strip.${m}`);
/** Minimap marks in legend order (what a prompt, a reply and each work kind look like). */
const MAP_LEGEND: readonly MapMark[] = [
  'user',
  'reply',
  ...STRIP_ORDER.filter((c) => c !== 'user'),
];

/** An instant tooltip (no native `title` delay): a heading, then each colour and what it means. */
function Legend({
  head,
  items,
  style,
}: {
  head: string;
  items: ReadonlyArray<{ color: string; label: string; on?: boolean }>;
  style: CSSProperties;
}) {
  return (
    <div
      data-legend
      className="absolute z-20 pixel-panel px-8 py-6 text-xs pointer-events-none whitespace-nowrap flex flex-col gap-3"
      style={style}
    >
      <div className="font-bold">{head}</div>
      {items.map((x) => (
        <div key={x.label} className={`flex items-center gap-6 ${x.on ? 'font-bold' : ''}`}>
          <span
            className="shrink-0 w-[10px] h-[10px] border border-border"
            style={{ background: x.color }}
          />
          {x.label}
        </div>
      ))}
    </div>
  );
}

/** The loaded session on one strip beside the entries: a mark per entry where it sits, the
 *  view's window over it; click or drag to move there. Re-measured whenever the content's
 *  size changes (pages, folds, zoom, filter). */
function Minimap({
  scroller,
  content,
  horizontal = false,
}: {
  scroller: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  horizontal?: boolean;
}) {
  const [marks, setMarks] = useState<Array<{ top: number; h: number; m: MapMark }>>([]);
  const [view, setView] = useState({ top: 0, h: 1 });
  useEffect(() => {
    const el = scroller.current;
    const box = content.current;
    if (!el || !box) return;
    const measure = () => {
      const H = el.scrollHeight || 1;
      const top0 = el.getBoundingClientRect().top - el.scrollTop;
      const next: typeof marks = [];
      for (const n of box.querySelectorAll<HTMLElement>('[data-mark]')) {
        const m = n.dataset.mark as MapMark | '';
        if (!m) continue;
        const r = n.getBoundingClientRect();
        next.push({ top: (r.top - top0) / H, h: r.height / H, m });
      }
      setMarks(next);
      setView({ top: el.scrollTop / H, h: el.clientHeight / H });
    };
    const onScroll = () => {
      const H = el.scrollHeight || 1;
      setView({ top: el.scrollTop / H, h: el.clientHeight / H });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    ro.observe(el);
    el.addEventListener('scroll', onScroll);
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, [scroller, content]);
  /** Hovered spot (0..1 down the strip), for the legend and its "under the pointer" mark. */
  const [hover, setHover] = useState<number | null>(null);
  const under =
    hover === null
      ? undefined
      : marks.find((k) => hover >= k.top && hover <= k.top + Math.max(k.h, 0.004))?.m;
  const go = (e: React.PointerEvent) => {
    const el = scroller.current;
    if (!el) return;
    const r = e.currentTarget.getBoundingClientRect();
    const f = (e.clientY - r.top) / r.height;
    el.scrollTop = f * el.scrollHeight - el.clientHeight / 2;
  };
  if (horizontal) {
    const progress = view.h < 1 ? Math.round((1000 * view.top) / (1 - view.h)) : 0;
    return (
      <>
        <p id="session-map-help">{t('transcript.mapHelp')}</p>
        <div className="mobile-map-track" data-transcript-minimap>
          {marks.map((mark, i) => (
            <span
              key={i}
              aria-hidden="true"
              style={{
                left: `${mark.top * 100}%`,
                width: `max(1px, ${mark.h * 100}%)`,
                background: markColor(mark.m),
              }}
            />
          ))}
          <span
            className="mobile-map-viewport"
            aria-hidden="true"
            style={{ left: `${view.top * 100}%`, width: `${view.h * 100}%` }}
          />
          <input
            type="range"
            min={0}
            max={1000}
            value={progress}
            aria-label={t('transcript.mapTitle')}
            aria-describedby="session-map-help"
            aria-valuetext={`${Math.round(progress / 10)}%`}
            disabled={view.h >= 1}
            style={{ '--map-thumb': `${view.h * 100}%` } as CSSProperties}
            onChange={(e) => {
              const el = scroller.current;
              if (el)
                el.scrollTop =
                  (e.currentTarget.valueAsNumber / 1000) * (el.scrollHeight - el.clientHeight);
            }}
          />
        </div>
        <ul className="mobile-map-legend">
          {MAP_LEGEND.map((m) => (
            <li key={m}>
              <i aria-hidden="true" style={{ background: markColor(m) }} />
              {markLabel(m)}
            </li>
          ))}
        </ul>
      </>
    );
  }
  return (
    <div
      data-transcript-minimap
      className="absolute inset-y-0 right-0 cursor-pointer touch-none border-l-2 border-border"
      style={{ width: TRANSCRIPT_MINIMAP_WIDTH_PX, background: 'var(--strip-none)' }}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        go(e);
      }}
      onPointerMove={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        setHover((e.clientY - r.top) / r.height);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) go(e);
      }}
      onPointerLeave={() => setHover(null)}
    >
      {hover !== null && (
        <Legend
          head={
            under ? `${t('transcript.minimap')} · ${markLabel(under)}` : t('transcript.minimap')
          }
          items={MAP_LEGEND.map((m) => ({
            color: markColor(m),
            label: markLabel(m),
            on: m === under,
          }))}
          style={{
            right: `calc(100% + ${String(LEGEND_GAP_PX)}px)`,
            top: `min(${String(hover * 100)}%, calc(100% - ${String(LEGEND_MAP_H_PX)}px))`,
          }}
        />
      )}
      {marks.map((k, i) => (
        <span
          key={i}
          className="absolute left-0 right-0"
          style={{
            top: `${k.top * 100}%`,
            height: `max(${k.h * 100}%, ${TRANSCRIPT_MINIMAP_MIN_MARK_PX}px)`,
            background: markColor(k.m),
          }}
        />
      ))}
      <span
        className="absolute left-0 right-0 pointer-events-none border-2"
        style={{
          top: `${view.top * 100}%`,
          height: `${Math.min(1, view.h) * 100}%`,
          borderColor: 'var(--color-accent)',
        }}
      />
    </div>
  );
}

/** The last ACTIVITY_STRIP_MINUTES of this transcript, one cell per minute (hover = what). */
function ActivityStrip({ entries, more }: { entries: readonly TranscriptEntry[]; more: boolean }) {
  // The clock for the cells: ticks on its own, so an idle session's strip keeps sliding.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ACTIVITY_STRIP_TICK_MS);
    return () => clearInterval(timer);
  }, []);
  const cells = stripCells(entries, now, ACTIVITY_STRIP_MINUTES, more);
  const first = Math.floor(now / 60_000) - ACTIVITY_STRIP_MINUTES + 1;
  const clock = (m: number) =>
    new Date(m * 60_000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const [hover, setHover] = useState<number | null>(null);
  const cell = hover === null ? undefined : (cells[hover] ?? 'none');
  return (
    <div
      data-activity-strip
      className="relative flex gap-1 px-10 py-3 border-b-2 border-border"
      onPointerLeave={() => setHover(null)}
    >
      {hover !== null && (
        <Legend
          head={`${t('strip.title', { n: String(ACTIVITY_STRIP_MINUTES) })} · ${clock(first + hover)} ${t(`strip.${cell ?? 'none'}`)}`}
          items={STRIP_ORDER.map((c) => ({
            color: `var(--strip-${c})`,
            label: t(`strip.${c}`),
            on: c === cell,
          }))}
          style={{ top: `calc(100% + ${String(LEGEND_GAP_PX)}px)`, left: 10 }}
        />
      )}
      {cells.map((c, i) => (
        <span
          key={i}
          data-strip={c ?? 'none'}
          className="flex-1"
          onPointerEnter={() => setHover(i)}
          style={{
            height: ACTIVITY_STRIP_HEIGHT_PX,
            background:
              c === 'unknown'
                ? 'repeating-linear-gradient(90deg, var(--strip-none) 0 2px, transparent 2px 4px)'
                : `var(--strip-${c ?? 'none'})`,
          }}
        />
      ))}
    </div>
  );
}

/** Content zoom: a slider and its percentage; click the number to type an exact one. */
function ZoomControl({ zoom, onChange }: { zoom: number; onChange(z: number): void }) {
  const [typing, setTyping] = useState<string | null>(null);
  const fill = ((zoom - TRANSCRIPT_ZOOM_MIN) / (TRANSCRIPT_ZOOM_MAX - TRANSCRIPT_ZOOM_MIN)) * 100;
  const commit = () => {
    if (typing !== null && typing.trim() !== '') onChange(Number(typing));
    setTyping(null);
  };
  return (
    <div className="ml-auto shrink-0 flex items-center gap-4">
      <input
        type="range"
        min={TRANSCRIPT_ZOOM_MIN}
        max={TRANSCRIPT_ZOOM_MAX}
        step={TRANSCRIPT_ZOOM_STEP}
        value={zoom}
        aria-label={t('transcript.zoom')}
        title={t('transcript.zoom')}
        className="pixel-range w-[72px]"
        style={{ '--range-fill': `${fill}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(TRANSCRIPT_ZOOM_DEFAULT)}
      />
      {typing === null ? (
        <button
          type="button"
          className="w-[44px] text-right text-xs tabular-nums text-text-muted hover:text-text cursor-text bg-transparent border-0 p-0"
          title={t('transcript.zoomType')}
          aria-label={t('transcript.zoomType')}
          onClick={() => setTyping(String(zoom))}
        >
          {zoom}%
        </button>
      ) : (
        <input
          type="number"
          autoFocus
          min={TRANSCRIPT_ZOOM_MIN}
          max={TRANSCRIPT_ZOOM_MAX}
          value={typing}
          aria-label={t('transcript.zoomType')}
          className="w-[44px] px-2 text-right text-xs bg-bg-dark text-text border-2 border-border outline-none"
          onChange={(e) => setTyping(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={commit}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') commit();
            else if (e.key === 'Escape') setTyping(null);
          }}
        />
      )}
    </div>
  );
}

function Note({ children }: { children: string }) {
  return <div className="text-center text-xs text-text-muted">{children}</div>;
}

function Entry({ e }: { e: TranscriptEntry }) {
  if (!e.text && e.kind !== 'tool' && e.kind !== 'result') return null;
  const label = t(`transcript.kind.${e.kind}`);
  const clipped = e.clipped ? (
    <span className="block text-xs text-text-muted">
      {t('transcript.clipped', { kb: String(Math.ceil(e.clipped / BYTES_PER_KB)) })}
    </span>
  ) : null;
  switch (e.kind) {
    case 'user':
      return (
        <div
          className="mt-8 px-8 py-6 border-l-4 flex flex-col gap-4"
          style={{
            background: 'var(--transcript-user-bg)',
            borderColor: 'var(--transcript-user-border)',
          }}
        >
          <span className={LABEL} style={{ color: 'var(--transcript-user-border)' }}>
            {label}
          </span>
          <Rich text={e.text} />
          {clipped}
        </div>
      );
    case 'assistant':
      return (
        <div title={label} className="flex flex-col gap-6">
          <Rich text={e.text} />
          {clipped}
        </div>
      );
    case 'thinking':
    case 'meta':
      return <Muted label={label} text={e.text} clipped={clipped} />;
    case 'tool':
      return (
        <div title={label} className="flex flex-col gap-3 items-start">
          <span
            className="px-4 text-2xs font-bold leading-normal"
            style={{ background: 'var(--transcript-chip-bg)', color: 'var(--transcript-chip-fg)' }}
          >
            {e.tool ?? label}
          </span>
          <ToolInput text={e.text} tool={e.tool} />
          {clipped}
        </div>
      );
    case 'result':
      return (
        <div title={label} className="flex flex-col gap-2 items-start">
          <span
            className={LABEL}
            style={{ color: e.error ? 'var(--transcript-error-border)' : undefined }}
          >
            ↳ {label}
          </span>
          <Code text={prettyResult(e.text)} error={e.error === true} />
          {clipped}
        </div>
      );
    default:
      return null;
  }
}

/** A shell: its output as one terminal block (Codex: the polls that read it, muted). */
function ShellOutput({ entries }: { entries: TranscriptEntry[] }) {
  if (!entries.length) return <Note>{t('transcript.shellEmpty')}</Note>;
  return (
    <pre className={`${PRE} ${PRE_WRAP}`} style={{ ...CODE_STYLE, borderColor: 'transparent' }}>
      {entries.map((e, i) =>
        e.kind === 'tool' ? (
          <span key={i} className="block" style={{ color: 'var(--syntax-com)' }}>
            {`▸ ${e.text.split('\n')[0]}`}
          </span>
        ) : (
          <span
            key={i}
            className="block"
            style={e.error ? { color: 'var(--transcript-error-border)' } : undefined}
          >
            {e.text}
          </span>
        ),
      )}
    </pre>
  );
}

const LABEL = 'text-2xs font-bold uppercase tracking-wide text-text-muted';

/** Prose with ``` code blocks, `inline code`, **bold** and # headings; line breaks kept. */
function Rich({ text }: { text: string }) {
  const blocks = useMemo(() => splitFences(text), [text]);
  return (
    <>
      {blocks.map((b, i) =>
        b.kind === 'code' ? (
          <Code key={i} text={b.text} lang={b.lang} family={languageOf(b.lang)} keepLines />
        ) : (
          <div key={i} className="whitespace-pre-wrap break-words leading-relaxed">
            {b.text.split('\n').map((line, j) => {
              const h = headingText(line);
              return (
                <span
                  key={j}
                  className={h ? 'block font-bold text-base mt-4' : 'block min-h-[1lh]'}
                >
                  <Marks text={h ?? line} />
                </span>
              );
            })}
          </div>
        ),
      )}
    </>
  );
}

function Marks({ text }: { text: string }) {
  return (
    <>
      {splitInline(text).map((m, i) =>
        m.kind === 'code' ? (
          <code
            key={i}
            className="px-2 font-mono text-xs"
            style={{
              background: 'var(--transcript-code-bg)',
              color: 'var(--transcript-inline-code-fg)',
            }}
          >
            {m.text}
          </code>
        ) : m.kind === 'bold' ? (
          <strong key={i}>{m.text}</strong>
        ) : (
          m.text
        ),
      )}
    </>
  );
}

/** A tool input: JSON objects as key / value fields (long ones as code blocks), else raw. */
/** Fields holding source code take their language from the call's path field. */
const CODE_FIELDS = new Set(['content', 'old_string', 'new_string', 'new_source', 'code']);

function ToolInput({ text, tool }: { text: string; tool?: string }) {
  const fields = useMemo(() => toolFields(text), [text]);
  const shell = tool !== undefined && /^(bash|shell|exec_command|local_shell)$/i.test(tool);
  if (!fields) return <Code text={text} family={shell ? 'sh' : undefined} />;
  const path = fields.find((f) => /^(file_path|path|notebook_path)$/.test(f.key))?.value;
  const familyOf = (key: string) =>
    key === 'command' || key === 'cmd' ? 'sh' : CODE_FIELDS.has(key) ? languageOf(path) : undefined;
  return (
    <div className="self-stretch flex flex-col gap-3">
      {fields.map((f) =>
        f.block ? (
          <div key={f.key} className="flex flex-col gap-1">
            <span className="font-mono text-2xs" style={{ color: 'var(--transcript-key-fg)' }}>
              {f.key}
            </span>
            <Code text={f.value} tone={f.tone} family={familyOf(f.key)} />
          </div>
        ) : (
          <div key={f.key} className="flex gap-6 font-mono text-xs min-w-0">
            <span className="shrink-0" style={{ color: 'var(--transcript-key-fg)' }}>
              {f.key}
            </span>
            <span className="break-all">{f.value}</span>
          </div>
        ),
      )}
    </div>
  );
}

/** Thinking / meta: one muted line, click to read it all. */
function Muted({ label, text, clipped }: { label: string; text: string; clipped: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      aria-expanded={open}
      className={`text-left text-xs italic text-text-muted bg-transparent border-0 p-0 cursor-pointer ${open ? 'whitespace-pre-wrap break-words leading-relaxed' : 'truncate'}`}
      onClick={() => setOpen((o) => !o)}
    >
      <span className="font-bold not-italic">{label} · </span>
      {text}
      {open && clipped}
    </button>
  );
}

const TONE_BORDER = {
  old: 'var(--transcript-old-border)',
  new: 'var(--transcript-new-border)',
} as const;

/** A code block (indentation kept), folded past TRANSCRIPT_FOLD_LINES lines. */
function Code({
  text,
  error = false,
  lang,
  tone,
  keepLines = false,
  family,
}: {
  text: string;
  error?: boolean;
  lang?: string;
  tone?: 'old' | 'new';
  keepLines?: boolean;
  family?: Family;
}) {
  const [open, setOpen] = useState(false);
  const fold = useMemo(() => foldText(text, TRANSCRIPT_FOLD_LINES), [text]);
  const shown = open || fold.hidden === 0 ? text : fold.shown;
  const tokens = useMemo(() => highlight(shown, family), [shown, family]);
  const edge = error ? 'var(--transcript-error-border)' : tone ? TONE_BORDER[tone] : undefined;
  return (
    <div className="self-stretch flex flex-col gap-2 items-start min-w-0">
      <div className="relative self-stretch min-w-0">
        {lang && (
          <span className="absolute top-0 right-0 px-4 text-2xs text-text-muted pointer-events-none">
            {lang}
          </span>
        )}
        <pre
          className={`${PRE} ${keepLines ? PRE_LINES : PRE_WRAP}`}
          style={{
            ...CODE_STYLE,
            borderColor: 'transparent',
            borderLeftColor: edge ?? 'transparent',
            borderLeftWidth: edge ? 4 : 2,
          }}
        >
          {tokens.map((tk, i) =>
            tk.kind === 'plain' ? (
              tk.text
            ) : (
              <span key={i} style={{ color: `var(--syntax-${tk.kind})` }}>
                {tk.text}
              </span>
            ),
          )}
        </pre>
      </div>
      {fold.hidden > 0 && (
        <button
          type="button"
          className="text-xs text-text-muted hover:text-text bg-transparent border-0 p-0 cursor-pointer"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t('transcript.collapse') : t('transcript.expand', { n: String(fold.hidden) })}
        </button>
      )}
    </div>
  );
}
