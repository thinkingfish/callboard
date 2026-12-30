// Where a run's test files go: in memory (/dev/shm) on Linux, so that the
// suite's databases, repositories, and flushes do not reach the disk.
//
// - CALLBOARD_TEST_TMP, when set, goes before everything here.
// - The files go on the disk (the system temp directory) instead, with one
//   line that says so and why, where /dev/shm is missing, is not a tmpfs,
//   cannot hold a script and run it (read-only, or mounted noexec), or has
//   less free than one run may keep there; and where less memory is available
//   than that above resources.min-available, below which Callboard starts no
//   session. A system other than Linux has no /dev/shm: there they go on the
//   disk as they always did, and nothing is said.
// - One run may keep MEMORY_LIMIT there (CALLBOARD_TEST_MEMORY_LIMIT sets
//   another). A run that keeps more is stopped, and fails (watchMemory).
//   Files on a disk have no limit.
// - A run's root is the same directory in either place, a cb-run-* with a
//   lock held while its runner lives (holdRoot in test/admission.ts), so the
//   next run removes what a killed one left, wherever it left it.
//
// test/run.ts places a run's files, and ownRoot those of a process that
// test/run.ts did not start: a test file run on its own, or npm run sim.
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { testCodeDir } from '../src/copies.ts';
import { formatBytes, parseBytes } from '../src/core/prefs.ts';
import { diskUsage, procPaths, readMemory } from '../src/resources.ts';
import { spawnSync } from '../src/spawn.ts';
import { holdRoot, machineRules, sweepOrphans } from './admission.ts';
import { sweepRun } from './tmux-server.ts';

/** The file system type statfs gives for a tmpfs (linux/magic.h). */
export const TMPFS_MAGIC = 0x01021994;
/** The most one run may keep in memory: about seven times what a full run was seen to keep at most (73 MB, 69 MB of it coverage; journal, 2026-12-29-tests-in-memory.md). */
export const MEMORY_LIMIT = 512 * 1024 ** 2;
const LIMIT_VAR = 'CALLBOARD_TEST_MEMORY_LIMIT';

export function memoryLimit(env: NodeJS.ProcessEnv = process.env): number {
  return env[LIMIT_VAR] ? parseBytes(LIMIT_VAR, env[LIMIT_VAR]) : MEMORY_LIMIT;
}

export interface Place {
  /** The directory the run makes its root in. */
  base: string;
  /** Whether that is a tmpfs: what the files take is then memory. */
  memory: boolean;
  /** Why the files are not in /dev/shm, where they would be; null when they are, or were not meant to be. */
  why: string | null;
}

interface FileSystem {
  type: number;
  /** Bytes an unprivileged process may still use. */
  free: number;
}

function fileSystem(path: string): FileSystem | null {
  try {
    const s = statfsSync(path);
    return { type: s.type, free: s.bavail * s.bsize };
  } catch {
    return null;
  }
}

/** What keeps a directory from holding the tests' files, tried with a script, as tests write scripts and run them; null when nothing does. */
function unusable(dir: string): string | null {
  let probe: string | null = null;
  try {
    probe = mkdtempSync(join(dir, 'cb-test-probe-'));
    const script = join(probe, 'run');
    writeFileSync(script, '#!/bin/sh\nexit 0\n');
    chmodSync(script, 0o755);
    const r = spawnSync(script, [], { stdio: 'ignore' });
    return r.status === 0 ? null : `a script there does not run (${r.error?.message ?? `exit ${r.status}`})`;
  } catch (e) {
    return (e as Error).message;
  } finally {
    if (probe) rmSync(probe, { recursive: true, force: true });
  }
}

export interface PlaceOptions {
  limit: number;
  /** resources.min-available. */
  minAvailable: number;
  /** For tests. */
  statfs?: (path: string) => FileSystem | null;
  platform?: NodeJS.Platform;
}

/** Where the files of a run that starts now go. */
export function placeFiles(env: NodeJS.ProcessEnv = process.env, o: PlaceOptions = { limit: memoryLimit(env), minAvailable: machineRules().minAvailable }): Place {
  const at = o.statfs ?? fileSystem;
  const isMemory = (dir: string) => at(dir)?.type === TMPFS_MAGIC;
  const chosen = env['CALLBOARD_TEST_TMP'];
  if (chosen) return { base: chosen, memory: isMemory(chosen), why: null };
  const disk = (why: string | null): Place => ({ base: tmpdir(), memory: isMemory(tmpdir()), why });
  if ((o.platform ?? process.platform) !== 'linux') return disk(null);
  const paths = procPaths(env);
  if (!existsSync(paths.shm)) return disk(`${paths.shm} does not exist`);
  const fs = at(paths.shm);
  if (fs?.type !== TMPFS_MAGIC) return disk(`${paths.shm} is not a tmpfs`);
  const kept = formatBytes(o.limit);
  if (fs.free < o.limit) return disk(`${paths.shm} has ${formatBytes(fs.free)} free, and a run may keep ${kept} there`);
  const { available } = readMemory(paths);
  if (available !== null && available < o.minAvailable + o.limit) {
    return disk(`${formatBytes(available)} of memory is available, and a run that may keep ${kept} of files there needs ${formatBytes(o.minAvailable + o.limit)} (${kept} above resources.min-available)`);
  }
  const problem = unusable(paths.shm);
  return problem ? disk(`${paths.shm} cannot hold the tests' files: ${problem}`) : { base: paths.shm, memory: true, why: null };
}

/**
 * Places the files of a run that starts now: removes the roots of runs that
 * have ended, in memory and on the disk, says when the files go on the disk
 * instead, and makes the run's root.
 */
export function makeRoot(say: (line: string) => void): { root: string; lock: DatabaseSync; memory: boolean } {
  const bases = process.env['CALLBOARD_TEST_TMP'] ? [process.env['CALLBOARD_TEST_TMP']] : [...new Set([tmpdir(), procPaths().shm])].filter(existsSync);
  // Before the place is chosen: what they left in memory may be what leaves too little there.
  for (const b of bases) sweepOrphans(b, say);
  const place = placeFiles();
  if (place.why) say(`the tests' files go under ${place.base}, not in memory: ${place.why}`);
  const root = mkdtempSync(join(place.base, 'cb-run-'));
  // Held until this process exits, so no other runner, in any pid namespace, takes the root for an orphan.
  return { root, lock: holdRoot(root), memory: place.memory };
}

/** What the processes a run starts see of its place: its root, and no /dev/shm, so that Callboard under test neither counts nor removes other runs' files there. They share one directory of stripped sources (src/copies.ts), an outer run's where a test starts this one: a copy is named by its content, so it is right for both. */
export function placeEnv(root: string, outer: NodeJS.ProcessEnv = process.env): { CALLBOARD_TEST_TMP: string; CALLBOARD_SHM: string; CALLBOARD_CODE_DIR: string } {
  return { CALLBOARD_TEST_TMP: root, CALLBOARD_SHM: join(root, 'no-shm'), CALLBOARD_CODE_DIR: testCodeDir(outer) ?? join(root, 'code') };
}

let own: { root: string; lock: DatabaseSync } | null = null;

/**
 * The root this process's test files go under: its run's, or, when no run
 * started it, one of its own, made at the first call, passed on to the
 * processes it starts, and removed when it exits.
 */
export function ownRoot(): string {
  const given = process.env['CALLBOARD_TEST_TMP'];
  if (given) {
    // Named by hand, for a file run on its own: Callboard under test must still not see the machine's /dev/shm.
    process.env['CALLBOARD_SHM'] ??= placeEnv(given).CALLBOARD_SHM;
    return given;
  }
  // Made already: a test took the variable away since.
  if (own) return own.root;
  const say = (l: string) => process.stderr.write(`${l}\n`);
  const { root, lock, memory } = makeRoot(say);
  own = { root, lock };
  Object.assign(process.env, placeEnv(root));
  process.once('exit', () => {
    sweepRun(root);
    lock.close();
  });
  if (memory) {
    watchMemory(root, (line) => {
      say(line);
      process.exit(1);
    });
  }
  return root;
}

// ---------------------------------------------------------------- the limit

/** How often a run looks at what the file system holds. */
const LOOK_MS = 500;
/** A run is measured at least once in this many looks while the file system holds as much as its limit. */
const LOOKS = 20;

/**
 * Looks at whether a run keeps more than its limit: gives what it keeps when
 * it does, and null otherwise. Measuring its root walks all of it (du), so
 * that is done only when the run can have passed its limit: when what it
 * kept last, with all the whole file system has grown by since, which one
 * statfs gives, reaches the limit. What others remove meanwhile hides a
 * run's growth from that, so while the file system holds the limit or more,
 * the run is also measured every LOOKS looks.
 */
export function limitWatch(limit: number, used: () => number, measure: () => number): () => number | null {
  let last: { used: number; kept: number } | null = null;
  let looks = 0;
  return () => {
    const now = used();
    looks++;
    if (last && last.kept + Math.max(0, now - last.used) < limit && (looks < LOOKS || now < limit)) return null;
    looks = 0;
    const kept = measure();
    last = { used: now, kept };
    return kept > limit ? kept : null;
  };
}

/** The directory that holds the most under a root: from the root down, while one directory holds more than half of what its parent does. */
export function largest(root: string): { path: string; bytes: number } | null {
  let at: { path: string; bytes: number } | null = null;
  for (;;) {
    let dirs: string[];
    const dir: string = at?.path ?? root;
    try {
      dirs = readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(dir, d.name));
    } catch {
      return at;
    }
    const top = [...diskUsage(dirs)].sort((a, b) => b[1] - a[1])[0];
    if (!top || (at && top[1] <= at.bytes / 2)) return at;
    at = { path: top[0], bytes: top[1] };
  }
}

/** Watches what a run keeps in memory, and calls `over` once, with what to say, when that is more than its limit. Returns what stops it. */
export function watchMemory(root: string, over: (line: string) => void): () => void {
  const limit = memoryLimit();
  const used = () => {
    try {
      const s = statfsSync(root);
      return (s.blocks - s.bfree) * s.bsize;
    } catch {
      return 0; // the root is going
    }
  };
  const look = limitWatch(limit, used, () => diskUsage([root]).get(root) ?? 0);
  const timer = setInterval(() => {
    const kept = look();
    if (kept === null) return;
    clearInterval(timer);
    const most = largest(root);
    over(`this run keeps ${formatBytes(kept)} of files in memory, over its limit of ${formatBytes(limit)} (${LIMIT_VAR}), so it stops and fails.${most ? ` The largest directory: ${most.path}, ${formatBytes(most.bytes)}.` : ''}`);
  }, LOOK_MS);
  timer.unref();
  return () => clearInterval(timer);
}
