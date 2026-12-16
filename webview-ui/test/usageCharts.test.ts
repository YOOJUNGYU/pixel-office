import assert from 'node:assert/strict';

import { test } from 'vitest';

import {
  changePct,
  donut,
  hbars,
  hitPct,
  linePath,
  niceMax,
  running,
  shareBar,
} from '../src/lan/usageCharts.js';

const isInt = (n: number) => Number.isInteger(n);

test('linePath: evenly spaced, the top is max, a null is skipped', () => {
  assert.equal(linePath([0, 5, 10], 3, 10, 100), 'M0 100L50 50L100 0');
  assert.equal(linePath([10, null, 10, 0], 4, 10, 90), 'M0 0L60 0L90 90');
  assert.equal(linePath([0, 10], 2, 10, 100, true), 'M0 100L0 100L100 0L100 100Z');
  assert.equal(linePath([0, 0], 2, 0, 100), 'M0 100L100 100', 'nothing used: on the floor');
  assert.equal(linePath([null, null], 2, 10, 100), '');
});

test('niceMax: the next short number', () => {
  assert.deepEqual([0, 1, 7, 12, 41, 4_100_000].map(niceMax), [1, 1, 8, 20, 50, 5_000_000]);
});

test('donut: one slice per value, a lone one is a whole ring, no NaN', () => {
  const two = donut([3, 1]);
  assert.equal(two.length, 2);
  assert.ok(two[0].startsWith('M0.000 -50.000A50 50 0 1 1 -50.000 '), two[0]);
  assert.equal(donut([0, 5])[1].match(/M/g)?.length, 2);
  assert.ok(![...two, ...donut([0, 5])].some((d) => d.includes('NaN')));
});

test('running / changePct: totals so far, no change without a base', () => {
  assert.deepEqual(running([1, 2, 3]), [1, 3, 6]);
  assert.equal(changePct(112, 100), 12);
  assert.equal(changePct(5, 0), null);
});

test('shareBar: widths are integers summing exactly to width', () => {
  const r = shareBar(
    [
      { name: 'a', value: 3 },
      { name: 'b', value: 1 },
    ],
    101,
  );
  assert.deepEqual(
    r.map((s) => s.w),
    [76, 25],
  );
  assert.equal(r[1].x, 76);
  assert.equal(r[0].pct, 75);
  const odd = shareBar(
    [1, 1, 1].map((value, i) => ({ name: String(i), value })),
    100,
  );
  assert.equal(
    odd.reduce((s, x) => s + x.w, 0),
    100,
  );
});

test('shareBar: nothing to share → empty', () => {
  assert.deepEqual(shareBar([{ name: 'a', value: 0 }], 50), []);
});

test('hbars: the largest row fills the width', () => {
  const r = hbars(
    [
      { name: 'x', value: 10 },
      { name: 'y', value: 40 },
      { name: 'z', value: 1 },
    ],
    120,
  );
  assert.equal(r[1].w, 120);
  assert.equal(r[0].w, 30);
  for (const row of r) assert.ok(isInt(row.w));
});

test('hitPct: cacheRead over everything read in, null when empty', () => {
  assert.equal(hitPct({ input: 5, cacheCreate: 5, cacheRead: 90 }), 90);
  assert.equal(hitPct({ input: 0, cacheCreate: 0, cacheRead: 0 }), null);
});
