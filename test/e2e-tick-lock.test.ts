// The watcher holds the tick lock only while a pass runs, so callboard say
// (and park, close, tick) take it between passes while a watcher runs. A
// second watcher still refuses to start, and a holder that keeps the lock
// much longer than a pass takes is reported, by a waiter and in attention.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, advance, agentDid, basicInitiative, clockNow, rows, setup, tickLockHolder, waitFor, type Env } from './helpers.ts';

/** Runs the CLI in the background, its output gathered, stopped at cleanup if it still runs. */
function background(e: Env, ...args: string[]) {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), args, { cwd: e.repo, env: e.env, stdio: ['ignore', 'pipe', 'pipe'] });
  e.stopFirst(() => proc.kill('SIGKILL'));
  let out = '';
  proc.stdout.on('data', (d) => (out += d));
  proc.stderr.on('data', (d) => (out += d));
  const exited = new Promise<number | null>((r) => proc.on('close', (status) => r(status)));
  return { proc, out: () => out, exited };
}

/** Writes the tick lock as an older Callboard does: its pid alone, taken at since. */
function holdOlder(e: Env, pid: number, since: number): void {
  const lock = join(e.home, 'tick.lock');
  writeFileSync(lock, String(pid));
  utimesSync(lock, new Date(since), new Date(since));
}

/**
 * A pattern for when the lock was taken, as Callboard prints it: the local
 * HH:MM of at (ms since the epoch), with its local date before it when at
 * is no longer today (clock in src/view.ts). It matches that one minute on
 * that one day, whenever the test runs.
 */
function sinceAt(at: number): string {
  const d = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `\\(since (?:${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} )?${pad(d.getHours())}:${pad(d.getMinutes())}\\)`;
}

function soloTask(e: Env, prof: string): string {
  const repo = join(e.dir, 'plain');
  mkdirSync(repo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'README.md'), 'survey\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  e.cb('workspace', 'set', 'acme', '--fake', prof);
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Ops', '--repo', repo);
  e.cb('task', 'add', 'ops', '--repo', repo, '--branch', 'chore/survey', '--title', 'Survey', '--brief', 'Survey the progress table.');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  return 'ops.1';
}

test('callboard say goes through while a watcher runs, and a second watcher still refuses to start', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    worker: [
      { match: 'You are the worker', do: [{ say: 'Should I write the report now?' }] },
      { match: 'Write the report', do: [{ done: 'Surveyed the progress table.\n' }] },
    ],
  });
  const task = soloTask(e, prof);
  e.cb('plan', task, '--template', 'fakesolo');
  e.cb('delivery', 'on', 'ops');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'own-holds', '--initiative', 'ops');
  // Short intervals: the watcher is back for its next pass soon after each one.
  const w = background(e, 'watch', '--interval', '0.5');
  await waitFor('the watcher to start', () => /watching every 0.5s/.test(w.out()), { env: e });
  e.cb('start', task);
  const worker = () => rows<{ state: string }>(e, "SELECT state FROM participants WHERE id = 'ops.1.worker'")[0]!;
  await waitFor('the worker idle after its briefing turn, through the watcher', () => agentDid(prof, 'turn-end') === 1 && worker().state === 'idle', { env: e });

  // The lead's say takes the tick lock between the watcher's passes.
  const said = e.cbRaw({}, 'say', 'ops.1.worker', 'Write the report and signal done.', '--as', 'claude-lead');
  assert.equal(said.status, 0, said.out);
  assert.match(said.out, /M1 said to fake-worker \(the harness reported a prompt carrying \[callboard say M1\]/);
  assert.equal(agentDid(prof, 'prompt', { detail: 'pasted' }), 1, 'typed once');
  await waitFor('the watcher to take in the report', () => rows(e, 'SELECT 1 FROM reports').length > 0, { env: e });
  assert.equal(w.proc.exitCode, null, 'the watcher runs on');
  assert.match(e.cb('release', 'ops.1.worker', '--as', 'claude-lead'), /ops\.1\.worker released/);

  // close, which brings sessions up to date first, does so between passes without a word about it.
  // The worker signals done before its turn ends, and close rightly refuses a
  // session still working, so wait for the turn's end (its Stop hook is sent
  // first), not for the watcher to take it in: close's own update reads it.
  await waitFor('the worker to end its report turn', () => agentDid(prof, 'turn-end') === 2, { env: e });
  assert.doesNotMatch(e.cb('close', task), /not brought up to date/);

  // A second watcher waits for the first to exit, and refuses once its wait is over.
  const second = background(e, 'watch', '--interval', '1');
  await waitFor('the second watcher to wait', () => /waiting up to 30s/.test(second.out()), { env: e });
  assert.match(second.out(), new RegExp(`^waiting up to 30s for the watcher already running \\(callboard process ${w.proc.pid}\\) to exit\\n`));
  advance(e, 31_000);
  assert.notEqual(await second.exited, 0);
  assert.match(second.out(), new RegExp(`another watcher \\(callboard process ${w.proc.pid}\\) is still running after 30s\\. If it is a watcher you meant to replace, stop it \\(kill ${w.proc.pid}\\)`));
  assert.equal(w.proc.exitCode, null, 'the first watcher runs on');
  // The cleanup stops it, once the body has ended: killed here, mid-pass, it would leave the coverage map incomplete (test/coverage.ts).
});

test('no pass runs while another process holds the tick lock; a holder kept past the pass threshold is reported', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // A say that has the lock, standing in for one typing into a session.
  const heldFrom = clockNow(e);
  const holder = await tickLockHolder(e, 'callboard say', heldFrom);
  e.cb('ask', '--task', 'demo.1', 'Is the pass waiting?');
  assert.doesNotMatch(e.cb('attention'), /\[lock\]/, 'a hold of seconds is not reported');

  const w = background(e, 'watch', '--interval', '1');
  await waitFor('the watcher to start', () => /watching every 1s/.test(w.out()), { env: e });
  advance(e, 3 * 60_000);
  // The watcher says so while it waits; its first pass has not run.
  await waitFor('the watcher to report the holder', () => /The tick lock has been held/.test(w.out()), { env: e });
  assert.match(w.out(), new RegExp(`The tick lock has been held for 3m \\d\\ds ${sinceAt(heldFrom)} by callboard process ${holder.pid} \\(callboard say\\); a pass takes seconds, so it may be stuck\\. Until it lets go, no pass runs, nothing is delivered, and callboard say, park, close, and tick wait for it\\. To free it, if process ${holder.pid} is stuck: kill ${holder.pid}`));
  assert.equal(rows(e, 'SELECT 1 FROM questions').length, 0, 'no pass took in the question');

  // Attention and status name the holder and how long it has held the lock.
  const att = e.cb('attention');
  assert.match(att, new RegExp(`^Something looks wrong \\(\\d+\\)\\n1\\. \\[lock\\] - · - · 3m ago\\n {3}The tick lock has been held for 3m \\d\\ds ${sinceAt(heldFrom)} by callboard process ${holder.pid} \\(callboard say\\)`));
  assert.match(att, new RegExp(`\\n {3}→ free it, if process ${holder.pid} is stuck: kill ${holder.pid}`));
  assert.doesNotMatch(att, /\[watcher\]/, 'the lock, not a stopped watcher, is why no pass runs');
  assert.match(e.cb('status'), new RegExp(`^! The tick lock has been held for 3m \\d\\ds .* by callboard process ${holder.pid}`, 'm'));

  // A waiter says so at once, and gives up after its wait, naming the holder.
  const tick = background(e, 'tick');
  await waitFor('the tick to report the holder', () => /The tick lock has been held/.test(tick.out()), { env: e });
  advance(e, 31_000);
  assert.notEqual(await tick.exited, 0);
  assert.match(tick.out(), new RegExp(`no pass ran\\. The tick lock has been held for 3m \\d\\ds ${sinceAt(heldFrom)} by callboard process ${holder.pid} \\(callboard say\\)`));

  // Once the holder lets go, the watcher's passes run.
  holder.kill();
  await waitFor('the watcher to take in the question', () => rows(e, 'SELECT 1 FROM questions').length > 0, { env: e });
  assert.doesNotMatch(e.cb('attention'), /\[lock\]/);
  // The cleanup stops the watcher, as above.
});

test('a watcher from before per-pass locks, which holds the tick lock for its life, keeps a new watcher from starting, and is reported only once its passes stop', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // An older watcher: the tick lock holds its pid alone, and there is no watcher lock. It has just run a pass.
  e.cb('tick');
  const older = spawn('sleep', ['600']);
  t.after(() => older.kill());
  holdOlder(e, older.pid!, clockNow(e) - 60 * 60_000);
  // An hour's hold is its life, not a stuck pass: nothing reports it while its passes run.
  assert.doesNotMatch(e.cb('attention'), /\[lock\]/);
  assert.doesNotMatch(e.cb('status'), /^! /m);
  assert.doesNotMatch(e.cb('resources'), /Tick lock/);
  const w = background(e, 'watch', '--interval', '1');
  await waitFor('the new watcher to wait for the older one', () => /waiting up to 30s/.test(w.out()), { env: e });
  assert.match(w.out(), new RegExp(`^waiting up to 30s for callboard process ${older.pid}, a Callboard from before per-pass locks that holds the tick lock \\(its watcher holds it for its whole life\\), to exit\\n`));
  advance(e, 31_000);
  assert.notEqual(await w.exited, 0);
  assert.match(w.out(), new RegExp(`callboard process ${older.pid}, a Callboard from before per-pass locks, still holds the tick lock after 30s; it is most likely a watcher, which holds it for its whole life\\. If it is a watcher you meant to replace, stop it \\(kill ${older.pid}\\)`));
  assert.doesNotMatch(w.out(), /watching every/);
  assert.equal(existsSync(join(e.home, 'watch.lock')), false, 'the refused watcher let go of the watcher lock');

  // Once its passes stop, it is reported, from its last pass.
  advance(e, 3 * 60_000);
  // Its passes stopped at the last one it ran: the tick above.
  const lastPass = Date.parse(rows<{ value: string }>(e, "SELECT value FROM settings WHERE key = 'last_pass_at'")[0]!.value);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`^Something looks wrong \\(\\d+\\)\\n1\\. \\[lock\\] - · - · [34]m ago\\n {3}The tick lock is held by callboard process ${older.pid} \\(a Callboard from before per-pass locks, whose watcher holds the lock for its whole life\\), and no pass has run for 3m \\d\\ds ${sinceAt(lastPass)}, so it may be stuck\\.`));
  assert.match(att, new RegExp(`→ free it, if process ${older.pid} is stuck: kill ${older.pid}`));

  // Once it has gone, a new watcher starts and runs passes.
  const gone = new Promise((r) => older.once('exit', r));
  older.kill();
  await gone;
  const next = background(e, 'watch', '--interval', '1');
  e.cb('ask', '--task', 'demo.1', 'Is the new watcher running?');
  await waitFor('the new watcher to take in the question', () => rows(e, 'SELECT 1 FROM questions').length > 0, { env: e });
  assert.match(next.out(), /^watching every 1s/);
  // The cleanup stops the watcher, as above.
});
