// What test/run.ts remembers of each test file between runs, so that the
// unit phase can start its longest files first: how long each took the last
// time it passed, less the time the CPU gate held it (test/cpugate.ts), whose
// holds come and go with the machine's load.
//
// The times are kept in one file beside the admission log, under
// $XDG_RUNTIME_DIR (callboard-test-times.json), or where that is unset, in a
// directory of the user's own under the system temp directory (timesDir), by
// project: every worktree of a repository shares its times, and a project
// inside one (a test's fixture) keeps its own. A run writes the file whole, to
// a temp file it alone creates, then renames it over the old one (review
// round 1). Two runs that end at once may each write it; the last one's times
// stand, and the other's files keep their earlier times.
//
// Beside them, in callboard-test-cpu.json, it keeps the CPU time each file
// used, which with the times says what a run costs (estimate in
// src/core/testqueue.ts), and so which lane of the test queue it waits in.
// Its name does not end in .test.ts, so the suite does not run it.
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FileTime } from './tier-times.ts';

export const TIMES_FILE = 'callboard-test-times.json';
/** What each file's process and those it waited for used of the CPU when it last passed, in ms (test/cpu-limit.ts), kept as the times are. */
export const CPU_FILE = 'callboard-test-cpu.json';

/** Each project's times: for each test file, by its path in the project, its last time in ms. */
type Store = Record<string, Record<string, number>>;

/**
 * Where the times are kept: the runtime directory given ($XDG_RUNTIME_DIR,
 * the user's own), or else a directory under the system temp directory
 * that this user owns and no one else may read or write, made when it is
 * missing. Null when that directory is not such (another user's, a link,
 * open to others): the run then neither reads nor records times.
 */
export function timesDir(runtime: string | undefined, base = tmpdir()): string | null {
  if (runtime) return runtime;
  const uid = process.getuid?.();
  if (uid === undefined) return null;
  const dir = join(base, `callboard-test-times-${uid}`);
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return null;
  }
  try {
    const s = lstatSync(dir);
    return s.isDirectory() && s.uid === uid && (s.mode & 0o077) === 0 ? dir : null;
  } catch {
    return null;
  }
}

function readStore(dir: string, name: string): Store {
  try {
    const s = JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown;
    return s && typeof s === 'object' && !Array.isArray(s) ? (s as Store) : {};
  } catch {
    return {};
  }
}

/** A project's recorded times, by each file's path in the project: none when nothing is recorded or the file cannot be read. */
export function readTimes(dir: string, project: string, name = TIMES_FILE): Map<string, number> {
  const mine = readStore(dir, name)[project];
  const out = new Map<string, number>();
  if (mine && typeof mine === 'object') for (const [f, ms] of Object.entries(mine)) if (typeof ms === 'number' && Number.isFinite(ms)) out.set(f, ms);
  return out;
}

/** A word of NODE_OPTIONS node reads exactly as written: --name, --name=value, or --name="value" (no quote or backslash in it). */
const PLAIN = String.raw`--([A-Za-z0-9_-]+)(?:=(?:"[^"\\]*"|[^\s"'\\]*))?`;

/**
 * Whether NODE_OPTIONS may carry a node --test option, which would reach
 * test/ordered.ts's own process: then the run keeps node --test (see
 * test/run.ts). It says no only when it can read every option for sure:
 * the value must be words parted by whitespace, each --name, --name=value,
 * or --name="value" with no quote or backslash inside, which node reads as
 * --name=value; and no name, with _ read as -, as node reads it, may be a
 * test or watch option, or a config file or env file, which can carry test
 * options or NODE_OPTIONS of their own. Anything else, a quote anywhere
 * else (node drops quotes from inside a word: --"test-name-pattern=x"), a
 * backslash, a short option, or a value as a word of its own, keeps
 * node --test (review rounds 1, 3, and 5). An agent's sandbox adds
 * --require="<checkout>/src/stdio.cjs" (withStdio in src/stdio.ts), from
 * whichever checkout started the run: a plain word (review round 8).
 */
export function inheritsTestOptions(nodeOptions: string | undefined): boolean {
  const v = (nodeOptions ?? '').trim();
  if (!v) return false;
  if (!new RegExp(`^${PLAIN}(?:\\s+${PLAIN})*$`).test(v)) return true;
  return [...v.matchAll(new RegExp(PLAIN, 'g'))].some((m) => {
    const name = m[1]!.toLowerCase().replaceAll('_', '-');
    return /^(?:test|experimental-test|watch)(?:-|$)/.test(name) || /config-file|env-file/.test(name);
  });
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
export function recordTimes(dir: string, project: string, root: string, times: Map<string, number>, name = TIMES_FILE): void {
  if (!times.size) return;
  const store = readStore(dir, name);
  const mine: Record<string, number> = Object.fromEntries(readTimes(dir, project, name));
  for (const [f, ms] of times) mine[f] = ms;
  for (const f of Object.keys(mine)) if (!existsSync(resolve(root, f))) delete mine[f];
  store[project] = mine;
  // A name no other run takes, created only if absent ('wx'), so the write never follows a link or opens another run's file.
  const tmp = join(dir, `${name}.${process.pid}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, `${JSON.stringify(store)}\n`, { flag: 'wx', mode: 0o600 });
    renameSync(tmp, join(dir, name));
  } catch (e) {
    // The times are a hint: a run that cannot record them still ran. The temp file goes, unless it was there before: not this run's.
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') rmSync(tmp, { force: true });
  }
}
