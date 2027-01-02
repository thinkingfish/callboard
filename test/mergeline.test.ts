// The merge line's pure rules (src/core/mergeline.ts): its order over every
// set of links among four PRs, a move to the front, and what each PR shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type LineFacts, type LinePr, lineOrder, moveToFront, standings } from '../src/core/mergeline.ts';

const IDS = ['a', 'b', 'c', 'd'];
const pr = (task: string, o: Partial<LinePr> = {}): LinePr => ({ task, number: IDS.indexOf(task) + 1, place: null, approvedAt: `2027-01-01T10:0${IDS.indexOf(task)}:00Z`, ...o });
const none = new Map<string, string[]>();

/** Every set of links among the four without a cycle, as task -> the tasks it is stacked on. */
function linkSets(): Map<string, string[]>[] {
  const pairs = IDS.flatMap((x) => IDS.filter((y) => y !== x).map((y) => [x, y] as const));
  const out: Map<string, string[]>[] = [];
  for (let bits = 0; bits < 2 ** pairs.length; bits++) {
    const m = new Map<string, string[]>();
    pairs.forEach(([x, y], i) => { if (bits & (1 << i)) m.set(x, [...(m.get(x) ?? []), y]); });
    if (!IDS.some((x) => reach(m, x).has(x))) out.push(m);
  }
  return out;
}

function reach(m: Map<string, string[]>, from: string, seen = new Set<string>()): Set<string> {
  for (const y of m.get(from) ?? []) if (!seen.has(y)) { seen.add(y); reach(m, y, seen); }
  return seen;
}

const permutations = (xs: string[]): string[][] => (xs.length < 2 ? [xs] : xs.flatMap((x) => permutations(xs.filter((y) => y !== x)).map((r) => [x, ...r])));

test('whatever the links and the stored order, no PR is ahead of one it is stacked on, each is there once, and a move puts a PR and those below it first and keeps the rest in order', () => {
  const sets = linkSets();
  assert.equal(sets.length, 543, 'the acyclic sets of links among four');
  for (const links of sets) for (const stored of permutations(IDS)) {
    const prs = IDS.map((t) => pr(t, { place: stored.indexOf(t) + 1 }));
    const order = lineOrder(prs, links);
    const at = () => JSON.stringify([[...links], stored]);
    assert.deepEqual([...order].sort(), IDS, at());
    for (const t of IDS) for (const b of reach(links, t)) assert.ok(order.indexOf(b) < order.indexOf(t), at());
    for (const t of IDS) {
      const m = moveToFront(prs, links, t);
      const moves = new Set([t, ...reach(links, t)]);
      assert.deepEqual(m.moved, order.filter((x) => moves.has(x)), at());
      assert.deepEqual(m.order, [...m.moved, ...order.filter((x) => !moves.has(x))], at());
      assert.deepEqual(m.passed, order.slice(0, order.indexOf(m.moved.at(-1)!)).filter((x) => !moves.has(x)), at());
      // The places written from a move give that order back.
      assert.deepEqual(lineOrder(prs.map((p) => ({ ...p, place: m.order.indexOf(p.task) + 1 })), links), m.order, at());
    }
  }
});

test('one out of the line for now changes nothing of the order of the others, whatever builds on it, and a move goes ahead of it', () => {
  for (const links of linkSets()) for (const stored of permutations(IDS)) for (const away of IDS) {
    const prs = IDS.map((t) => pr(t, { place: stored.indexOf(t) + 1 }));
    const here = prs.filter((p) => p.task !== away);
    const out = prs.filter((p) => p.task === away);
    for (const { task } of here) {
      const at = () => JSON.stringify([[...links], stored, away, task]);
      const m = moveToFront(here, links, task, out);
      const alone = moveToFront(here, links, task);
      assert.deepEqual([m.order.filter((t) => t !== away), m.moved, m.passed], [alone.order, alone.moved, alone.passed], at());
      assert.deepEqual([...m.order].sort(), IDS, at());
      assert.ok(m.order.indexOf(away) >= m.moved.length, at());
      // The places written give the others the same order.
      assert.deepEqual(lineOrder(here.map((p) => ({ ...p, place: m.order.indexOf(p.task) + 1 })), links), alone.order, at());
    }
  }
  assert.deepEqual(moveToFront([pr('b'), pr('c')], none, 'c', [pr('a')]), { order: ['c', 'a', 'b'], moved: ['c'], passed: ['b'], out: ['a'] });
});

test('with nothing moved, the first approved goes first; a tie goes by number, and one that was moved goes before those that were not', () => {
  assert.deepEqual(lineOrder([pr('a', { approvedAt: '2027-01-01T12:00:00Z' }), pr('b'), pr('c')], none), ['b', 'c', 'a']);
  assert.deepEqual(lineOrder([pr('b', { approvedAt: 'x' }), pr('a', { approvedAt: 'x' })], none), ['a', 'b']);
  assert.deepEqual(lineOrder([pr('a'), pr('b'), pr('c', { place: 1 })], none), ['c', 'a', 'b']);
});

test('a PR is behind what it is stacked on through a task that has no place in the line', () => {
  assert.deepEqual(lineOrder([pr('a'), pr('c')], new Map([['a', ['b']], ['b', ['c']]])), ['c', 'a']);
});

const facts = (task: string, o: Partial<LineFacts> = {}): LineFacts => ({ task, behind: [], held: null, needs: () => null, ...o });
const says = (fs: LineFacts[]) => [...standings(fs).values()].map((s) => `${s.kind} ${s.place}: ${s.text}`);

test('the first that nobody has to work on merges next, and says what it needs', () => {
  assert.deepEqual(says([facts('a', { needs: () => 'CI on current main' }), facts('b'), facts('c')]), ['next 1: merging next · CI on current main', 'turn 2: 2nd to merge', 'turn 3: 3rd to merge']);
  assert.deepEqual(says([facts('a')]), ['next 1: merging next']);
});

test('one that is held up keeps its place, and the next one merges next', () => {
  assert.deepEqual(says([facts('a', { held: 'conflicts with main' }), facts('b'), facts('c', { held: 'a check fails' }), facts('d')]),
    ['held 1: 1st in line, not ready · conflicts with main', 'next 2: merging next', 'held 3: 3rd in line, not ready · a check fails', 'turn 4: 4th to merge']);
});

test('one stacked on an open PR is behind it, whatever else holds it, and never merges next', () => {
  assert.deepEqual(says([facts('b', { behind: ['#9'], held: 'a check fails' }), facts('c', { behind: ['#3', 'demo.4'] }), facts('a')]),
    ['behind 1: behind #9 · stacked on it', 'behind 2: behind #3 and demo.4 · stacked on them', 'next 3: merging next']);
});

test('what a PR needs is asked only of the one that merges next', () => {
  let asked = 0;
  const needs = () => { asked++; return null; };
  standings([facts('a', { held: 'x', needs }), facts('b', { needs }), facts('c', { needs })]);
  assert.equal(asked, 1);
});
