// How long test/run.ts lets a test file run, and which files have run
// longer. A file whose tests have all ended can be kept running by a live
// handle (a child's pipe, a timer, a socket): node:test's timeout covers a
// test, not its file, so such a file held its run, and the run's place in the
// test queue, until someone killed it (docs/journal/2026-12-26-file-budget.md).
//
// The budget is meant for a file that will never end, not for a slow one:
// ending a file that would have passed is worse than waiting. It is ten times
// what the file took when it last passed (test/file-times.ts), and at least
// 20 minutes, which is longer than whole runs of the suite take on a busy
// machine (18 minutes was the longest of 81 when it was chosen). A file with
// no recorded time, as every end-to-end file, gets the least.
// CALLBOARD_TEST_FILE_BUDGET_MS sets the least instead: raise it to stop in a
// debugger; the runner's tests lower it.
//
// The runner watches the processes under each node --test process (or
// test/ordered.ts) in /proc, so a file needs no preload and no CPU gate to be
// watched. Where there is no /proc, no file has a budget.
//
// While a file runs, callboard tests shows its time used and its budget, and
// the run's output names it at a quarter, half, and three quarters of the
// budget (quarterNotices). Nearly every file ends well before a quarter, five
// minutes at the least budget, so a run that passes seldom says anything.
// Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { OpenFile } from '../src/testqueuefiles.ts';

/** The least budget a file has. */
export const FILE_BUDGET_MS = 20 * 60_000;
/** How many times its last time a file may take. */
export const BUDGET_TIMES = 10;

export function budgetFor(lastMs: number | undefined, least = FILE_BUDGET_MS): number {
  return Math.max(least, (lastMs ?? 0) * BUDGET_TIMES);
}

export interface Proc {
  pid: number;
  ppid: number;
  pgrp: number;
  state: string;
  /** When it started, in clock ticks since boot: with the pid, it names one process. */
  start: number;
}

/** Every process on the machine, or null without /proc. */
export function processes(): Proc[] | null {
  if (process.platform !== 'linux') return null;
  return readdirSync('/proc').flatMap((n) => {
    if (!/^\d+$/.test(n)) return [];
    try {
      // pid (comm) state ppid pgrp ... starttime (the 22nd); comm may hold spaces and parentheses.
      const stat = readFileSync(`/proc/${n}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return [{ pid: Number(n), state: f[0]!, ppid: Number(f[1]), pgrp: Number(f[2]), start: Number(f[19]) }];
    } catch {
      return []; // exited since the listing
    }
  });
}

/** Whether a process still runs. A zombie has ended: it runs nothing and holds no file. */
export const runs = (p: Proc) => p.state !== 'Z' && p.state !== 'X';

const argv = (pid: number): string[] => {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean);
  } catch {
    return [];
  }
};

/** A process's command line on one line, cut to 200 characters. */
export function commandLine(pid: number): string {
  const text = argv(pid).join(' ').replace(/\s+/g, ' ');
  return text.length > 200 ? `${text.slice(0, 199)}…` : text || '(no command line)';
}

/**
 * Which of a phase's files a process it started runs, as `files` names it:
 * node:test starts one node process for each, with the file's path as an
 * argument. Null for another process, and for one that has not become node
 * yet: until then it shows the phase's own command line, which may name
 * every file.
 */
export function fileRunBy(pid: number, phase: number, project: string, files: string[]): string | null {
  const args = argv(pid);
  if (args.join('\0') === argv(phase).join('\0')) return null;
  const named = new Set(args.map((a) => resolve(project, a)));
  return files.find((f) => named.has(resolve(project, f))) ?? null;
}

/** The processes of `known` (pid to start) that still run and that `keep` takes, and every process under them. */
export function under(known: Map<number, number>, procs: Proc[], keep: (p: Proc) => boolean = () => true): Proc[] {
  const live = procs.filter(runs);
  const out = new Set(live.filter((p) => known.get(p.pid) === p.start && keep(p)));
  const pids = new Set([...out].map((p) => p.pid));
  for (let before = -1; before !== out.size; ) {
    before = out.size;
    for (const p of live) {
      if (!pids.has(p.ppid)) continue;
      out.add(p);
      pids.add(p.pid);
    }
  }
  return [...out];
}

/** A file past its budget. */
export interface Over {
  file: string;
  budgetMs: number;
  /** The file's own process, which may have ended. */
  pid: number;
  /** What it runs: its own process and every one under it, pid to start. */
  known: Map<number, number>;
  /** What it runs besides its own process. */
  others: Proc[];
}

/**
 * Follows a phase's files. Each step takes the processes there are now, and
 * returns the files now past their budgets, each once. A file runs while its
 * process does, or one it left in the run's process group, whose hold on the
 * file's output keeps node:test waiting for the file. One that left the
 * group once its parent ended (a tmux server, which may be the developer's)
 * is no longer the file's.
 *
 * A file's time is the sum of the steps it was seen running in, less those
 * `held` (by the CPU gate). A step counts maxStepMs at most, so a machine that
 * slept, or a runner that was stopped, brings no file nearer its budget.
 *
 * `open` gives the files running at the last step but those held now, the
 * longest running first.
 */
export function fileWatch(o: { phase: number; fileOf: (pid: number) => string | null; budget: (file: string) => number; maxStepMs: number; held: (file: string) => boolean }): { step(procs: Proc[], now: number): Over[]; open(): OpenFile[] } {
  const files = new Map<number, { file: string; known: Map<number, number>; ms: number; said: boolean }>();
  let last: number | null = null;
  return {
    step(procs, now) {
      const passed = last === null ? 0 : Math.min(now - last, o.maxStepMs);
      last = now;
      const over: Over[] = [];
      for (const [pid, f] of files) {
        const mine = under(f.known, procs, (p) => p.pgrp === o.phase);
        f.known = new Map(mine.map((p) => [p.pid, p.start]));
        if (!mine.length) {
          files.delete(pid);
          continue;
        }
        if (!o.held(f.file)) f.ms += passed;
        const budgetMs = o.budget(f.file);
        if (f.said || f.ms < budgetMs) continue;
        f.said = true;
        over.push({ file: f.file, budgetMs, pid, known: f.known, others: mine.filter((p) => p.pid !== pid) });
      }
      for (const p of procs) {
        if (p.ppid !== o.phase || !runs(p) || files.has(p.pid)) continue;
        const file = o.fileOf(p.pid);
        if (file !== null) files.set(p.pid, { file, known: new Map(under(new Map([[p.pid, p.start]]), procs).map((x) => [x.pid, x.start])), ms: 0, said: false });
      }
      return over;
    },
    open: () => [...files.values()].filter((f) => !o.held(f.file)).map((f) => ({ file: f.file, ms: f.ms, budgetMs: o.budget(f.file) })).sort((a, b) => b.ms - a.ms),
  };
}

/**
 * Picks, of a phase's open files, those to name in the run's output: each
 * once it has used a quarter, half, and three quarters of its budget. At the
 * whole of it the runner ends the file, and says so.
 */
export function quarterNotices(): (open: OpenFile[]) => OpenFile[] {
  const said = new Map<string, number>();
  return (open) => open.filter((f) => {
    const quarter = Math.min(3, Math.floor((4 * f.ms) / f.budgetMs));
    if (quarter <= (said.get(f.file) ?? 0)) return false;
    said.set(f.file, quarter);
    return true;
  });
}
