// Pushes through notify-command, with a notify command that appends to a file
// in the test directory. None of these starts a session; converged tasks in
// attention ([converged] and callboard ack) are in test/e2e-converged.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, rows, setup, sleep, waitFor, type Env } from './helpers.ts';
import { alive } from './runner-helpers.ts';

/** A notify command that appends kind, last argument, and CALLBOARD_NOTIFY_TEXT to a log. */
function notifier(e: Env): { cmd: string; lines: () => { kind: string; arg: string; text: string }[] } {
  const log = join(e.dir, 'notified.log');
  const cmd = join(e.dir, 'notify.sh');
  writeFileSync(cmd, `#!/bin/sh\nfor last; do :; done\nprintf '%s\\t%s\\t%s\\n' "$CALLBOARD_NOTIFY_KIND" "$last" "$CALLBOARD_NOTIFY_TEXT" >> '${log}'\n`);
  chmodSync(cmd, 0o755);
  return {
    cmd,
    lines: () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [])
      .map((l) => l.split('\t')).map(([kind, arg, text]) => ({ kind: kind!, arg: arg!, text: text! })),
  };
}

// Notify runs are detached: they land after the tick that started them, so the tests wait for them with waitFor.

test('notify-command pushes each new item once across restarts, never the backlog, and survives a bad command', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // A backlog: two rejected signals, and the queued task, [ready] since it waits for nothing.
  e.cb('submit', '--task', 'nosuch.1', '--revision', 'HEAD');
  e.cb('submit', '--task', 'nosuch.2', '--revision', 'HEAD');
  e.cb('tick');
  const backlog = e.cb('attention');
  assert.equal(backlog.match(/\[signal-rejected\]/g)?.length, 2);
  assert.match(backlog, /\[ready\] Initiative demo · demo\.1/);

  const n = notifier(e);
  assert.match(e.cb('config', 'set', 'notify-command', n.cmd), /2 item\(s\) listed now were recorded as already notified/, "the [ready] of a task that waits for nothing is never pushed, so it is not recorded");
  assert.match(e.cb('config', 'show'), new RegExp(`notify-command ${n.cmd}, notify-timeout 30s`));
  e.cb('tick');
  sleep(1500);
  assert.deepEqual(n.lines(), [], 'items listed before the command was set are not pushed');

  // A new item: pushed once, with its one-line summary but not the question's words.
  e.cb('ask', '--task', task, 'Is PRIVATE-QUESTION-7 per request or per operation?');
  e.cb('tick');
  await waitFor('one push', () => n.lines().length === 1, { env: e });
  const [push] = n.lines();
  assert.equal(push!.kind, 'decision');
  assert.equal(push!.arg, push!.text, 'last argument and CALLBOARD_NOTIFY_TEXT carry the same summary');
  assert.match(push!.text, /^\[decision\] demo\.1 [^:\n]+: Q1 from unknown \(external\), blocking task demo\.1 "Task of demo"/);
  assert.doesNotMatch(push!.text, /PRIVATE-QUESTION-7/);
  // Every tick is a new process, as after a watcher restart: no second push.
  for (let i = 0; i < 3; i++) e.cb('tick');
  sleep(1500);
  assert.equal(n.lines().length, 1);
  assert.equal(rows(e, "SELECT 1 FROM notified WHERE how = 'pushed'").length, 1);
  assert.match(e.cb('log', task), /notify\s+pushed decision:Q1/);

  // A task added with nothing to wait for is [ready] at once, by the developer's own doing: listed, never pushed.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/quiet', '--title', 'Quiet');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/after', '--title', 'After', '--after', 'demo.2');
  e.cb('tick');
  assert.match(e.cb('attention'), /\[ready\] Initiative demo · demo\.2/);
  // Readiness that comes from a wait ending is news: pushed.
  e.cb('close', 'demo.2', '--abandon', '--reason', 'not needed');
  e.cb('tick');
  await waitFor('the ready push', () => n.lines().length === 2, { env: e });
  assert.match(n.lines()[1]!.text, /^\[ready\] demo\.3 [^:\n]+: Task demo\.3 "After" can start now: demo\.2 closed as abandoned/);
  assert.equal(rows(e, "SELECT 1 FROM notified WHERE key = 'ready:demo.2'").length, 0);

  // A failing command is logged as an event; the pass goes on.
  e.cb('config', 'set', 'notify-command', "echo boom >&2; exit 3; :");
  e.cb('ask', '--task', task, 'Second question?');
  e.cb('tick');
  await waitFor('the failure event', () => rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE '%exited with 3: boom%'").length === 1, { env: e });

  // A slow command never holds up the pass, and is killed at the timeout.
  e.cb('config', 'set', 'notify-timeout', '1');
  e.cb('config', 'set', 'notify-command', 'sleep 30; :');
  e.cb('ask', '--task', task, 'Third question?');
  const t0 = Date.now();
  e.cb('tick');
  // Well under the command's 30 s, however slow a loaded machine makes the tick itself.
  assert.ok(Date.now() - t0 < 20000, `tick took ${Date.now() - t0}ms`);
  await waitFor('the timeout event', () => rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE '%timed out after 1s%'").length === 1, { env: e });

  // Turned off: nothing is pushed or recorded.
  assert.match(e.cb('config', 'set', 'notify-command', ''), /notify-command off/);
  e.cb('ask', '--task', task, 'Fourth question?');
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM notified WHERE key = 'decision:Q4'").length, 0);
  assert.match(e.cb('config', 'show'), /notify-command \(off\)/);
});

test('a [ready] that waits for nothing is not pushed while a delegate holds it, and is pushed once the delegate goes stale', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  const n = notifier(e);
  e.cb('config', 'set', 'notify-command', n.cmd);
  e.cb('tick');
  assert.match(e.cb('delegated'), /\[ready\] Initiative demo · demo\.1/);
  sleep(1500);
  assert.deepEqual(n.lines(), [], 'delegated: nothing to push');

  // No status from the delegate for longer than delegate-stale: the item is yours again, and that is news.
  advance(e, 31 * 60_000);
  assert.match(e.cb('attention'), /\[ready\] Initiative demo · demo\.1 [^·\n]+ · .* · delegated to claude-lead, no update for 31 min/);
  e.cb('tick');
  await waitFor('the stale push', () => n.lines().length === 1, { env: e });
  assert.match(n.lines()[0]!.text, /^\[ready\] demo\.1 [^:\n]+: Task demo\.1 "Task of demo" can start now: nothing to wait for/);
  for (let i = 0; i < 2; i++) e.cb('tick');
  sleep(1500);
  assert.equal(n.lines().length, 1, 'pushed once');
});

test('a notify runner that cannot start leaves a notify-failed event', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'notify-command', notifier(e).cmd);
  e.cb('ask', '--task', task, 'First question?');
  // Node ends before it reaches the runner's code; only the runner's, as the tick is a process too under CALLBOARD_TEST_SPAWN=1.
  const preload = join(e.dir, 'no-runner.cjs');
  writeFileSync(preload, "if (process.argv[2] === 'notify-run') process.exit(1);\n");
  const r = e.cbRaw({ NODE_OPTIONS: `${e.env['NODE_OPTIONS'] ?? ''} --require=${preload}`.trim() }, 'tick');
  assert.equal(r.status, 0, r.out);
  await waitFor('the failure event', () => {
    e.cb('tick');
    return rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed'").length > 0;
  }, { env: e });
  const found = rows<{ task_id: string; detail: string }>(e, "SELECT task_id, detail FROM events WHERE kind = 'notify-failed'");
  assert.equal(found.length, 1);
  assert.equal(found[0]!.task_id, task);
  assert.match(found[0]!.detail, /^decision:Q1: the background notify runner could not start or was stopped \(exit status 1\), so whether the push arrived is not known \(at \S+\)$/);
});

test('the notify timeout also stops processes the command left running after its shell exited', async (t) => {
  const e = setup(t);
  e.cb('config', 'show');
  const pidFile = join(e.dir, 'bg.pid');
  const runner = (command: string, timeout: string) => {
    const t0 = Date.now();
    const r = e.cbRaw({ CALLBOARD_NOTIFY_COMMAND: command, CALLBOARD_NOTIFY_TEXT: '[converged] x', CALLBOARD_NOTIFY_KIND: 'converged', CALLBOARD_NOTIFY_KEY: 'converged:x:1', CALLBOARD_NOTIFY_TIMEOUT: timeout }, 'notify-run');
    return { ...r, ms: Date.now() - t0 };
  };

  // The shell exits at once; its background child outlives it and is killed at the timeout.
  const r = runner(`sleep 1000 & echo $! > '${pidFile}'; :`, '0.5');
  assert.equal(r.status, 0);
  assert.ok(r.ms >= 500, `runner waited for the leftover child (${r.ms}ms)`);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  // Signalled before the runner exited, it may take a moment more to end. Left alone, it would outlast the wait. Should an assertion here fail, setup's cleanup ends it with the home's other processes.
  await waitFor(`background child ${pid} killed`, () => !alive(pid), { env: e });
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE 'converged:x:1: notify-command timed out after 0.5s%'").length, 1);

  // A background child that finishes within the timeout is waited for and is not a failure.
  // The timeout is long, so a loaded machine cannot stretch the 0.4 s child past it.
  const ok = runner('sleep 0.4 & :', '60');
  assert.equal(ok.status, 0);
  assert.ok(ok.ms >= 400 && ok.ms < 60000, `runner waited ${ok.ms}ms`);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed'").length, 1);
});
