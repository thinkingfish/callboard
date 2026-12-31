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
// CALLBOARD_CRASH_AT=after-write-start exits right after a write to GitHub
//                                   starts, before its answer is recorded.
// CALLBOARD_CRASH_ROLE=<role>       limits the crash to one role, or one step of a write.
// And pause points, for reproducing a race inside one command: a test in
// the same process sets a hook (onPausePoint), which runs at each point. The
// simulator lets the world act there.
// close-checked                     a close found every session ready for
//                                   /exit, and has not ended any yet.

export type CrashPoint = 'after-launch' | 'before-send' | 'after-send' | 'after-log-unlink' | 'after-write-start';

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

export function pausePoint(point: PausePoint): void {
  hook?.(point);
}
