// callboard check runs the repository's check command and records the run by
// commit; submit shows the record, and the review request tells the reviewer
// whether it still has to run the full suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';
import { commonGitDir, readChecks } from '../src/check.ts';
import type { Cleanup } from './helpers.ts';

/**
 * A task with an author and a reviewer started outside Callboard, and a
 * branch whose check script prints a line and exits with CHECK_EXIT.
 */
function checkedRepo(t: Cleanup): { e: Env; task: string; tip: string } {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  // Callboard composes handoffs only for an initiative it delivers to.
  e.cb('delivery', 'on', 'demo');
  e.git('checkout', '-qb', 'feat/demo');
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }));
  writeFileSync(join(e.repo, 'check.js'), "console.log('suite ran'); process.exit(Number(process.env.CHECK_EXIT ?? 0));\n");
  e.git('add', '.');
  e.git('commit', '-qm', 'work');
  return { e, task, tip: e.git('rev-parse', 'HEAD') };
}

const check = (e: Env, task: string, exit = 0) => e.cbRaw({ CHECK_EXIT: String(exit) }, 'check', '--task', task, '--as', 'claude-author');
const records = (e: Env, commit: string) => readChecks(commonGitDir(e.repo)!, commit);

/** Submits HEAD, ingests it, and returns what submit printed and the review request Callboard composed. */
function submitAndReview(e: Env, task: string): { said: string; request: string } {
  const said = e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'first-review'");
  assert.ok(h, 'a review request was composed');
  return { said, request: h.prompt };
}

test('a passing check on a clean tree is recorded, shown by submit, and spares the reviewer the full suite', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const r = check(e, task);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, new RegExp(`callboard check: running \`npm run check\` on ${tip.slice(0, 12)}; its output also goes to `));
  assert.match(r.out, /suite ran/);
  assert.match(r.out, new RegExp(`recorded for ${tip.slice(0, 12)}: \`npm run check\` passed on a clean tree \\(exit 0, `));

  const [rec] = records(e, tip);
  assert.ok(rec);
  assert.deepEqual({ clean: rec.clean, result: rec.result, exit: rec.exit, command: rec.command, task: rec.task, by: rec.by },
    { clean: true, result: 'pass', exit: 0, command: 'npm run check', task, by: 'claude-author' });
  assert.ok(rec.log.startsWith(join(commonGitDir(e.repo)!, 'callboard-checks', tip)), rec.log);
  assert.match(readFileSync(rec.log, 'utf8'), /suite ran/);
  assert.equal(e.git('status', '--porcelain'), '', 'the record and its log stay out of the tree');

  const { said, request } = submitAndReview(e, task);
  assert.match(said, new RegExp(`recorded check of ${tip.slice(0, 12)}: \`npm run check\` passed on a clean tree .*The reviewer is told it need not run the full suite again\\.`));
  assert.match(request, new RegExp(`Recorded check of ${tip.slice(0, 12)}: \`npm run check\` passed on a clean tree`));
  assert.match(request, /so do not run the full suite again: run the specific tests that bear on a finding/);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'submission'")[0]!.detail, /; check passed on a clean tree \(`npm run check`, \d+s\)/);
});

test('a check on a tree with uncommitted changes is not counted, and the reviewer runs the suite', (t) => {
  const { e, task, tip } = checkedRepo(t);
  writeFileSync(join(e.repo, 'scratch.txt'), 'not committed\n');
  const r = check(e, task);
  assert.equal(r.status, 0, 'the command passed');
  assert.match(r.out, /passed on a tree that was not clean \(before the run, uncommitted changes: scratch\.txt\)/);
  assert.match(r.out, /does not count for the commit; commit or remove the changes and run it again/);
  assert.equal(records(e, tip)[0]!.clean, false);
  rmSync(join(e.repo, 'scratch.txt'));

  const { said, request } = submitAndReview(e, task);
  assert.match(said, new RegExp(`no counted check of ${tip.slice(0, 12)}: the latest, .* ran with uncommitted changes, which does not count\\.`));
  assert.match(request, new RegExp(`No check of ${tip.slice(0, 12)} counts: the latest, .*ran with changes that are not in the commit\\. Before you sign --verdict converged, run the full check`));
  assert.doesNotMatch(request, /do not run the full suite/);
});

test('a failing check is recorded and exits as the command did; the reviewer is told it failed and runs the suite', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const r = check(e, task, 3);
  assert.equal(r.status, 3);
  assert.match(r.out, /failed on a clean tree \(exit 3,/);
  const { said, request } = submitAndReview(e, task);
  assert.match(said, /failed on a clean tree \(exit 3,.*the reviewer runs the suite itself\./);
  assert.match(request, new RegExp(`Recorded check of ${tip.slice(0, 12)}: \`npm run check\` failed on a clean tree \\(exit 3,`));
  assert.match(request, /Before you sign --verdict converged, run the full check on this commit with callboard check --task demo\.1 \(it runs `npm run check` and records the result/);
});

test('an unchecked commit is submitted as before, and its reviewer is told to record the check before it converges', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const { said, request } = submitAndReview(e, task);
  assert.match(said, new RegExp(`no recorded check of ${tip.slice(0, 12)}\\. .*next time, run callboard check --task ${task.replace('.', '\\.')} in this worktree before you submit\\.`));
  assert.match(request, new RegExp(`No check of ${tip.slice(0, 12)} is recorded\\. Before you sign --verdict converged, run the full check`));
});

test('check refuses a repository that declares no check command, and a task that is not the session\'s', (t) => {
  const { e, task } = checkedRepo(t);
  e.git('checkout', '-q', 'main');
  const r = check(e, task);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /declares no check command: add a "check" script to its package\.json, or a check target to its Makefile/);
  assert.equal(existsSync(join(commonGitDir(e.repo)!, 'callboard-checks', e.git('rev-parse', 'HEAD'))), false, 'nothing is recorded');
  e.git('checkout', '-q', 'feat/demo');
  const other = e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task }, 'check', '--task', 'demo.9');
  assert.notEqual(other.status, 0);
  assert.match(other.out, new RegExp(`check: a session sends signals only for its own task, ${task.replace('.', '\\.')}`));
});

test('a review request and submit read the check command at the submitted commit, not at the branch tip', (t) => {
  const { e, task, tip: checked } = checkedRepo(t);
  // The branch tip drops the check script; the earlier commit, submitted, still declares it.
  rmSync(join(e.repo, 'package.json'));
  e.git('commit', '-qam', 'drop the check');
  const said = e.cb('submit', '--task', task, '--revision', checked, '--as', 'claude-author');
  assert.match(said, new RegExp(`no recorded check of ${checked.slice(0, 12)}\\. .*next time, run callboard check`));
  e.cb('tick');
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'first-review'");
  assert.match(h!.prompt, new RegExp(`No check of ${checked.slice(0, 12)} is recorded\\. Before you sign --verdict converged, run the full check on this commit with callboard check --task demo\\.1 \\(it runs \`npm run check\``));
});

test('a makefile is read as make reads it: the first of GNUmakefile, makefile, and Makefile, with check in a list of targets', (t) => {
  const { e, task } = checkedRepo(t);
  rmSync(join(e.repo, 'package.json'));
  writeFileSync(join(e.repo, 'Makefile'), '.PHONY: check test\ncheck test:\n\t@node check.js\n');
  e.git('add', '-A');
  e.git('commit', '-qm', 'make');
  const r = check(e, task);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /running `make check` on/);
  writeFileSync(join(e.repo, 'GNUmakefile'), 'all:\n\ttrue\n');
  e.git('add', '-A');
  e.git('commit', '-qm', 'gnu');
  assert.match(check(e, task).out, /declares no check command/, 'make would read GNUmakefile, which has no check target');
});

test('a codex session launched for a task may write its repository\'s check records', (t) => {
  const e = setup(t);
  const claude = join(e.dir, 'acme-claude');
  const codex = join(e.dir, 'acme-codex');
  mkdirSync(claude);
  mkdirSync(codex);
  e.cb('client', 'set', 'acme', '--claude', claude, '--codex', codex);
  e.cb('initiative', 'add', 'one', '--client', 'acme', '--name', 'One', '--repo', e.repo);
  e.cb('task', 'add', 'one', '--repo', e.repo, '--branch', 'feat/one');
  const records = join(commonGitDir(e.repo)!, 'callboard-checks');
  const plan = e.cb('plan', 'one.1');
  assert.match(plan, new RegExp(`REVIEWER[\\s\\S]*command[^\\n]*codex[^\\n]*--add-dir [^\\n]*/spool --add-dir ${records}`));
  assert.match(plan, new RegExp(`AUTHOR[\\s\\S]*command[^\\n]*claude[^\\n]*`));
  assert.equal(existsSync(records), false, 'plan makes nothing');
});

test('the records directory is never followed out through a link, and a FIFO in it does not stall a reader', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const root = join(commonGitDir(e.repo)!, 'callboard-checks');
  mkdirSync(root);
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  // Outside: an old file a link in the records directory points at.
  const outside = join(e.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, '1-1.log'), 'keep me\n');
  utimesSync(join(outside, '1-1.log'), old, old);
  symlinkSync(outside, join(root, 'b'.repeat(40)));
  // An old real run is pruned; a file Callboard did not name is left.
  const stale = join(root, 'c'.repeat(40));
  mkdirSync(stale);
  for (const f of ['5-5.log', '5-5.json', 'notes.txt']) {
    writeFileSync(join(stale, f), 'x');
    utimesSync(join(stale, f), old, old);
  }
  // A FIFO named like a record of the checked commit.
  const dir = join(root, tip);
  mkdirSync(dir);
  execFileSync('mkfifo', [join(dir, '9-9.json')]);
  assert.deepEqual(records(e, tip), [], 'the FIFO is skipped at once');

  assert.equal(check(e, task).status, 0);
  assert.equal(readFileSync(join(outside, '1-1.log'), 'utf8'), 'keep me\n', 'nothing outside is removed');
  assert.deepEqual(readdirSync(stale), ['notes.txt']);
  assert.equal(records(e, tip).length, 1);
  assert.match(e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author'), /passed on a clean tree/);

  // A link in place of the commit's directory: the check refuses, and writes nothing through it.
  rmSync(dir, { recursive: true });
  symlinkSync(outside, dir);
  const r = check(e, task);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /is not a directory \(a link or a file is in its place\)/);
  assert.deepEqual(readdirSync(outside), ['1-1.log']);
});

test('a reviewer records the check from its own worktree, and status says when the merge can reuse it', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const wt = join(e.dir, 'reviewer-wt');
  e.git('worktree', 'add', '-q', '--detach', wt, tip);
  const r = e.cbAt(wt, 'check', '--task', task, '--as', 'codex-reviewer');
  assert.equal(r.status, 0, r.out);
  const [rec] = records(e, tip);
  assert.equal(rec!.by, 'codex-reviewer');
  assert.equal(rec!.clean, true, 'a detached reviewer worktree at the commit is clean');

  const line = () => /^ {4}Check {3}(.*)$/m.exec(e.cb('status'))?.[1] ?? '';
  assert.match(line(), new RegExp(`^${tip.slice(0, 12)} \\(branch tip\\): \`npm run check\` passed on a clean tree \\(exit 0, .*, run by codex-reviewer\\); log: \\S+\\. It contains main \\([0-9a-f]{12}\\), so the check before merging can reuse this run\\.$`));
  // main moves on: the head no longer contains it, so the merge checks the merged tree.
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'main moves on', 'main^{tree}');
  e.git('update-ref', 'refs/heads/main', moved);
  assert.match(line(), new RegExp(`It does not contain main \\(${moved.slice(0, 12)}\\), so the check before merging runs on the merged tree\\.$`));
  // A new head with no record of its own: nothing to reuse.
  e.git('commit', '-q', '--allow-empty', '-m', 'more');
  assert.match(line(), /\(branch tip\): no check is recorded for it\. The check before merging runs in full\.$/);
  e.git('worktree', 'remove', '--force', wt);
});
