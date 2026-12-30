// callboard close --all over tasks with live sessions: it lists their
// sessions and worktrees, and refuses without --yes when no terminal is
// attached. Ack and close on several tasks with no session are in
// test/cli-ack-close-all.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentDid, atPrompt, ROOT, basicInitiative, openGate, rows, screen, setup, typeInto, waitFor, waitForScreen, type Env } from './helpers.ts';

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, ini: string, branch: string, converge = true): string {
  const out = e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  e.cb('assign', id, '--role', 'reviewer', '--agent', `rev-${ini}`, '--harness', 'codex', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', `rev-${ini}`, '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

test('close --all lists sessions and worktrees, refuses without --yes when no terminal is attached, and asks on one', async (t) => {
  const e = setup(t);
  // demo.1 has a launched author and an external reviewer that converges it.
  const prof = e.profile('acme', { author: [] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  // A session just started reads as idle, at its prompt, until it takes in its briefing: wait for that turn to end first.
  await e.tickUntil("the author's first turn to end", () => agentDid(prof, 'turn-end', { role: 'author' }) > 0);
  await e.tickUntil('the author idle', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.author' AND state = 'idle'").length === 1);
  const { adapter_ref: ref, worktree } = rows<{ adapter_ref: string; worktree: string }>(e, "SELECT adapter_ref, worktree FROM participants WHERE id = 'demo.1.author'")[0]!;
  await waitForScreen(e, ref, 'the author at its prompt', atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  addTask(e, 'demo', 'feat/two');

  const r = e.cbRaw({}, 'close', '--all');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /close --all would close 2 tasks:/);
  assert.match(r.out, new RegExp(`demo\\.1\\.author \\(fake-author, fake, ${ref}\\): session ends with /exit; left running if it has not exited within 15s`));
  assert.match(r.out, new RegExp(`worktree ${worktree}: removed if the session ends \\(clean; [0-9a-f]{10} is merged into main\\)`));
  assert.match(r.out, /demo\.1\.reviewer \(their-reviewer, codex\): external session; left alone, with its worktree/);
  assert.match(r.out, /demo\.2  Task on feat\/two: converged at round 1/);
  assert.match(r.out, /close --all needs --yes when no terminal is attached; nothing was closed/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0);
  assert.equal(e.sessions().length, 1);
  assert.match(e.cbRaw({}, 'close', '--all', '--force').out, /session ends with \/exit; killed with --force if it has not exited within 15s/);

  // A session typed into is not ready to exit: the preview says it would be refused, or killed under --force.
  typeInto(e, ref, 'are you there?');
  // The answer to this prompt, not the briefing's "● ready", which is on the screen before the author reads a key.
  await waitForScreen(e, ref, 'the author to answer the typed prompt', (s) => atPrompt(s) && /❯ are you there\?\n● ready/.test(s));
  e.cb('tick');
  const held = e.cbRaw({}, 'close', '--all');
  assert.match(held.out, new RegExp(`demo\\.1\\.author \\([^)]*\\): not ready to exit \\(fake-author was typed into at .*callboard release demo\\.1\\.author\\); the close of demo\\.1 is refused unless it changes`));
  assert.match(held.out, new RegExp(`worktree ${worktree}: kept while demo\\.1\\.author's session runs`));
  assert.match(held.out, /refused if closed now: demo\.1\.author .*is not ready to exit/);
  const forced = e.cbRaw({}, 'close', '--all', '--force');
  assert.equal(forced.status, 2, forced.out);
  assert.match(forced.out, new RegExp(`demo\\.1\\.author \\([^)]*\\): killed with --force without /exit \\(fake-author was typed into at`));
  assert.match(forced.out, new RegExp(`worktree ${worktree}: removed if the session ends`));
  assert.doesNotMatch(forced.out, /refused if closed now/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0, 'nothing closed without --yes');
  e.cb('release', 'demo.1.author');

  // On a terminal it asks; anything but yes closes nothing.
  const onTty = (answer: string) => {
    const cmd = [join(ROOT, 'bin', 'callboard'), 'close', '--all', '--initiative', 'demo'];
    // script(1) gives it a terminal; macOS's needs one of its own, so there expect(1), which macOS ships, does.
    const s = process.platform === 'darwin'
      ? spawnSync('expect', ['-c', `set timeout 60; spawn ${cmd.join(' ')}; expect {\\[y/N\\]} { send "${answer}\\r" }; expect eof; exit [lindex [wait] 3]`], { env: e.env, encoding: 'utf8' })
      : spawnSync('script', ['-qec', cmd.join(' '), '/dev/null'], { input: `${answer}\n`, env: e.env, encoding: 'utf8' });
    return { status: s.status, out: s.stdout + s.stderr };
  };
  const no = onTty('n');
  assert.equal(no.status, 2, no.out);
  assert.match(no.out, /Close these 2 tasks\? \[y\/N\]/);
  assert.match(no.out, /not confirmed; nothing was closed/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0);

  const yes = onTty('y');
  assert.equal(yes.status, 0, yes.out);
  assert.match(yes.out, /demo\.1 closed as converged \(round 1 acknowledged\)/);
  assert.match(yes.out, /demo\.1\.author \([^)]*\): \/exit typed; SessionEnd hook after/);
  assert.match(yes.out, /demo\.2 closed as converged/);
  assert.match(yes.out, /closed 2 tasks/);
  assert.equal(e.sessions().length, 0);
  assert.ok(!existsSync(worktree));
});

test('close --all names the typed hold, not the busy harness, from when the prompt hook arrives', async (t) => {
  const e = setup(t);
  // The author stays busy on the typed prompt until the test ends.
  const prof = e.profile('acme', { author: [{ match: 'are you there', do: [{ gate: 'typed' }] }] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  await e.tickUntil("the author's first turn to end", () => agentDid(prof, 'turn-end', { role: 'author' }) > 0);
  await e.tickUntil('the author idle', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.author' AND state = 'idle'").length === 1);
  const ref = rows<{ adapter_ref: string }>(e, "SELECT adapter_ref FROM participants WHERE id = 'demo.1.author'")[0]!.adapter_ref;
  await waitForScreen(e, ref, 'the author at its prompt', atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');

  // Until the hook that reports the typed prompt arrives, the busy screen is all Callboard can know.
  const hooksHeld = join(prof, 'author.hooks-held');
  writeFileSync(hooksHeld, '');
  typeInto(e, ref, 'are you there?');
  await waitFor('the author busy on the typed prompt', () => agentDid(prof, 'waiting', { role: 'author' }) > 0, { env: e });
  assert.match(e.cbRaw({}, 'close', '--all').out, /not ready to exit \(fake-author: harness shows it is working\)/);

  // Once it has, the hold is the reason, though the harness still works: it outlasts the turn, and the developer must release it.
  rmSync(hooksHeld);
  await e.tickUntil('the typed hold', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.author' AND typed_at IS NOT NULL").length === 1);
  const held = e.cbRaw({}, 'close', '--all');
  assert.match(screen(e, ref), /esc to interrupt/, 'the author is still busy');
  assert.match(held.out, /not ready to exit \(fake-author was typed into at .*callboard release demo\.1\.author\); the close of demo\.1 is refused unless it changes/);
  assert.doesNotMatch(held.out, /harness shows it is working/);
  openGate(prof, 'typed');
});
