// Adds a fixture for the schema that openDb creates for a new database now,
// when no fixture here has it yet (test/schemas.ts says when two are the
// same). test/migration.test.ts upgrades each fixture to the current schema,
// and fails while the current one has none. So a change to the schema runs
//   node test/fixtures/schemas/generate.ts
// and commits the file it adds, then runs that test, which names each older
// file whose upgrade steps the others all take: delete those in the same
// change. If the change's schema moves on before it merges, delete the file
// it added before and run this again; the same goes for a merge with a main
// whose schema changed too.
// It reads no history, so it never brings a deleted fixture back, and it
// never changes or removes one.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../../../src/db.ts';
import { FIXTURES, fixtureKeys, fixtureNames, schemaKey, schemaSql } from '../../schemas.ts';

const db = openDb(':memory:');
const sql = schemaSql(db);
db.close();
const key = schemaKey(sql);
if (!fixtureKeys().has(key)) {
  const next = Math.max(0, ...fixtureNames().map((f) => parseInt(f, 10))) + 1;
  // Named by the schema's own hash: the commit it will have on main is not known yet.
  const name = `${String(next).padStart(2, '0')}-${createHash('sha256').update(key).digest('hex').slice(0, 7)}.sql`;
  writeFileSync(join(FIXTURES, name),
    '-- The schema openDb created for a new database at the commit that added this file.\n' +
    `-- Written by generate.ts from src/db.ts; do not edit.\n\n${sql}\n`);
  console.log(`added ${name}`);
}
console.log(`${fixtureNames().length} fixtures`);
