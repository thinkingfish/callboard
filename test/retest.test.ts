// Which runs of CI Callboard asks for by itself (src/core/retest.ts): the
// rules, checked in every combination of up to three PRs and how CI stands on
// each, and what a stacked run says of the base's new tip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRetests, type Result, type RetestPr, type RetestRun, RUNS_AT_ONCE, stackedOn, type Tip, tipsOf } from '../src/core/retest.ts';

const M = 'main-2';
const OLD = 'main-1';
const REPO = 'acme/demo';
const pr = (n: number, o: Partial<RetestPr> = {}): RetestPr => ({ task: `demo.${n}`, number: n, head: `head-${n}`, baseRef: 'main', base: M, place: n, held: () => false, wait: null, result: null, ...o });
const run = (n: number, o: Partial<RetestRun> = {}): RetestRun => ({ task: `demo.${n}`, head: `head-${n}`, base: M, baseRef: 'main', after: null, tree: null, outcome: null, ...o });
const tip = (is: Tip['is'] = null, commit = M): Map<string, Tip> => new Map([['main', { commit, is }]]);
const next = (prs: RetestPr[], o: { runs?: RetestRun[]; tips?: Map<string, Tip>; inProgress?: number; stopped?: boolean } = {}) =>
  nextRetests({ repo: REPO, prs, runs: o.runs ?? [], tips: o.tips ?? tip(), inProgress: o.inProgress ?? 0, stopped: o.stopped ?? false });
const says = (r: ReturnType<typeof next>) => r.ask.map((a) => `${a.task}${a.after ? ` after ${a.after}` : ''}`);

test('with every state of three PRs, a combination is asked for once, never a third run at once, never for a PR not ready, and each PR has a result, a run asked for now, or a reason to wait', () => {
  const states: (Partial<RetestPr>)[] = [{ wait: 'it is ready' }, { result: null }, ...(['going', 'passed', 'failed', 'cancelled', 'lost', 'unreadable', 'refused'] as Result[]).map((result) => ({ result }))];
  let seen = 0;
  for (const a of states) for (const b of states) for (const c of states) for (const stacked of [false, true]) for (const inProgress of [0, 1, 2]) for (const stopped of [false, true]) {
    seen++;
    const prs = [pr(1, a), pr(2, b), pr(3, c)];
    // A result of a run asked for has its row; one that still runs has no outcome.
    const runs: RetestRun[] = prs.flatMap((p) => (p.result === null ? [] : [run(p.number, { outcome: p.result === 'going' ? null : p.result })]));
    if (stacked) runs.push(run(2, { after: 'head-1' }));
    const r = next(prs, { runs, inProgress, stopped });
    const at = JSON.stringify([a, b, c, stacked, inProgress, stopped]);
    assert.ok(r.ask.length <= Math.max(0, RUNS_AT_ONCE - inProgress), at);
    if (stopped) assert.equal(r.ask.length, 0, at);
    const keys = r.ask.map((x) => `${x.task} ${x.base} ${x.after}`);
    assert.equal(new Set(keys).size, keys.length, at);
    for (const x of r.ask) {
      const p = prs.find((y) => y.task === x.task)!;
      const first = x.after === null ? null : prs.find((y) => y.task === x.after)!;
      assert.equal(p.wait, null, at);
      assert.equal(first?.wait ?? null, null, at);
      assert.ok(!runs.some((y) => y.head === p.head && y.base === x.base && y.after === (first?.head ?? null)), `asked before: ${at}`);
      if (!first) assert.equal(p.result, null, at);
      else assert.ok(first.number < p.number && [first, p].every((y) => y.result === null || y.result === 'going' || y.result === 'passed'), at);
    }
    for (const p of prs) {
      if (p.result !== null) assert.ok(!r.waits.has(p.task), at);
      else assert.equal(r.waits.get(p.task) === null, r.ask.some((x) => x.task === p.task && x.after === null), at);
      if (p.result === null) assert.ok(r.waits.has(p.task), at);
    }
    // Places are not left free while something is wanted.
    if (!stopped && r.ask.length < RUNS_AT_ONCE - inProgress) assert.ok([...r.waits].every(([t, w]) => w === null || prs.find((p) => p.task === t)!.wait === w), at);
  }
  assert.equal(seen, 9 ** 3 * 12);
});

test('the first in the merge line goes first, then the second after it, then the others, the second included; a tie goes by number', () => {
  const prs = [pr(1, { place: 9 }), pr(2), pr(3)];
  assert.deepEqual(says(next(prs)), ['demo.2', 'demo.3 after demo.2']);
  const had = [run(2), run(3, { after: 'head-2' })];
  const left = prs.map((p) => (p.number === 2 ? { ...p, result: 'going' as const } : p));
  assert.deepEqual(says(next(left, { runs: had })), ['demo.3', 'demo.1']);
  assert.deepEqual(says(next([pr(5, { place: 1 }), pr(4, { place: 1 })])), ['demo.4', 'demo.5 after demo.4']);
});

test('a PR somebody has to act on holds no place in the stack, and is still tested by itself', () => {
  assert.deepEqual(says(next([pr(1, { held: () => true }), pr(2), pr(3)])), ['demo.2', 'demo.3 after demo.2']);
  const green = [pr(1, { held: () => true }), pr(2, { result: 'passed' }), pr(3, { result: 'passed' })];
  assert.deepEqual(says(next(green)), ['demo.3 after demo.2', 'demo.1']);
});

test('a PR whose test on this base ended badly holds no place in the stack', () => {
  const prs = [pr(1, { result: 'failed' }), pr(2), pr(3)];
  assert.deepEqual(says(next(prs, { runs: [run(1, { outcome: 'failed' })] })), ['demo.2', 'demo.3 after demo.2']);
});

test('two PRs on one head each have a run of their own, whichever is ready first, and neither is tested after the other', () => {
  const same = { head: 'head-1' };
  assert.deepEqual(says(next([pr(1), pr(2, same)])), ['demo.1', 'demo.2'], 'ready together');
  for (const outcome of ['passed', 'failed', null] as const) {
    const had = pr(1, { result: outcome ?? 'going' });
    assert.deepEqual(says(next([had, pr(2, same)], { runs: [run(1, { outcome })] })), ['demo.2'], `the second ready later, ${outcome}`);
  }
  assert.deepEqual(says(next([pr(1), pr(2, { ...same, result: 'passed' })], { runs: [run(2, { ...same, outcome: 'passed' })] })), ['demo.1'], 'the first ready later');
  assert.deepEqual(says(next([pr(1, { result: 'going' }), pr(2, { ...same, result: 'going' }), pr(3)], { runs: [run(1), run(2, same)] })), ['demo.3 after demo.1', 'demo.3'], 'the next with a head of its own is the second');
});

test('each base branch has its own tip and order, and all share the two places', () => {
  const release = { baseRef: 'release', base: 'rel-2' };
  const tips = new Map<string, Tip>([['main', { commit: M, is: null }], ['release', { commit: 'rel-2', is: null }]]);
  const r = next([pr(1), pr(2, release), pr(3)], { tips });
  assert.deepEqual(r.ask, [{ task: 'demo.1', base: M, after: null }, { task: 'demo.2', base: 'rel-2', after: null }]);
  assert.match(r.waits.get('demo.3')!, /a place is free: 2 of its runs are in progress in acme\/demo/);
});

test('the tip is the one the latest poll saw, so rows that differ do not take turns', () => {
  const [early, late] = ['2026-12-30T10:00:00Z', '2026-12-30T10:01:00Z'];
  const both = [{ baseRef: 'main', base: M, polledAt: late }, { baseRef: 'main', base: OLD, polledAt: early }, { baseRef: 'release', base: 'rel', polledAt: early }];
  for (const rows of [both, [...both].reverse()]) assert.deepEqual(Object.fromEntries(tipsOf(rows)), { main: M, release: 'rel' });
});

test('a stacked result is one on the tip only when the tip has the tested base as its one parent and exactly the tree named', () => {
  const T = 'tree';
  const ran = (o: Partial<RetestRun> = {}) => ({ base: OLD, tree: T, outcome: 'passed' as const, ...o });
  assert.equal(stackedOn(ran(), { parents: [OLD], tree: T }), 'match');
  assert.equal(stackedOn(ran({ outcome: 'failed' }), { parents: [OLD], tree: T }), 'match');
  for (const is of [{ parents: ['other'], tree: T }, { parents: [OLD, 'head-1'], tree: T }, { parents: [], tree: T }, { parents: [OLD], tree: 'other' }, 'unknown'] as const) {
    assert.equal(stackedOn(ran(), is as Tip['is']), 'none', JSON.stringify(is));
  }
  assert.equal(stackedOn(ran({ tree: null, outcome: 'failed' }), { parents: [OLD], tree: T }), 'none', 'its merge failed, or a job named none');
  for (const outcome of ['cancelled', 'lost', 'unreadable', 'refused'] as const) assert.equal(stackedOn(ran({ outcome }), null), 'none');
  assert.equal(stackedOn(ran(), null), 'unread');
  assert.equal(stackedOn(ran({ tree: null, outcome: null }), { parents: [OLD], tree: T }), 'may');
  assert.equal(stackedOn(ran({ tree: null, outcome: null }), { parents: ['other'], tree: T }), 'none');
});

test('an ordinary run waits while a stacked one may count for the tip, and starts once it cannot', () => {
  const only = (is: Tip['is'], o: Partial<RetestRun>) => next([pr(2)], { tips: tip(is), runs: [run(2, { base: OLD, after: 'head-1', ...o })] });
  const [match, other] = [{ parents: [OLD], tree: 'T' }, { parents: ['x'], tree: 'T' }];
  assert.match(only(null, { outcome: 'passed', tree: 'T' }).waits.get('demo.2')!, /GitHub has said what main's new commit is/);
  assert.match(only(match, {}).waits.get('demo.2')!, /the run of it after the PR that has merged has ended/);
  assert.deepEqual(says(only(match, {})), []);
  assert.deepEqual(says(only(other, {})), ['demo.2']);
  assert.deepEqual(says(only(match, { outcome: 'passed', tree: 'else' })), ['demo.2']);
  assert.deepEqual(says(only('unknown', { outcome: 'passed', tree: 'T' })), ['demo.2']);
  assert.deepEqual(says(only(match, { outcome: 'cancelled' })), ['demo.2']);
});
