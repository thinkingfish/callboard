// What the tests of a run read of the project (test/reads-preload.ts records
// it), against what check-scope.json says they read. The quick check leaves a
// test out by that declaration (leftOut in src/core/scope.ts), so a test that
// reads more than it says would not run when what it reads changes. Every run
// checks it, and fails, naming the test and the file, until the declaration
// says so. Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classOf, globRe, isUnit, matches, SCOPE_FILE, type ScopeDecl } from '../src/core/scope.ts';

/**
 * What each test file read, by its path in the project: files by their
 * paths, whether they were there or not; a directory's listing as its path
 * and a slash (./ the project's own); and "git show" and the like, which
 * may read any file.
 */
export function readsOf(dir: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const n of readdirSync(dir)) {
    const lines = readFileSync(join(dir, n), 'utf8').split('\n').slice(0, -1).map((l) => JSON.parse(l) as string);
    const file = lines.shift();
    if (file === undefined) continue;
    const mine = out.get(file) ?? new Set();
    out.set(file, mine);
    for (const l of lines) mine.add(l);
  }
  return out;
}

/** The classes whose files an entry may read: a file's own; for a listing, those a new file in the directory could be of; for git, every one. */
function classesRead(entry: string, decl: ScopeDecl): string[] {
  const of = (p: string) => classOf(p, decl)?.name;
  if (entry.startsWith('git ')) return decl.classes.map((c) => c.name);
  const names = entry.endsWith('/') ? ['x', 'x.md'].map((x) => of(entry === './' ? x : `${entry}${x}`)) : [of(entry)];
  return [...new Set(names.filter((n) => n !== undefined))];
}

const shown = (entry: string) => (entry.startsWith('git ') ? `any file (${entry})` : entry);

const some = (list: string[]) => `${list.slice(0, 5).map(shown).join(', ')}${list.length > 5 ? ` and ${list.length - 5} more` : ''}`;

/** What tests read that the declaration does not say they do, a line each. */
export function undeclaredReads(reads: Map<string, Set<string>>, decl: ScopeDecl): string[] {
  const out: string[] = [];
  for (const [test, entries] of [...reads].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const found = new Map<string, string[]>();
    for (const e of [...entries].sort()) {
      for (const name of classesRead(e, decl)) {
        const c = decl.classes.find((k) => k.name === name)!;
        // A class's tests are unit and CLI files: the quick check runs no end-to-end file for it, named there or not.
        if (c.tests && !(c.tests.includes(test) && isUnit(test, decl))) found.set(name, [...(found.get(name) ?? []), e]);
      }
    }
    for (const [name, list] of found) {
      if (!isUnit(test, decl)) {
        out.push(`${test} reads ${some(list)}, of the class ${name} in ${SCOPE_FILE}: a change to it alone runs no end-to-end file, so not this test, whatever "tests" names. Have it read a fixture of its own, or check the file in a unit or CLI test.`);
        continue;
      }
      out.push(`${test} reads ${some(list)}, of the class ${name} in ${SCOPE_FILE}, whose "tests" does not name it: a change to it alone would not run this test. Name the test there, or have it read a file of its own.`);
    }
    for (const a of decl.apart ?? []) {
      // A listing shows any file made there later, so the set covers it when it covers such a file, or names the listing
      // itself (a path or glob ending in a slash): its tests list the directory, and what is in it is nothing to them.
      const covered = (e: string) => e === test || (e.endsWith('/') && a.covers.some((g) => g.endsWith('/') && globRe(g).test(e))) || (!e.startsWith('git ') && matches(e.endsWith('/') ? `${e === './' ? '' : e}any` : e, a.covers));
      const beyond = a.tests.includes(test) ? [...entries].sort().filter((e) => !covered(e)) : [];
      if (beyond.length) out.push(`${test} reads ${some(beyond)}, which "covers" of ${a.name} in ${SCOPE_FILE} does not take in: a change to it alone would not run this test. Add it there, or take the test out of the set.`);
    }
  }
  return out;
}
