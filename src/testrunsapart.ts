// The test runs that are in no queue callboard tests reads: each runner
// queues in its own environment's directory ($XDG_RUNTIME_DIR, or the temp
// directory), so one given another directory waits for nobody and is listed
// nowhere, while it uses the same machine. They are found in /proc, by their
// command and environment, and only named: nothing here is counted or moved.
import { existsSync, readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { RunSession } from './core/testqueue.ts';
import { cmdline, processAgeS, processTable, treeOf } from './resources.ts';
import { sessionOf } from './testqueuefiles.ts';

export interface RunApart {
  pid: number;
  /** Its queue directory, as it names it: inside a sandbox, the sandbox's own. */
  queue: string;
  /** The directory it tests, a real path where this process can resolve it. */
  cwd: string;
  session: RunSession | null;
  forMs: number | null;
}

/** What the process started with; null when it cannot be read (gone, or another user's). */
function environ(dir: string): NodeJS.ProcessEnv | null {
  try {
    return Object.fromEntries(readFileSync(join(dir, 'environ'), 'utf8').split('\0').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  } catch {
    return null;
  }
}

/** The queue directory of a run with this environment: lockDir in test/run.ts, whose tmpdir() reads the same variables. */
const queueOf = (env: NodeJS.ProcessEnv) => env['XDG_RUNTIME_DIR'] || env['TMPDIR'] || env['TMP'] || env['TEMP'] || '/tmp';

/** Which directory a path is, as the process at `dir` sees it: by device and inode, or by the path where that cannot be read. */
function identity(path: string, dir?: string): string {
  const root = dir && existsSync(join(dir, 'root')) ? join(dir, 'root') : '/';
  try {
    const st = statSync(join(root, path));
    return `${st.dev}:${st.ino}`;
  } catch {
    return resolve(path);
  }
}

/** The project a process runs the test runner of (test/run.ts beside test/admission.ts), from its command line; null when it is no runner. */
function projectOf(args: readonly string[] | null, dir: string): string | null {
  if (!args || !/(?:^|\/)node$/.test(args[0]!)) return null;
  const script = args.slice(1).find((a) => !a.startsWith('-'));
  if (!script || !/(?:^|\/)test\/run\.ts$/.test(script)) return null;
  try {
    const cwd = readlinkSync(join(dir, 'cwd'));
    const project = resolve(cwd, script, '..', '..');
    // Seen through the process's own links, as its paths may be a sandbox's.
    const seen = script.startsWith('/') ? join(existsSync(join(dir, 'root')) ? join(dir, 'root') : '/', project) : join(dir, 'cwd', script, '..', '..');
    return existsSync(join(seen, 'test', 'admission.ts')) ? project : null;
  } catch {
    return null;
  }
}

/**
 * The runs whose queue directory is not `queue`, by pid. Left out are those
 * the runner's own tests start: runs under another run, and runs whose queue
 * is in a test run's directory (cb-run-*), as when one of those tests is run
 * without the runner. So is a process whose environment cannot be read,
 * since where it queues is not known.
 */
export function runsApart(queue: string, procDir: string): RunApart[] {
  const t = processTable(procDir);
  if (!t) return [];
  const runners = new Map<number, string>();
  for (const pid of [...t.children.values()].flat()) {
    const project = projectOf(cmdline(t, pid), join(procDir, String(pid)));
    if (project) runners.set(pid, project);
  }
  const nested = new Set([...runners.keys()].flatMap((pid) => treeOf(t, pid).slice(1)));
  const here = identity(queue);
  const out: RunApart[] = [];
  for (const [pid, project] of [...runners].sort(([a], [b]) => a - b)) {
    const dir = join(procDir, String(pid));
    const env = nested.has(pid) ? null : environ(dir);
    if (!env) continue;
    const at = queueOf(env);
    if (/(?:^|\/)cb-run-/.test(at) || identity(at, dir) === here) continue;
    const age = processAgeS(t, pid);
    let cwd = env['CALLBOARD_TEST_PROJECT'] || project;
    try {
      cwd = realpathSync(cwd);
    } catch {
      /* a sandbox's own path */
    }
    out.push({ pid, queue: at, cwd, forMs: age === null ? null : age * 1000,
      session: sessionOf({ task: env['CALLBOARD_TASK'], home: env['CALLBOARD_HOME_ID'], participant: env['CALLBOARD_PARTICIPANT'] }) });
  }
  return out;
}
