// Callboard's one clock. Every decision that depends on the time (a grace
// period, a timeout, idle detection, a cache's age, a recorded time compared
// with another) reads it here, never Date.now() or new Date() directly; a
// test in test/clock.test.ts fails if src/ gains a direct call.
//
// Tests move it forward instead of waiting. With CALLBOARD_TEST_CLOCK=<path>,
// nowMs() is the real clock plus the offset in milliseconds stored in that
// file, read on every call, so the CLI, the watcher, the console, and the
// hooks of the sessions Callboard launched all see the same time. The
// variable is ignored, with a warning, unless CALLBOARD_HOME is inside a test
// run's temp root, so it can never move a real home's clock.
//
// The file's first line is the offset; each later line, "+<ms>", adds to
// it. Moving the clock appends a line (advanceClock), one write that no
// other process's move can undo, as a read, change, and rewrite could.
//
// A test that pins a duration freezes the clock: the first line then holds
// the offset and, after a space, the real time to read in place of the real
// clock (clockText). Time then moves only when the test advances the clock,
// or a wait passes: as in the simulator, a wait moves the clock by its own
// length and returns at once. No real second, however busy the machine,
// reaches what the test asserts.
//
// The deterministic simulator (test/sim/) runs Callboard in its own process
// and replaces the clock outright with useClockSource: time then moves only
// when the simulator moves it, and a wait hands control to the simulator.
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

export const TEST_CLOCK = 'CALLBOARD_TEST_CLOCK';

/** The test temp roots a home must be inside: CALLBOARD_TEST_TMP, or a directory test/run.ts made (cb-run-*). */
export function insideTestRoot(home: string): boolean {
  const h = resolve(home);
  const root = process.env['CALLBOARD_TEST_TMP'];
  if (root && h.startsWith(resolve(root) + sep)) return true;
  return h.split(sep).slice(0, -1).some((part) => /^cb-run-/.test(part));
}

/** A clock that replaces the real one in this process. */
export interface ClockSource {
  nowMs(): number;
  /** A wait of ms on this clock; returns when the wait is over. */
  sleep(ms: number): void;
}

let source: ClockSource | null = null;

/** Replaces Callboard's clock in this process, or puts the real one back with null. For the simulator only. */
export function useClockSource(s: ClockSource | null): void {
  source = s;
}

let decided: { key: string; path: string | null } | null = null;

/** The test clock file in effect, or null. Decided once per environment; a refusal warns once. */
export function testClock(): string | null {
  const path = process.env[TEST_CLOCK] || '';
  const home = process.env['CALLBOARD_HOME'] || '';
  const key = `${path}\0${home}\0${process.env['CALLBOARD_TEST_TMP'] ?? ''}`;
  if (decided?.key === key) return decided.path;
  let active: string | null = null;
  if (path) {
    if (!home) process.stderr.write(`callboard: ignoring ${TEST_CLOCK}: it applies only with CALLBOARD_HOME set inside a test run's temp directory\n`);
    else if (!insideTestRoot(home)) process.stderr.write(`callboard: ignoring ${TEST_CLOCK}: CALLBOARD_HOME ${home} is not inside a test run's temp directory (CALLBOARD_TEST_TMP or cb-run-*)\n`);
    else active = resolve(path);
  }
  decided = { key, path: active };
  return active;
}

/** What a test clock's file says: the offset, and the real time the clock is frozen at, or null while it runs. */
export interface ClockFile {
  offset: number;
  frozenAt: number | null;
}

/**
 * Reads a test clock file's text: a first line "<offset>", or "<offset>
 * <frozen at>", and a line "+<ms>" for each move since. Anything unreadable
 * is no offset.
 */
export function parseClock(text: string): ClockFile {
  const [first = '', ...moves] = text.split('\n');
  const [a = '', b] = first.trim().split(/\s+/);
  let offset = Number(a);
  if (!Number.isFinite(offset)) offset = 0;
  for (const m of moves) {
    const n = Number(m.trim());
    if (m.trim() && Number.isFinite(n)) offset += n;
  }
  const at = b === undefined ? NaN : Number(b);
  return { offset, frozenAt: Number.isFinite(at) ? at : null };
}

/** A test clock file's first line, as parseClock reads it. */
export function clockText(c: ClockFile): string {
  return c.frozenAt === null ? String(c.offset) : `${c.offset} ${c.frozenAt}`;
}

/**
 * Moves the test clock in a file on by ms, frozen or not: one appended
 * line, so moves made at once by several processes all count.
 */
export function advanceClock(path: string, ms: number): void {
  appendFileSync(path, `\n+${ms}`);
}

/** The test clock file in effect, as read now: no offset, and running, without one or when its file is missing or unreadable. */
function clockFile(): ClockFile {
  const path = testClock();
  if (!path) return { offset: 0, frozenAt: null };
  try {
    return parseClock(readFileSync(path, 'utf8'));
  } catch {
    return { offset: 0, frozenAt: null };
  }
}

/** Milliseconds since the epoch, on Callboard's clock. */
export function nowMs(): number {
  if (source) return source.nowMs();
  const c = clockFile();
  return (c.frozenAt ?? Date.now()) + c.offset;
}

/**
 * The real time in milliseconds, for comparing with a file's modification
 * time, which no test clock or simulator moves. Never for a decision about
 * the workflow: those read nowMs().
 */
export function fileClockMs(): number {
  return Date.now();
}

/** The time now as an ISO 8601 string, on Callboard's clock: what Callboard records. */
export function nowIso(): string {
  return new Date(nowMs()).toISOString();
}

const block = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** How often a wait on the test clock looks at it again, in real milliseconds. */
const STEP_MS = 50;

/**
 * A wait on a frozen test clock: moves it on by ms, as the simulator's
 * clock moves, and says so; false when the clock in effect is not frozen.
 */
function passFrozen(ms: number): boolean {
  const path = testClock();
  if (!path) return false;
  if (clockFile().frozenAt === null) return false;
  advanceClock(path, Math.max(0, ms));
  return true;
}

/**
 * Blocks until ms have passed on Callboard's clock. Without a test clock it
 * is a plain sleep; with one, it sleeps in short real steps and ends as soon
 * as the clock has been advanced past the end; with a frozen one, it moves
 * the clock on by ms and returns.
 */
export function sleepSync(ms: number): void {
  if (source) return source.sleep(ms);
  if (!testClock()) {
    block(ms);
    return;
  }
  if (passFrozen(ms)) return;
  const end = nowMs() + ms;
  for (let left = ms; left > 0; left = end - nowMs()) block(Math.min(left, STEP_MS));
}

/** sleepSync for an event loop: lets other work run while it waits. */
export async function sleep(ms: number): Promise<void> {
  if (source) return source.sleep(ms);
  if (!testClock()) return new Promise((r) => setTimeout(r, ms));
  if (passFrozen(ms)) return;
  const end = nowMs() + ms;
  for (let left = ms; left > 0; left = end - nowMs()) await new Promise((r) => setTimeout(r, Math.min(left, STEP_MS)));
}
