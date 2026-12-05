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
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { basicInitiative, ROOT, setup, tempDir } from './helpers.ts';
import { quick, summary, testDir } from './runner-helpers.ts';
import { commonGitDir, readChecks, readCoverageMap } from '../src/check.ts';
import { needCommand } from '../src/core/check.ts';
import { mergeCheck, needView, standingWith } from '../src/scope.ts';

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
function project(t: Parameters<typeof tempDir>[0]): string {
  const dir = tempDir(t);
  cpSync(join(ROOT, 'test', 'fixtures', 'quick'), dir, { recursive: true });
  // tsc finds @types/node here; git ignores it, so the working tree's scope does not see it.
  symlinkSync(dirname(dirname(dirname(createRequire(import.meta.url).resolve('@types/node/package.json')))), join(dir, 'node_modules'));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 'T');
  commit(dir, { '.gitignore': 'node_modules\n', 'package.json': '{"type": "module", "private": true}\n', 'check-scope.json': JSON.stringify(DECL) }, 'init');
  git(dir, 'checkout', '-qb', 'feat');
  return dir;
}

test('check:quick with no files runs no end-to-end file for a docs-only change and says why; for the engine it says the change needs the full check', async (t) => {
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

  commit(proj, { 'src/engine.ts': 'export const x = 1;\n' }, 'engine');
  const engine = await quick(t, dir, ['test/e2e-pass.test.ts'], { CALLBOARD_TEST_PROJECT: proj, CALLBOARD_TASK: 'demo.1' });
  assert.equal(engine.code, 0, 'the tests it ran passed');
  assert.match(summary(engine.out), /\n    test\/e2e-pass\.test\.ts\n  scope: this change needs the full check \(against main at [0-9a-f]{12}\), which a quick check does not cover: run callboard check --task demo\.1\. Why:\n    engine \(always the full check\): src\/engine\.ts\n    docs \(no end-to-end file\): docs\/notes\.md\n/);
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
  const line = mergeCheck(e.repo, 'feat/docs', 'main', { number: 7, head: tip, base: polled, polledAt: null })!;
  assert.match(line, new RegExp(`its change against main at ${polled.slice(0, 12)} needs the full check \\(.*engine \\(always the full check\\): src/engine\\.ts`));
  assert.match(line, /no recorded check covers it\. The check before merging runs the full check/);
  // Measured from the local main instead, it would have been docs only.
  assert.equal(needView(e.repo, tip, 'main')!.need.kind, 'quick');
  const gone = mergeCheck(e.repo, 'feat/docs', 'main', { number: 7, head: tip, base: 'f'.repeat(40), polledAt: null })!;
  assert.match(gone, /needs the full check \(cannot tell what it needs: main at f{12}, the PR's base as polled, is not in this repository \(git fetch\)\)/);
});
