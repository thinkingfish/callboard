// A session idle on its turn that waits on work it started, still making
// progress (a test run in the queue, a build), is shown as waiting, not
// listed among the developer's idle turns; it is listed once that work ends
// or stops making progress, or once it has waited longer than waiting-after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, setSetting, type DB } from '../src/db.ts';
import { all, run, q } from '../src/store.ts';
import { tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { TEST_CLOCK, nowMs } from '../src/clock.ts';
import { attentionText, idleTurns, quietTurns, statusText } from '../src/view.ts';
import { unsignalledStop } from '../src/speakers.ts';
import { backgroundText, idleBackground, lazyProcs } from '../src/background.ts';
import { processTable } from '../src/resources.ts';
import { queuePlace, ticketName } from '../src/testqueue.ts';
import { tempDir, type Cleanup } from './helpers.ts';

const BIN = join(import.meta.dirname, '..', 'bin', 'callboard');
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
const check = (cpu: number): Proc => ({ pid: COMMAND, ppid: HARNESS, args: ['/bin/sh', '-c', 'npm run check'], stdin: '/dev/null', startTicks: 900_000, cpu });

interface World { c: Ctx; db: DB; off: { ms: number; file: string }; proc: string }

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
  const off = { ms: 0, file: join(home, 'clock') };
  writeFileSync(off.file, '0');
  process.env[TEST_CLOCK] = off.file;
  tc.after(() => { delete process.env[TEST_CLOCK]; });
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
  const r = spawnSync(BIN, ['hook', 'codex', '--launch', '1', JSON.stringify({ type: 'agent-turn-complete', 'thread-id': 'thread-1', 'input-messages': ['[callboard launch L1]\nYou are the author on Callboard task demo.1 ...'] })], { env: process.env });
  assert.equal(r.status, 0);
  const c = { db, adapter, out: () => {} };
  tick(c);
  return { c, db, off, proc };
}

const minutes = (w: World, n: number) => {
  w.off.ms += n * 60_000;
  writeFileSync(w.off.file, String(w.off.ms));
};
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
  // Status says it waits; attention shows it last, unnumbered; the delegate's list shows it too.
  assert.match(statusText(w.c), /\n {4}Waiting codex-author, idle on its turn since .*, is waiting on background work: npm run check, .*Not an idle turn while that work makes progress, for up to 120 min \(waiting-after\)\./);
  const att = attentionText(w.c);
  assert.match(att, /^Nothing needs your attention\.\n\nWaiting on work they started \(1\)\n- {2}Demo · demo\.1 .*· codex-author, idle on its turn since .*\n {3}waiting on background work: npm run check, /);
  assert.match(att, /once it has waited 120 min \(callboard config set waiting-after <minutes> changes it\)/);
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
  assert.match(backgroundText(idleBackground(procs(w), author(w.db))!), /^waiting on background work: npm run check, .*, no progress for 31m 00s$/);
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

test('a command the watcher has not read yet counts as making progress', (t) => {
  const w = world(t);
  writeProc(w.proc, [harness, check(100)]);
  minutes(w, 40);
  assert.equal(waiting(w).length, 1);
  assert.deepEqual(listed(w), []);
});

test('a session in the test queue is waiting for a test run, with the runs still waiting ahead of it', (t) => {
  const w = world(t);
  const lock = tempDir(t);
  const arrived = nowMs() - 42 * 60_000;
  // Three earlier runs that still wait (this process stands for their runners), one whose runner is gone, and one later.
  const dead = 2 ** 30;
  const tickets: [number, number][] = [[process.pid, arrived - 3000], [process.pid, arrived - 2000], [process.pid, arrived - 1000], [dead, arrived - 500], [process.pid, arrived + 1000]];
  tickets.forEach(([pid, at], n) => writeFileSync(join(lock, ticketName(5000 + n)), JSON.stringify({ pid, arrived: at, e2e: true, e2eRuns: 2 })));
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: true, e2eRuns: 2 }));
  // npm run check → node test/run.ts → the flock that holds its ticket. The runner checks the machine every few seconds: it uses CPU time.
  const queued = (cpu: number) => writeProc(w.proc, [harness, check(cpu),
    { pid: 1002, ppid: COMMAND, args: ['node', 'test/run.ts'], stdin: '/dev/null', startTicks: 900_010, cpu: 30 },
    { pid: 1004, ppid: 1002, args: ['flock', '-n', '-E', '75', join(lock, ticketName(1003)), '-c', 'echo held; exec cat'], stdin: 'pipe:[9]', startTicks: 900_020, cpu: 0 }]);
  queued(100);
  const place = queuePlace(processTable(w.proc)!, COMMAND);
  assert.deepEqual(place, { ahead: 3, arrived });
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
  assert.match(attentionText(w.c), /\n {3}waiting for a test run: 3 runs ahead, 1h 22m so far\n/);
  // A run of unit files only passes the earlier runs that the end-to-end limit holds: two runs with end-to-end files are in progress.
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: false, e2eRuns: 2 }));
  for (const n of [1, 2]) writeFileSync(join(lock, `callboard-test-run-${6000 + n}.lock`), JSON.stringify({ pid: process.pid, started: arrived, e2e: true }));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: next in line, /);
  writeFileSync(join(lock, ticketName(1003)), JSON.stringify({ pid: 1003, arrived, e2e: true, e2eRuns: 2 }));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: 3 runs ahead, /, 'a run with end-to-end files passes nobody');
  // Next in line once the runs ahead have gone.
  for (let n = 0; n < 3; n++) rmSync(join(lock, ticketName(5000 + n)));
  assert.match(waiting(w)[0]!.text, /^waiting for a test run: next in line, /);
  // Admitted: the ticket is gone, and the run is a command that makes progress.
  writeProc(w.proc, [harness, check(400)]);
  watch(w);
  assert.match(waiting(w)[0]!.text, /^waiting on background work: npm run check, /);
});
