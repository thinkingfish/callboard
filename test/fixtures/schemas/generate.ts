// Adds a fixture for each schema that openDb creates for a new database and
// no fixture here has yet (test/schemas.ts says when two are the same): of
// the working tree, or, given main's ref, of every state main has had of
// src/db.ts. test/migration.test.ts upgrades each to the current schema, and
// fails while the current one has no fixture. So a change to the schema runs
//   node test/fixtures/schemas/generate.ts
// and commits the file it adds. If the change's schema moves on before it
// merges, delete the file it added before and run this again; the same goes
// for a merge with a main whose schema changed too. To fill in what main
// had and no change added:
//   node test/fixtures/schemas/generate.ts origin/main
// That follows first parents only, so a schema that existed partway through
// a merged branch, and never on main, gets no fixture; give it no other
// branch, whose first parents are its own commits.
// It never changes or removes a fixture.
import { execFileSync } from '../../../src/spawn.ts';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { FIXTURES, fixtureKeys, fixtureNames, schemaKey, schemaSql } from '../../schemas.ts';

const ref = process.argv[2];
const root = join(import.meta.dirname, '..', '..', '..');
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const have = fixtureKeys();
let next = Math.max(0, ...fixtureNames().map((f) => parseInt(f, 10))) + 1;
const work = mkdtempSync(join(tmpdir(), 'cb-schemas-'));

/** Adds the schema that the db.ts at `src` creates, when no fixture has it: named by the commit, or by its own hash. */
async function add(src: string, id: string, from: { commit: string; date: string } | null): Promise<void> {
  const { openDb } = (await import(src)) as { openDb: (p: string) => DatabaseSync };
  const db = openDb(join(work, `${id}.db`));
  const sql = schemaSql(db);
  db.close();
  const key = schemaKey(sql);
  if (have.has(key)) return;
  have.add(key);
  const name = `${String(next++).padStart(2, '0')}-${from?.commit ?? createHash('sha256').update(key).digest('hex').slice(0, 7)}.sql`;
  writeFileSync(join(FIXTURES, name),
    `-- The schema openDb created for a new database at ${from ? `${from.commit} (${from.date})` : 'the commit that added this file'}.\n` +
    `-- Written by generate.ts from src/db.ts${from ? ' at that commit' : ''}; do not edit.\n\n${sql}\n`);
  console.log(`added ${name}`);
}

try {
  if (!ref) await add(join(root, 'src', 'db.ts'), 'tree', null);
  else {
    for (const line of git('log', '--first-parent', '--format=%h %cs', '--reverse', ref, '--', 'src/db.ts').split('\n').filter(Boolean)) {
      const [commit, date] = line.split(' ') as [string, string];
      // The whole of src/ at the commit: src/db.ts imports other files of it, which import more.
      const dir = join(work, commit);
      mkdirSync(dir);
      git('archive', `--output=${dir}.tar`, commit, 'src');
      execFileSync('tar', ['-xf', `${dir}.tar`, '-C', dir]);
      await add(join(dir, 'src', 'db.ts'), commit, { commit, date });
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
console.log(`${fixtureNames().length} fixtures`);
