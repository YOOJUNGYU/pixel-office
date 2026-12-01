/**
 * LanAgents: officeSnapshot → characters on the bundled four-room layout.
 *
 * Run with: npm test
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { test, vi } from 'vitest';

import { buildFurnitureCatalog } from '../../core/src/assets/build.ts';
import { decodeAllFurniture } from '../../core/src/assets/loader.ts';
import type { OfficeAgent, Room } from '../../core/src/lan.ts';
import { CHARACTER_HIT_HEIGHT } from '../src/constants.js';
import { setLang } from '../src/i18n.js';
import {
  activityText,
  LanAgents,
  plateCount,
  providerName,
  roomAgents,
  roomCounts,
  tagBadge,
  tagText,
} from '../src/lan/lanAgents.js';
import { OfficeState } from '../src/office/engine/officeState.js';
import { buildDynamicCatalog } from '../src/office/layout/furnitureCatalog.js';
import type { Character, OfficeLayout } from '../src/office/types.js';
import { CharacterState, Direction } from '../src/office/types.js';

const assetsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/assets');
const layout = JSON.parse(
  fs.readFileSync(path.join(assetsDir, 'default-layout-1.json'), 'utf-8'),
) as OfficeLayout;
const catalog = buildFurnitureCatalog(assetsDir);
buildDynamicCatalog({ catalog, sprites: decodeAllFurniture(assetsDir, catalog) });

const peer = { id: 'p1', account: 'yoo', nickname: 'kim', palette: 2, hueShift: 30 };

function agent(id: string, room: Room, extra: Partial<OfficeAgent> = {}): OfficeAgent {
  return {
    key: `p1:${id}`,
    peer,
    id,
    provider: 'claude',
    kind: 'main',
    num: 1,
    room,
    permission: false,
    act: 'idle',
    target: '',
    reason: '',
    ...extra,
  };
}

function child(
  id: string,
  parent: string,
  room: Room,
  extra: Partial<OfficeAgent> = {},
): OfficeAgent {
  return agent(id, room, {
    kind: 'subagent',
    num: 0,
    parentId: parent,
    parentKey: `p1:${parent}`,
    ...extra,
  });
}

/** Where the character is headed: its seat, else the end of its path, else where it stands. */
function target(os: OfficeState, ch: Character): { col: number; row: number } {
  const seat = ch.seatId ? os.seats.get(ch.seatId) : undefined;
  if (seat) return { col: seat.seatCol, row: seat.seatRow };
  return ch.path[ch.path.length - 1] ?? { col: ch.tileCol, row: ch.tileRow };
}

function areaOf(t: { col: number; row: number }): string | undefined {
  return layout.areaTiles?.[t.row * layout.cols + t.col] ?? undefined;
}

function setup() {
  const os = new OfficeState(structuredClone(layout));
  return { os, lan: new LanAgents(os) };
}

test('a main agent in coding is headed into 코딩실, then 대기실 when it moves', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding')]);
  assert.equal(os.characters.size, 1);
  const id = lan.idFor('p1:a')!;
  const ch = os.characters.get(id)!;
  assert.equal(ch.homeArea, '코딩실');
  assert.equal(areaOf(target(os, ch)), '코딩실');
  if (ch.seatId) assert.equal(os.seatZone(ch.seatId), '코딩실');
  assert.equal(ch.palette, 2);
  assert.equal(ch.hueShift, 30);

  lan.apply([agent('a', 'lounge')]);
  assert.equal(lan.idFor('p1:a'), id);
  assert.equal(ch.homeArea, '대기실');
  assert.equal(areaOf(target(os, ch)), '대기실');
});

test('a changed peer look is applied to existing characters', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding'), child('c', 'a', 'server')]);
  const next = { ...peer, palette: 4, hueShift: 90 };
  lan.apply([agent('a', 'coding', { peer: next }), { ...child('c', 'a', 'server'), peer: next }]);
  const main = os.characters.get(lan.idFor('p1:a')!)!;
  assert.equal(main.palette, 4);
  assert.equal(main.hueShift, 90);
  const sub = os.characters.get(lan.idFor('p1:c')!)!;
  assert.equal(sub.palette, 4);
  assert.equal(sub.hueShift, 90);
});

test('a pet profile: main, subagent and shell all wear the same pet; switching back to the human', () => {
  const { os, lan } = setup();
  const pet = { ...peer, pet: 'gitcat' as const };
  const shell = (p: typeof peer) => ({
    ...agent('h', 'server', { kind: 'shell', num: 0, parentId: 'a', parentKey: 'p1:a' }),
    peer: p,
  });
  const snap = (p: typeof peer) => [
    agent('a', 'coding', { peer: p }),
    { ...child('c', 'a', 'server'), peer: p },
    shell(p),
  ];
  lan.apply(snap(pet));
  const main = os.characters.get(lan.idFor('p1:a')!)!;
  const sub = os.characters.get(lan.idFor('p1:c')!)!;
  const sh = os.characters.get(lan.idFor('p1:h')!)!;
  assert.equal(main.pet, 'gitcat');
  assert.equal(main.hueShift, 30);
  assert.equal(sub.pet, 'gitcat');
  assert.equal(sub.hueShift, 30);
  assert.equal(sh.pet, 'gitcat', 'shells look like their main character');
  assert.equal(sh.hueShift, 30);

  lan.apply(snap(peer)); // profile switched back to the human
  assert.equal(main.pet, undefined);
  assert.equal(sub.pet, undefined);
  assert.equal(main.palette, 2);
});

test('lounge agents with no avatar to fold into stand in 대기실, never on a seat', () => {
  const { os, lan } = setup();
  const agents = Array.from({ length: 12 }, (_, i) => agent(`m${i}`, 'lounge'));
  lan.apply(agents);
  for (let i = 0; i < 400; i++) os.update(0.05);
  assert.equal(os.characters.size, 12);
  for (const ch of os.characters.values()) {
    assert.equal(ch.seatId, null);
    assert.equal(areaOf({ col: ch.tileCol, row: ch.tileRow }), '대기실');
  }
});

test("a child in the parent's room sits at the free seat closest to the parent", () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding'), child('s2', 'a', 'coding')]);
  const p = os.characters.get(lan.idFor('p1:a')!)!;
  const seatOf = (c: Character) => os.seats.get(c.seatId!)!;
  for (const key of ['p1:s1', 'p1:s2']) {
    const c = os.characters.get(lan.idFor(key)!)!;
    assert.equal(c.followId, undefined);
    assert.ok(c.seatId);
    assert.equal(os.seatZone(c.seatId), '코딩실');
    const d =
      Math.abs(seatOf(c).seatCol - seatOf(p).seatCol) +
      Math.abs(seatOf(c).seatRow - seatOf(p).seatRow);
    assert.ok(d <= 4, `next to the parent (${d})`);
  }
  // Re-applying keeps the seats (no reshuffle every snapshot).
  const seats = [lan.idFor('p1:s1'), lan.idFor('p1:s2')].map(
    (id) => os.characters.get(id!)!.seatId,
  );
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding'), child('s2', 'a', 'coding')]);
  assert.deepEqual(
    [lan.idFor('p1:s1'), lan.idFor('p1:s2')].map((id) => os.characters.get(id!)!.seatId),
    seats,
  );
});

test('a new child never keeps its spawn seat while its siblings pick theirs', () => {
  // addAgent seats every new character at a random seat first; when that spawn seat of the
  // second child was right beside the parent, the first child had to skip it (CI flake).
  const { os, lan } = setup();
  const coding = [...os.seats.entries()].filter(
    ([u]) => os.seatZone(u) === '코딩실' && os.agentMaySit(u),
  );
  const dist = (a: { seatCol: number; seatRow: number }, b: typeof a) =>
    Math.abs(a.seatCol - b.seatCol) + Math.abs(a.seatRow - b.seatRow);
  // A parent seat with only two seats within 4 tiles.
  const [parentSeat, p] = coding.find(
    ([, s]) => coding.filter(([, t]) => t !== s && dist(s, t) <= 4).length === 2,
  )!;
  const [near] = coding
    .filter(([u]) => u !== parentSeat)
    .sort((a, b) => dist(a[1], p) - dist(b[1], p))[0];
  const other = [...os.seats.keys()].filter((u) => os.seatZone(u) !== '코딩실');
  // Spawn seats: parent and s1 elsewhere, s2 beside the parent's seat; then the parent's seat.
  const picks = [other[0], other[1], near, parentSeat];
  const find = vi
    .spyOn(os as unknown as { findFreeSeat: () => string | null }, 'findFreeSeat')
    .mockImplementation(() => picks.shift() ?? null);
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding'), child('s2', 'a', 'coding')]);
  find.mockRestore();
  assert.equal(os.characters.get(lan.idFor('p1:a')!)!.seatId, parentSeat);
  for (const key of ['p1:s1', 'p1:s2']) {
    const c = os.characters.get(lan.idFor(key)!)!;
    assert.ok(dist(os.seats.get(c.seatId!)!, p) <= 4, key);
  }
});

test('a full room: the child stands beside the parent, and sits once a seat frees up', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding')]);
  for (const seat of os.seats.values()) seat.assigned = true;
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding')]);
  const s1 = os.characters.get(lan.idFor('p1:s1')!)!;
  assert.equal(s1.followId, lan.idFor('p1:a'));
  assert.equal(s1.seatId, null);
  assert.equal(
    areaOf({ col: s1.tileCol, row: s1.tileRow }),
    '코딩실',
    'materializes by the parent',
  );
  const free = [...os.seats.entries()].find(
    ([uid]) =>
      os.seatZone(uid) === '코딩실' && uid !== os.characters.get(lan.idFor('p1:a')!)!.seatId,
  )!;
  free[1].assigned = false;
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding')]);
  assert.equal(s1.followId, undefined);
  assert.equal(s1.seatId, free[0]);
});

test('서버실: an agent sits in its work zone, moves when the zone changes; none sent = run', () => {
  const { os, lan } = setup();
  const zoneNow = (key: string) => {
    const ch = os.characters.get(lan.idFor(key)!)!;
    return os.seatServerZone(ch.seatId!);
  };
  lan.apply([agent('a', 'server', { zone: 'test' }), agent('b', 'server')]);
  assert.equal(zoneNow('p1:a'), 'test');
  assert.equal(zoneNow('p1:b'), 'run');
  lan.apply([agent('a', 'server', { zone: 'git' }), agent('b', 'server')]);
  assert.equal(zoneNow('p1:a'), 'git');
  // A child prefers its own zone over the seat next to its parent.
  lan.apply([agent('a', 'server', { zone: 'git' }), child('s', 'a', 'server', { zone: 'build' })]);
  assert.equal(zoneNow('p1:s'), 'build');
  // Zone full: another seat in 서버실.
  for (const [uid, seat] of os.seats) if (os.seatServerZone(uid) === 'test') seat.assigned = true;
  lan.apply([agent('a', 'server', { zone: 'git' }), agent('c', 'server', { zone: 'test' })]);
  const c = os.characters.get(lan.idFor('p1:c')!)!;
  assert.equal(os.seatZone(c.seatId!), '서버실');
});

test('a main agent standing in a full room sits once a seat frees up', () => {
  const { os, lan } = setup();
  for (const seat of os.seats.values()) seat.assigned = true;
  lan.apply([agent('a', 'coding')]);
  const a = os.characters.get(lan.idFor('p1:a')!)!;
  assert.equal(a.seatId, null);
  const free = [...os.seats.entries()].find(([uid]) => os.seatZone(uid) === '코딩실')!;
  free[1].assigned = false;
  lan.apply([agent('a', 'coding')]);
  assert.equal(a.seatId, free[0]);
});

test('a child in another room has no leader and no ghost exists; it sits by the parent once it joins', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'library'), child('s2', 'a', 'library')]);
  const parent = os.characters.get(lan.idFor('p1:a')!)!;
  const s1 = os.characters.get(lan.idFor('p1:s1')!)!;
  const s2 = os.characters.get(lan.idFor('p1:s2')!)!;
  assert.equal(os.characters.size, 3, 'no ghost character');
  assert.equal(s1.followId, undefined);
  assert.equal(s2.followId, undefined);
  assert.equal(s1.homeArea, '자료실');
  assert.equal(areaOf(target(os, s1)), '자료실');
  assert.equal(areaOf(target(os, parent)), '코딩실');

  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding'), child('s2', 'a', 'library')]);
  assert.equal(s1.followId, undefined);
  assert.equal(s1.homeArea, '코딩실');
  assert.equal(os.seatZone(s1.seatId!), '코딩실');
  assert.equal(s2.homeArea, '자료실');
  // And back: leaving the parent's room, the child takes a place in its own.
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'server'), child('s2', 'a', 'library')]);
  assert.equal(s1.followId, undefined);
  assert.equal(s1.homeArea, '서버실');
  assert.equal(os.characters.size, 3);
});

test('nobody wanders: a parked lounge agent and its children stand still in 대기실', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'lounge'), child('s1', 'a', 'lounge'), child('s2', 'a', 'lounge')]);
  for (let i = 0; i < 2000; i++) os.update(0.05);
  const p = os.characters.get(lan.idFor('p1:a')!)!;
  const s1 = os.characters.get(lan.idFor('p1:s1')!)!;
  const s2 = os.characters.get(lan.idFor('p1:s2')!)!;
  const at = (c: { tileCol: number; tileRow: number }) => `${c.tileCol},${c.tileRow}`;
  const before = [p, s1, s2].map(at);
  // Five more simulated minutes: no stroll, nobody moves.
  for (let i = 0; i < 6000; i++) os.update(0.05);
  assert.deepEqual([p, s1, s2].map(at), before);
  assert.equal(p.path.length, 0);
  for (const c of [p, s1, s2]) {
    assert.equal(c.seatId, null, 'no lounge seat for an agent');
    assert.equal(areaOf({ col: c.tileCol, row: c.tileRow }), '대기실');
  }
});

test('a vanished parent is removed; the orphan acts on its own in its room', () => {
  const { os, lan } = setup();
  lan.apply([agent('a', 'coding'), child('s1', 'a', 'coding')]);
  const parentId = lan.idFor('p1:a')!;
  lan.apply([child('s1', 'a', 'coding')]);
  assert.equal(lan.idFor('p1:a'), undefined);
  assert.equal(os.characters.get(parentId)!.matrixEffect, 'despawn');
  const s1 = os.characters.get(lan.idFor('p1:s1')!)!;
  assert.equal(s1.followId, undefined);
  assert.equal(s1.homeArea, '코딩실');
  assert.equal(lan.all().length, 1);
});

test('re-applying the same snapshot keeps ids; a returning key gets a new id', () => {
  const { lan } = setup();
  const snap = [agent('a', 'coding'), agent('b', 'server', { permission: true })];
  lan.apply(snap);
  const ids = [lan.idFor('p1:a'), lan.idFor('p1:b')];
  lan.apply(snap);
  assert.deepEqual([lan.idFor('p1:a'), lan.idFor('p1:b')], ids);
  assert.equal(lan.agentFor(ids[1]!)?.key, 'p1:b');
  lan.apply([agent('a', 'coding')]);
  lan.apply(snap);
  assert.notEqual(lan.idFor('p1:b'), ids[1]);
});

test('permission toggles the bubble; subagent and shell looks', () => {
  const { os, lan } = setup();
  lan.apply([
    agent('a', 'server', { permission: true }),
    child('s', 'a', 'server'),
    agent('h', 'server', { kind: 'shell', num: 0, parentId: 'a', parentKey: 'p1:a' }),
  ]);
  const a = os.characters.get(lan.idFor('p1:a')!)!;
  assert.equal(a.bubbleType, 'permission');
  const s = os.characters.get(lan.idFor('p1:s')!)!;
  assert.equal(s.palette, 2);
  assert.equal(s.hueShift, 30, 'a subagent looks like its main character');
  const h = os.characters.get(lan.idFor('p1:h')!)!;
  assert.equal(h.palette, 2, 'a shell looks like its main character');
  assert.equal(h.hueShift, 30);
  lan.apply([agent('a', 'server')]);
  assert.equal(a.bubbleType, null);
});

test('name tags: one line — MAIN / SUB / SHELL badge, #n, nickname (else account); provider goes to the activity line', () => {
  setLang('ko');
  assert.equal(tagText(agent('s1', 'coding', { num: 2 })), '#2 kim');
  assert.equal(providerName(agent('s2', 'coding', { provider: 'codex', num: 1 })), 'Codex');
  assert.equal(providerName(agent('s1', 'coding')), 'Claude');
  // Children: the parent's number and name, then a SUB / SHELL badge (no i18n).
  const parent = agent('s1', 'coding', { num: 3 });
  const sub = child('s1/sub/a', 's1', 'coding');
  const shell = { ...child('s1/sh/1', 's1', 'server'), kind: 'shell' as const };
  assert.equal(tagText(sub, parent), '#3 kim');
  assert.equal(tagText(shell, parent), '#3 kim');
  assert.equal(tagText(sub), 'kim', 'parent not in view: no number');
  // personal mode: number only, no name
  assert.equal(tagText(parent, undefined, false), '#3');
  assert.equal(tagText(sub, parent, false), '#3');
  assert.equal(tagText(sub, undefined, false), '');
  assert.equal(tagBadge(sub), 'SUB');
  assert.equal(tagBadge(shell), 'SHELL');
  assert.equal(tagBadge(parent), 'MAIN');
  setLang('en');
  assert.equal(tagBadge(sub), 'SUB');
  setLang('ko');
  const unnamed = agent('s3', 'coding', { num: 1 });
  assert.equal(tagText({ ...unnamed, peer: { ...unnamed.peer, nickname: '' } }), '#1 yoo');
});

// ── Room plates ─────────────────────────────────────────────────────────

const shell = (id: string, parent: string, room: Room): OfficeAgent => ({
  ...child(id, parent, room),
  kind: 'shell',
});

test('roomCounts, plateCount and roomAgents: mains by their own room, children as +N, zero rooms shown', () => {
  const agents = [
    agent('a', 'lounge'),
    agent('b', 'coding'),
    child('s1', 'a', 'server'),
    shell('h', 'a', 'server'),
    child('s2', 'b', 'coding'),
  ];
  const counts = roomCounts(agents);
  assert.deepEqual(Object.fromEntries(counts), {
    코딩실: { main: 1, extra: 1 },
    자료실: { main: 0, extra: 0 },
    서버실: { main: 0, extra: 2 },
    대기실: { main: 1, extra: 0 },
  });
  setLang('ko');
  assert.equal(plateCount({ main: 5, extra: 3 }), '에이전트 8', 'mains and children together');
  assert.equal(plateCount({ main: 2, extra: 0 }), '에이전트 2');
  assert.equal(plateCount({ main: 0, extra: 0 }), null, 'empty room: no chip');
  assert.equal(plateCount(undefined), null);
  setLang('en');
  assert.equal(plateCount({ main: 5, extra: 3 }), 'Agents 8');
  setLang('ko');
  // Cards: per PC, each main then its children; other rooms left out.
  assert.deepEqual(
    roomAgents(agents, 'server').map((a) => a.id),
    ['h', 's1'],
  );
  const two = [child('s9', 'z', 'coding'), agent('z', 'coding', { num: 2 }), agent('y', 'coding')];
  assert.deepEqual(
    roomAgents(two, 'coding').map((a) => a.id),
    ['y', 'z', 's9'],
  );
});

test('with its PC avatar present: lounge agents fold into it, "!" on the avatar, a working one steps out and merges back', () => {
  const os = new OfficeState(layout);
  const lan = new LanAgents(os);
  const me = {
    peerId: 'p1',
    account: 'yoo',
    nickname: 'kim',
    palette: 2,
    hueShift: 30,
    self: true,
  };
  const step = (secs: number) => {
    for (let t = 0; t < secs; t += 0.05) os.update(0.05);
  };
  lan.applyPeople([me]);
  step(2);
  const av = os.characters.get(os.myAvatarId!)!;

  lan.apply([agent('a', 'lounge', { act: 'ask', permission: true })]);
  const id = lan.idFor('p1:a')!;
  assert.equal(os.characters.has(id), false, 'a lounge agent has no character');
  assert.deepEqual([...lan.waitingPeers()], ['p1']);

  lan.apply([agent('a', 'coding', { act: 'edit', target: 'x.ts' })]);
  const ch = os.characters.get(id)!;
  assert.equal(ch.matrixEffect, null, 'steps out without the spawn effect');
  assert.deepEqual([ch.tileCol, ch.tileRow], [av.tileCol, av.tileRow], 'starts on the avatar');
  assert.equal(areaOf(target(os, ch)), '코딩실');
  assert.equal(lan.waitingPeers().size, 0);
  step(20);

  lan.apply([agent('a', 'lounge')]);
  assert.equal(ch.mergeInto, av.id);
  step(120); // the default office is 83 tiles wide
  assert.equal(os.characters.has(id), false, 'merged back into the avatar');
});

test('talk: the folded parent steps out to its child, both stand face to face and bob; then they part', () => {
  const os = new OfficeState(layout);
  const lan = new LanAgents(os);
  lan.applyPeople([
    { peerId: 'p1', account: 'yoo', nickname: 'kim', palette: 2, hueShift: 30, self: true },
  ]);
  const step = (secs: number) => {
    for (let t = 0; t < secs; t += 0.05) os.update(0.05);
  };
  step(2);
  const av = os.characters.get(os.myAvatarId!)!;
  const parent = agent('a', 'lounge', { act: 'delegate' });
  lan.apply([parent, child('s1', 'a', 'library')]);
  step(120);
  assert.equal(os.characters.has(lan.idFor('p1:a')!), false, 'folded into the avatar');
  const kid = os.characters.get(lan.idFor('p1:s1')!)!;

  lan.apply([parent, child('s1', 'a', 'library', { talk: true })]);
  const p = os.characters.get(lan.idFor('p1:a')!)!;
  assert.ok(p, 'the talking parent steps out of the avatar');
  assert.deepEqual([p.tileCol, p.tileRow], [av.tileCol, av.tileRow]);
  assert.equal(kid.seatId, null, 'the child stands up');
  step(120);
  assert.equal(Math.max(Math.abs(p.tileCol - kid.tileCol), Math.abs(p.tileRow - kid.tileRow)), 1);
  assert.equal(p.state, CharacterState.IDLE);
  assert.equal(kid.state, CharacterState.IDLE);
  const facing = (a: Character, b: Character) =>
    b.tileCol > a.tileCol
      ? Direction.RIGHT
      : b.tileCol < a.tileCol
        ? Direction.LEFT
        : b.tileRow > a.tileRow
          ? Direction.DOWN
          : Direction.UP;
  assert.equal(p.dir, facing(p, kid));
  assert.equal(kid.dir, facing(kid, p));
  assert.ok(os.nextFrameIn(0) < 1, 'the bob keeps frames coming');

  lan.apply([parent, child('s1', 'a', 'library')]);
  assert.equal(p.talkWith, undefined);
  assert.equal(kid.talkWith, undefined);
  assert.equal(p.mergeInto, av.id, 'the parent walks back into the avatar');
  assert.equal(kid.homeArea, '자료실');
});

test('without an avatar (tour demos, older peers) lounge agents still show in the lounge', () => {
  const os = new OfficeState(layout);
  const lan = new LanAgents(os);
  lan.apply([agent('a', 'lounge')]);
  const ch = os.characters.get(lan.idFor('p1:a')!)!;
  assert.equal(areaOf(target(os, ch)), '대기실');
});

test('my avatar sits on a lounge chair it steps onto and stands up with the next step off it', () => {
  const os = new OfficeState(layout);
  const lan = new LanAgents(os);
  const moves: Array<[number, number, Direction]> = [];
  os.onAvatarMove = (c, r, d) => moves.push([c, r, d]);
  const steps: Array<[Direction, number, number]> = [
    [Direction.DOWN, 0, -1],
    [Direction.UP, 0, 1],
    [Direction.RIGHT, -1, 0],
    [Direction.LEFT, 1, 0],
  ];
  // A lounge chair with an open lounge floor tile next to it, and the key that steps onto it.
  let found:
    | {
        seat: { seatCol: number; seatRow: number; facingDir: Direction };
        from: { col: number; row: number };
        dir: Direction;
      }
    | undefined;
  for (const seat of os.seats.values()) {
    if (areaOf({ col: seat.seatCol, row: seat.seatRow }) !== '대기실') continue;
    const lounge = os.areaWalkable.get('대기실')!;
    for (const [dir, dc, dr] of steps) {
      const from = { col: seat.seatCol + dc, row: seat.seatRow + dr };
      if (lounge.some((t) => t.col === from.col && t.row === from.row)) found = { seat, from, dir };
    }
    if (found) break;
  }
  assert.ok(found, 'the default layout has a lounge chair beside open floor');
  const { seat, from, dir } = found;
  lan.applyPeople([
    {
      peerId: 'me',
      account: 'me',
      nickname: '',
      palette: 0,
      hueShift: 0,
      self: true,
      avatar: { ...from, dir: 'down' },
    },
  ]);
  const step = (secs: number) => {
    for (let t = 0; t < secs; t += 0.05) os.update(0.05);
  };
  step(2);
  const me = os.characters.get(os.myAvatarId!)!;
  assert.deepEqual([me.tileCol, me.tileRow], [from.col, from.row]);

  os.pressAvatar(dir);
  step(1); // still held: never stands up again by itself
  os.releaseAvatar();
  assert.deepEqual([me.tileCol, me.tileRow], [seat.seatCol, seat.seatRow]);
  assert.equal(me.state, CharacterState.TYPE, 'seated');
  assert.equal(me.dir, seat.facingDir);
  assert.deepEqual(moves.at(-1), [seat.seatCol, seat.seatRow, seat.facingDir]);
  assert.equal(os.nextFrameIn(0), Infinity, 'a seated avatar sleeps');

  const back = steps.find(([d]) => stepBack(d, dir))![0];
  os.pressAvatar(back);
  os.releaseAvatar();
  step(1);
  assert.deepEqual([me.tileCol, me.tileRow], [from.col, from.row], 'stood up back onto the floor');
  assert.equal(me.state, CharacterState.IDLE);
  assert.equal(me.seatId, null);

  // Someone else's spot on that chair: their avatar is shown seated there.
  lan.applyPeople([
    { peerId: 'me', account: 'me', nickname: '', palette: 0, hueShift: 0, self: true },
    {
      peerId: 'p',
      account: 'p',
      nickname: '',
      palette: 1,
      hueShift: 0,
      self: false,
      avatar: { col: seat.seatCol, row: seat.seatRow, dir: 'down' },
    },
  ]);
  const p = os.characters.get(lan.avatars().find((a) => a.peerId === 'p')!.id)!;
  assert.deepEqual(
    [p.tileCol, p.tileRow, p.state],
    [seat.seatCol, seat.seatRow, CharacterState.TYPE],
  );
});

/** `a` is the opposite of `b`. */
function stepBack(a: Direction, b: Direction): boolean {
  const opposite: Record<number, Direction> = {
    [Direction.UP]: Direction.DOWN,
    [Direction.DOWN]: Direction.UP,
    [Direction.LEFT]: Direction.RIGHT,
    [Direction.RIGHT]: Direction.LEFT,
  };
  return opposite[b] === a;
}

test('bubble text: a run shows the command alone (서버실 says it already), other acts the full text', () => {
  setLang('ko');
  assert.equal(activityText(agent('a', 'server', { act: 'run', target: 'pnpm' })), 'pnpm');
  assert.equal(activityText(agent('a', 'server', { act: 'run', target: '' })), '명령 실행 중');
  assert.equal(activityText(agent('a', 'coding', { act: 'edit', target: 'x.ts' })), 'x.ts 수정 중');
  assert.equal(
    activityText(agent('a', 'coding', { act: 'idle', target: '', hidden: true })),
    '작업 내용 비공개',
  );
});

test('room card text of a quiet agent: the act without its target; idle and waiting keep their text', () => {
  setLang('ko');
  assert.equal(
    activityText(agent('a', 'coding', { act: 'edit', target: '', quiet: true })),
    '파일 수정 중',
  );
  assert.equal(
    activityText(agent('a', 'lounge', { act: 'idle', target: '', quiet: true })),
    '대기 중',
  );
  // waiting is not a work detail: the waiting text stays (no target)
  assert.equal(
    activityText(agent('a', 'coding', { act: 'ask', target: '', quiet: true })),
    '답변 기다리는 중',
  );
  assert.equal(
    activityText(agent('a', 'coding', { act: 'edit', target: '', quiet: true, permission: true })),
    '파일 수정 중',
  );
  setLang('en');
  assert.equal(
    activityText(agent('a', 'coding', { act: 'edit', target: '', quiet: true })),
    'Editing a file',
  );
  setLang('ko');
});

test('a key reported twice is kept once (duplicate keys orphan overlay nodes)', () => {
  const { lan } = setup();
  lan.apply([agent('a', 'coding'), agent('a', 'server')]);
  assert.equal(lan.all().length, 1);
  assert.equal(lan.all()[0].room, 'coding');
});

test('isMine only for the self person', () => {
  const { lan } = setup();
  assert.equal(lan.selfPeerId(), undefined);
  assert.equal(lan.isMine(agent('a', 'coding')), false);
  lan.applyPeople([
    { peerId: 'p2', account: 'o', palette: 1, hueShift: 0, nickname: '', self: false },
    { peerId: 'p1', account: 'yoo', palette: 2, hueShift: 30, nickname: '', self: true },
  ]);
  assert.equal(lan.selfPeerId(), 'p1');
  assert.equal(lan.isMine(agent('a', 'coding')), true);
  assert.equal(lan.isMine({ ...agent('b', 'coding'), peer: { ...peer, id: 'p2' } }), false);
});

test('loungeAgentsOf lists folded lounge agents of that PC only', () => {
  const { lan } = setup();
  const other = { ...peer, id: 'p2' };
  lan.applyPeople([
    { peerId: 'p1', account: 'yoo', palette: 2, hueShift: 30, nickname: '', self: true },
    { peerId: 'p2', account: 'o', palette: 1, hueShift: 0, nickname: '', self: false },
  ]);
  lan.apply([
    agent('a', 'lounge'),
    child('c', 'a', 'lounge'),
    agent('b', 'coding'),
    { ...agent('z', 'lounge'), key: 'p2:z', peer: other },
  ]);
  assert.deepEqual(
    lan.loungeAgentsOf('p1').map((a) => a.id),
    ['a', 'c'],
  );
  assert.deepEqual(
    lan.loungeAgentsOf('p2').map((a) => a.id),
    ['z'],
  );
  assert.deepEqual(lan.loungeAgentsOf('p3'), []);
});

test("heat: every agent grows and burns by its PC's heat; none → normal", () => {
  const { os, lan } = setup();
  lan.applyPeople([
    { peerId: 'p1', account: 'yoo', palette: 2, hueShift: 30, nickname: '', self: true },
    { peerId: 'p2', account: 'o', palette: 1, hueShift: 0, nickname: '', self: false },
  ]);
  const other = { ...peer, id: 'p2' };
  lan.apply([
    agent('a', 'coding', { heat: { size: 2, burn: 3 } }),
    { ...agent('b', 'coding', { heat: { size: 1, burn: 2 } }), key: 'p2:b', peer: other },
  ]);
  const mine = os.characters.get(lan.idFor('p1:a')!)!;
  const theirs = os.characters.get(lan.idFor('p2:b')!)!;
  assert.equal(mine.usageScale, 2);
  assert.equal(mine.burn, 3);
  assert.equal(theirs.usageScale, 1.5);
  assert.equal(theirs.burn, 2);
  lan.apply([agent('a', 'coding'), { ...agent('b', 'coding'), key: 'p2:b', peer: other }]);
  assert.equal(mine.usageScale, undefined, 'no heat → back to normal');
  assert.equal(mine.burn, undefined);
  assert.equal(theirs.usageScale, undefined);
});

test('getCharacterAt: a 1.5× character is hit 1.5× higher above its feet', () => {
  const os = new OfficeState(structuredClone(layout));
  os.addAgent(1, 0, 0, undefined, true);
  const ch = os.characters.get(1)!;
  const y = ch.y - CHARACTER_HIT_HEIGHT * 1.2;
  assert.equal(os.getCharacterAt(ch.x, y), null);
  ch.usageScale = 1.5;
  assert.equal(os.getCharacterAt(ch.x, y), 1);
});

test("LAN seats: a peer's agent sits where its PC sat it; a clash goes to the smaller peer id; mine are reported", () => {
  const { os, lan } = setup();
  lan.applyPeople([
    { peerId: 'p1', account: 'yoo', nickname: 'kim', palette: 2, hueShift: 30, self: true },
  ]);
  const sent: Array<Array<{ id: string; seat: string }>> = [];
  lan.onSeats = (s) => sent.push(s);
  lan.apply([agent('a', 'coding')]);
  const mine = os.characters.get(lan.idFor('p1:a')!)!;
  const mySeat = mine.seatId!;
  assert.deepEqual(sent.at(-1), [{ id: 'a', seat: mySeat }]);
  const other = (pid: string, seat: string): OfficeAgent => ({
    ...agent('b', 'coding', { seat }),
    key: `${pid}:b`,
    peer: { ...peer, id: pid },
  });
  // A free seat elsewhere in 코딩실: taken as claimed.
  const free = [...os.seats.keys()].find(
    (u) => u !== mySeat && os.seatZone(u) === '코딩실' && !os.seats.get(u)!.assigned,
  )!;
  lan.apply([agent('a', 'coding'), other('p9', free)]);
  assert.equal(os.characters.get(lan.idFor('p9:b')!)!.seatId, free);
  // My seat claimed by a larger peer id: mine keeps it.
  lan.apply([agent('a', 'coding'), other('p9', mySeat)]);
  assert.equal(mine.seatId, mySeat);
  // ... by a smaller one: it takes it, mine moves to another seat and reports it.
  lan.apply([agent('a', 'coding'), other('p0', mySeat)]);
  assert.equal(os.characters.get(lan.idFor('p0:b')!)!.seatId, mySeat);
  assert.ok(mine.seatId && mine.seatId !== mySeat);
  assert.deepEqual(sent.at(-1), [{ id: 'a', seat: mine.seatId }]);
});
