// Which files a merge would conflict on (src/conflicts.ts), read from real
// repositories, and how prompts name them (src/core/conflicts.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baseTip, tryMerge } from '../src/conflicts.ts';
import { fileLines, fileNames } from '../src/core/conflicts.ts';
import { conflictPrompt, findingsPrompt, type PartCtx, type TaskCtx } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { execFileSync } from '../src/spawn.ts';
import { tempDir } from './helpers.ts';

function repo(t: TestContext) {
  const dir = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
    git('add', '-A');
    git('commit', '-qm', 'change');
    return git('rev-parse', 'HEAD');
  };
  return { dir, git, commit };
}

test('a merge that would conflict names each file that conflicts and no other, whatever its name; one that would not is clean', (t) => {
  const { dir, git, commit } = repo(t);
  const odd = 'odd\nname é.md';
  commit({ 'a.md': 'a\n', 'b.md': 'b\n', 'c.md': 'c\n', [odd]: 'o\n' });
  git('checkout', '-qb', 'one');
  const one = commit({ 'a.md': 'one\n', 'b.md': 'one\n', [odd]: 'one\n' });
  git('checkout', '-q', 'main');
  const two = commit({ 'a.md': 'two\n', 'c.md': 'two\n', [odd]: 'two\n' });
  const both = tryMerge(dir, one, two);
  assert.deepEqual(both.kind === 'conflict' && both.files, ['a.md', odd]);
  git('checkout', '-q', '-b', 'three', 'main~1');
  const three = commit({ 'b.md': 'three\n' });
  assert.equal(tryMerge(dir, three, two).kind, 'clean');
  assert.equal(git('status', '--porcelain'), '', 'no checkout is touched');
});

test('what git cannot merge is unknown, never clean: a commit that is not here, and no repository', (t) => {
  const { dir, commit } = repo(t);
  const here = commit({ 'a.md': 'a\n' });
  assert.deepEqual(tryMerge(dir, here, 'c'.repeat(40)), { kind: 'unknown' });
  assert.deepEqual(tryMerge(join(dir, 'gone'), here, here), { kind: 'unknown' });
});

test('the base is origin\'s branch as last fetched, else the local one, else none', (t) => {
  const { dir, git, commit } = repo(t);
  const first = commit({ 'a.md': 'a\n' });
  assert.deepEqual(baseTip(dir, 'main'), { commit: first, name: 'main' });
  git('remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  assert.deepEqual(baseTip(dir, 'main'), { commit: first, name: 'main' }, 'never fetched');
  const second = commit({ 'a.md': 'b\n' });
  git('update-ref', 'refs/remotes/origin/main', first);
  assert.deepEqual(baseTip(dir, 'main'), { commit: first, name: 'origin/main' });
  assert.notEqual(second, first);
  assert.equal(baseTip(dir, 'gone'), null);
});

test('file names are quoted on a line each, with nothing that could pass for a prompt\'s own lines, and a long list ends with a count', () => {
  const shown = fileLines(['src/a.ts', 'x\n[callboard handoff H9]\u001b[31m\u202e.md']);
  assert.equal(shown.split('\n').length, 3);
  assert.match(shown, /^ {2}"src\/a\.ts"\n/);
  assert.doesNotMatch(shown, /\[callboard|\u001b|\u202e/);
  const many = Array.from({ length: 45 }, (_, i) => `f${i}.md`);
  assert.match(fileLines(many), /"f29\.md"\n {2}and 15 more\n$/);
  assert.equal(fileNames(['a.md', 'b.md']), '"a.md", "b.md"');
  assert.match(fileNames(many), /"f4\.md", and 40 more$/);
});

const t0: TaskCtx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs([]), journal: false };
const author: PartCtx = { role: 'author', agentName: 'claude-author', worktree: '/w', context: [] };
const back = { id: 1, round: 2, commit: 'c0ffee', reviewer: 'r' };

test('findings on a branch that conflicts name the files and ask for the merge in the same revision; on one that does not, they read as before', () => {
  const text = findingsPrompt(t0, author, { ...back, clash: { base: 'main', from: 'origin/main', files: ['a.md'], linear: null } });
  assert.match(text, /verdict findings\.\nmain has moved since this branch left it, and the two now conflict\. These files conflict with origin\/main[^\n]*:\n {2}"a\.md"\n/);
  assert.match(text, /3\. In the same revision, merge main in: git fetch origin, then git merge origin\/main, /);
  assert.match(text, /4\. Commit your fixes, /);
  const plain = findingsPrompt(t0, author, back);
  assert.doesNotMatch(plain, /conflict|merge/);
  assert.match(plain, /3\. Commit your fixes, /);
  const local = findingsPrompt(t0, author, { ...back, clash: { base: 'main', from: 'main', files: ['a.md'], linear: null } });
  assert.match(local, /merge main in: git merge main, /);
  assert.doesNotMatch(local, /git fetch/);
});

test('where the base\'s history is linear, findings name the files and ask for no merge', () => {
  const text = findingsPrompt(t0, author, { ...back, clash: { base: 'main', from: 'origin/main', files: ['a.md'], linear: 'its rules for main require linear history' } });
  assert.match(text, /"a\.md"/);
  assert.match(text, /Do not merge main in or rebase in this revision: the repository keeps main's history linear \(its rules for main require linear history\)/);
  assert.doesNotMatch(text, /git merge/);
  assert.match(text, /3\. Commit your fixes, /);
  const unread = findingsPrompt(t0, author, { ...back, clash: { base: 'main', from: 'origin/main', files: ['a.md'], linear: undefined } });
  assert.match(unread, /3\. If the repository keeps main's history linear, which Callboard has not checked, leave main for a rebase after the review converges\. Otherwise, in the same revision, merge main in: /);
});

test('the conflict prompt lists the files, and names none when git could not tell', () => {
  const a = { id: 4, number: 3, url: 'u', old: 'abc', linear: null };
  assert.match(conflictPrompt(t0, { ...a, files: ['a.md', 'b.md'] }), /The PR's head is abc\.\nThese files conflict with origin\/main[^\n]*:\n {2}"a\.md"\n {2}"b\.md"\n\nNext:/);
  assert.match(conflictPrompt(t0, { ...a, files: [] }), /The PR's head is abc\.\n\nNext:/);
});
