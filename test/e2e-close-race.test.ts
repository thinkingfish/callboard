// [close-left] means a close finished and left a session running, never a
// close still ending sessions. A watcher pass that lands while a close waits
// on a slow session raises nothing and pushes nothing; a close that really
// leaves a session running, or whose process died, is still reported. The
// tests close through close <task> and close --all; initiative archive
// --close-tasks runs the same close (runClose), which e2e-close.test.ts
// covers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atPrompt, agentDid, basicInitiative, cbAsync, clockNow, closePastGrace, openGate, rows, setup, typeInto, waitFor, waitForScreen, type Env } from './helpers.ts';


interface P { id: string; status: string; state: string; adapter_ref: string | null }
const part = (e: Env, id: string) => rows<P>(e, 'SELECT * FROM participants WHERE id = ?', id)[0]!;

/**
 * demo.1, converged, with a launched author and an external reviewer, and a
 * notify-command that logs each push. `slow` sets how the author takes
 * /exit: it shuts down only once the test opens the gate `exit`, or it
 * ignores /exit.
 */
async function convergedTask(e: Env, slow: { exitGate?: boolean; ignoreExit?: boolean }): Promise<{ task: string; log: string; prof: string }> {
  const prof = e.profile('acme', { author: [] });
  if (slow.exitGate) writeFileSync(join(prof, 'author.exit-gate'), 'exit');
  if (slow.ignoreExit) writeFileSync(join(prof, 'author.ignore-exit'), '');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  await e.tickUntil('the author idle', () => part(e, `${task}.author`).state === 'idle');
  await waitForScreen(e, part(e, `${task}.author`).adapter_ref!, 'the author at its prompt', atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  e.cb('tick');
  const log = join(e.dir, 'notified.log');
  const notify = join(e.dir, 'notify.sh');
  writeFileSync(notify, `#!/bin/sh\nprintf '%s\\t%s\\n' "$CALLBOARD_NOTIFY_KIND" "$CALLBOARD_NOTIFY_TEXT" >> '${log}'\n`, { mode: 0o755 });
  e.cb('config', 'set', 'notify-command', notify);
  return { task, log, prof };
}

const closeLeftPushes = (e: Env) => rows(e, "SELECT 1 FROM notified WHERE kind = 'close-left'").length;

/** A tick while the close waits on the slow author: nothing left over, nothing pushed. */
async function tickDuringClose(e: Env, task: string, prof: string, closing: Promise<{ status: number | null; out: string }>): Promise<void> {
  const ref = part(e, `${task}.author`).adapter_ref!;
  await waitFor('the close to type /exit', () => rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length === 1 && agentDid(prof, 'waiting', { role: 'author', detail: 'exit' }), { env: e });
  e.cb('tick');
  assert.ok(e.sessions().includes(ref), 'the tick ran while the author was still exiting');
  assert.doesNotMatch(e.cb('attention'), /close-left/);
  assert.match(e.cb('status', '--all'), /Closed\s+converged .*; its sessions are being ended/);
  assert.equal(closeLeftPushes(e), 0, 'no [close-left] push from the tick during the close');
  openGate(prof, 'exit');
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

/** close-grace in these tests: long, so the author's shutdown, however slow the machine, ends within it. */
const GRACE = 300;

test('a tick while close waits on a slow session raises no [close-left] and pushes nothing', async (t) => {
  const e = setup(t);
  const { task, prof } = await convergedTask(e, { exitGate: true });
  e.cb('config', 'set', 'close-grace', String(GRACE));
  await tickDuringClose(e, task, prof, cbAsync(e, 'close', task));
});

test('close --all that leaves a session running raises [close-left] once it finishes; so does a close that died', async (t) => {
  const e = setup(t);
  const { task, log, prof } = await convergedTask(e, { ignoreExit: true });
  // Long, so the test advances Callboard's clock past it instead of waiting.
  e.cb('config', 'set', 'close-grace', String(GRACE));
  const author = { profile: prof, role: 'author', graceS: GRACE };
  const r = await closePastGrace(e, author, ['close', '--all', '--yes'], () => {
    assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 1, 'the close is recorded');
    e.cb('tick');
    assert.doesNotMatch(e.cb('attention'), /close-left/, 'nothing is left over while the close waits out its grace');
    assert.equal(closeLeftPushes(e), 0);
  });
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\/exit typed; no exit within 300s; left running/);

  e.cb('tick');
  const att = e.cb('attention');
  assert.match(att, /\[close-left\] Initiative demo · demo\.1/);
  assert.match(att, /is closed, but fake-author is still running \(L1 author: \/exit typed; no exit within 300s; left running; its screen ends with: "[^"]*"\)/);
  assert.match(att, /→ exit it in tmux .*cb\w+-demo-1-author-L1/, 'the action names the tmux session');
  assert.equal(closeLeftPushes(e), 1, 'the leftover session is pushed');
  await waitFor('the [close-left] push', () => existsSync(log) && /close-left/.test(readFileSync(log, 'utf8')), { env: e });
  assert.match(readFileSync(log, 'utf8'), /^close-left\t\[close-left\] demo\.1 [^:\n]+: demo\.1 is closed, but fake-author/m);

  // A close whose process died: a start with no finish counts as in progress
  // only while its last progress is within close-grace plus the margin.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const ago = (s: number) => new Date(clockNow(e) - s * 1000).toISOString();
  const died = (progressAgo: number) =>
    db.prepare('UPDATE tasks SET close_started_at = ?, close_progress_at = ?, close_finished_at = NULL WHERE id = ?').run(ago(progressAgo + 1), ago(progressAgo), task);
  try {
    died(1);
    assert.doesNotMatch(e.cb('attention'), /close-left/, 'a close that recorded progress a second ago may still be running');
    died(300 + 30 + 5);
    assert.match(e.cb('attention'), /\[close-left\].*demo\.1/, 'past close-grace plus the margin, the close is presumed dead');
  } finally {
    db.close();
  }

  const forced = await closePastGrace(e, author, ['close', task, '--force']);
  assert.equal(forced.status, 0, forced.out);
  assert.equal(e.sessions().length, 0);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
});

test('a session a close left running that exits later is cleaned up by the next pass: its tmux session and clean worktree go', async (t) => {
  const e = setup(t);
  const { task, prof } = await convergedTask(e, { ignoreExit: true });
  e.cb('config', 'set', 'close-grace', String(GRACE));
  const author = part(e, `${task}.author`);
  const worktree = rows<{ worktree: string }>(e, 'SELECT worktree FROM participants WHERE id = ?', author.id)[0]!.worktree;
  const r = await closePastGrace(e, { profile: prof, role: 'author', graceS: GRACE }, ['close', task]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /\/exit typed; no exit within 300s; left running/);
  assert.match(r.out, /worktree [^\n]*: kept; demo\.1\.author's session was not ended/);

  // The developer exits the author later, as with /exit typed in its pane.
  rmSync(join(prof, 'author.ignore-exit'));
  typeInto(e, author.adapter_ref!, '/exit');
  await waitFor('the author to exit', () => agentDid(prof, 'exited', { role: 'author' }) > 0, { env: e });
  await waitFor('tmux to show the pane dead', () => /has since exited/.test(e.cb('attention')), { env: e });
  const att = e.cb('attention').replace(/\n\s+/g, ' ');
  assert.match(att, /demo\.1 is closed; fake-author has since exited\. Callboard finishes the close on its next pass: it removes the tmux session, and the worktree when that loses nothing\. → nothing; or finish the close now: callboard close demo\.1/);

  e.cb('tick');
  assert.equal(part(e, author.id).status, 'ended');
  assert.ok(!e.sessions().includes(author.adapter_ref!), 'the dead tmux session is killed');
  assert.ok(!existsSync(worktree), 'the clean worktree, at its base commit, is removed');
  assert.match(e.cb('log', task), /session-ended[^\n]*the harness had already exited; tmux session killed/);
  assert.match(e.cb('log', task), /worktree-removed/);
  assert.doesNotMatch(e.cb('attention'), /close-left/);
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE task_id = ? AND kind = 'session-ended'", task).length, 1, 'finished once');
});

test("a left session whose tmux socket was moved away for a pass is not taken for gone: it and its worktree stay, and a pass that reaches tmux again leaves it running", async (t) => {
  const e = setup(t);
  // Moving a socket cuts off every client of its server: only a server of the test's own, never the shared default one (CALLBOARD_TEST_SHARED_TMUX=1).
  if (!e.server) {
    t.skip('moves its tmux server\'s socket, so it needs a server of its own, not the shared one');
    return;
  }
  const { task, prof } = await convergedTask(e, { ignoreExit: true });
  e.cb('config', 'set', 'close-grace', String(GRACE));
  const author = part(e, `${task}.author`);
  const worktree = rows<{ worktree: string }>(e, 'SELECT worktree FROM participants WHERE id = ?', author.id)[0]!.worktree;
  const r = await closePastGrace(e, { profile: prof, role: 'author', graceS: GRACE }, ['close', task]);
  assert.match(r.out, /\/exit typed; no exit within 300s; left running/);

  // The server and its panes keep running; only the socket's path is gone, so tmux cannot be asked.
  const socket = e.tmux('display-message', '-p', '#{socket_path}').trim();
  assert.equal(basename(socket), e.server, 'the socket is the test\'s own server\'s');
  renameSync(socket, `${socket}.moved`);
  let out: string;
  try {
    out = e.cb('tick');
  } finally {
    renameSync(`${socket}.moved`, socket);
  }
  assert.ok(e.sessions().includes(author.adapter_ref!), 'the author still runs');
  assert.equal(e.tmux('display-message', '-p', '-t', `=${author.adapter_ref}:`, '#{pane_dead}').trim(), '0');
  assert.notEqual(part(e, author.id).status, 'ended', out);
  assert.ok(existsSync(worktree), `its worktree stays:\n${out}`);
  assert.doesNotMatch(e.cb('log', task), /session-ended/);
  e.cb('tick');
  assert.ok(existsSync(worktree));
  assert.match(e.cb('attention'), /\[close-left\][^\n]*demo\.1/);
});
