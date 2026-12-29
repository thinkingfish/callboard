// The schema fixtures' generator (test/fixtures/schemas/generate.ts), run in
// a small repository of its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { ROOT, tempDir } from './helpers.ts';

test("the generator adds a file for each schema main has had, and none for one that only a merged branch's own commits had", (t) => {
  const repo = tempDir(t);
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  for (const f of ['test/fixtures/schemas/generate.ts', 'test/schemas.ts', 'src/spawn.ts']) cpSync(join(ROOT, f), join(repo, f));
  const fixtures = join(repo, 'test', 'fixtures', 'schemas');
  const generate = (...a: string[]) => {
    execFileSync(process.execPath, [join(fixtures, 'generate.ts'), ...a], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return readdirSync(fixtures).filter((f) => f.endsWith('.sql')).sort();
  };
  const schema = (cols: string) => {
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'db.ts'), `import { DatabaseSync } from 'node:sqlite';
export function openDb(path: string) { const db = new DatabaseSync(path); db.exec('CREATE TABLE a (${cols})'); return db; }\n`);
  };
  const commit = (cols: string) => {
    schema(cols);
    git('add', 'src');
    git('commit', '-qm', cols);
    return git('rev-parse', '--short', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const first = commit('one');
  git('switch', '-qc', 'topic');
  commit('one, partway');
  commit('one, two');
  git('switch', '-q', 'main');
  git('merge', '-q', '--no-ff', '-m', 'Merge topic', 'topic');
  const merge = git('rev-parse', '--short', 'HEAD');
  const had = [`01-${first}.sql`, `02-${merge}.sql`];
  assert.deepEqual(generate('main'), had);
  assert.deepEqual(generate('main'), had, 'a second run adds nothing');
  // With no ref, the working tree's: a change to the schema commits its fixture before main has it.
  schema('one, two, three');
  const files = generate();
  assert.deepEqual(files.slice(0, 2), had);
  assert.equal(files.length, 3);
});
