// The pure rules for deleting the logs of Callboard's own sessions
// (src/sessionlogs.ts): when a closed task's logs are due, when the watcher
// sweeps, the order files go in, and when a read reached a file's end.
// docs/journal/2026-12-18-session-log-gc.md.

export const DAY_MS = 86_400_000;

/** sessions.keep-days, read: a number of days, or off. */
export type KeepDays = number | 'off';

export function parseKeepDays(v: string): KeepDays {
  const s = v.trim();
  if (s === 'off') return 'off';
  if (!/^[1-9]\d{0,4}$/.test(s)) throw new Error(`sessions.keep-days is a whole number of days, at least 1, or off, not "${v}"`);
  return Number(s);
}

/**
 * When the logs of a task closed at closedAt are due to go, in epoch ms, or
 * null when they are kept. The one place the cutoff is decided: a rule other
 * than days after the close changes only this.
 */
export function logsDueAt(closedAt: string, keep: KeepDays): number | null {
  if (keep === 'off') return null;
  const at = Date.parse(closedAt);
  return Number.isFinite(at) ? at + keep * DAY_MS : null;
}

/**
 * Whether the watcher starts a sweep now, given when the last one finished
 * (null: never). The one place its timing is decided.
 */
export function sweepDue(lastDoneAt: string | null, nowMs: number): boolean {
  if (!lastDoneAt) return true;
  const at = Date.parse(lastDoneAt);
  return !Number.isFinite(at) || nowMs - at >= DAY_MS;
}

/** The most launches, and the most transcript bytes read, in one watcher pass; a launch larger than the budget goes alone. */
export const LAUNCHES_PER_PASS = 10;
export const BYTES_PER_PASS = 256 * 1024 * 1024;

export type LogRole = 'main' | 'subagent' | 'sidecar';

const ORDER: Record<LogRole, number> = { sidecar: 0, subagent: 1, main: 2 };

/**
 * Children first: sidecars, then subagents' transcripts, then the main
 * transcript or rollout. A launch interrupted part way never leaves a
 * subagent whose main transcript is gone.
 */
export function deletionOrder<T extends { role: LogRole; path: string }>(files: T[]): T[] {
  return [...files].sort((a, b) => ORDER[a.role] - ORDER[b.role] || a.path.localeCompare(b.path));
}

/**
 * Whether a read that stopped at offset reached a file's end: at its size,
 * or with no newline after it, a last line the session never finished,
 * which no read can take and which no session will finish.
 */
export function readToEnd(offset: number, size: number, tailHasNewline: boolean): boolean {
  return offset >= size || !tailHasNewline;
}

/** The directories between a file and the root, nearest first, the root left out: those a deletion may leave empty. */
export function dirsUpTo(file: string, root: string, sep = '/'): string[] {
  const r = root.endsWith(sep) ? root.slice(0, -1) : root;
  if (!file.startsWith(r + sep)) return [];
  const out: string[] = [];
  let d = file.slice(0, file.lastIndexOf(sep));
  while (d.length > r.length && d.startsWith(r + sep)) {
    out.push(d);
    d = d.slice(0, d.lastIndexOf(sep));
  }
  return out;
}
