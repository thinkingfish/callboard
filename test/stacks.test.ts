// The queue of an initiative and its stacks (src/core/stacks.ts), over every
// set of links among four tasks: 543 of them, in every order of making them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type Link, type Member, groupsOf, later, move, undrawn } from '../src/core/stacks.ts';

const IDS = ['a', 'b', 'c', 'd'];
const member = (id: string, started = false, place: number | null = null): Member => ({ id, started, place });
const all = (...ids: string[]) => ids.map((id) => member(id));
const on = (task: string, after: string): Link => ({ task, after });

function permutations<T>(xs: T[]): T[][] {
  return xs.length ? xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])) : [[]];
}
function acyclic(links: Link[]): boolean {
  let left = [...links];
  for (;;) {
    const next = left.filter((l) => left.some((x) => x.task === l.after));
    if (next.length === left.length) return !left.length;
    left = next;
  }
}
const PAIRS = IDS.flatMap((t) => IDS.filter((o) => o !== t).map((o) => on(t, o)));
/** Every set of links with no loop among the four. */
const SETS: Link[][] = [];
for (let bits = 0; bits < 1 << PAIRS.length; bits++) {
  const links = PAIRS.filter((_, i) => bits & (1 << i));
  if (links.length <= 6 && acyclic(links)) SETS.push(links);
}
const has = (links: Link[], task: string, after: string) => links.some((l) => l.task === task && l.after === after);

test('every task is in one group once, neighbors are linked, and the rest of the links are said', () => {
  assert.equal(SETS.length, 543);
  for (const set of SETS) {
    for (const links of permutations(set)) {
      const groups = groupsOf(all(...IDS), links);
      assert.deepEqual(groups.flatMap((g) => g.tasks).sort(), IDS);
      const drawn = groups.flatMap((g) => g.tasks.slice(1).map((t, i) => on(t, g.tasks[i]!)));
      for (const l of drawn) assert.ok(has(links, l.task, l.after));
      const said = undrawn(groups, links);
      assert.equal(said.length + drawn.length, links.length);
      for (const l of links) assert.notEqual(has(drawn, l.task, l.after), has(said, l.task, l.after));
      assert.deepEqual(groups.map((g) => g.place), groups.map((_, i) => i + 1), 'nothing has started: each group has a place, in order');
      // Without the last link made, every pair drawn before is still drawn.
      const before = groupsOf(all(...IDS), links.slice(0, -1)).flatMap((g) => g.tasks.slice(1).map((t, i) => on(t, g.tasks[i]!)));
      for (const l of before) assert.ok(has(drawn, l.task, l.after), 'a later link changes no stack');
    }
  }
});

test('of two tasks that depend on one, the one linked first stands on it', () => {
  const links = [on('c', 'a'), on('b', 'a')];
  assert.deepEqual(groupsOf(all('a', 'b', 'c'), links).map((g) => g.tasks), [['a', 'c'], ['b']]);
  assert.deepEqual(undrawn(groupsOf(all('a', 'b', 'c'), links), links), [on('b', 'a')]);
});

test('tasks sort by place, those never moved last, by when they were added', () => {
  const groups = groupsOf([member('a'), member('b', false, 2), member('c', false, 1), member('d')], []);
  assert.deepEqual(groups.map((g) => [g.tasks[0], g.place]), [['c', 1], ['b', 2], ['a', 3], ['d', 4]]);
});

test('work under way comes first; a stack under way keeps a place for its tasks that have not started', () => {
  const groups = groupsOf([member('a'), member('b', true), member('c'), member('d', true)], [on('c', 'b')]);
  assert.deepEqual(groups, [
    { tasks: ['b', 'c'], underWay: true, place: 2 },
    { tasks: ['d'], underWay: true, place: null },
    { tasks: ['a'], underWay: false, place: 1 },
  ]);
});

test('a move to each kind of place', () => {
  const ms = all('a', 'b', 'c', 'd');
  const to = (id: string, w: Parameters<typeof move>[3]) => move(ms, [], id, w).order.join('');
  assert.equal(to('c', { at: 'first' }), 'cabd');
  assert.equal(to('b', { at: 'last' }), 'acdb');
  assert.equal(to('d', { at: 'before', other: 'b' }), 'adbc');
  assert.equal(to('a', { at: 'behind', other: 'c' }), 'bcad');
});

test('a move takes the tasks of its stack that have not started, bottom first, and goes around another stack whole', () => {
  const links = [on('d', 'b')];
  assert.deepEqual(move(all(...IDS), links, 'd', { at: 'first' }), { order: ['b', 'd', 'a', 'c'], moved: ['b', 'd'] });
  assert.deepEqual(move(all(...IDS), links, 'a', { at: 'before', other: 'd' }).order, ['a', 'b', 'd', 'c']);
  assert.deepEqual(move(all(...IDS), links, 'a', { at: 'behind', other: 'b' }).order, ['b', 'd', 'a', 'c']);
  const running = [member('a'), member('b', true), member('c'), member('d')];
  assert.deepEqual(move(running, links, 'd', { at: 'first' }), { order: ['d', 'a', 'c'], moved: ['d'] });
});

test('a move is refused within one stack, and for a task that has started', () => {
  const ms = [member('a'), member('b'), member('c', true)];
  assert.throws(() => move(ms, [on('b', 'a')], 'b', { at: 'before', other: 'a' }), /same stack/);
  assert.throws(() => move(ms, [], 'c', { at: 'first' }), /c has started/);
  assert.throws(() => move(ms, [], 'a', { at: 'before', other: 'c' }), /c has started/);
  assert.throws(() => move(ms, [], 'a', { at: 'before', other: 'a' }), /itself/);
});

test('waits turned into places: B, C, A gives A, B, C in either order', () => {
  const links = [on('c', 'b'), on('b', 'a')];
  for (const drop of permutations(links)) assert.deepEqual(later(all('b', 'c', 'a'), links, drop).order, ['a', 'b', 'c']);
});

test('waits turned into places: whatever task later drops, in any order, leaves each task later', () => {
  for (const links of SETS) {
    for (let bits = 1; bits < 1 << IDS.length; bits++) {
      const named = IDS.filter((_, i) => bits & (1 << i));
      // Every wait of the tasks named, or with --for, only theirs on one task.
      for (const only of [null, ...IDS]) {
        const drop = links.filter((l) => named.includes(l.task) && (only === null || l.after === only));
        let first: string | null = null;
        for (const tasks of drop.length ? permutations(named) : []) {
          const { order } = later(all(...IDS), links, tasks.flatMap((t) => drop.filter((l) => l.task === t)));
          assert.deepEqual([...order].sort(), IDS);
          for (const l of drop) assert.ok(order.indexOf(l.after) < order.indexOf(l.task), `${l.task} stays later than ${l.after}`);
          first ??= order.join('');
          assert.equal(order.join(''), first, 'the order the tasks are named in does not matter');
        }
      }
    }
  }
});

test('a wait on a task already ahead, or started, moves nothing', () => {
  assert.deepEqual(later(all('a', 'b', 'c'), [on('c', 'a')], [on('c', 'a')]).order, ['a', 'b', 'c']);
  assert.deepEqual(later([member('a'), member('b', true)], [on('a', 'b')], [on('a', 'b')]).order, ['a']);
});

test('a wait for a task outside the queue\'s initiative cannot become a place in it', () => {
  const [a] = IDS as [string];
  const link = { task: a, after: 'elsewhere' };
  assert.throws(() => later(all(...IDS), [link], [link]), /elsewhere is not in this initiative/);
});
