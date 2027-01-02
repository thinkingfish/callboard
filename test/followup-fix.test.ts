// Whether a branch has the change a commit made, once a rebase replaced that
// commit (src/followup.ts). What a question does with the answer is in
// test/cli-advice-rebase.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { isIn, makesChange } from '../src/followup.ts';
import { tempDir } from './helpers.ts';

test('a change is found by what it changes, and a git read that fails says neither yes nor no', (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' }).trim();
  const commit = (file: string, text: string) => {
    writeFileSync(join(repo, file), text);
    git('add', file);
    git('commit', '-qm', `Change ${file}`);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-qb', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  commit('a', '1\n');
  git('checkout', '-qb', 'feat');
  const fix = commit('b', '1\n');
  git('checkout', '-q', 'main');
  commit('c', '1\n');
  git('checkout', '-qb', 'merged', fix);
  git('merge', '-q', '--no-edit', 'main');
  const merge = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'feat');
  git('rebase', '-q', 'main');
  const head = git('rev-parse', 'HEAD');

  assert.equal(isIn(repo, fix, fix), true);
  assert.equal(isIn(repo, fix, head), false);
  assert.equal(makesChange(repo, fix, 'main', head), true);
  const other = commit('b', '2\n');
  assert.equal(makesChange(repo, other, 'main', head), false);
  assert.equal(makesChange(repo, merge, 'main', head), false, "a merge's parent is not the merge");

  // Near matches: the same lines but for whitespace, which is the change where it is in a string or an indent; and other bytes.
  git('checkout', '-q', 'main');
  const near = (name: string, text: string) => {
    git('checkout', '-qb', name, 'main');
    return commit('label', text);
  };
  const spaced = near('spaced', 'const label = "a b"\n');
  assert.equal(makesChange(repo, spaced, 'main', near('joined', 'const label = "ab"\n')), false, 'whitespace in a string');
  assert.equal(makesChange(repo, near('indented', '  go()\n'), 'main', near('flat', 'go()\n')), false, 'an indent');
  assert.equal(makesChange(repo, near('bytes', 'a\0b'), 'main', near('others', 'a\0c')), false, 'a binary file');
  git('checkout', '-qb', 'moved', 'main');
  commit('a', '0\n1\n');
  git('cherry-pick', spaced);
  assert.equal(makesChange(repo, spaced, 'main', 'moved'), true, 'and the change itself, rebased');
  git('checkout', '-q', 'feat');

  const gone = '1'.repeat(40);
  assert.equal(isIn(repo, gone, head), false, 'a commit git no longer has is in no other');
  assert.equal(makesChange(repo, gone, 'main', head), false);
  assert.equal(isIn(repo, fix, 'refs/heads/none'), null);
  assert.equal(makesChange(repo, fix, 'none', head), null);
  const nowhere = tempDir(t);
  assert.equal(isIn(nowhere, fix, head), null);
  assert.equal(makesChange(nowhere, fix, 'main', head), null);
});
