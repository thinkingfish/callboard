// Runs one callboard command in this process, through the CLI's own main():
// its lane checks, argument parsing, and handlers, as bin/callboard would run
// them, without starting Node, loading every module, and opening the
// database again for each call. The end-to-end tests run most commands this
// way (test/helpers.ts); the simulator runs every command this way
// (test/sim/world.ts).
//
// The command's whole environment is passed in: for the call, process.env is
// exactly that environment, the working directory is cwd, process.exit
// becomes a thrown Exit, and output is captured instead of printed. All of
// it is put back before the call returns. That works only because a command
// run this way is synchronous: one that leaves work for the event loop (a
// server, a timer, a promise) would run it later under the test's own
// environment, so it is refused here and must be spawned (see spawned() in
// test/helpers.ts).
import { main } from '../src/cli.ts';
import type { CliIo } from '../src/cli/common.ts';
import type { DB } from '../src/db.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';

export interface InProcessResult {
  /**
   * The exit status bin/callboard would have exited with; null, with no
   * output, when cwd cannot be entered (a removed worktree), as spawnSync
   * reports a command it could not start there.
   */
  status: number | null;
  stdout: string;
  stderr: string;
  /** Standard output and error as written, interleaved. */
  out: string;
}

class Exit extends Error {
  code: number;
  constructor(code: number) {
    super(`exit ${code}`);
    this.code = code;
  }
}

/** Makes process.env exactly env (in place: the C environment, which homedir() and child processes read, follows it). */
function setEnv(env: NodeJS.ProcessEnv): void {
  for (const k of Object.keys(process.env)) if (env[k] === undefined) delete process.env[k];
  for (const [k, v] of Object.entries(env)) if (v !== undefined && process.env[k] !== v) process.env[k] = v;
}

/** The kinds of the event loop's live resources, and how many of each: what a command left running shows as more of a kind. */
function resources(): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of process.getActiveResourcesInfo()) m.set(r, (m.get(r) ?? 0) + 1);
  return m;
}

export function runInProcess(
  argv: string[], o: { cwd: string; env: NodeJS.ProcessEnv; stdin?: string; adapter?: TmuxAdapter; db?: DB },
): InProcessResult {
  const savedEnv = { ...process.env };
  const cwd = process.cwd();
  let stdout = '';
  let stderr = '';
  let out = '';
  const capture = (to: 'stdout' | 'stderr') => (s: string | Uint8Array, ...rest: unknown[]) => {
    const text = typeof s === 'string' ? s : Buffer.from(s).toString('utf8');
    if (to === 'stdout') stdout += text;
    else stderr += text;
    out += text;
    // A write's callback, when given, as a stream would call it.
    const cb = rest.find((x) => typeof x === 'function') as (() => void) | undefined;
    cb?.();
    return true;
  };
  const writes = { stdout: process.stdout.write, stderr: process.stderr.write };
  const tty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
  const exit = process.exit;
  const exitCode = process.exitCode;
  /** The first exit's status, and how many times the command exited: a second exit, or a return after one, means an exit was caught. */
  let exited: number | null = null;
  let exits = 0;
  const opened: DB[] = [];
  const before = resources();
  let status = 0;
  let caughtExit = false;
  // Everything the call changes is changed inside the try, so that the
  // finally puts it back even when setting up fails part way.
  try {
    setEnv(o.env);
    try {
      process.chdir(o.cwd);
    } catch {
      return { status: null, stdout: '', stderr: '', out: '' };
    }
    process.stdout.write = capture('stdout') as typeof process.stdout.write;
    process.stderr.write = capture('stderr') as typeof process.stderr.write;
    // As through a pipe to the spawned command.
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true, writable: true });
    process.exit = ((code?: number | string | null) => {
      exits++;
      exited ??= Number(code ?? process.exitCode ?? 0);
      throw new Exit(exited);
    }) as typeof process.exit;
    process.exitCode = undefined;
    const io: CliIo = { stdin: o.stdin ?? '', opened, ...(o.adapter ? { adapter: o.adapter } : {}), ...(o.db ? { db: o.db } : {}) };
    main(argv, io);
    status = Number(process.exitCode ?? 0);
    caughtExit = exits > 0;
  } catch (e) {
    if (e instanceof Exit) {
      status = e.code;
      caughtExit = exits > 1;
    } else {
      // As Node reports an uncaught exception, and exits with 1.
      status = 1;
      const text = `${(e as Error).stack ?? String(e)}\n`;
      stderr += text;
      out += `\n(uncaught) ${text}`;
      caughtExit = exits > 0;
    }
  } finally {
    for (const db of opened) {
      try {
        db.close();
      } catch {
        /* already closed by the command */
      }
    }
    process.stdout.write = writes.stdout;
    process.stderr.write = writes.stderr;
    if (tty) Object.defineProperty(process.stdout, 'isTTY', tty);
    else delete (process.stdout as { isTTY?: boolean }).isTTY;
    process.exit = exit;
    process.exitCode = exitCode;
    process.chdir(cwd);
    setEnv(savedEnv);
  }
  const shown = `callboard ${argv.join(' ')}`;
  // A spawned command would have stopped at its exit; this one went on.
  if (caughtExit) throw new Error(`${shown}: its exit (${exited}) was caught inside the command, which went on running; run it spawned, or let the exit through\n${out}`);
  const after = resources();
  const left = [...after].filter(([k, n]) => n > (before.get(k) ?? 0)).map(([k, n]) => `${k} ×${n - (before.get(k) ?? 0)}`);
  if (left.length) throw new Error(`${shown} left work for the event loop (${left.join(', ')}), which would run under this process's own environment: run it spawned\n${out}`);
  return { status, stdout, stderr, out };
}
