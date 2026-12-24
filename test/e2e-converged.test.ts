// Converged tasks in attention ([converged] and callboard ack), and their push
// through notify-command, with the fake harness and a notify command that
// appends to a file in the test directory. The pushes that need no session are
// in test/cli-notify.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, seededPair, setup, sleep, waitFor, type Env } from './helpers.ts';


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

test('a converged task shows [converged] until acked, and again after it reopens and converges', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const n = notifier(e);
  e.cb('config', 'set', 'notify-command', n.cmd);
  // Seeded, with no session: planned, then findings, a fix, and convergence at round 3.
  const s = seededPair(e, task);
  const early = e.cbRaw({}, 'ack', task);
  assert.equal(early.status, 2);
  assert.match(early.out, /has not converged/);
  s.converge({ findings: true });
  // The author's session takes the prompts that follow, so none is held for want of one.
  s.start('author');
  const delivered = () => e.tickUntil('every prompt delivered', () => rows(e, "SELECT 1 FROM handoffs WHERE status = 'pending'").length === 0);

  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
  const att = e.cb('attention');
  assert.match(att, /\[converged\] Initiative demo · demo\.1/);
  assert.doesNotMatch(att, /\[done\]/);
  assert.match(att, /fake-reviewer converged at round 3 \(commit [0-9a-f]{10}\) after 2 reviewer rounds; no input from you\./);
  assert.match(att, /→ callboard ack demo\.1/);
  assert.match(e.cb('attention', '--workspace', 'acme'), /\[converged\]/);
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  assert.match(e.cb('attention', '--workspace', 'other'), /Nothing needs your attention/);
  e.cb('tick');
  await waitFor('the converged push', () => n.lines().some((l) => l.kind === 'converged'), { env: e });
  assert.match(n.lines().find((l) => l.kind === 'converged')!.text, /^\[converged\] demo\.1 [^:\n]+: Task demo\.1 "Task of demo" converged: fake-reviewer converged at round 3/);

  assert.match(e.cb('ack', task), /convergence at round 3 acknowledged/);
  assert.match(e.cb('ack', task), /already acknowledged/);
  await delivered();
  assert.match(e.cb('attention'), /Nothing needs your attention/);

  // A new submission reopens the task; its next convergence is news again.
  e.cb('submit', '--task', task, '--revision', 'feat/demo', '--as', 'fake-author');
  s.review('converged', 'Resubmission reviewed; nothing actionable.');
  await e.tickUntil('convergence at round 4', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged' AND rounds = 4").length > 0);
  assert.match(e.cb('attention'), /fake-reviewer converged at round 4 \(commit [0-9a-f]{10}\) after 1 reviewer round; no input from you\./);
  for (let i = 0; i < 3; i++) e.cb('tick');
  await waitFor('the second converged push', () => n.lines().filter((l) => l.kind === 'converged').length === 2, { env: e });
  sleep(1500);
  assert.equal(n.lines().filter((l) => l.kind === 'converged').length, 2, 'one push per convergence');
  e.cb('ack', task);
  await delivered();
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});
