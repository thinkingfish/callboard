// The result a simulation worker reports for one seed, and how the
// exploration driver (test/sim/main.ts) judges what a worker process left:
// a worker that exits badly, prints no result, or prints the wrong one is a
// failed seed, never a missing one.

/** One line per run, which the driver reads from a worker. */
export interface Line {
  seed: number;
  outcome: 'closed' | 'converged' | 'told' | 'stalled';
  why: string;
  ms: number;
  events: number;
  failure: { inv: string; message: string } | null;
  kinds: Record<string, number>;
  stuck: string | null;
}

/** A seed whose run could not be judged: it counts as failed, with what went wrong. */
export function failedSeed(seed: number, message: string): Line {
  return { seed, outcome: 'stalled', why: message, ms: 0, events: 0, failure: { inv: 'simulator', message }, kinds: {}, stuck: null };
}

/**
 * The result of a worker run for one seed, from its exit and its standard
 * output: exactly one result line, for that seed, from a worker that exited
 * 0. Anything else is the seed failing.
 */
export function workerResult(seed: number, code: number | null, signal: string | null, stdout: string): Line {
  const lines = stdout.split('\n').filter((x) => x.trim());
  if (signal !== null || code !== 0) {
    return failedSeed(seed, `the worker for seed ${seed} ${signal !== null ? `was killed by ${signal}` : `exited with status ${code}`} after printing ${lines.length} result line(s)`);
  }
  if (lines.length !== 1) return failedSeed(seed, `the worker for seed ${seed} printed ${lines.length} result lines, not 1`);
  let line: Line;
  try {
    line = JSON.parse(lines[0]!) as Line;
  } catch {
    return failedSeed(seed, `the worker for seed ${seed} printed a result that is not JSON: ${lines[0]!.slice(0, 80)}`);
  }
  if (line.seed !== seed) return failedSeed(seed, `the worker for seed ${seed} reported seed ${String(line.seed)}`);
  return line;
}
