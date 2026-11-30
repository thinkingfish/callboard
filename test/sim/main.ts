// npm run sim -- [--seeds N] [--from S] [--seed S] [--jobs J] [--no-shrink] [--shrink-known] [--log]
//
// Explores seeds: runs the simulation for seeds S..S+N-1 (default 1..100),
// J processes at once (default 4), and prints each failing seed with its
// invariant and event log. A failure that is not a known issue
// (test/sim/known.ts) is shrunk to a minimal event log and written as a
// regression under test/sim/regressions/, unless --no-shrink; a known one
// only with --shrink-known. --seed S runs one seed and prints its event
// log; --log prints every run's. Exits 1 when a seed fails in a way not
// known.
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { configFor, formatLog, runSim, type RunResult } from './scheduler.ts';
import { shrink, writeRegression } from './shrink.ts';
import { knownIssue } from './known.ts';
import type { InvariantName } from './invariants.ts';

const a = parseArgs({
  options: {
    seeds: { type: 'string' }, from: { type: 'string' }, seed: { type: 'string' }, jobs: { type: 'string' },
    'no-shrink': { type: 'boolean' }, 'shrink-known': { type: 'boolean' }, log: { type: 'boolean' }, worker: { type: 'boolean' },
  },
});

/** One line per run, which the parent reads from a worker. */
interface Line {
  seed: number;
  outcome: RunResult['outcome'];
  why: string;
  ms: number;
  events: number;
  failure: { inv: string; message: string } | null;
  kinds: Record<string, number>;
  stuck: string | null;
}

function one(seed: number, printLog: boolean): Line {
  const r = runSim(configFor(seed));
  if (printLog) process.stdout.write(`seed ${seed} log:\n${formatLog(r.log, r.notes)}\n`);
  return { seed, outcome: r.outcome, why: r.why, ms: r.ms, events: r.log.length, failure: r.failure ? { inv: r.failure.inv, message: r.failure.message } : null, kinds: r.kinds, stuck: r.stuck };
}

const from = Number(a.values.seed ?? a.values.from ?? 1);
const count = a.values.seed ? 1 : Number(a.values.seeds ?? 100);

if (a.values.worker) {
  for (let s = from; s < from + count; s++) process.stdout.write(`${JSON.stringify(one(s, false))}\n`);
  process.exit(0);
}

const jobs = Math.max(1, Math.min(Number(a.values.jobs ?? 4), count));
const lines: Line[] = [];
const t0 = Date.now();
if (jobs === 1 || a.values.log || a.values.seed) {
  for (let s = from; s < from + count; s++) {
    const l = one(s, !!a.values.log || !!a.values.seed);
    lines.push(l);
    report(l);
  }
} else {
  // Seeds are dealt out round robin, so slow seeds spread over the workers.
  const groups: number[][] = Array.from({ length: jobs }, () => []);
  for (let s = from, i = 0; s < from + count; s++, i++) groups[i % jobs]!.push(s);
  await Promise.all(groups.map((g) => worker(g)));
}

async function worker(seeds: number[]): Promise<void> {
  for (const s of seeds) {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, '--worker', '--seed', String(s)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    await new Promise((r) => child.on('close', r));
    for (const l of out.split('\n').filter((x) => x.startsWith('{'))) {
      const line = JSON.parse(l) as Line;
      lines.push(line);
      report(line);
    }
  }
}

function knownOf(l: Line) {
  return l.failure ? knownIssue(l.failure.inv as InvariantName, l.failure.message) : undefined;
}

function report(l: Line): void {
  const k = knownOf(l);
  process.stdout.write(`seed ${l.seed}: ${l.failure ? `${k ? `known issue ${k.id}` : 'FAILED'} ${l.failure.inv}` : l.outcome} (${l.events} events, ${(l.ms / 1000).toFixed(1)}s)${l.outcome === 'stalled' && !l.failure ? ` — ${l.why}` : ''}${l.stuck ? `\n  stuck: ${l.stuck}` : ''}\n`);
}

const failed = lines.filter((l) => l.failure);
const unknown = failed.filter((l) => !knownOf(l));
// What the seeds exercised: in how many runs each kind of event happened.
const seen = new Map<string, number>();
for (const l of lines) for (const k of Object.keys(l.kinds)) seen.set(k, (seen.get(k) ?? 0) + 1);
process.stdout.write(`\nRuns in which each happened:\n${[...seen].sort().map(([k, n]) => `  ${k.padEnd(28)} ${n}`).join('\n')}\n`);
const by = (o: string) => lines.filter((l) => !l.failure && l.outcome === o).length;
process.stdout.write(`\n${lines.length} seeds in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${unknown.length} failed, ${failed.length - unknown.length} hit a known issue, `
  + `${by('closed')} closed, ${by('converged')} converged and left open, ${by('stalled')} stalled; ${lines.filter((l) => l.stuck).length} had a session stuck working\n`);
for (const f of failed) {
  const k = knownOf(f);
  process.stdout.write(`\n${k ? `[known issue ${k.id}] ` : ''}${f.failure!.message}\n`);
  if (a.values['no-shrink'] || (k && !a.values['shrink-known'])) continue;
  const s = shrink(configFor(f.seed), (m) => process.stdout.write(`${m}\n`));
  if (s) process.stdout.write(`minimal run (${s.log.length} events) written to ${writeRegression(s)}\n${formatLog(s.log)}\n`);
}
process.exit(unknown.length ? 1 : 0);
