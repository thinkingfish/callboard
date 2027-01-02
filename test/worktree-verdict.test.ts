// Which worktrees callboard close may remove: only ones Callboard created
// under <repo>/.callboard-worktrees/, clean, whose commit is pushed or merged:
// in the branch's upstream or origin/<branch>, in a commit Callboard pushed,
// in the task's base, or in the head of the task's PR once it merged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Published, worktreeVerdict } from '../src/close.ts';
import type { ParticipantRow, TaskRow } from '../src/store.ts';
import { fileTempDir } from './helpers.ts';

const dir = fileTempDir();
const repo = join(dir, 'repo');
const remote = join(dir, 'remote.git');
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
mkdirSync(repo);
git(repo, 'init', '-q', '-b', 'main');
git(repo, 'config', 'user.email', 't@example.invalid');
git(repo, 'config', 'user.name', 'T');
git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
git(dir, 'init', '-q', '--bare', remote);
git(repo, 'remote', 'add', 'origin', remote);

const wt = (name: string) => join(repo, '.callboard-worktrees', name);
const task = (branch: string): TaskRow => ({
  id: 't.1', initiative_id: 't', repo, branch, base: 'main', title: '', name: '', origin: '', brief: '', cap: null, derived_from: null,
  created_at: '', closed_at: null, outcome: null, close_reason: null,
  close_started_at: null, close_progress_at: null, close_finished_at: null, template: null, idea: null, held_at: null, queue_place: null, merge_place: null, merge_place_by: null,
  park_requested_at: null, parked_at: null, parked_how: null, park_reason: null, park_by: null, resumed_at: null, skills_off: '[]', plugins_off: '[]',
});
/** Nothing Callboard recorded: no push of its own, no merged PR. */
const none: Published = { pushed: [], merged: null };
const participant = (worktree: string, role: 'author' | 'reviewer', created: number | null): ParticipantRow => ({
  id: `t.1.${role}`, task_id: 't.1', role, harness: 'fake', model: '', permission_mode: '', worktree, agent_name: `fake-${role}`, profile: '',
  context_json: '[]', status: 'ended', adapter: 'tmux', adapter_ref: null, adapter_tag: null, harness_session: null, verified: 0, state: 'exited',
  state_at: null, last_seen_at: null, typed_at: null, typed_hook: null, released_at: null, dev_released_at: null, hold_since: null, worktree_created: created, background_live_at: null,
});

test('a clean worktree whose commit is pushed is removable; an unpushed one is kept', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/a', wt('feat-a-author'), 'main');
  git(wt('feat-a-author'), 'commit', '-q', '--allow-empty', '-m', 'work');
  const p = participant(wt('feat-a-author'), 'author', 1);
  assert.match(worktreeVerdict(task('feat/a'), p, none).why, /^[0-9a-f]{10} is not pushed \(feat\/a has no upstream\) and not merged into main$/);
  git(wt('feat-a-author'), 'push', '-q', '-u', 'origin', 'feat/a');
  assert.deepEqual(worktreeVerdict(task('feat/a'), p, none), { remove: true, why: `clean; ${git(repo, 'rev-parse', 'feat/a').slice(0, 10)} is pushed (origin/feat/a contains it)` });
  // A later local commit is not in the upstream.
  git(wt('feat-a-author'), 'commit', '-q', '--allow-empty', '-m', 'more');
  assert.match(worktreeVerdict(task('feat/a'), p, none).why, /is not pushed \(origin\/feat\/a does not contain it\)/);
});

test('a detached reviewer worktree is judged by its own commit; dirt keeps it', () => {
  git(repo, 'worktree', 'add', '-q', '--detach', wt('feat-a-reviewer'), 'origin/feat/a');
  const p = participant(wt('feat-a-reviewer'), 'reviewer', 1);
  assert.equal(worktreeVerdict(task('feat/a'), p, none).remove, true);
  writeFileSync(join(wt('feat-a-reviewer'), 'untracked.txt'), 'x');
  assert.deepEqual(worktreeVerdict(task('feat/a'), p, none), { remove: false, why: `1 uncommitted or untracked path (git -C ${wt('feat-a-reviewer')} status)` });
});

test('only worktrees Callboard created under .callboard-worktrees/ are candidates', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/b', wt('feat-b-author'), 'main');
  // Merged into main (same commit), clean, but who made it decides.
  assert.equal(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', 1), none).remove, true);
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', 0), none), { remove: false, why: 'it existed before Callboard launched the session' });
  // Not recorded (launched before Callboard kept track): only its own conventional path counts.
  assert.equal(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', null), none).remove, true);
  git(repo, 'worktree', 'add', '-q', '--detach', wt('hand-made'), 'main');
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('hand-made'), 'reviewer', null), none), { remove: false, why: 'not recorded as created by Callboard' });
  // Outside .callboard-worktrees/, and the main checkout.
  const outside = join(dir, 'elsewhere');
  git(repo, 'worktree', 'add', '-q', '--detach', outside, 'main');
  assert.match(worktreeVerdict(task('feat/b'), participant(outside, 'reviewer', 1), none).why, /^not under .*\.callboard-worktrees\/$/);
  assert.match(worktreeVerdict(task('feat/b'), participant(repo, 'author', 1), none).why, /^not under /);
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('gone'), 'author', 1), none), { remove: false, why: 'already gone' });
});

test('a worktree merged upstream is removable while the local base lags behind origin', () => {
  // origin/main moves ahead of the local main, as when the developer has not pulled for days.
  git(repo, 'push', '-q', 'origin', 'main');
  const other = join(dir, 'other');
  git(dir, 'clone', '-q', '-b', 'main', remote, other);
  git(other, 'config', 'user.email', 't@example.invalid');
  git(other, 'config', 'user.name', 'T');
  git(other, 'commit', '-q', '--allow-empty', '-m', 'merged upstream');
  git(other, 'push', '-q', 'origin', 'HEAD:main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/c', wt('feat-c-author'), 'origin/main');
  git(repo, 'branch', '-q', '--unset-upstream', 'feat/c');
  const p = participant(wt('feat-c-author'), 'author', 1);
  const short = git(repo, 'rev-parse', 'origin/main').slice(0, 10);
  assert.notEqual(git(repo, 'rev-parse', 'main').slice(0, 10), short, 'the local main is behind');
  assert.deepEqual(worktreeVerdict(task('feat/c'), p, none), { remove: true, why: `clean; ${short} is merged into origin/main` });
  // Origin's default branch counts too, when the task's base is another branch.
  git(repo, 'remote', 'set-head', 'origin', 'main');
  const onRelease: TaskRow = { ...task('feat/c'), base: 'release' };
  assert.deepEqual(worktreeVerdict(onRelease, p, none), { remove: true, why: `clean; ${short} is merged into origin/main` });
  // A commit in none of them is kept, and the message names every ref checked.
  git(wt('feat-c-author'), 'commit', '-q', '--allow-empty', '-m', 'local only');
  assert.match(worktreeVerdict(task('feat/c'), p, none).why, /^[0-9a-f]{10} is not pushed \(feat\/c has no upstream\) and not merged into main or origin\/main$/);
});

test('a commit pushed without an upstream counts: origin/<branch> holds it, and once that is pruned, Callboard\'s own record of the push', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/d', wt('feat-d-author'), 'main');
  git(wt('feat-d-author'), 'commit', '-q', '--allow-empty', '-m', 'round 1');
  git(wt('feat-d-author'), 'commit', '-q', '--allow-empty', '-m', 'round 3');
  const commit = git(repo, 'rev-parse', 'feat/d');
  const short = commit.slice(0, 10);
  // As Callboard publishes: a push of the commit to the branch's ref on origin, which configures no upstream.
  git(repo, 'push', '-q', 'origin', `${commit}:refs/heads/feat/d`);
  assert.throws(() => git(repo, 'rev-parse', '--abbrev-ref', 'feat/d@{upstream}'), 'no upstream is configured');
  const author = participant(wt('feat-d-author'), 'author', 1);
  // git moved origin/feat/d with the push.
  assert.deepEqual(worktreeVerdict(task('feat/d'), author, none), { remove: true, why: `clean; ${short} is pushed (origin/feat/d contains it)` });
  // The PR merged, GitHub deleted the branch, and a fetch --prune dropped origin/feat/d: only Callboard's record of its push is left.
  git(repo, 'update-ref', '-d', 'refs/remotes/origin/feat/d');
  assert.match(worktreeVerdict(task('feat/d'), author, none).why, /^[0-9a-f]{10} is not pushed \(feat\/d has no upstream\) and not merged into main or origin\/main$/);
  const pushed: Published = { pushed: [commit], merged: null };
  assert.deepEqual(worktreeVerdict(task('feat/d'), author, pushed), { remove: true, why: `clean; ${short} is pushed (Callboard pushed ${short} to feat/d)` });
  // A reviewer's detached worktree at an earlier round is in the commit Callboard pushed.
  git(repo, 'worktree', 'add', '-q', '--detach', wt('feat-d-reviewer'), 'feat/d~1');
  const reviewer = participant(wt('feat-d-reviewer'), 'reviewer', 1);
  assert.deepEqual(worktreeVerdict(task('feat/d'), reviewer, pushed), { remove: true, why: `clean; ${git(repo, 'rev-parse', 'feat/d~1').slice(0, 10)} is pushed (Callboard pushed ${short} to feat/d)` });
  // A commit newer than anything pushed is kept, and the message says Callboard's pushes were checked.
  git(wt('feat-d-author'), 'commit', '-q', '--allow-empty', '-m', 'after the push');
  assert.match(worktreeVerdict(task('feat/d'), author, pushed).why, /^[0-9a-f]{10} is not pushed \(feat\/d has no upstream; no commit Callboard pushed contains it\) and not merged into main or origin\/main$/);
});

test('a task whose PR merged by squash counts its clean worktrees as merged; a newer commit or dirt keeps one', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/e', wt('feat-e-author'), 'main');
  git(wt('feat-e-author'), 'commit', '-q', '--allow-empty', '-m', 'round 1');
  git(wt('feat-e-author'), 'commit', '-q', '--allow-empty', '-m', 'round 3');
  const head = git(repo, 'rev-parse', 'feat/e');
  const short = head.slice(0, 10);
  git(repo, 'worktree', 'add', '-q', '--detach', wt('feat-e-reviewer'), 'feat/e~1');
  // The squash: main gets one new commit, and feat/e's commits are never its ancestors.
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'Do feat/e (#7)');
  const author = participant(wt('feat-e-author'), 'author', 1);
  const reviewer = participant(wt('feat-e-reviewer'), 'reviewer', 1);
  assert.equal(worktreeVerdict(task('feat/e'), author, none).remove, false, 'not an ancestor of main');
  const merged: Published = { pushed: [], merged: { number: 7, head } };
  assert.deepEqual(worktreeVerdict(task('feat/e'), author, merged), { remove: true, why: `clean; ${short} is merged (PR #7 merged ${short}, which contains it)` });
  assert.deepEqual(worktreeVerdict(task('feat/e'), reviewer, merged), { remove: true, why: `clean; ${git(repo, 'rev-parse', 'feat/e~1').slice(0, 10)} is merged (PR #7 merged ${short}, which contains it)` });
  // A commit after the merged head is kept; so is a dirty worktree.
  git(wt('feat-e-author'), 'commit', '-q', '--allow-empty', '-m', 'after the merge');
  assert.match(worktreeVerdict(task('feat/e'), author, merged).why, new RegExp(`^[0-9a-f]{10} is not pushed \\(feat/e has no upstream\\) and not merged into main or origin/main, nor into ${short}, the head PR #7 merged$`));
  writeFileSync(join(wt('feat-e-reviewer'), 'notes.txt'), 'x');
  assert.deepEqual(worktreeVerdict(task('feat/e'), reviewer, merged), { remove: false, why: `1 uncommitted or untracked path (git -C ${wt('feat-e-reviewer')} status)` });
});
