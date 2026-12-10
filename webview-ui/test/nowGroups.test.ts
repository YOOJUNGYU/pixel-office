import { describe, expect, it } from 'vitest';

import type { OfficeAgent } from '../../core/src/lan.js';
import { nowGroups } from '../src/lan/lanAgents.js';

const ag = (key: string, extra: Partial<OfficeAgent> = {}) =>
  ({ key, kind: 'main', provider: 'claude', ...extra }) as OfficeAgent;

describe('nowGroups', () => {
  it('folds mains of one provider and title, keeps untitled and children out', () => {
    const groups = nowGroups([
      ag('a', { title: '화면' }),
      ag('b', { title: '분리' }),
      ag('c', { title: '화면' }),
      ag('d', { title: '화면', provider: 'codex' }),
      ag('e'),
      ag('f'),
      ag('s', { kind: 'subagent', parentKey: 'a', title: '화면' }),
    ]);
    expect(groups.map((g) => g.map((a) => a.key))).toEqual([
      ['a', 'c'],
      ['b'],
      ['d'],
      ['e'],
      ['f'],
    ]);
  });
});
