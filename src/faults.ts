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
// CALLBOARD_CRASH_AT=rename-before-commit exits with a workspace's rename
//                                   written and not committed.
// CALLBOARD_CRASH_AT=rename-after-commit exits once it is committed, before
//                                   any folder moves.
// CALLBOARD_CRASH_AT=rename-between-moves exits after the first folder moved.
// CALLBOARD_CRASH_AT=advice-closed   exits while the advisor's points are taken
//                                   in: the batch is closed, no point is saved.
// CALLBOARD_CRASH_AT=advice-saved    exits there once they are saved, before
//                                   the prompt that gives the author them.
// CALLBOARD_CRASH_AT=after-write-start exits right after a write to GitHub
//                                   starts, before its answer is recorded.
// CALLBOARD_CRASH_ROLE=<role>       limits the crash to one role, or one step of a write.
// And pause points, for reproducing a race inside one command: a test in
// the same process sets a hook (onPausePoint), which runs at each point. The
// simulator lets the world act there.
// close-checked                     a close found every session ready for
//                                   /exit, and has not ended any yet.
// launch-prepared                   a launch made its worktree, and has not
//                                   recorded itself yet.
// launch-recorded                   a launch recorded itself, and has not
//                                   asked for its session yet.
// workspace-checked                 workspace set found that the name is no
//                                   former one, and has not saved it yet.
// workspace-write                   a command is about to write for the
//                                   workspace it was given (inWorkspace).

export type CrashPoint = 'after-launch' | 'before-send' | 'after-send' | 'after-log-unlink' | 'after-write-start' | 'rename-before-commit' | 'rename-after-commit' | 'rename-between-moves' | 'advice-closed' | 'advice-saved';

export function crashPoint(point: CrashPoint, role?: string): void {
  if (process.env['CALLBOARD_CRASH_AT'] !== point) return;
  const onlyRole = process.env['CALLBOARD_CRASH_ROLE'];
  if (onlyRole && role && onlyRole !== role) return;
  process.stderr.write(`callboard: simulated interruption at ${point}${role ? ` (${role})` : ''}\n`);
  process.exit(70);
}

export type PausePoint = 'close-checked' | 'launch-prepared' | 'launch-recorded' | 'workspace-checked' | 'workspace-write';

let hook: ((point: PausePoint) => void) | null = null;

/** Runs `f` at every pause point of this process, until it is called with null. Only tests call this. */
export function onPausePoint(f: ((point: PausePoint) => void) | null): void {
  hook = f;
}

export function pausePoint(point: PausePoint): void {
  hook?.(point);
}
