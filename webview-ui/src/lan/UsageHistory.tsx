// The usage panel's history on top: the four measures as tabs over one line chart, what the
// tokens went into (donut), and this week / month against the one before.
import type { ReactNode } from 'react';
import { useState } from 'react';

import type {
  UsageDay,
  UsageKind,
  UsageKindShare,
  UsageLoaded,
  UsageTotals,
  UsageVersus,
} from '../../../core/src/messages.js';
import {
  USAGE_COMPARE_H,
  USAGE_KIND_COLORS,
  USAGE_LINE_COLOR,
  USAGE_PREV_COLOR,
  USAGE_TOKEN_COLORS,
  USAGE_TREND_H,
} from '../constants.js';
import { t } from '../i18n.js';
import { LineChart, Sparkline } from './LineChart.js';
import { Swatch } from './UsageCharts.js';
import { changePct, donut, hitPct, running } from './usageCharts.js';
import { tokensText } from './usageSignals.js';

type Metric = 'billable' | 'cacheRead' | 'hit' | 'sessions';
const METRICS: Metric[] = ['billable', 'cacheRead', 'hit', 'sessions'];
const METRIC_NAME = {
  billable: 'usage.kpi.billable',
  cacheRead: 'usage.tok.cacheRead',
  hit: 'usage.kpi.hit',
  sessions: 'usage.kpi.sessions',
} as const;

const DOW = [
  'usage.dow.0',
  'usage.dow.1',
  'usage.dow.2',
  'usage.dow.3',
  'usage.dow.4',
  'usage.dow.5',
  'usage.dow.6',
] as const;

/** null = nothing to say (no input at all: no hit rate). */
const valueOf = (m: Metric, d: UsageDay | UsageTotals): number | null =>
  m === 'billable'
    ? d.input + d.output + d.cacheCreate
    : m === 'hit'
      ? hitPct(d)
      : m === 'cacheRead'
        ? d.cacheRead
        : d.sessions;
const textOf = (m: Metric, v: number | null): string =>
  v === null
    ? '—'
    : m === 'hit'
      ? `${String(Math.round(v))}%`
      : m === 'sessions'
        ? String(Math.round(v * 10) / 10)
        : tokensText(v);

/** "2026-11-12" → "11/12". */
const shortDay = (day: string): string => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

/** ▲ 12% / ▼ 8% (points for a rate): more is neither good nor bad, so no red or green. */
function Delta({ cur, prev, points }: { cur: number | null; prev?: number | null; points?: true }) {
  if (cur === null || prev === null || prev === undefined) return null;
  const d = points ? Math.round(cur) - Math.round(prev) : changePct(cur, prev);
  if (d === null) return null;
  return (
    <span data-delta={d} className="shrink-0 text-xs font-bold font-mono">
      {d > 0 ? '▲' : d < 0 ? '▼' : '='} {Math.abs(d)}
      {points ? t('usage.points') : '%'}
    </span>
  );
}

function Row({ color, name, value }: { color?: string; name: string; value: string }) {
  return (
    <div className="flex items-center gap-6">
      {color && <Swatch color={color} />}
      <span className="text-text-muted">{name}</span>
      <span className="ml-auto pl-12 font-mono">{value}</span>
    </div>
  );
}

function Key({ color, dashed, children }: { color: string; dashed?: true; children: ReactNode }) {
  return (
    <span className="flex items-center gap-4">
      <span
        className="inline-block shrink-0 w-16 h-0"
        style={{ borderTop: `2px ${dashed ? 'dashed' : 'solid'} ${color}` }}
      />
      {children}
    </span>
  );
}

/** What a tile's number, line and ▲▼ stand for, with the dates they cover. */
function MetricTip({ m, data }: { m: Metric; data: UsageLoaded }) {
  const { days, prev, totals } = data;
  const span = (list: UsageDay[]) =>
    `${shortDay(list[0].day)} ~ ${shortDay(list[list.length - 1].day)}`;
  const n = String(days.length);
  return (
    <div
      data-metric-tip={m}
      role="tooltip"
      className="pixel-panel absolute top-full inset-x-8 z-20 mt-4 px-10 py-8 text-xs pointer-events-none"
    >
      <div className="mb-6">{t(`usage.tip.${m}`)}</div>
      <div className="w-fit">
        <Row
          color={USAGE_LINE_COLOR}
          name={t('usage.tipCur', { span: span(days), n })}
          value={textOf(m, valueOf(m, totals))}
        />
        {prev && (
          <Row
            color={USAGE_PREV_COLOR}
            name={t('usage.tipPrev', { span: span(prev.days), n })}
            value={textOf(m, valueOf(m, prev.totals))}
          />
        )}
        <Row name={t('usage.tipToday')} value={textOf(m, valueOf(m, days[days.length - 1]))} />
      </div>
      <div className="mt-6 text-text-muted">
        {t('usage.tipLine')} {t(prev ? 'usage.tipDelta' : 'usage.tipNoDelta', { n })}
      </div>
    </div>
  );
}

/** The four totals as tabs, each with its change and its line; the picked one drawn large. */
export function Trend({ data }: { data: UsageLoaded }) {
  const [metric, setMetric] = useState<Metric>('billable');
  const [tipFor, setTipFor] = useState<Metric | null>(null);
  const { days, prev } = data;
  const values = days.map((d) => valueOf(metric, d));
  const before = prev?.days.map((d) => valueOf(metric, d));
  const mid = days[Math.floor((days.length - 1) / 2)];
  const labels = days.length > 2 ? [days[0], mid, days[days.length - 1]] : days;
  return (
    <section data-usage-trend className="pixel-panel">
      <div className="relative" onMouseLeave={() => setTipFor(null)}>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(130px,1fr))]" role="tablist">
          {METRICS.map((m) => (
            <button
              key={m}
              role="tab"
              aria-selected={m === metric}
              data-metric={m}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setTipFor(m)}
              onFocus={(e) => e.currentTarget.matches(':focus-visible') && setTipFor(m)}
              onBlur={() => setTipFor(null)}
              onClick={() => setMetric(m)}
              className={`flex flex-col gap-2 min-w-0 px-10 py-8 text-left rounded-none cursor-pointer border-0 border-b-2 border-solid ${
                m === metric
                  ? 'bg-active-bg border-b-accent'
                  : 'bg-transparent border-b-border hover:bg-btn-hover'
              }`}
            >
              <span className={`text-xs ${m === metric ? 'text-text' : 'text-text-muted'}`}>
                {t(METRIC_NAME[m])}
              </span>
              <span className="flex items-baseline justify-between gap-6 w-full">
                <span className="text-xl font-bold font-mono">
                  {textOf(m, valueOf(m, data.totals))}
                </span>
                <Delta
                  cur={valueOf(m, data.totals)}
                  prev={prev && valueOf(m, prev.totals)}
                  points={m === 'hit' || undefined}
                />
              </span>
              <span className="block w-full">
                <Sparkline values={days.map((d) => valueOf(m, d))} color={USAGE_LINE_COLOR} />
              </span>
            </button>
          ))}
        </div>
        {tipFor && <MetricTip m={tipFor} data={data} />}
      </div>
      <div className="px-10 pt-12 pb-8">
        <div className="flex flex-wrap items-center gap-x-12 gap-y-2 mb-12 text-xs">
          <h3 className="m-0 mr-auto text-xs font-bold">
            {t('usage.perDay', { name: t(METRIC_NAME[metric]) })}
          </h3>
          {before && (
            <>
              <Key color={USAGE_LINE_COLOR}>{t('usage.thisPeriod')}</Key>
              <Key color={USAGE_PREV_COLOR} dashed>
                {t('usage.prevPeriod', { n: String(days.length) })}
              </Key>
            </>
          )}
        </div>
        <LineChart
          label={t('usage.perDay', { name: t(METRIC_NAME[metric]) })}
          height={USAGE_TREND_H}
          max={metric === 'hit' ? 100 : undefined}
          format={(n) => textOf(metric, n)}
          lines={[
            ...(before ? [{ color: USAGE_PREV_COLOR, values: before, dashed: true }] : []),
            { color: USAGE_LINE_COLOR, values },
          ]}
          xLabels={labels.map((d) => shortDay(d.day))}
          tip={(i) => (
            <>
              <Row
                color={USAGE_LINE_COLOR}
                name={shortDay(days[i].day)}
                value={textOf(metric, values[i])}
              />
              {prev && before && (
                <Row
                  color={USAGE_PREV_COLOR}
                  name={shortDay(prev.days[i].day)}
                  value={textOf(metric, before[i])}
                />
              )}
              {metric === 'billable' && (
                <div className="mt-4 pt-4 border-0 border-t border-solid border-border">
                  {(['input', 'output', 'cacheCreate'] as const).map((k) => (
                    <Row
                      key={k}
                      color={USAGE_TOKEN_COLORS[k]}
                      name={t(`usage.tok.${k}`)}
                      value={tokensText(days[i][k])}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        />
      </div>
    </section>
  );
}

/** What the tokens went into: slices in a fixed order (neighbours stay apart for every eye),
 *  the list beside it by size. */
export function Kinds({ kinds, total }: { kinds: UsageKindShare[]; total: number }) {
  const [hover, setHover] = useState<UsageKind | null>(null);
  const order = Object.keys(USAGE_KIND_COLORS) as UsageKind[];
  const sum = kinds.reduce((n, k) => n + k.billable, 0);
  const slices = donut(
    order.flatMap((kind) => kinds.filter((k) => k.kind === kind)).map((k) => k.billable),
  );
  const shown = order.filter((kind) => kinds.some((k) => k.kind === kind));
  const pct = (n: number) => (n / sum) * 100;
  const pctText = (n: number) => (pct(n) < 1 ? '<1%' : `${String(Math.round(pct(n)))}%`);
  const focus = kinds.find((k) => k.kind === hover) ?? kinds[0];
  const covered = total ? Math.floor((sum / total) * 100) : 100;
  if (!sum) return <div className="text-xs text-text-muted">{t('usage.kinds.none')}</div>;
  return (
    <div
      data-usage-kinds
      className="flex flex-wrap items-center gap-16"
      onMouseLeave={() => setHover(null)}
    >
      <div className="relative shrink-0 w-[150px] h-[150px] mx-auto">
        <svg
          viewBox="-50 -50 100 100"
          width="100%"
          height="100%"
          role="img"
          aria-label={t('usage.kinds')}
        >
          {slices.map((d, i) => (
            <path
              key={shown[i]}
              data-slice={shown[i]}
              d={d}
              fillRule="evenodd"
              fill={USAGE_KIND_COLORS[shown[i]]}
              stroke="var(--color-bg)"
              strokeWidth={1}
              opacity={hover === null || hover === shown[i] ? 1 : 0.35}
              onMouseEnter={() => setHover(shown[i])}
            />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
          <span className="text-xl font-bold font-mono leading-tight">
            {pctText(focus.billable)}
          </span>
          <span className="text-2xs text-text-muted w-[84px] leading-tight">
            {t(`usage.kind.${focus.kind}`)}
          </span>
        </div>
      </div>
      <ul className="flex-1 min-w-[210px] max-w-[380px] m-0 p-0 list-none text-xs">
        {kinds.map((k) => (
          <li
            key={k.kind}
            data-kind={k.kind}
            title={t(`usage.kindTip.${k.kind}`)}
            onMouseEnter={() => setHover(k.kind)}
            className={`flex items-center gap-6 px-4 py-2 cursor-help ${
              hover === k.kind ? 'bg-btn-hover' : ''
            }`}
          >
            <Swatch color={USAGE_KIND_COLORS[k.kind]} />
            <span className="truncate">{t(`usage.kind.${k.kind}`)}</span>
            <span className="ml-auto shrink-0 w-[34px] text-right font-mono font-bold">
              {pctText(k.billable)}
            </span>
            <span className="shrink-0 w-[46px] text-right font-mono text-text-muted">
              {tokensText(k.billable)}
            </span>
          </li>
        ))}
      </ul>
      <p className="basis-full m-0 text-2xs text-text-muted">
        {t('usage.kinds.note')}
        {covered < 99 && ` ${t('usage.kinds.covered', { n: String(covered) })}`}
      </p>
    </div>
  );
}

/** This week or month so far against the same days of the one before, as running totals. */
export function Versus({ unit, v }: { unit: 'week' | 'month'; v: UsageVersus }) {
  const cur = running(v.cur);
  const prev = running(v.prev);
  const sum = cur[cur.length - 1] ?? 0;
  const same = prev[Math.min(v.cur.length, prev.length) - 1] ?? 0;
  const whole = prev[prev.length - 1] ?? 0;
  const n = Math.max(prev.length, cur.length);
  const name = (i: number) =>
    unit === 'week' ? t(DOW[i] ?? DOW[0]) : t('usage.dayN', { n: String(i + 1) });
  return (
    <section data-versus={unit} className="pixel-panel px-10 py-8 min-w-0">
      <h3 className="m-0 mb-4 text-xs font-bold text-text-muted">{t(`usage.vs.${unit}`)}</h3>
      <div className="flex items-baseline gap-8">
        <span className="text-xl font-bold font-mono">{tokensText(sum)}</span>
        {same > 0 ? (
          <Delta cur={sum} prev={same} />
        ) : (
          <span className="text-xs text-text-muted">{t('usage.vs.none')}</span>
        )}
      </div>
      <div className="mb-12 text-xs text-text-muted" title={t('usage.vs.tip')}>
        <Key color={USAGE_PREV_COLOR} dashed>
          {t(`usage.vs.${unit}Prev`, { same: tokensText(same), whole: tokensText(whole) })}
        </Key>
      </div>
      <LineChart
        label={t(`usage.vs.${unit}`)}
        height={USAGE_COMPARE_H}
        format={tokensText}
        lines={[
          { color: USAGE_PREV_COLOR, values: prev, dashed: true },
          { color: USAGE_LINE_COLOR, values: cur },
        ].map((l) => ({ ...l, values: Array.from({ length: n }, (_, i) => l.values[i] ?? null) }))}
        xLabels={[name(0), name(n - 1)]}
        tip={(i) => (
          <>
            <div className="font-bold mb-2">{t('usage.vs.until', { day: name(i) })}</div>
            {i < cur.length && (
              <Row
                color={USAGE_LINE_COLOR}
                name={t(`usage.vs.${unit}Cur`)}
                value={tokensText(cur[i])}
              />
            )}
            {i < prev.length && (
              <Row
                color={USAGE_PREV_COLOR}
                name={t(`usage.vs.${unit}Last`)}
                value={tokensText(prev[i])}
              />
            )}
          </>
        )}
      />
    </section>
  );
}
