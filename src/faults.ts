// Deterministic interruption points for reproducing restart cases.
// CALLBOARD_CRASH_AT=after-launch  exits right after the adapter starts a
//                                   session, before Callboard records it.
// CALLBOARD_CRASH_AT=before-send    exits right after Callboard claims a
//                                   prompt for sending, before the adapter
//                                   types it.
// CALLBOARD_CRASH_AT=after-send     exits right after the adapter accepts a
//                                   prompt, before Callboard records it.
// CALLBOARD_CRASH_AT=after-log-unlink exits right after the session-log
//                                   sweep deletes a file, before the rest
//                                   of its launch's files go.
// CALLBOARD_CRASH_ROLE=<role>       limits the crash to one role.
// And pause points, for reproducing a race inside one command:
// CALLBOARD_PAUSE_AT=close-checked  with CALLBOARD_PAUSE_DIR=<dir>: a close
//                                   that found every session ready for
//                                   /exit writes <dir>/close-checked.waiting
//                                   and waits, before it ends any session,
//                                   until <dir>/close-checked.open exists.
// In one process, a test sets a hook instead (onPausePoint), which runs at
// each point; the simulator lets the world act there.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type CrashPoint = 'after-launch' | 'before-send' | 'after-send' | 'after-log-unlink';

export function crashPoint(point: CrashPoint, role?: string): void {
  if (process.env['CALLBOARD_CRASH_AT'] !== point) return;
  const onlyRole = process.env['CALLBOARD_CRASH_ROLE'];
  if (onlyRole && role && onlyRole !== role) return;
  process.stderr.write(`callboard: simulated interruption at ${point}${role ? ` (${role})` : ''}\n`);
  process.exit(70);
}

export type PausePoint = 'close-checked';

let hook: ((point: PausePoint) => void) | null = null;

/** Runs `f` at every pause point of this process, until it is called with null. Only tests call this. */
export function onPausePoint(f: ((point: PausePoint) => void) | null): void {
  hook = f;
}

/** Waits at `point`, in wall time, while CALLBOARD_PAUSE_AT names it, until the test opens it. */
export function pausePoint(point: PausePoint): void {
  if (hook) return hook(point);
  const dir = process.env['CALLBOARD_PAUSE_DIR'];
  if (process.env['CALLBOARD_PAUSE_AT'] !== point || !dir) return;
  writeFileSync(join(dir, `${point}.waiting`), '');
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (!existsSync(join(dir, `${point}.open`))) Atomics.wait(cell, 0, 0, 50);
}
