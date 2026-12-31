// A launch whose session failed to start is started again by itself: as
// during a network outage, when Codex exits at once. Its pause is a waiting
// launch (launch_waits) with a time before which it does not start; after
// it, the launch waits its turn like any other (startWaiting). The advisor's
// sessions wait together (src/advisordown.ts), and the writer's with the
// input each was for (src/writer.ts), by the same rule.
import { logEvent, now, type DB } from './db.ts';
import { one, q, requesterOf, run, type LaunchRow } from './store.ts';
import { NOT_STARTED, tookPrompt } from './engine.ts';
import { noteStartFailed } from './advisordown.ts';
import { deferring } from './park.ts';
import { againAt } from './outage.ts';
import { localTime } from './ideas.ts';
import { PAUSES_MS } from './core/again.ts';

/** Whether a launch failed to start: it failed, and its session took no prompt, so nothing was done in it. */
export function failedToStart(db: DB, launch: LaunchRow | undefined): boolean {
  return launch?.status === 'failed' && !tookPrompt(db, launch);
}

/** The most starts in a row Callboard makes by itself after one that was asked for, and that one. */
export const MOST_STARTS = PAUSES_MS.length + 1;

/**
 * Puts off a launch just recorded as failed to its next try, when there is
 * one: called in the transaction that records the failure, so it is judged
 * once. The next launch is asked for by whoever asked for this one.
 */
export function pauseStart(db: DB, launchId: number): void {
  const launch = one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', launchId)!;
  const p = q.participant(db, launch.participant_id)!;
  const task = q.task(db, p.task_id)!;
  if (p.role === 'writer' || task.closed_at || deferring(task) || !failedToStart(db, launch)) return;
  if (p.role === 'advisor') return noteStartFailed(db, p, launch, (launch.cause ?? 'no cause recorded').replace(NOT_STARTED, ''));
  const failures = launch.start_failures + 1;
  const at = againAt('other', failures);
  if (!at) return;
  const by = requesterOf(launch) ?? { by: 'developer' as const };
  const reason = `L${launch.id} did not start: ${launch.cause ?? 'no cause recorded'}; Callboard tries again at ${localTime(at)}`;
  // In line from when it is due, not from now: it holds up nobody meanwhile, and does not go ahead of what waited longer.
  run(db, `INSERT OR REPLACE INTO launch_waits (participant_id, since, via, reason, checked_at, requested_by, requested_agent, not_before, failures) VALUES (?, ?, 'again', ?, ?, ?, ?, ?, ?)`,
    p.id, at, reason, now(), by.by, by.by === 'delegate' ? by.agent : null, at, failures);
  logEvent(db, 'launch-again', `${p.role}: ${reason} (try ${failures + 1} of ${MOST_STARTS})`, { task: p.task_id, participant: p.id });
}
