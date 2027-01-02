// How CI divides the test files among its jobs (.github/workflows/check.yml):
// six parts, the first four of the unit and CLI files and the last two of
// the end-to-end files, as each kind's work asks. The list comes from the checkout, so a new file is in
// a part from its first run; the times only make the parts even.
//
//   node test/parts.ts <part> <parts>   prints the part's files, one a line
//   node test/parts.ts --refresh [runs] rewrites test/ci-times.json from the
//                                       last passing runs (10) on GitHub
//
// The times are test/ci-times.json, each file's median in CI. A run given
// them (CALLBOARD_TEST_TIMES, test/run.ts) starts its files longest first and
// prints each one's time, which --refresh reads from the runs' logs with gh.
//
// Each job's name ends in its part, "(part 2 of 6)", which the Check line
// reads (partsProblem in src/core/ci.ts): CI stands in only when each part
// passed once. The workflow writes the total out, and this refuses another.
// Its name does not end in .test.ts, so the suite does not run it.
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { longestFirst } from './file-times.ts';
import { testFiles } from './suite.ts';

const E2E = 'end-to-end';
const UNIT = 'unit and CLI';

/** What each part runs, part 1 first. */
export const PARTS: readonly string[] = [UNIT, UNIT, UNIT, UNIT, E2E, E2E];

/** The project's file of each test file's time in CI, in ms. */
export const CI_TIMES = 'test/ci-times.json';

const median = (list: number[]): number => {
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return !s.length ? 1 : s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
};

/**
 * The files in n parts, each file in one: longest first (a file with no time
 * before them all, counted as the median), each to the part with the least
 * time so far.
 */
export function split(files: string[], times: Map<string, number>, n: number): string[][] {
  const unknown = median(files.flatMap((f) => times.get(f) ?? []));
  const parts = Array.from({ length: n }, () => ({ files: [] as string[], ms: 0 }));
  for (const f of longestFirst([...files].sort(), times)) {
    const least = parts.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.files.push(f);
    least.ms += times.get(f) ?? unknown;
  }
  return parts.map((p) => p.files);
}

/** The files of one part of the suite; throws for a part there is not, or one with no file, which would run the whole suite. */
export function partFiles(part: number, of: number, suite: string[], times: Map<string, number>): string[] {
  if (of !== PARTS.length) throw new Error(`the tests are in ${PARTS.length} parts, not ${of}`);
  const tier = PARTS[part - 1];
  if (tier === undefined) throw new Error(`there is no part ${part} of ${of}`);
  const mine = suite.filter((f) => basename(f).startsWith('e2e-') === (tier === E2E));
  const files = split(mine, times, PARTS.filter((t) => t === tier).length)[part - 1 - PARTS.indexOf(tier)]!;
  if (!files.length) throw new Error(`part ${part} holds no test file`);
  return files;
}

/** The times in a file's text: an object of each test file's path to its ms. Throws when it holds something else. */
export function asTimes(text: string): Map<string, number> {
  const j = JSON.parse(text) as unknown;
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new Error('it holds no times');
  const out = new Map(Object.entries(j as Record<string, unknown>));
  for (const [f, ms] of out) if (typeof ms !== 'number' || !(ms >= 0)) throw new Error(`the time of ${f} is no number of ms`);
  return out as Map<string, number>;
}

/** The line a run prints for a file's time. */
export const fileTimeLine = (file: string, ms: number): string => `file time: ${file} ${ms} ms`;

/** The files' times in a run's output, or in its log, where each line has the job and the time before it. */
export function fileTimesIn(log: string): Map<string, number> {
  return new Map([...log.matchAll(/(?:^|\s)file time: (\S+\.test\.ts) (\d+) ms$/gm)].map((m) => [m[1]!, Number(m[2])]));
}

/** Each file's median time over the runs that ran it. */
export function medians(runs: Map<string, number>[]): Map<string, number> {
  const all = new Map<string, number[]>();
  for (const r of runs) for (const [f, ms] of r) all.set(f, [...(all.get(f) ?? []), ms]);
  return new Map([...all].map(([f, list]) => [f, median(list)]));
}

function gh(args: string[]): string {
  const r = spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error(`gh ${args.slice(0, 2).join(' ')} failed: ${r.error?.message ?? r.stderr.trim()}`);
  return r.stdout;
}

/** Rewrites the times from the last passing runs of the check that printed them, keeping the time of a file none of them ran. */
export function refresh(at: string, suite: string[], want: number, ask = gh): string {
  if (!Number.isInteger(want) || want < 1) throw new Error('--refresh takes how many runs to read, at least 1');
  const list = JSON.parse(ask(['run', 'list', '--workflow', 'check.yml', '--status', 'success', '--limit', String(want), '--json', 'databaseId'])) as { databaseId: number }[];
  const runs = list.map((r) => fileTimesIn(ask(['run', 'view', String(r.databaseId), '--log']))).filter((m) => m.size);
  if (!runs.length) throw new Error(`none of the last ${want} passing runs printed its files' times`);
  const times = new Map([...asTimes(readFileSync(at, 'utf8')), ...medians(runs)]);
  writeFileSync(at, `${JSON.stringify(Object.fromEntries(suite.filter((f) => times.has(f)).map((f) => [f, times.get(f)])), null, 2)}\n`);
  return `${CI_TIMES}: the times of ${suite.filter((f) => times.has(f)).length} of ${suite.length} files, from ${runs.length} runs`;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = process.env['CALLBOARD_TEST_PROJECT'] ? resolve(process.env['CALLBOARD_TEST_PROJECT']) : resolve(import.meta.dirname, '..');
  const suite = testFiles(root);
  const at = join(root, CI_TIMES);
  const [first, second] = process.argv.slice(2);
  try {
    const lines = first === '--refresh' ? [refresh(at, suite, Number(second ?? 10))] : partFiles(Number(first), Number(second), suite, asTimes(readFileSync(at, 'utf8')));
    process.stdout.write(`${lines.join('\n')}\n`);
  } catch (e) {
    process.stderr.write(`test/parts.ts: ${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
