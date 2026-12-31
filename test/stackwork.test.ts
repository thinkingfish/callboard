// What a task of a stack stands on (src/core/stackwork.ts): which branch it
// builds on, whether it can start, whether it owes a rebase, and the base of
// its PR. Each in every case, against rules written apart from it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildsOn, owed, prBase, type Dep, type Standing } from '../src/core/stackwork.ts';

const IDS = ['a', 'b', 'c', 'd'] as const;
type Id = (typeof IDS)[number];
/** Every link that keeps the tasks free of a cycle: one goes from a later task to an earlier. */
const PAIRS = IDS.flatMap((t, i) => IDS.slice(0, i).map((after) => ({ task: t, after })));

interface World {
  links: { task: Id; after: Id }[];
  /** Tasks in another repository than the rest. */
  away: Set<Id>;
  done: Set<Id>;
  /** Tasks whose work another may start from: a PR open, or a converged review where drafts are off. */
  out: Set<Id>;
}

const subsets = <T>(xs: readonly T[]): T[][] => xs.reduce<T[][]>((all, x) => [...all, ...all.map((s) => [...s, x])], [[]]);

/** What each task builds on, worked out from the bottom, as if each had started in turn. */
function stand(w: World): Map<Id, ReturnType<typeof buildsOn>> {
  const on = new Map<Id, ReturnType<typeof buildsOn>>();
  const holds = (x: string, y: string): boolean => {
    const below = on.get(x as Id)?.on;
    return !!below && (below === y || holds(below, y));
  };
  for (const id of IDS) {
    const deps = w.links.filter((l) => l.task === id).map((l): Dep => ({
      id: l.after, done: w.done.has(l.after), branch: w.away.has(l.after) === w.away.has(id), out: w.out.has(l.after),
    }));
    on.set(id, buildsOn(deps, holds));
  }
  return on;
}

function* worlds(): Generator<World> {
  for (const links of subsets(PAIRS)) for (const away of subsets(IDS)) for (const done of [[], ['a'], ['b'], ['a', 'b']] as Id[][]) {
    for (const out of [[], ['a'], ['a', 'b', 'c', 'd']] as Id[][]) yield { links, away: new Set(away), done: new Set(done), out: new Set(out) };
  }
}

const show = (w: World, id: Id) => `${id} of ${w.links.map((l) => `${l.task}>${l.after}`).join(' ')}; away ${[...w.away]}; done ${[...w.done]}; out ${[...w.out]}`;

test('a task builds on a branch it depends on, in its own repository, that is not done', () => {
  for (const w of worlds()) for (const [id, s] of stand(w)) {
    if (s.on === null) continue;
    const on = s.on as Id;
    assert.ok(w.links.some((l) => l.task === id && l.after === on), show(w, id));
    assert.ok(!w.done.has(on) && w.away.has(on) === w.away.has(id), show(w, id));
  }
});

test('a task can start when each task it depends on is done, or is in the branch it builds on, which is out', () => {
  for (const w of worlds()) {
    const all = stand(w);
    const holds = (x: Id, y: Id): boolean => { const b = all.get(x)!.on as Id | null; return b !== null && (b === y || holds(b, y)); };
    for (const [id, s] of all) {
      const open = w.links.filter((l) => l.task === id && !w.done.has(l.after)).map((l) => l.after);
      const ready = open.length === 0 || open.some((x) => w.out.has(x) && w.away.has(x) === w.away.has(id) && open.every((y) => y === x || holds(x, y)));
      assert.equal(s.waits.length === 0, ready, show(w, id));
      assert.ok(s.waits.every((x) => open.includes(x as Id)), show(w, id));
    }
  }
});

test('a link of one task never changes what a task that does not reach it builds on', () => {
  for (const links of subsets(PAIRS)) for (const extra of PAIRS) {
    if (links.includes(extra)) continue;
    const w: World = { links, away: new Set(), done: new Set(), out: new Set(IDS) };
    const [before, after] = [stand(w), stand({ ...w, links: [...links, extra] })];
    const reaches = (from: Id): boolean => from === extra.task || links.some((l) => l.task === from && reaches(l.after));
    for (const id of IDS) if (!reaches(id)) assert.deepEqual(after.get(id), before.get(id), show(w, id));
  }
});

test('two tasks that depend on one both build on it, whichever was linked first', () => {
  const dep: Dep = { id: 'a', done: false, branch: true, out: true };
  assert.deepEqual(buildsOn([dep], () => false), { on: 'a', waits: [] });
  assert.deepEqual(stand({ links: [{ task: 'b', after: 'a' }, { task: 'c', after: 'a' }], away: new Set(), done: new Set(), out: new Set(['a']) }).get('c'), { on: 'a', waits: [] });
});

function* standings(): Generator<Standing> {
  for (const below of ['none', 'open', 'merged', 'closed'] as const) for (const target of [null, 'T']) {
    for (const standsOnTarget of [false, true]) for (const onlyChecked of [false, true]) yield { below, target, standsOnTarget, onlyChecked };
  }
}

const OWED: Record<string, (s: Standing, o: boolean) => boolean> = {
  'nothing is owed without a commit to stand on': (s, o) => !o || s.target !== null,
  'nothing is owed by a branch that stands on it': (s, o) => !o || !s.standsOnTarget,
  'nothing is owed while the task below is closed without a merge': (s, o) => !o || s.below !== 'closed',
  'nothing is owed for commits below that Callboard checked itself': (s, o) => !o || !(s.below === 'open' && s.onlyChecked),
  'a merge below is always owed, whatever was checked': (s, o) => o || !((s.below === 'merged' || s.below === 'none') && s.target !== null && !s.standsOnTarget),
  'a converged change below is owed': (s, o) => o || !(s.below === 'open' && s.target !== null && !s.standsOnTarget && !s.onlyChecked),
};

for (const [rule, keeps] of Object.entries(OWED)) {
  test(`owed: ${rule}`, () => {
    for (const s of standings()) assert.ok(keeps(s, owed(s)), JSON.stringify(s));
  });
}

test("a PR's base is the branch below while that is not merged, else the branch the work merges into", () => {
  assert.equal(prBase('none', 'feat/a', 'main'), 'main');
  assert.equal(prBase('open', 'feat/a', 'main'), 'feat/a');
  assert.equal(prBase('closed', 'feat/a', 'main'), 'feat/a');
  assert.equal(prBase('merged', 'feat/a', 'main'), 'main');
});
