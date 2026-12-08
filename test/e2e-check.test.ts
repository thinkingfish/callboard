// callboard check runs the repository's check command and records the run by
// commit; submit shows the record, and the review request tells the reviewer
// whether it still has to run the full suite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, fakeGh, rows, setup, type Env } from './helpers.ts';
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
  assert.match(request, new RegExp(`No check of ${tip.slice(0, 12)} counts: the latest, .*ran with changes that are not in the commit\\. Run the specific tests that bear on a finding\\. If the repository's agent instructions keep a full check`));
  assert.doesNotMatch(request, /do not run the full suite/);
});

test('a failing check is recorded and exits as the command did; the reviewer is told it failed and runs the suite', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const r = check(e, task, 3);
  assert.equal(r.status, 3);
  assert.match(r.out, /failed on a clean tree \(exit 3,/);
  const { said, request } = submitAndReview(e, task);
  assert.match(said, /failed on a clean tree \(exit 3,.*The review request says it failed; where the repository keeps a full check for converging on this revision, the reviewer records a passing one on the commit before it converges\./);
  assert.match(request, new RegExp(`Recorded check of ${tip.slice(0, 12)}: \`npm run check\` failed on a clean tree \\(exit 3,`));
  assert.match(request, /If the repository's agent instructions keep a full check for converging on this revision, run it on this commit with callboard check --task demo\.1, which runs `npm run check` and records the result/);
});

test('an unchecked commit is submitted as before, and its reviewer is told to record the check before it converges', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const { said, request } = submitAndReview(e, task);
  assert.match(said, new RegExp(`no recorded check of ${tip.slice(0, 12)}; where the repository keeps a full check for converging on this revision, the reviewer records a passing one on the commit before it converges\\.`));
  assert.doesNotMatch(said, /before you submit|next time/);
  assert.match(request, new RegExp(`No check of ${tip.slice(0, 12)} is recorded\\. Run the specific tests that bear on a finding\\. If the repository's agent instructions keep a full check`));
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
  assert.match(said, new RegExp(`no recorded check of ${checked.slice(0, 12)}; where the repository keeps a full check for converging on this revision`));
  e.cb('tick');
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'first-review'");
  assert.match(h!.prompt, new RegExp(`No check of ${checked.slice(0, 12)} is recorded\\. Run the specific tests that bear on a finding\\. If the repository's agent instructions keep a full check for converging on this revision, run it on this commit with callboard check --task demo\\.1, which runs \`npm run check\``));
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
  e.cb('workspace', 'set', 'acme', '--claude', claude, '--codex', codex);
  e.cb('initiative', 'add', 'one', '--workspace', 'acme', '--name', 'One', '--repo', e.repo);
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

test('a reviewer records the check from its own worktree, and status judges reuse on the PR\'s polled head and base', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const gh = fakeGh(e);
  e.cb('config', 'set', 'pr-poll', '0');
  const wt = join(e.dir, 'reviewer-wt');
  e.git('worktree', 'add', '-q', '--detach', wt, tip);
  const r = e.cbAt(wt, 'check', '--task', task, '--as', 'codex-reviewer');
  assert.equal(r.status, 0, r.out);
  const [rec] = records(e, tip);
  assert.equal(rec!.by, 'codex-reviewer');
  assert.equal(rec!.clean, true, 'a detached reviewer worktree at the commit is clean');

  const line = () => /^ {4}Check {3}(.*)$/m.exec(e.cb('status'))?.[1] ?? '';
  // No PR yet: the run is shown, and nothing is reusable until a PR is polled.
  assert.match(line(), new RegExp(`^${tip.slice(0, 12)} \\(branch tip\\): \`npm run check\` passed on a clean tree \\(exit 0, .*, run by codex-reviewer\\); log: \\S+\\. There is no PR yet;`));

  // A PR, recorded but not polled yet: nothing is reusable.
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/4', '--as', 'claude-author');
  gh.pr(4, { head: tip });
  e.cb('tick');
  assert.equal(line(), 'PR #4: its head and base are not polled yet, so nothing is reusable; the check before merging runs in full.', 'GitHub has no main yet');

  // Polled head and base (main's tip on GitHub), the head containing the base: reusable, if both still hold at merge.
  e.git('push', '-q', 'origin', 'main');
  gh.pr(4, { head: tip });
  e.cb('tick');
  const main = e.git('rev-parse', 'main');
  assert.match(line(), new RegExp(`^${tip.slice(0, 12)} \\(PR #4's head as polled at [^)]+\\): .* It contains its base, main at ${main.slice(0, 12)}, so the check before merging may reuse this run if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${tip} and baseRefName main, and git merge-base --is-ancestor <the commit gh api repos/acme/demo/git/ref/heads/main --jq \\.object\\.sha shows> ${tip.slice(0, 12)} must succeed\\.$`));

  // The base moves on GitHub: the next poll says the head does not contain it. Local main is not consulted.
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'main moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${moved}:refs/heads/main`);
  gh.pr(4, { head: tip, base: main });
  e.cb('tick');
  assert.equal(e.git('rev-parse', 'main'), main);
  assert.match(line(), new RegExp(`It does not contain its base, main at ${moved.slice(0, 12)}, so the check before merging runs on the merged tree\\.$`));

  // A head with no record of its own: nothing to reuse.
  e.git('commit', '-q', '--allow-empty', '-m', 'more');
  gh.pr(4, { head: '@HEAD' });
  e.cb('tick');
  assert.match(line(), /\(PR #4's head as polled at [^)]+\): no check is recorded for it\. The check before merging runs in full\.$/);
  e.git('worktree', 'remove', '--force', wt);
});

test('a run whose command comes from a file the commit does not declare is not counted', (t) => {
  const { e, task, tip } = checkedRepo(t);
  // An ignored GNUmakefile beside the committed package.json would not change npm's command; beside a committed Makefile it decides what make runs.
  rmSync(join(e.repo, 'package.json'));
  writeFileSync(join(e.repo, 'Makefile'), 'check:\n\t@exit 2\n');
  writeFileSync(join(e.repo, '.gitignore'), 'GNUmakefile\n');
  e.git('add', '-A');
  e.git('commit', '-qm', 'make');
  const head = e.git('rev-parse', 'HEAD');
  assert.notEqual(head, tip);
  writeFileSync(join(e.repo, 'GNUmakefile'), 'check:\n\t@echo local only\n');
  assert.equal(e.git('status', '--porcelain'), '', 'git sees a clean tree');
  const r = check(e, task);
  assert.equal(r.status, 0, 'the local recipe passed');
  assert.match(r.out, /passed on a tree that was not clean \(the command came from GNUmakefile in the checkout, but commit [0-9a-f]{12} declares `make check` in Makefile \(a file git ignores or does not track decides it\)\)/);
  assert.equal(records(e, head)[0]!.clean, false);
  assert.match(e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author'), /no counted check of/);
});

test('a link in place of the records directory itself: the check refuses before it runs, and writes nothing through it', (t) => {
  const { e, task, tip } = checkedRepo(t);
  const outside = join(e.dir, 'outside');
  mkdirSync(outside);
  symlinkSync(outside, join(commonGitDir(e.repo)!, 'callboard-checks'));
  const r = check(e, task);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /callboard-checks is not a directory \(a link or a file is in its place\); remove it and run callboard check again/);
  assert.doesNotMatch(r.out, /suite ran/, 'the suite never started');
  assert.deepEqual(readdirSync(outside), [], 'nothing was written through the link');
  assert.deepEqual(records(e, tip), []);
});

test('with a declared scope, the review request says what the change needs, and a recorded quick run that covers it spares the reviewer', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.cb('delivery', 'on', 'demo');
  // The declaration and the check commands are on main, where the scope reads them; the branch changes docs only.
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }));
  writeFileSync(join(e.repo, 'check.js'), "console.log('suite ran');\n");
  writeFileSync(join(e.repo, 'quick.js'), "console.log('quick ran');\n");
  writeFileSync(join(e.repo, 'check-scope.json'), JSON.stringify({ quick: 'node quick.js', classes: [{ name: 'docs', check: 'quick', paths: ['docs/**'] }] }));
  e.git('add', '.');
  e.git('commit', '-qm', 'scope');
  e.git('checkout', '-qb', 'feat/demo');
  mkdirSync(join(e.repo, 'docs'));
  writeFileSync(join(e.repo, 'docs', 'notes.md'), 'notes\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'docs');
  const tip = e.git('rev-parse', 'HEAD');
  const r = e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /quick ran/);

  const { said, request } = submitAndReview(e, task);
  const needs = `${tip.slice(0, 12)}: its change against main needs the quick check, with no end-to-end file \\(docs \\(no end-to-end file\\): docs/notes\\.md\\)\\. A recorded check covers it: \`node quick\\.js\` passed on a clean tree`;
  assert.match(said, new RegExp(needs));
  assert.match(request, new RegExp(`${needs}.*Do not run it again: run the specific tests that bear on a finding\\.`));
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'submission'")[0]!.detail, /; check passed on a clean tree \(`node quick\.js`, \d+s\)/);
});
