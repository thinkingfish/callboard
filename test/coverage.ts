// The coverage map of a full run's end-to-end tier: test/run.ts loads
// test/coverage-preload.ts into each of the tier's processes when
// CALLBOARD_COVERAGE_MAP names where the map goes (callboard check sets it),
// and merges what they wrote here, once the tier ends, into the map
// src/scope.ts reads (CoverageMap in src/core/scope.ts).
//
// Each function is keyed by its span in its file; a file's functions are
// the union of those any process knew of, each with the test files a
// process of which ran it. A process a signal ended counts with what it
// wrote last (test/coverage-preload.ts), and its test file is listed as cut.
// One that wrote nothing but its start (a hook killed with its session, in
// its first moments) is taken to run what another process of its test file
// ran that started the same command (script and first argument) and exited;
// with none, its test file is incomplete: the map runs it for every mapped
// change.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoverageMap } from '../src/core/scope.ts';

interface Dump {
  file: string;
  /** The script and its first argument: the command a process ran. */
  argv?: string[];
  /** True when written at exit; false while running, or ended by a signal. */
  done: boolean;
  scripts?: Record<string, [number, number, number][]>;
}

/** The map from the dumps in dir, for a tier that ran these end-to-end files. */
export function mergeCoverage(dir: string, tests: string[]): CoverageMap {
  const index = new Map(tests.map((t, i) => [t, i]));
  const files = new Map<string, Map<string, { start: number; end: number; ran: Set<number> }>>();
  const incomplete = new Set<string>();
  const cut = new Set<string>();
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json'));
  } catch {
    /* no process wrote: an empty map */
  }
  // A dump cut short as its process was killed names no file: then no file's coverage is known to be complete.
  let broken = false;
  const command = (d: Dump) => `${d.file}\0${(d.argv ?? []).join('\0')}`;
  const exited = new Set<string>();
  const unwritten: Dump[] = [];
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
    if (!d.scripts) {
      unwritten.push(d);
      continue;
    }
    if (d.done) exited.add(command(d));
    else cut.add(d.file);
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
  for (const d of unwritten) (exited.has(command(d)) ? cut : incomplete).add(d.file);
  if (broken) for (const t of tests) incomplete.add(t);
  const out: CoverageMap['files'] = {};
  for (const [path, m] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // The top level first: the widest span that starts first.
    out[path] = [...m.values()].sort((a, b) => a.start - b.start || b.end - a.end).map((f) => [f.start, f.end, [...f.ran].sort((a, b) => a - b)]);
  }
  return { version: 1, tests, incomplete: [...incomplete].sort(), cut: [...cut].filter((f) => !incomplete.has(f)).sort(), files: out };
}

/** Writes the map of dir's dumps to out. */
export function writeCoverageMap(dir: string, tests: string[], out: string): CoverageMap {
  const map = mergeCoverage(dir, tests);
  writeFileSync(out, JSON.stringify(map));
  return map;
}
