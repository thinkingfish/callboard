// The merge a CI run asked for by Callboard makes in its runner
// (.github/merge-checked.sh), against real repositories: a stand-in for
// GitHub, and the shallow checkout of one branch that actions/checkout makes.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { tempDir } from './base.ts';

const SCRIPT = resolve(import.meta.dirname, '..', '.github', 'merge-checked.sh');
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.com'];

interface Hub {
  dir: string;
  git: (...args: string[]) => string;
  /** Commits files on a new branch from a commit, and gives the commit. */
  branch: (name: string, from: string, files: Record<string, string>) => string;
  /** Runs the script in a fresh shallow checkout of a branch. */
  run: (branch: string, env: { BASE?: string; AFTER?: string }, fetch?: string[]) => { status: number | null; out: string; git: (...args: string[]) => string; dir: string };
}

function hub(t: TestContext, format = 'sha1'): Hub & { root: string } {
  const dir = tempDir(t);
  const at = (cwd: string) => (...args: string[]) => execFileSync('git', [...ID, ...args], { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const repo = join(dir, 'github');
  execFileSync('git', ['init', '-q', `--object-format=${format}`, '-b', 'main', repo], { env: ENV });
  const git = at(repo);
  const branch: Hub['branch'] = (name, from, files) => {
    git('checkout', '-q', '-B', name, from);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(repo, f), text);
    git('add', '.');
    git('commit', '-qm', name);
    return git('rev-parse', 'HEAD');
  };
  writeFileSync(join(repo, 'shared.txt'), 'one\n');
  git('add', '.');
  git('commit', '-qm', 'root');
  let n = 0;
  return {
    dir, git, branch, root: git('rev-parse', 'HEAD'),
    run(name, env, fetch = []) {
      const work = join(dir, `work-${++n}`);
      execFileSync('git', ['clone', '-q', '--depth', '1', '--branch', name, `file://${repo}`, work], { env: ENV, stdio: 'ignore' });
      if (fetch.length) at(work)('fetch', '-q', 'origin', ...fetch);
      const r = spawnSync(SCRIPT, [], { cwd: work, env: { ...ENV, BASE: '', AFTER: '', ...env }, encoding: 'utf8' });
      return { status: r.status, out: `${r.stdout}${r.stderr}`, git: at(work), dir: work };
    },
  };
}

const notice = (out: string) => /^::notice title=callboard check::(.*)$/m.exec(out)?.[1] ?? null;

test('the run checks out its branch merged into the base asked for, base first, and names both', (t) => {
  const h = hub(t);
  const head = h.branch('feat', h.root, { 'feat.txt': 'f\n' });
  const base = h.branch('main', h.root, { 'main.txt': 'm\n' });
  const r = h.run('feat', { BASE: base });
  assert.equal(r.status, 0, r.out);
  assert.equal(notice(r.out), `head ${head} merged with base ${base}`);
  assert.equal(r.git('log', '-1', '--format=%P'), `${base} ${head}`);
  assert.ok(existsSync(join(r.dir, 'feat.txt')) && existsSync(join(r.dir, 'main.txt')));
  assert.equal(r.git('status', '--porcelain'), '');
});

test('with a commit to merge first, that one goes in as a squash would, and the notice names it and the tree it gives', (t) => {
  const h = hub(t);
  const first = h.branch('first', h.root, { 'first.txt': '1\n' });
  const head = h.branch('feat', h.root, { 'feat.txt': 'f\n' });
  const base = h.branch('main', h.root, { 'main.txt': 'm\n' });
  const r = h.run('feat', { BASE: base, AFTER: first });
  assert.equal(r.status, 0, r.out);
  const [step, second] = r.git('log', '-1', '--format=%P').split(' ');
  assert.equal(second, head);
  assert.equal(r.git('log', '-1', '--format=%P', step!), base, 'the first step has the base as its only parent');
  assert.equal(notice(r.out), `head ${head} merged with base ${base} after ${first} giving tree ${r.git('rev-parse', `${step}^{tree}`)}`);
  for (const f of ['first.txt', 'feat.txt', 'main.txt']) assert.ok(existsSync(join(r.dir, f)), f);
});

test('only a full commit ID is taken, and a bad one is not repeated', (t) => {
  const h = hub(t);
  const base = h.branch('main', h.root, { 'main.txt': 'm\n' });
  h.branch('feat', h.root, { 'feat.txt': 'f\n' });
  for (const bad of ['', 'main', base.slice(0, 12), base.toUpperCase(), `${base}\n`, `${base}\nmain`, `main\n${base}`, `${base} `, `$(touch ${join(h.dir, 'ran')})`, `--upload-pack=touch ${join(h.dir, 'ran')}`, 'g'.repeat(40), `${base}0`]) {
    const r = h.run('feat', { BASE: bad });
    assert.notEqual(r.status, 0, JSON.stringify(bad));
    assert.match(r.out, /::error::the base asked for is not a full commit ID/);
    assert.equal(notice(r.out), null);
    if (bad.trim()) assert.ok(!r.out.includes(bad), 'the value is not printed');
  }
  for (const bad of ['main', `${base}\nmain`]) assert.match(h.run('feat', { BASE: base, AFTER: bad }).out, /::error::the commit to merge first is not a full commit ID/);
  assert.equal(existsSync(join(h.dir, 'ran')), false);
});

test('a commit on none of the repository\'s branches is refused, as is an ID that is no commit', (t) => {
  const h = hub(t);
  h.branch('feat', h.root, { 'feat.txt': 'f\n' });
  const base = h.branch('main', h.root, { 'main.txt': 'm\n' });
  // As a fork's commit is on GitHub: there, and on no branch of this repository.
  const loose = h.git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'loose');
  h.git('update-ref', 'refs/pull/9/head', loose);
  h.git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  for (const env of [{ BASE: loose }, { BASE: base, AFTER: loose }, { BASE: h.git('rev-parse', `${base}^{tree}`) }, { BASE: 'a'.repeat(40) }]) {
    const r = h.run('feat', env);
    assert.notEqual(r.status, 0);
    assert.match(r.out, /::error::.* is on no branch of this repository/);
    assert.equal(notice(r.out), null);
  }
});

test('an ID that only leads to a commit is refused: an abbreviation as long as a full SHA-1, and an annotated tag', (t) => {
  const long = hub(t, 'sha256');
  const [first, base] = [long.branch('first', long.root, { 'first.txt': '1\n' }), long.branch('main', long.root, { 'main.txt': 'm\n' })];
  long.branch('feat', long.root, { 'feat.txt': 'f\n' });
  assert.equal(long.run('feat', { BASE: base, AFTER: first }).status, 0, 'a full SHA-256 is taken');
  const h = hub(t);
  const main = h.branch('main', h.root, { 'main.txt': 'm\n' });
  h.git('tag', '-a', 'v1', '-m', 'v1', main);
  const tag = h.git('rev-parse', 'v1');
  // The tag's object is in the clone: a branch's tip that is tagged brings it.
  h.branch('feat', main, { 'feat.txt': 'f\n' });
  for (const r of [long.run('feat', { BASE: base, AFTER: first.slice(0, 40) }), long.run('feat', { BASE: base.slice(0, 40) }), h.run('feat', { BASE: tag }, ['refs/tags/v1']), h.run('feat', { BASE: main, AFTER: tag }, ['refs/tags/v1'])]) {
    assert.notEqual(r.status, 0);
    assert.match(r.out, /::error::.* is not the full ID of a commit/);
    assert.equal(notice(r.out), null);
  }
});

test('a merge that conflicts fails, at either step, and names no commits as checked', (t) => {
  const h = hub(t);
  const first = h.branch('first', h.root, { 'shared.txt': 'first\n' });
  h.branch('feat', h.root, { 'shared.txt': 'feat\n' });
  const base = h.branch('main', h.root, { 'main.txt': 'm\n' });
  const moved = h.branch('moved', base, { 'shared.txt': 'moved\n' });
  const plain = h.run('feat', { BASE: moved });
  assert.notEqual(plain.status, 0);
  assert.match(plain.out, /::error::this branch conflicts with the base \(shared\.txt\)/);
  const step = h.run('feat', { BASE: moved, AFTER: first });
  assert.match(step.out, /::error::the commit to merge first conflicts with the base \(shared\.txt\)/);
  const second = h.run('feat', { BASE: base, AFTER: first });
  assert.match(second.out, /::error::this branch conflicts with the base and the commit merged first \(shared\.txt\)/);
  for (const r of [plain, step, second]) assert.equal(notice(r.out), null);
  assert.equal(readFileSync(join(second.dir, 'shared.txt'), 'utf8'), 'feat\n');
});
