// A session idle on its turn that waits on work it started, still making
// progress (a test run in the queue, a build), is shown as waiting, not
// listed among the developer's idle turns; it is listed once that work ends
// or stops making progress, or once it has waited longer than waiting-after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { mkdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, setSetting, type DB } from '../src/db.ts';
import { all, run, q } from '../src/store.ts';
import { tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { nowMs } from '../src/clock.ts';
import { attention, attentionText, idleTurns, quietTurns, statusText } from '../src/view.ts';
import { unsignalledStop } from '../src/speakers.ts';
import { backgroundText, idleBackground, lazyProcs, shorten } from '../src/background.ts';
import { buildBoard } from '../src/board.ts';
import { processTable } from '../src/resources.ts';
import { LOCK_READINGS, flockHeld, heldInProcLocks, lockKey, parseTicket, procLocks, queue, queuePlace, runsIn, testQueueView, testsText, ticketName, waitersIn } from '../src/testqueue.ts';
import { DEFAULT, firstRequests, inProgress, waiters } from './admission.ts';
import { ORDER_FORMAT } from '../src/core/testqueue.ts';
import { frozenClock, tempDir, waitFor, type Cleanup } from './helpers.ts';
import { runInProcess } from './inprocess.ts';

/** Runs a Callboard command as a session's hook or the developer's shell does, in this process (test/inprocess.ts), which spares starting Node. */
const callboard = (args: string[], stdin?: string) => runInProcess(args, { cwd: process.cwd(), env: { ...process.env }, ...(stdin === undefined ? {} : { stdin }) });
const HARNESS = 1000;
const COMMAND = 1001;

interface Proc { pid: number; ppid: number; args: string[]; stdin: string; startTicks: number; cpu: number }

/**
 * A fake /proc: uptime 10000 s, and each process's stat (its parent, its
 * CPU time as utime, its start time), command line, and standard input.
 */
function writeProc(dir: string, procs: Proc[]): void {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'uptime'), '10000.00 40000.00\n');
  for (const p of procs) {
    const d = join(dir, String(p.pid));
    mkdirSync(join(d, 'fd'), { recursive: true });
    // pid (comm) state ppid, fields 5–13, utime (14), stime..cstime (15–17), fields 18–21, starttime (22), vsize.
    const fields = ['S', String(p.ppid), ...Array(9).fill('0'), String(p.cpu), '0', '0', '0', ...Array(4).fill('0'), String(p.startTicks), '0'];
    writeFileSync(join(d, 'stat'), `${p.pid} (${p.args[0]}) ${fields.join(' ')}\n`);
    writeFileSync(join(d, 'cmdline'), `${p.args.join('\0')}\0`);
    symlinkSync(p.stdin, join(d, 'fd', '0'));
  }
}

const harness: Proc = { pid: HARNESS, ppid: 1, args: ['codex'], stdin: '/dev/pts/0', startTicks: 100, cpu: 5000 };
// The command itself, as Codex starts it in a terminal of its own: a shell with no work under it would be a poll loop.
const check = (cpu: number): Proc => ({ pid: COMMAND, ppid: HARNESS, args: ['npm', 'run', 'check'], stdin: '/dev/null', startTicks: 900_000, cpu });

interface World { c: Ctx; db: DB; clock: { advance: (ms: number) => void }; proc: string }

/**
 * A delivery-on task whose author, a confirmed Codex session in tmux session
 * "ref" (pane process 1000), has its turn; its reviewer is external, and
 * claude-lead holds a delegation over the initiative.
 */
function world(tc: Cleanup): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  process.env['TMPDIR'] = home;
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  // Frozen, and shared with the hook command: a duration reads exactly the minutes() that moved it.
  const clock = frozenClock(tc, home);
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const db = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  run(db, "INSERT INTO clients (name, codex_profile) VALUES ('acme', '/p/codex')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", repo, t);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
           VALUES ('demo.1.author', 'demo.1', 'author', 'codex', ?, 'codex-author', '/p/codex', 'running', 'ref', 'tag', 'thread-1', 1)`, repo);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'me-reviewer', '/p/claude', 'external')", repo);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (1, 'demo.1.author', 'confirmed', 'ref', 'thread-1', ?)", t);
  run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'own-holds', 'initiative', 'demo', 'acme', ?)", t);
  const info = (): SessionInfo => ({ tag: 'tag', launchId: 1, alive: true, exitStatus: null, screen: '› ', rawScreen: '› ' });
  const adapter = {
    inspect: () => info(),
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: () => ({ idle: true, why: 'empty input prompt with no dialog', info: info() }),
    deliver: () => ({ accepted: true, detail: 'pasted and submitted' }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    readCommand: (ref: string) => `tmux capture-pane -p -J -S -80 -t '=${ref}:'`,
    sessions: () => new Map([['ref', { pid: HARNESS }]]),
  } as unknown as TmuxAdapter;
  // Every view reads this fake /proc.
  const proc = join(home, 'proc');
  writeProc(proc, [harness]);
  process.env['CALLBOARD_PROC'] = proc;
  tc.after(() => { delete process.env['CALLBOARD_PROC']; });
  // The author's turn ends right after its briefing, through the real hook command: it is idle on its turn.
  const r = callboard(['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'thread-1', 'input-messages': ['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...'] })]);
  assert.equal(r.status, 0);
  const c = { db, adapter, out: () => {} };
  tick(c);
  return { c, db, clock, proc };
}

const minutes = (w: World, n: number) => w.clock.advance(n * 60_000);
/** A pass of the watcher, which reads the sessions' background work from the fake /proc. */
const watch = (w: World) => tick(w.c);
const procs = (w: World) => lazyProcs(w.c, w.proc);
const author = (db: DB) => q.participant(db, 'demo.1.author')!;
/**
 * The developer's items for the author: its idle turn, or the [stopped]
 * item attention lists in its place (it stopped after its briefing with no
 * signal), each judged against the fake /proc.
 */
const listed = (w: World): { kind: string; text: string }[] => {
  const stop = unsignalledStop(w.c, author(w.db), procs(w));
  return [...(stop ? [{ kind: 'stopped', text: '' }] : []), ...idleTurns(w.c, undefined, procs(w)).filter((i) => i.participant === 'demo.1.author')];
};
const waiting = (w: World) => quietTurns(w.c, undefined, procs(w)).waiting;
test('a session waiting on a command that makes progress is waiting, not an idle turn, until it has waited past waiting-after', (t) => {
  const w = world(t);
  assert.equal(author(w.db).state, 'idle');
  let cpu = 100;
  writeProc(w.proc, [harness, check(cpu)]);
  watch(w);
  for (let n = 0; n < 6; n++) {
    minutes(w, 19);
    cpu += 50;
    writeProc(w.proc, [harness, check(cpu)]);
    watch(w);
  }
  // 114 minutes idle on its turn, the command using CPU throughout.
  assert.deepEqual(listed(w), [], 'not among the developer\'s items');
  const [wt, ...more] = waiting(w);
  assert.equal(more.length, 0);
  assert.equal(wt!.task, 'demo.1');
  assert.equal(wt!.who, 'codex-author');
  assert.match(wt!.text, /^waiting on background work: npm run check, /);
  assert.deepEqual(wt!.delegates, ['claude-lead']);
  // Status says it waits; attention folds it into the delegated count, as its task is delegated; the delegate's list shows it.
  assert.match(statusText(w.c), /\n {4}Waiting codex-author, idle on its turn since .*, is waiting on background work: npm run check, .*Not an idle turn while that work makes progress, for up to 120 min \(waiting-after\)\./);
  assert.equal(attentionText(w.c), 'Nothing needs your attention.\n\n1 delegated to claude-lead: see callboard delegated');
  assert.match(attentionText(w.c, undefined, { delegated: true }), /Delegated to claude-lead \(0 items; 1 session waiting on work it started\):\n- \[waiting\] Demo · demo\.1 .*codex-author/);

  // Past waiting-after (120 min), it is listed, though the work still makes progress.
  minutes(w, 7);
  writeProc(w.proc, [harness, check(cpu + 50)]);
  watch(w);
  const [item] = listed(w);
  assert.equal(item?.kind, 'idle');
  assert.match(item!.text, /, waiting on background work: npm run check, .*That work still makes progress, but the session has waited on it longer than 120 min, so look whether it should still be waiting/);
  assert.deepEqual(waiting(w), []);

  // The setting moves the limit.
  setSetting(w.db, 'waiting_after_min', '240');
  assert.deepEqual(listed(w), []);
  assert.equal(waiting(w).length, 1);
});

test('a command that makes no progress for longer than idle-after no longer holds the session back, and nor does work that ended', (t) => {
  const w = world(t);
  writeProc(w.proc, [harness, check(100)]);
  watch(w);
  minutes(w, 20);
  watch(w);
  assert.deepEqual(listed(w), []);
  assert.equal(waiting(w).length, 1);
  // 31 minutes without CPU time: it may be hung.
  minutes(w, 11);
  watch(w);
  assert.deepEqual(waiting(w), []);
  const text = backgroundText(idleBackground(procs(w), author(w.db))!);
  assert.match(text, /^waiting on background work: npm run check, /);
  assert.match(text, /, no progress for 31m 00s$/);
  assert.equal(listed(w).length, 1, 'listed for the developer');
  // It moves again: waiting again.
  writeProc(w.proc, [harness, check(150)]);
  watch(w);
  assert.equal(waiting(w).length, 1);
  assert.deepEqual(listed(w), []);
  // It ends, and the session does not go on: listed.
  writeProc(w.proc, [harness]);
  watch(w);
  assert.deepEqual(waiting(w), []);
  assert.equal(listed(w).length, 1);
  assert.deepEqual(all(w.db, 'SELECT * FROM background_cpu'), [], 'the ended command is forgotten');
});

test('no stopped item in the moment its background work ends and it resumes; one once it stays quiet past stopped-after (I108)', (t) => {
  const w = world(t);
  const stoppedItems = () => attention(w.c).filter((i) => i.kind === 'stopped' && i.participant === 'demo.1.author');
  // It waits on a check that makes progress, long past stopped-after.
  let cpu = 100;
  writeProc(w.proc, [harness, check(cpu)]);
  watch(w);
  for (let n = 0; n < 4; n++) {
    minutes(w, 5);
    cpu += 50;
    writeProc(w.proc, [harness, check(cpu)]);
    watch(w);
  }
  assert.deepEqual(stoppedItems(), []);
  // The check ends: the harness is about to give the agent its result, and no hook has said so yet.
  minutes(w, 0.1);
  writeProc(w.proc, [harness]);
  watch(w);
  assert.equal(author(w.db).state, 'idle');
  assert.deepEqual(stoppedItems(), [], 'it is about to act on the result');
  // It never goes on: listed once stopped-after has passed since the work ended.
  minutes(w, 2.1);
  watch(w);
  const [item, ...more] = stoppedItems();
  assert.equal(more.length, 0);
  assert.match(item!.text, /^codex-author stopped on its turn at /);
});

test('a command the watcher has not read yet counts as making progress', (t) => {
  const w = world(t);
  writeProc(w.proc, [harness, check(100)]);
  minutes(w, 40);
  assert.equal(waiting(w).length, 1);
  assert.deepEqual(listed(w), []);
});

/**
 * Holds a file's flock, as a test run holds its ticket or lock file, until
 * the test ends; resolves, once it is held, with the pid of the flock
 * process that holds it, as /proc/locks names it. --no-fork: flock runs
 * sleep in its own process, so the holder is that one process, and the
 * lock goes when the test ends it.
 */
async function holdFlock(t: Cleanup & { after: (fn: () => Promise<void>) => void }, file: string): Promise<number> {
  const child = spawn('flock', ['--no-fork', file, 'sleep', '600'], { stdio: 'ignore' });
  const exited = new Promise<void>((done) => child.once('exit', () => done()));
  t.after(async () => {
    child.kill();
    await exited;
  });
  await waitFor(`the flock on ${file}`, () => flockHeld(file));
  return child.pid!;
}

/** A ticket in the queue: its file, written, and held by a live runner unless `dead`; the holder's pid, or 0. */
async function ticket(t: Cleanup, dir: string, pid: number, w: object, dead = false): Promise<number> {
  const file = join(dir, ticketName(pid));
  writeFileSync(file, JSON.stringify({ pid, ...w }));
  return dead ? 0 : holdFlock(t, file);
}

/**
 * npm run check → node test/run.ts → the flock that holds its ticket
 * (ticket 1003), in the fake /proc. `holder` is the real flock process
 * that holds it: a ticket is the command's place in line only while a
 * process of its tree holds the ticket's lock.
 */
const queuedTree = (lock: string, cpu: number, holder: number): Proc[] => [harness, check(cpu),
  { pid: 1002, ppid: COMMAND, args: ['node', 'test/run.ts'], stdin: '/dev/null', startTicks: 900_010, cpu: 30 },
  { pid: holder, ppid: 1002, args: ['flock', '-n', '-E', '75', join(lock, ticketName(1003)), '-c', 'echo held; exec cat'], stdin: 'pipe:[9]', startTicks: 900_020, cpu: 0 }];

test('a session in the test queue is waiting for a test run, with the runs still waiting ahead of it', async (t) => {
  const w = world(t);
  const lock = tempDir(t);
  const arrived = nowMs() - 42 * 60_000;
  // Three earlier runs that still wait, one whose runner is gone (its ticket's lock is free), and one later.
  for (const [n, at] of [arrived - 3000, arrived - 2000, arrived - 1000].entries()) await ticket(t, lock, 5000 + n, { arrived: at, e2e: true, e2eRuns: 2 });
  await ticket(t, lock, 5003, { arrived: arrived - 500, e2e: true, e2eRuns: 2 }, true);
  await ticket(t, lock, 5004, { arrived: arrived + 1000, e2e: true, e2eRuns: 2 });
  const holder = await ticket(t, lock, 1003, { arrived, e2e: true, e2eRuns: 2 });
  // The runner checks the machine every few seconds: it uses CPU time.
  const queued = (cpu: number) => writeProc(w.proc, queuedTree(lock, cpu, holder));
  queued(100);
  assert.deepEqual(queuePlace(processTable(w.proc)!, COMMAND), { ahead: 3, arrived });
  watch(w);
  minutes(w, 20);
  queued(110);
  watch(w);
  minutes(w, 20);
  queued(120);
  watch(w);
  const [wt] = waiting(w);
  assert.equal(wt?.text, 'waiting for a test run: 3 runs ahead, 1h 22m so far');
  assert.deepEqual(listed(w), []);
  // Its task is delegated: the delegate's list shows it in full.
  assert.match(attentionText(w.c, undefined, { delegated: true }), /\n {3}waiting for a test run: 3 runs ahead, 1h 22m so far\n/);
  // A run of unit files only passes the earlier runs that the end-to-end limit holds: two runs with end-to-end files are in progress.
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: false, e2eRuns: 2 }));
  for (const n of [1, 2]) {
    const file = join(lock, `callboard-test-run-${6000 + n}.lock`);
    writeFileSync(file, JSON.stringify({ pid: 6000 + n, started: arrived, e2e: true }));
    await holdFlock(t, file);
  }
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: next in line, /);
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: true, e2eRuns: 2 }));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: 3 runs ahead, /, 'a run with end-to-end files passes nobody');
  // A quick check of this runner waits too, in the fast lane: the full runs that came before it are not ahead of it.
  const lane = { lane: 'fast', coreMin: 22, line: 30, quick: true, format: ORDER_FORMAT };
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: false, e2eRuns: 2, ...lane }));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: next in line, /);
  assert.deepEqual(listed(w), [], 'neither idle nor stale');
  await ticket(t, lock, 5005, { arrived: arrived - 500, e2e: false, e2eRuns: 2, ...lane });
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: 1 run ahead, /);
  rmSync(join(lock, ticketName(5005)));
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: true, e2eRuns: 2 }));
  // Next in line once the runs ahead have gone.
  for (let n = 0; n < 3; n++) rmSync(join(lock, ticketName(5000 + n)));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: next in line, /);
  // Admitted: the ticket is gone, and the run is a command that makes progress.
  writeProc(w.proc, [harness, check(400)]);
  watch(w);
  assert.match(waiting(w)[0]!.text, /^waiting on background work: npm run check, /);
});

test('the runs ahead are counted as the runner counts them: an older runner\'s slot is a run, a slot a run of this runner holds is not another', async (t) => {
  const lock = tempDir(t);
  const proc = join(tempDir(t), 'proc');
  const arrived = nowMs();
  const db = openDb(join(tempDir(t), 'callboard.db'));
  t.after(() => db.close());
  /**
   * Callboard's count, and the runner's own (test/admission.ts), for the run
   * waiting with ticket 1003. Callboard's is taken with no flock command on
   * the PATH: it reads /proc/locks, and never tries a lock, which could take
   * a new ticket's lock before its runner does. callboard tests and the
   * console's pane (testQueueView) must say the same: as many runs in
   * progress as the runner counts, and the same place.
   */
  const counts = () => {
    const shown = testQueueView(db, { dir: lock });
    const running = shown.runs.filter((r) => r.state === 'running').length;
    assert.equal(running, inProgress(lock, DEFAULT, false).length, 'callboard tests counts the runs in progress the runner counts');
    assert.match(testsText(shown), new RegExp(`^Test queue: ${running} running, 2 waiting`));
    const [watcher, runner] = countsOf();
    assert.equal(shown.runs.find((r) => r.pid === 1003)?.ahead, runner, 'callboard tests places the run as the runner does');
    return [watcher, runner];
  };
  const countsOf = () => {
    const me = { pid: 1003, arrived, e2e: false, e2eRuns: 1 };
    const path = process.env['PATH'];
    process.env['PATH'] = noFlock;
    let view: number | undefined;
    try {
      view = queuePlace(processTable(proc)!, COMMAND)?.ahead;
    } finally {
      process.env['PATH'] = path;
    }
    return [view, queue(me, waiters(lock, false), inProgress(lock, DEFAULT, false)).ahead];
  };
  const noFlock = tempDir(t);
  writeProc(proc, queuedTree(lock, 100, await ticket(t, lock, 1003, { arrived, e2e: false, e2eRuns: 1 })));
  // An earlier run with end-to-end files, limited to one such run at once.
  await ticket(t, lock, 5000, { arrived: arrived - 1000, e2e: true, e2eRuns: 1 });
  assert.deepEqual(counts(), [1, 1], 'nothing runs: it goes first');
  // An older runner holds slot 1 (it writes no pid): a run with end-to-end files, so the limit holds the earlier run, and this unit run passes it.
  const slot = join(lock, 'callboard-test-slot-1.lock');
  writeFileSync(slot, '');
  await holdFlock(t, slot);
  assert.deepEqual(counts(), [0, 0]);
  const older = testQueueView(db, { dir: lock });
  assert.deepEqual(older.runs.filter((r) => r.state === 'running').map((r) => [r.pid, r.slot, r.kind]), [[0, 1, 'end-to-end files, by an older test runner holding slot 1']]);
  assert.equal(older.runs.find((r) => r.pid === 5000)?.held, 'limit', 'the end-to-end limit holds the earlier run');
  assert.equal(older.newWaitUnknown, 'older-runner');
  assert.match(testsText(older), /\n {2}slot 1 {2}an older runner \(directory not recorded\): end-to-end files, by an older test runner holding slot 1, running\n/);
  assert.match(testsText(older), /a new full run's wait is not known \(an older test runner's run is in progress, and its start is not recorded\)/);
  // With a limit of two, one run is not enough to hold it.
  writeFileSync(join(lock, ticketName(5000)), JSON.stringify({ pid: 5000, arrived: arrived - 1000, e2e: true, e2eRuns: 2 }));
  assert.deepEqual(counts(), [1, 1]);
  // A run of this runner that also holds slot 2, with its pid written in it, counts once: two runs, and the limit holds the earlier one.
  const runFile = join(lock, 'callboard-test-run-7000.lock');
  writeFileSync(runFile, JSON.stringify({ pid: 7000, started: arrived, e2e: true }));
  await holdFlock(t, runFile);
  const slot2 = join(lock, 'callboard-test-slot-2.lock');
  writeFileSync(slot2, '7000');
  await holdFlock(t, slot2);
  assert.deepEqual(counts(), [0, 0]);
  writeFileSync(slot, '7000');
  assert.deepEqual(counts(), [1, 1], 'both slots name the run: one run, which does not hold the earlier run at a limit of two');
});

test('a run moved to the head of the queue has the runs ahead of it counted as the runner counts them, and so do the runs it went ahead of', async (t) => {
  const lock = tempDir(t);
  const proc = join(tempDir(t), 'proc');
  const arrived = nowMs();
  const session = { task: 'demo.1', home: 'home-a', participant: 'demo.1.author' };
  const later = { pid: 5002, arrived: arrived + 1000, e2e: true, e2eRuns: 2, format: ORDER_FORMAT };
  // Callboard's count for the run with ticket 1003, and the runner's, for it and for the run that arrived after it.
  const counts = () => {
    const ws = waiters(lock, false);
    const now = nowMs();
    const reqs = firstRequests(lock, false, now, new Set(ws.map((x) => x.pid)));
    const runner = (pid: number) => queue(ws.find((x) => x.pid === pid)!, ws, inProgress(lock, DEFAULT, false), reqs, now).ahead;
    return [queuePlace(processTable(proc)!, COMMAND)?.ahead, runner(1003), runner(5002)];
  };
  writeProc(proc, queuedTree(lock, 100, await ticket(t, lock, 1003, { arrived, e2e: true, e2eRuns: 2, format: ORDER_FORMAT, session })));
  for (const n of [0, 1]) await ticket(t, lock, 5000 + n, { arrived: arrived - 2000 + n, e2e: true, e2eRuns: 2, format: ORDER_FORMAT });
  await ticket(t, lock, 5002, later);
  assert.deepEqual(counts(), [2, 2, 3], 'by arrival');
  // Moved by its pid: first, and the two it passed count it ahead of them.
  writeFileSync(join(lock, 'callboard-test-first-pid-1003.json'), JSON.stringify({ at: arrived, by: 'developer' }));
  assert.deepEqual(counts(), [0, 0, 3]);
  // The later run moved since: it goes first, then this one.
  writeFileSync(join(lock, 'callboard-test-first-pid-5002.json'), JSON.stringify({ at: arrived + 1, by: 'developer' }));
  assert.deepEqual(counts(), [1, 1, 0]);
  // Moved instead as its task's next run: its session is the task's, of the request's home.
  rmSync(join(lock, 'callboard-test-first-pid-1003.json'));
  rmSync(join(lock, 'callboard-test-first-pid-5002.json'));
  writeFileSync(join(lock, 'callboard-test-first-task-0-demo.1.json'), JSON.stringify({ at: arrived, by: 'developer', task: 'demo.1', home: 'home-a' }));
  assert.deepEqual(counts(), [0, 0, 3]);
  // Another home's request for its own demo.1 moves no run of this one.
  writeFileSync(join(lock, 'callboard-test-first-task-0-demo.1.json'), JSON.stringify({ at: arrived, by: 'developer', task: 'demo.1', home: 'home-b' }));
  assert.deepEqual(counts(), [2, 2, 3]);
});

test('a lock a test holds is free once that test ends: its one holder process is gone', async (t) => {
  const file = join(tempDir(t), 'held.lock');
  writeFileSync(file, '');
  let holder = 0;
  await t.test('holds it', async (s) => {
    holder = await holdFlock(s, file);
    assert.ok(heldInProcLocks()!(file));
  });
  assert.equal(flockHeld(file), false, 'nothing holds it, sleep included');
  assert.equal(spawnSync('kill', ['-0', String(holder)]).status, 1, 'its holder has exited');
});

test('a command that names a ticket it does not hold waits for no test run: a leftover ticket, or another run\'s', async (t) => {
  const w = world(t);
  const lock = tempDir(t);
  const arrived = nowMs();
  // A leftover ticket, its lock free, that the command watches (tail -f on it).
  await ticket(t, lock, 1003, { arrived, e2e: true, e2eRuns: 2 }, true);
  const watching = (holder: number): Proc[] => [harness, check(100),
    { pid: holder, ppid: COMMAND, args: ['tail', '-f', join(lock, ticketName(1003))], stdin: '/dev/null', startTicks: 900_010, cpu: 0 }];
  writeProc(w.proc, watching(1002));
  assert.equal(queuePlace(processTable(w.proc)!, COMMAND), null);
  assert.match(waiting(w)[0]!.text, /^waiting on background work: npm run check, /, 'its ordinary label');
  // Another run holds that ticket now: still not this command's place.
  await holdFlock(t, join(lock, ticketName(1003)));
  assert.equal(queuePlace(processTable(w.proc)!, COMMAND), null);
  assert.match(waiting(w)[0]!.text, /^waiting on background work: npm run check, /);
  // Its own runner's flock: its place, behind the other run (the same arrival, a lower pid).
  const own = await ticket(t, lock, 1004, { arrived, e2e: true, e2eRuns: 2 });
  writeProc(w.proc, [harness, check(100), { pid: own, ppid: COMMAND, args: ['flock', '-n', '-E', '75', join(lock, ticketName(1004)), '-c', 'echo held; exec cat'], stdin: 'pipe:[9]', startTicks: 900_010, cpu: 0 }]);
  assert.deepEqual(queuePlace(processTable(w.proc)!, COMMAND), { ahead: 1, arrived });
});

test('/proc/locks shows the same held locks a try does, without taking one; a ticket or run file that is not an object does not stop the reading', async (t) => {
  const dir = tempDir(t);
  const free = join(dir, 'free.lock');
  const taken = join(dir, 'taken.lock');
  writeFileSync(free, '');
  writeFileSync(taken, '');
  await holdFlock(t, taken);
  const seen = heldInProcLocks()!;
  assert.deepEqual([seen(free), seen(taken), seen(join(dir, 'missing.lock'))], [false, true, false]);
  assert.deepEqual([flockHeld(free), flockHeld(taken)], [false, true], 'a try agrees');
  // Held, but JSON that names no place in line, and a run file that says nothing usable.
  for (const [name, text] of [[ticketName(1), 'null'], [ticketName(2), '7'], ['callboard-test-run-3.lock', 'null']] as const) {
    writeFileSync(join(dir, name), text);
    await holdFlock(t, join(dir, name));
  }
  assert.equal(parseTicket('null'), null);
  assert.deepEqual(waiters(dir, false), [], 'the runner skips them');
  assert.deepEqual(waitersIn(dir, heldInProcLocks()!), []);
  assert.deepEqual(runsIn(dir, heldInProcLocks()!), [{ pid: 0, started: 0, e2e: true }], 'a held run file is a run of unknown kind');
  assert.equal(inProgress(dir, DEFAULT, false).length, 1);
});

test('a lock one reading of /proc/locks skips, as the kernel does when a lock before it goes between two pages, is still seen held', (t) => {
  // Readings written from the file's device and inode, as the kernel writes a FLOCK line, so no live reading is
  // needed (one could skip the line itself). That procLocks reads the kernel's own lines is the test above.
  const file = join(tempDir(t), 'held.lock');
  writeFileSync(file, '');
  const st = statSync(file, { bigint: true });
  const holder = 4242;
  const others = ['1: POSIX  ADVISORY  READ 17 fd:01:100 0 EOF', '2: FLOCK  ADVISORY  WRITE 18 fd:01:101 0 EOF'];
  const line = `3: FLOCK  ADVISORY  WRITE ${holder} ${lockKey(st.dev, st.ino)} 0 EOF`;
  const whole = [...others, line, ''].join('\n');
  const skipped = [...others, ''].join('\n');
  assert.deepEqual(procLocks(() => whole)!(file), [holder], 'the line names this file');
  /** A reader that gives these readings in turn, and counts them. */
  const readings = (...texts: string[]) => {
    const r = { n: 0, read: () => texts[r.n++] ?? null };
    return r;
  };
  // Two readings alike prove nothing: a process that takes and drops one lock again and again makes the kernel skip the
  // same line in each, and the texts are the same. So a file nobody was seen to hold is looked for again.
  const again = readings(skipped, skipped, skipped, whole, skipped);
  assert.deepEqual(procLocks(again.read)!(file), [holder]);
  assert.equal(again.n, 4, 'it stops at the first reading that has it');
  // In none of LOCK_READINGS readings: nobody holds it, and no later question reads again.
  const free = readings(...Array.from({ length: LOCK_READINGS }, () => skipped), whole);
  const nobody = heldInProcLocks(free.read)!;
  assert.deepEqual([nobody(file), nobody(file)], [false, false]);
  assert.equal(free.n, LOCK_READINGS);
  // A file that is not there has no holder, and is not looked for.
  const missing = readings(skipped, whole);
  assert.deepEqual(procLocks(missing.read)!(`${file}.missing`), []);
  assert.equal(missing.n, 1);
  assert.equal(procLocks(() => null), null, 'no reading at all: /proc/locks cannot be read');
});

test('a file is named in /proc/locks by its device\'s whole major and minor numbers, in hex, however the system numbers its devices', () => {
  // st.dev as glibc's makedev encodes it, and the name the kernel prints for that device.
  const makedev = (major: bigint, minor: bigint) =>
    ((major & 0xfffn) << 8n) | ((major & 0xfffff000n) << 32n) | (minor & 0xffn) | ((minor & 0xffffff00n) << 12n);
  for (const [major, minor, name] of [
    [0n, 0x2cn, '00:2c'], // a small anonymous device
    [0n, 300n, '00:12c'], // anonymous devices past 255, as tmpfs and overlay mounts get on a busy machine
    [259n, 3n, '103:03'], // an NVMe partition
    [0xabcn, 0xfffffn, 'abc:fffff'], // the largest numbers the kernel gives: a 12-bit major, a 20-bit minor
    [0x1234n, 0x56789n, '1234:56789'], // and past them, as glibc encodes them
  ] as const) {
    assert.equal(lockKey(makedev(major, minor), 77n), `${name}:77`, `${major}:${minor}`);
  }
  assert.equal(makedev(0n, 300n), 0x10002cn, 'the encoding the reviewer\'s case used');
});

test('past waiting-after, work still making progress is listed even when idle-after is longer', (t) => {
  const w = world(t);
  setSetting(w.db, 'waiting_after_min', '5');
  let cpu = 100;
  writeProc(w.proc, [harness, check(cpu)]);
  watch(w);
  for (let n = 0; n < 3; n++) {
    minutes(w, 2);
    cpu += 10;
    writeProc(w.proc, [harness, check(cpu)]);
    watch(w);
  }
  // 6 minutes: past waiting-after (5), well short of idle-after (30).
  assert.deepEqual(waiting(w), []);
  const [item] = listed(w);
  assert.equal(item?.kind, 'idle');
  assert.match(item!.text, /the session has waited on it longer than 5 min/);
});

test('a monitor whose command the tree shows counts once, with the latest progress of either: its event, or the command\'s CPU time', (t) => {
  const w = world(t);
  writeProc(w.proc, [harness, check(100)]);
  watch(w);
  // The harness started the command as a monitor; the watcher read its events from the session's records.
  const at = (ms: number) => new Date(ms).toISOString();
  const start = nowMs();
  const record = (progress: number) => {
    const work = { asked: {}, work: { 'mon-1': { kind: 'monitor', what: 'watch the check', command: 'npm run check', since: at(start), progress: at(progress), open: true } } };
    run(w.db, "INSERT OR REPLACE INTO session_usage (launch_id, path, ino, offset, state, read_at) VALUES (1, '/p/codex/sessions/rollout-thread-1.jsonl', 1, 0, ?, ?)", JSON.stringify({ work }), at(progress));
  };
  record(start);
  // 31 minutes with no CPU time, but an event a minute ago: making progress.
  minutes(w, 30);
  record(nowMs());
  minutes(w, 1);
  watch(w);
  const bg = idleBackground(procs(w), author(w.db))!;
  assert.equal(bg.stale, undefined);
  assert.equal(backgroundText(bg), 'waiting on background work: npm run check, 16m 40s', 'once, as the command');
  assert.equal(waiting(w).length, 1);
  // No event either for longer than idle-after: stale, quiet since that event.
  minutes(w, 31);
  watch(w);
  assert.equal(backgroundText(idleBackground(procs(w), author(w.db))!), 'waiting on background work: npm run check, 16m 40s, no progress for 32m 00s');
  assert.deepEqual(waiting(w), []);
});

test('an undelegated session waiting on its own work is one line in attention, not a block: callboard status lists it', (t) => {
  const w = world(t);
  run(w.db, 'DELETE FROM delegations');
  writeProc(w.proc, [harness, check(100)]);
  watch(w);
  assert.equal(waiting(w).length, 1);
  const att = attentionText(w.c);
  assert.equal(att, 'Nothing needs your attention.\n\n1 session waits on its own work: see callboard status');
  assert.doesNotMatch(att, /npm run check|codex-author/, 'no block per session');
  // Once the work ends, and the session does not go on: listed, under what looks wrong, as now.
  writeProc(w.proc, [harness]);
  watch(w);
  minutes(w, 31);
  assert.doesNotMatch(attentionText(w.c), /waits on its own work/);
});

test('the console\'s board counts a delegated waiting session as delegated, and only the others as waiting', (t) => {
  const w = world(t);
  writeProc(w.proc, [harness, check(100)]);
  watch(w);
  let b = buildBoard(w.c);
  assert.equal(b.waiting.length, 1, 'the delegated view still shows it');
  assert.equal(b.counts.delegated, 1);
  assert.equal(b.counts.waiting, 0);
  assert.equal(b.delegatedSummary, '1 delegated to claude-lead');
  run(w.db, 'DELETE FROM delegations');
  b = buildBoard(w.c);
  assert.equal(b.counts.delegated, 0);
  assert.equal(b.counts.waiting, 1);
  assert.equal(b.delegatedSummary, null);
});

/**
 * Claude Code's wrapper around a loop that polls for a run with pgrep, as
 * an agent wrote it, and what runs under it at that moment: a sleep, a
 * pgrep, or nothing between the two. pgrep matches the loop's own shell, so
 * the loop never ends.
 */
const LOOP = 'until ! pgrep -f "diag/run.sh --long"; do sleep 30; done';
const pollLoop = (cpu: number, under: 'sleep' | 'pgrep' | 'none'): Proc[] => [
  { pid: COMMAND, ppid: HARNESS, args: ['/usr/bin/zsh', '-c', `source /home/u/.claude/shell-snapshots/snapshot-zsh-1.sh 2>/dev/null || true && eval '${LOOP.replaceAll("'", `'"'"'`)}' < /dev/null && pwd -P >| /tmp/claude-1-cwd`], stdin: 'pipe:[2]', startTicks: 900_000, cpu },
  ...(under === 'sleep' ? [{ pid: 1002, ppid: COMMAND, args: ['sleep', '30'], stdin: '/dev/null', startTicks: 900_100, cpu: 0 }] : []),
  ...(under === 'pgrep' ? [{ pid: 1003, ppid: COMMAND, args: ['pgrep', '-f', 'diag/run.sh --long'], stdin: '/dev/null', startTicks: 900_200, cpu: 3 }] : []),
];

test('a poll loop is not progress by itself: it shows as polling, and once it has only polled for longer than idle-after the session is listed', (t) => {
  const w = world(t);
  run(w.db, 'DELETE FROM delegations');
  // Each pass, the loop's CPU time grows: its shell forks, and the pgreps it reaped add theirs.
  let cpu = 100;
  const unders = ['sleep', 'pgrep', 'none'] as const;
  writeProc(w.proc, [harness, ...pollLoop(cpu, 'sleep')]);
  watch(w);
  for (let n = 1; n <= 20; n++) {
    minutes(w, 1);
    cpu += 7;
    writeProc(w.proc, [harness, ...pollLoop(cpu, unders[n % 3]!)]);
    watch(w);
  }
  // 20 minutes: still within idle-after, so waiting, and said to be polling.
  const [wt] = waiting(w);
  assert.equal(wt?.text, `waiting on background work: ${LOOP} (polling), 16m 40s`.replace(LOOP, shorten(LOOP)));
  assert.match(statusText(w.c), /Waiting codex-author, .* is waiting on background work: until ! pgrep .* \(polling\), /);
  for (let n = 21; n <= 31; n++) {
    minutes(w, 1);
    cpu += 7;
    writeProc(w.proc, [harness, ...pollLoop(cpu, unders[n % 3]!)]);
    watch(w);
  }
  // 31 minutes of nothing but polling: it may wait on something that never comes, so the session is listed.
  assert.deepEqual(waiting(w), []);
  assert.equal(backgroundText(idleBackground(procs(w), author(w.db))!), `waiting on background work: ${shorten(LOOP)} (polling), 16m 40s, nothing but polling for 31m 00s`);
  assert.equal(listed(w).length, 1, 'listed for the developer after idle-after, not waiting-after');
});

test('a shell with real work under it is not a poll loop, though it sleeps too', (t) => {
  const w = world(t);
  const tree = (cpu: number): Proc[] => [harness,
    { pid: COMMAND, ppid: HARNESS, args: ['bash', '-lc', 'npm run check; sleep 5'], stdin: '/dev/null', startTicks: 900_000, cpu: 1 },
    { pid: 1002, ppid: COMMAND, args: ['node', 'test/run.ts'], stdin: '/dev/null', startTicks: 900_010, cpu }];
  writeProc(w.proc, tree(100));
  watch(w);
  for (let n = 1; n <= 40; n++) {
    minutes(w, 1);
    writeProc(w.proc, tree(100 + n * 5));
    watch(w);
  }
  const [wt] = waiting(w);
  assert.equal(wt?.text, 'waiting on background work: npm run check; sleep 5, 16m 40s');
});

/** Callboard typed a prompt into the session, and no hook says the turn on it ended. */
function unended(w: World, launch = 1, who = 'demo.1.author'): void {
  const at = new Date(nowMs()).toISOString();
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES (?, ?, ?, ?, 'codex', 'delivered', '{}')", `delivered-${launch}-${at}`, at, launch, who);
  watch(w);
  assert.equal(q.participant(w.db, who)!.state, 'working');
}
const screenSays = (w: World, idle: boolean, why: string) => void ((w.c.adapter as unknown as { screenLooksIdle: () => object }).screenLooksIdle = () => ({ idle, why }));

test('a session held as working on its turn is listed once it has shown an empty prompt, with no hook, for idle-after', (t) => {
  const w = world(t);
  minutes(w, 1);
  unended(w);
  minutes(w, 29);
  watch(w);
  assert.deepEqual(listed(w), []);
  minutes(w, 2);
  watch(w);
  const [item, ...more] = idleTurns(w.c, undefined, procs(w));
  assert.equal(more.length, 0);
  assert.match(item!.text, /^codex-author looks idle, but no hook has said since .* that its turn ended, so Callboard takes it to be working and types nothing into it \(/);
  assert.match(item!.action, /^look: tmux attach .*; if it is idle, type a word into it, and once it has answered: callboard release demo\.1\.author$/);

  // What its screen shows decides: work, and a draft, are no idle prompt.
  for (const why of ['harness shows it is working', 'input box holds unsent text']) {
    screenSays(w, false, why);
    assert.deepEqual(idleTurns(w.c, undefined, procs(w)), [], why);
  }
  screenSays(w, true, 'empty input prompt with no dialog');
  // The setting is the developer's.
  setSetting(w.db, 'idle_after_min', '60');
  assert.deepEqual(idleTurns(w.c, undefined, procs(w)), []);
  setSetting(w.db, 'idle_after_min', '30');
  // Work it started is no stall, until it has waited past waiting-after.
  writeProc(w.proc, [harness, check(100)]);
  assert.deepEqual(idleTurns(w.c, undefined, procs(w)), []);
  minutes(w, 95);
  writeProc(w.proc, [harness, check(200)]);
  assert.equal(idleTurns(w.c, undefined, procs(w)).length, 1);
});

test('one held as working that has no turn is listed while a prompt waits for it, and then only', (t) => {
  const w = world(t);
  run(w.db, "UPDATE participants SET harness = 'codex', status = 'running', adapter_ref = 'ref2', adapter_tag = 'tag', harness_session = 'thread-2' WHERE id = 'demo.1.reviewer'");
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (2, 'demo.1.reviewer', 'confirmed', 'ref2', 'thread-2', '2026-01-01T00:00:00.000Z')");
  unended(w, 2, 'demo.1.reviewer');
  minutes(w, 31);
  const reviewer = () => idleTurns(w.c, undefined, procs(w)).filter((i) => i.participant === 'demo.1.reviewer');
  assert.deepEqual(reviewer(), []);
  run(w.db, "INSERT INTO handoffs (id, task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at) VALUES (7, 'demo.1', 'k', 'answer', 'demo.1.reviewer', 'feat/demo', 0, 'x', 'pending', ?)", new Date(nowMs()).toISOString());
  assert.match(reviewer()[0]!.text, /types nothing into it \(H7 waits for it\)\.$/);
});

test('one held as working that has no turn is listed when it has sent nothing since the prompt that asked it to', (t) => {
  const w = world(t);
  // Nobody has the turn: a question of the reviewer's holds the review.
  run(w.db, "INSERT INTO questions (task_id, raised_by, text, status, created_at) VALUES ('demo.1', 'demo.1.reviewer', 'Which one?', 'open', ?)", new Date(nowMs()).toISOString());
  unended(w);
  minutes(w, 31);
  const author = () => idleTurns(w.c, undefined, procs(w)).filter((i) => i.participant === 'demo.1.author');
  assert.match(author()[0]?.text ?? '', /types nothing into it \(it has sent nothing since the prompt that asked it to\)\.$/);
  // What it owed came: nothing waits for it.
  run(w.db, "INSERT INTO submissions (task_id, by_participant, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'demo.1.author', 'HEAD', 'c1', '[]', 0, ?)", new Date(nowMs()).toISOString());
  assert.deepEqual(author(), []);
});
