// Closing a task whose PR merged, with no session: the task converges
// seeded (seededConverged), with fake gh and a bare origin, and Callboard
// pushes it and opens its PR on the developer's approval. Its sessions are
// recorded as ended, as when they exited. Close removes the clean worktrees
// of a branch Callboard pushed, though Callboard's push set no upstream and
// the PR merged by squash, and keeps one with an unpushed commit or dirt.
// Once the developer acknowledged the task and its PR merged, the watcher
// closes it; until then the [merged] item says what the close waits on. A
// docs task's read (docs helped) is never one of those waits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { basicInitiative, fakeGh, rows, seededConverged, setup, type Env, type FakeGh } from './helpers.ts';

interface World { task: string; gh: FakeGh; commit: string; author: string; reviewer: string }

/**
 * demo.1 converged at round 1, its PR body approved, pushed by Callboard,
 * and PR #7 opened; the reviewer's detached worktree at the converged
 * commit; and both sessions ended.
 */
async function published(e: Env): Promise<World> {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  const [qn] = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'");
  e.cb('answer', `Q${qn!.id}`, '--approve');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length === 1);
  const commit = e.git('rev-parse', 'feat/demo');
  assert.equal(rows(e, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done' AND commit_sha = ?", commit).length, 1, 'Callboard pushed the converged commit');
  assert.throws(() => e.git('rev-parse', '--abbrev-ref', 'feat/demo@{upstream}'), 'with no upstream');
  const reviewer = rows<{ worktree: string }>(e, 'SELECT worktree FROM participants WHERE id = ?', `${task}.reviewer`)[0]!.worktree;
  e.git('worktree', 'add', '-q', '--detach', reviewer, commit);
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, role] of [[1, 'author'], [2, 'reviewer']] as const) {
    db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', ?, '2026-12-01T10:00:00.000Z')").run(n, `${task}.${role}`, `gone-${role}`);
    db.prepare("UPDATE participants SET status = 'ended', state = 'exited' WHERE id = ?").run(`${task}.${role}`);
  }
  db.close();
  return { task, gh, commit, author: s.worktree, reviewer };
}

/** PR #7 merged by squash: GitHub deleted its branch, and a fetch with --prune dropped origin/feat/demo. */
async function squashMerged(e: Env, w: World): Promise<void> {
  w.gh.pr(7, { state: 'MERGED', head: w.commit, mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  e.git('update-ref', '-d', 'refs/remotes/origin/feat/demo');
  await e.tickUntil('the merge seen', () => rows(e, "SELECT 1 FROM prs WHERE state = 'MERGED'").length === 1);
}

const closedAt = (e: Env, task: string) => rows<{ closed_at: string | null }>(e, 'SELECT closed_at FROM tasks WHERE id = ?', task)[0]!.closed_at;
const mergedItem = (e: Env) => /\[merged\][^\n]*\n((?: {3}[^\n]*\n?)*)/.exec(e.cb('attention'))?.[1]?.replace(/\n\s+/g, ' ').trim() ?? '';

test('close removes the clean worktrees of a branch Callboard pushed and its PR squash-merged, and keeps one with an unpushed commit or dirt', async (t) => {
  const e = setup(t);
  const w = await published(e);
  await squashMerged(e, w);
  const short = w.commit.slice(0, 10);
  // The author committed after the push; the reviewer left notes.
  writeFileSync(join(w.author, 'later.md'), 'later\n');
  execFileSync('git', ['add', 'later.md'], { cwd: w.author });
  execFileSync('git', ['commit', '-qm', 'after the push'], { cwd: w.author });
  writeFileSync(join(w.reviewer, 'notes.txt'), 'notes\n');
  let out = e.cb('close', w.task);
  assert.match(out, new RegExp(`worktree ${w.author}: kept; [0-9a-f]{10} is not pushed \\(feat/demo has no upstream; no commit Callboard pushed contains it\\) and not merged into main, nor into ${short}, the head PR #7 merged`));
  assert.match(out, new RegExp(`worktree ${w.reviewer}: kept; 1 uncommitted or untracked path`));
  assert.ok(existsSync(w.author) && existsSync(w.reviewer));

  // Back at the commit Callboard pushed and the PR merged, and clean: closing again removes both.
  execFileSync('git', ['reset', '-q', '--hard', w.commit], { cwd: w.author });
  execFileSync('git', ['clean', '-qfd'], { cwd: w.reviewer });
  out = e.cb('close', w.task);
  for (const wt of [w.author, w.reviewer]) {
    assert.match(out, new RegExp(`worktree ${wt}: removed \\(clean; ${short} is pushed \\(Callboard pushed ${short} to feat/demo\\)\\)`));
    assert.ok(!existsSync(wt));
  }
});

test('a task acknowledged before its PR merged closes on the watcher\'s pass, its clean worktrees removed', async (t) => {
  const e = setup(t);
  const w = await published(e);
  e.cb('ack', w.task);
  e.cb('tick');
  assert.equal(closedAt(e, w.task), null, 'open while its PR is open');
  await squashMerged(e, w);
  e.cb('tick');
  assert.notEqual(closedAt(e, w.task), null, 'closed on the pass that saw the merge, or the next');
  const [row] = rows<{ outcome: string; close_reason: string }>(e, 'SELECT outcome, close_reason FROM tasks WHERE id = ?', w.task);
  assert.deepEqual({ ...row }, { outcome: 'converged', close_reason: 'closed by Callboard: PR #7 merged, and nothing else waited on the close' });
  assert.ok(!existsSync(w.author) && !existsSync(w.reviewer), 'both clean worktrees removed');
  assert.match(e.cb('log', w.task), /worktree-removed/);
  assert.doesNotMatch(e.cb('attention'), /\[merged\]/);
});

test('until the developer acknowledges it, a merged task stays open, and its [merged] item names only that wait', async (t) => {
  const e = setup(t);
  const w = await published(e);
  await squashMerged(e, w);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(closedAt(e, w.task), null);
  const item = mergedItem(e);
  assert.match(item, /Callboard closes demo\.1 once nothing waits on its close: it waits on your acknowledgment of round 1 \(callboard ack demo\.1\)\./);
  assert.doesNotMatch(item, /docs|read|session/, 'no gate that is met');
  assert.match(item, /→ callboard ack demo\.1; Callboard then closes it, or close it now: callboard close demo\.1/);
  e.cb('ack', w.task);
  e.cb('tick');
  assert.notEqual(closedAt(e, w.task), null, 'closed on the next pass');
});

test('a merged docs task closes under a delegate with no docs helped read', async (t) => {
  const e = setup(t);
  const w = await published(e);
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  // A docs template with no skills to check, so nothing but a read could hold the convergence's follow-up.
  db.prepare("INSERT INTO settings (key, value) VALUES ('template:plaindocs', ?)").run(JSON.stringify({ author: { harness: 'fake', model: '', permission: '' }, reviewer: { harness: 'fake', model: '', permission: '' }, docs: true }));
  db.prepare("UPDATE tasks SET template = 'plaindocs' WHERE id = ?").run(w.task);
  db.close();
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('ack', w.task, '--as', 'lead');
  await squashMerged(e, w);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.notEqual(closedAt(e, w.task), null, 'closed with no read of the docs');
  assert.equal(rows(e, 'SELECT 1 FROM docs_reads WHERE task_id = ?', w.task).length, 0, 'no docs helped read was recorded');
});

test('with delivery off, a merged, acknowledged task is left for the developer to close, and its item says so', async (t) => {
  const e = setup(t);
  const w = await published(e);
  e.cb('ack', w.task);
  e.cb('delivery', 'off', 'demo');
  await squashMerged(e, w);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(closedAt(e, w.task), null);
  assert.match(mergedItem(e), /Delivery is off in demo, so Callboard leaves its close to you\. .*→ callboard close demo\.1/);
});

test('a task reopened after its PR merged stays open: the watcher leaves its close to the developer, and its item says so (I366)', async (t) => {
  const e = setup(t);
  const w = await published(e);
  e.cb('ack', w.task);
  await squashMerged(e, w);
  if (!closedAt(e, w.task)) e.cb('tick');
  assert.notEqual(closedAt(e, w.task), null);
  e.cb('reopen', w.task);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(closedAt(e, w.task), null, 'open until the developer closes it');
  assert.match(mergedItem(e), /You reopened demo\.1 after its PR merged, so Callboard leaves its close to you\. .*→ callboard close demo\.1/);
  e.cb('close', w.task);
  assert.notEqual(closedAt(e, w.task), null);
});

test('a reopen in the second its PR merged counts as after it: GitHub gives whole seconds (I366)', async (t) => {
  const e = setup(t);
  const w = await published(e);
  e.cb('ack', w.task);
  await squashMerged(e, w);
  if (!closedAt(e, w.task)) e.cb('tick');
  e.cb('reopen', w.task);
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE prs SET merged_at = '2026-12-01T12:00:00Z' WHERE task_id = ?").run(w.task);
  const reopened = db.prepare("UPDATE events SET at = ? WHERE task_id = ? AND kind = 'reopen'");
  reopened.run('2026-12-01T12:00:00.999Z', w.task);
  assert.match(mergedItem(e), /You reopened demo\.1 after its PR merged/);
  e.cb('tick');
  assert.equal(closedAt(e, w.task), null, 'open until the developer closes it');
  // One from before the merge does not hold the close.
  reopened.run('2026-12-01T11:59:59.999Z', w.task);
  db.close();
  e.cb('tick');
  assert.notEqual(closedAt(e, w.task), null);
});

test('with the close left to the developer, the [merged] item names an open question that would refuse it (I366)', async (t) => {
  const e = setup(t);
  const w = await published(e);
  e.cb('ack', w.task);
  e.cb('delivery', 'off', 'demo');
  await squashMerged(e, w);
  e.cb('ask', '--task', w.task, '--as', 'fake-author', 'Which release?');
  e.cb('tick');
  const [qn] = rows<{ id: number }>(e, "SELECT id FROM questions WHERE status = 'open'");
  assert.match(e.cbRaw({}, 'close', w.task).out, new RegExp(`Q${qn!.id}`), 'the close is refused');
  assert.match(mergedItem(e), new RegExp(`It is refused until your answer to Q${qn!.id}.*→ callboard answer Q${qn!.id} .*; then: callboard close demo\\.1`));
});
