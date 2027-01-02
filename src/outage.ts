// What waits because GitHub could not be reached: a publish the developer
// approved (src/publishing/publish.ts) and the watcher's reads of a PR (src/prwatch.ts).
// Each is tried again by itself, less often each time, and a call that GitHub
// answers brings what waits forward. Attention shows them all as one item.
import { type DB, getSetting, now, setSetting } from './db.ts';
import { nowMs } from './clock.ts';
import { type Failure, pauseMs } from './core/again.ts';
import { unreachable, type WriteRead } from './core/ghwrites.ts';
import { all, one, run, type PrRow, type PublishRow } from './store.ts';

/** When something is tried again by itself after this many failures of one kind in a row (src/core/again.ts), or null for not. */
export function againAt(failure: Failure, failures: number): string | null {
  const pause = pauseMs(failure, failures);
  return pause === null ? null : new Date(nowMs() + pause).toISOString();
}

/** A failed publish that could not reach GitHub: how many tries in a row could not, and since when; null for any other. */
export function unreached(r: PublishRow | undefined): NonNullable<WriteRead['unreachable']> | null {
  return r?.status === 'failed' && r.before_json ? (JSON.parse(r.before_json) as WriteRead).unreachable ?? null : null;
}

/** Whether a failed publish sent nothing, as what GitHub has could not be read first. */
export const unsent = (r: PublishRow | undefined): boolean => r?.status === 'failed' && !!r.before_json && (JSON.parse(r.before_json) as WriteRead).unread === true;

/** What a publish that could not reach GitHub keeps, the attempt before it given, and when it is tried again. */
export function nextTry(last: PublishRow | undefined): { unreachable: NonNullable<WriteRead['unreachable']>; at: string } {
  const before = unreached(last);
  const tries = (before?.tries ?? 0) + 1;
  return { unreachable: { tries, since: before?.since ?? now() }, at: againAt('unreachable', tries)! };
}

/**
 * GitHub answered: the reads of PRs that could not reach it are due now, and
 * any failed read of this task's PR, which the call may have been about. A
 * read under way goes on.
 */
export function readsForward(db: DB, taskId: string | null = null): void {
  for (const p of all<PrRow>(db, 'SELECT * FROM prs WHERE error IS NOT NULL AND due_at IS NOT NULL AND poll_started_at IS NULL')) {
    if (p.task_id === taskId || unreachable(p.error!)) run(db, 'UPDATE prs SET due_at = NULL WHERE task_id = ?', p.task_id);
  }
}

/** GitHub can be reached again: the publishes and the briefings' posts that wait for it are due now. */
export function publishesForward(db: DB): void {
  run(db, "UPDATE publishes SET retry_at = ? WHERE status = 'failed' AND retry_at > ? AND json_extract(before_json, '$.unreachable') IS NOT NULL", now(), now());
  for (const b of all<{ id: number; post_error: string }>(db, 'SELECT id, post_error FROM briefings WHERE posted_at IS NULL AND post_error IS NOT NULL AND post_retry_at > ?', now())) {
    if (unreachable(b.post_error)) run(db, 'UPDATE briefings SET post_retry_at = ? WHERE id = ?', now(), b.id);
  }
}

/** A task's briefing whose post on its PR waits because GitHub could not be reached, with since when, or undefined. */
export function unpostedBriefing(db: DB, taskId: string): { id: number; error: string; next: string; since: string } | undefined {
  const b = all<{ id: number; post_error: string; post_retry_at: string; created_at: string }>(db,
    'SELECT id, post_error, post_retry_at, created_at FROM briefings WHERE task_id = ? AND posted_at IS NULL AND deleted_at IS NULL AND post_error IS NOT NULL AND post_attempts > 0 AND post_retry_at IS NOT NULL ORDER BY id', taskId)
    .find((x) => unreachable(x.post_error));
  if (!b) return undefined;
  // Only the first failure in a row is logged.
  const at = one<{ at: string }>(db, "SELECT at FROM events WHERE task_id = ? AND kind = 'briefing-post-failed' AND detail LIKE ? ORDER BY id DESC LIMIT 1", taskId, `briefing B${b.id} %`)?.at;
  return { id: b.id, error: b.post_error, next: b.post_retry_at, since: at ?? b.created_at };
}

/**
 * A read that a pass asks by itself, for no publish and no poll: undefined
 * when it fails, and until its pause is over, which grows with each failure
 * in a row as a publish's does. What it is not to catch, letThrough throws.
 */
export function pausedRead<T>(db: DB, key: string, read: () => T, letThrough: (e: unknown) => void): T | undefined {
  const failed = JSON.parse(getSetting(db, key, 'null')) as { tries: number; at: string } | null;
  if (failed && failed.at > now()) return undefined;
  let got: T;
  try {
    got = read();
  } catch (e) {
    letThrough(e);
    const tries = (failed?.tries ?? 0) + 1;
    setSetting(db, key, JSON.stringify({ tries, at: againAt('unreachable', tries) }));
    return undefined;
  }
  if (failed) setSetting(db, key, 'null');
  return got;
}
