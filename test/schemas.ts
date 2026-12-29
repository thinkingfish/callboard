// The schema fixtures (test/fixtures/schemas): one for each distinct schema
// openDb has created for a new database, which test/migration.test.ts
// upgrades to the current one. This file says what makes two schemas the
// same, for that test and for generate.ts, which writes the fixtures.
// Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

export const FIXTURES = join(import.meta.dirname, 'fixtures', 'schemas');

/** The fixtures' file names, by their numbers. */
export const fixtureNames = () => readdirSync(FIXTURES).filter((f) => f.endsWith('.sql')).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));

/** The statements that make a database's schema, as SQLite keeps them, comments included: a fixture's text. */
export function schemaSql(db: DatabaseSync): string {
  return (db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all() as { sql: string }[])
    .map((r) => `${r.sql};`).join('\n\n');
}

/** A schema's text without its comments and spacing: two schemas are the same when these are. No string in the schema holds "--". */
export const schemaKey = (sql: string): string => sql.replace(/--.*$/gm, '').replace(/\s+/g, ' ').replace(/ ?([(),;]) ?/g, '$1').trim();

/** Each fixture's schemaKey. */
export const fixtureKeys = (): Set<string> => new Set(fixtureNames().map((f) => schemaKey(readFileSync(join(FIXTURES, f), 'utf8'))));
