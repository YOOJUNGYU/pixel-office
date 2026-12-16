// Pure layout for the usage window's SVG charts: bars are integer pixel boxes (crisp edges).
import type { UsageDay } from '../../../core/src/messages.js';

type Tally = Omit<UsageDay, 'day'>;

/** An SVG path through `values`, `n` evenly spaced points across a `size`-unit box whose top is
 *  `max`; a null (no value that day) is skipped, its neighbours joined. `area` closes the line
 *  down to the floor. */
export function linePath(
  values: Array<number | null>,
  n: number,
  max: number,
  size: number,
  area = false,
): string {
  const r = (v: number) => String(Math.round(v * 100) / 100);
  const pts = values.flatMap((v, i) =>
    v === null
      ? []
      : [[r(n > 1 ? (i / (n - 1)) * size : size / 2), r(max ? size - (v / max) * size : size)]],
  );
  if (!pts.length) return '';
  if (pts.length === 1) pts.push(pts[0]); // one day: a dot (round cap)
  const line = pts.map((p) => p.join(' ')).join('L');
  const floor = String(size);
  return area ? `M${pts[0][0]} ${floor}L${line}L${pts[pts.length - 1][0]} ${floor}Z` : `M${line}`;
}

/** The axis top: the next 1, 2, 3, 4, 5, 6, 8 or 10 × 10ⁿ, so its half is a short number too. */
export function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return (([1, 2, 3, 4, 5, 6, 8].find((m) => m * p >= v) ?? 10) as number) * p;
}

/** Ring slices (radius 50 around 0,0, clockwise from 12 o'clock), one per value. */
export function donut(values: number[], inner = 32): string[] {
  const total = values.reduce((a, b) => a + b, 0);
  const pt = (f: number, r: number) =>
    `${(Math.sin(f * 2 * Math.PI) * r).toFixed(3)} ${(-Math.cos(f * 2 * Math.PI) * r).toFixed(3)}`;
  let acc = 0;
  return values.map((v) => {
    const a = acc / total;
    acc += v;
    const b = acc / total;
    // A full circle cannot be one arc: two halves, the hole cut by fill-rule evenodd.
    if (v === total) {
      const ring = (r: number) =>
        `M0 ${String(-r)}A${String(r)} ${String(r)} 0 1 1 0 ${String(r)}A${String(r)} ${String(r)} 0 1 1 0 ${String(-r)}Z`;
      return ring(50) + ring(inner);
    }
    const large = b - a > 0.5 ? 1 : 0;
    return `M${pt(a, 50)}A50 50 0 ${String(large)} 1 ${pt(b, 50)}L${pt(b, inner)}A${String(inner)} ${String(inner)} 0 ${String(large)} 0 ${pt(a, inner)}Z`;
  });
}

/** Running totals. */
export function running(values: number[]): number[] {
  let sum = 0;
  return values.map((v) => (sum += v));
}

/** Change in whole %, null when there is nothing to compare with. */
export const changePct = (cur: number, prev: number): number | null =>
  prev > 0 ? Math.round(((cur - prev) / prev) * 100) : null;

/** Horizontal bars: the largest value spans `width`. */
export function hbars(
  rows: Array<{ name: string; value: number }>,
  width: number,
): Array<{ name: string; w: number; value: number }> {
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0);
  return rows.map((r) => ({
    name: r.name,
    value: r.value,
    w: max ? Math.round((r.value / max) * width) : 0,
  }));
}

/** One 100% bar split by share; segment widths sum exactly to `width` (cumulative rounding). */
export function shareBar(
  rows: Array<{ name: string; value: number }>,
  width: number,
): Array<{ name: string; x: number; w: number; pct: number }> {
  const live = rows.filter((r) => r.value > 0);
  const total = live.reduce((s, r) => s + r.value, 0);
  if (!total) return [];
  let acc = 0;
  return live.map((r) => {
    const x = Math.round((acc / total) * width);
    acc += r.value;
    const end = Math.round((acc / total) * width);
    return { name: r.name, x, w: end - x, pct: Math.round((r.value / total) * 100) };
  });
}

/** Cache hit rate: cacheRead / (cacheRead + input + cacheCreate) in %, null when nothing was
 *  read in. */
export function hitPct(x: Pick<Tally, 'input' | 'cacheCreate' | 'cacheRead'>): number | null {
  const d = x.cacheRead + x.input + x.cacheCreate;
  return d ? (x.cacheRead / d) * 100 : null;
}
