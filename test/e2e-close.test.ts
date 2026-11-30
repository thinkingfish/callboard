// callboard close and reopen, and initiative archive, with the fake harness:
// the graceful /exit path, the grace timeout, --force, refusals, worktree
// removal, and external sessions left alone.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, ROOT, basicInitiative, rows, screen, setup, typeInto, waitForScreen, type Env } from './helpers.ts';


interface P { id: string; status: string; state: string; adapter_ref: string | null; worktree: string; worktree_created: number | null }
const part = (e: Env, id: string) => rows<P>(e, 'SELECT * FROM participants WHERE id = ?', id)[0]!;
const atPrompt = (s: string) => s.trimEnd().endsWith('\n❯') && !/esc to interrupt/.test(s);

/** Runs passes until both roles are confirmed, running, and idle at their prompts. */
function idleBoth(e: Env, task: string): void {
  e.tickUntil(() => rows<P>(e, "SELECT * FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2, 30000);
  for (const r of ['author', 'reviewer']) waitForScreen(part(e, `${task}.${r}`).adapter_ref!, atPrompt);
}

test('closing a converged task ends both sessions with /exit, removes clean merged worktrees, and keeps a dirty one', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  e.tickUntil(() => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0, 60000);
  idleBoth(e, task);
  const author = part(e, `${task}.author`);
  const reviewer = part(e, `${task}.reviewer`);
  assert.equal(author.worktree_created, 1, 'Callboard recorded that it created the author worktree');
  assert.equal(reviewer.worktree_created, 1);

  // Not merged or pushed yet: both worktrees would be kept. Merge the branch, then dirty the reviewer's.
  e.git('merge', '-q', '--no-ff', '-m', 'merge feat/demo', 'feat/demo');
  writeFileSync(join(reviewer.worktree, 'scratch.txt'), 'notes\n');

  // Each session keeps temp files where Callboard recorded them at launch, in Claude Code's layout.
  const temps = rows<{ participant_id: string; temp_dir: string }>(e, 'SELECT participant_id, temp_dir FROM launches ORDER BY id');
  assert.equal(temps.length, 2);
  for (const l of temps) {
    assert.ok(l.temp_dir.startsWith(join(e.dir, 'tmp', `fake-${process.getuid!()}`)), l.temp_dir);
    assert.ok(existsSync(join(l.temp_dir, 'scratch.bin')), `${l.participant_id} keeps temp files`);
  }

  const out = e.cb('close', task);
  assert.match(out, /demo\.1 closed as converged \(round 3 acknowledged\)/);
  for (const l of temps) {
    assert.match(out, new RegExp(`temp files of ${l.participant_id.replaceAll('.', '\\.')} \\(L\\d\\): removed ${l.temp_dir} \\(\\d+ KiB\\)`));
    assert.ok(!existsSync(l.temp_dir), 'close removed the session temp files');
  }
  assert.match(out, /demo\.1\.author \(fake-author, fake, cb\w+-demo-1-author-L1\): \/exit typed; SessionEnd hook after [\d.]+s; pane dead after [\d.]+s \(exit status 0\); tmux session killed/);
  assert.match(out, /demo\.1\.reviewer \([^)]*\): \/exit typed; SessionEnd hook after/);
  assert.match(out, new RegExp(`worktree ${author.worktree}: removed \\(clean; [0-9a-f]{10} is merged into main\\)`));
  assert.match(out, new RegExp(`worktree ${reviewer.worktree}: kept; 1 uncommitted or untracked path`));
  assert.equal(e.sessions().length, 0, 'both tmux sessions are gone');
  assert.ok(!existsSync(author.worktree));
  assert.ok(existsSync(join(reviewer.worktree, 'scratch.txt')));
  assert.match(e.git('branch', '--list', 'feat/demo'), /feat\/demo/, 'the branch is never deleted');
  assert.doesNotMatch(e.git('worktree', 'list'), /feat-demo-author/, "git's bookkeeping no longer lists the removed worktree");

  // Recorded per participant; the close acknowledged the convergence.
  assert.deepEqual(rows<{ status: string }>(e, "SELECT status FROM launches ORDER BY id").map((r) => r.status), ['ended', 'ended']);
  assert.equal(part(e, `${task}.author`).status, 'ended');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'session-ended' AND participant_id IS NOT NULL").length, 2);
  assert.equal(rows(e, 'SELECT 1 FROM acks WHERE task_id = ? AND round = 3', task).length, 1);
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM tasks WHERE id = ?', task)[0]!.outcome, 'converged');

  // A closed task stops ticking and is hidden, except from status --all.
  const preds = rows(e, 'SELECT 1 FROM predictions').length;
  e.cb('submit', '--task', task, '--revision', 'feat/demo');
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM predictions').length, preds, 'no new prediction');
  assert.match(rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals')[0]!.reason, /submit for demo\.1, which is closed \(converged\)/);
  e.cb('signal', 'dismiss', '1');
  assert.match(e.cb('attention'), /Nothing needs your attention/);
  assert.doesNotMatch(e.cb('status'), /demo\.1/);
  assert.match(e.cb('status', '--all'), /demo\.1[^\n]*\n\s+Closed\s+converged \d+s ago/);
  assert.match(e.cb('close', task), /was closed as converged at .*; finishing its shutdown/, 'closing again is harmless');

  // Reopen: active again, and start launches fresh sessions, recreating the removed worktree.
  assert.match(e.cb('reopen', task), /demo\.1\.author, demo\.1\.reviewer planned again; start fresh sessions with: callboard start demo\.1/);
  assert.match(e.cb('status'), /demo\.1/);
  assert.match(e.cb('start', task), /demo\.1\.author: started cb\w+-demo-1-author-L3/);
  assert.ok(existsSync(author.worktree));
  e.tickUntil(() => rows(e, "SELECT 1 FROM launches WHERE id = 3 AND status = 'confirmed'").length === 1, 30000);
});

test('close refuses a busy, typed-into, or unconverged task; times out on a harness that ignores /exit; --force kills it', (t) => {
  const e = setup(t);
  // The author's briefing keeps it busy for a while; the reviewer never exits.
  const prof = e.profile('acme', { author: [{ match: 'You are the author', do: [{ sleep: 4000 }] }], reviewer: [] });
  writeFileSync(join(prof, 'reviewer.ignore-exit'), '');
  writeFileSync(join(prof, 'author.drop'), 'SessionEnd');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  e.tickUntil(() => part(e, `${task}.author`).status === 'running' && part(e, `${task}.reviewer`).state === 'idle', 30000);

  const notConverged = e.cbRaw({}, 'close', task);
  assert.equal(notConverged.status, 2);
  assert.match(notConverged.out, /demo\.1 has not converged; to close it anyway: callboard close demo\.1 --abandon --reason/);
  assert.match(e.cbRaw({}, 'close', task, '--abandon').out, /--abandon needs --reason/);

  // Busy author: the whole close is refused and nothing changes.
  const busy = e.cbRaw({}, 'close', task, '--abandon', '--reason', 'spec changed');
  assert.equal(busy.status, 2, busy.out);
  assert.match(busy.out, /refused: demo\.1\.author \(cb\w+-demo-1-author-L1\) is not ready to exit: fake-author is working/);
  assert.match(busy.out, /nothing was changed/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0);
  assert.equal(e.sessions().length, 2);

  // Typed into: refused until the developer releases it.
  idleBoth(e, task);
  const ref = part(e, `${task}.author`).adapter_ref!;
  typeInto(ref, 'are you there?');
  waitForScreen(ref, (s) => atPrompt(s) && /● ready/.test(s));
  e.cb('tick');
  const typed = e.cbRaw({}, 'close', task, '--abandon', '--reason', 'spec changed');
  assert.match(typed.out, /demo\.1\.author .*is not ready to exit: fake-author was typed into at .*callboard release demo\.1\.author/);
  e.cb('release', `${task}.author`);

  // The author exits on /exit without a SessionEnd hook (pane dead); the reviewer ignores it.
  e.cb('config', 'set', 'close-grace', '2');
  assert.match(e.cb('config', 'show'), /close-grace 2s/);
  const out = e.cb('close', task, '--abandon', '--reason', 'spec changed');
  assert.match(out, /demo\.1 closed as abandoned: spec changed/);
  assert.match(out, /demo\.1\.author \([^)]*\): \/exit typed; pane dead after [\d.]+s \(exit status 0\); tmux session killed/);
  assert.match(out, /demo\.1\.reviewer \([^)]*\): \/exit typed; no exit within 2s; left running; its screen ends with: "[^"]*\(\/exit ignored\) \/ ❯"\. Close it in tmux attach .*callboard close demo\.1 --force/);
  assert.match(out, /worktree .*feat-demo-reviewer: kept; demo\.1\.reviewer's session was not ended/);
  // The author committed nothing, so its branch tip is main's: nothing to lose.
  assert.match(out, /worktree .*feat-demo-author: removed \(clean; [0-9a-f]{10} is merged into main\)/);
  assert.equal(e.sessions().length, 1);
  assert.equal(rows(e, 'SELECT 1 FROM acks').length, 0, 'an abandoned task is not acknowledged as converged');

  // The leftover session is listed in attention, which otherwise hides the closed task.
  const att = e.cb('attention');
  assert.match(att, /\[close-left\] Initiative demo · demo\.1/);
  assert.match(att, /fake-reviewer \(fake, cb\w+-demo-1-reviewer-L2\) is still running \(L2 reviewer: \/exit typed; no exit within 2s; left running; its screen ends with: "[^"]*\(\/exit ignored\) \/ ❯"\)/);
  assert.match(att, /callboard close demo\.1 --force/);

  const forced = e.cb('close', task, '--force');
  assert.match(forced, /demo\.1\.reviewer \([^)]*\): \/exit typed; no exit within 2s; killed with --force/);
  assert.equal(e.sessions().length, 0);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
  assert.match(e.cb('status', '--all'), /Closed\s+abandoned .*: spec changed/);
});

/** Claude Code's confirmation on /exit while a background shell runs, as 2.1.332 draws it. */
const EXIT_CONFIRM = [
  '  Background work is running',
  '  The following will stop when you exit:',
  '  shell · Wait for the check to finish',
  '  ❯ 1. Exit and stop tasks',
  '    2. Move to background and exit',
  '    3. Stay',
  '  Enter to confirm · Esc to cancel',
].join('\n');

test("close confirms Claude Code's prompt to stop background work, and leaves any other prompt alone", (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [], reviewer: [] });
  // The author asks to confirm, as with a background shell running. The
  // reviewer's prompt focuses Stay, as Claude Code does when the dialog
  // shows an error, so it is not the one the close answers.
  writeFileSync(join(prof, 'author.exit-prompt'), EXIT_CONFIRM);
  writeFileSync(join(prof, 'reviewer.exit-prompt'), EXIT_CONFIRM.replace('  ❯ 1.', '  ✗ The shell could not be stopped\n    1.').replace('    3. Stay', '  ❯ 3. Stay'));
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  idleBoth(e, task);
  e.cb('config', 'set', 'close-grace', '4');
  const reviewerRef = part(e, `${task}.reviewer`).adapter_ref!;

  const out = e.cb('close', task, '--abandon', '--reason', 'spec changed');
  assert.match(out, /demo\.1\.author \([^)]*\): \/exit typed; asked to confirm the exit after [\d.]+s; pressed 1 \(Exit and stop tasks\), stopping "shell · Wait for the check to finish"; SessionEnd hook after [\d.]+s; pane dead after [\d.]+s \(exit status 0\); tmux session killed/);
  assert.equal(part(e, `${task}.author`).status, 'ended');
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'session-ended'")[0]!.detail, /stopping "shell · Wait for the check to finish"/,
    'the event records what the exit stopped');

  // Not the confirmation the close knows: nothing is pressed, and the output quotes the screen.
  assert.match(out, /demo\.1\.reviewer \([^)]*\): \/exit typed; no exit within 4s; left running; its screen ends with: "[^"]*Background work is running \/ The following will stop when you exit: \/ shell · Wait for the check to finish \/ ✗ The shell could not be stopped \/ 1\. Exit and stop tasks \/ 2\. Move to background and exit \/ ❯ 3\. Stay \/ Enter to confirm · Esc to cancel"\. Close it in tmux attach/);
  assert.doesNotMatch(screen(reviewerRef), /exit prompt:/, 'no key reached the reviewer');
  assert.equal(e.sessions().length, 1);
  const att = e.cb('attention');
  assert.match(att, /\[close-left\] Initiative demo · demo\.1/);
  assert.match(att, /is still running \(L2 reviewer: \/exit typed; no exit within 4s; left running; its screen ends with: "[^"]*❯ 3\. Stay \/ Enter to confirm · Esc to cancel"\)/);

  assert.match(e.cb('close', task, '--force'), /demo\.1\.reviewer \([^)]*\): killed with --force without \/exit/);
  assert.equal(e.sessions().length, 0);
});

test('an external participant is left alone; archive refuses open tasks and can close them first', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  e.tickUntil(() => rows(e, 'SELECT 1 FROM submissions').length === 1 && part(e, `${task}.author`).state === 'idle', 30000);

  const refused = e.cbRaw({}, 'initiative', 'archive', 'demo');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /refused: initiative demo has 1 open task\(s\):\n\s+demo\.1\s+Task of demo:/);
  const notConverged = e.cbRaw({}, 'initiative', 'archive', 'demo', '--close-tasks');
  assert.equal(notConverged.status, 2);
  assert.match(notConverged.out, /refused: demo\.1 has not converged/);
  assert.match(notConverged.out, /no task was closed/);
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE lifecycle = 'archived'").length, 0);

  waitForScreen(part(e, `${task}.author`).adapter_ref!, atPrompt);
  const out = e.cb('close', task, '--abandon', '--reason', 'superseded');
  assert.match(out, /demo\.1\.reviewer \(their-reviewer, codex\): external session recorded with callboard assign; it is yours to close, and its worktree is left alone/);
  assert.match(out, /demo\.1\.author \([^)]*\): \/exit typed; SessionEnd hook/);
  assert.equal(part(e, `${task}.reviewer`).status, 'external');

  // A second task, converged on a reviewer's round, is closed by archive --close-tasks.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two');
  e.git('branch', 'feat/two');
  e.cb('assign', 'demo.2', '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/two', '-m', 'Nothing actionable.');
  assert.match(e.cbRaw({}, 'initiative', 'archive', 'demo').out, /refused: initiative demo has 1 open task\(s\):\n\s+demo\.2\s+Two: nobody, the review has converged/);
  const archived = e.cb('initiative', 'archive', 'demo', '--close-tasks');
  assert.match(archived, /demo\.2 closed as converged \(round 1 acknowledged\)/);
  assert.match(archived, /initiative demo archived/);
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE lifecycle = 'archived'").length, 1);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NULL').length, 0);
});

/** Runs the CLI without blocking, so the test can act while a close waits on a session. */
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

/** demo.1 with a launched author that ignores /exit and an external reviewer that converged it. */
function convergedWithStubbornAuthor(e: Env): string {
  const prof = e.profile('acme', { author: [] });
  writeFileSync(join(prof, 'author.ignore-exit'), '');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  e.tickUntil(() => part(e, `${task}.author`).state === 'idle', 30000);
  waitForScreen(part(e, `${task}.author`).adapter_ref!, atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  e.cb('config', 'set', 'close-grace', '4');
  return task;
}

test('a close leaves alone the tick lock a watcher took while it waited', async (t) => {
  const e = setup(t);
  const task = convergedWithStubbornAuthor(e);
  const lock = join(e.home, 'tick.lock');
  const closing = cbAsync(e, 'close', task);
  await until(() => rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length === 1, 'the close to be recorded');
  // A watcher starts while the close waits on the session.
  const watcher = spawn('sleep', ['60']);
  after(() => watcher.kill());
  assert.ok(!existsSync(lock), 'close released its brief hold before ending sessions');
  writeFileSync(lock, String(watcher.pid));
  const r = await closing;
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /no exit within 4s; left running/);
  assert.equal(readFileSync(lock, 'utf8'), String(watcher.pid), "the watcher's lock survives the close's exit");
});

test('archive --close-tasks does not archive when a close is refused after the first check', async (t) => {
  const e = setup(t);
  convergedWithStubbornAuthor(e);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two');
  e.git('branch', 'feat/two');
  e.cb('assign', 'demo.2', '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/two', '-m', 'Nothing actionable.');

  const archiving = cbAsync(e, 'initiative', 'archive', 'demo', '--close-tasks');
  await until(() => rows(e, "SELECT 1 FROM tasks WHERE id = 'demo.1' AND closed_at IS NOT NULL").length === 1, 'demo.1 to close');
  // While demo.1 waits on its author, demo.2's reviewer reopens the review.
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'findings', '--branch', 'feat/two', '-m', 'Findings\n1. one more thing');
  const r = await archiving;
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /refused: demo\.2 has not converged/);
  assert.match(r.out, /initiative demo not archived; still open: demo\.2; closed: demo\.1/);
  assert.doesNotMatch(r.out, /initiative demo archived/);
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE lifecycle = 'active'").length, 1);
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id = 'demo.2' AND closed_at IS NULL").length, 1);
});
