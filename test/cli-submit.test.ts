// A submitted revision is resolved in the sender's checkout, and a commit that
// cannot be the work under review is refused. HEAD from an author's worktree
// is in test/e2e-submit.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, seededPair, setup, type Env } from './helpers.ts';
import { baseRefFor } from '../src/privacy.ts';

interface S { revision: string; commit_sha: string; warning: string | null }
const subs = (e: Env) => rows<S>(e, 'SELECT revision, commit_sha, warning FROM submissions ORDER BY id').map((r) => ({ ...r }));
const rejected = (e: Env) => rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);

test('a submission is refused outside the task repository and for a commit already on the base', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  const base = e.git('rev-parse', 'main');
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const tip = e.git('rev-parse', 'HEAD');
  e.git('checkout', '-q', 'main');
  e.git('commit', '-q', '--allow-empty', '-m', 'main moves on');

  // Signal time: a revision that does not resolve, or no repository at all.
  const nowhere = join(e.dir, 'nowhere');
  mkdirSync(nowhere);
  assert.match(e.cbAt(nowhere, 'submit', '--task', task, '--revision', 'HEAD').out, /is not inside a git repository/);
  assert.match(e.cbRaw({}, 'submit', '--task', task, '--revision', 'no-such-ref').out, /revision "no-such-ref" does not resolve to a commit in /);

  // Another repository: the commit is real there, but it is not this task's.
  const other = join(e.dir, 'other');
  mkdirSync(other);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: other, encoding: 'utf8', stdio: 'pipe' }).trim();
  g('init', '-q', '-b', 'main');
  g('-c', 'user.email=t@example.invalid', '-c', 'user.name=T', 'commit', '-q', '--allow-empty', '-m', 'x');
  assert.equal(e.cbAt(other, 'submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author').status, 0);
  // A base commit given by SHA, and a later commit on main.
  e.cb('submit', '--task', task, '--revision', base, '--as', 'claude-author');
  e.cb('submit', '--task', task, '--revision', 'main', '--as', 'claude-author');
  e.cb('tick');
  const [elsewhere, isBase, onMain] = rejected(e);
  assert.match(elsewhere!, new RegExp(`came from ${other}, which is not a checkout of ${e.repo}`));
  assert.equal(isBase, `submit for ${task}: ${base.slice(0, 7)} is the base of feat/demo; did you mean the branch tip ${tip.slice(0, 7)}?`);
  assert.match(onMain!, new RegExp(`\\("main"\\) is on main and holds none of feat/demo's changes; did you mean the branch tip ${tip.slice(0, 7)}\\?`));
  assert.equal(subs(e).length, 0);
});

test('a commit off the task branch is accepted and listed in attention until the next submission', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const tip = e.git('rev-parse', 'HEAD');
  e.git('checkout', '-qb', 'side');
  e.git('commit', '-q', '--allow-empty', '-m', 'side work');
  const side = e.git('rev-parse', 'HEAD');

  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  assert.deepEqual(subs(e), [{ revision: 'HEAD', commit_sha: side, warning: `${side.slice(0, 7)} is not on feat/demo (tip ${tip.slice(0, 7)})` }]);
  assert.match(e.cb('attention'), new RegExp(`\\[submission-warning\\][\\s\\S]*S1 \\(HEAD, commit ${side.slice(0, 10)}\\): ${side.slice(0, 7)} is not on feat/demo`));

  e.cb('submit', '--task', task, '--revision', 'feat/demo', '--as', 'claude-author');
  e.cb('tick');
  assert.equal(subs(e)[1]!.warning, null);
  assert.doesNotMatch(e.cb('attention'), /submission-warning/);
});

test('a branch already merged into its base can still be submitted, with a note', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const tip = e.git('rev-parse', 'HEAD');
  e.git('checkout', '-q', 'main');
  e.git('merge', '-q', '--no-ff', '-m', 'merge', 'feat/demo');

  e.cb('submit', '--task', task, '--revision', 'feat/demo', '--as', 'claude-author');
  e.cb('tick');
  assert.deepEqual(rejected(e), []);
  assert.deepEqual(subs(e), [{ revision: 'feat/demo', commit_sha: tip, warning: `${tip.slice(0, 7)} is already on main; feat/demo has no commits beyond main` }]);
});

test('a submission counts the rounds signed when the author sent it, not when Callboard reads it', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const note = (...a: string[]) => e.git('review-note', '--branch', 'feat/demo', ...a);
  const before = () => rows<{ rounds_before: number }>(e, 'SELECT rounds_before FROM submissions ORDER BY id').map((r) => r.rounds_before);

  // No thread yet: nothing came before the first submission.
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. fix it');
  e.cb('tick');
  assert.deepEqual(before(), [0]);

  // Round 2 is the author's reply, then the submission; the reviewer's round 3 lands before the pass reads it.
  note('--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Looks good');
  e.cb('tick');
  assert.deepEqual(before(), [0, 2]);
  assert.match(e.cb('log', task), /S2: HEAD \([0-9a-f]{10}\) with 0 input\(s\); submitted before round 3, signed before this pass read it/);
});

test('a round abandoned under its claim counts at neither submit nor ingest, so a round signed between them stays after the submission', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const note = (...a: string[]) => e.git('review-note', '--branch', 'feat/demo', ...a);
  const before = () => rows<{ rounds_before: number }>(e, 'SELECT rounds_before FROM submissions ORDER BY id').map((r) => r.rounds_before);
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. fix it');

  // Round 2's writer died after the header's first line, holding its claim.
  const dir = join(e.repo, '.git', 'review-feedback', 'threads', 'feat-demo');
  const short = String(e.git('rev-parse', '--short', 'HEAD')).trim();
  writeFileSync(join(dir, '.claim-002'), '');
  writeFileSync(join(dir, `002-claude-author-${short}.md`), '---\nround:       2\n');

  // The author submits after round 1; the reviewer's round 3 lands before the pass reads the submission.
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  note('--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Looks good');
  e.cb('tick');
  assert.deepEqual(before(), [1], 'one published round before the submission, at submit and at ingest');
  assert.match(e.cb('log', task), /S1: HEAD \([0-9a-f]{10}\) with 0 input\(s\); submitted before round 3, signed before this pass read it/);
});

test('an unreadable thread on another branch leaves the submission\'s count; its own unreadable thread refuses it', { skip: process.getuid?.() === 0 && 'root reads any file' }, (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const note = (branch: string, ...a: string[]) => e.git('review-note', '--branch', branch, ...a);
  const before = () => rows<{ rounds_before: number }>(e, 'SELECT rounds_before FROM submissions ORDER BY id').map((r) => r.rounds_before);
  note('feat/demo', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. fix it');
  note('main', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Another thread');
  const threads = join(e.repo, '.git', 'review-feedback', 'threads');
  const unreadable = (slug: string) => join(threads, slug, readdirSync(join(threads, slug))[0]!);

  // Another branch's round cannot be read; the reviewer's round 2 lands between submit and the pass.
  chmodSync(unreadable('main'), 0o000);
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  chmodSync(unreadable('main'), 0o644);
  note('feat/demo', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Looks good');
  e.cb('tick');
  assert.deepEqual(before(), [1], 'the submission stays before round 2');

  // Its own thread cannot be read when it is sent: where it falls is unknown, so it is refused, to be sent again.
  e.git('commit', '-q', '--allow-empty', '-m', 'more work');
  const own = unreadable('feat-demo');
  chmodSync(own, 0o000);
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  chmodSync(own, 0o644);
  e.cb('tick');
  assert.deepEqual(before(), [1]);
  assert.match(rejected(e).at(-1)!, /the review thread on feat\/demo could not be read when it was sent, so Callboard cannot tell which rounds came before it; submit it again/);

  // The store's threads cannot be listed at all: submit says so and sends nothing, rather than leave the count to ingest.
  const store = join(e.repo, '.git', 'review-feedback', 'threads');
  chmodSync(store, 0o111);
  let r: { status: number | null; out: string };
  try {
    r = e.cbRaw({}, 'submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  } finally {
    chmodSync(store, 0o755);
  }
  assert.notEqual(r.status, 0);
  assert.match(r.out, /cannot count the review rounds before this submission: .*EACCES.*; fix that, then submit again/);
  note('feat/demo', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Still good');
  e.cb('tick');
  assert.deepEqual(before(), [1], 'nothing was submitted');
});

test('a branch named like an Object.prototype member gets its own round count', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'constructor', '--title', 'On constructor', '--brief', 'Write it.');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', '__proto__', '--title', 'On __proto__', '--brief', 'Write it.');
  const before = () => rows<{ task_id: string; rounds_before: number }>(e, 'SELECT task_id, rounds_before FROM submissions ORDER BY id').map((r) => [r.task_id, r.rounds_before]);
  e.git('checkout', '-qb', 'constructor');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  e.git('checkout', '-qb', '__proto__');
  e.git('commit', '-q', '--allow-empty', '-m', 'more work');
  e.git('review-note', '--branch', '__proto__', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n\n1. fix it');
  e.git('review-note', '--branch', '__proto__', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');

  // No thread on constructor: the list's inherited constructor is not a count.
  e.cb('submit', '--task', 'demo.2', '--revision', 'constructor');
  e.cb('submit', '--task', 'demo.3', '--revision', '__proto__');
  e.cb('tick');
  assert.deepEqual(rejected(e), []);
  assert.deepEqual(before(), [['demo.2', 0], ['demo.3', 2]]);
});

test('with the local base behind origin\'s, a commit of origin\'s base is refused as the base, and a branch merged on origin keeps its note (review round 1, finding 3)', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  // origin's main is a commit ahead of the local main, which stays behind; the branch starts from origin's, as a start makes it.
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  e.git('commit', '-q', '--allow-empty', '-m', 'merged on origin');
  e.git('push', '-q', 'origin', 'main');
  e.git('fetch', '-q', 'origin');
  e.git('reset', '-q', '--hard', 'HEAD~1');
  const fork = e.git('rev-parse', 'origin/main');
  e.git('checkout', '-qb', 'feat/demo', 'origin/main');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const tip = e.git('rev-parse', 'HEAD');
  e.git('checkout', '-q', 'main');
  e.cb('submit', '--task', task, '--revision', fork, '--as', 'claude-author');
  e.cb('tick');
  assert.deepEqual(rejected(e), [`submit for ${task}: ${fork.slice(0, 7)} is the base of feat/demo; did you mean the branch tip ${tip.slice(0, 7)}?`]);
  assert.equal(subs(e).length, 0);

  // The branch merged on origin, which the local main has not seen: submitted, with the note.
  const merged = join(e.dir, 'merged');
  execFileSync('git', ['clone', '-q', origin, merged], { stdio: 'ignore' });
  execFileSync('git', ['fetch', '-q', e.repo, 'feat/demo'], { cwd: merged, stdio: 'ignore' });
  execFileSync('git', ['merge', '-q', '--ff-only', 'FETCH_HEAD'], { cwd: merged, stdio: 'ignore' });
  execFileSync('git', ['push', '-q', 'origin', 'main'], { cwd: merged, stdio: 'ignore' });
  e.git('fetch', '-q', 'origin');
  e.cb('submit', '--task', task, '--revision', 'feat/demo', '--as', 'claude-author');
  e.cb('tick');
  assert.deepEqual(subs(e), [{ revision: 'feat/demo', commit_sha: tip, warning: `${tip.slice(0, 7)} is already on origin/main; feat/demo has no commits beyond origin/main` }]);
});

test('a local base that diverges after the branch started from origin\'s does not switch the base back: submit refuses origin\'s base commit, and the review measures from origin\'s (review round 3, finding 2)', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  // origin's main is ahead of the local main; the branch starts from origin's, as a start makes it.
  const origin = join(e.dir, 'origin.git');
  execFileSync('git', ['clone', '-q', '--bare', e.repo, origin], { stdio: 'ignore' });
  e.git('remote', 'add', 'origin', origin);
  e.git('commit', '-q', '--allow-empty', '-m', 'merged on origin');
  e.git('push', '-q', 'origin', 'main');
  e.git('fetch', '-q', 'origin');
  e.git('reset', '-q', '--hard', 'HEAD~1');
  const fork = e.git('rev-parse', 'origin/main');
  e.git('checkout', '-qb', 'feat/demo', 'origin/main');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  const tip = e.git('rev-parse', 'HEAD');
  // Then the local main gets a commit of its own: it no longer is an ancestor of origin's.
  e.git('checkout', '-q', 'main');
  e.git('commit', '-q', '--allow-empty', '-m', 'local only');
  assert.equal(baseRefFor(e.repo, 'main', tip), 'origin/main', 'the branch forked from origin\'s main');
  assert.equal(baseRefFor(e.repo, 'main', 'main'), 'main', 'the local main\'s own commit forks from the local main');
  e.cb('submit', '--task', task, '--revision', fork, '--as', 'claude-author');
  e.cb('tick');
  assert.deepEqual(rejected(e), [`submit for ${task}: ${fork.slice(0, 7)} is the base of feat/demo; did you mean the branch tip ${tip.slice(0, 7)}?`]);
  assert.equal(subs(e).length, 0);
});

test('handoff list shows what triggered each handoff, as handoff show does (I161)', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('draft.md', 'draft\n');
  s.submit();
  e.cb('tick');
  const [h] = rows<{ id: number; trigger_key: string }>(e, 'SELECT id, trigger_key FROM handoffs');
  assert.ok(e.cb('handoff', 'show', `H${h!.id}`).includes(`trigger ${h!.trigger_key} `));
  assert.ok(e.cb('handoff', 'list', 'demo.1').includes(` trigger=${h!.trigger_key} `));
});
