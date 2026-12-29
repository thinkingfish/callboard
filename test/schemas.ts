// The schema fixtures (test/fixtures/schemas): the current schema, and the
// few that main had before whose upgrades to it take every upgrade step
// (test/migration.test.ts, which names a file that is no longer needed).
// This file says what makes two schemas the same, for that test and for
// generate.ts, which writes the fixtures.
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

/** What SQL quotes, kept as it is: a string or a name, a doubled quote inside it included. */
const QUOTED = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]/.source;
const COMMENT_OR_SPACE = new RegExp(`(${QUOTED})|--.*|/\\*[^]*?\\*/|\\s+`, 'g');
const SPACE = new RegExp(`(${QUOTED})|\\s*([(),;])\\s*|\\s+`, 'g');

/** A schema's text without the comments and spacing outside its quotes: two schemas are the same when these are. */
export const schemaKey = (sql: string): string => sql
  .replace(COMMENT_OR_SPACE, (_, quoted?: string) => quoted ?? ' ')
  .replace(SPACE, (_, quoted?: string, mark?: string) => quoted ?? mark ?? ' ')
  .trim();

/** Each fixture's schemaKey. */
export const fixtureKeys = (): Set<string> => new Set(fixtureNames().map((f) => schemaKey(readFileSync(join(FIXTURES, f), 'utf8'))));
