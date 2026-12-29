// The schema fixtures' generator (test/fixtures/schemas/generate.ts), run in
// a small repository of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';

test("the generator adds the working tree's schema when no file has it, and never one that history had", (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo, encoding: 'utf8' });
  for (const f of ['test/fixtures/schemas/generate.ts', 'test/schemas.ts']) cpSync(join(ROOT, f), join(repo, f));
  const fixtures = join(repo, 'test', 'fixtures', 'schemas');
  const generate = (...a: string[]) => {
    execFileSync(process.execPath, [join(fixtures, 'generate.ts'), ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return readdirSync(fixtures).filter((f) => f.endsWith('.sql')).sort();
  };
  const commit = (cols: string) => {
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'db.ts'), `import { DatabaseSync } from 'node:sqlite';
export function openDb(path: string) { const db = new DatabaseSync(path); db.exec('CREATE TABLE a (${cols})'); return db; }\n`);
    git('add', '.');
    git('commit', '-qm', cols);
  };
  git('init', '-q', '-b', 'main');
  commit('one');
  const [first, ...none] = generate();
  assert.deepEqual(none, []);
  assert.match(readFileSync(join(fixtures, first!), 'utf8'), /CREATE TABLE a \(one\);/);
  commit('one, two');
  const both = generate();
  assert.equal(both.length, 2);
  assert.deepEqual(generate(), both, 'a second run adds nothing');
  // The first file is no longer needed: once deleted, it stays gone, also when a ref is given, which once meant its history.
  rmSync(join(fixtures, first!));
  const left = both.filter((f) => f !== first);
  assert.deepEqual(generate(), left);
  assert.deepEqual(generate('main'), left);
});
