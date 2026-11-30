// The pure part of the approval dialog's code diff (src/core/codediff.ts):
// which converged commit a body is for, git's numstat and patch split into
// files, and where a large diff is cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diffFiles, isGenerated, latestConverged, parseNumstat, splitPatch } from '../src/core/codediff.ts';
import type { Round } from '../src/core/thread.ts';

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
