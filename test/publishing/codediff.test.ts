// The pure part of the approval dialog's code diff (src/core/codediff.ts):
// which converged commit a body is for, git's numstat and patch split into
// files, and where a large diff is cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../../src/spawn.ts';
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { blockPath, diffFiles, isGenerated, latestConverged, parseNumstat, splitPatch, unquotePath } from '../../src/core/codediff.ts';
import { codeDiff } from '../../src/publishing/codediff.ts';
import { tempDir } from '../helpers.ts';
import type { Round } from '../../src/core/thread.ts';

const round = (n: number, role: string, verdict: Round['verdict'], commit: string): Round => ({
  n, agent: role, role, verdict, branch: 'feat/x', base: 'main', commit, mergeBase: 'mb', repliesTo: null, written: '', body: '', hash: '',
});

test('the latest converged commit is the last reviewer round signed converged', () => {
  assert.equal(latestConverged([]), null);
  assert.equal(latestConverged([round(1, 'reviewer', 'findings', 'a'), round(2, 'author', null, 'b')]), null);
  const rounds = [round(1, 'reviewer', 'converged', 'a'), round(2, 'author', null, 'b'), round(3, 'reviewer', 'converged', 'c'), round(4, 'author', null, 'd'), round(5, 'reviewer', 'findings', 'd')];
  assert.equal(latestConverged(rounds)?.commit, 'c');
});

test('numstat -z: counts, binary files, and renames', () => {
  const z = '3\t1\tsrc/a.ts\0-\t-\timg.png\0' + '0\t0\t\0old name.md\0new name.md\0';
  assert.deepEqual(parseNumstat(z), [
    { path: 'src/a.ts', from: null, added: 3, removed: 1 },
    { path: 'img.png', from: null, added: null, removed: null },
    { path: 'new name.md', from: 'old name.md', added: 0, removed: 0 },
  ]);
  assert.deepEqual(parseNumstat(''), []);
});

const PATCH = [
  'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1,2 +1,2 @@', '-old', '+new', ' same',
  'diff --git a/img.png b/img.png', 'new file mode 100644', 'index 0..3', 'Binary files /dev/null and b/img.png differ',
  'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', 'index 4..0', '--- a/gone.txt', '+++ /dev/null', '@@ -1,3 +0,0 @@', '-1', '-2', '-3',
  '',
].join('\n');
const STATS = [
  { path: 'src/a.ts', from: null, added: 1, removed: 1 },
  { path: 'img.png', from: null, added: null, removed: null },
  { path: 'gone.txt', from: null, added: 0, removed: 3 },
];

test('a patch splits into files: header, then hunk lines, each with its status', () => {
  assert.equal(splitPatch(PATCH).length, 3);
  const { files, cut } = diffFiles(STATS, PATCH, true);
  assert.equal(cut, false);
  assert.deepEqual(files.map((f) => [f.path, f.status, f.binary, f.cut]), [['src/a.ts', 'modified', false, false], ['img.png', 'added', true, false], ['gone.txt', 'deleted', false, false]]);
  assert.deepEqual(files[0]!.header, ['diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts']);
  assert.deepEqual(files[0]!.lines, ['@@ -1,2 +1,2 @@', '-old', '+new', ' same']);
  assert.deepEqual(files[1]!.lines, []);
  assert.equal(files[1]!.header.at(-1), 'Binary files /dev/null and b/img.png differ');
});

test('a large diff is cut off per file and in all, and a patch cut short leaves the files after it unshown', () => {
  let r = diffFiles(STATS, PATCH, true, { total: 100, perFile: 2 });
  assert.equal(r.cut, true);
  assert.deepEqual(r.files.map((f) => [f.lines?.length ?? null, f.cut]), [[2, true], [0, false], [2, true]]);
  r = diffFiles(STATS, PATCH, true, { total: 5, perFile: 100 });
  assert.deepEqual(r.files.map((f) => [f.lines?.length ?? null, f.cut]), [[4, false], [0, false], [1, true]]);
  r = diffFiles(STATS, PATCH, true, { total: 4, perFile: 100 });
  assert.deepEqual(r.files.map((f) => [f.lines?.length ?? null, f.cut]), [[4, false], [0, false], [null, true]]);
  // git stopped mid-way through the third file: its block may be partial, so it is not shown.
  const partial = PATCH.slice(0, PATCH.indexOf('-2'));
  r = diffFiles(STATS, partial, false);
  assert.equal(r.cut, true);
  assert.deepEqual(r.files.map((f) => [f.lines?.length ?? null, f.cut]), [[4, false], [0, false], [null, true]]);
  assert.deepEqual(r.files[2]!.header, []);
});

test('lockfiles and generated files are recognized, ordinary sources are not', () => {
  for (const p of ['package-lock.json', 'web/yarn.lock', 'Cargo.lock', 'go.sum', 'dist/app.js', 'a/b.min.js', 'x.js.map', 'api_pb2.py', 'vendor/lib/x.go']) assert.equal(isGenerated(p), true, p);
  for (const p of ['src/console.ts', 'package.json', 'docs/lock.md', 'distance.ts']) assert.equal(isGenerated(p), false, p);
});

test('a patch block is matched to its file by path, however git prints the path', () => {
  const block = (...l: string[]) => ['diff --git ' + l[0], ...l.slice(1)];
  assert.equal(blockPath(block('a/src/a.ts b/src/a.ts', '--- a/src/a.ts', '+++ b/src/a.ts', '@@ -1 +1 @@')), 'src/a.ts');
  assert.equal(blockPath(block('a/old b/new', 'similarity index 90%', 'rename from old', 'rename to new')), 'new');
  assert.equal(blockPath(block('a/gone b/gone', 'deleted file mode 100644', '--- a/gone', '+++ /dev/null')), 'gone');
  assert.equal(blockPath(block('a/with space b/with space', '--- a/with space\t', '+++ b/with space\t')), 'with space');
  assert.equal(blockPath(block('a/b b/x b/b b/x', 'old mode 100644', 'new mode 100755')), 'b b/x', 'a mode change: from the diff --git line');
  assert.equal(blockPath(block('"a/t\\tab" "b/t\\tab"', 'Binary files "a/t\\tab" and "b/t\\tab" differ')), 't\tab');
  assert.equal(unquotePath('"b/caf\\303\\251\\"q\\\\"'), 'b/café"q\\');
});

test('with real git: a file that became a symlink keeps both halves, and the files after it keep their own lines', async (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  const put = (f: string, text: string) => { mkdirSync(join(repo, f, '..'), { recursive: true }); writeFileSync(join(repo, f), text); };
  put('a', 'a\n');
  put('z', 'z\n');
  put('old name.md', 'one\ntwo\nthree\nfour\n');
  put('run.sh', 'echo\n');
  put('t\tab', 'tab\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  git('checkout', '-q', '-b', 'feat');
  rmSync(join(repo, 'a'));
  symlinkSync('z', join(repo, 'a'));
  put('z', 'z changed\n');
  git('mv', 'old name.md', 'new name.md');
  put('new name.md', 'one\ntwo\nthree\nfour, changed\n');
  chmodSync(join(repo, 'run.sh'), 0o755);
  put('t\tab', 'tab changed\n');
  put('img.bin', '\0\x01binary');
  git('add', '-A');
  git('commit', '-qm', 'change');
  const d = await codeDiff(repo, 'main', git('rev-parse', 'HEAD'));
  if (d.missing !== null) throw new Error(d.missing);
  assert.equal(d.cut, false);
  const rows = d.files.map((f) => [f.path, f.status, f.added, f.removed, f.lines?.filter((l) => /^[-+]/.test(l)) ?? null]);
  assert.deepEqual(rows, [
    ['a', 'deleted', 0, 1, ['-a']],
    ['a', 'added', 1, 0, ['+z']],
    ['img.bin', 'added', null, null, []],
    ['new name.md', 'renamed', 1, 1, ['-four', '+four, changed']],
    ['run.sh', 'modified', 0, 0, []],
    ['t\tab', 'modified', 1, 1, ['-tab', '+tab changed']],
    ['z', 'modified', 1, 1, ['-z', '+z changed']],
  ]);
  assert.ok(d.files[1]!.header.includes('new file mode 120000'), 'the symlink half');
});

test('a patch cut inside the second half of a type change shows that half as cut, and a cut first line marks the file before it', () => {
  const TYPE = [
    'diff --git a/a b/a', 'deleted file mode 120000', 'index 1..0', '--- a/a', '+++ /dev/null', '@@ -1 +0,0 @@', '-target', '\\ No newline at end of file',
    'diff --git a/a b/a', 'new file mode 100644', 'index 0..2', '--- /dev/null', '+++ b/a', '@@ -0,0 +1,3 @@', '+1', '+2', '+3', '',
  ].join('\n');
  const stats = [{ path: 'a', from: null, added: 3, removed: 1 }];
  const whole = diffFiles(stats, TYPE, true);
  assert.deepEqual(whole.files.map((f) => [f.status, f.added, f.removed, f.cut]), [['deleted', 0, 1, false], ['added', 3, 0, false]]);
  assert.equal(whole.cut, false);
  // Cut inside the addition: the deletion shows, the addition is marked cut with no lines.
  let r = diffFiles(stats, TYPE.slice(0, TYPE.indexOf('+2')), false);
  assert.equal(r.cut, true);
  assert.deepEqual(r.files.map((f) => [f.status, f.added, f.removed, f.lines?.length ?? null, f.cut]), [['deleted', 0, 1, 3, false], ['added', 3, 0, null, true]]);
  // Cut at the end of the addition's first line: which file it began is unknown, so the last whole block's file is marked cut.
  r = diffFiles(stats, TYPE.slice(0, TYPE.lastIndexOf('diff --git') + 'diff --git a/a b/a'.length), false);
  assert.equal(r.cut, true);
  assert.deepEqual(r.files.map((f) => [f.status, f.lines?.length ?? null, f.cut]), [['deleted', 3, true]]);
  // Cut before "diff --git" is whole: the fragment ends the deletion's block, which is dropped as partial.
  r = diffFiles(stats, TYPE.slice(0, TYPE.lastIndexOf('diff --git') + 8), false);
  assert.equal(r.cut, true);
  assert.deepEqual(r.files.map((f) => [f.lines, f.cut]), [[null, true]]);
  // Cut inside another file's block: the type change before it is whole.
  const more = [{ ...stats[0]! }, { path: 'z', from: null, added: 1, removed: 1 }];
  r = diffFiles(more, `${TYPE}diff --git a/z b/z\nindex 3..4 100644\n--- a/z\n+++ b/z\n@@ -1 +1 @@\n-z`, false);
  assert.deepEqual(r.files.map((f) => [f.path, f.status, f.cut]), [['a', 'deleted', false], ['a', 'added', false], ['z', 'modified', true]]);
});

test('with real git: a symlink that became a large file, cut off by the byte cap, says the addition is cut, alone or before another file', async (t) => {
  for (const after of [false, true]) {
    const repo = tempDir(t);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.invalid');
    git('config', 'user.name', 'T');
    writeFileSync(join(repo, 'target'), 't\n');
    writeFileSync(join(repo, 'z'), 'z\n');
    symlinkSync('target', join(repo, 'a'));
    git('add', '.');
    git('commit', '-qm', 'init');
    git('checkout', '-q', '-b', 'feat');
    rmSync(join(repo, 'a'));
    writeFileSync(join(repo, 'a'), 'line\n'.repeat(5000));
    if (after) writeFileSync(join(repo, 'z'), 'z changed\n');
    git('add', '-A');
    git('commit', '-qm', 'change');
    const d = await codeDiff(repo, 'main', git('rev-parse', 'HEAD'), { patchBytes: 4096 });
    if (d.missing !== null) throw new Error(d.missing);
    assert.equal(d.cut, true, `cut, with z changed: ${after}`);
    const expect: unknown[] = [['a', 'deleted', 0, 1, false], ['a', 'added', 5000, 0, true]];
    if (after) expect.push(['z', 'modified', 1, 1, true]);
    assert.deepEqual(d.files.map((f) => [f.path, f.status, f.added, f.removed, f.cut]), expect, `with z changed: ${after}`);
  }
});
