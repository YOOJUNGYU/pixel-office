// SVG charts of the usage window (layout in usageCharts.ts; pixel style: crisp integer boxes).
import { USAGE_CHART_W, USAGE_SHARE_H } from '../constants.js';
import { hbars, shareBar } from './usageCharts.js';
import { tokensText } from './usageSignals.js';

export function Swatch({ color }: { color: string }) {
  return <span className="inline-block shrink-0 w-8 h-8" style={{ background: color }} />;
}

/** Name | bar (largest = full) | value, one row each. */
export function HBars({
  rows,
  color,
}: {
  rows: Array<{ name: string; value: number }>;
  color: string;
}) {
  const W = 100;
  return (
    <div className="flex flex-col gap-3">
      {hbars(rows, W).map((r) => (
        <div key={r.name} className="flex items-center gap-6 text-xs min-w-0">
          <span className="w-[120px] shrink-0 truncate" title={r.name}>
            {r.name}
          </span>
          <span className="flex-1 min-w-0">
            <span className="block h-8" style={{ width: `${String(r.w)}%`, background: color }} />
          </span>
          <span className="w-[48px] shrink-0 text-right font-mono">{tokensText(r.value)}</span>
        </div>
      ))}
    </div>
  );
}

/** One 100% bar split by share, with a legend (colour, name, %). */
export function ShareBar({
  rows,
  colorOf,
}: {
  rows: Array<{ name: string; label: string; value: number }>;
  colorOf: (name: string, i: number) => string;
}) {
  const segs = shareBar(rows, USAGE_CHART_W);
  const label = (name: string) => rows.find((r) => r.name === name)?.label ?? name;
  return (
    <div>
      <svg
        viewBox={`0 0 ${String(USAGE_CHART_W)} ${String(USAGE_SHARE_H)}`}
        width="100%"
        height={USAGE_SHARE_H}
        preserveAspectRatio="none"
        shapeRendering="crispEdges"
        className="block"
      >
        {segs.map((s, i) => (
          <rect
            key={s.name}
            x={s.x}
            y={0}
            width={s.w}
            height={USAGE_SHARE_H}
            fill={colorOf(s.name, i)}
          >
            <title>{`${label(s.name)} ${String(s.pct)}%`}</title>
          </rect>
        ))}
      </svg>
      <div className="flex flex-wrap gap-x-12 gap-y-2 mt-4 text-xs">
        {segs.map((s, i) => (
          <span key={s.name} className="flex items-center gap-4">
            <Swatch color={colorOf(s.name, i)} />
            {label(s.name)}
            <span className="text-text-muted">{s.pct}%</span>
          </span>
        ))}
      </div>
    </div>
  );
}
