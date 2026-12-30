// Synchronous spawns that run inside an agent's sandbox. Codex's Linux
// sandbox (workspace-write) forbids shutdown(2), which Node's spawnSync calls
// on a child's standard input when it is a pipe, Node's default: the call
// throws `spawnSync <cmd> EPERM` although the child ran and exited 0, and a
// call that passes `input` hangs, since the child never reads the end of it.
// These take the same arguments as node:child_process's and return the same,
// but a child's standard input is never a pipe: /dev/null where the caller
// passes no input, and a temporary file holding it where it does. Every other
// file imports execFileSync and spawnSync from here (test/sandbox-io.test.ts
// checks), and the asynchronous spawns, which the sandbox lets close a pipe,
// stay node:child_process's.
import cp, { type StdioOptions } from 'node:child_process';
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Opts {
  stdio?: StdioOptions;
  input?: string | NodeJS.ArrayBufferView;
  [k: string]: unknown;
}

/** The three standard streams' settings, as an array a caller's stdio expands to. */
function streams(stdio: StdioOptions | undefined): unknown[] {
  if (stdio === undefined) return ['pipe', 'pipe', 'pipe'];
  if (typeof stdio === 'string') return [stdio, stdio, stdio];
  return [...stdio];
}

/** The input as a file opened for reading, already unlinked, so nothing is left behind whatever happens to the call. */
function inputFd(input: string | NodeJS.ArrayBufferView): number {
  const path = join(tmpdir(), `callboard-stdin-${process.pid}-${randomBytes(6).toString('hex')}`);
  writeFileSync(path, input, { flag: 'wx', mode: 0o600 });
  try {
    return openSync(path, 'r');
  } finally {
    unlinkSync(path);
  }
}

/** Runs call with options whose standard input is not a pipe, closing the input's file after. */
function withStdin<T>(options: Opts | undefined, call: (o: Opts) => T): T {
  const { input, ...rest } = options ?? {};
  const io = streams(rest.stdio);
  const stdin = io[0] ?? 'pipe';
  if (stdin !== 'pipe' && stdin !== 'overlapped' && stdin !== null) {
    // The caller chose its standard input; input with it would be Node's error to raise.
    return call(options ?? {});
  }
  const fd = input === undefined || (typeof input === 'string' && input === '') ? null : inputFd(input);
  try {
    io[0] = fd ?? 'ignore';
    return call({ ...rest, stdio: io as StdioOptions });
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Splits (file, args?, options?) as node:child_process does: args may be left out. */
function split(args: unknown, options: unknown): [readonly string[], Opts | undefined] {
  return Array.isArray(args) ? [args as readonly string[], options as Opts | undefined] : [[], args as Opts | undefined];
}

// Each calls node:child_process's function as it is at the time of the call, so a test that replaces it (test/thread-reads.ts) sees these calls too.
export const execFileSync = ((file: string, args?: unknown, options?: unknown) => {
  const [a, o] = split(args, options);
  return withStdin(o, (opts) => cp.execFileSync(file, a, opts as cp.ExecFileSyncOptions));
}) as typeof cp.execFileSync;

export const spawnSync = ((command: string, args?: unknown, options?: unknown) => {
  const [a, o] = split(args, options);
  return withStdin(o, (opts) => cp.spawnSync(command, a, opts as cp.SpawnSyncOptions));
}) as typeof cp.spawnSync;

/**
 * The environment for a git command that reads commits as they are, which is
 * what a push sends: a repository's replacement refs and grafts can show it
 * others in their place, on this machine alone.
 */
export const exactGit = (): NodeJS.ProcessEnv => ({ ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' });
