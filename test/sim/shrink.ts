// Shrinks a failing run to a minimal event log that still fails the same
// invariant (delta debugging over the log's events, including those that
// happened while Callboard waited inside a pass), and writes it as a
// regression under test/sim/regressions/, which test/sim-scenarios.test.ts
// replays on every npm test.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { type Entry, type RunConfig, type RunResult, runSim } from './scheduler.ts';
import { knownIssue } from './known.ts';
import type { InvariantName } from './invariants.ts';

export const REGRESSIONS = resolve(import.meta.dirname, 'regressions');

export interface Regression {
  /** What the run shows, in a sentence. */
  name: string;
  inv: InvariantName;
  seed: number;
  cfg: RunConfig;
  log: Entry[];
  /** The failure message when it was found. */
  found: string;
  /** Set when the failure is known and not fixed yet: the test then reports it as a todo. */
  todo?: string;
}

type Unit = { top: number } | { top: number; pause: number; j: number };

function unitsOf(log: Entry[]): Unit[] {
  const out: Unit[] = [];
  log.forEach((x, top) => {
    out.push({ top });
    for (const [pause, evs] of x.during ?? []) evs.forEach((_, j) => out.push({ top, pause, j }));
  });
  return out;
}

function logOf(log: Entry[], units: Unit[]): Entry[] {
  const tops = new Set(units.filter((u) => !('pause' in u)).map((u) => u.top));
  const out: Entry[] = [];
  log.forEach((x, top) => {
    if (!tops.has(top)) return;
    const during: [number, Entry['e'][]][] = [];
    for (const [pause, evs] of x.during ?? []) {
      const kept = evs.filter((_, j) => units.some((u) => 'pause' in u && u.top === top && u.pause === pause && u.j === j));
      if (kept.length) during.push([pause, kept]);
    }
    out.push(during.length ? { e: x.e, during } : { e: x.e });
  });
  return out;
}

/**
 * The smallest log, by delta debugging over its events (those inside passes
 * too), whose replay still satisfies fails. Budget: replays to try at most.
 */
export function shrinkLog(cfg: RunConfig, full: Entry[], fails: (r: RunResult) => boolean, say: (s: string) => void = () => {}, budget = 300): Entry[] {
  let units = unitsOf(full);
  let tries = 0;
  const test = (cand: Unit[]): boolean => {
    tries++;
    if (tries % 25 === 0) say(`  ${tries} replays, ${units.length} events left`);
    // A replay that no longer fails goes on fairly only briefly: a failure shows near where the log ends.
    return fails(runSim(cfg, { replay: logOf(full, cand), fairEvents: 12 }));
  };
  say(`shrinking seed ${cfg.seed}: ${full.length} events, ${units.length} counting those inside passes`);
  let n = 2;
  while (units.length > 1 && tries < budget) {
    const size = Math.ceil(units.length / n);
    let reduced = false;
    for (let i = 0; i < units.length && tries < budget; i += size) {
      const cand = [...units.slice(0, i), ...units.slice(i + size)];
      if (test(cand)) {
        units = cand;
        n = Math.max(n - 1, 2);
        reduced = true;
        break;
      }
    }
    if (!reduced) {
      if (size === 1) break;
      n = Math.min(n * 2, units.length);
    }
  }
  const log = logOf(full, units);
  say(`shrunk to ${log.length} events after ${tries} replays`);
  return log;
}

/** The minimal run for a failing seed, or null when the seed does not fail. */
export function shrink(cfg: RunConfig, say: (s: string) => void = () => {}, budget = 300): Regression | null {
  const first = runSim(cfg);
  if (!first.failure) return null;
  const inv = first.failure.inv;
  let message = first.failure.message;
  const log = shrinkLog(cfg, first.log, (r) => {
    if (r.failure?.inv !== inv) return false;
    message = r.failure.message;
    return true;
  }, say, budget);
  const k = knownIssue(inv, message);
  return { name: `seed ${cfg.seed} fails ${inv}`, inv, seed: cfg.seed, cfg, log, found: message, ...(k ? { todo: `known issue ${k.id}: ${k.what}` } : {}) };
}

/** Writes the regression; returns its path, relative to the working directory. */
export function writeRegression(r: Regression, dir = REGRESSIONS): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${r.inv}-seed${r.seed}.json`);
  writeFileSync(path, `${JSON.stringify(r, null, 1)}\n`);
  return relative(process.cwd(), path);
}
