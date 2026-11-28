// Deterministic interruption points for reproducing restart cases.
// CALLBOARD_CRASH_AT=after-launch  exits right after the adapter starts a
//                                   session, before Callboard records it.
// CALLBOARD_CRASH_AT=after-send     exits right after the adapter accepts a
//                                   prompt, before Callboard records it.
// CALLBOARD_CRASH_ROLE=<role>       limits the crash to one role.
export type CrashPoint = 'after-launch' | 'after-send';

export function crashPoint(point: CrashPoint, role?: string): void {
  if (process.env['CALLBOARD_CRASH_AT'] !== point) return;
  const onlyRole = process.env['CALLBOARD_CRASH_ROLE'];
  if (onlyRole && role && onlyRole !== role) return;
  process.stderr.write(`callboard: simulated interruption at ${point}${role ? ` (${role})` : ''}\n`);
  process.exit(70);
}
