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
// The deterministic simulator (test/sim/) runs Callboard in its own process
// and replaces the clock outright with useClockSource: time then moves only
// when the simulator moves it, and a wait hands control to the simulator.
import { readFileSync } from 'node:fs';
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

/** The test clock's offset in milliseconds: 0 without one, or when its file is missing or unreadable. */
export function offsetMs(): number {
  const path = testClock();
  if (!path) return 0;
  try {
    const n = Number(readFileSync(path, 'utf8').trim());
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

/** Milliseconds since the epoch, on Callboard's clock. */
export function nowMs(): number {
  if (source) return source.nowMs();
  return Date.now() + offsetMs();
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
 * Blocks until ms have passed on Callboard's clock. Without a test clock it
 * is a plain sleep; with one, it sleeps in short real steps and ends as soon
 * as the clock has been advanced past the end.
 */
export function sleepSync(ms: number): void {
  if (source) return source.sleep(ms);
  if (!testClock()) {
    block(ms);
    return;
  }
  const end = nowMs() + ms;
  for (let left = ms; left > 0; left = end - nowMs()) block(Math.min(left, STEP_MS));
}

/** sleepSync for an event loop: lets other work run while it waits. */
export async function sleep(ms: number): Promise<void> {
  if (source) return source.sleep(ms);
  if (!testClock()) return new Promise((r) => setTimeout(r, ms));
  const end = nowMs() + ms;
  for (let left = ms; left > 0; left = end - nowMs()) await new Promise((r) => setTimeout(r, Math.min(left, STEP_MS)));
}
