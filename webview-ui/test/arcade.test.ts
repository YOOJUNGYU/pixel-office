import { describe, expect, it } from 'vitest';

import { championName, rankings } from '../src/lan/arcade.js';

const row = (id: string, score: number) => ({ id, name: id, score, at: 1 });

describe('arcade hall of fame', () => {
  it('ties share a rank; me and online people are marked', () => {
    const rows = rankings(
      [row('b', 500), row('a', 200), row('me', 200), row('d', 50)],
      'me',
      new Set(['b']),
    );
    expect(rows.map((r) => [r.rank, r.id, r.self, r.online])).toEqual([
      [1, 'b', false, true],
      [2, 'a', false, false],
      [2, 'me', true, false],
      [4, 'd', false, false],
    ]);
  });
});

describe('championName', () => {
  it('live nickname, else the nickname inside the board label, else the label', () => {
    const live = [{ peerId: 'a', account: 'kim', nickname: '번개' }];
    expect(championName({ id: 'a', name: 'old (x)' }, live)).toBe('번개');
    expect(championName({ id: 'b', name: 'lee (불꽃)' }, live)).toBe('불꽃');
    expect(championName({ id: 'c', name: 'park' }, live)).toBe('park');
    expect(championName({ id: 'a', name: 'kim' }, [{ ...live[0], nickname: '' }])).toBe('kim');
  });
});
