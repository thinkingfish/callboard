// The coverage map of a full run's end-to-end tier: test/run.ts loads
// test/coverage-preload.ts into each of the tier's processes when
// CALLBOARD_COVERAGE_MAP names where the map goes (callboard check sets it),
// and merges what they wrote here, once the tier ends, into the map
// src/scope.ts reads (CoverageMap in src/core/scope.ts).
//
// Each function is keyed by its span in its file; a file's functions are
// the union of those any process knew of, each with the test files a
// process of which ran it. A test file's coverage is incomplete, and the
// map runs it for every change to mapped code, when a process of it ended
// while its marker said code it ran was not yet written (a signal mid-work,
// or in its start-up; see test/coverage-preload.ts), when its own process
// wrote no dump, or when a dump cannot be read (then every file's is). What
// such a process did write still counts. A process a signal ended while
// idle, with no marker or one that says idle, wrote all it ran: its test file is listed as cut,
// for the summary, and counts as complete. So does one whose marker says its
// unwritten work began after its test's teardown had (markTeardown, which
// also waits for work begun before it to be written): work done once a
// test's body has ended cannot change whether it passed.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CoverageMap } from '../src/core/scope.ts';

interface Dump {
  file: string;
  /** The script and its first argument: the command a process ran. */
  argv?: string[];
  /** Written by the test file's own process. */
  root?: boolean;
  /** True when written at exit; false while running, or when a signal ended it. */
  done: boolean;
  scripts?: Record<string, [number, number, number][]>;
}

/** The file in the coverage directory that says a Callboard home's test has ended its body and is tearing down. */
export function teardownName(home: string): string {
  return `teardown-${createHash('sha256').update(home).digest('hex').slice(0, 24)}`;
}

/**
 * Says, where coverage is recorded, that the test of this home has ended its
 * body, and waits, at most budgetMs, until no process of the home still has
 * work it began before (a hook the fake agent started in the body's last
 * moments, and the fake agent blocked on it), so the cleanup that follows
 * ends only processes that are idle or began their work after this.
 * test/helpers.ts calls it from the test's after hook, before the cleanup,
 * and never from a cleanup the test body calls itself (a test of cleanup
 * asserts what follows it). A process of the home that begins unwritten
 * work once the mark exists says so in its marker. Waiting after the body
 * changes no test's result.
 */
export function markTeardown(home: string, budgetMs = 10_000): void {
  const dir = process.env['CALLBOARD_TEST_COVERAGE'];
  if (!dir) return;
  try {
    writeFileSync(join(dir, teardownName(home)), '');
  } catch {
    return; /* the run's directory is gone */
  }
  const before = `body\n${home}\n`;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const end = Date.now() + budgetMs;
  while (Date.now() < end) {
    let busy = false;
    try {
      for (const n of readdirSync(dir)) {
        if (!n.endsWith('.dirty') || !alive(Number(n.split('-')[0]))) continue;
        try {
          if (readFileSync(join(dir, n), 'utf8').startsWith(before)) {
            busy = true;
            break;
          }
        } catch {
          /* written: gone */
        }
      }
    } catch {
      return;
    }
    if (!busy) return;
    Atomics.wait(pause, 0, 0, 25);
  }
}

/** Whether a process is still running: a marker of one that died stays, and is no work to wait for. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The map from the dumps in dir, for a tier that ran these end-to-end files. */
export function mergeCoverage(dir: string, tests: string[]): CoverageMap {
  const index = new Map(tests.map((t, i) => [t, i]));
  const files = new Map<string, Map<string, { start: number; end: number; ran: Set<number> }>>();
  const incomplete = new Set<string>();
  const cut = new Set<string>();
  const rooted = new Set<string>();
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    /* no process wrote */
  }
  // Each process's marker, if it left one that says it had unwritten work: whether that work began after its test's
  // teardown did. A marker that says idle is no unwritten work.
  const dirty = new Map<string, boolean>();
  for (const n of names.filter((n) => n.endsWith('.dirty'))) {
    let text = '';
    try {
      text = readFileSync(join(dir, n), 'utf8');
    } catch {
      /* gone: read as unwritten work of unknown time */
    }
    if (!text.startsWith('idle\n')) dirty.set(n.slice(0, -'.dirty'.length), text.startsWith('teardown'));
  }
  // A dump cut short as its process was killed names no file: then no file's coverage is known to be complete.
  let broken = false;
  for (const n of names.filter((n) => n.endsWith('.json'))) {
    let d: Dump;
    try {
      d = JSON.parse(readFileSync(join(dir, n), 'utf8')) as Dump;
    } catch {
      broken = true;
      continue;
    }
    const t = index.get(d.file);
    if (t === undefined) continue;
    if (d.root) rooted.add(d.file);
    if (!d.done) {
      const mark = dirty.get(n.slice(0, -'.json'.length));
      (mark === true || (mark === undefined && d.scripts) ? cut : incomplete).add(d.file);
    }
    for (const [path, fns] of Object.entries(d.scripts ?? {})) {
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
  for (const t of tests) if (broken || !rooted.has(t)) incomplete.add(t);
  const out: CoverageMap['files'] = {};
  for (const [path, m] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // The top level first: the widest span that starts first.
    out[path] = [...m.values()].sort((a, b) => a.start - b.start || b.end - a.end).map((f) => [f.start, f.end, [...f.ran].sort((a, b) => a - b)]);
  }
  return { version: 2, tests, incomplete: [...incomplete].sort(), cut: [...cut].filter((f) => !incomplete.has(f)).sort(), files: out };
}

/** Writes the map of dir's dumps to out, a new file (callboard check names one in a directory of its own). */
export function writeCoverageMap(dir: string, tests: string[], out: string): CoverageMap {
  const map = mergeCoverage(dir, tests);
  writeFileSync(out, JSON.stringify(map), { flag: 'wx', mode: 0o600 });
  return map;
}
