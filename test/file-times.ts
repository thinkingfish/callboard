// What test/run.ts remembers of each test file between runs, so that the
// unit phase can start its longest files first: how long each took the last
// time it passed, less the time the CPU gate held it (test/cpugate.ts), whose
// holds come and go with the machine's load.
//
// The times are kept in one file beside the admission log, under
// $XDG_RUNTIME_DIR (callboard-test-times.json), by project: every worktree of
// a repository shares its times, and a project inside one (a test's fixture)
// keeps its own. Two runs that end at once may each write the file whole; the
// last one's times stand, and the other's files keep their earlier times.
// Its name does not end in .test.ts, so the suite does not run it.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { FileTime } from './tier-times.ts';

export const TIMES_FILE = 'callboard-test-times.json';

/** Each project's times: for each test file, by its path in the project, its last time in ms. */
type Store = Record<string, Record<string, number>>;

function readStore(dir: string): Store {
  try {
    const s = JSON.parse(readFileSync(join(dir, TIMES_FILE), 'utf8')) as unknown;
    return s && typeof s === 'object' && !Array.isArray(s) ? (s as Store) : {};
  } catch {
    return {};
  }
}

/** A project's recorded times, by each file's path in the project: none when nothing is recorded or the file cannot be read. */
export function readTimes(dir: string, project: string): Map<string, number> {
  const mine = readStore(dir)[project];
  const out = new Map<string, number>();
  if (mine && typeof mine === 'object') for (const [f, ms] of Object.entries(mine)) if (typeof ms === 'number' && Number.isFinite(ms)) out.set(f, ms);
  return out;
}

/**
 * The files in the order to start them: those with no recorded time first,
 * as their cost is unknown, in the order given; then the rest, longest
 * first, a tie in the order given.
 */
export function longestFirst(files: string[], times: Map<string, number>): string[] {
  const unknown = files.filter((f) => !times.has(f));
  const known = files.filter((f) => times.has(f)).map((f, i) => ({ f, i, ms: times.get(f)! }));
  known.sort((a, b) => b.ms - a.ms || a.i - b.i);
  return [...unknown, ...known.map((k) => k.f)];
}

/**
 * What a run teaches of its files' times, by each file's path in the
 * project (`rel`): each file that passed, its time less what the gate held
 * it (`held`, by absolute path). A file that failed teaches nothing, as it
 * may have stopped early; it keeps its earlier time.
 */
export function ownTimes(ran: FileTime[], held: Map<string, number>, rel: (file: string) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const x of ran) if (!x.failed) out.set(rel(x.file), Math.max(0, Math.round(x.ms - (held.get(x.file) ?? 0))));
  return out;
}

/**
 * Records a run's times for a project, over what was recorded before, and
 * drops the project's files that no longer exist in it (`root`).
 */
export function recordTimes(dir: string, project: string, root: string, times: Map<string, number>): void {
  if (!times.size) return;
  const store = readStore(dir);
  const mine: Record<string, number> = Object.fromEntries(readTimes(dir, project));
  for (const [f, ms] of times) mine[f] = ms;
  for (const f of Object.keys(mine)) if (!existsSync(resolve(root, f))) delete mine[f];
  store[project] = mine;
  const tmp = join(dir, `${TIMES_FILE}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(store)}\n`);
    renameSync(tmp, join(dir, TIMES_FILE));
  } catch {
    /* the times are a hint: a run that cannot record them still ran */
  }
}
