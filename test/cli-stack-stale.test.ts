// What this repository says of a merge that GitHub does not: a copy of the
// base from elsewhere, which a failed fetch leaves in place, and a PR merged
// into another branch than its task's base (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exec, onTwo, promptsOf, runOnTwo, stack, type Stack } from './stack.ts';
import { rows } from './helpers.ts';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
const standsOn = (s: Stack) => rows<{ on_task: string | null }>(s.e, "SELECT on_task FROM stack_moves WHERE task_id = 'demo.2' ORDER BY id DESC LIMIT 1")[0]?.on_task;
/** origin/main is as another repository had it, and origin answers no fetch. */
const stale = (s: Stack) => {
  s.e.git('update-ref', 'refs/remotes/origin/main', 'feat/demo');
  s.fetches(false);
};

test('with drafts off, a merge that only an old copy of the base shows moves nothing, and publishes nothing', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const q = b.askPrBody().id;
  stale(s);
  s.e.cb('answer', `Q${q}`, '--approve');
  ticks(s);
  assert.equal(standsOn(s), 'demo.1');
  assert.equal(s.there('feat/two'), null);
  s.fetches(true);
  ticks(s);
  assert.equal(standsOn(s), 'demo.1');
  assert.equal(s.there('feat/two'), null);
  // Once demo.1 is published, demo.2 goes too.
  s.e.cb('answer', `Q${a.askPrBody().id}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
});

test('a task that started from an old copy of the base publishes no work of the one it depends on', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  stale(s);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.match(s.e.cb('log', 'demo.2'), /feat\/two is not published yet: GitHub does not have what it builds on/);
  s.fetches(true);
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.equal(standsOn(s), 'demo.1');
});

test('a task whose link is cleared while origin answers no fetch is not taken to stand on the base', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const q = b.askPrBody().id;
  stale(s);
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  s.e.cb('answer', `Q${q}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.equal(standsOn(s), 'demo.1');
  s.fetches(true);
  ticks(s);
  assert.equal(standsOn(s), null);
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 1);
  assert.equal(s.there('feat/two'), null);
});

const closed = (s: Stack) => rows<{ closed_at: string | null }>(s.e, "SELECT closed_at FROM tasks WHERE id = 'demo.1'")[0]!.closed_at;
/** GitHub merged demo.1's PR into release, and main is as it was. */
const mergedElsewhere = (s: Stack) => s.gh.set(7, { state: 'MERGED', baseRefName: 'release', mergedAt: new Date().toISOString(), mergeCommit: { oid: s.there('feat/demo') }, headRefOid: s.there('feat/demo') });

test('a task whose PR was merged into another branch than its base lets nothing that waits for it start', (t) => {
  const s = stack(t, 2);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  mergedElsewhere(s);
  ticks(s);
  assert.match(s.e.cb('status', 'demo.2'), /waits for demo\.1's work to reach main/);
  assert.ok(!s.ready().includes('demo.2'));
  assert.match(s.e.cb('attention'), /\[stack\][\s\S]*PR #7 of demo\.1 was merged into release, and not into main[\s\S]*demo\.2 waits[\s\S]*callboard task after demo\.2 --clear demo\.1/);
  // Without anyone above, it closes as any merged task does.
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  ticks(s);
  assert.doesNotMatch(s.e.cb('attention'), /was merged into release/);
});

test('once that work is in the base after all, what waits for it starts and the task closes, with the link as it was', (t) => {
  const s = stack(t, 2);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  // Nothing but that merge keeps it from closing.
  s.e.cb('ack', 'demo.1');
  mergedElsewhere(s);
  ticks(s);
  // As the item advises: a merge commit of its branch in main. This repository has it before GitHub does.
  const merged = s.e.git('commit-tree', '-p', 'main', '-p', 'feat/demo', '-m', 'Merge feat/demo', 'feat/demo^{tree}');
  s.e.git('update-ref', 'refs/remotes/origin/main', merged);
  s.fetches(false);
  ticks(s);
  assert.match(s.e.cb('attention'), /was merged into release/);
  assert.match(s.e.cb('log', 'demo.1'), /its work is not known to be in main yet; Callboard could not fetch origin/);
  assert.equal(closed(s), null);
  assert.ok(!s.ready().includes('demo.2'));
  // GitHub has another main: the fetch puts that right.
  s.fetches(true);
  ticks(s);
  assert.match(s.e.cb('attention'), /was merged into release/);
  assert.equal(closed(s), null);
  assert.ok(!s.ready().includes('demo.2'));
  s.e.git('push', '-q', s.gh.remote, `${merged}:refs/heads/main`);
  s.e.git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  ticks(s);
  assert.ok(s.ready().includes('demo.2'));
  assert.doesNotMatch(s.e.cb('attention'), /\[stack\]/);
  assert.notEqual(closed(s), null);
  assert.equal(rows(s.e, "SELECT 1 FROM task_after WHERE task_id = 'demo.2' AND after = 'demo.1'").length, 1);
});

test('the same for a solo task that another waits for', (t) => {
  const s = stack(t, 2);
  s.e.cb('plan', 'demo.1', '--template', 'solo');
  const work = s.e.git('commit-tree', '-p', 'main', '-m', 'Solo work', 'main^{tree}');
  s.e.git('branch', 'feat/demo', work);
  s.e.git('push', '-q', s.gh.remote, 'feat/demo');
  exec(s.e, `INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by) VALUES ('demo.1', 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, '2026-01-01T00:00:00.000Z', 'demo.1');
    INSERT INTO reports (task_id, by_participant, text, at) VALUES ('demo.1', 'demo.1.worker', 'Result: done.', '2026-01-01T00:00:00.000Z')`);
  s.gh.pr(7, { state: 'OPEN', head: work });
  s.gh.set(7, { headRefName: 'feat/demo' });
  mergedElsewhere(s);
  ticks(s);
  assert.match(s.e.cb('attention'), /was merged into release/);
  s.e.git('push', '-q', s.gh.remote, `${work}:refs/heads/main`);
  s.e.git('fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  ticks(s);
  assert.doesNotMatch(s.e.cb('attention'), /was merged into release/);
  assert.ok(s.ready().includes('demo.2'));
});

onTwo('while that is not confirmed, a task on its own base that depends on it is not to be merged either', (s) => {
  // As one in another repository, or one linked while it ran: it builds on nothing, and only the link holds its PR.
  exec(s.e, "INSERT INTO stack_moves (task_id, on_task, target, at, settled_at) VALUES ('demo.2', NULL, '" + s.e.git('rev-parse', 'main') + "', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')");
  s.gh.set(8, { baseRefName: 'main' });
  mergedElsewhere(s);
  const merged = s.e.git('commit-tree', '-p', 'main', '-p', 'feat/demo', '-m', 'Merge feat/demo', 'feat/demo^{tree}');
  s.e.git('update-ref', 'refs/remotes/origin/main', merged);
  s.fetches(false);
  ticks(s);
  assert.equal(standsOn(s), null);
  assert.match(s.e.cb('status', 'demo.2'), /Not to merge yet: it waits for demo\.1, below it/);
  s.e.git('push', '-q', s.gh.remote, `${merged}:refs/heads/main`);
  s.fetches(true);
  ticks(s);
  assert.doesNotMatch(s.e.cb('status', 'demo.2'), /it waits for demo\.1/);
});

onTwo('with its branch gone, work that only the local base holds is not taken to be on GitHub', (s) => {
  mergedElsewhere(s);
  s.e.git('merge', '-q', '--no-ff', '--no-edit', 'feat/demo');
  s.e.git('worktree', 'remove', '--force', s.a.worktree);
  s.e.git('branch', '-qD', 'feat/demo');
  ticks(s);
  assert.equal(standsOn(s), 'demo.1');
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
});

onTwo('a PR merged into another branch than its base does not move the one that builds on it', (s) => {
  mergedElsewhere(s);
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  assert.match(s.e.cb('status', 'demo.2'), /Not to merge yet/);
  assert.equal(standsOn(s), 'demo.1');
});

runOnTwo();
