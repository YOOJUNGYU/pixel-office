// The 📊 usage panel under the top-left buttons: my live agents' usage now (top), my token
// history below; resized from its right edge, bottom edge and bottom-right corner. LOCAL ONLY:
// everything here comes from this PC's server over the page's own socket (openUsage).
import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { OfficeAgent } from '../../../core/src/lan.js';
import { heatOf } from '../../../core/src/lan.js';
import type {
  SystemLoad,
  UsageLimit,
  UsageLoaded,
  UsageRange,
} from '../../../core/src/messages.js';
import {
  LAN_PROVIDER_BADGE_FG,
  LAN_PROVIDER_COLORS,
  LIMIT_PACE_WARN_PTS,
  LIMIT_STALE_SEC,
  SYSTEM_LOAD_LEVELS,
  USAGE_CACHE_H,
  USAGE_DAILY_H,
  USAGE_MODEL_COLORS,
  USAGE_PANEL_SIZE_KEY,
  USAGE_RANGE_KEY,
  USAGE_SHARE_COLORS,
  USAGE_TOKEN_COLORS,
} from '../constants.js';
import { t, useLang } from '../i18n.js';
import { transport } from '../transport/index.js';
import { providerName, tagBadge } from './lanAgents.js';
import { Loading } from './Loading.js';
import { PanelGrips } from './PanelGrips.js';
import { SessionFinder, SessionRow } from './SessionFinder.js';
import { openPopout } from './transcriptWindows.js';
import { DayBars, HBars, ShareBar, Swatch } from './UsageCharts.js';
import { hitRate } from './usageCharts.js';
import { cacheChipText, limitPace, spanText, windowName } from './usageLimits.js';
import { useResizable } from './usagePanelSize.js';
import {
  bytesText,
  loadLevel,
  modelFamily,
  modelLabel,
  procText,
  tokensText,
} from './usageSignals.js';

const RANGES: UsageRange[] = ['7d', '30d', 'all'];

function storedRange(): UsageRange {
  try {
    const v = localStorage.getItem(USAGE_RANGE_KEY) as UsageRange | null;
    return v && RANGES.includes(v) ? v : '7d';
  } catch {
    return '7d';
  }
}

const modelColor = (model: string, i: number): string => {
  const f = modelFamily(model);
  return f ? USAGE_MODEL_COLORS[f] : USAGE_SHARE_COLORS[i % USAGE_SHARE_COLORS.length];
};

export function UsagePanel({
  onClose,
  onPairPhone,
  nowFooter,
  headerExtra,
}: {
  onClose?: () => void;
  onPairPhone?: () => void;
  /** Buttons at the right end of the tab row, before × (the desktop mode switch). */
  headerExtra?: ReactNode;
  /** A last row inside the live-agents box (the phone's new-session button). */
  nowFooter?: ReactNode;
}) {
  useLang();
  const [range, setRange] = useState<UsageRange>(storedRange);
  const [view, setView] = useState<'usage' | 'sessions'>('usage');
  const rangeRef = useRef(range);
  const [now, setNow] = useState<{
    today: number;
    scanning?: boolean;
    limits?: UsageLimit[];
    system?: SystemLoad;
  }>({ today: 0 });
  const [data, setData] = useState<UsageLoaded | null>(null);
  const [agents, setAgents] = useState<OfficeAgent[]>([]);
  const box = useResizable(USAGE_PANEL_SIZE_KEY);

  useEffect(
    () =>
      transport.onMessage((msg) => {
        if (msg.type === 'usageNow')
          setNow({
            today: msg.today,
            scanning: msg.scanning,
            limits: msg.limits,
            system: msg.system,
          });
        else if (msg.type === 'usageLoaded') {
          if (msg.range === rangeRef.current) setData(msg);
        } else if (msg.type === 'officeSnapshot') {
          const all = msg.agents as OfficeAgent[];
          setAgents(all.filter((a) => a.peer.id === msg.selfPeerId && a.kind !== 'shell'));
        }
      }),
    [],
  );

  // (Re)open on every range change and every (re)connect; a send before the first connect
  // would be queued AND re-sent by the state handler, so only send while connected here.
  // Closing the panel stops the server's usage messages to this page.
  useEffect(() => {
    rangeRef.current = range;
    try {
      localStorage.setItem(USAGE_RANGE_KEY, range);
    } catch {
      // private window: the range is just not remembered
    }
    if (transport.state === 'connected') transport.send({ type: 'openUsage', range });
  }, [range]);
  useEffect(() => {
    const off = transport.onStateChange((s) => {
      if (s === 'connected') transport.send({ type: 'openUsage', range: rangeRef.current });
    });
    return () => {
      off();
      if (transport.state === 'connected') transport.send({ type: 'closeUsage' });
    };
  }, []);

  const scanning = now.scanning ?? !!data?.scanning; // usageNow is the fresher word once seen
  return (
    <div
      ref={box.ref}
      data-usage-panel
      data-tour="usage-panel"
      className="relative flex flex-col pixel-panel text-text"
      style={
        onClose ? { width: box.size.w, height: box.size.h } : { width: '100%', height: '100%' }
      }
      onWheel={(e) => e.stopPropagation()}
    >
      {/* Two tabs, half the width each, so the panel plainly holds 사용량 and 세션. */}
      <div className="flex items-stretch shrink-0 border-b-2 border-border" role="tablist">
        {(['usage', 'sessions'] as const).map((v, i) => (
          <button
            key={v}
            role="tab"
            aria-selected={v === view}
            data-usage-view={v}
            onClick={() => setView(v)}
            className={`flex-1 rounded-none py-6 text-sm font-bold cursor-pointer border-0 border-t-4 ${
              i > 0 ? 'border-l-2 border-l-border' : ''
            } ${
              v === view
                ? 'bg-bg text-text border-t-accent'
                : 'bg-bg-dark text-text-muted border-t-transparent hover:text-text hover:bg-btn-hover'
            }`}
          >
            {t(`usage.view.${v}`)}
          </button>
        ))}
        {headerExtra}
        {onClose && (
          <button
            onClick={onClose}
            title={t('usage.close')}
            aria-label={t('usage.close')}
            className="w-32 shrink-0 bg-bg-dark border-0 border-l-2 border-border rounded-none text-text-muted hover:text-text cursor-pointer text-lg leading-none"
          >
            ×
          </button>
        )}
      </div>
      {view === 'usage' && (
        <div className="flex gap-2 shrink-0 px-12 py-6 border-b-2 border-border" role="tablist">
          {RANGES.map((r) => (
            <button
              key={r}
              role="tab"
              aria-selected={r === range}
              onClick={() => setRange(r)}
              className={`border-2 rounded-none px-8 py-1 text-xs cursor-pointer ${
                r === range
                  ? 'bg-active-bg border-accent'
                  : 'bg-btn-bg border-transparent hover:bg-btn-hover'
              }`}
            >
              {t(`usage.range.${r}`)}
            </button>
          ))}
        </div>
      )}
      <div className="flex-1 min-h-0 overflow-y-auto pixel-scrollbar">
        <div className="flex flex-col gap-10 p-12">
          {view === 'sessions' ? (
            <>
              {!onClose && (
                <NowPanel
                  agents={agents}
                  today={now.today}
                  scanning={scanning}
                  footer={nowFooter}
                />
              )}
              <SessionFinder />
            </>
          ) : (
            <>
              {now.system && <System load={now.system} />}
              <NowPanel agents={agents} today={now.today} scanning={scanning} footer={nowFooter} />
              {!!now.limits?.length && <Limits limits={now.limits} />}
              {data?.range === range ? (
                <History data={data} />
              ) : (
                <Loading text={t('usage.loading')} className="px-2" />
              )}
            </>
          )}
        </div>
      </div>
      {onClose && (
        <>
          {onPairPhone && (
            <button
              onClick={onPairPhone}
              className="border-t-2 border-border px-12 py-4 text-left text-xs"
            >
              {t('mobile.pairPhone')}
            </button>
          )}
          <PanelGrips box={box} />
        </>
      )}
    </div>
  );
}

function NowPanel({
  agents,
  today,
  scanning,
  footer,
}: {
  agents: OfficeAgent[];
  today: number;
  scanning: boolean;
  footer?: ReactNode;
}) {
  const mains = agents.filter((a) => a.kind === 'main');
  const mainKeys = new Set(mains.map((a) => a.key));
  const rows: Array<{ a: OfficeAgent; parent?: OfficeAgent }> = [];
  for (const m of mains) {
    rows.push({ a: m });
    for (const c of agents) if (c.parentKey === m.key) rows.push({ a: c, parent: m });
  }
  for (const c of agents)
    if (c.kind !== 'main' && !(c.parentKey && mainKeys.has(c.parentKey))) rows.push({ a: c });
  return (
    <section className="pixel-panel px-10 py-8" style={{ borderColor: 'var(--usage-now-border)' }}>
      <h2 className="flex items-baseline gap-8 m-0 mb-6 text-sm font-bold">
        <span>{t('usage.now')}</span>
        <span className="text-text-muted font-normal">
          · {t('usage.today', { n: tokensText(today) })}
        </span>
        {scanning && <Loading text={t('usage.scanning')} className="ml-auto font-normal" />}
      </h2>
      {rows.length === 0 && <div className="text-xs text-text-muted">{t('usage.noAgents')}</div>}
      {rows.map(({ a, parent }) => (
        <NowRow key={a.key} a={a} parent={parent} />
      ))}
      {footer}
    </section>
  );
}

/** This PC as a whole (every process): CPU | memory, one row, each half a bar coloured by load. */
function System({ load }: { load: SystemLoad }) {
  const memPct = (load.memUsed / load.memTotal) * 100;
  return (
    <section data-system className="pixel-panel flex gap-16 px-10 py-6">
      <LoadBar
        name="CPU"
        pct={load.cpu}
        value={`${load.cpu.toFixed(0)}%`}
        free={t('system.free', { n: `${(100 - load.cpu).toFixed(0)}%` })}
      />
      <LoadBar
        name={t('system.mem')}
        pct={memPct}
        value={`${bytesText(load.memUsed)}/${bytesText(load.memTotal)}`}
        free={t('system.free', { n: bytesText(load.memTotal - load.memUsed) })}
      />
    </section>
  );
}

function LoadBar({
  name,
  pct,
  value,
  free,
}: {
  name: string;
  pct: number;
  value: string;
  free: string;
}) {
  const p = Math.min(100, Math.max(0, pct));
  const level = loadLevel(p, SYSTEM_LOAD_LEVELS);
  return (
    <div
      data-load={level}
      title={free}
      className={`flex-1 min-w-0 flex items-center gap-6 text-xs load-${level}`}
    >
      <span className="shrink-0 font-bold">{name}</span>
      <span
        className="flex-1 min-w-[24px] h-8"
        style={{
          background: `linear-gradient(to right, var(--load) ${p}%, var(--ctx-track) ${p}%)`,
        }}
      />
      <span className="shrink-0 font-mono">{value}</span>
    </div>
  );
}

/** The provider's own rate-limit windows: used %, pace against an even spend, forecast. */
function Limits({ limits }: { limits: UsageLimit[] }) {
  const age = Math.max(...limits.map((l) => l.ageSec));
  return (
    <section data-usage-limits className="pixel-panel px-10 py-8">
      <h2 className="flex items-baseline gap-8 m-0 mb-6 text-sm font-bold">
        <span>{t('limit.title', { p: 'Codex' })}</span>
        {age >= LIMIT_STALE_SEC && (
          <span className="text-xs text-text-muted font-normal">
            {t('limit.age', { t: spanText(age) })}
          </span>
        )}
      </h2>
      {limits.map((l) => (
        <LimitRow key={l.windowMin} l={l} />
      ))}
    </section>
  );
}

function LimitRow({ l }: { l: UsageLimit }) {
  const pace = limitPace(l);
  const pct = Math.min(100, l.usedPct);
  const over = pace.delta !== null && pace.delta >= LIMIT_PACE_WARN_PTS;
  return (
    <div data-limit={l.windowMin} className="flex flex-col gap-2 py-2 text-sm">
      <div className="flex items-center gap-8">
        <span className="shrink-0 w-[40px] font-bold">{windowName(l.windowMin)}</span>
        <span
          className="flex-1 h-8"
          style={{
            background: `linear-gradient(to right, ${over || pace.hitInSec !== null ? 'var(--ctx-warn)' : 'var(--ctx-fill)'} ${pct}%, var(--ctx-track) ${pct}%)`,
          }}
        />
        <span className="shrink-0 w-[44px] text-right font-mono">{Math.round(l.usedPct)}%</span>
      </div>
      <div className="flex flex-wrap gap-x-8 pl-[48px] text-xs text-text-muted">
        <span>{t('limit.resets', { t: spanText(l.resetsInSec) })}</span>
        {pace.delta !== null && (
          <span
            title={t('limit.paceTip')}
            style={{ color: over ? 'var(--elapsed-warn-fg)' : undefined }}
          >
            {pace.delta >= 0
              ? t('limit.paceOver', { n: String(pace.delta) })
              : t('limit.paceUnder', { n: String(-pace.delta) })}
          </span>
        )}
        {pace.hitInSec !== null && (
          <span className="font-bold" style={{ color: 'var(--elapsed-warn-fg)' }}>
            {pace.hitInSec === 0
              ? t('limit.reached')
              : t('limit.hit', { t: spanText(pace.hitInSec) })}
          </span>
        )}
      </div>
    </div>
  );
}

const NOW_MARK = { waiting: '?', error: '!', done: '✓', working: '' } as const;

/** What a live row shows: stopped on an error, waiting for me, working, or done (idle). */
const nowState = (a: OfficeAgent): 'error' | 'waiting' | 'working' | 'done' =>
  a.halted
    ? 'error'
    : a.permission || a.act === 'ask'
      ? 'waiting'
      : a.act !== 'idle'
        ? 'working'
        : 'done';

function NowRow({ a, parent }: { a: OfficeAgent; parent?: OfficeAgent }) {
  const u = a.usage;
  const family = modelFamily(u?.model);
  const num = (parent ?? a).num;
  const state = nowState(a);
  // One colour for how hot the session runs: fast burn or a big total, whichever is higher
  // (the character's flame and size tiers); 2+ flickers like a flame while it is not done.
  const h = heatOf(u?.tokens ?? 0, u?.rate ?? 0);
  const heat = Math.max(h.burn, h.size);
  return (
    <button
      onClick={() => openPopout(a.id)}
      className="flex items-center gap-6 w-full min-w-0 py-2 text-left text-sm bg-transparent border-0 cursor-pointer hover:bg-btn-hover"
      style={{ paddingLeft: parent ? 20 : 0 }}
    >
      {parent ? (
        <span className="shrink-0 font-bold">
          └ {tagBadge(a)} #{num}
        </span>
      ) : (
        <>
          <span
            className="shrink-0 px-2 text-2xs font-bold leading-normal"
            style={{ background: LAN_PROVIDER_COLORS[a.provider], color: LAN_PROVIDER_BADGE_FG }}
          >
            {providerName(a)}
          </span>
          <span className="shrink-0 font-bold">#{num}</span>
        </>
      )}
      {state !== 'working' && (
        <span key={state} data-now-state={state} className={`now-chip now-chip-${state}`}>
          {NOW_MARK[state]} {t(`usage.state.${state}`)}
        </span>
      )}
      <span
        data-now-title={state}
        className={`truncate ${state === 'done' ? 'text-text-muted' : `now-${state}`}`}
        title={a.title}
      >
        {a.title ?? ''}
      </span>
      <span className="ml-auto shrink-0 flex items-center gap-8">
        {family && (
          <span className="text-xs font-bold" style={{ color: USAGE_MODEL_COLORS[family] }}>
            {modelLabel(u?.model)}
          </span>
        )}
        {a.proc && (
          <span data-proc className="font-mono text-xs text-text-muted" title={t('proc.tip')}>
            {procText(a.proc)}
          </span>
        )}
        {cacheChipText(a) && (
          <span data-cache className="font-mono text-text-muted" title={t('cache.tip')}>
            {cacheChipText(a)}
          </span>
        )}
        <span className="font-mono">{tokensText(u?.tokens ?? 0)}</span>
        <span
          data-heat={heat}
          className={`w-[72px] text-right font-mono heat-${heat}${heat >= 2 && state !== 'done' ? ' heat-flame' : ''}`}
        >
          {t('usage.rate', { n: tokensText(u?.rate ?? 0) })}
        </span>
      </span>
    </button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pixel-panel px-10 py-8">
      <h3 className="m-0 mb-6 text-xs font-bold text-text-muted">{title}</h3>
      {children}
    </section>
  );
}

function History({ data }: { data: UsageLoaded }) {
  const { totals } = data;
  const empty = totals.billable === 0 && totals.cacheRead === 0 && data.top.length === 0;
  if (empty) return <div className="text-sm text-text-muted px-2">{t('usage.empty')}</div>;
  const kpis: Array<[string, string, string]> = [
    [t('usage.kpi.billable'), tokensText(totals.billable), t('usage.tip.billable')],
    [t('usage.tok.cacheRead'), tokensText(totals.cacheRead), t('usage.tip.cacheRead')],
    [t('usage.kpi.hit'), hitRate(totals), t('usage.tip.hit')],
    [t('usage.kpi.sessions'), String(totals.sessions), t('usage.tip.sessions')],
  ];
  const dayKeys = ['input', 'output', 'cacheCreate'] as const;
  return (
    <>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(120px,1fr))] gap-8">
        {kpis.map(([label, value, tip]) => (
          <div key={label} className="pixel-panel px-8 py-6 cursor-help" title={tip}>
            <div className="text-2xs text-text-muted">{label}</div>
            <div className="text-xl font-bold font-mono">{value}</div>
          </div>
        ))}
      </div>

      <Section title={t('usage.daily')}>
        <DayBars days={data.days} keys={[...dayKeys]} height={USAGE_DAILY_H} />
        <div className="flex gap-12 mt-4 text-xs">
          {dayKeys.map((k) => (
            <span key={k} className="flex items-center gap-4">
              <Swatch color={USAGE_TOKEN_COLORS[k]} />
              {t(`usage.tok.${k}`)}
            </span>
          ))}
        </div>
      </Section>

      <Section title={t('usage.dailyCache')}>
        <DayBars days={data.days} keys={['cacheRead']} height={USAGE_CACHE_H} />
      </Section>

      {data.projects.length > 0 && (
        <Section title={t('usage.projects')}>
          <HBars
            rows={data.projects.map((p) => ({ name: p.name, value: p.billable }))}
            color={USAGE_SHARE_COLORS[0]}
          />
        </Section>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-8">
        <Section title={t('usage.models')}>
          <ShareBar
            rows={data.models.map((m) => ({
              name: m.model,
              label: modelLabel(m.model) || m.model,
              value: m.billable,
            }))}
            colorOf={modelColor}
          />
        </Section>
        <Section title={t('usage.providers')}>
          <ShareBar
            rows={data.providers.map((p) => ({
              name: p.provider,
              label:
                p.provider === 'codex' ? 'Codex' : p.provider === 'claude' ? 'Claude' : p.provider,
              value: p.billable,
            }))}
            colorOf={(name, i) =>
              name === 'claude' || name === 'codex'
                ? LAN_PROVIDER_COLORS[name]
                : USAGE_SHARE_COLORS[i % USAGE_SHARE_COLORS.length]
            }
          />
        </Section>
      </div>

      {data.top.length > 0 && (
        <Section title={t('usage.top')}>
          <div className="flex flex-col">
            {data.top.map((s, i) => (
              <SessionRow key={s.key} s={s} rank={i + 1} />
            ))}
          </div>
        </Section>
      )}
    </>
  );
}
