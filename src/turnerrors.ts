// A turn that ended on an error, which the session's own log records
// (src/agents.ts reads it and keeps a turn-failed event): Callboard asks the
// session to go on by itself, by the rule for trying again
// (src/core/again.ts), and at a usage limit once the limit resets. What it
// does not ask again is [stopped]'s, or for an advisor its workspace's item.
import { type DB, logEvent } from './db.ts';
import { all, one, q, run, type HandoffRow, type LaunchRow, type ParticipantRow, type TaskRow } from './store.ts';
import { nowMs } from './clock.ts';
import { type Ctx, deliverable, ownThread, sendHandoff, stateOfEvent, TURN_FAILED, typedHold } from './engine.ts';
import { addHandoff } from './message.ts';
import { deferring } from './park.ts';
import { leftUndone, promptsOf } from './speakers.ts';
import { pauseMs } from './core/again.ts';
import { idleBackground, lazyProcs } from './background.ts';
import { GO_ON, goOnPrompt } from './core/prompts.ts';
import { limitReset, type TurnErrorKind } from './core/turnerrors.ts';

export interface TurnError {
  /** The event that records it. */
  spool: string;
  at: string;
  error: string;
  of: TurnErrorKind;
  /** How many turns in a row ended on such an error. */
  n: number;
  /** When a usage limit resets, where it says so. */
  resets: string | null;
}

/** Whether an event is the prompt Callboard typed to have the session go on, or its receipt. */
function isGoOn(db: DB, r: { event: string; payload: string }): boolean {
  if (r.event !== 'delivered' && r.event !== 'UserPromptSubmit') return false;
  const ids = ((JSON.parse(r.payload) as { nonces?: string[] }).nonces ?? []).map((n) => /^\[callboard handoff H(\d+)\]$/.exec(n)?.[1]);
  return ids.length > 0 && ids.every((id) => id && one(db, 'SELECT 1 FROM handoffs WHERE id = ? AND kind = ?', Number(id), GO_ON));
}

/** The error a session's last turn ended on, while nothing has happened in it since; null otherwise. */
export function turnError(db: DB, p: ParticipantRow, launch: LaunchRow | undefined = q.latestLaunch(db, p.id)): TurnError | null {
  if (!launch || launch.status !== 'confirmed') return null;
  const own = ownThread(launch);
  const last = one<{ at: string }>(db, `SELECT at FROM hook_events WHERE launch_id = ? AND event = '${TURN_FAILED}' ORDER BY at DESC LIMIT 1`, launch.id);
  if (!last) return null;
  const rows = all<{ spool_name: string; event: string; at: string; payload: string }>(db,
    `SELECT spool_name, event, at, payload FROM hook_events WHERE launch_id = ? AND ${own.sql} ORDER BY at DESC, spool_name DESC`, launch.id, ...own.args);
  let found: Omit<TurnError, 'n'> | null = null;
  let n = 0;
  for (const r of rows) {
    if (r.event === TURN_FAILED) {
      const x = JSON.parse(r.payload) as { error: string; of?: TurnErrorKind };
      const of = x.of ?? 'other';
      if (!found) found = { spool: r.spool_name, at: r.at, error: x.error, of, resets: of === 'limit' ? limitReset(x.error, Date.parse(r.at)) : null };
      else if (of !== found.of) break;
      n++;
    } else if (found) {
      // A turn that ended well, or another's prompt, starts the count again.
      if (['Stop', 'agent-turn-complete', 'said'].includes(r.event) || (['delivered', 'UserPromptSubmit'].includes(r.event) && !isGoOn(db, r))) break;
    } else {
      const s = stateOfEvent(p.harness, r.event, r.payload);
      if (s && !(r.event === 'Notification' && s === 'idle')) return null; // It has gone on since.
    }
  }
  return found && { ...found, n };
}

/** When Callboard asks a session to go on after such an error, or null when it does not. */
function dueAt(e: TurnError): string | null {
  if (e.of !== 'connection') return e.resets;
  const pause = pauseMs('other', e.n);
  return pause === null ? null : new Date(Date.parse(e.at) + pause).toISOString();
}

/** Whether Callboard may type into the task's sessions by itself. */
function delivers(db: DB, task: TaskRow): boolean {
  const ini = q.initiative(db, task.initiative_id)!;
  return !task.closed_at && !deferring(task) && (ini.lifecycle === 'active' ? ini.delivery === 1 : ['advisor', 'writer'].includes(ini.lifecycle));
}

/**
 * When Callboard asks the session to go on by itself after the error its turn
 * ended on; null when it does not, when the developer typed into it last or
 * anyone holds it, or when a task's session has nothing left to do
 * (leftUndone). The advisor's, the memory-maker's, and the writer's sessions
 * always go on: not all they do is a signal, and they change no task's branch.
 */
export function goesOnAt(c: Ctx, p: ParticipantRow): { e: TurnError; at: string } | null {
  const db = c.db;
  const e = turnError(db, p);
  const at = e && dueAt(e);
  const task = q.task(db, p.task_id);
  if (!at || !task || !delivers(db, task) || typedHold(db, p) || promptsOf(db, p)[0]?.speaker.who === 'developer') return null;
  if (q.initiative(db, task.initiative_id)!.lifecycle === 'active' && !leftUndone(c, p)) return null;
  return { e: e!, at };
}

/** Whether a prompt to go on is still for the error its session's last turn ended on: not once the session has gone on. */
export function goOnStands(c: Ctx, h: HandoffRow): boolean {
  return h.trigger_key === `${GO_ON}:${goesOnAt(c, q.participant(c.db, h.to_participant)!)?.e.spool}`;
}

/** Asks each session whose turn ended on an error to go on, once its pause is over. */
export function goOnPass(c: Ctx): void {
  const db = c.db;
  const procs = lazyProcs(c);
  // One not typed yet that something else has overtaken.
  for (const h of all<HandoffRow>(db, "SELECT * FROM handoffs WHERE kind = ? AND status = 'pending'", GO_ON)) {
    if (goOnStands(c, h)) continue;
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = 'superseded: the session has gone on' WHERE id = ?", h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled: the session has gone on`, { task: h.task_id, participant: h.to_participant });
  }
  for (const p of all<ParticipantRow>(db, `SELECT * FROM participants WHERE status = 'running' AND state = 'idle'
      AND EXISTS (SELECT 1 FROM hook_events h WHERE h.participant_id = participants.id AND h.event = '${TURN_FAILED}') ORDER BY id`)) {
    const due = goesOnAt(c, p);
    if (!due || Date.parse(due.at) > nowMs() || !deliverable(c, p).ok) continue;
    // Its harness wakes it when that work ends.
    const bg = idleBackground(procs, p);
    if (bg && !bg.stale) continue;
    const task = q.task(db, p.task_id)!;
    const id = addHandoff(db, task, `${GO_ON}:${due.e.spool}`, GO_ON, p.id, (h) => goOnPrompt({ id: h, task: q.initiative(db, task.initiative_id)!.lifecycle === 'active' ? task.id : null, error: due.e.error, limit: due.e.of === 'limit' }));
    const h = one<HandoffRow>(db, 'SELECT * FROM handoffs WHERE id = ?', id)!;
    if (h.status === 'pending') sendHandoff(c, task, h);
  }
}
