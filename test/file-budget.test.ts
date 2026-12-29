// The rules of a test file's budget (test/file-budget.ts), on process lists
// and times the test makes up. test/runner-budget.test.ts runs the runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { budgetFor, fileWatch, FILE_BUDGET_MS, type Proc, quarterNotices } from './file-budget.ts';

const PHASE = 100;
const proc = (pid: number, ppid: number, o: Partial<Proc> = {}): Proc => ({ pid, ppid, pgrp: PHASE, state: 'S', start: pid, ...o });
const phase = proc(PHASE, 1);

/** A watch of one phase whose file processes are its children 201 (a.test.ts) and 202 (b.test.ts), each with 10 s, stepped every second. */
function watched(o: { held?: () => string[] } = {}) {
  const files = new Map([[201, 'a.test.ts'], [202, 'b.test.ts']]);
  return fileWatch({ phase: PHASE, fileOf: (pid) => files.get(pid) ?? null, budget: () => 10_000, maxStepMs: 2000, held: (f) => (o.held?.() ?? []).includes(f) });
}

/** Steps the watch each second from `from` to `to`, and returns the files it found past their budgets, each with when. */
function steps(w: ReturnType<typeof watched>, procs: Proc[], from: number, to: number): string[] {
  const out: string[] = [];
  for (let s = from; s <= to; s++) for (const x of w.step(procs, s * 1000)) out.push(`${x.file} at ${s}s`);
  return out;
}

test('a file\'s budget is ten times its last time, and never under the floor', () => {
  assert.equal(budgetFor(undefined), FILE_BUDGET_MS, 'no time recorded');
  assert.equal(budgetFor(5000), FILE_BUDGET_MS);
  assert.equal(budgetFor(300_000), 3_000_000);
  assert.equal(budgetFor(5000, 1000), 50_000, 'a floor of the caller\'s own');
});

test('a file is past its budget once it has run that long, and is said once; one that ended is not', () => {
  const w = watched();
  assert.deepEqual(steps(w, [phase, proc(201, PHASE), proc(202, PHASE)], 0, 5), []);
  assert.deepEqual(steps(w, [phase, proc(201, PHASE)], 6, 30), ['a.test.ts at 10s']);
});

test('time the CPU gate holds a file does not count', () => {
  let held = ['a.test.ts'];
  const w = watched({ held: () => held });
  assert.deepEqual(steps(w, [phase, proc(201, PHASE)], 0, 60), []);
  held = [];
  assert.deepEqual(steps(w, [phase, proc(201, PHASE)], 61, 80), ['a.test.ts at 70s']);
});

test('time in which the runner itself did not run, as while the machine slept, counts as one step at most', () => {
  const w = watched();
  assert.deepEqual(steps(w, [phase, proc(201, PHASE)], 0, 1), []);
  assert.deepEqual(steps(w, [phase, proc(201, PHASE)], 3601, 3620), ['a.test.ts at 3608s']);
});

test('what a file still runs is every process under it, and one seen under it whose parent has ended since, but not one that left the run\'s process group', () => {
  const w = watched();
  // 303 is a daemon's: it leaves the group, as a tmux server does, and its parent ends.
  steps(w, [phase, proc(201, PHASE), proc(301, 201), proc(302, 301), proc(303, 301, { pgrp: 303 }), proc(401, 202)], 0, 1);
  const later = [phase, proc(201, PHASE), proc(302, 1), proc(303, 1, { pgrp: 303 }), proc(304, 302, { pgrp: 304 }), proc(305, 201, { state: 'Z' })];
  for (let s = 2; s < 10; s++) assert.deepEqual(w.step(later, s * 1000), []);
  const [over] = w.step(later, 10_000);
  assert.deepEqual(over!.others.map((p) => p.pid), [302, 304]);
});

test('a file whose own process ended is still running while a process it left in the run\'s group runs: it may hold the file\'s output open', () => {
  const w = watched();
  steps(w, [phase, proc(201, PHASE), proc(301, 201)], 0, 1);
  assert.deepEqual(steps(w, [phase, proc(301, 1)], 2, 20), ['a.test.ts at 10s']);
});

test('a pid another process took since is not the file\'s', () => {
  const w = watched();
  steps(w, [phase, proc(201, PHASE), proc(301, 201)], 0, 1);
  assert.deepEqual(steps(w, [phase, proc(301, 1, { start: 999 })], 2, 20), []);
});

test('the open files are those running now, each with its time used and its budget, the longest first; one the gate holds, or that ended, is not', () => {
  let held: string[] = [];
  const w = watched({ held: () => held });
  steps(w, [phase, proc(201, PHASE)], 0, 2);
  steps(w, [phase, proc(201, PHASE), proc(202, PHASE)], 3, 5);
  assert.deepEqual(w.open(), [{ file: 'a.test.ts', ms: 5000, budgetMs: 10_000 }, { file: 'b.test.ts', ms: 2000, budgetMs: 10_000 }]);
  held = ['b.test.ts'];
  assert.deepEqual(w.open().map((x) => x.file), ['a.test.ts']);
  held = [];
  steps(w, [phase, proc(202, PHASE)], 6, 6);
  assert.deepEqual(w.open(), [{ file: 'b.test.ts', ms: 3000, budgetMs: 10_000 }]);
});

test('a file is named once at each quarter of its budget but the last, which its ending says; before the first quarter, never', () => {
  const due = quarterNotices();
  const said = (ms: number) => due([{ file: 'a.test.ts', ms, budgetMs: 1000 }, { file: 'b.test.ts', ms: 10, budgetMs: 1000 }]).map((x) => `${x.file} ${x.ms}`);
  assert.deepEqual([0, 249, 250, 300, 499, 510, 740, 760, 990, 1000, 1200].map(said), [[], [], ['a.test.ts 250'], [], [], ['a.test.ts 510'], [], ['a.test.ts 760'], [], [], []]);
  // A look that comes late names it once, not once for each quarter it passed.
  assert.deepEqual(quarterNotices()([{ file: 'a.test.ts', ms: 800, budgetMs: 1000 }]).length, 1);
});
