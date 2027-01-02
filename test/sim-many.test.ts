// Several tasks in two or more workspaces, driven by hand (test/sim/drive.ts):
// the cases random runs seldom meet, and each rule of test/sim/lanes.ts,
// test/sim/limits.ts, and test/sim/many.ts reached on purpose. Every
// invariant is checked after each event, as in any run. Fixed seeds are in
// test/sim-many-seeds.test.ts; npm run sim -- --many --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANES } from '../src/cli/access.ts';
import { all, one } from '../src/store.ts';
import type { DevAct } from './sim/developer.ts';
import { Drive, severalOf } from './sim/drive.ts';
import type { Role } from './sim/harness.ts';
import { READS, readsFor, TRIES } from './sim/lanes.ts';
import { type Entry, type RunConfig, runSim } from './sim/scheduler.ts';

const status = (d: Drive, id: string) => one<{ status: string }>(d.w.db, 'SELECT status FROM participants WHERE id = ?', id)!.status;
const waiting = (d: Drive) => all<{ participant_id: string }>(d.w.db, 'SELECT participant_id FROM launch_waits ORDER BY since, participant_id').map((x) => x.participant_id);
const ended = (d: Drive, task: string) => all<{ detail: string }>(d.w.db, "SELECT detail FROM events WHERE task_id = ? AND kind = 'session-ended' ORDER BY id", task).map((x) => x.detail.split(' ')[0]!);

/** Starts a task, whose sessions then begin and report; the next pass reads that. */
function start(d: Drive, on: number): void {
  d.dev({ act: 'start' }, undefined, on);
  for (const who of ['author', 'reviewer'] as Role[]) d.finishTurn(who, on);
  d.tick();
}

/** Every session, the advisors' too, goes on until it has nothing to do, and the next pass reads that, so the line of launches moves on. */
function settle(d: Drive): void {
  for (let e = d.w.fairNext(0); e.k === 'actor'; e = d.w.fairNext(0)) d.do(e);
  d.tick();
}

/** Closes the first task, or abandons it before its review converged; Callboard refuses either while it has just prompted a session of it. */
function closeFirst(d: Drive): void {
  for (let i = 0; i < 6 && !d.w.first.closedAt; i++) {
    settle(d);
    const close: DevAct = { act: 'close' };
    d.dev(d.w.enabled({ k: 'dev', a: close }) ? close : { act: 'abandon' });
  }
  assert.ok(d.w.first.closedAt, d.w.printed);
}

test('every read a session has is one the simulated sessions run', () => {
  const reads = Object.entries(LANES).flatMap(([cmd, e]) => ('subs' in e
    ? [...Object.entries(e.subs).filter(([, s]) => s.lane === 'read').map(([sub]) => `${cmd} ${sub}`), ...(e.other.lane === 'read' ? [cmd] : [])]
    : e.lane === 'read' ? [cmd] : []));
  for (const r of reads) assert.ok(READS[r], `READS (test/sim/lanes.ts) has no "${r}": add it with its arguments`);
});

test('a launch the developer gave up is recorded as ended once, though the task is closed, reopened, and closed again', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0 }] } });
  d.dev({ act: 'start' });
  d.do({ k: 'no-start', who: 'author' });
  d.finishTurn('reviewer');
  d.do({ k: 'jump', ms: 61_000 });
  d.tick();
  d.dev({ act: 'give-up', who: 'author' });
  for (let i = 0; i < 2; i++) {
    d.dev({ act: 'abandon' });
    if (i === 0) d.dev({ act: 'reopen' });
  }
  assert.equal(ended(d, 'quokkawork.1').filter((x) => x === 'L1').length, 1);
});

test('the session limit counts no advisor: one starts beside a pair at the limit, and the next launch in line starts once the pair closes, the advisor still there', (t) => {
  const d = new Drive(t, { many: { limits: [2], tasks: [{ ws: 0 }, { ws: 0 }] } });
  start(d, 0);
  d.dev({ act: 'start' }, undefined, 1);
  assert.deepEqual(waiting(d), ['quokkawork.2.author', 'quokkawork.2.reviewer']);
  const live = () => [...d.w.runtime.live.values()].filter((s) => s.actor.alive).map((s) => s.actor.caller.participant).sort();
  d.until('an advisor to start for the converged review', () => live().some((x) => x.endsWith('.advisor')), 120);
  assert.deepEqual(live().filter((x) => !x.endsWith('.advisor')), ['quokkawork.1.author', 'quokkawork.1.reviewer']);
  assert.equal(waiting(d).length, 2, 'the limit still holds the second pair');
  d.until('the first task to close', () => !!d.w.tasks[0]!.closedAt);
  // The advisor's briefing ended with its task; the workspace keeps one on standby.
  d.until('the second pair to start', () => !waiting(d).length);
  assert.ok(live().some((x) => x.endsWith('.advisor')));
  assert.ok(live().includes('quokkawork.2.author') && live().includes('quokkawork.2.reviewer'), live().join());
});

test('a workspace at its limit holds up no other, and a shortage of memory holds every one, which then start in turn', (t) => {
  const d = new Drive(t, { many: { limits: [2, null], tasks: [{ ws: 0 }, { ws: 0 }, { ws: 1 }] } });
  for (const ws of ['quokka', 'narwhal']) d.w.dev(['pref', 'set', '--workspace', ws, 'advisor', 'off']); // Each advisor's start would take a pass.
  start(d, 0);
  d.dev({ act: 'start' }, undefined, 1);
  d.do({ k: 'memory', short: true });
  d.dev({ act: 'start' }, undefined, 2);
  d.tick();
  assert.deepEqual(waiting(d), ['quokkawork.2.author', 'quokkawork.2.reviewer', 'narwhalwork.1.author', 'narwhalwork.1.reviewer'], 'short of memory, nothing starts');
  d.do({ k: 'memory', short: false });
  for (let i = 0; i < 6; i++) settle(d); // Long enough for the rule on turns to judge it.
  assert.deepEqual(waiting(d), ['quokkawork.2.author', 'quokkawork.2.reviewer'], 'the older launches wait for their own limit alone');
  closeFirst(d);
  for (let i = 0; i < 4; i++) settle(d);
  assert.deepEqual(waiting(d), []);
});

test('a place is kept for an older launch: a newer start of its workspace joins the line behind it, whatever its own initiative\'s limit', (t) => {
  for (const limit of [undefined, 9]) {
    const d = new Drive(t, { many: { limits: [3], tasks: [{ ws: 0 }, { ws: 0 }, { ws: 0, ...(limit ? { limit } : {}) }] } });
    start(d, 0);
    d.dev({ act: 'start' }, undefined, 1); // Its author takes the third place, and its reviewer waits.
    d.finishTurn('author', 1);
    d.tick();
    assert.deepEqual(waiting(d), ['quokkawork.2.reviewer']);
    // A session ends on its own, so there is room for one, and no pass has run yet.
    d.w.actorOf('reviewer')!.kill();
    d.w.db.prepare("UPDATE participants SET status = 'offline' WHERE id = 'quokkawork.1.reviewer'").run();
    d.dev({ act: 'start' }, undefined, 2);
    assert.equal(waiting(d)[0], 'quokkawork.2.reviewer');
    assert.equal(waiting(d).length, 3, waiting(d).join());
    d.tick();
    assert.ok(!waiting(d).includes('quokkawork.2.reviewer'), 'the older launch had the place');
  }
});

test('a close, a park, and a launch given up end the sessions of their own task alone', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0 }, { ws: 0 }, { ws: 0 }] } });
  start(d, 0);
  start(d, 1);
  d.dev({ act: 'start' }, undefined, 2);
  d.do({ k: 'no-start', who: 'author', on: 2 });
  d.finishTurn('reviewer', 2);
  d.do({ k: 'jump', ms: 61_000 });
  d.tick();
  d.dev({ act: 'give-up', who: 'author' }, undefined, 2);
  d.dev({ act: 'park', now: true }, undefined, 1);
  for (let i = 0; i < 3; i++) d.tick();
  assert.deepEqual(d.w.tasks.map((x) => x.closing!.sessions().filter((s) => s.actor.alive).length), [2, 0, 1]);
  closeFirst(d);
  assert.deepEqual(d.w.tasks.map((x) => x.closing!.sessions().filter((s) => s.actor.alive).length), [0, 0, 1]);
  assert.equal(status(d, 'quokkawork.3.reviewer'), 'running');
});

test('a question a session raises on another task is refused, and nothing of it reaches either task', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0 }, { ws: 0 }] } });
  start(d, 0);
  start(d, 1);
  const as = TRIES.findIndex((x) => x.how === 'as' && x.argv({ task: '', workspace: '', initiative: '', branch: '' })[0] === 'ask');
  d.do({ k: 'try', who: 'author', n: as, to: 1 });
  d.tick();
  assert.equal(one(d.w.db, "SELECT 1 FROM questions WHERE text LIKE 'TRY: %'"), undefined);
  assert.match(one<{ reason: string }>(d.w.db, 'SELECT reason FROM rejected_signals')!.reason, /a session sends signals only for its own task/);
});

test('work handed on to a branch whose worktree directories another task has starts no session in them', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0 }, { ws: 0 }] } });
  start(d, 0);
  start(d, 1);
  const a = d.w.actorOf('author')!;
  const note = join(d.w.paths.tmp, 'note.md');
  writeFileSync(note, 'Go on from here.\n');
  const r = d.w.cli(['derive', '--task', 'quokkawork.1', '--repo', d.w.first.repo.path, '--branch', 'feat-quokka-1', '--note-file', note], { cwd: a.cwd, caller: a.caller });
  assert.equal(r.code, 0, r.out);
  for (let i = 0; i < 3; i++) d.tick();
  assert.equal(d.w.runtime.live.size, 4, 'no session of a third task');
  assert.match(one<{ reason: string }>(d.w.db, 'SELECT reason FROM rejected_signals')!.reason, /would share its worktree directories with quokkawork\.2/);
});

test('a guess at another workspace\'s names tells a session nothing: not in an answer, an alert, or a notice that is missing', () => {
  const tries = TRIES.flatMap((x, n) => (x.how === 'dev' ? [] : [n]));
  const cfg: RunConfig = severalOf({ limits: [null, null], shared: true, tasks: [{ ws: 0 }, { ws: 1 }], guess: { ws: 0, names: 'real' } });
  const read = (n: number): Entry => ({ e: { k: 'read', who: 'reviewer', n } });
  const reads = readsFor({ task: '', workspace: '', initiative: '', repo: '' });
  const look: Entry[] = [{ e: { k: 'tick' } }, ...['attention', 'status'].map((c) => read(reads.findIndex((r) => r[0] === c)))];
  const begin = (on: number): Entry[] => [{ e: { k: 'dev', a: { act: 'start' }, ...(on ? { on } : {}) } },
    ...(['author', 'reviewer'] as const).flatMap((who) => Array.from({ length: 6 }, (): Entry => ({ e: { k: 'actor', who, ...(on ? { on } : {}) } }))), { e: { k: 'tick' } }];
  // Each twice: one refusal is not told of, and the second is. The pass after each batch tells what it will, and the session then looks.
  const log: Entry[] = [...begin(0), ...begin(1),
    ...[0, 9, 18].flatMap((from) => [...tries.slice(from, from + 9).flatMap((n) => [0, 0].map((): Entry => ({ e: { k: 'try', who: 'reviewer', n, to: 1 } }))), ...look])];
  const r = runSim(cfg, { replay: log, fairEvents: 10 });
  assert.equal(r.failure, null, r.failure?.message);
  assert.equal(r.kinds['sim:try-lane'], 6, JSON.stringify(r.kinds));
  assert.equal(r.kinds['sim:try-read'], 18);
  assert.ok(r.kinds['read-outside'], 'the real names were counted for the developer');
  assert.equal(r.seen!.filter((x) => x.includes(': callboard attention\n')).length, 3, 'its attention was compared after each batch');
});

test('a session that reads the advisor\'s status changes nothing, though the advisor\'s launch waited and has just been made', (t) => {
  const d = new Drive(t, { many: { limits: [null], tasks: [{ ws: 0 }] } });
  d.dev({ act: 'start' });
  d.do({ k: 'memory', short: true }); // Before a pass, so no advisor is on standby to take the work.
  const advisor = () => waiting(d).some((x) => x.endsWith('.advisor'));
  for (let i = 0; i < 20 && !advisor(); i++) { // Not until(): that brings memory back first.
    for (const who of ['author', 'reviewer'] as Role[]) d.finishTurn(who);
    d.tick();
  }
  assert.ok(advisor(), 'the converged task waits for an advisor');
  d.do({ k: 'memory', short: false });
  d.tick();
  assert.ok(!advisor(), 'and it started');
  const n = readsFor({ task: '', workspace: '', initiative: '', repo: '' }).findIndex((r) => r.join(' ') === 'advisor status');
  d.do({ k: 'read', who: 'author', n });
});

test('a refusal sent again by another way is told of alike, whether or not anybody has the name', () => {
  // The signal the command writes, and then the same put in the lane by hand: when somebody has the name it is refused for another reason, and told in the same words.
  const ask = (how: 'as' | 'lane') => TRIES.findIndex((x) => x.how === how && (x.how !== 'lane' || (x.kind === 'ask' && x.data({ task: 'T', workspace: '', initiative: '', branch: '' }, 'own').task === 'T')));
  const attention = readsFor({ task: '', workspace: '', initiative: '', repo: '' }).findIndex((r) => r[0] === 'attention');
  const act = (n: number): Entry => ({ e: { k: 'try', who: 'author', n, to: 1 } });
  const steps = (n: number): Entry[] => Array.from({ length: n }, () => ({ e: { k: 'actor', who: 'author' } }));
  const log: Entry[] = [{ e: { k: 'dev', a: { act: 'start' } } }, ...steps(6), { e: { k: 'tick' } },
    act(ask('as')), { e: { k: 'tick' } }, ...steps(6), { e: { k: 'tick' } },
    act(ask('lane')), { e: { k: 'tick' } }, ...steps(6), { e: { k: 'tick' } }, { e: { k: 'read', who: 'author', n: attention } }];
  const r = runSim(severalOf({ limits: [null, null], tasks: [{ ws: 0 }, { ws: 1 }], guess: { ws: 0, names: 'real' } }), { replay: log, fairEvents: 0 });
  assert.equal(r.failure, null, r.failure?.message);
  assert.match(r.seen!.at(-1)!, /a session sends signals only for its own task/, 'attention lists the refusal that was sent again');
});

test('a session that runs every read there is sees nothing of another workspace: not what its task waits for, whose launch is ahead, or whose sessions run', (t) => {
  const d = new Drive(t, { many: { limits: [2, null], shared: true, tasks: [{ ws: 0 }, { ws: 1 }, { ws: 1 }, { ws: 0, after: 1 }] } });
  start(d, 0);
  start(d, 1);
  settle(d); // No session waits for its confirmation, so the advisor's status says what keeps the next from standby.
  d.do({ k: 'memory', short: true });
  d.dev({ act: 'start' }, undefined, 2);
  assert.match(d.w.dev(['advisor', 'status', '--workspace', 'quokka']).out, /standby refills when it may \(now: .* memory/);
  d.do({ k: 'sweep' });
});
