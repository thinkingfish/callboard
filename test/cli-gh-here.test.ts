// The fake GitHub answering in the test's own process (fakeGh(e, { here:
// true }), test/gh-here.ts) stands in for the gh program and the child that
// writes: it gives what they give and leaves the files they leave, and a call
// that is to be lost, held, slowed, or not waited for still takes the real
// path, processes and all.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { WriteSpec } from '../src/core/ghwrites.ts';
import { spawnSync } from '../src/spawn.ts';
import { answerHere } from './gh-here.ts';
import { basicInitiative, fakeGh, ROOT, rows, seededConverged, setup, spawned, type Env, type FakeGh } from './helpers.ts';

const URL7 = 'https://github.com/acme/demo/pull/7';
const REPO = 'repos/acme/demo';

/** Every file under a directory, by path, with its text. */
function files(dir: string): Record<string, string> {
  return Object.fromEntries(readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => [join(f.parentPath, f.name).slice(dir.length + 1), readFileSync(join(f.parentPath, f.name), 'utf8')] as const).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A command's outcome as the program gives it and as it is given here, each from the same files, and the files each leaves. */
function bothWays(e: Env, command: { file: string; args: string[]; dir?: string }): { program: unknown; here: unknown } {
  const gh = e.env['FAKE_GH_DIR']!;
  const dirs = [gh, ...(command.dir ? [command.dir] : [])];
  const kept = dirs.map((d, i) => {
    const copy = join(e.dir, `kept-${i}`);
    rmSync(copy, { recursive: true, force: true });
    cpSync(d, copy, { recursive: true });
    return copy;
  });
  const outcome = (r: { status: number | null; out: string; err: string }) => ({ ...r, files: dirs.map(files) });
  const p = spawnSync(command.file, command.args, { cwd: e.repo, env: e.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const program = outcome({ status: p.status, out: p.stdout, err: p.stderr });
  dirs.forEach((d, i) => {
    rmSync(d, { recursive: true });
    cpSync(kept[i]!, d, { recursive: true });
  });
  const h = answerHere({ file: command.file, args: command.args, cwd: e.repo, env: e.env }, e.env);
  assert.ok(h, `answered here: ${command.args.join(' ')}`);
  return { program, here: outcome({ status: h.status, out: h.out, err: h.err }) };
}

/** fakeGh here, with feat/demo on what stands for GitHub and PR #7 open from it. */
function withPr(t: TestContext): { e: Env; gh: FakeGh; head: string } {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  e.git('branch', 'feat/demo');
  e.git('push', '-q', 'origin', 'feat/demo', 'main');
  const head = e.git('rev-parse', 'feat/demo');
  gh.pr(7, {
    head: '@github:feat/demo', checks: 'failing', review: 'CHANGES_REQUESTED', comments: [{ login: 'someone', at: '2026-12-01T10:00:00Z' }, { login: 'app', type: 'Bot', at: '2026-12-01T11:00:00Z' }],
    ci: { run: 77, checked: { head, base: head }, jobs: [{ id: 701, name: 'all', result: 'passed' }] },
  });
  gh.set(7, { title: 'Title', body: 'Body\n', isDraft: true });
  gh.list([]);
  return { e, gh, head };
}

test('each command the fake knows gives the same here as from the program: its status, its output, and the files it leaves', (t) => {
  const { e, gh, head } = withPr(t);
  const body = join(e.dir, 'body.md');
  writeFileSync(body, 'New body\n');
  const same = (...args: string[]) => {
    const { program, here } = bothWays(e, { file: 'gh', args });
    assert.deepEqual(here, program, `gh ${args.join(' ')}`);
    return here as { status: number; out: string };
  };
  const query = 'query { comments(first: 1) latestReviews(last: 5) }';
  const reads: string[][] = [
    ['repo', 'view', 'acme/demo', '--json', 'visibility'], ['api', 'user'], ['api', `${REPO}/git/ref/heads/main`], ['api', `${REPO}/git/ref/heads/none`],
    ['api', `${REPO}/issues/7/comments`, '--paginate', '--slurp'], ['api', REPO], ['api', `${REPO}/rules/branches/main`], ['api', `${REPO}/branches/main/protection`],
    ['api', `${REPO}/check-runs/701/annotations`], ['api', `${REPO}/actions/runs/77`], ['api', `${REPO}/actions/runs/77/jobs?filter=all`, '--paginate', '--slurp'], ['api', `${REPO}/actions/runs/78`],
    ['api', 'graphql', '--paginate', '--slurp', '-f', `query=${query}`, '-f', 'owner=acme', '-f', 'name=demo', '-F', 'number=7'],
    ['pr', 'view', URL7, '--json', 'title'], ['pr', 'view', `${URL7}1`], ['pr', 'list', '--repo', 'acme/demo', '--head', 'feat/demo', '--base', 'main', '--state', 'all', '--json', 'number,url'],
    ['pr', 'list', '--author', '@me', '--json', 'number'], ['pr', 'list', '--search', 'label:x', '--json', 'number'], ['issue', 'list'],
  ];
  const answered = reads.map((a) => same(...a).status);
  assert.deepEqual(answered, [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1, 1]);
  const create = ['pr', 'create', '--repo', 'acme/demo', '--base', 'main', '--head', 'feat/demo', '--title', 'T', '--body-file', body, '--draft'];
  for (const [fail, undo, ...args] of [
    [() => gh.failCreate('no'), () => gh.failCreate(null), ...create], [() => gh.failAfter('create', 'cut'), () => gh.failAfter('create', null), ...create],
    [() => gh.createPrints('odd\n'), () => gh.createPrints(null), ...create],
    [() => gh.fail('down'), () => gh.fail(null), 'api', 'user'], [() => gh.failRef('down'), () => gh.failRef(null), 'api', `${REPO}/git/ref/heads/main`],
  ] as [() => void, () => void, ...string[]][]) {
    fail();
    same(...args);
    undo();
  }
  assert.match(same(...create).out, /pull\/7\n$/);
  same('pr', 'edit', URL7, '--title', 'Newer', '--body-file', body);
  same('pr', 'ready', URL7);
  same('pr', 'comment', URL7, '--body-file', body);
  same('pr', 'merge', URL7, '--squash', '--match-head-commit', 'f'.repeat(40));
  same('pr', 'merge', URL7, '--squash', '--match-head-commit', head);
  assert.deepEqual([gh.view(7).title, gh.view(7).body, gh.view(7)['isDraft'], gh.view(7)['state']], ['Newer', 'New body\n', false, 'MERGED']);
});

test('the child that opens, edits, or marks ready gives the same here: what it read, why it stopped, and what it wrote', (t) => {
  const { e, gh, head } = withPr(t);
  const other = 'f'.repeat(40);
  const body = join(e.dir, 'body.md');
  writeFileSync(body, 'New body\n');
  const list = ['pr', 'list', '--repo', 'acme/demo', '--head', 'feat/demo', '--base', 'main', '--state', 'all', '--json', 'number,url'];
  const open: WriteSpec = {
    kind: 'open', push: ['remote', 'get-url', '--push', 'origin'], head: ['api', `${REPO}/git/ref/heads/feat/demo`], commit: head, list, after: 7,
    create: ['pr', 'create', '--repo', 'acme/demo', '--base', 'main', '--head', 'feat/demo', '--title', 'T', '--body-file', body],
  };
  const view = ['pr', 'view', URL7, '--json', 'title,body,state,isDraft,headRefOid'];
  const ready: WriteSpec = { kind: 'ready', view, commit: head, text: { title: 'Title', body: 'Body\n' }, ready: ['pr', 'ready', URL7] };
  const edit: WriteSpec = { kind: 'body', view, allow: [{ title: 'Title', body: 'Body\n' }], edit: ['pr', 'edit', URL7, '--title', 'Newer', '--body-file', body] };
  const cases: [string, WriteSpec, string | null][] = [
    ['an open after a newer PR', { ...open, after: 6 }, 'newer'], ['an open of another commit', { ...open, commit: other }, 'moved'], ['an open with no such remote', { ...open, push: ['remote', 'get-url', 'none'] }, 'push'],
    ['a ready with other text', { ...ready, text: { title: 'X', body: 'Y' } }, 'changed'], ['a ready of another commit', { ...ready, commit: other }, 'moved'], ['a ready of no PR', { ...ready, view: ['pr', 'view', `${URL7}1`] }, 'view'],
    ['an edit over other text', { ...edit, allow: [{ title: 'X', body: 'Y' }] }, 'changed'],
    ['a ready', ready, null], ['a ready of one that is', ready, 'ready'], ['an edit', edit, null], ['an open', open, null],
  ];
  for (const [name, spec, stop] of cases) {
    const dir = join(e.dir, 'write');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir);
    writeFileSync(join(dir, 'spec.json'), JSON.stringify(spec));
    const { program, here } = bothWays(e, { file: process.execPath, args: [join(ROOT, 'src', 'publishing', 'ghwrite.ts'), dir], dir });
    // Node's warnings are the program's own.
    (program as { err: string }).err = (program as { err: string }).err.replace(/^\(.*\n/gm, '');
    assert.deepEqual(here, program, name);
    assert.equal((JSON.parse(readFileSync(join(dir, 'read.json'), 'utf8')) as { stop?: { at: string } }).stop?.at ?? null, stop, name);
  }
  assert.equal(gh.view(7)['isDraft'], false);
});

test('a plain call to GitHub starts no gh; one that is to be held, lost, slowed, or not waited for does, as does every call once asked', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  // The program says that it ran; what is given here does not start it.
  const ran = join(e.dir, 'ran');
  const program = join(e.dir, 'gh-bin', 'gh');
  writeFileSync(program, readFileSync(program, 'utf8').replace('\nexec', `\necho "$*" >> '${ran}'\nexec`));
  const started = () => {
    const n = existsSync(ran) ? readFileSync(ran, 'utf8').split('\n').filter(Boolean).length : 0;
    rmSync(ran, { force: true });
    return n;
  };
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on');
  seededConverged(e, { task });
  await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1);
  e.cb('tick');
  assert.ok(gh.calls().some((c) => c.startsWith('pr create')) && gh.calls().some((c) => c.startsWith('pr view')), 'GitHub was asked');
  // A tick in a process of its own has no answers given here, and CALLBOARD_TEST_GH=spawn asks for none.
  const programs = spawned(['tick'], e.env) || process.env['CALLBOARD_TEST_GH'] === 'spawn';
  const n = started();
  if (programs) assert.ok(n > 0, 'every call started gh');
  else assert.equal(n, 0, 'and no gh started');

  gh.slow(1);
  e.cb('tick');
  gh.slow(null);
  assert.ok(started() > 0, 'slowed');
  gh.hold('no such call');
  e.cb('tick');
  gh.hold(null);
  assert.ok(started() > 0, 'held');
  gh.lose('merge');
  e.cb('tick');
  rmSync(join(e.env['FAKE_GH_DIR']!, 'lose'));
  assert.ok(started() > 0, 'lost');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '30000';
  e.cb('tick');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  assert.ok(started() > 0, 'not waited for');
  gh.real();
  e.cb('tick');
  assert.ok(started() > 0, 'asked for');
});
