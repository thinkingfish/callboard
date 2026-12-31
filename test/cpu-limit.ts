// The limit on a unit or CLI file's time, so that a slow new file is noticed
// in the change that adds it. It is CPU time, of the file's process and of
// every process it waited for, which a machine busy with other work changes
// less than the time on the clock, which doubles or triples. What it does not
// see is time a file spends waiting.
//
// test/cpu-limits.json sets it: "seconds", for every file, and under "files"
// a limit of its own, with why, for one that needs more. An author whose
// file goes past it shares the file's setup between its tests (savedHome in
// test/helpers.ts) or splits it by subject; or gives it a limit there, for
// the reviewer to weigh.
//
// Each file's process records its time as it exits (test/output-preload.ts).
// A file with no record (one the runner ended, or on a system with no /proc)
// is not judged. A run fails for a file past its limit; in CI, whose machines
// are slower, it only says so. CPU time does grow on a busy machine, whose
// cores share their caches and execution units: a file that uses 67 s alone
// used 101 s beside other runs. So where the run's CPU gate held files back
// (test/cpugate.ts), a file fails only past BUSY_GROWTH times its limit, and
// between the two the run only says so. The gate never holds the only file of
// a run, so a file run on its own is held to its limit as it stands: a strict
// second look, to take when no other run is in progress. Its name does not end in .test.ts, so the
// suite does not run it.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CPU_LIMITS_FILE = 'test/cpu-limits.json';

export interface CpuLimits {
  /** The most CPU time a file may use. */
  seconds: number;
  /** The files that may use more, by path, each with its own limit and why. */
  files: Record<string, { seconds: number; why: string }>;
}

/** The limits in cpu-limits.json's text; throws when it does not hold them. */
export function asCpuLimits(text: string): CpuLimits {
  const j = JSON.parse(text) as Partial<CpuLimits> | null;
  const ok = (n: unknown) => typeof n === 'number' && n > 0;
  if (!j || !ok(j.seconds)) throw new Error(`${CPU_LIMITS_FILE} says no limit ("seconds")`);
  const files = j.files ?? {};
  for (const [f, l] of Object.entries(files)) {
    if (!ok(l?.seconds) || typeof l.why !== 'string' || !l.why.trim()) throw new Error(`${CPU_LIMITS_FILE}: the limit of ${f} has "seconds" and "why" it needs them`);
  }
  return { seconds: j.seconds!, files };
}

/** How much more CPU time the same work may take on a busy machine. */
export const BUSY_GROWTH = 1.5;

export interface PastLimit {
  file: string;
  seconds: number;
  limit: number;
  /** Whether it fails the run: false for one that a busy machine may have taken past its limit. */
  fails: boolean;
}

/** The files past their limits, from each file's CPU time in milliseconds; busy is whether the run's CPU gate held files back while they ran. */
export function pastLimit(cpu: ReadonlyMap<string, number>, limits: CpuLimits, busy: boolean): PastLimit[] {
  return [...cpu].map(([file, ms]) => ({ file, seconds: ms / 1000, limit: limits.files[file]?.seconds ?? limits.seconds }))
    .filter((x) => x.seconds > x.limit)
    .map((x) => ({ ...x, fails: !busy || x.seconds > x.limit * BUSY_GROWTH }));
}

/** One of them, in words, with what its author does. */
export function pastLimitLine(x: PastLimit): string {
  return `${x.file} used ${x.seconds.toFixed(1)} s, and may use ${x.limit} s. Share its setup or split it by subject; if it needs the time, give it a limit of its own there, and say why.`;
}

/** The CPU time each file recorded in dir as it exited, in milliseconds, by what rel makes of its path. */
export function cpuTimes(dir: string, rel: (file: string) => string): Map<string, number> {
  const out = new Map<string, number>();
  for (const n of readdirSync(dir)) {
    if (!n.endsWith('.cpu')) continue;
    const x = JSON.parse(readFileSync(join(dir, n), 'utf8')) as { file: string; ms: number };
    out.set(rel(x.file), x.ms);
  }
  return out;
}
