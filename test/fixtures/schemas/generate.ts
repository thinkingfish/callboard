// Writes one fixture per distinct schema that openDb has created for a new
// database, from every commit on <ref> that changed src/db.ts. The upgrade
// test in test/migration.test.ts opens each one with the current openDb.
// Run it again after a schema change merges:
//   node test/fixtures/schemas/generate.ts origin/main
import { execFileSync } from '../../../src/spawn.ts';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ref = process.argv[2] ?? 'origin/main';
const here = import.meta.dirname;
const root = join(here, '..', '..', '..');
const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const shas = git('log', '--format=%h', '--reverse', ref, '--', 'src/db.ts').split('\n').filter(Boolean);
const work = mkdtempSync(join(tmpdir(), 'cb-schemas-'));
const bySql = new Map<string, string[]>();
try {
  for (const sha of shas) {
    // Each version of src/db.ts imports node: modules and, since b86c43e, its
    // sibling ./clock.ts, which imports only node: modules: each sibling it
    // names is written beside it, from the same commit.
    const dir = join(work, sha);
    mkdirSync(dir);
    const text = git('show', `${sha}:src/db.ts`);
    for (const m of text.matchAll(/from '\.\/([\w-]+\.ts)'/g)) writeFileSync(join(dir, m[1]!), git('show', `${sha}:src/${m[1]}`));
    const src = join(dir, 'db.ts');
    writeFileSync(src, text);
    const { openDb } = (await import(src)) as { openDb: (p: string) => import('node:sqlite').DatabaseSync };
    const db = openDb(join(work, `${sha}.db`));
    const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type DESC, name").all() as { sql: string }[])
      .map((r) => `${r.sql};`).join('\n\n');
    db.close();
    bySql.set(sql, [...(bySql.get(sql) ?? []), sha]);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
for (const f of readdirSync(here)) if (f.endsWith('.sql')) rmSync(join(here, f));
[...bySql].forEach(([sql, from], i) => {
  const date = git('log', '-1', '--format=%cd', '--date=short', from[0]!);
  writeFileSync(join(here, `${String(i + 1).padStart(2, '0')}-${from[0]}.sql`),
    `-- The schema openDb created for a new database at ${from.join(', ')} (${date}).\n` +
    `-- Written by generate.ts from src/db.ts at that commit; do not edit.\n\n${sql}\n`);
});
console.log(`${bySql.size} schemas from ${shas.length} commits on ${ref}`);
