// Line charts of the usage window (layout in usageCharts.ts): the trend chart with its
// crosshair and tooltip, the compare cards' small one, and the KPI tiles' sparkline.
import type { ReactNode } from 'react';
import { useState } from 'react';

import { linePath, niceMax } from './usageCharts.js';

export interface Line {
  color: string;
  values: Array<number | null>;
  dashed?: boolean;
}

const VIEW = 100; // viewBox units both ways, stretched; strokes keep their width

function Lines({ lines, n, max, area }: { lines: Line[]; n: number; max: number; area?: boolean }) {
  return (
    <svg
      viewBox={`0 0 ${String(VIEW)} ${String(VIEW)}`}
      width="100%"
      height="100%"
      preserveAspectRatio="none"
      className="absolute inset-0 block overflow-visible"
      aria-hidden
    >
      {lines.map((l, i) => (
        <g key={i} fill="none" stroke={l.color}>
          {area && !l.dashed && (
            <path
              d={linePath(l.values, n, max, VIEW, true)}
              fill={l.color}
              stroke="none"
              opacity={0.12}
            />
          )}
          <path
            d={linePath(l.values, n, max, VIEW)}
            strokeWidth={l.dashed ? 1.5 : 2}
            strokeDasharray={l.dashed ? '4 4' : undefined}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </g>
      ))}
    </svg>
  );
}

/** A bare line, no axis: the KPI tiles. */
export function Sparkline({ values, color }: { values: Array<number | null>; color: string }) {
  const max = Math.max(0, ...values.map((v) => v ?? 0));
  return (
    <div className="relative h-24">
      <Lines lines={[{ color, values }]} n={values.length} max={max} area />
    </div>
  );
}

/** Lines over a labelled axis; pointer or ←/→ moves a crosshair with a tooltip. The last line
 *  is drawn on top. `xLabels` = first, middle, last. */
export function LineChart({
  lines,
  height,
  label,
  format,
  xLabels,
  tip,
  max: fixedMax,
}: {
  lines: Line[];
  height: number;
  label: string;
  format: (n: number) => string;
  xLabels: string[];
  tip: (i: number) => ReactNode;
  max?: number;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.max(0, ...lines.map((l) => l.values.length));
  const max =
    fixedMax ?? niceMax(Math.max(0, ...lines.flatMap((l) => l.values.map((v) => v ?? 0))));
  const at = hover === null || hover >= n ? null : hover;
  const x = (i: number) => (n > 1 ? (i / (n - 1)) * 100 : 50);
  return (
    <div className="flex gap-6">
      <div
        className="relative shrink-0 w-[40px] text-2xs text-text-muted font-mono text-right"
        style={{ height }}
        aria-hidden
      >
        {[1, 0.5, 0].map((f) => (
          <span
            key={f}
            className="absolute right-0 -translate-y-1/2 leading-none"
            style={{ top: `${String((1 - f) * 100)}%` }}
          >
            {format(max * f)}
          </span>
        ))}
      </div>
      <div className="flex-1 min-w-0">
        <div
          data-line-chart
          role="img"
          aria-label={label}
          tabIndex={0}
          className="relative"
          style={{ height, touchAction: 'pan-y' }}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.round(((e.clientX - r.left) / r.width) * (n - 1));
            setHover(Math.min(n - 1, Math.max(0, i)));
          }}
          onPointerLeave={() => setHover(null)}
          onBlur={() => setHover(null)}
          onKeyDown={(e) => {
            const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
            if (!step) return;
            e.preventDefault();
            e.stopPropagation();
            setHover((h) => Math.min(n - 1, Math.max(0, (h ?? (step > 0 ? -1 : n)) + step)));
          }}
        >
          {[0, 50, 100].map((top) => (
            <span
              key={top}
              className="absolute inset-x-0 h-px bg-border"
              style={{ top: `${String(top)}%`, opacity: top === 100 ? 1 : 0.5 }}
            />
          ))}
          <Lines lines={lines} n={n} max={max} area />
          {at !== null && (
            <>
              <span
                className="absolute inset-y-0 w-px bg-text-muted pointer-events-none"
                style={{ left: `${String(x(at))}%` }}
              />
              {lines.map((l, i) => {
                const v = l.values[at];
                if (v === null || v === undefined) return null;
                return (
                  <span
                    key={i}
                    className="absolute w-8 h-8 -translate-x-1/2 translate-y-1/2 pointer-events-none"
                    style={{
                      left: `${String(x(at))}%`,
                      bottom: `${String(max ? (v / max) * 100 : 0)}%`,
                      background: l.color,
                      outline: '2px solid var(--color-bg)',
                    }}
                  />
                );
              })}
              <div
                data-chart-tip
                className="pixel-panel absolute top-0 z-10 px-8 py-4 text-xs pointer-events-none whitespace-nowrap"
                style={
                  x(at) > 50
                    ? { right: `calc(${String(100 - x(at))}% + 10px)` }
                    : { left: `calc(${String(x(at))}% + 10px)` }
                }
              >
                {tip(at)}
              </div>
            </>
          )}
        </div>
        <div className="flex justify-between text-2xs text-text-muted mt-4">
          {xLabels.map((l, i) => (
            <span key={i}>{l}</span>
          ))}
        </div>
      </div>
    </div>
  );
}
