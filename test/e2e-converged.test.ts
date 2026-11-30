// Converged tasks in attention ([converged] and callboard ack) and pushes through
// notify-command, with the fake harness and a notify command that appends to a
// file in the test directory.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, basicInitiative, rows, setup, sleep, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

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

/** Waits for the detached runs to land; they finish after the tick that started them. */
function waitFor(pred: () => boolean, what: string, ms = 10000): void {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    sleep(100);
  }
}

test('notify-command pushes each new item once across restarts, never the backlog, and survives a bad command', () => {
  const e = setup();
  envs.push(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // A backlog: two rejected signals. The queued task itself lists nothing.
  e.cb('submit', '--task', 'nosuch.1', '--revision', 'HEAD');
  e.cb('submit', '--task', 'nosuch.2', '--revision', 'HEAD');
  e.cb('tick');
  const backlog = e.cb('attention');
  assert.equal(backlog.match(/\[signal-rejected\]/g)?.length, 2);
  assert.doesNotMatch(backlog, /demo\.1/);

  const n = notifier(e);
  assert.match(e.cb('config', 'set', 'notify-command', n.cmd), /2 item\(s\) listed now were recorded as already notified/);
  assert.match(e.cb('config', 'show'), new RegExp(`notify-command ${n.cmd}, notify-timeout 30s`));
  e.cb('tick');
  sleep(1500);
  assert.deepEqual(n.lines(), [], 'items listed before the command was set are not pushed');

  // A new item: pushed once, with its one-line summary but not the question's words.
  e.cb('ask', '--task', task, 'Is PRIVATE-QUESTION-7 per request or per operation?');
  e.cb('tick');
  waitFor(() => n.lines().length === 1, 'one push');
  const [push] = n.lines();
  assert.equal(push!.kind, 'decision');
  assert.equal(push!.arg, push!.text, 'last argument and CALLBOARD_NOTIFY_TEXT carry the same summary');
  assert.match(push!.text, /^\[decision\] demo\.1: Q1 from unknown \(external\), blocking task demo\.1 "Task of demo"/);
  assert.doesNotMatch(push!.text, /PRIVATE-QUESTION-7/);
  // Every tick is a new process, as after a watcher restart: no second push.
  for (let i = 0; i < 3; i++) e.cb('tick');
  sleep(1500);
  assert.equal(n.lines().length, 1);
  assert.equal(rows(e, "SELECT 1 FROM notified WHERE how = 'pushed'").length, 1);
  assert.match(e.cb('log', task), /notify\s+pushed decision:Q1/);

  // A failing command is logged as an event; the pass goes on.
  e.cb('config', 'set', 'notify-command', "echo boom >&2; exit 3; :");
  e.cb('ask', '--task', task, 'Second question?');
  e.cb('tick');
  waitFor(() => rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE '%exited with 3: boom%'").length === 1, 'failure event');

  // A slow command never holds up the pass, and is killed at the timeout.
  e.cb('config', 'set', 'notify-timeout', '1');
  e.cb('config', 'set', 'notify-command', 'sleep 30; :');
  e.cb('ask', '--task', task, 'Third question?');
  const t0 = Date.now();
  e.cb('tick');
  assert.ok(Date.now() - t0 < 5000, `tick took ${Date.now() - t0}ms`);
  waitFor(() => rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE '%timed out after 1s%'").length === 1, 'timeout event');

  // Turned off: nothing is pushed or recorded.
  assert.match(e.cb('config', 'set', 'notify-command', ''), /notify-command off/);
  e.cb('ask', '--task', task, 'Fourth question?');
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM notified WHERE key = 'decision:Q4'").length, 0);
  assert.match(e.cb('config', 'show'), /notify-command \(off\)/);
});

test('a converged task shows [converged] until acked, and again after it reopens and converges', () => {
  const e = setup();
  envs.push(e);
  const prof = e.profile('acme', {
    author: AUTHOR_STD,
    reviewer: [...REVIEWER_STD, { match: 'answered in round', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Resubmission reviewed; nothing actionable.' } }] }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  const n = notifier(e);
  e.cb('config', 'set', 'notify-command', n.cmd);
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  const early = e.cbRaw({}, 'ack', task);
  assert.equal(early.status, 2);
  assert.match(early.out, /has not converged/);
  e.cb('start', task);

  e.tickUntil(() => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0, 60000);
  const att = e.cb('attention');
  assert.match(att, /\[converged\] Initiative demo · demo\.1/);
  assert.doesNotMatch(att, /\[done\]/);
  assert.match(att, /fake-reviewer converged at round 3 \(commit [0-9a-f]{10}\) after 2 reviewer rounds; no input from you\./);
  assert.match(att, /→ callboard ack demo\.1/);
  assert.match(e.cb('attention', '--client', 'acme'), /\[converged\]/);
  assert.match(e.cb('attention', '--client', 'other'), /Nothing needs your attention/);
  e.cb('tick');
  waitFor(() => n.lines().some((l) => l.kind === 'converged'), 'converged push');
  assert.match(n.lines().find((l) => l.kind === 'converged')!.text, /^\[converged\] demo\.1: Task demo\.1 "Task of demo" converged: fake-reviewer converged at round 3/);

  assert.match(e.cb('ack', task), /convergence at round 3 acknowledged/);
  assert.match(e.cb('ack', task), /already acknowledged/);
  assert.match(e.cb('attention'), /Nothing needs your attention/);

  // A new submission reopens the task; its next convergence is news again.
  e.cb('submit', '--task', task, '--revision', 'feat/demo', '--as', 'fake-author');
  e.tickUntil(() => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged' AND rounds = 4").length > 0, 60000);
  assert.match(e.cb('attention'), /fake-reviewer converged at round 4 \(commit [0-9a-f]{10}\) after 1 reviewer round; no input from you\./);
  for (let i = 0; i < 3; i++) e.cb('tick');
  waitFor(() => n.lines().filter((l) => l.kind === 'converged').length === 2, 'second converged push');
  sleep(1500);
  assert.equal(n.lines().filter((l) => l.kind === 'converged').length, 2, 'one push per convergence');
  e.cb('ack', task);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});

test('the notify timeout also stops processes the command left running after its shell exited', () => {
  const e = setup();
  envs.push(e);
  e.cb('config', 'show');
  const pidFile = join(e.dir, 'bg.pid');
  const runner = (command: string, timeout: string) => {
    const t0 = Date.now();
    const r = e.cbRaw({ CALLBOARD_NOTIFY_COMMAND: command, CALLBOARD_NOTIFY_TEXT: '[converged] x', CALLBOARD_NOTIFY_KIND: 'converged', CALLBOARD_NOTIFY_KEY: 'converged:x:1', CALLBOARD_NOTIFY_TIMEOUT: timeout }, 'notify-run');
    return { ...r, ms: Date.now() - t0 };
  };
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  // The shell exits at once; its background child outlives it and is killed at the timeout.
  const r = runner(`sleep 30 & echo $! > '${pidFile}'; :`, '0.5');
  assert.equal(r.status, 0);
  assert.ok(r.ms >= 500, `runner waited for the leftover child (${r.ms}ms)`);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  assert.ok(!alive(pid), `background child ${pid} was killed`);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed' AND detail LIKE 'converged:x:1: notify-command timed out after 0.5s%'").length, 1);

  // A background child that finishes within the timeout is waited for and is not a failure.
  const ok = runner('sleep 0.4 & :', '5');
  assert.equal(ok.status, 0);
  assert.ok(ok.ms >= 400 && ok.ms < 5000, `runner waited ${ok.ms}ms`);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'notify-failed'").length, 1);
});
