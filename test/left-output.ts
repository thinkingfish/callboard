// Finds what a test file left holding its output. node:test waits for a
// file's output to close as well as for its process to end, so a process the
// file started with its own output (stdio: 'inherit') and never ended held
// the phase, the run, and the run's place in the test queue for as long as
// it ran, and the file still passed (docs/journal/2026-12-28-reliable-tests.md).
//
// Each file's process records the sockets behind its standard output and
// error as it starts (test/output-preload.ts). node:test makes them for that
// file alone, and only what the file started can have them: a process that
// holds one after the file has ended is one the run started, wherever it
// moved to since (a session of its own, another parent), and no other
// process on the machine can match.
//
// A file's leftovers are given from one look to the next to end by
// themselves. While the file runs, what holds its output is its own affair.
// Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync, readFileSync, readlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { type Proc, runs } from './file-budget.ts';

/** What a test file's process records of itself. */
export interface OutputRecord {
  pid: number;
  ppid: number;
  start: number;
  /** The file's path. */
  file: string;
  /** What its standard output and error are, as /proc names them: socket:[123]. */
  outputs: string[];
}

/** Whether a process holds one of these open. Another user's process cannot be read, and is not the run's. */
function holds(pid: number, outputs: Set<string>): boolean {
  let fds: string[];
  try {
    fds = readdirSync(`/proc/${pid}/fd`);
  } catch {
    return false;
  }
  return fds.some((fd) => {
    try {
      return outputs.has(readlinkSync(`/proc/${pid}/fd/${fd}`));
    } catch {
      return false;
    }
  });
}

/** The processes that hold one of these outputs, but the phase's own and this one. */
const holdersOf = (procs: Proc[], outputs: Set<string>, phase: number): Proc[] => procs.filter((p) => runs(p) && p.pid !== phase && p.pid !== process.pid && holds(p.pid, outputs));

/** What a file left holding its output. */
export interface Left {
  file: string;
  procs: Proc[];
  /** Which of the processes there are now hold the output: one that ends may have started another that does. */
  holders: (procs: Proc[]) => Proc[];
  /** Says that the caller has ended them: later looks take the file up again, until nothing holds its output. */
  done: () => void;
}

/** How many looks in a row must find nothing that holds a file's output: one can miss a process started while it looks, by one that ends before it is looked at. */
const CLEAR_LOOKS = 2;

/**
 * Follows the output of the files a phase runs, from the records in dir.
 * Each look takes the processes there are now, and returns what files that
 * had ended by the look before left holding their output. It leaves a file
 * out until the caller is done with what it returned.
 */
export function outputWatch(dir: string, phase: number): { look(procs: Proc[]): Left[] } {
  const files = new Map<string, OutputRecord & { ended: boolean; ending: boolean; clear: number }>();
  return {
    look(procs) {
      const live = procs.filter(runs);
      const left: Left[] = [];
      for (const [name, f] of files) {
        if (f.ending || live.some((p) => p.pid === f.pid && p.start === f.start)) continue;
        if (!f.ended) {
          f.ended = true;
          continue;
        }
        const outputs = new Set(f.outputs);
        const holders = (now: Proc[]) => holdersOf(now, outputs, phase);
        const found = holders(live);
        if (found.length) {
          f.clear = 0;
          f.ending = true;
          left.push({ file: f.file, procs: found, holders, done: () => void (f.ending = false) });
        } else if (++f.clear >= CLEAR_LOOKS) files.delete(name);
      }
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.json')) continue;
        const f = JSON.parse(readFileSync(join(dir, name), 'utf8')) as OutputRecord;
        rmSync(join(dir, name));
        // A process a file forked loads the preload too, and is no file.
        if (f.ppid === phase && f.outputs.length) files.set(name, { ...f, ended: false, ending: false, clear: 0 });
      }
      return left;
    },
  };
}
