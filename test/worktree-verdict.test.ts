// Which worktrees callboard close may remove: only ones Callboard created
// under <repo>/.callboard-worktrees/, clean, whose commit is pushed or merged.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { worktreeVerdict } from '../src/close.ts';
import type { ParticipantRow, TaskRow } from '../src/store.ts';
import { testRoot } from './helpers.ts';

const dir = mkdtempSync(join(testRoot(), 'cb-test-'));
after(() => rmSync(dir, { recursive: true, force: true }));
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
  close_started_at: null, close_progress_at: null, close_finished_at: null, template: null, idea: null, held_at: null,
  park_requested_at: null, parked_at: null, parked_how: null, park_reason: null, park_by: null, resumed_at: null,
});
const participant = (worktree: string, role: 'author' | 'reviewer', created: number | null): ParticipantRow => ({
  id: `t.1.${role}`, task_id: 't.1', role, harness: 'fake', model: '', permission_mode: '', worktree, agent_name: `fake-${role}`, profile: '',
  context_json: '[]', status: 'ended', adapter: 'tmux', adapter_ref: null, adapter_tag: null, harness_session: null, verified: 0, state: 'exited',
  state_at: null, last_seen_at: null, typed_at: null, typed_hook: null, released_at: null, hold_since: null, worktree_created: created,
});

test('a clean worktree whose commit is pushed is removable; an unpushed one is kept', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/a', wt('feat-a-author'), 'main');
  git(wt('feat-a-author'), 'commit', '-q', '--allow-empty', '-m', 'work');
  const p = participant(wt('feat-a-author'), 'author', 1);
  assert.match(worktreeVerdict(task('feat/a'), p).why, /^[0-9a-f]{10} is not pushed \(feat\/a has no upstream\) and not merged into main$/);
  git(wt('feat-a-author'), 'push', '-q', '-u', 'origin', 'feat/a');
  assert.deepEqual(worktreeVerdict(task('feat/a'), p), { remove: true, why: `clean; ${git(repo, 'rev-parse', 'feat/a').slice(0, 10)} is pushed (origin/feat/a contains it)` });
  // A later local commit is not in the upstream.
  git(wt('feat-a-author'), 'commit', '-q', '--allow-empty', '-m', 'more');
  assert.match(worktreeVerdict(task('feat/a'), p).why, /is not pushed \(origin\/feat\/a does not contain it\)/);
});

test('a detached reviewer worktree is judged by its own commit; dirt keeps it', () => {
  git(repo, 'worktree', 'add', '-q', '--detach', wt('feat-a-reviewer'), 'origin/feat/a');
  const p = participant(wt('feat-a-reviewer'), 'reviewer', 1);
  assert.equal(worktreeVerdict(task('feat/a'), p).remove, true);
  writeFileSync(join(wt('feat-a-reviewer'), 'untracked.txt'), 'x');
  assert.deepEqual(worktreeVerdict(task('feat/a'), p), { remove: false, why: `1 uncommitted or untracked path (git -C ${wt('feat-a-reviewer')} status)` });
});

test('only worktrees Callboard created under .callboard-worktrees/ are candidates', () => {
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/b', wt('feat-b-author'), 'main');
  // Merged into main (same commit), clean, but who made it decides.
  assert.equal(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', 1)).remove, true);
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', 0)), { remove: false, why: 'it existed before Callboard launched the session' });
  // Not recorded (launched before Callboard kept track): only its own conventional path counts.
  assert.equal(worktreeVerdict(task('feat/b'), participant(wt('feat-b-author'), 'author', null)).remove, true);
  git(repo, 'worktree', 'add', '-q', '--detach', wt('hand-made'), 'main');
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('hand-made'), 'reviewer', null)), { remove: false, why: 'not recorded as created by Callboard' });
  // Outside .callboard-worktrees/, and the main checkout.
  const outside = join(dir, 'elsewhere');
  git(repo, 'worktree', 'add', '-q', '--detach', outside, 'main');
  assert.match(worktreeVerdict(task('feat/b'), participant(outside, 'reviewer', 1)).why, /^not under .*\.callboard-worktrees\/$/);
  assert.match(worktreeVerdict(task('feat/b'), participant(repo, 'author', 1)).why, /^not under /);
  assert.deepEqual(worktreeVerdict(task('feat/b'), participant(wt('gone'), 'author', 1)), { remove: false, why: 'already gone' });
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
  assert.deepEqual(worktreeVerdict(task('feat/c'), p), { remove: true, why: `clean; ${short} is merged into origin/main` });
  // Origin's default branch counts too, when the task's base is another branch.
  git(repo, 'remote', 'set-head', 'origin', 'main');
  const onRelease: TaskRow = { ...task('feat/c'), base: 'release' };
  assert.deepEqual(worktreeVerdict(onRelease, p), { remove: true, why: `clean; ${short} is merged into origin/main` });
  // A commit in none of them is kept, and the message names every ref checked.
  git(wt('feat-c-author'), 'commit', '-q', '--allow-empty', '-m', 'local only');
  assert.match(worktreeVerdict(task('feat/c'), p).why, /^[0-9a-f]{10} is not pushed \(feat\/c has no upstream\) and not merged into main or origin\/main$/);
});
