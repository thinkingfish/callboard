// callboard check and submit where CI runs the full check (check.full ci): a
// quick check of a change that needs the full one, what its record counts
// for, and a journal's close built on CI's pass; the list of such tasks a
// pass leaves for them; and a run that was stopped, wherever checks run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commonGitDir, readChecks, readCiTasks, writeCiTasks } from '../src/check.ts';
import { describeRun } from '../src/core/check.ts';
import { mergeCheck, needView, standingWith } from '../src/scope.ts';
import { basicInitiative, seededPair, setup, type tempDir } from './helpers.ts';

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
const NARROW = { ...DECL, unit: ['test/*.test.ts', '!test/e2e-*.test.ts'], classes: DECL.classes.map((c) => (c.name === 'docs' ? { ...c, tests: ['test/unit.test.ts'] } : c)) };

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function commit(cwd: string, files: Record<string, string>, msg: string): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(cwd, f, '..'), { recursive: true });
    writeFileSync(join(cwd, f), text);
  }
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', msg);
}

/** A repository whose branch changes the engine, with a full check that passes unless FAIL is set; a commit's full run, and what it needs. */
function engineBranch(t: Parameters<typeof tempDir>[0], decl: object = NARROW) {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme', {}) });
  commit(e.repo, {
    'package.json': JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }),
    'check.js': "process.exit(process.env.FAIL ? 1 : 0);\n",
    'quick.js': "const fs = require('node:fs'); if (process.env.LEAVES) fs.writeFileSync(process.env.CALLBOARD_CHECK_LEFT, process.env.LEAVES); if (process.env.PICKS) fs.writeFileSync(process.env.CALLBOARD_CHECK_PICK, process.env.PICKS);\n",
    'check-scope.json': JSON.stringify(decl), 'src/engine.ts': '', 'test/unit.test.ts': '', 'test/other.test.ts': '',
  }, 'scope');
  git(e.repo, 'checkout', '-qb', 'feat/engine');
  commit(e.repo, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  const head = () => git(e.repo, 'rev-parse', 'HEAD');
  const full = (env: Record<string, string> = {}) => e.cbRaw(env, 'check', '--task', task, '--as', 'claude-author');
  return { e, task, head, full, need: () => needView(e.repo, head(), 'main')!.need };
}
const DOCS_ONLY = { kind: 'quick', e2e: [], left: ['test/other.test.ts'] };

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

test('where the quick command picks its own files, the record names the commit the pick started from and what it ran, and covers only a change it ran everything for', (t) => {
  const { e, task, head } = engineBranch(t, { ...NARROW, picks: true });
  const common = commonGitDir(e.repo)!;
  commit(e.repo, { 'test/e2e-one.test.ts': '' }, 'an end-to-end file');
  const from = git(e.repo, 'rev-parse', 'HEAD~1');
  const quickRun = (pick: unknown, left: string[], ...files: string[]) => {
    const r = e.cbRaw({ PICKS: JSON.stringify(pick), LEAVES: JSON.stringify(left) }, 'check', '--task', task, '--quick', ...files, '--as', 'claude-author');
    return { ...r, rec: readChecks(common, head()).sort((a, b) => (a.started_at < b.started_at ? 1 : -1))[0]! };
  };
  assert.match(quickRun({}, []).out, /needs the full check, which --quick does not cover/, 'where this machine runs the full check, a pick is no check');

  writeCiTasks(common, { [task]: { passed: null } });
  const r = quickRun({ from, e2e: ['test/e2e-one.test.ts'] }, ['test/other.test.ts'], 'test/unit.test.ts');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /running `node quick\.js test\/unit\.test\.ts` on /, 'a unit file may be named too');
  assert.equal(r.rec.from, from);
  assert.deepEqual(r.rec.scope, { kind: 'quick', e2e: ['test/e2e-one.test.ts'], left: ['test/other.test.ts'], ci: true });
  assert.equal(standingWith(e.repo, head(), needView(e.repo, head(), 'main')).kind, 'rest-to-ci');
  assert.match(e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author'), new RegExp(`The recorded check leaves the rest to CI: .*, picked for what changed since ${from.slice(0, 12)}`));

  // A change that needs only a quick check: the pick covers it when it ran all of that, and otherwise leaves the rest to CI.
  git(e.repo, 'checkout', '-q', '-b', 'feat/docs', 'main');
  commit(e.repo, { 'docs/a.md': 'a\n' }, 'docs');
  const need = needView(e.repo, head(), 'main')!;
  assert.deepEqual(need.need, DOCS_ONLY);
  const base = git(e.repo, 'rev-parse', 'main');
  assert.equal(quickRun({ from: base, e2e: [] }, ['test/other.test.ts', 'test/unit.test.ts']).status, 0);
  assert.equal(standingWith(e.repo, head(), need).kind, 'rest-to-ci');
  const whole = quickRun({ from: base, e2e: [] }, ['test/other.test.ts']);
  assert.deepEqual(whole.rec.scope, DOCS_ONLY);
  assert.equal(standingWith(e.repo, head(), need).kind, 'passed');
  // What a session wrote there that is no pick names no commit.
  assert.equal(quickRun({ from: 'main; rm', e2e: [] }, ['test/other.test.ts']).rec.from, undefined);
  // Nor does a record a session changed: it reads as one that names none.
  const dir = join(common, 'callboard-checks', head());
  for (const wrong of [1, 'main; rm', { slice: 1 }]) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) writeFileSync(join(dir, f), JSON.stringify({ ...JSON.parse(readFileSync(join(dir, f), 'utf8')) as object, from: wrong }));
    const read = readChecks(common, head());
    assert.ok(read.length > 1);
    for (const r of read) assert.doesNotMatch(describeRun(r), /picked for/);
  }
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

test("the whole Check line of a journal's close lets no record built on CI's pass be reused once the PR targets a base CI did not test, though its head contains that base", (t) => {
  const { e, task, head } = engineBranch(t);
  const release = git(e.repo, 'rev-parse', 'main');
  // CI passed on the head merged with main, which moved on past release.
  const tested = git(e.repo, 'commit-tree', `${release}^{tree}`, '-p', release, '-m', 'main moves on');
  const passed = { head: head(), base: tested, run: '9' };
  commit(e.repo, { 'docs/journal/a.md': 'closed\n' }, 'close');
  writeCiTasks(commonGitDir(e.repo)!, { [task]: { passed } });
  assert.equal(e.cbRaw({ LEAVES: JSON.stringify(['test/other.test.ts']) }, 'check', '--task', task, '--quick', '--as', 'claude-author').status, 0);
  const line = (base: string, baseRef: string) => mergeCheck(e.repo, 'feat/engine', 'main', { number: 7, repo: 'acme/demo', head: head(), base, baseRef, polledAt: null, passed }, { kind: 'ci', from: 'repo x', since: '2026-12-30' })!;
  const retargeted = line(release, 'release');
  assert.match(retargeted, /needs the full check/);
  assert.doesNotMatch(retargeted, /reuse|builds on|need not wait/);
  assert.match(line(tested, 'main'), /need not wait/, 'on the base CI tested, the close still spares the wait');
});
