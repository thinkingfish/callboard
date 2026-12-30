// The test queue's two lanes (src/core/testqueue.ts): what a run costs, from
// what its files cost when they last passed; which lane it waits in; and
// which waiting run goes next. All on figures the tests give: no machine is
// measured, and no time passes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ORDER_FORMAT, SUBSTANTIAL, chargeHolder, chargeStart, estimate, laneOf, lineOf, turnOf, type FileCosts, type LaneState, type Placed,
} from '../src/core/testqueue.ts';

const MIN = 60_000;
const T0 = 1_000_000_000;
/** Costs in minutes of CPU, and of time where it differs. */
const costs = (o: Record<string, number | [number, number]>): FileCosts => ({
  cpu: new Map(Object.entries(o).map(([f, c]) => [f, (typeof c === 'number' ? c : c[0]) * MIN])),
  times: new Map(Object.entries(o).map(([f, c]) => [f, (typeof c === 'number' ? c : c[1]) * MIN])),
});
const near = (a: number, b: number, what?: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what ?? ''} ${a} is ${b}`);
const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `test/${prefix}${i}.test.ts`);

test('a run costs the CPU time its files used when they last passed, and a quick check its typecheck besides', () => {
  const c = costs({ a: 1.5, b: 0.5, e: 3 });
  near(estimate([{ files: ['a', 'b'], atOnce: 8 }], c).coreMin, 2);
  near(estimate([{ files: ['a', 'b'], atOnce: 8 }, { files: ['e'], atOnce: 4 }], c).coreMin, 5);
  near(estimate([{ files: ['a', 'b'], atOnce: 8 }], c, true).coreMin, 2.25);
  near(estimate([{ files: [], atOnce: 8 }], c, true).coreMin, 0.25);
});

test('a file with no record counts as one core-minute over one minute; one whose CPU time alone is known as using one core', () => {
  const none = costs({});
  const e = estimate([{ files: names('x', 16), atOnce: 8 }], none);
  near(e.coreMin, 16);
  near(e.cores, 8, 'sixteen minutes of files, eight at once: two minutes');
  near(e.ms, 2 * MIN);
  const cpuOnly = { cpu: new Map([['a', 3 * MIN]]), times: new Map() };
  near(estimate([{ files: ['a'], atOnce: 8 }], cpuOnly).ms, 3 * MIN);
  const timeOnly = { cpu: new Map(), times: new Map([['a', 5 * MIN]]) };
  near(estimate([{ files: ['a'], atOnce: 8 }], timeOnly).coreMin, 1);
  near(estimate([{ files: ['a'], atOnce: 8 }], timeOnly).cores, 1);
});

test('the cores a run is expected to use are its larger tier\'s: CPU time over the longest file\'s time, or over the files\' times shared out, whichever is longer', () => {
  near(estimate([{ files: ['a', 'b'], atOnce: 8 }], costs({ a: 4, b: 2 })).cores, 1.5, 'six minutes of CPU over the longest file\'s four');
  near(estimate([{ files: names('x', 80), atOnce: 8 }], costs(Object.fromEntries(names('x', 80).map((f) => [f, [0.5, 1] as [number, number]])))).cores, 4, 'forty minutes of CPU over eighty of files, eight at once');
  const both = estimate([{ files: ['a'], atOnce: 8 }, { files: ['e'], atOnce: 4 }], costs({ a: 2, e: [6, 2] }));
  near(both.cores, 3, 'the end-to-end tier\'s');
  near(both.ms, 4 * MIN, 'one after the other');
  near(estimate([{ files: ['a'], atOnce: 8 }], costs({ a: 2 }), true).ms, 2.25 * MIN);
  near(estimate([], costs({}), true).cores, 1, 'the typecheck alone');
});

test('a run is fast when it costs at most four fifths of its checkout\'s suite', () => {
  // As measured on 2026-12-29: 148 unit and CLI files of 26.3 core-minutes and 42 end-to-end files of 11.3.
  const unit = names('u', 148);
  const e2e = names('e2e-', 42);
  const c = costs(Object.fromEntries([...unit.map((f) => [f, 26.3 / 148]), ...e2e.map((f) => [f, 11.3 / 42])]) as Record<string, number>);
  const line = lineOf([...unit, ...e2e], c);
  near(line, 30.08);
  const quick = (n: number) => estimate([{ files: unit, atOnce: 8 }, { files: e2e.slice(0, n), atOnce: 2 }], c, true).coreMin;
  assert.equal(laneOf(quick(0), line), 'fast');
  assert.equal(laneOf(quick(13), line), 'fast');
  assert.equal(laneOf(quick(14), line), 'slow');
  assert.equal(laneOf(estimate([{ files: unit, atOnce: 8 }, { files: e2e, atOnce: 4 }], c).coreMin, line), 'slow');
});

// ---------------------------------------------------------------- who goes next

let pid = 100;
const LINE = 30;
const at = (n: number) => T0 + n;
const waiter = (arrived: number, o: Partial<Placed>): Placed => ({ pid: pid++, arrived: at(arrived), format: ORDER_FORMAT, e2e: false, e2eRuns: 2, line: LINE, ...o });
const fast = (arrived: number, coreMin = 22, o: Partial<Placed> = {}) => waiter(arrived, { lane: 'fast', coreMin, quick: true, ...o });
const slow = (arrived: number, coreMin = 37, o: Partial<Placed> = {}) => waiter(arrived, { lane: 'slow', coreMin, e2e: true, ...o });
/** A waiter of a runner from before the lanes: its ticket says neither lane nor cost. */
const laneless = (arrived: number, o: Partial<Placed> = {}): Placed => ({ pid: pid++, arrived: at(arrived), format: ORDER_FORMAT, e2e: true, e2eRuns: 2, ...o });
const free: LaneState = { slowE2e: 0, inE2e: 0, place: false, passed: 0 };
const turn = (me: Placed, ws: Placed[], s: Partial<LaneState> = {}) => turnOf(me, ws, { ...free, ...s }, [], T0);
/** The waiters that may go now, had the machine room. */
const next = (ws: Placed[], s: Partial<LaneState> = {}) => ws.filter((w) => { const x = turn(w, ws, s); return x.ahead === 0 && !x.held; }).map((w) => w.pid);

test('the first run of the fast lane goes before the slow lane\'s, whenever each came; each lane keeps its own order', () => {
  const [s1, f1, s2, f2] = [slow(1), fast(2), slow(3), fast(4)];
  const ws = [f2, s2, s1, f1];
  assert.deepEqual(next(ws), [f1.pid]);
  assert.deepEqual([f1, f2, s1, s2].map((w) => turn(w, ws).ahead), [0, 1, 1, 2]);
  assert.deepEqual(next([s1, s2]), [s1.pid]);
});

test('a lane whose first run its limit or the quick place holds does not hold the other lane', () => {
  const [s, f] = [slow(1), fast(2)];
  assert.equal(turn(s, [s, f], { slowE2e: 2, inE2e: 2 }).held, 'limit');
  assert.deepEqual(next([s, f], { slowE2e: 2, inE2e: 2 }), [f.pid]);
  assert.equal(turn(f, [s, f], { place: true }).held, 'place');
  assert.deepEqual(next([s, f], { place: true }), [s.pid], 'the full run goes while a quick check waits for another');
  assert.equal(turn(s, [s], { slowE2e: 0, inE2e: 3 }).held, null, 'a fast run\'s end-to-end files do not count toward the limit');
});

test('one run that needs the quick place goes at a time: a fast run of more than 2 core-minutes, or a quick check in either lane; a cheap run needs only room', () => {
  const s = { place: true };
  const held = (w: Placed) => turn(w, [w], s).held;
  assert.equal(held(fast(1, 22)), 'place');
  assert.equal(held(fast(1, 22, { quick: false })), 'place', 'a run of named files that costs as much');
  assert.equal(held(fast(1, SUBSTANTIAL)), null);
  assert.equal(held(fast(1, 0.4)), null, 'a quick check of docs');
  assert.equal(held(slow(1, 33, { quick: true })), 'place', 'a quick check its end-to-end files send to the slow lane');
  assert.equal(held(slow(1, 37)), null, 'a full run');
});

test('a cheap fast run goes ahead of earlier ones the quick place holds, and of none once it is free', () => {
  const [q1, q2, docs, one, full] = [fast(1), fast(2), fast(3, 0.4), fast(4, 0.2, { quick: false }), slow(0)];
  const all = [q1, q2, docs, one, full];
  const turn = (me: Placed, s: Partial<LaneState>) => { const t = turnOf(me, all, { slowE2e: 0, inE2e: 0, place: false, passed: 0, ...s }, [], T0); return [t.ahead, t.held]; };
  const taken = { place: true };
  assert.deepEqual([docs, one].map((w) => turn(w, taken)), [[0, null], [1, null]], 'the held ones could not go anyway');
  assert.deepEqual([q1, q2].map((w) => turn(w, taken)), [[0, 'place'], [1, 'place']], 'they keep their order');
  assert.deepEqual(turn(full, taken), [1, null], 'the cheap one goes before the slow lane too');
  assert.deepEqual([q1, q2, docs, one].map((w) => turn(w, {})), [[0, null], [1, null], [2, null], [3, null]]);
  // The bound holds for it as for any fast run.
  const spent = turnOf(docs, all, { slowE2e: 0, inE2e: 0, place: true, passed: 59.9 }, [], T0);
  assert.deepEqual([spent.yields, spent.ahead], [true, 1]);
});

test('two quick checks of the whole tier never go together, though missing records put the line above both, or one is in the slow lane', () => {
  // No end-to-end file on record: 42 of them at the default make the line 54.6, and 26.5 twice is 53.
  const unit = names('u', 148);
  const c = costs(Object.fromEntries(unit.map((f) => [f, 26.3 / 148])));
  const line = lineOf([...unit, ...names('e2e-', 42)], c);
  near(line, 54.64);
  const cost = estimate([{ files: unit, atOnce: 8 }], c, true).coreMin;
  assert.equal(laneOf(cost, line), 'fast');
  assert.ok(2 * cost < line);
  const b = fast(2, cost, { line });
  assert.equal(turn(b, [b], { place: true }).held, 'place', 'while the first goes');
  const slowQuick = slow(3, 30.3, { quick: true });
  assert.equal(turn(slowQuick, [slowQuick], { place: true }).held, 'place');
});

test('the bound: fast runs pass a slow run that may go until, with the next one, they add up to more than twice the line', () => {
  const s = slow(1);
  const f = fast(2);
  assert.deepEqual(next([s, f], { passed: 22 }), [f.pid], '44 of 60');
  const third = turn(f, [s, f], { passed: 44 });
  assert.deepEqual([third.ahead, third.yields], [1, true], 'the third would make it 66');
  assert.deepEqual(next([s, f], { passed: 44 }), [s.pid]);
  assert.deepEqual(next([s, fast(2, 16)], { passed: 44 }).length, 1);
  assert.equal(turn(fast(2, 16), [s], { passed: 44 }).yields, false, '60 is not more than 60');
  assert.deepEqual(next([s, fast(3, 80, { lane: 'fast' })], { passed: 0 }).includes(s.pid), false, 'the first may always pass, whatever it costs');
  // The slow run its limit holds is not one that may go.
  assert.deepEqual(next([s, f], { passed: 44, slowE2e: 2, inE2e: 2 }), [f.pid]);
  assert.equal(turn(fast(2, 22, { line: 1 }), [s], { passed: 22 }).yields, false, 'the line is the slow run\'s, not the fast one\'s');
});

test('the count: a fast run that starts adds its cost while a slow run waits that its limit would let go; a slow run that starts, or none waiting, takes it back to zero', () => {
  const s = slow(1);
  const f = fast(2);
  const st = (o: Partial<LaneState>): LaneState => ({ ...free, ...o });
  assert.equal(chargeStart(f, [s, f], st({ passed: 22 }), [], T0), 44);
  assert.equal(chargeStart(f, [s, f], st({ passed: 22, slowE2e: 2 }), [], T0), 22, 'the limit holds the slow run: it is not passed');
  assert.equal(chargeStart(f, [f], st({ passed: 22 }), [], T0), 0, 'no slow run waits');
  assert.equal(chargeStart(s, [s, f], st({ passed: 44 }), [], T0), 0);
  const quickSlow = slow(1, 33, { quick: true });
  assert.equal(chargeStart(fast(2, 1), [quickSlow], st({ passed: 22, place: true }), [], T0), 23, 'held by the quick place alone, it is passed');
});

test('a steady stream of quick checks passes a slow run by at most twice the line', () => {
  for (const cost of [0.4, 5, 16, 22, 29]) {
    const s = slow(0);
    let passed = 0;
    let sum = 0;
    for (let i = 1; ; i++) {
      const f = fast(i, cost);
      if (next([s, f], { passed })[0] === s.pid) break;
      passed = chargeStart(f, [s, f], { ...free, passed }, [], T0);
      sum += cost;
      assert.ok(i < 1000, 'the slow run goes in the end');
    }
    assert.ok(sum <= 2 * LINE + 1e-9 && sum > 2 * LINE - cost - 1e-9, `runs of ${cost} passed it by ${sum}`);
  }
});

test('a sandboxed run that holds the quick place is charged one line, once, by the slow lane\'s first run, though that run needs the place itself', () => {
  const s = slow(1, 33, { quick: true });
  const st = (passed: number, o: Partial<LaneState> = {}): LaneState => ({ ...free, place: true, passed, ...o });
  let c = { passed: 0, charged: null as string | null };
  const look = (holder: string | null, o: Partial<LaneState> = {}) => (c = chargeHolder(s, [s], st(c.passed, o), c.charged, holder, [], T0));
  look('11:1');
  assert.deepEqual(c, { passed: 30, charged: '11:1' });
  for (let i = 0; i < 5; i++) look('11:1');
  assert.equal(c.passed, 30, 'once, however many checks see it');
  look(null);
  assert.equal(c.passed, 30, 'the place is free, or a listed run has it');
  look('12:7', { slowE2e: 2, inE2e: 2 });
  assert.equal(c.passed, 30, 'its lane\'s limit holds it: it is not passed');
  look('12:7');
  look('12:7');
  assert.equal(c.passed, 60);
  // The third is a cheap one: it needs the place all the same, and yields.
  const third: Placed = fast(5, 0.4, { place: true });
  assert.equal(turn(third, [s], { place: true, passed: 60 }).held, 'place');
  assert.equal(turn(third, [s], { passed: 60 }).yields, true);
  assert.deepEqual(next([s], { passed: 60 }), [s.pid]);
  const second = slow(2);
  assert.equal(chargeHolder(second, [s, second], st(0), null, '11:1', [], T0).passed, 0, 'only the first of the lane charges');
  assert.equal(chargeHolder(fast(3), [s], st(0), null, '11:1', [], T0).passed, 0);
});

test('a waiter from before the lanes waits in the slow lane; no fast run ahead of it in line yields to it, as it waits for them all', () => {
  const [f1, o, f2] = [fast(1), laneless(2), fast(3)];
  assert.deepEqual(next([f1, o], { passed: 50 }), [f1.pid], 'it would wait for f1, so f1 goes');
  assert.equal(turn(o, [f1, o], { passed: 50 }).ahead, 1);
  assert.deepEqual(next([o, f2], { passed: 50 }), [o.pid], 'f2 came after it, and yields');
  const s = slow(3);
  assert.equal(turn(s, [o, s]).ahead, 1, 'a slow run keeps its place behind it');
});

test('some waiting run may always start on a machine with no run in progress, whatever is waiting and however much has passed', () => {
  let seed = 11;
  const rnd = (n: number) => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let x = Math.imul(seed ^ (seed >>> 15), seed | 1);
    x = (x + Math.imul(x ^ (x >>> 7), x | 61)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
  const kinds = [
    () => fast(rnd(6), 0.4), () => fast(rnd(6), 22), () => fast(rnd(6), 90, { line: 120 }), () => slow(rnd(6)), () => slow(rnd(6), 33, { quick: true, line: 5 }), () => slow(rnd(6), 33, { e2e: false }),
    () => laneless(rnd(6)), () => laneless(rnd(6), { e2e: false }), () => laneless(rnd(6), { format: undefined }), () => fast(rnd(6), 1, { place: true }),
  ];
  let yielded = 0;
  for (let round = 0; round < 3000; round++) {
    const ws = Array.from({ length: 1 + rnd(7) }, () => kinds[rnd(kinds.length)]!());
    const requests = Array.from({ length: rnd(3) }, (_, i) => ({ key: `pid-${i}`, at: T0 + i, by: 'developer', pid: ws[rnd(ws.length)]!.pid }));
    const passed = [0, 10, 44, 200][rnd(4)]!;
    let goes = 0;
    for (const w of ws) {
      // The oldest runners count the waiters that came before them, and read no request.
      const x = w.format ? turnOf(w, ws, { ...free, passed }, requests, T0) : { ahead: ws.filter((o) => o.arrived < w.arrived || (o.arrived === w.arrived && o.pid < w.pid)).length, held: null, yields: false };
      if (x.ahead === 0 && !x.held) goes++;
      if (x.yields) yielded++;
    }
    assert.ok(goes >= 1, `round ${round}: ${JSON.stringify({ ws, requests, passed })}`);
  }
  assert.ok(yielded > 300, `the bound held runs in ${yielded} cases`);
});
