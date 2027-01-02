// npm run test:changed and npm run test:area (test/run.ts, test/changed.ts)
// on a small repository: what a change picks, from which commit, and what a
// run leaves for the next pick. The pure rule is in test/pick.test.ts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { commonGitDir, writeCiTasks } from '../src/check.ts';
import type { CheckRecord } from '../src/core/check.ts';
import { parseScopeDecl, type ScopeDecl } from '../src/core/scope.ts';
import { ROOT, tempDir } from './base.ts';
import { asAreas } from './areas.ts';
import { readFailed, readRecords } from './blocks.ts';
import { pickChanged, startOf } from './changed.ts';
import { copyProject, quick, recordCosts, testDir } from './runner-helpers.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function put(cwd: string, files: Record<string, string>): void {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(cwd, f, '..'), { recursive: true });
    writeFileSync(join(cwd, f), text);
  }
}
function commit(cwd: string, files: Record<string, string>, msg: string): string {
  put(cwd, files);
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-qm', msg);
  return git(cwd, 'rev-parse', 'HEAD');
}
function init(dir: string): string {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 't@example.invalid');
  git(dir, 'config', 'user.name', 'T');
  return dir;
}

/** A check recorded for a commit, as callboard check writes one. */
function recorded(repo: string, at: string, o: Partial<CheckRecord> = {}, name = '1-1'): void {
  const r: CheckRecord = {
    commit: at, clean: true, unclean: null, result: 'pass', exit: 0, signal: null, command: 'npm run check', started_at: '2026-12-30T10:00:00Z', finished_at: '2026-12-30T10:01:00Z',
    duration_ms: 60_000, log: '/log', task: 'demo.1', by: null, scope: { kind: 'full' }, ...o,
  };
  put(join(commonGitDir(repo)!, 'callboard-checks', at), { [`${name}.json`]: JSON.stringify(o.partial ? { ...r, result: 'partial' } : r) });
}

test('a change is measured from the nearest commit with a recorded pass that holds the base; a dirty, partial, or failed run is none', (t) => {
  const repo = init(tempDir(t));
  const base = commit(repo, { a: '1' }, 'base');
  git(repo, 'checkout', '-qb', 'feat');
  const [one, two] = [commit(repo, { a: '2' }, 'one'), commit(repo, { a: '3' }, 'two')];
  const from = (from = base, again = false) => startOf(repo, from, again).commit;
  assert.equal(from(), base, 'no pass: the merge base');
  recorded(repo, two, { clean: false, unclean: 'uncommitted changes: a' }, '1-1');
  recorded(repo, two, { partial: { why: 'no socket', tests: ['t'], files: [] } }, '2-1');
  assert.equal(from(), base);
  recorded(repo, one);
  assert.equal(from(), one);
  recorded(repo, two, { started_at: '2026-12-30T11:00:00Z' }, '3-1');
  assert.equal(from(), two);
  assert.equal(from(base, true), one, 'a check of a commit that passed before picks what it did then');
  recorded(repo, two, { started_at: '2026-12-30T12:00:00Z', result: 'fail', exit: 1 }, '4-1');
  assert.equal(from(), one, 'its latest run counts');
  // main moves on, and the branch takes it in.
  git(repo, 'checkout', '-q', 'main');
  const moved = commit(repo, { b: '1' }, 'main moves on');
  git(repo, 'checkout', '-q', 'feat');
  git(repo, 'merge', '-q', '--no-edit', 'main');
  assert.equal(from(moved), moved, 'no pass has seen what main brought');
  const merged = git(repo, 'rev-parse', 'HEAD');
  recorded(repo, merged);
  assert.equal(from(moved), merged);
});

const PAINT = (more = '') => `export function mix(x: number): string {\n  if (x === 1) {\n    return 'one';\n  }\n${more}  return 'none';\n}\n`;
const SEVEN = (say: string) => `  if (x === 7) {\n    return '${say}';\n  }\n`;
/** A test file's text; up is the way from its directory to test/. */
const testing = (name: string, body: string, extra = '', up = './') => `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { mix } from '${up}../src/paint.ts';\nimport { ran } from '${up}ran.ts';\n${extra}\ntest('${name}', async () => {\n  await ran('${name}');\n  ${body}\n});\n`;
const areas = (paint: string[]) => JSON.stringify({
  areas: [
    { name: 'paint', about: 'mixing paint', source: ['src/paint.ts', 'test/ran.ts'], tests: paint },
    { name: 'wood', about: 'sawing wood', source: ['src/wood.ts'], tests: ['test/cli-pass.test.ts', 'test/unit.test.ts'] },
  ],
  shared: [], core: ['test/core.test.ts'], unseen: {}, unrecorded: [], lightSeconds: 2, testsPerBlock: 1,
});
const DECL = {
  quick: 'npm run check:quick --',
  unit: ['test/**/*.test.ts', '!test/**/e2e-*.test.ts', '!test/**/fixtures/**'],
  picks: true,
  classes: [
    { name: 'docs', check: 'quick', paths: ['docs/**'], tests: ['test/unit.test.ts'] },
    { name: 'code', check: 'map', paths: ['src/**/*.ts', 'test/**'] },
  ],
};

/** A repository with areas: a test of each, one of them heavy, and a branch to change; and what runs its runner. */
function world(t: TestContext) {
  const dir = testDir(t);
  const proj = init(copyProject(tempDir(t)));
  for (const f of ['e2e-fail', 'e2e-pass']) rmSync(join(proj, 'test', `${f}.test.ts`));
  commit(proj, {
    '.gitignore': 'node_modules\n', 'check-scope.json': JSON.stringify(DECL), 'src/paint.ts': PAINT(), 'src/wood.ts': 'export const wood = 1;\n',
    'test/areas.json': areas(['test/core.test.ts', 'test/paint.test.ts']),
    'test/core.test.ts': testing('core', 'assert.ok(true);'),
    'test/paint.test.ts': testing('paint', "assert.equal(mix(1), 'one');\n  if (process.env['FAIL_PAINT']) assert.fail('told to');"),
  }, 'init');
  git(proj, 'checkout', '-qb', 'feat');
  const cost = (heavy: number) => ({ cpu: heavy, took: heavy });
  const run = (args: string[], mode: '--changed' | '--quick' | '--area' | 'full' = '--changed', env: NodeJS.ProcessEnv = {}) => {
    recordCosts(dir, proj, { 'test/core.test.ts': cost(0.001), 'test/paint.test.ts': cost(0.01), 'test/unit.test.ts': cost(0.01), 'test/cli-pass.test.ts': cost(0.5), 'test/cli-seven.test.ts': cost(0.5) });
    return quick(t, dir, args, { CALLBOARD_TEST_PROJECT: proj, CI: '', GITHUB_ACTIONS: '', ...env }, mode);
  };
  return { dir, proj, run, common: commonGitDir(proj)! };
}

test('a commit that changes only a block an earlier one added runs the heavy test that came with it; --list runs nothing', async (t) => {
  const { proj, run, common } = world(t);
  // Commit A adds a block, and a heavy test of it.
  put(proj, { 'src/paint.ts': PAINT(SEVEN('seven')), 'test/cli-seven.test.ts': testing('seven', "assert.match(mix(7), /seven/);"), 'test/areas.json': areas(['test/core.test.ts', 'test/paint.test.ts', 'test/cli-seven.test.ts']) });
  const a = commit(proj, {}, 'A');
  const first = await run([]);
  assert.equal(first.code, 0, first.out);
  assert.deepEqual(first.ran, ['core', 'paint', 'seven']);
  assert.match(first.out, /\n {2}picked for what changed since the merge base with main, [0-9a-f]{12} \(no commit since has a recorded pass\):\n/);
  assert.match(first.out, /\n {4}test\/cli-seven\.test\.ts \(changed\)\n/);
  assert.match(first.out, /\n {2}areas: paint whole \(3\)\n {2}areas not run: wood\n/);
  assert.deepEqual([...readRecords(common, ['test/cli-seven.test.ts', 'test/unit.test.ts']).keys()], ['test/cli-seven.test.ts'], 'each file that ran is recorded');
  recorded(proj, a);

  // B changes the block, not committed yet: against the merge base it is new code, which no record speaks of.
  put(proj, { 'src/paint.ts': `// Paint.\n${PAINT(SEVEN('seven!'))}`, 'test/new.test.ts': testing('new', 'assert.ok(mix(2));') });
  const list = await run(['--list']);
  assert.equal(list.code, 0, list.out);
  assert.deepEqual(list.ran, []);
  assert.match(list.out, new RegExp(`^what changed since ${a.slice(0, 12)}, which passed \\(npm run check, 2026-12-30T10:01:00Z\\), picks 4 of the 6 test files:\\n`));
  assert.match(list.out, /\n {2}test\/new\.test\.ts \(changed\)\n/);
  assert.match(list.out, /\n {2}test\/cli-seven\.test\.ts \(ran src\/paint\.ts:6\)\n/);
  assert.match(list.out, /\n {2}changed blocks no test of theirs is known to run: 1 \(src\/paint\.ts:after 0\)\n/);
  assert.match(list.out, /\n {2}tests with no record of what they run: 3\n/);
  assert.match(list.out, /\n {2}cost: 0\.5 core-minutes, and 1 file whose cost is not known\n/);
});

test('a file that failed runs again until it passes whole; a run of some of its tests clears neither that nor its record', async (t) => {
  const { proj, run, common } = world(t);
  const top = git(proj, 'rev-parse', '--show-toplevel');
  commit(proj, { 'src/paint.ts': PAINT(SEVEN('seven')) }, 'change');
  assert.equal((await run([])).code, 0);
  const was = readRecords(common, ['test/paint.test.ts']).get('test/paint.test.ts');
  assert.ok(was?.['src/paint.ts']);
  const failed = await run([], '--changed', { FAIL_PAINT: '1' });
  assert.notEqual(failed.code, 0);
  assert.deepEqual(readFailed(common, top), ['test/paint.test.ts']);
  // Patterns that match no test: the run passes, having run none.
  for (const [args, env] of [[['--test-name-pattern=none such', 'test/paint.test.ts'], {}], [['test/paint.test.ts'], { NODE_OPTIONS: '--test-name-pattern=none-such' }]] as const) {
    const some = await run([...args], 'full', env);
    assert.equal(some.code, 0, some.out);
    assert.deepEqual(readFailed(common, top), ['test/paint.test.ts']);
    assert.deepEqual(readRecords(common, ['test/paint.test.ts']).get('test/paint.test.ts'), was);
  }
  recorded(proj, commit(proj, { 'docs/a.md': 'a\n' }, 'docs'));
  put(proj, { 'docs/a.md': 'b\n' });
  assert.match((await run(['--list'])).out, /\n {2}test\/paint\.test\.ts \(failed since the last pass\)\n {2}test\/unit\.test\.ts \(reads docs\)\n {2}areas:/);
  const again = await run([]);
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(again.ran, ['paint', 'unit']);
  assert.deepEqual(readFailed(common, top), []);
});

test('a file that left a test out for lack of sockets keeps its failure and its record; one that skipped a test keeps its failure and adds to its record', async (t) => {
  const { proj, run, common } = world(t);
  const top = git(proj, 'rev-parse', '--show-toplevel');
  const file = 'test/paint.test.ts';
  const sockets = `import { noSockets } from '${join(ROOT, 'test', 'sockets.ts')}';\ntest('one', async (t) => {\n  if (process.env['LEAVES_OUT'] && noSockets(t)) return;\n  mix(1);\n  if (process.env['FAIL_PAINT']) assert.fail('told to');\n});\n`;
  const skips = `test('two', { skip: !!process.env['SKIP'] }, () => {\n  mix(2);\n});\n`;
  commit(proj, { [file]: testing('paint', 'assert.ok(true);', `${sockets}${skips}`), 'src/paint.ts': PAINT(SEVEN('seven')) }, 'change');
  const lines = () => readRecords(common, [file]).get(file)!['src/paint.ts']!.ran;
  assert.equal((await run([file], 'full')).code, 0);
  assert.deepEqual(lines(), [1, 5, 8, 9], 'mix(1) and mix(2) ran all but the block of the seven');
  await run([file], 'full', { FAIL_PAINT: '1' });
  assert.deepEqual(readFailed(common, top), [file]);
  const skipped = await run([file], 'full', { SKIP: '1' });
  assert.equal(skipped.code, 0, skipped.out);
  assert.deepEqual(lines(), [1, 5, 8, 9], 'what the skipped test ran stays');
  assert.deepEqual(readFailed(common, top), [file], 'the test it skipped may be the one that failed');
  const refused = await run([file], 'full', { NODE_OPTIONS: `--require=${join(ROOT, 'test', 'fixtures', 'refuse-listen.cjs')}`, RUNNER_LISTEN: 'EPERM', LEAVES_OUT: '1' });
  assert.match(refused.out, /Suite passed in part/);
  assert.deepEqual(readFailed(common, top), [file]);
  assert.deepEqual(lines(), [1, 5, 8, 9]);
  assert.equal((await run([file], 'full')).code, 0);
  assert.deepEqual(readFailed(common, top), []);
});

test("a developer's settings for git diff change no pick, and a file whose diff cannot be read is a block of its own", (t) => {
  const repo = init(tempDir(t));
  const file = 'src/paint.ts';
  const base = commit(repo, { [file]: PAINT(SEVEN('seven')), 'src/bin.ts': 'a\0b\n' }, 'base');
  const older = commit(repo, { [file]: `// Paint.\n// More.\n${PAINT(SEVEN('seven'))}` }, 'another text of it');
  const blob = git(repo, 'rev-parse', `${older}:${file}`);
  git(repo, 'reset', '-q', '--hard', base);
  // What the test ran, in the other text: the line that returns 'seven', two lines further on.
  put(commonGitDir(repo)!, { 'callboard-checks/blocks/seven.json': JSON.stringify({ version: 1, files: { [file]: { blob, ran: [8, 8], inner: [] } } }) });
  put(repo, { [file]: PAINT(SEVEN('seven!')) });
  const d = asAreas(areas(['test/seven.test.ts']));
  const picked = () => pickChanged({ project: repo, base, decl: parseScopeDecl(JSON.stringify(DECL)) as ScopeDecl, areas: { ...d, core: [] }, suite: ['test/seven.test.ts'], named: [], cost: new Map(), again: false })!.pick;
  const same = () => assert.deepEqual([[...picked().files], picked().unknown], [[['test/seven.test.ts', 'ran src/paint.ts:6']], []]);
  same();
  for (const [key, value] of [['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.interHunkContext', '9']] as const) {
    git(repo, 'config', key, value);
    same();
    git(repo, 'config', '--unset', key);
  }
  put(repo, { 'src/bin.ts': 'a\0c\n' });
  assert.deepEqual(picked().unknown, [{ path: 'src/bin.ts', at: 'a diff that cannot be read', tests: [] }]);
});

test('the quick check of a task whose full check CI runs is a pick, and tells callboard check what it ran; any other runs every unit and CLI file', async (t) => {
  const { proj, run, common } = world(t);
  const from = git(proj, 'rev-parse', 'HEAD');
  const head = commit(proj, { 'src/paint.ts': PAINT(SEVEN('seven')) }, 'change');
  const asked = (what: string) => join(proj, '..', `${what}.json`);
  const env = { CALLBOARD_TASK: 'demo.1', CALLBOARD_CHECK_PARTIAL: asked('partial'), CALLBOARD_CHECK_LEFT: asked('left'), CALLBOARD_CHECK_PICK: asked('pick') };
  const told = (what: string) => JSON.parse(readFileSync(asked(what), 'utf8')) as unknown;
  t.after(() => ['left', 'pick'].forEach((w) => rmSync(asked(w), { force: true })));
  const here = await run([], '--quick', env);
  assert.deepEqual(here.ran, ['cli', 'core', 'paint', 'unit'], here.out);
  assert.doesNotMatch(here.out, /picked for/);
  assert.throws(() => told('pick'));

  writeCiTasks(common, { 'demo.1': { passed: null } });
  const old = await run([], '--quick', { ...env, CALLBOARD_CHECK_PICK: '' });
  assert.deepEqual(old.ran, ['cli', 'core', 'paint', 'unit'], 'a callboard check from before picks would not record one');
  // Its commit passed before: a check of it again picks what it did, not what changed since itself.
  recorded(proj, head);
  const ci = await run(['test/unit.test.ts'], '--quick', env);
  assert.equal(ci.code, 0, ci.out);
  assert.deepEqual(ci.ran, ['core', 'paint', 'unit']);
  assert.match(ci.out, /\n {2}picked for what changed since the merge base with main, .*:\n {4}test\/unit\.test\.ts \(named\)\n/);
  assert.deepEqual([told('pick'), told('left')], [{ from, e2e: [] }, ['test/cli-pass.test.ts']]);
});

/** Tests in directories of their own, two by the same name, and one in a fixture's directory. */
const NESTED = {
  'test/paint/mix.test.ts': testing('paint-mix', "assert.equal(mix(1), 'one');", '', '../'),
  'test/paint/cli-mix.test.ts': testing('paint-cli', 'assert.ok(true);', '', '../'),
  'test/wood/mix.test.ts': testing('wood-mix', "assert.equal(mix(2), 'none');", '', '../'),
  'test/wood/fixtures/shop/test/no.test.ts': testing('fixture', 'assert.ok(true);', '', '../../../../'),
};

test('a test in a subdirectory runs in the tier its name gives, in a full run and a quick check; one in a fixture directory does not', async (t) => {
  const { proj, run } = world(t);
  commit(proj, NESTED, 'nested');
  for (const mode of ['full', '--quick'] as const) {
    const r = await run([], mode);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(r.ran, ['cli', 'core', 'paint', 'paint-cli', 'paint-mix', 'unit', 'wood-mix'], mode);
    if (mode === 'full') assert.match(r.out, /\n {4}unit files: 5, passed in \d+s\n {4}CLI files: 2, passed in \d+s\n/);
  }
});

test('a glob over every directory takes in no test of a fixture directory, and one that takes in nothing else matches no file', async (t) => {
  const { proj, run } = world(t);
  commit(proj, NESTED, 'nested');
  const all = await run(['test/**/*mix.test.ts', 'test/**/no.test.ts'], 'full');
  assert.equal(all.code, 2, all.out);
  assert.match(all.out, /^no test file matches: test\/\*\*\/no\.test\.ts \(/m);
  const some = await run(['test/**/*.test.ts'], 'full');
  assert.equal(some.code, 0, some.out);
  assert.deepEqual(some.ran, ['cli', 'core', 'paint', 'paint-cli', 'paint-mix', 'unit', 'wood-mix']);
});

test('two tests by the same name in different directories keep their own times and records', async (t) => {
  const { dir, proj, run, common } = world(t);
  commit(proj, NESTED, 'nested');
  const files = ['test/paint/mix.test.ts', 'test/wood/mix.test.ts'];
  const r = await run(files, 'full');
  assert.equal(r.code, 0, r.out);
  const [times] = Object.values(JSON.parse(readFileSync(join(dir, 'callboard-test-times.json'), 'utf8')) as Record<string, Record<string, number>>);
  assert.ok(files.every((f) => times![f]! > 0), JSON.stringify(times));
  // Line 3 returns 'one', which only the first asks for.
  const ranLine3 = files.map((f) => {
    const lines = readRecords(common, [f]).get(f)!['src/paint.ts']!.ran;
    return lines.some((n, i) => i % 2 === 0 && n <= 3 && lines[i + 1]! >= 3);
  });
  assert.deepEqual(ranLine3, [true, false]);
});

test('a changed test in a subdirectory is picked, by itself and with its area, and is no changed block', async (t) => {
  const { proj, run } = world(t);
  const at = commit(proj, { ...NESTED, 'test/areas.json': areas(['test/core.test.ts', 'test/paint.test.ts', 'test/paint/mix.test.ts']) }, 'nested');
  recorded(proj, at);
  put(proj, { 'test/wood/mix.test.ts': `${NESTED['test/wood/mix.test.ts']}// more\n` });
  const list = await run(['--list']);
  assert.match(list.out, / of the 7 test files:\n/);
  assert.match(list.out, /\n {2}test\/wood\/mix\.test\.ts \(changed\)\n/);
  assert.doesNotMatch(list.out, /changed blocks/);
  assert.deepEqual((await run(['paint'], '--area')).ran, ['core', 'paint', 'paint-mix']);
});

test('test:area lists the areas, and runs one whole by its name', async (t) => {
  const { run } = world(t);
  const list = await run([], '--area');
  assert.equal(list.code, 0, list.out);
  assert.deepEqual(list.ran, []);
  assert.match(list.out, /^paint +2 test files, 0\.0 core-minutes: mixing paint\nwood +2 test files, 0\.5 core-minutes: sawing wood\n/);
  const wood = await run(['wood'], '--area');
  assert.equal(wood.code, 0, wood.out);
  assert.deepEqual(wood.ran, ['cli', 'unit']);
  const none = await run(['glue'], '--area');
  assert.equal(none.code, 2);
  assert.match(none.out, /no area is named glue: paint, wood/);
});

test('this repository names the commands', () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(scripts['test:changed'], 'node --disable-warning=ExperimentalWarning test/run.ts --changed');
  assert.equal(scripts['test:area'], 'node --disable-warning=ExperimentalWarning test/run.ts --area');
});
