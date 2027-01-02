// Signals Callboard refused (rejected_signals). A session's signal goes
// through the spool, and most checks come when a pass reads it: the command
// that sent it said it was queued, and the session has gone on. So a refusal
// is told to the session that sent it, by a handoff, and only one no session
// will act on is the developer's to see: its sender is unknown, external, or
// ended; its task is closed; delivery is off; or it was told once and sent
// the same again. Each row names its workspace and its task, so the item is
// listed under them.
//
// A signal whose handling needs an answer GitHub or origin has not given yet
// is not refused: it waits in the spool, and later passes handle it
// (signalWaited), up to a limit.
import { type DB, getSetting, logEvent, now, setSetting, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { all, one, q, run, type ParticipantRow } from './store.ts';
import { SIGNAL_REJECTED, SIGNAL_WORDS, signalRejectedPrompt } from './core/prompts.ts';
import { addHandoff } from './message.ts';

/** A refusal whose reason names what another workspace holds: `told` is what the sender and its workspace's views read instead. */
export class SignalRefused extends Error {
  told: string;
  constructor(reason: string, told: string) {
    super(reason);
    this.told = told;
  }
}

/** The roles told of a refusal: a task's own sessions, the advisors, and the writer. The memory-maker is told with its next batch (nextBatch). */
const TOLD_ROLES = new Set(['author', 'reviewer', 'worker', 'advisor', 'writer']);

/** Of those, the roles whose next session takes up other work: only the session that sent the signal can act on its notice. */
const STANDING_ROLES = new Set(['advisor', 'writer']);

/** A session that has not ended, as far as Callboard knows: a launch it could not confirm yet may still be (reconcileLaunches). */
const UP: readonly string[] = ['launching', 'unconfirmed', 'ambiguous', 'running'];

/**
 * Whether the launch a signal names is its sender's current one. A signal
 * that names none, as from a shell, is nobody's in particular. Codex may
 * send one before Callboard has confirmed its launch, in its first turn, and
 * a slow start can be confirmed after the launch timeout made it unconfirmed.
 * A launch that is no text or number names none: a session may write
 * anything, and an error here would leave its signal in the spool, in the
 * way of every later one.
 */
const fromCurrent = (db: DB, p: ParticipantRow, launch: unknown): boolean =>
  (typeof launch === 'string' || typeof launch === 'number') && launch !== '' && q.latestLaunch(db, p.id)?.id === Number(launch) && UP.includes(p.status);

/** A refused signal's notice that has not been typed to an advisor or the writer yet: its session stays until it is. */
export const noticeWaits = (db: DB, p: ParticipantRow): boolean =>
  one(db, `SELECT 1 FROM handoffs WHERE to_participant = ? AND kind = '${SIGNAL_REJECTED}' AND status IN ('pending', 'sending')`, p.id) !== undefined;

/** Cancels the notices for an advisor or the writer whose session has been replaced or ended since: the refusal is then the developer's to see. */
export function dropStaleNotices(db: DB, p: ParticipantRow): void {
  for (const h of all<{ id: number; launch: string | number | null }>(db, `SELECT h.id, json_extract(r.payload, '$.launch') AS launch FROM handoffs h JOIN rejected_signals r ON r.id = (SELECT MIN(id) FROM rejected_signals WHERE handoff_id = h.id)
      WHERE h.to_participant = ? AND h.kind = '${SIGNAL_REJECTED}' AND h.status = 'pending'`, p.id)) {
    if (fromCurrent(db, p, h.launch)) continue;
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = 'superseded: the session that sent the signal has ended' WHERE id = ?", h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled: the session that sent the refused signal has ended`, { task: p.task_id, participant: p.id });
  }
}

/** A session that a prompt still reaches: it runs, or may once its launch is confirmed, or was lost and starts again (callboard resume). Not one planned, ended, failed, or external. */
export const REACHABLE: readonly string[] = [...UP, 'offline'];

export const workspaceOfTask = (db: DB, id: string): string | undefined =>
  one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', id)?.client;

export interface Origin { client: string | null; task: string | null; participant: ParticipantRow | null }

/**
 * Who sent a signal, as far as it can be trusted. `lane` is the workspace
 * whose lane sent it, null for a lane directory of none, undefined for the
 * spool itself: a lane's signal is its workspace's, whatever task or session
 * of another it names.
 */
export function originOf(db: DB, d: Record<string, unknown>, lane: string | null | undefined): Origin {
  if (lane === null) return { client: null, task: null, participant: null };
  const str = (k: string): string => wordOf(d, k);
  const ours = (task: string) => {
    const w = workspaceOfTask(db, task);
    return w !== undefined && (lane === undefined || w === lane);
  };
  // Another workspace's participant counts for no more than one nobody has, before anything falls back on it: who is told must not differ either.
  const mine = (p: ParticipantRow | undefined) => (p && ours(p.task_id) ? p : null);
  let participant = str('participant') ? mine(q.participant(db, str('participant'))) : null;
  if (!participant && str('launch')) participant = mine(one<ParticipantRow>(db, 'SELECT p.* FROM participants p JOIN launches l ON l.participant_id = p.id WHERE l.id = ?', Number(str('launch'))));
  if (!participant && !str('participant') && str('as') && str('task')) participant = mine(one<ParticipantRow>(db, 'SELECT * FROM participants WHERE task_id = ? AND agent_name = ?', str('task'), str('as')));
  // The sender's own task: one it named wrongly is in the reason.
  const task = participant?.task_id ?? (str('task') && ours(str('task')) ? str('task') : null);
  const named = str('workspace') && one(db, 'SELECT 1 FROM clients WHERE name = ?', str('workspace')) ? str('workspace') : null;
  return { client: lane ?? (task ? workspaceOfTask(db, task)! : named), task, participant };
}

/** A signal's field as text; '' when it is missing, or neither text nor a number. A session may write anything, and an object cannot always be made a string. */
export const wordOf = (d: Record<string, unknown>, k: string): string => (typeof d[k] === 'string' || typeof d[k] === 'number' ? String(d[k]) : '');

/** How long a signal waits for GitHub or origin before it is refused. */
const SIGNAL_WAIT_MS = 10 * 60_000;
const WAITS = 'signal-waits:';

/**
 * Notes that a signal waits for GitHub or origin; what each pass that could
 * not handle it calls. Null while it may go on waiting; past the limit, the
 * error to refuse it with.
 */
export function signalWaits(db: DB, spool: string, d: Record<string, unknown>, o: Origin, why: string): Error | null {
  const kind = wordOf(d, 'kind');
  const since = getSetting(db, `${WAITS}${spool}`, '').split(' ')[0];
  if (!since) {
    setSetting(db, `${WAITS}${spool}`, `${now()} ${o.participant?.id ?? ''}`);
    logEvent(db, 'signal-waits', `a ${kind} signal waits for an answer; each pass tries it again: ${why}`, { task: o.task, participant: o.participant?.id });
    return null;
  }
  if (nowMs() - Date.parse(since) < SIGNAL_WAIT_MS) return null;
  const words = SIGNAL_WORDS[kind];
  return new Error(`GitHub or origin has not answered for ${SIGNAL_WAIT_MS / 60_000} minutes (${why}), so this ${kind} signal is given up and nothing was done. Once it answers, send it again: ${words ? `${words.command}, with the same arguments` : 'with the command that sent it'}`);
}

/** Forgets that a signal waited: it was handled, or refused. */
export function signalDone(db: DB, spool: string): void {
  run(db, 'DELETE FROM settings WHERE key = ?', `${WAITS}${spool}`);
}

/** Whether a signal a participant sent waits for GitHub or origin. */
export function signalWaiting(db: DB, participant: string): boolean {
  return all<{ value: string }>(db, 'SELECT value FROM settings WHERE substr(key, 1, ?) = ?', WAITS.length, WAITS).some((r) => r.value.split(' ')[1] === participant);
}

/** What a workspace reads of a refusal over work it may not see. */
const OUTSIDE = 'it conflicts with work outside this workspace; the developer can see the details';

/**
 * What a workspace reads of a reason that Callboard found another task for:
 * OUTSIDE when that task is another workspace's, null (the reason as it is)
 * when it is its own. Asked where the other task is looked up, never by
 * searching the reason for a task's name: the sender's own words are in it
 * too, and a name in them must read the same whether or not anybody has it.
 */
export const toldOf = (db: DB, client: string | null | undefined, other: string): string | null =>
  client && workspaceOfTask(db, other) !== client ? OUTSIDE : null;

/** The refusal of a signal over another task (toldOf). */
export function conflictWith(db: DB, client: string | null | undefined, other: string, reason: string): Error {
  const told = toldOf(db, client, other);
  return told === null ? new Error(reason) : new SignalRefused(reason, told);
}

/** Records a refused signal, and queues its sender's notice when a session can act on it. A signal read again after a crash is recorded once. */
export function recordRejection(db: DB, spool: string, error: Error, d: Record<string, unknown>, o: Origin): void {
  if (one(db, 'SELECT 1 FROM rejected_signals WHERE spool_name = ?', spool)) return;
  const reason = error.message;
  const told = error instanceof SignalRefused ? error.told : null;
  tx(db, () => {
    const id = run(db, 'INSERT INTO rejected_signals (at, spool_name, reason, payload, client, task_id, participant_id, told) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      now(), spool, reason, JSON.stringify(d), o.client, o.task, o.participant?.id ?? null, told).lastId;
    const words = SIGNAL_WORDS[wordOf(d, 'kind')];
    const p = o.participant;
    if (!words || !p || !TOLD_ROLES.has(p.role) || p.id === `advisor-${o.client}-memory.advisor` || !REACHABLE.includes(p.status)) return;
    const task = q.task(db, p.task_id)!;
    const ini = q.initiative(db, task.initiative_id);
    const standing = STANDING_ROLES.has(p.role);
    if (standing ? !fromCurrent(db, p, d['launch']) : task.closed_at || ini?.lifecycle !== 'active' || !ini.delivery) return;
    // The same refusal, not typed yet, is told once. The same as its sender reads it: that two reasons differ says somebody has the name it guessed.
    const queued = one<{ handoff_id: number }>(db, `SELECT r.handoff_id FROM rejected_signals r JOIN handoffs h ON h.id = r.handoff_id
      WHERE r.participant_id = ? AND COALESCE(r.told, r.reason) = ? AND h.status = 'pending' LIMIT 1`, p.id, told ?? reason)?.handoff_id;
    const h = queued ?? addHandoff(db, task, `${SIGNAL_REJECTED}:${id}`, SIGNAL_REJECTED, p.id, (hid) => signalRejectedPrompt({
      id: hid, task: p.role === 'advisor' ? null : task.id, what: words.what, to: d['kind'] === 'message' && typeof d['to'] === 'string' ? d['to'] : null, command: words.command, reason: told ?? reason,
    }));
    run(db, 'UPDATE rejected_signals SET handoff_id = ? WHERE id = ?', h, id);
  });
}

export interface Rejection { id: number; at: string; ini_name: string | null; task_id: string | null; text: string }

/** The keys a session's refused commands are kept under: the developer's item, and the one the session's own views show, which leaves out its tries at another workspace's work. */
export const laneKey = (participant: string): string => `lane:${participant}`;
export const sessionLaneKey = (participant: string): string => `lane-own:${participant}`;

/** The setting that keeps the time up to which refusals under a key were dismissed: they never count again. */
export const dismissedUpTo = (key: string): string => `refusals_dismissed:${key}`;

/**
 * Dismisses a refusal its session was told of itself. Of its refused
 * commands, the developer's item goes too, unless it counts a try at another
 * workspace's work, of which the session is told nothing. The two can count
 * different changes: the developer's dismissal of an item the session's
 * views never had must not show there, so the session's count goes on.
 */
export function dismissTold(db: DB, id: number): void {
  run(db, 'UPDATE rejected_signals SET dismissed = 1 WHERE id = ?', id);
  const pid = one<{ pid: string }>(db, "SELECT participant_id AS pid FROM rejected_signals WHERE id = ? AND spool_name = 'lane-own:' || participant_id", id)?.pid;
  if (!pid) return;
  const key = laneKey(pid);
  if (one(db, "SELECT 1 FROM events WHERE kind = 'read-outside' AND participant_id = ? AND at > ?", pid, getSetting(db, dismissedUpTo(key), ''))) return;
  run(db, 'UPDATE rejected_signals SET dismissed = 1 WHERE spool_name = ?', key);
}

/** Dismisses a refused signal; of a session's refused commands, both the developer's item and the session's. */
export function dismissRejection(db: DB, id: number): void {
  run(db, `UPDATE rejected_signals SET dismissed = 1 WHERE id = ?1 OR (participant_id IS NOT NULL
    AND spool_name IN ('lane:' || participant_id, 'lane-own:' || participant_id)
    AND participant_id = (SELECT participant_id FROM rejected_signals WHERE id = ?1 AND spool_name IN ('lane:' || participant_id, 'lane-own:' || participant_id)))`, id);
}

/**
 * The refused signals the developer has to see, oldest first: not one its
 * sender has been told of, or is about to be, unless it had been told the
 * same before, in the words it reads, and sent it again. For one workspace, its own only, with
 * nothing in them of another's. A session's views show its refused commands
 * without its tries at another workspace's work.
 */
export function rejectionsToSee(db: DB, client?: string, session = false): Rejection[] {
  // Rows from before they kept their sender: a lane refusal's key names it.
  return all<{ id: number; at: string; reason: string; told: string | null; ini_name: string | null; task_id: string | null; client: string | null }>(db,
    `SELECT r.id, r.at, r.reason, r.told, i.name AS ini_name, t.id AS task_id, COALESCE(r.client, i.client) AS client FROM rejected_signals r
     LEFT JOIN participants p ON r.spool_name = 'lane:' || p.id
     LEFT JOIN tasks t ON t.id = COALESCE(r.task_id, p.task_id)
     LEFT JOIN initiatives i ON i.id = t.initiative_id
     LEFT JOIN handoffs h ON h.id = r.handoff_id
     LEFT JOIN participants s ON s.id = r.participant_id
     WHERE r.dismissed = 0 AND r.spool_name NOT GLOB '${session ? 'lane' : 'lane-own'}:*' AND NOT (
       h.id IS NOT NULL
       AND (h.status IN ('sending', 'uncertain', 'sent') OR (h.status = 'pending' AND i.delivery = 1 AND s.status IN (${REACHABLE.map((x) => `'${x}'`).join(', ')})))
       AND NOT EXISTS (SELECT 1 FROM rejected_signals e JOIN handoffs eh ON eh.id = e.handoff_id
         WHERE e.participant_id = r.participant_id AND COALESCE(e.told, e.reason) = COALESCE(r.told, r.reason) AND e.id < r.id AND eh.sent_at < r.at))
     ORDER BY r.id`)
    .filter((r) => !client || r.client === client)
    .map((r) => ({ id: r.id, at: r.at, ini_name: r.ini_name, task_id: r.task_id, text: client ? r.told ?? r.reason : r.reason }));
}
