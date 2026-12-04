// The coverage map of a full run's end-to-end tier: test/run.ts loads
// test/coverage-preload.ts into each of the tier's processes when
// CALLBOARD_COVERAGE_MAP names where the map goes (callboard check sets it),
// and merges what they wrote here, once the tier ends, into the map
// src/scope.ts reads (CoverageMap in src/core/scope.ts).
//
// Each function is keyed by its span in its file; a file's functions are
// the union of those any process knew of, each with the test files a
// process of which ran it. A test file a process of which never finished
// writing (it ended without exiting) is incomplete: the map runs it for
// every mapped change.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoverageMap } from '../src/core/scope.ts';

interface Dump {
  file: string;
  done: boolean;
  scripts?: Record<string, [number, number, number][]>;
}

/** The map from the dumps in dir, for a tier that ran these end-to-end files. */
export function mergeCoverage(dir: string, tests: string[]): CoverageMap {
  const index = new Map(tests.map((t, i) => [t, i]));
  const files = new Map<string, Map<string, { start: number; end: number; ran: Set<number> }>>();
  const incomplete = new Set<string>();
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    /* no process wrote: an empty map */
  }
  // A dump cut short as its process was killed names no file: then no file's coverage is known to be complete.
  let broken = false;
  for (const n of names) {
    let d: Dump;
    try {
      d = JSON.parse(readFileSync(join(dir, n), 'utf8')) as Dump;
    } catch {
      broken = true;
      continue;
    }
    const t = index.get(d.file);
    if (t === undefined) continue;
    if (!d.done || !d.scripts) {
      incomplete.add(d.file);
      continue;
    }
    for (const [path, fns] of Object.entries(d.scripts)) {
      let m = files.get(path);
      if (!m) files.set(path, (m = new Map()));
      for (const [start, end, hit] of fns) {
        const key = `${start}:${end}`;
        let f = m.get(key);
        if (!f) m.set(key, (f = { start, end, ran: new Set() }));
        if (hit) f.ran.add(t);
      }
    }
  }
  if (broken) for (const t of tests) incomplete.add(t);
  const out: CoverageMap['files'] = {};
  for (const [path, m] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // The top level first: the widest span that starts first.
    out[path] = [...m.values()].sort((a, b) => a.start - b.start || b.end - a.end).map((f) => [f.start, f.end, [...f.ran].sort((a, b) => a - b)]);
  }
  return { version: 1, tests, incomplete: [...incomplete].sort(), files: out };
}

/** Writes the map of dir's dumps to out. */
export function writeCoverageMap(dir: string, tests: string[], out: string): CoverageMap {
  const map = mergeCoverage(dir, tests);
  writeFileSync(out, JSON.stringify(map));
  return map;
}
