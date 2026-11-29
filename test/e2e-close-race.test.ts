// [close-left] means a close finished and left a session running, never a
// close still ending sessions. A watcher pass that lands while a close waits
// on a slow session raises nothing and pushes nothing; a close that really
// leaves a session running, or whose process died, is still reported. Each
// test closes through a different command: close <task>, initiative archive
// --close-tasks, and close --all.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, basicInitiative, rows, setup, sleep, waitForScreen, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

interface P { id: string; status: string; state: string; adapter_ref: string | null }
const part = (e: Env, id: string) => rows<P>(e, 'SELECT * FROM participants WHERE id = ?', id)[0]!;
const atPrompt = (s: string) => s.trimEnd().endsWith('\n❯') && !/esc to interrupt/.test(s);

/** Runs the CLI without blocking, so the test can tick while a close waits on a session. */
function cbAsync(e: Env, ...args: string[]): Promise<{ status: number | null; out: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_HOME: e.home };
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete env[k];
  const child = spawn(join(ROOT, 'bin', 'callboard'), args, { env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return new Promise((r) => child.on('close', (status) => r({ status, out })));
}

async function until(pred: () => boolean, what: string, ms = 20000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * demo.1, converged, with a launched author and an external reviewer, and a
 * notify-command that logs each push. `slow` sets how the author takes /exit.
 */
function convergedTask(e: Env, slow: { exitDelayMs?: number; ignoreExit?: boolean }): { task: string; log: string } {
  const prof = e.profile('acme', { author: [] });
  if (slow.exitDelayMs) writeFileSync(join(prof, 'author.exit-delay'), String(slow.exitDelayMs));
  if (slow.ignoreExit) writeFileSync(join(prof, 'author.ignore-exit'), '');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  e.tickUntil(() => part(e, `${task}.author`).state === 'idle', 30000);
  waitForScreen(part(e, `${task}.author`).adapter_ref!, atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  e.cb('tick');
  const log = join(e.dir, 'notified.log');
  const notify = join(e.dir, 'notify.sh');
  writeFileSync(notify, `#!/bin/sh\nprintf '%s\\t%s\\n' "$CALLBOARD_NOTIFY_KIND" "$CALLBOARD_NOTIFY_TEXT" >> '${log}'\n`, { mode: 0o755 });
  e.cb('config', 'set', 'notify-command', notify);
  return { task, log };
}

const closeLeftPushes = (e: Env) => rows(e, "SELECT 1 FROM notified WHERE kind = 'close-left'").length;

/** A tick while the close waits on the slow author: nothing left over, nothing pushed. */
async function tickDuringClose(e: Env, task: string, closing: Promise<{ status: number | null; out: string }>): Promise<void> {
  const ref = part(e, `${task}.author`).adapter_ref!;
  await until(() => rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length === 1 && /shutting down/.test(waitForScreen(ref, () => true)), 'the close to type /exit');
  e.cb('tick');
  assert.ok(e.sessions().includes(ref), 'the tick ran while the author was still exiting');
  assert.doesNotMatch(e.cb('attention'), /close-left/);
  assert.match(e.cb('status', '--all'), /Closed\s+converged .*; its sessions are being ended/);
  assert.equal(closeLeftPushes(e), 0, 'no [close-left] push from the tick during the close');
  const r = await closing;
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /demo\.1\.author \([^)]*\): \/exit typed; SessionEnd hook after [\d.]+s; pane dead after/);
  assert.equal(part(e, `${task}.author`).status, 'ended');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /close-left/);
  assert.equal(closeLeftPushes(e), 0);
  const t = rows<{ close_started_at: string; close_finished_at: string }>(e, 'SELECT * FROM tasks WHERE id = ?', task)[0]!;
  assert.ok(t.close_finished_at >= t.close_started_at, 'the close recorded its finish');
  assert.doesNotMatch(e.cb('status', '--all'), /being ended/);
}

test('a tick while close waits on a slow session raises no [close-left] and pushes nothing', async () => {
  const e = setup();
  envs.push(e);
  const { task } = convergedTask(e, { exitDelayMs: 4000 });
  await tickDuringClose(e, task, cbAsync(e, 'close', task));
});

test('initiative archive --close-tasks: a tick during its close raises no [close-left]', async () => {
  const e = setup();
  envs.push(e);
  const { task } = convergedTask(e, { exitDelayMs: 4000 });
  const archiving = cbAsync(e, 'initiative', 'archive', 'demo', '--close-tasks');
  await tickDuringClose(e, task, archiving.then((r) => {
    assert.match(r.out, /initiative demo archived/);
    return r;
  }));
});

test('close --all that leaves a session running raises [close-left] once it finishes; so does a close that died', async () => {
  const e = setup();
  envs.push(e);
  const { task, log } = convergedTask(e, { ignoreExit: true });
  e.cb('config', 'set', 'close-grace', '4');
  const closing = cbAsync(e, 'close', '--all', '--yes');
  await until(() => rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length === 1, 'the close to be recorded');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /close-left/, 'nothing is left over while the close waits out its grace');
  assert.equal(closeLeftPushes(e), 0);
  const r = await closing;
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\/exit typed; no exit within 4s; left running/);

  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, /\[close-left\] Initiative demo · demo\.1/);
  assert.match(att, /fake-author \(fake, cb\w+-demo-1-author-L1\) is still running \(L1 author: \/exit typed; no exit within 4s; left running\)/);
  assert.equal(closeLeftPushes(e), 1, 'the leftover session is pushed');
  const end = Date.now() + 10000;
  while (!(existsSync(log) && /close-left/.test(readFileSync(log, 'utf8'))) && Date.now() < end) sleep(200);
  assert.match(readFileSync(log, 'utf8'), /^close-left\t\[close-left\] demo\.1: demo\.1 is closed, but author fake-author/m);

  // A close whose process died: a start with no finish counts as in progress
  // only while its last progress is within close-grace plus the margin.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
  const died = (progressAgo: number) =>
    db.prepare('UPDATE tasks SET close_started_at = ?, close_progress_at = ?, close_finished_at = NULL WHERE id = ?').run(ago(progressAgo + 1), ago(progressAgo), task);
  try {
    died(1);
    assert.doesNotMatch(e.cb('attention'), /close-left/, 'a close that recorded progress a second ago may still be running');
    died(4 + 30 + 5);
    assert.match(e.cb('attention'), /\[close-left\].*demo\.1/, 'past close-grace plus the margin, the close is presumed dead');
  } finally {
    db.close();
  }

  e.cb('close', task, '--force');
  assert.equal(e.sessions().length, 0);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});
