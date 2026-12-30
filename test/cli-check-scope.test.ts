// A change's scope, from git: npm run check:quick with no files runs the
// end-to-end files the change's scope gives and says why; callboard check
// --quick runs and records that scope, and refuses when the change needs the
// full check; a full callboard check keeps the coverage map its run writes,
// which a later change's scope reads; submit says what the change needs and
// whether a recorded run covers it, each measured against the task's base
// (a PR's, against its base as polled). The rule itself is in
// test/scope.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { basicInitiative, ROOT, seededPair, setup, tempDir } from './helpers.ts';
import { copyProject, inherited, quick, summary, testDir } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';
import { commonGitDir, readChecks, readCiTasks, readCoverageMap, writeCiTasks } from '../src/check.ts';
import { describeRun, needCommand } from '../src/core/check.ts';
import { mergeCheck, needView, scopeFor, standingWith } from '../src/scope.ts';

/** A declaration like this repository's, for a small project. */
const DECL = {
  quick: 'node quick.js',
  classes: [
    { name: 'engine', check: 'full', paths: ['src/engine.ts'] },
    { name: 'docs', check: 'quick', paths: ['docs/**', '**/*.md', '!src/**', '!test/**'] },
    { name: 'end-to-end test', check: 'self', paths: ['test/e2e-*.test.ts'] },
    { name: 'unit or CLI test', check: 'quick', paths: ['test/*.test.ts'] },
    { name: 'code', check: 'map', paths: ['src/**/*.ts', 'test/**/*.ts'] },
  ],
};

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(cwd: string, files: Record<string, string>, msg: string): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(cwd, f, '..'), { recursive: true });
    writeFileSync(join(cwd, f), text);
  }
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', msg);
}

/** The quick-check fixture project as a repository of its own, with the declaration on main and a branch to change. */
function project(t: Parameters<typeof tempDir>[0], decl: typeof DECL = DECL): string {
  const dir = copyProject(tempDir(t));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 'T');
  commit(dir, { '.gitignore': 'node_modules\n', 'check-scope.json': JSON.stringify(decl) }, 'init');
  git(dir, 'checkout', '-qb', 'feat');
  return dir;
}

test('check:quick with no files runs no end-to-end file for a docs-only change and says why; for the engine it says the change needs the full check', async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const proj = project(t);
  commit(proj, { 'docs/notes.md': 'notes\n' }, 'docs');
  const docs = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(docs.code, 0, docs.out);
  assert.deepEqual(docs.ran, ['cli', 'unit']);
  const base = git(proj, 'rev-parse', 'main').slice(0, 12);
  assert.match(summary(docs.out), new RegExp(`\\n  end-to-end files: none: the change needs none, and none were named\\n  scope: this change needs the quick check, with no end-to-end file \\(against main at ${base}\\)\\. Why:\\n    docs \\(no end-to-end file\\): docs/notes\\.md\\n  left behind: nothing$`));

  // An end-to-end file the change touches runs itself, marked as the scope's.
  writeFileSync(join(proj, 'test', 'e2e-pass.test.ts'), `${readFileSync(join(proj, 'test', 'e2e-pass.test.ts'), 'utf8')}// changed\n`);
  const self = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(self.code, 0, self.out);
  assert.deepEqual(self.ran, ['cli', 'e2e-pass', 'unit']);
  assert.match(summary(self.out), /\n    test\/e2e-pass\.test\.ts \(the scope gives it\)\n  scope: this change needs the quick check with 1 end-to-end file .*\n    end-to-end test \(runs itself\): test\/e2e-pass\.test\.ts\n    docs/);
  git(proj, 'checkout', '-q', '--', 'test/e2e-pass.test.ts');

  // Removing the declaration is a change the merge base's declaration has no class for: the full check, said as such.
  git(proj, 'rm', '-q', 'check-scope.json');
  const removed = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj, CALLBOARD_TASK: 'demo.1' });
  assert.match(summary(removed.out), /\n  scope: this change needs the full check \(against main at [0-9a-f]{12}\), which a quick check does not cover: run callboard check --task demo\.1\. Why:\n    no class \(not in any class of check-scope\.json\): check-scope\.json\n/);
  git(proj, 'reset', '-q', '--', 'check-scope.json');
  git(proj, 'checkout', '-q', '--', 'check-scope.json');

  commit(proj, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  const engine = await quick(t, dir, ['test/e2e-pass.test.ts'], { CALLBOARD_TEST_PROJECT: proj, CALLBOARD_TASK: 'demo.1' });
  assert.equal(engine.code, 0, 'the tests it ran passed');
  assert.match(summary(engine.out), /\n    test\/e2e-pass\.test\.ts\n  scope: this change needs the full check \(against main at [0-9a-f]{12}\), which a quick check does not cover: run callboard check --task demo\.1\. Why:\n    engine \(always the full check\): src\/engine\.ts\n    docs \(no end-to-end file\): docs\/notes\.md\n/);
});

/** The fixture's declaration once its docs name the one test that reads them. */
const NARROW = { ...DECL, unit: ['test/*.test.ts', '!test/e2e-*.test.ts'], classes: DECL.classes.map((c) => (c.name === 'docs' ? { ...c, tests: ['test/unit.test.ts'] } : c)) };

test('check:quick leaves out the unit and CLI files a docs-only change cannot break, and says which and why; a change it cannot tell of runs them all', async (t) => {
  const dir = testDir(t);
  const proj = project(t, NARROW);
  commit(proj, { 'docs/notes.md': 'notes\n' }, 'docs');
  const docs = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(docs.code, 0, docs.out);
  assert.deepEqual(docs.ran, ['unit']);
  assert.match(summary(docs.out), /\n  unit files: passed in \d+s, every one in test\/ \(1\)\n  CLI files: none run, 1 left out\n  left out 1 of 2 unit and CLI files: the change touches only docs, which they do not read:\n    test\/cli-pass\.test\.ts\n/);

  // A file named besides runs, whatever the rule leaves out.
  const named = await quick(t, dir, ['test/cli-pass.test.ts'], { CALLBOARD_TEST_PROJECT: proj });
  assert.deepEqual(named.ran, ['cli', 'unit'], named.out);
  assert.doesNotMatch(summary(named.out), /left out/);

  // Run by a callboard check that cannot record what a run leaves out (one from before runs did), it leaves nothing out.
  const old = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj, CALLBOARD_CHECK_PARTIAL: join(dir, 'partial.json') });
  assert.deepEqual(old.ran, ['cli', 'unit'], old.out);

  writeFileSync(join(proj, 'unclassed.txt'), 'x\n');
  const other = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.deepEqual(other.ran, ['cli', 'unit'], other.out);
});

test('callboard check --quick records the files its run says it left out; the record covers a change that needs none of them, and no other', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'true' } }),
    // As test/run.ts does: it says what it left out where callboard check asks.
    'quick.js': "const fs = require('node:fs'); if (process.env.LEAVES) fs.writeFileSync(process.env.CALLBOARD_CHECK_LEFT, process.env.LEAVES);\n",
    'check-scope.json': JSON.stringify(NARROW), 'test/unit.test.ts': '', 'test/other.test.ts': '',
  }, 'scope');
  git(e.repo, 'checkout', '-qb', 'feat/docs');
  commit(e.repo, { 'docs/notes.md': 'notes\n' }, 'docs');
  const tip = git(e.repo, 'rev-parse', 'HEAD');
  const records = () => readChecks(commonGitDir(e.repo)!, tip).sort((a, b) => (a.started_at < b.started_at ? -1 : 1));
  const need = needView(e.repo, tip, 'main')!;
  assert.deepEqual(need.need, { kind: 'quick', e2e: [], left: ['test/other.test.ts'] });

  const r = e.cbRaw({ LEAVES: JSON.stringify(['test/other.test.ts']) }, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /passed on a clean tree .*quick check, with no end-to-end file, leaving out 1 unit and CLI file/);
  assert.deepEqual(records()[0]!.scope, { kind: 'quick', e2e: [], left: ['test/other.test.ts'] });
  assert.equal(standingWith(e.repo, tip, need).kind, 'passed');
  assert.equal(standingWith(e.repo, tip, { ...need, need: { kind: 'quick', e2e: [] } }).kind, 'none', 'a change that needs the file it left out');
  // A Callboard from before runs left files out would count it for any quick need: it must pass over the record.
  const dir = join(commonGitDir(e.repo)!, 'callboard-checks', tip);
  const onDisk = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.json'))!), 'utf8')) as { result: string };
  assert.ok(onDisk.result !== 'pass' && onDisk.result !== 'fail', `an older reader takes result ${onDisk.result}`);

  // One that says nothing of leaving files out ran them all; one whose report cannot be read passed only in part.
  assert.equal(e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author').status, 0);
  assert.deepEqual(records()[1]!.scope, { kind: 'quick', e2e: [] });
  assert.equal(e.cbRaw({ LEAVES: '{ not a list' }, 'check', '--task', task, '--quick', '--as', 'claude-author').status, 0);
  assert.ok(records()[2]!.partial);
});

/** A repository whose branch changes the engine, with a full check that passes unless FAIL is set; a commit's full run, and what it needs. */
function engineBranch(t: Parameters<typeof tempDir>[0], decl: object = NARROW) {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    'check.js': "process.exit(process.env.FAIL ? 1 : 0);\n",
    'quick.js': "const fs = require('node:fs'); if (process.env.LEAVES) fs.writeFileSync(process.env.CALLBOARD_CHECK_LEFT, process.env.LEAVES);\n",
    'check-scope.json': JSON.stringify(decl), 'src/engine.ts': '', 'test/unit.test.ts': '', 'test/other.test.ts': '',
  }, 'scope');
  git(e.repo, 'checkout', '-qb', 'feat/engine');
  commit(e.repo, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  const head = () => git(e.repo, 'rev-parse', 'HEAD');
  const full = (env: Record<string, string> = {}) => e.cbRaw(env, 'check', '--task', task, '--as', 'claude-author');
  return { e, task, head, full, need: () => needView(e.repo, head(), 'main')!.need };
}
const DOCS_ONLY = { kind: 'quick', e2e: [], left: ['test/other.test.ts'] };

test('a commit that adds only docs to one whose full check passed needs only the docs check, and submit, check --quick, and the Check line name that run', (t) => {
  const { e, task, head, full, need } = engineBranch(t);
  const base = git(e.repo, 'rev-parse', 'main');
  const checked = head();
  assert.equal(full().status, 0);
  assert.deepEqual(need(), { kind: 'full' }, 'the commit it ran on is covered by it as it is');
  commit(e.repo, { 'docs/journal.md': 'closed\n' }, 'journal');
  assert.deepEqual(need(), DOCS_ONLY);

  const builds = `Only docs changed since ${checked.slice(0, 12)}, whose full check it builds on: \`npm run check\` passed on a clean tree`;
  const said = () => e.cbRaw({}, 'submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author').out;
  const submitted = said();
  assert.ok(submitted.includes(builds), submitted);
  assert.match(submitted, /No recorded check covers it\. The reviewer runs no tests, .*record a check of this commit \(callboard check --task \S+ --quick --base main\)/);
  const pr = { number: 7, repo: 'acme/demo', head: head(), base, polledAt: null };
  assert.ok(mergeCheck(e.repo, 'feat/engine', 'main', pr)!.includes(builds));

  const ran = e.cbRaw({ LEAVES: JSON.stringify(['test/other.test.ts']) }, 'check', '--task', task, '--quick', '--as', 'claude-reviewer');
  assert.equal(ran.status, 0, ran.out);
  assert.match(said(), /A recorded check covers it: /);
  assert.match(mergeCheck(e.repo, 'feat/engine', 'main', pr)!, /may reuse this run/);

  // The PR's base moved: the Check line asks for the whole change's check again, on the merged tree.
  git(e.repo, 'checkout', '-q', 'main');
  commit(e.repo, { 'src/other.ts': '' }, 'moved');
  const moved = mergeCheck(e.repo, 'feat/engine', 'main', { ...pr, base: git(e.repo, 'rev-parse', 'main') })!;
  assert.match(moved, /needs the full check/);
  assert.doesNotMatch(moved, /builds on/);
  // And so does a branch that merged it.
  git(e.repo, 'checkout', '-q', 'feat/engine');
  git(e.repo, 'merge', '-q', '--no-edit', 'main');
  assert.deepEqual(need(), { kind: 'full' });
});

test('a journal close on a commit whose full check and CI passed: the Check line asks for the quick check, and once it passed the merge need not wait for CI', (t) => {
  const { e, task, head, full } = engineBranch(t);
  const base = git(e.repo, 'rev-parse', 'main');
  const checked = head();
  const passed = { head: checked, base, run: '9' };
  const line = () => mergeCheck(e.repo, 'feat/engine', 'main', { number: 7, repo: 'acme/demo', head: head(), base, polledAt: null, passed })!;
  commit(e.repo, { 'docs/journal/a.md': 'closed\n' }, 'close');
  assert.match(line(), /but no check of it is recorded\. Once callboard check --task <task> passes on it/, 'with no full check to build on, only the full one will do');
  git(e.repo, 'checkout', '-q', checked);
  assert.equal(full().status, 0);
  git(e.repo, 'checkout', '-q', 'feat/engine');
  assert.match(line(), /The merge waits for CI: .* but no check of it is recorded\. Once callboard check --task <task> --quick --base [0-9a-f]{12,40} passes on it, the merge need not wait\.$/);
  assert.equal(e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author').status, 0);
  assert.match(line(), /The merge need not wait for CI on it: run 9 passed on /);
});

test('where CI runs the full check, --quick runs for a change that needs it, with the end-to-end files named; its record covers no full scope, and an older Callboard skips it', (t) => {
  const { e, task, head } = engineBranch(t);
  const common = commonGitDir(e.repo)!;
  const quickRun = (...files: string[]) => e.cbRaw({}, 'check', '--task', task, '--quick', ...files, '--as', 'claude-author');
  commit(e.repo, { 'test/e2e-one.test.ts': '' }, 'an end-to-end file');
  assert.match(quickRun('test/e2e-one.test.ts').out, /needs the full check, which --quick does not cover/, 'where this machine runs it, nobody runs less');

  writeCiTasks(common, { [task]: { passed: null } });
  assert.match(quickRun('test/unit.test.ts').out, /test\/unit\.test\.ts is not an end-to-end file here/);
  assert.match(quickRun('test/e2e-none.test.ts').out, /test\/e2e-none\.test\.ts is not an end-to-end file here/);
  assert.match(e.cbRaw({}, 'check', '--task', task, 'test/e2e-one.test.ts').out, /end-to-end files go with --quick/);
  const r = quickRun('test/e2e-one.test.ts');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /running `node quick\.js test\/e2e-one\.test\.ts` on [0-9a-f]{12}, quick check with 1 end-to-end file, leaving the rest to CI;/);
  const [rec] = readChecks(common, head());
  assert.deepEqual(rec!.scope, { kind: 'quick', e2e: ['test/e2e-one.test.ts'], ci: true });
  assert.equal(standingWith(e.repo, head(), needView(e.repo, head(), 'main')).kind, 'rest-to-ci');
  const dir = join(common, 'callboard-checks', head());
  const onDisk = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.json'))!), 'utf8')) as { result: string };
  assert.ok(onDisk.result !== 'pass' && onDisk.result !== 'fail', `an older reader takes result ${onDisk.result}`);
  const said = e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  assert.match(said, /The recorded check leaves the rest to CI: `node quick\.js test\/e2e-one\.test\.ts` passed .* CI runs the full check once the review converges\./);
});

test('a run that was stopped is neither a pass nor a failure: an earlier result of the commit stands', (t) => {
  const { e, task, head, full } = engineBranch(t);
  commit(e.repo, { 'check.js': "if (process.env.STOP === 'TERM') process.kill(process.pid, 'SIGTERM'); else process.exit(Number(process.env.STOP || 0));\n" }, 'a check that can be stopped');
  assert.equal(full().status, 0);
  for (const how of ['130', '143', 'TERM']) {
    const r = full({ STOP: how });
    assert.notEqual(r.status, 0);
    assert.match(r.out, /`npm run check` was stopped on a clean tree/);
    assert.match(r.out, /a stopped run is neither a pass nor a failure: an earlier result of this commit stands/);
    assert.equal(standingWith(e.repo, head(), null).kind, 'passed', how);
  }
  assert.notEqual(full({ STOP: '1' }).status, 0);
  full({ STOP: '130' });
  assert.equal(standingWith(e.repo, head(), null).kind, 'failed', 'nor does it hide a failure');
});

test("where CI runs the full check, a journal close on a commit CI passed on takes the docs check, as on a local full check; any other change since does not", (t) => {
  const { e, task, head } = engineBranch(t);
  const base = git(e.repo, 'rev-parse', 'main');
  const checked = head();
  const passed = { head: checked, base, run: '9' };
  commit(e.repo, { 'docs/journal/a.md': 'closed\n' }, 'close');
  const need = (ci: typeof passed | null) => needView(e.repo, head(), 'main', 'main', false, ci)!;
  assert.deepEqual(need(null).need, { kind: 'full' });
  assert.deepEqual(need(passed).need, DOCS_ONLY);
  writeCiTasks(commonGitDir(e.repo)!, { [task]: { passed } });
  const ran = e.cbRaw({ LEAVES: JSON.stringify(['test/other.test.ts']) }, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.equal(ran.status, 0, ran.out);
  assert.match(e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author'), new RegExp(`Only docs changed since ${checked.slice(0, 12)}, whose full check it builds on: CI's run 9 passed on it merged with ${base.slice(0, 12)}\\. A recorded check covers it: `));
  assert.equal(standingWith(e.repo, head(), need(passed)).kind, 'passed');
  const line = mergeCheck(e.repo, 'feat/engine', 'main', { number: 7, repo: 'acme/demo', head: head(), base, polledAt: null, passed }, { kind: 'ci', from: 'repo x', since: '2026-12-30' })!;
  assert.match(line, /The merge need not wait for CI on it: run 9 passed on /);
  commit(e.repo, { 'docs/notes.md': 'more\n' }, 'docs beside the journal');
  assert.deepEqual(need(passed).need, { kind: 'full' }, 'only the journal builds on CI');
});

test('a pass tells callboard check which tasks\' full check CI runs, and what CI last passed on, and takes it back', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  seededPair(e, task);
  const listed = () => readCiTasks(commonGitDir(e.repo)!);
  e.cb('tick');
  assert.deepEqual(listed(), {});
  e.cb('pref', 'set', '--repo', e.repo, 'pr.draft-at-convergence', 'on');
  e.cb('pref', 'set', '--repo', e.repo, 'check.full', 'ci', '--because', 'the secret reason');
  e.cb('tick');
  assert.deepEqual(listed(), { [task]: { passed: null } });
  e.cb('pref', 'unset', '--repo', e.repo, 'check.full');
  e.cb('tick');
  assert.deepEqual(listed(), {});
  // Whatever a session wrote there, it is read as nothing.
  writeFileSync(join(commonGitDir(e.repo)!, 'callboard-checks', 'ci-tasks.json'), '{"demo.1": {"passed": {"head": "x; rm"}}, "demo.2": 3}');
  assert.deepEqual(listed(), { 'demo.1': { passed: null } });
});

test('a commit that changes code beside the journal waits for CI, though a local replacement or graft shows only the journal changing', (t) => {
  const { e, head, full } = engineBranch(t);
  const base = git(e.repo, 'rev-parse', 'main');
  const checked = head();
  const line = () => mergeCheck(e.repo, 'feat/engine', 'main', { number: 7, repo: 'acme/demo', head: head(), base, polledAt: null, passed: { head: checked, base, run: '9' } })!;
  commit(e.repo, { 'docs/journal/a.md': 'closed\n' }, 'close');
  const close = head();
  git(e.repo, 'checkout', '-q', '-B', 'feat/engine', checked);
  commit(e.repo, { 'docs/journal/a.md': 'closed\n', 'src/engine.ts': 'export const x = 2;\n' }, 'more than the close');
  assert.equal(full().status, 0);
  assert.doesNotMatch(line(), /need not wait/);
  git(e.repo, 'replace', head(), close);
  assert.equal(git(e.repo, 'diff', '--name-only', checked, head()), 'docs/journal/a.md', 'plain git is taken in');
  assert.doesNotMatch(line(), /need not wait/);
  git(e.repo, 'replace', '-d', head());
  // A close that is no descendant of the commit CI passed on, but for a graft.
  const loose = git(e.repo, 'commit-tree', `${close}^{tree}`, '-p', base, '-m', 'close, off the base');
  git(e.repo, 'reset', '-q', '--hard', loose);
  assert.equal(full().status, 0);
  mkdirSync(join(e.repo, '.git', 'info'), { recursive: true });
  writeFileSync(join(e.repo, '.git', 'info', 'grafts'), `${loose} ${checked}\n`);
  assert.doesNotMatch(line(), /need not wait/);
});

test('a full check is built on only where it passed whole on a clean tree, is the latest there, and only docs changed since, by the declaration of the base and of that commit', (t) => {
  const { e, head, full, need } = engineBranch(t);
  const engine = head();
  // On a tree that was not clean, or failed: not built on.
  writeFileSync(join(e.repo, 'docs.txt'), 'x\n');
  full();
  rmSync(join(e.repo, 'docs.txt'));
  commit(e.repo, { 'docs/a.md': 'a\n' }, 'a');
  assert.deepEqual(need(), { kind: 'full' }, 'unclean');
  git(e.repo, 'checkout', '-q', engine);
  assert.equal(full().status, 0);
  git(e.repo, 'checkout', '-q', 'feat/engine');
  assert.deepEqual(need(), DOCS_ONLY);
  // A later full run that failed goes before the one that passed.
  assert.notEqual(full({ FAIL: '1' }).status, 0);
  assert.deepEqual(need(), { kind: 'full' }, 'the full check failed on the commit itself');
  commit(e.repo, { 'docs/b.md': 'b\n' }, 'b');
  assert.deepEqual(need(), { kind: 'full' }, 'or on one between');
  assert.equal(full().status, 0);
  commit(e.repo, { 'test/unit.test.ts': '// more\n' }, 'test');
  assert.deepEqual(need(), { kind: 'full' }, 'a test changed since');
  // A commit that widens what counts as docs cannot make its own later change smaller, nor can the base's for one that narrowed it.
  const wide = { ...NARROW, classes: NARROW.classes.toReversed().map((c) => (c.name === 'docs' ? { ...c, paths: ['**'] } : c)).filter((c) => c.name === 'docs') };
  commit(e.repo, { 'check-scope.json': JSON.stringify(wide) }, 'widen');
  assert.equal(full().status, 0);
  commit(e.repo, { 'src/engine.ts': 'export const x = 2;\n' }, 'engine again');
  assert.deepEqual(need(), { kind: 'full' });
  const reads = { ...NARROW, classes: NARROW.classes.map((c) => (c.name === 'docs' ? { ...c, tests: ['test/unit.test.ts', 'test/other.test.ts'] } : c)) };
  commit(e.repo, { 'check-scope.json': JSON.stringify(reads) }, 'one more test reads docs');
  assert.equal(full().status, 0);
  commit(e.repo, { 'docs/c.md': 'c\n' }, 'c');
  assert.deepEqual(need(), { kind: 'quick', e2e: [] }, 'a test that came to read docs on this branch runs');
});

test('check:quick on docs added to a commit whose full check passed runs only the tests that read docs, and names that commit', async (t) => {
  const dir = testDir(t);
  const proj = project(t, NARROW);
  commit(proj, { 'src/engine.ts': 'export const x = 1;\n', 'package.json': JSON.stringify({ type: 'module', private: true, scripts: { check: 'true' } }) }, 'engine');
  const checked = git(proj, 'rev-parse', 'HEAD');
  const env = { ...inherited(), CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TASK: 'demo.1' };
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src', 'cli.ts'), 'check', '--task', 'demo.1', '--as', 'claude-author'], { cwd: proj, encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  // Not committed yet, as an author runs it.
  mkdirSync(join(proj, 'docs'), { recursive: true });
  writeFileSync(join(proj, 'docs', 'journal.md'), 'closed\n');
  const q = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(q.code, 0, q.out);
  assert.deepEqual(q.ran, ['unit']);
  assert.ok(summary(q.out).includes(`Only docs changed since ${checked.slice(0, 12)}, whose full check it builds on: \`npm run check\` passed`), summary(q.out));
});

test('a run fails when a test reads a file of a class that does not name it, whichever process reads it, and names both', async (t) => {
  const dir = testDir(t);
  const proj = project(t, NARROW);
  const reads = (how: string) => `import { test } from 'node:test';\n${how}\n`;
  const doc = JSON.stringify(join(proj, 'docs', 'notes.md'));
  // Named apart: test/sandbox-io.test.ts looks for imports of it.
  const CP = 'node:child_process';
  commit(proj, { 'docs/notes.md': 'notes\n' }, 'docs');
  const cases: Record<string, string> = {
    'in the test\'s process': `import { readFileSync } from 'node:fs';\ntest('x', () => { readFileSync(${doc}); });`,
    'through a promise': `import { readFile } from 'node:fs/promises';\ntest('x', async () => { await readFile(${doc}); });`,
    'in a node process it starts': `import { execFileSync } from '${CP}';\ntest('x', () => { execFileSync(process.execPath, ['-e', 'require("fs").readFileSync(process.env.DOC)'], { env: { ...process.env, DOC: ${doc} } }); });`,
    'in a node process given an environment of its own': `import { spawnSync } from '${CP}';\ntest('x', () => { spawnSync(process.execPath, ['-e', 'require("fs").readFileSync(process.env.DOC)'], { env: { PATH: process.env.PATH, NODE_OPTIONS: '--no-warnings', DOC: ${doc} } }); });`,
    'as another program\'s argument': `import { execFileSync } from '${CP}';\ntest('x', () => { execFileSync('cat', [${doc}]); });`,
    'in a listing of its directory': `import { readdirSync } from 'node:fs';\ntest('x', () => { readdirSync(${JSON.stringify(join(proj, 'docs'))}); });`,
    'in a shell\'s script': `import { execSync } from '${CP}';\ntest('x', () => { execSync('cat docs/notes.md', { cwd: ${JSON.stringify(proj)} }); });`,
    'in what follows -c': `import { execFileSync } from '${CP}';\ntest('x', () => { execFileSync('sh', ['-c', 'cat docs/notes.md'], { cwd: ${JSON.stringify(proj)} }); });`,
    'in a shell\'s script with a word too long to be a path': `import { execFileSync } from '${CP}';\ntest('x', () => { execFileSync('sh', ['-c', ': ' + 'a'.repeat(300) + '; cat docs/notes.md'], { cwd: ${JSON.stringify(proj)} }); });`,
    'from git': `import { execFileSync } from '${CP}';\ntest('x', () => { execFileSync('git', ['show', 'HEAD:docs/notes.md'], { cwd: ${JSON.stringify(proj)} }); });`,
  };
  const files = Object.entries(cases).map(([what, text], i) => {
    writeFileSync(join(proj, 'test', `reads-${i}.test.ts`), reads(text));
    return { what, file: `test/reads-${i}.test.ts` };
  });
  // Run in the project, and read nothing of it: a repository made and cloned elsewhere, a path that is
  // empty, names from git, a word given to node -e that is also a file's or a directory's name or too long for one, and text that names a file and a git command. A Node that
  // strips no types runs as ever.
  writeFileSync(join(proj, 'test', 'reads-nothing.test.ts'), reads(`import { execFileSync } from '${CP}';\nimport { readdirSync } from 'node:fs';\nimport { throws } from 'node:assert';\ntest('reads nothing', () => { execFileSync('git', ['init', '-q', '--bare', ${JSON.stringify(join(dir, 'other.git'))}]); throws(() => readdirSync('')); execFileSync('git', ['ls-files', 'docs']); execFileSync('git', ['clone', '-q', ${JSON.stringify(join(dir, 'other.git'))}, ${JSON.stringify(join(dir, 'clone'))}], { stdio: 'ignore' }); for (const how of ['-e', '-p', '--eval', '--print']) for (const word of ['docs', 'docs/notes.md', 'a'.repeat(300)]) execFileSync(process.execPath, [how, '1', word]); execFileSync(process.execPath, ['--eval=1', 'docs/notes.md']); execFileSync(process.execPath, ['--no-experimental-strip-types', '-e', '1'], { env: {} }); execFileSync('true', ['{"text": "run git show HEAD:docs/notes.md, or read docs/notes.md"}']); });`));
  const all = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(all.code, 1, all.out);
  assert.doesNotMatch(all.out, /reads-nothing\.test\.ts reads/);
  assert.match(all.out, /\nok \d+ - reads nothing\n/);
  rmSync(join(proj, 'test', 'reads-nothing.test.ts'));
  for (const { what, file } of files) {
    assert.match(summary(all.out), new RegExp(`\\n    ${file.replaceAll('.', '\\.')} reads (docs/notes\\.md|docs/|any file \\(git show\\)), of the class docs in check-scope\\.json, whose "tests" does not name it`), what);
    rmSync(join(proj, file));
  }
  // The test the class names may.
  writeFileSync(join(proj, 'test', 'unit.test.ts'), reads(cases['in the test\'s process']!));
  const named = await quick(t, dir, [], { CALLBOARD_TEST_PROJECT: proj });
  assert.equal(named.code, 0, named.out);
});

/** src/a.ts: two functions, f run by e2e-one and g by e2e-two, as the map the check script writes says. */
const A = 'export function f(): number {\n  return 1;\n}\n\nexport function g(): number {\n  return 2;\n}\n';
const span = (name: string) => [A.indexOf(`function ${name}`), A.indexOf('}\n', A.indexOf(`function ${name}`)) + 1];

test('callboard check keeps the map its full run writes; --quick runs and records what a later change needs, and refuses less than the full check it needs', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  const mapSrc = join(tempDir(t), 'map.json');
  writeFileSync(mapSrc, JSON.stringify({
    version: 2, tests: ['test/e2e-one.test.ts', 'test/e2e-two.test.ts'], incomplete: [],
    files: { 'src/a.ts': [[0, A.length, [0, 1]], [...span('f'), [0]], [...span('g'), [1]]] },
  }));
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    // The full check copies the map the test made to where callboard check asks for it, as test/run.ts writes one.
    'check.js': "const fs = require('node:fs'); if (process.env.CALLBOARD_COVERAGE_MAP) fs.copyFileSync(process.env.MAP_SRC, process.env.CALLBOARD_COVERAGE_MAP); console.log('suite ran');\n",
    'quick.js': "console.log('quick ran: ' + process.argv.slice(2).join(' '));\n",
    'check-scope.json': JSON.stringify(DECL),
    'src/a.ts': A, 'test/e2e-one.test.ts': '', 'test/e2e-two.test.ts': '',
  }, 'scope');
  const main = git(e.repo, 'rev-parse', 'HEAD');
  const full = e.cbRaw({ MAP_SRC: mapSrc }, 'check', '--task', task, '--as', 'claude-author');
  assert.equal(full.status, 0, full.out);
  assert.match(full.out, /callboard check: running `npm run check` on [0-9a-f]{12}, recording a coverage map of the end-to-end files; /);
  assert.match(full.out, /kept the coverage map of the end-to-end files for this commit's code/);
  const [rec] = readChecks(commonGitDir(e.repo)!, main);
  assert.deepEqual(rec!.scope, { kind: 'full' });
  assert.ok(rec!.map && readCoverageMap(commonGitDir(e.repo)!, rec!.map), 'the map is kept under its fingerprint');

  // A change inside g runs e2e-two alone.
  git(e.repo, 'checkout', '-qb', 'feat/demo');
  commit(e.repo, { 'src/a.ts': A.replace('return 2;', 'return 3;') }, 'g');
  const tip = git(e.repo, 'rev-parse', 'HEAD');
  const q = e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.equal(q.status, 0, q.out);
  assert.match(q.out, new RegExp(`running \`node quick\\.js test/e2e-two\\.test\\.ts\` on ${tip.slice(0, 12)}, quick check with 1 end-to-end file, which this commit's change needs; `));
  assert.match(q.out, /quick ran: test\/e2e-two\.test\.ts/);
  const [qrec] = readChecks(commonGitDir(e.repo)!, tip);
  assert.deepEqual({ scope: qrec!.scope, base: qrec!.base, clean: qrec!.clean }, { scope: { kind: 'quick', e2e: ['test/e2e-two.test.ts'] }, base: main, clean: true });

  const said = e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  assert.match(said, new RegExp(`${tip.slice(0, 12)}: its change against main needs the quick check with 1 end-to-end file \\(code \\(changed code run by 1 end-to-end file\\): src/a\\.ts\\)\\. A recorded check covers it: \`node quick\\.js test/e2e-two\\.test\\.ts\` passed on a clean tree`));

  // The engine needs the full check, which --quick refuses; the full check is always there.
  commit(e.repo, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  const refused = e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, new RegExp(`this commit's change against main needs the full check, which --quick does not cover: run callboard check --task ${task.replace('.', '\\.')}\\. Why:\\n  engine \\(always the full check\\): src/engine\\.ts`));
  assert.equal(readChecks(commonGitDir(e.repo)!, git(e.repo, 'rev-parse', 'HEAD')).length, 0, 'nothing ran');
});

test('the scope is measured against the task\'s base, and a PR\'s against its base as polled; where no scope is declared only a full run counts', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    'check.js': "console.log('suite ran');\n", 'quick.js': "console.log('quick ran: ' + process.argv.slice(2).join(' '));\n",
    'check-scope.json': JSON.stringify(DECL), 'src/a.ts': A, 'test/e2e-one.test.ts': '',
  }, 'scope');
  const polled = git(e.repo, 'rev-parse', 'HEAD');
  // A release branch with an engine change main lacks, and a docs-only change on it.
  git(e.repo, 'checkout', '-qb', 'release');
  commit(e.repo, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  git(e.repo, 'checkout', '-qb', 'feat/docs');
  commit(e.repo, { 'docs/notes.md': 'notes\n' }, 'docs');
  const tip = git(e.repo, 'rev-parse', 'HEAD');

  // Against main the engine change is the change's too; against the task's base it is not.
  const wrong = e.cbRaw({}, 'check', '--task', task, '--quick', '--as', 'claude-author');
  assert.notEqual(wrong.status, 0);
  assert.match(wrong.out, /against main needs the full check/);
  const given = e.cbRaw({}, 'check', '--task', task, '--quick', '--base', 'release', '--as', 'claude-author');
  assert.equal(given.status, 0, given.out);
  assert.match(given.out, /quick ran: \n/);
  const [rec] = readChecks(commonGitDir(e.repo)!, tip);
  assert.deepEqual(rec!.scope, { kind: 'quick', e2e: [] });
  // A session has its task's base in its environment, so submit and check measure as the engine does.
  const said = e.cbRaw({ CALLBOARD_CHECK_BASE: 'release' }, 'submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  assert.match(said.out, new RegExp(`${tip.slice(0, 12)}: its change against release needs the quick check, with no end-to-end file .*A recorded check covers it`));
  assert.ok(needView(e.repo, tip, 'release'), 'the scope is declared at the merge base');
  assert.equal(needCommand(task, needView(e.repo, tip, 'release')!), `callboard check --task ${task} --quick --base release`);
  // A quick run never counts where a full one is asked for, as where no scope is declared.
  assert.equal(standingWith(e.repo, tip, null).kind, 'none');
  assert.equal(standingWith(e.repo, tip, needView(e.repo, tip, 'release')).kind, 'passed');

  // A PR into main whose base, as polled, is behind the local main that the release branch came from: measured from the polled
  // base, the engine change is part of the PR's change, so the quick run does not count.
  git(e.repo, 'branch', '-f', 'main', 'release');
  const line = mergeCheck(e.repo, 'feat/docs', 'main', { number: 7, repo: 'acme/demo', head: tip, base: polled, polledAt: null })!;
  assert.match(line, new RegExp(`its change against main at ${polled.slice(0, 12)} needs the full check \\(.*engine \\(always the full check\\): src/engine\\.ts`));
  assert.match(line, /no recorded check covers it\. The check before merging runs the full check/);
  // Measured from the local main instead, it would have been docs only.
  assert.equal(needView(e.repo, tip, 'main')!.need.kind, 'quick');
  const gone = mergeCheck(e.repo, 'feat/docs', 'main', { number: 7, repo: 'acme/demo', head: tip, base: 'f'.repeat(40), polledAt: null })!;
  assert.match(gone, /needs the full check \(cannot tell what it needs: main at f{12}, the PR's base as polled, is not in this repository \(git fetch\)\)/);
});

test('callboard check --quick --base runs the real runner against that base, whatever the session\'s', (t) => {
  const dir = testDir(t);
  const runner = `node --disable-warning=ExperimentalWarning ${join(ROOT, 'test', 'run.ts')} --quick`;
  const proj = project(t, { ...DECL, quick: runner });
  // A release branch that changes an end-to-end file, and a docs-only change on it.
  git(proj, 'checkout', '-qb', 'release', 'main');
  commit(proj, { 'test/e2e-pass.test.ts': `${readFileSync(join(proj, 'test', 'e2e-pass.test.ts'), 'utf8')}// release\n` }, 'release');
  git(proj, 'checkout', '-qb', 'docs-on-release');
  commit(proj, { 'docs/notes.md': 'notes\n' }, 'docs');
  const probe = join(dir, 'probe');
  mkdirSync(probe);
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'src', 'cli.ts'), 'check', '--task', 'demo.1', '--quick', '--base', 'release', '--as', 'claude-author'], {
    cwd: proj, encoding: 'utf8',
    env: { ...inherited(), CALLBOARD_HOME: join(dir, 'home'), CALLBOARD_TEST_TMP: dir, XDG_RUNTIME_DIR: dir, CALLBOARD_TEST_PROJECT: proj, RUNNER_PROBE: probe, CALLBOARD_TEST_CPU_GATE: 'off', CALLBOARD_TASK: 'demo.1', CALLBOARD_CHECK_BASE: 'main' },
  });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.match(summary(out), /\n  end-to-end files: none: the change needs none, and none were named\n  scope: this change needs the quick check, with no end-to-end file \(against release at [0-9a-f]{12}\)\. Why:\n    docs \(no end-to-end file\): docs\/notes\.md\n/);
  assert.ok(!readdirSync(probe).some((n) => n.includes('e2e')), `against main it would have run test/e2e-pass.test.ts: ${readdirSync(probe).join(', ')}`);
  const [rec] = readChecks(commonGitDir(proj)!, git(proj, 'rev-parse', 'HEAD'));
  assert.deepEqual({ scope: rec!.scope, result: rec!.result }, { scope: { kind: 'quick', e2e: [] }, result: 'pass' });
});

test('the Check line\'s command for a PR measures what the line does: from the base as polled, not the branch, which moved', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    'check.js': "console.log('suite ran');\n", 'quick.js': "console.log('quick ran: ' + process.argv.slice(2).join(' '));\n",
    'check-scope.json': JSON.stringify(DECL), 'src/a.ts': A, 'test/e2e-one.test.ts': '',
  }, 'scope');
  const polled = git(e.repo, 'rev-parse', 'HEAD');
  // Local main gains an end-to-end file after the poll; the PR branches from it and changes docs.
  commit(e.repo, { 'test/e2e-two.test.ts': '' }, 'e2e');
  git(e.repo, 'checkout', '-qb', 'feat/docs');
  commit(e.repo, { 'docs/notes.md': 'notes\n' }, 'docs');
  const tip = git(e.repo, 'rev-parse', 'HEAD');
  const line = mergeCheck(e.repo, 'feat/docs', 'main', { number: 8, repo: 'acme/demo', head: tip, base: polled, polledAt: null })!;
  assert.match(line, new RegExp(`its change against main at ${polled.slice(0, 12)} needs the quick check with 1 end-to-end file`));
  const command = /\(callboard check --task <task> (--quick --base \S+)\)/.exec(line)?.[1];
  assert.equal(command, `--quick --base ${polled}`, line);
  assert.deepEqual(needView(e.repo, tip, 'main')!.need, { kind: 'quick', e2e: [] }, 'the branch name would have measured nothing');
  // The command as the line gives it runs what the line says the change needs.
  const ran = e.cbRaw({}, 'check', '--task', task, ...command!.split(' '), '--as', 'lead');
  assert.equal(ran.status, 0, ran.out);
  assert.match(ran.out, /quick ran: test\/e2e-two\.test\.ts\n/);
});

test('a node_modules symlink is no change: a worktree that links it and changes only docs needs the quick check (I198)', (t) => {
  // This repository's own .gitignore and declaration, in a checkout that links another checkout's node_modules, as the lead's verify worktrees do.
  const dir = tempDir(t);
  const modules = tempDir(t);
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 'T');
  commit(dir, { '.gitignore': readFileSync(join(ROOT, '.gitignore'), 'utf8'), 'check-scope.json': readFileSync(join(ROOT, 'check-scope.json'), 'utf8'), 'docs/notes.md': 'notes\n' }, 'init');
  git(dir, 'checkout', '-qb', 'feat');
  symlinkSync(modules, join(dir, 'node_modules'));
  writeFileSync(join(dir, 'docs', 'notes.md'), 'more notes\n');
  const r = scopeFor(dir, null, 'main');
  assert.equal(r.kind, 'scoped');
  if (r.kind !== 'scoped') return;
  assert.deepEqual(r.scope.reasons.map((x) => x.path), ['docs/notes.md']);
  assert.deepEqual(r.scope.need, { kind: 'quick', e2e: [] });
});

test('a branch started from origin\'s base, ahead of a stale local base, is measured from where it started: what origin merged since is not its change (I238)', (t) => {
  const proj = project(t);
  git(proj, 'checkout', '-q', 'main');
  // origin's main has an engine change, merged by another PR; the local main is behind it.
  const origin = join(tempDir(t), 'origin.git');
  git(proj, 'clone', '-q', '--bare', proj, origin);
  git(proj, 'remote', 'add', 'origin', origin);
  commit(proj, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  git(proj, 'push', '-q', 'origin', 'main');
  git(proj, 'fetch', '-q', 'origin');
  git(proj, 'reset', '-q', '--hard', 'HEAD~1');
  // The task's branch starts from origin's tip, as a start makes it, and changes only docs.
  git(proj, 'checkout', '-q', '-B', 'feat', 'origin/main');
  commit(proj, { 'docs/notes.md': 'notes\n' }, 'docs');
  const tip = git(proj, 'rev-parse', 'HEAD');
  assert.notEqual(git(proj, 'rev-parse', 'main'), git(proj, 'rev-parse', 'origin/main'), 'the local main is behind');
  const nv = needView(proj, tip, 'main')!;
  assert.equal(nv.need.kind, 'quick', nv.why.join('\n'));
  assert.equal(nv.base, git(proj, 'rev-parse', 'origin/main'), 'measured from origin\'s main, where the branch started');
});

test('callboard check records what its run left out: a partial pass keeps no coverage map and never covers the commit, and a report it cannot read is still partial', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  const mapSrc = join(tempDir(t), 'map.json');
  writeFileSync(mapSrc, JSON.stringify({ version: 2, tests: ['test/e2e-one.test.ts'], incomplete: [], files: { 'src/a.ts': [[0, A.length, [0]]] } }));
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    'check.js': "const fs = require('node:fs'); fs.copyFileSync(process.env.MAP_SRC, process.env.CALLBOARD_COVERAGE_MAP); if (process.env.LEFT) fs.copyFileSync(process.env.LEFT, process.env.CALLBOARD_CHECK_PARTIAL);\n",
    'check-scope.json': JSON.stringify(DECL), 'src/a.ts': A, 'test/e2e-one.test.ts': '',
  }, 'scope');
  const tip = git(e.repo, 'rev-parse', 'HEAD');
  const records = () => readChecks(commonGitDir(e.repo)!, tip).sort((a, b) => (a.started_at < b.started_at ? -1 : 1));
  /** Runs the check with this report of what it left out ('' for none). */
  const check = (report: string) => {
    const LEFT = report && join(dirname(mapSrc), 'left.json');
    if (LEFT) writeFileSync(LEFT, report);
    return e.cbRaw({ MAP_SRC: mapSrc, LEFT }, 'check', '--task', task, '--as', 'claude-author');
  };

  const partial = { why: 'no sockets', tests: ['test/a.test.ts: one'], files: ['test/e2e-one.test.ts'] };
  const r = check(JSON.stringify(partial));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /recorded for [0-9a-f]{12}: `npm run check` passed in part on a clean tree, leaving out 1 test and 1 test file \(no sockets\) /);
  assert.match(r.out, /callboard check: this run does not cover the commit: it left out what its log names; run it again outside the agent's sandbox/);
  assert.doesNotMatch(r.out, /kept the coverage map/);
  assert.deepEqual({ partial: records()[0]!.partial, map: records()[0]!.map }, { partial, map: null });
  assert.equal(standingWith(e.repo, tip, null).kind, 'partial');
  // A Callboard from before partial runs, such as a watcher not restarted yet, reads only a result of pass or fail: it
  // must pass over this record, which it would otherwise take for a whole pass.
  const dir = join(commonGitDir(e.repo)!, 'callboard-checks', tip);
  const onDisk = JSON.parse(readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.json'))!), 'utf8')) as { result: string };
  assert.ok(onDisk.result !== 'pass' && onDisk.result !== 'fail', `an older reader takes result ${onDisk.result}`);
  assert.equal(records()[0]!.result, 'pass', 'this one reads it back as the pass it was');
  const pr = { number: 8, repo: 'acme/demo', head: tip, base: tip, polledAt: null };
  assert.match(mergeCheck(e.repo, 'main', 'main', pr)!, /passed in part, which does not cover what it left out/);

  // Told something was left out, but not what: partial all the same.
  assert.equal(check('{ not json').status, 0);
  assert.ok(records()[1]!.partial, 'an unreadable report');
  // A long list is cut, so the record stays small enough to be read back.
  const many = Array.from({ length: 5000 }, (_, i) => `test/a.test.ts: test ${i} ${'x'.repeat(50)}`);
  assert.equal(check(JSON.stringify({ why: 'no sockets', tests: many, files: [] })).status, 0);
  assert.equal(records().length, 3);
  assert.match(describeRun(records()[2]!), /leaving out 5000 tests \(no sockets\)/);

  // Nothing left out: the run covers the commit.
  assert.match(check('').out, /kept the coverage map/);
  assert.equal(records()[3]!.partial, undefined);
  assert.equal(standingWith(e.repo, tip, null).kind, 'passed');
});
