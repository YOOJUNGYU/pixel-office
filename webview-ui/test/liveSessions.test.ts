import { expect, it } from 'vitest';

import type { OfficeAgent } from '../../core/src/lan.js';
import { liveStates } from '../src/lan/transcript.js';

const agent = (id: string, peer: string, x: Partial<OfficeAgent>) =>
  ({ id, kind: 'main', act: 'idle', permission: false, peer: { id: peer }, ...x }) as OfficeAgent;

it('marks my main sessions working / waiting / done, never a peer or a child', () => {
  const m = liveStates(
    [
      agent('a', 'me', { act: 'edit', target: 'x.ts' }),
      agent('b', 'me', { act: 'tool', permission: true }),
      agent('c', 'me', {}),
      agent('d', 'other', { act: 'edit' }),
      agent('a/sub/1', 'me', { kind: 'subagent', act: 'edit' }),
    ],
    'me',
  );
  expect([...m]).toEqual([
    ['a', 'working'],
    ['b', 'waiting'],
    ['c', 'done'],
  ]);
});
