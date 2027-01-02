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
  const commit = (file: string, text: string | Buffer) => {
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
  assert.equal(makesChange(repo, fix, { from: 'main', head: head }, []), true);
  const other = commit('b', '2\n');
  assert.equal(makesChange(repo, other, { from: 'main', head: head }, []), false);
  assert.equal(makesChange(repo, merge, { from: 'main', head: head }, []), false, "a merge's parent is not the merge");

  // Near matches: the same lines but for whitespace, which is the change where it is in a string or an indent; and other bytes.
  git('checkout', '-q', 'main');
  const near = (name: string, text: string | Buffer) => {
    git('checkout', '-qb', name, 'main');
    return commit('label', text);
  };
  const spaced = near('spaced', 'const label = "a b"\n');
  assert.equal(makesChange(repo, spaced, { from: 'main', head: near('joined', 'const label = "ab"\n') }, []), false, 'whitespace in a string');
  assert.equal(makesChange(repo, near('indented', '  go()\n'), { from: 'main', head: near('flat', 'go()\n') }, []), false, 'an indent');
  assert.equal(makesChange(repo, near('bytes', 'a\0b'), { from: 'main', head: near('others', 'a\0c') }, []), false, 'a binary file');
  const latin = near('latin', Buffer.from('caf\xe9\n', 'latin1'));
  assert.equal(makesChange(repo, latin, { from: 'main', head: near('grave', Buffer.from('caf\xe8\n', 'latin1')) }, []), false, 'text that is not UTF-8');
  assert.equal(makesChange(repo, latin, { from: 'main', head: latin }, []), true);
  git('checkout', '-qb', 'moved', 'main');
  commit('a', '0\n1\n');
  git('cherry-pick', spaced);
  assert.equal(makesChange(repo, spaced, { from: 'main', head: 'moved' }, []), true, 'and the change itself, rebased');
  git('checkout', '-q', 'feat');

  // Made, taken back, and made again: the branch's history has the change without the last one, which alone is the fix.
  git('checkout', '-qb', 'again', 'main');
  commit('tries', '3\n');
  const point = git('rev-parse', 'HEAD');
  commit('tries', '5\n');
  const back = commit('tries', '3\n');
  const fixed = commit('tries', '5\n');
  const [under, at] = [[{ from: 'main', head: `${fixed}^` }], [{ from: 'main', head: back }]];
  assert.equal(makesChange(repo, fixed, { from: 'main', head: back }, at), false, 'not submitted yet');
  assert.equal(makesChange(repo, fixed, { from: 'main', head: back }, [{ from: 'main', head: point }, ...under]), false, 'the point was made before the first of them');
  assert.equal(makesChange(repo, fixed, { from: 'main', head: fixed }, [...at, ...under]), true);
  assert.equal(makesChange(repo, fixed, { from: 'main', head: fixed }, [{ from: 'none', head: back }]), null, 'an unread series settles nothing');
  git('checkout', '-q', 'feat');

  const gone = '1'.repeat(40);
  assert.equal(isIn(repo, gone, head), false, 'a commit git no longer has is in no other');
  assert.equal(makesChange(repo, gone, { from: 'main', head: head }, []), false);
  assert.equal(isIn(repo, fix, 'refs/heads/none'), null);
  assert.equal(makesChange(repo, fix, { from: 'none', head: head }, []), null);
  const nowhere = tempDir(t);
  assert.equal(isIn(nowhere, fix, head), null);
  assert.equal(makesChange(nowhere, fix, { from: 'main', head: head }, []), null);
});
