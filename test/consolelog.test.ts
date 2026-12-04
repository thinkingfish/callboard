// The console's record of itself (src/consolelog.ts): the action log, which
// keeps actions in flight however many come after, the requests in flight
// and the slow ones, and the hold-ups of the event loop with the requests
// that ran in them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type ActionEntry, actionLog, activity, secs, shownArg } from '../src/consolelog.ts';

test('the log keeps the newest actions and every one in flight; waits end when the action does, and each change is told', () => {
  const told: string[] = [];
  const log = actionLog((e) => told.push(`${e.id}:${e.state}`), 3);
  const add = (id: string, at: number) => log.add({ id, command: `callboard ack ${id}`, target: id, state: 'queued', receivedAt: at });
  const slow = add('a', 1);
  const w = log.wait(slow, { kind: 'tick-lock', since: 2, detail: "callboard process 42 (a watcher's pass)", holder: { pid: 42, what: "a watcher's pass", since: 0 } });
  for (const [i, id] of ['b', 'c', 'd', 'e'].entries()) log.finish(add(id, 10 + i), 'done', 20 + i, 0, 'ok');
  // a is still in flight: the oldest finished ones went instead.
  assert.deepEqual(log.list().map((e) => e.id), ['e', 'd', 'a']);
  assert.equal(log.get('b'), undefined);
  assert.equal(w.until, null);
  log.finish(slow, 'timed-out', 99, null, 'x'.repeat(5000));
  assert.equal(w.until, 99, 'its open wait ends with it');
  assert.equal(slow.output.length, 4001, 'what it printed is kept, cut');
  assert.equal(slow.stopping, null);
  assert.deepEqual(told.filter((x) => x.startsWith('a:')), ['a:queued', 'a:queued', 'a:timed-out']);
  // Ending a wait twice keeps its first end.
  log.endWait(slow, w, 200);
  assert.equal(w.until, 99);
  const e: ActionEntry | undefined = log.get('a');
  assert.equal(e?.finishedAt, 99);
});

test('an action added already ended, as a refused one is, is told once, with its reason, cut like any output', () => {
  const told: ActionEntry[] = [];
  const log = actionLog((e) => told.push({ ...e }));
  log.add({ id: 'r', command: 'callboard bogus', target: '', state: 'refused', receivedAt: 1, finishedAt: 2, output: 'y'.repeat(5000) });
  assert.equal(told.length, 1);
  assert.equal(told[0]!.state, 'refused');
  assert.equal(told[0]!.finishedAt, 2);
  assert.equal(told[0]!.output.length, 4001);
});

test('requests: those in flight, the slow ones, and a hold-up names those that ran in it', () => {
  const s = activity();
  // A board read that ended before the hold-up began is not named in it.
  const board = s.begin('GET /api/board', 500);
  s.end(board, 200, 600);
  const screen = s.begin('GET /api/screen', 1000);
  const action = s.begin('POST /api/action', 2000);
  assert.deepEqual(s.inFlight().map((r) => r.route), ['GET /api/screen', 'POST /api/action']);
  // The screen read held the loop from 1000 to 245000.
  s.end(screen, 200, 245_000);
  assert.deepEqual(s.slow().map((r) => [r.route, r.ms]), [['GET /api/screen', 244_000]]);
  const stall = s.stall(244_000, 245_100);
  assert.deepEqual(stall.during, ['POST /api/action (running 4m 03s)', 'GET /api/screen (took 4m 04s)']);
  assert.deepEqual(s.stalls(), [stall]);
  // A request ended twice counts once.
  s.end(screen, 200, 300_000);
  assert.equal(s.slow().length, 1);
});

test('times and arguments as the health view shows them', () => {
  assert.deepEqual([850, 4200, 12_400, 185_000, 7_440_000].map(secs), ['850ms', '4.2s', '12s', '3m 05s', '2h 04m']);
  assert.equal(shownArg('Q119'), 'Q119');
  assert.equal(shownArg('--comment=two words'), '"--comment=two words"');
  assert.equal(shownArg(`--comment=${'x'.repeat(100)}`).length, 78);
});
