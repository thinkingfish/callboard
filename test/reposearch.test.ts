// The console's repository search: how scanRoots walks the developer's roots,
// and the order searchRepos puts its hits in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { run } from '../src/store.ts';
import { scanRoots, searchRepos } from '../src/reposearch.ts';
import { tempDir, type Cleanup } from './helpers.ts';

/** Directories made under root, each a fake repository (a .git directory) when its path ends in `/.git`. */
function tree(root: string, paths: string[]): void {
  for (const p of paths) mkdirSync(join(root, p), { recursive: true });
}

function db(tc: Cleanup): DB {
  return openDb(join(tempDir(tc), 'callboard.db'));
}

test('scanRoots finds repositories down to its depth and never inside a repository', (t) => {
  const root = realpathSync(tempDir(t));
  tree(root, ['alpha/.git', 'alpha/nested/.git', 'group/beta/.git', 'group/deep/gamma/.git', 'empty']);
  // A worktree checkout's .git is a file, and still marks a repository.
  mkdirSync(join(root, 'wt'));
  writeFileSync(join(root, 'wt', '.git'), 'gitdir: /elsewhere\n');
  assert.deepEqual(scanRoots([root]), [join(root, 'alpha'), join(root, 'group/beta'), join(root, 'wt')]);
  assert.deepEqual(scanRoots([root], 3), [join(root, 'alpha'), join(root, 'group/beta'), join(root, 'group/deep/gamma'), join(root, 'wt')]);
  assert.deepEqual(scanRoots([root], 0), []);
});

test('scanRoots returns a root that is itself a repository, and nothing under it', (t) => {
  const root = realpathSync(tempDir(t));
  tree(root, ['.git', 'sub/.git']);
  assert.deepEqual(scanRoots([root]), [root]);
});

test('scanRoots does not descend into hidden or build directories', (t) => {
  const root = realpathSync(tempDir(t));
  const skipped = ['node_modules', 'target', 'vendor', 'dist', 'build', '.hidden'];
  // Each is skipped by name, before its own .git is looked at, at any level.
  tree(root, [...skipped.map((d) => `${d}/.git`), ...skipped.map((d) => `${d}/inner/.git`), ...skipped.map((d) => `group/${d}/.git`), 'group/kept/.git']);
  assert.deepEqual(scanRoots([root]), [join(root, 'group/kept')]);
});

test('scanRoots skips a root that does not exist and merges what the others find', (t) => {
  const a = realpathSync(tempDir(t));
  const b = realpathSync(tempDir(t));
  tree(a, ['one/.git']);
  tree(b, ['two/.git']);
  assert.deepEqual(scanRoots([join(a, 'missing'), b, a, a]), [join(a, 'one'), join(b, 'two')].sort());
});

test('searchRepos ranks names that start with the query, then names that contain it, then paths', (t) => {
  // Alphabetically the three run the other way, so only the rank puts them in this order.
  const found = ['/r/cal/aaa', '/r/bcal', '/r/Calz', '/r/other'];
  const hits = searchRepos(db(t), 'CAL', found);
  assert.deepEqual(hits.map((h) => h.path), ['/r/Calz', '/r/bcal', '/r/cal/aaa']);
});

test('searchRepos breaks a tie by known repositories first, then name, then path', (t) => {
  const d = db(t);
  run(d, "INSERT INTO clients (name) VALUES ('acme')");
  run(d, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', '2026-01-01T00:00:00.000Z')");
  run(d, "INSERT INTO repos (initiative_id, path) VALUES ('demo', '/known/web-zeta')");
  const found = ['/b/web-app', '/a/web-app', '/c/web-beta', '/known/web-zeta'];
  const hits = searchRepos(d, 'web', found);
  assert.deepEqual(hits.map((h) => [h.path, h.known]), [
    ['/known/web-zeta', true],
    ['/a/web-app', false],
    ['/b/web-app', false],
    ['/c/web-beta', false],
  ]);
  assert.deepEqual(hits[0]!.initiatives, [{ id: 'demo', client: 'acme', active: true }]);
});

test('searchRepos needs every word of the query in the name or the path, and ranks a phrase as a whole', (t) => {
  const found = ['/work/api/server', '/work/web/server', '/play/api-server'];
  // "api server" is no name's start or substring, so every hit ranks as a path match: by name, then path.
  assert.deepEqual(searchRepos(db(t), 'api  server', found).map((h) => h.path), ['/play/api-server', '/work/api/server']);
  assert.deepEqual(searchRepos(db(t), '', found).map((h) => h.path), ['/play/api-server', '/work/api/server', '/work/web/server']);
});
