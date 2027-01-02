// npm run sim -- [--seeds N] [--from S] [--seed S] [--jobs J] [--no-shrink] [--shrink-known] [--log] [--drafts] [--journal] [--advice] [--closing] [--silence] [--outages] [--progress]
//
// Explores seeds: runs the simulation for seeds S..S+N-1 (default 1..100),
// J processes at once (default 4), and prints each failing seed with its
// invariant and event log. A failure that is not a known issue
// (test/sim/known.ts) is shrunk to a minimal event log and written as a
// regression under test/sim/regressions/, unless --no-shrink; a known one
// only with --shrink-known. --seed S runs one seed and prints its event
// log; --log prints every run's. --drafts turns pr.draft-at-convergence on in
// every run, and --journal an engineering journal, whose close sometimes changes
// more than its fields. --advice has the author fix, keep, or ignore the
// advisor's points (withDrafts, withJournal, and withAdvice in
// test/sim/scheduler.ts).
// --closing closes, abandons, parks, and reopens the task at any moment
// (test/sim/closing.ts). --silence has tmux and GitHub stop answering, answer
// late, and lose their answers (withSilence in test/sim/silence.ts). --outages
// runs one seed's PR from approval to merge over and over, with GitHub out of
// reach for 12 minutes from another call on each time: a seed is then the
// number of that call, and without --seeds every call has its turn. --progress
// has main move on and the author rebase, loses more hooks and sessions, and
// has the developer do only what attention asks (withProgress in
// test/sim/progress.ts).
// Exits 1 when a seed fails in a way not known. A seed whose worker exits badly or reports no result, or whose
// actions throw, fails as a simulator failure.
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';
import { configFor, formatLog, runSim, type RunConfig, type RunResult, withAdvice, withDrafts, withJournal } from './scheduler.ts';
import { closingFor } from './closing.ts';
import { withOutage, withSilence } from './silence.ts';
import { withProgress } from './progress.ts';
import { shrink, writeRegression } from './shrink.ts';
import { knownIssue } from './known.ts';
import type { InvariantName } from './invariants.ts';
import { failedSeed, type Line, workerResult } from './workers.ts';
import { simTempRoot } from './world.ts';

const a = parseArgs({
  options: {
    seeds: { type: 'string' }, from: { type: 'string' }, seed: { type: 'string' }, jobs: { type: 'string' },
    'no-shrink': { type: 'boolean' }, 'shrink-known': { type: 'boolean' }, log: { type: 'boolean' }, drafts: { type: 'boolean' }, journal: { type: 'boolean' }, advice: { type: 'boolean' }, closing: { type: 'boolean' }, silence: { type: 'boolean' }, outages: { type: 'boolean' }, progress: { type: 'boolean' }, worker: { type: 'boolean' },
  },
});

/** The seed whose run --outages repeats: it goes from a start to a merge. */
const OUTAGE_SEED = 9;
/** What a worker runs its seed with, besides. */
const RUN_OPTIONS = ['drafts', 'journal', 'advice', 'closing', 'silence', 'outages', 'progress'] as const;

/** A seed's configuration, as this command's options change it. */
function config(n: number): RunConfig {
  const seed = a.values.outages ? OUTAGE_SEED : n;
  const cfg = a.values.closing ? closingFor(seed) : configFor(seed);
  const drafts = a.values.drafts ? withDrafts(cfg) : cfg;
  const journal = a.values.journal ? withJournal(drafts) : drafts;
  const advice = a.values.advice ? withAdvice(journal) : journal;
  const progress = a.values.progress ? withProgress(advice) : advice;
  const silence = a.values.silence ? withSilence(progress) : progress;
  return a.values.outages ? withOutage(silence, n) : silence;
}

/** Runs one seed in this process. A run that throws, which runSim does only if the world cannot be set up, is a failed seed. */
function one(seed: number, printLog: boolean): Line {
  let r: RunResult;
  try {
    r = runSim(config(seed));
  } catch (e) {
    return failedSeed(seed, `seed ${seed} could not run: ${(e as Error).stack ?? String(e)}`);
  }
  if (printLog) process.stdout.write(`seed ${seed} log:\n${formatLog(r.log, r.notes)}\n`);
  return { seed, outcome: r.outcome, why: r.why, ms: r.ms, events: r.log.length, failure: r.failure ? { inv: r.failure.inv, message: r.failure.message } : null, kinds: r.kinds, stuck: r.stuck };
}

const from = Number(a.values.seed ?? a.values.from ?? (a.values.outages ? 0 : 1));
// How many calls a run makes is known from one with no outage.
const count = a.values.seed ? 1 : Number(a.values.seeds ?? (a.values.outages ? Math.max(1, (one(-1, false).kinds['sim:github-call'] ?? 0) - from) : 100));

const jobs = Math.max(1, Math.min(Number(a.values.jobs ?? 4), count));
const lines: Line[] = [];
const t0 = Date.now();

// Neither branch calls process.exit() once it has written: what a full pipe has not taken yet would be lost.
if (a.values.worker) {
  // For the driver's own test (test/sim-driver.test.ts): a worker that dies before it reports.
  const fault = process.env['CALLBOARD_SIM_WORKER_EXIT'];
  if (fault) process.exit(Number(fault));
  for (let s = from; s < from + count; s++) process.stdout.write(`${JSON.stringify(one(s, false))}\n`);
} else {
  await explore();
}

/** Runs the seeds and prints what they found. */
async function explore(): Promise<void> {
  // Made here, before the workers start: they put their seeds' files in it, and it goes when this process ends.
  simTempRoot();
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
  summary();
}

async function worker(seeds: number[]): Promise<void> {
  for (const s of seeds) {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', import.meta.filename, '--worker', '--seed', String(s), ...RUN_OPTIONS.filter((o) => a.values[o]).map((o) => `--${o}`)], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    const [code, signal] = await new Promise<[number | null, string | null]>((r) => child.on('close', (c, sig) => r([c, sig])));
    const line = workerResult(s, code, signal, out);
    lines.push(line);
    report(line);
  }
}

function knownOf(l: Line) {
  return l.failure ? knownIssue(l.failure.inv as InvariantName, l.failure.message) : undefined;
}

function report(l: Line): void {
  const k = knownOf(l);
  process.stdout.write(`seed ${l.seed}: ${l.failure ? `${k ? `known issue ${k.id}` : 'FAILED'} ${l.failure.inv}` : l.outcome} (${l.events} events, ${(l.ms / 1000).toFixed(1)}s)${l.outcome === 'told' ? ` — ${l.why}` : ''}${l.stuck ? `\n  stuck: ${l.stuck}` : ''}\n`);
}

function summary(): void {
  const failed = lines.filter((l) => l.failure);
  const unknown = failed.filter((l) => !knownOf(l));
  // What the seeds exercised: in how many runs each kind of event happened.
  const seen = new Map<string, number>();
  for (const l of lines) for (const k of Object.keys(l.kinds)) seen.set(k, (seen.get(k) ?? 0) + 1);
  process.stdout.write(`\nRuns in which each happened:\n${[...seen].sort().map(([k, n]) => `  ${k.padEnd(28)} ${n}`).join('\n')}\n`);
  const by = (o: string) => lines.filter((l) => !l.failure && l.outcome === o).length;
  process.stdout.write(`\n${lines.length} seeds in ${((Date.now() - t0) / 1000).toFixed(0)}s: ${unknown.length} failed, ${failed.length - unknown.length} hit a known issue, `
    + `${by('closed')} closed, ${by('converged')} converged and left open, ${by('told')} stopped and said why; ${lines.filter((l) => l.stuck).length} had a session stuck working\n`);
  for (const f of failed) {
    const k = knownOf(f);
    process.stdout.write(`\n${k ? `[known issue ${k.id}] ` : ''}${f.failure!.message}\n`);
    // A simulator failure is not an invariant's: there is nothing to shrink it against.
    if (a.values['no-shrink'] || (k && !a.values['shrink-known']) || f.failure!.inv === 'simulator') continue;
    const s = shrink(config(f.seed), (m) => process.stdout.write(`${m}\n`));
    if (s) process.stdout.write(`minimal run (${s.log.length} events) written to ${writeRegression(s)}\n${formatLog(s.log)}\n`);
  }
  process.exitCode = unknown.length ? 1 : 0;
}
