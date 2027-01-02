// callboard park and resume. Parking ends a task's sessions while its work
// waits (a PR in review, an answer to come), after each session writes a
// handoff note, and keeps the worktrees and the task; resume starts fresh
// sessions that begin from those notes. A task whose sessions all end
// without park (killed, crashed, ended by hand) is parked by the watcher as
// lost, without notes. While a task is being parked, parked as lost, or
// parked with news since (a PR review, the advisor waiting on the author),
// attention shows one line for it: what it waits on and how to resume; a
// task parked on purpose with nothing new has none, and status shows it.
// What a live session would answer waits for the resume (handoffs are
// created but held), and items only a live session could resolve are not
// shown.
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs, sleepSync } from './clock.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import { type Ctx, describePrediction, eventState, handoffText, isSolo, releaseHold, sendHandoff, signalSince, taskCtx, taskSnapshot, typedHold } from './engine.ts';
import * as P from './core/prompts.ts';
import { CHANGING, DEFAULT_PACE, NOT_ANSWERING, TmuxTimeout, UNSENT, inputBoxText } from './adapters/tmux.ts';
import type { SessionInfo } from './adapters/types.ts';
import { clearDeadPane, closeGrace, endLaunchedSession, exitTyped } from './close.ts';
import { prSummary } from './prwatch.ts';
import { labelOf } from './docs.ts';
import { launchParticipant, type LaunchOpts, type StartResult } from './launch.ts';
import { waitOf } from './gate.ts';
import { readSpool } from './spool.ts';
import { awaitedQuestions } from './advisor.ts';
import { type AttentionItem, sessionName } from './view.ts';

export const PARK_TIMEOUT_SETTING = 'park_timeout_s';
export const LOST_GRACE_SETTING = 'lost_grace_s';

/** How long a park waits for the sessions' handoff notes before it ends them without the rest (default 10 min). */
export function parkTimeout(db: DB): number {
  return Number(getSetting(db, PARK_TIMEOUT_SETTING, '600'));
}

/** How long after a task's last session ended unexpectedly the task is parked as lost (default 60 s). */
export function lostGrace(db: DB): number {
  return Number(getSetting(db, LOST_GRACE_SETTING, '60'));
}

/** The handoff kind that asks a session for its note. */
export const PARK_NOTE = 'park-note';

/** Why a handoff waits while its task is parked; attention shows none of these. */
export const DEFERRED = 'deferred: the task is parked, so Callboard sends it once callboard resume has started a fresh session';

/** What attention leaves out while a task is parked, as the event log records it. */
const QUIET = 'Until it is resumed, attention leaves out its idle, stopped, offline, typed, held-prompt, and cleanup items, and shows one [parked] line for it only while its sessions are lost or something new needs the developer (a PR review, the advisor waiting on the author); prompts for its sessions wait for the resume';

/** Participant statuses with a session that is, or is about to be, running. */
const LIVE = ['launching', 'running', 'unconfirmed', 'ambiguous'];

export interface NoteRow {
  id: number;
  task_id: string;
  participant_id: string;
  launch_id: number | null;
  text: string;
  at: string;
  given_launch: number | null;
}

/**
 * Where a task stands with parking: notes being collected (parking), its
 * sessions ended (parked, by park or lost), or neither (null). A resume
 * since ends both.
 */
export type ParkState =
  | { kind: 'parking'; since: string; reason: string | null; by: string | null }
  | { kind: 'parked'; since: string; how: 'park' | 'lost'; reason: string | null; by: string | null };

export function parkState(t: TaskRow): ParkState | null {
  if (t.closed_at) return null;
  const after = (x: string | null) => !!x && (!t.resumed_at || t.resumed_at < x);
  if (after(t.parked_at)) return { kind: 'parked', since: t.parked_at!, how: t.parked_how ?? 'park', reason: t.park_reason, by: t.park_by };
  if (after(t.park_requested_at)) return { kind: 'parking', since: t.park_requested_at!, reason: t.park_reason, by: t.park_by };
  return null;
}

/** Whether the task's handoffs wait for a resume: it is parking or parked. */
export function deferring(t: TaskRow): boolean {
  return parkState(t) !== null;
}

/** When a park asked for now gives up on the notes still missing. */
export function parkDeadline(db: DB, t: TaskRow): number {
  return Date.parse(t.park_requested_at ?? '') + parkTimeout(db) * 1000;
}

const isLive = (p: ParticipantRow) => LIVE.includes(p.status);

/** Whether the task's initiative is one the watcher runs (not paused, archived, or the advisor's). */
const active = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.lifecycle === 'active';

/** A participant whose confirmed session ended without close or park: the watcher found it gone. */
export function isLost(db: DB, p: ParticipantRow): boolean {
  return p.status === 'offline' && q.latestLaunch(db, p.id)?.status === 'confirmed';
}

/** The session a launched participant has now, for park and resume. */
function launched(db: DB, t: TaskRow): { p: ParticipantRow; launch: LaunchRow }[] {
  const out: { p: ParticipantRow; launch: LaunchRow }[] = [];
  for (const p of q.participantsOf(db, t.id)) {
    if (p.status === 'external') continue;
    const launch = q.latestLaunch(db, p.id);
    if (launch) out.push({ p, launch });
  }
  return out;
}

/**
 * The note a participant's session wrote for the park that ended it: the
 * latest from that launch since the park was asked for. A note written for
 * a park that was called off is not one; nor is any note, when the
 * sessions were lost rather than parked.
 */
export function noteOf(db: DB, t: TaskRow, p: ParticipantRow, launchId: number): NoteRow | undefined {
  if (t.parked_how !== 'park' || !t.park_requested_at) return undefined;
  return one<NoteRow>(db, 'SELECT * FROM handoff_notes WHERE participant_id = ? AND launch_id = ? AND at >= ? ORDER BY id DESC LIMIT 1', p.id, launchId, t.park_requested_at);
}

/** Each participant's latest note since the task last went to parking or parked, for the views. */
export function parkNotes(db: DB, t: TaskRow): { p: ParticipantRow; note: NoteRow }[] {
  const out: { p: ParticipantRow; note: NoteRow }[] = [];
  const since = t.park_requested_at && (!t.parked_at || t.park_requested_at <= t.parked_at) ? t.park_requested_at : t.parked_at ?? '';
  for (const p of q.participantsOf(db, t.id)) {
    const note = one<NoteRow>(db, 'SELECT * FROM handoff_notes WHERE participant_id = ? AND at >= ? ORDER BY id DESC LIMIT 1', p.id, since);
    if (note) out.push({ p, note });
  }
  return out;
}

// ---------------------------------------------------------------- park

export interface ParkOpts {
  reason?: string;
  /** End the sessions at once, without asking for notes. */
  now?: boolean;
  /** Who asked: the developer, or a delegate's agent name. */
  by?: string;
}

/** Why the task cannot be parked now, or null. Nothing has changed when this returns a refusal. */
export function parkRefusal(db: DB, t: TaskRow, o: { now?: boolean } = {}): string | null {
  if (t.closed_at) return `${t.id} is closed (${t.outcome}); there is nothing to park`;
  if (!active(db, t)) return `${t.id} is not in an active initiative; only a task Callboard runs can be parked`;
  const s = parkState(t);
  if (s?.kind === 'parked') return `${t.id} is already parked (since ${s.since}); to start it again: callboard resume ${t.id}`;
  if (s?.kind === 'parking' && !o.now) return `${t.id} is already being parked (since ${s.since}); to end its sessions now, without the notes still missing: callboard park ${t.id} --now`;
  const sessions = launched(db, t);
  if (!sessions.length) return `${t.id} has no session to park: none has started. A task that has not started waits as it is`;
  for (const { p } of sessions) {
    const held = isLive(p) ? typedHold(db, p) : null;
    if (held) return `you typed into ${p.agent_name} (${p.id}) at ${held.at}, so Callboard will not type into it or end it; finish there and hand it back first: callboard release ${p.id}`;
  }
  return null;
}

/**
 * callboard park: records the park, and asks each live session for its
 * handoff note. The watcher sends the requests, and ends the sessions once
 * every note is in, or at park-timeout. With now, or with no live session,
 * the task is parked at once; now also ends a park already in progress,
 * keeping the notes that came in.
 */
export function parkTask(c: Ctx, t: TaskRow, o: ParkOpts = {}): string[] {
  const refused = parkRefusal(c.db, t, o);
  if (refused) throw new Error(refused);
  const by = o.by ?? 'developer';
  const who = by === 'developer' ? 'the developer' : by;
  if (parkState(t)?.kind === 'parking') {
    const missing = missingNotes(c.db, t);
    logEvent(c.db, 'park', `park --now asked by ${who}: ending the sessions${missing.length ? ` without the notes still missing (${missing.map((p) => p.agent_name).join(', ')})` : ''}`, { task: t.id });
    return finishPark(c, t, missing.length ? `ended at once by ${who}, without notes from ${missing.map((p) => p.agent_name).join(', ')}` : 'every handoff note is in');
  }
  const at = now();
  const reason = o.reason?.trim() || null;
  run(c.db, 'UPDATE tasks SET park_requested_at = ?, park_reason = ?, park_by = ?, parked_at = NULL, parked_how = NULL WHERE id = ?', at, reason, by, t.id);
  // A role in its pause after a failed start waits for the resume, which starts it at once.
  run(c.db, 'DELETE FROM launch_waits WHERE failures > 0 AND participant_id IN (SELECT id FROM participants WHERE task_id = ?)', t.id);
  logEvent(c.db, 'park', `park asked by ${who}${reason ? `: ${reason}` : ''}${o.now ? '; ending the sessions at once, without notes' : ''}`, { task: t.id });
  const fresh = q.task(c.db, t.id)!;
  const live = launched(c.db, fresh).filter(({ p }) => isLive(p));
  if (o.now || !live.length) return finishPark(c, fresh, o.now ? `ended at once by ${who}, without notes` : 'no session was running');
  for (const { p } of live) askForNote(c, fresh, p);
  const until = new Date(parkDeadline(c.db, fresh)).toISOString();
  return [`${t.id}: asked ${live.map(({ p }) => `${labelOf(c.db, t, p.role)} ${p.agent_name}`).join(' and ')} for handoff notes. `
    + `The watcher ends the sessions once ${live.length === 1 ? 'it is' : 'all are'} in, or at ${until} without the rest, and keeps the worktrees. `
    + `To end them now: callboard park ${t.id} --now; to keep them running: callboard resume ${t.id}`];
}

/** The trigger key of this park's note requests: one per participant per park. */
const noteKey = (t: TaskRow, p: ParticipantRow) => `park-note:${p.id}:${t.park_requested_at}`;

/**
 * Creates the handoff that asks one session for its note, unless it has one
 * for this park. The insert is conditional on this park still being the
 * task's, unended and not called off, so a pass that read the task before a
 * resume called the park off creates nothing.
 */
function askForNote(c: Ctx, t: TaskRow, p: ParticipantRow): void {
  const key = noteKey(t, p);
  if (one(c.db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', t.id, key)) return;
  const until = new Date(parkDeadline(c.db, t)).toISOString();
  tx(c.db, () => {
    const r = run(c.db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
       SELECT ?, ?, ?, ?, ?, NULL, (SELECT COALESCE(MAX(n), 0) FROM rounds WHERE task_id = ?), '', 'pending', ? WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ? AND park_requested_at = ?
         AND parked_at IS NULL AND (resumed_at IS NULL OR resumed_at < park_requested_at))`,
      t.id, key, PARK_NOTE, p.id, t.branch, t.id, now(), t.id, t.park_requested_at ?? '');
    if (!r.changes) return;
    run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', P.parkNotePrompt(taskCtx(c.db, t), { id: r.lastId, reason: t.park_reason, until }), r.lastId);
    logEvent(c.db, 'handoff-created', `H${r.lastId} ${PARK_NOTE} to ${p.agent_name}`, { task: t.id, participant: p.id });
  });
}

/** The live sessions of a parking task whose note has not come in. */
function missingNotes(db: DB, t: TaskRow): ParticipantRow[] {
  return launched(db, t).filter(({ p, launch }) => isLive(p) && !one(db, 'SELECT 1 FROM handoff_notes WHERE participant_id = ? AND launch_id = ? AND at >= ?', p.id, launch.id, t.park_requested_at!))
    .map(({ p }) => p);
}

/**
 * The watcher's part of a park, each pass: sends the note requests when
 * their sessions are free, and ends the sessions once every note is in (or
 * the session is gone), or at the deadline. A session the developer typed
 * into is never ended: the park waits for the release.
 */
function parkingPass(c: Ctx, t: TaskRow): void {
  const missing = missingNotes(c.db, t);
  const held = launched(c.db, t).filter(({ p }) => isLive(p) && typedHold(c.db, p));
  if (held.length) return;
  if (missing.length && nowMs() < parkDeadline(c.db, t)) {
    for (const p of missing) askForNote(c, t, p);
    // A resume that calls the park off cancels these; sendHandoff claims only a pending one, so the two agree on whether it went.
    for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND kind = ? AND status = 'pending' AND trigger_key LIKE ? ORDER BY id", t.id, PARK_NOTE, `park-note:%:${t.park_requested_at}`)) sendHandoff(c, t, h);
    return;
  }
  const why = missing.length ? `no handoff note from ${missing.map((p) => p.agent_name).join(', ')} within ${parkTimeout(c.db)}s` : 'every handoff note is in';
  for (const line of finishPark(c, t, why)) c.out(line);
}

/**
 * Records the task parked, then ends its sessions. The step into shutdown
 * is one conditional write, as resume's calling the park off is: whichever
 * comes first wins, so a park called off never ends a session, and a resume
 * after shutdown began is told to wait for it. Shutdown itself is taken up
 * again on each pass until no session from before the park runs
 * (shutdownPass), so a watcher stopped partway leaves nothing behind.
 */
function finishPark(c: Ctx, t: TaskRow, why: string): string[] {
  const won = run(c.db,
    `UPDATE tasks SET parked_at = ?, parked_how = 'park' WHERE id = ? AND park_requested_at = ? AND parked_at IS NULL
       AND (resumed_at IS NULL OR resumed_at < park_requested_at)`, now(), t.id, t.park_requested_at ?? '').changes;
  if (!won) return [`${t.id}: the park was called off (callboard resume) before its sessions were ended; they keep running`];
  for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND kind = ? AND status IN ('pending', 'uncertain')", t.id, PARK_NOTE)) {
    run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: the task was parked (${why})`, h.id);
  }
  const parked = q.task(c.db, t.id)!;
  const notes = parkNotes(c.db, parked);
  logEvent(c.db, 'parked', `parked: ${why}; ${notes.length ? `handoff notes from ${notes.map((n) => n.p.agent_name).join(', ')}` : 'no handoff notes'}. ${QUIET}`, { task: t.id });
  const lines = shutdown(c, parked);
  const left = heldOpen(c.db, parked);
  lines.push(`${t.id} parked (${why}); its worktrees are kept. `
    + (left.length ? `${left.map((p) => p.agent_name).join(', ')} still ${left.length === 1 ? 'runs' : 'run'}: you typed into ${left.length === 1 ? 'it' : 'them'}, so Callboard ends ${left.length === 1 ? 'it' : 'them'} once you hand ${left.length === 1 ? 'it' : 'them'} back (${left.map((p) => `callboard release ${p.id}`).join('; ')}). ` : '')
    + `Attention lists it again only when something new needs you; callboard status shows it meanwhile. Resume it with: callboard resume ${t.id}`);
  return lines;
}

/** The sessions a park still has to end: running, and launched before the task was parked. */
function stillRunning(db: DB, t: TaskRow): { p: ParticipantRow; launch: LaunchRow }[] {
  return t.parked_at ? launched(db, t).filter(({ p, launch }) => isLive(p) && launch.requested_at <= t.parked_at!) : [];
}

/** Those, and the sessions from before the park whose harness had exited (offline): their tmux sessions may linger with a dead pane. */
function toEnd(db: DB, t: TaskRow): { p: ParticipantRow; launch: LaunchRow }[] {
  return t.parked_at ? launched(db, t).filter(({ p, launch }) => (isLive(p) || isLost(db, p)) && launch.requested_at <= t.parked_at!) : [];
}

/**
 * Whether a prompt hook of this launch waits in the spool, not yet read:
 * it may be the developer's typing, which only ingestion can tell (a Codex
 * turn's is judged from its thread). Read only; the watcher ingests it.
 */
function promptQueued(launchId: number): boolean {
  return readSpool().some(({ data }) => data['kind'] === 'hook' && Number(data['launch']) === launchId
    && (data['harness'] === 'codex' ? data['event'] === 'agent-turn-complete' : data['event'] === 'UserPromptSubmit')
    && !(data['typed'] === false && !Array.isArray(data['messages'])));
}

/** Of those, the ones that had their one /exit and show something Callboard did not send: left running until the developer exits them or clears their box. */
function exitBlocked(db: DB, t: TaskRow): ParticipantRow[] {
  return stillRunning(db, t).filter(({ p, launch }) => exitTyped(db, p, launch.id) && exitNews(db, p, launch.id)?.kind === 'exit-blocked').map(({ p }) => p);
}

/** Of those, the ones the developer typed into: left running until released. */
function heldOpen(db: DB, t: TaskRow): ParticipantRow[] {
  return stillRunning(db, t).filter(({ p }) => typedHold(db, p)).map(({ p }) => p);
}

/**
 * Whether the session is busy with work Callboard cannot account for: its
 * hooks last said it was idle (nothing Callboard sent is in progress), yet
 * its screen shows it working or asking something. Codex reports a prompt
 * the developer typed only when that turn ends, so until then this is the
 * only sign of it. Recorded once per park (park-busy), for the views.
 */
function busyUnaccounted(c: Ctx, t: TaskRow, p: ParticipantRow): boolean {
  if (eventState(c.db, p).state === 'working') return false;
  const s = c.adapter.settledIdle(p.adapter_ref!);
  if (!s.info || !s.info.alive || s.idle) return false;
  if (!one(c.db, "SELECT 1 FROM events WHERE participant_id = ? AND kind = 'park-busy' AND at >= ?", p.id, t.parked_at!)) {
    logEvent(c.db, 'park-busy', `${p.agent_name} left running for now: it is busy (${s.why}) with nothing Callboard sent it in progress, perhaps a prompt the developer typed; it is ended once that turn ends`, { task: t.id, participant: p.id });
  }
  return true;
}

/** What a park last found of a session that had its one /exit: its grace runs (exit-awaited), or its screen shows something Callboard did not send (exit-blocked). */
function exitNews(db: DB, p: ParticipantRow, launchId: number): { kind: 'exit-awaited' | 'exit-blocked'; at: string } | undefined {
  return one(db, "SELECT kind, at FROM events WHERE participant_id = ? AND kind IN ('exit-awaited', 'exit-blocked') AND detail LIKE ? ORDER BY id DESC LIMIT 1", p.id, `L${launchId} %`);
}

/**
 * Whether the input box holds /exit and nothing else, and holds still: what
 * a paste whose Enter never came leaves. It does not say who typed it, and
 * need not: the session's only unsent text asks for what the park does
 * next. settledIdle looks once at a box with text in it, so this looks
 * again after the session's settle time.
 */
function onlyExitTyped(c: Ctx, ref: string, seen: { why: string; info: SessionInfo }): boolean {
  if (seen.why !== UNSENT || inputBoxText(seen.info.rawScreen) !== '/exit') return false;
  sleepSync((seen.info.pace ?? DEFAULT_PACE).settleMs);
  const again = c.adapter.inspect(ref);
  return !!again && again.tag === seen.info.tag && again.screen === seen.info.screen && inputBoxText(again.rawScreen) === '/exit';
}

/**
 * What a park may do with a session that had its one /exit. 'over': its
 * grace is over, so kill it, though it runs. 'ended': the look found no
 * session of this launch running, so clean up after it; since a look can
 * also fail, that is no leave to kill one that turns out to run. 'wait':
 * nothing yet. An /exit tmux did not answer
 * for may have run only when tmux went on, so the grace counts from the
 * first pass that finds the session idle, or with that /exit unsubmitted in
 * its box, and every pass until then looks again. One that shows anything
 * else is the developer's: left alone, and said once (exit-blocked).
 */
function exitOver(c: Ctx, t: TaskRow, p: ParticipantRow, launch: LaunchRow): 'over' | 'ended' | 'wait' {
  const s = c.adapter.settledIdle(p.adapter_ref!);
  if (!s.info || !s.info.alive || s.info.launchId !== launch.id) return 'ended';
  if (s.why === CHANGING) return 'wait';
  const news = exitNews(c.db, p, launch.id);
  const free = eventState(c.db, p).state !== 'working' && (s.idle || onlyExitTyped(c, p.adapter_ref!, { why: s.why, info: s.info }));
  if (free && news?.kind === 'exit-awaited') return nowMs() - Date.parse(news.at) >= closeGrace(c.db) * 1000 ? 'over' : 'wait';
  if (free) logEvent(c.db, 'exit-awaited', `L${launch.id} ${p.role}: /exit typed earlier; ended ${closeGrace(c.db)}s from now unless it exits first`, { task: t.id, participant: p.id });
  else if (news?.kind !== 'exit-blocked') {
    logEvent(c.db, 'exit-blocked', `L${launch.id} ${p.role}: /exit typed earlier, but it shows something Callboard did not send (${s.why}); left running`, { task: t.id, participant: p.id });
  }
  return 'wait';
}

/**
 * Ends each session of a parked task from before the park, reading each one
 * afresh first: ending one can take close-grace, and the developer may type
 * into the next meanwhile. A session they typed into is left running until
 * they release it, and so is one with a prompt hook still in the spool,
 * until a pass has read it; a later pass ends either. A session whose
 * harness had exited is ended too, which kills the tmux session it left.
 * Each launch is typed one /exit: a session an earlier one did not end is
 * ended once its grace is over (exitOver). When tmux does not answer, the
 * rest wait for a pass it answers.
 */
function shutdown(c: Ctx, t: TaskRow): string[] {
  const lines: string[] = [];
  for (const { p: was } of toEnd(c.db, t)) {
    const p = q.participant(c.db, was.id)!;
    const launch = q.latestLaunch(c.db, p.id)!;
    if (launch.requested_at > t.parked_at!) continue;
    if (isLive(p) && (typedHold(c.db, p) || promptQueued(launch.id))) continue;
    if (!isLive(p) && !isLost(c.db, p)) continue;
    const given = isLive(p) && exitTyped(c.db, p, launch.id);
    let exit: ReturnType<typeof exitOver> | null = null;
    try {
      if (given) exit = exitOver(c, t, p, launch);
      if (exit ? exit === 'wait' : isLive(p) && busyUnaccounted(c, t, p)) continue;
    } catch (e) {
      if (!(e instanceof TmuxTimeout)) throw e;
      lines.push(`${NOT_ANSWERING}, so ${p.agent_name}'s session is not ended yet; the watcher ends it once tmux answers`);
      break;
    }
    lines.push(endLaunchedSession(c, p, launch, exit ? { exitOver: exit === 'over' } : {}));
  }
  return lines;
}

/**
 * Sessions that ended without park: once none of the task's sessions is
 * running and lost-grace has passed since the last one was found gone, the
 * task is parked as lost, and the tmux sessions their exited harnesses
 * left are killed. A session started by start or retry, rather than
 * resume, after the task was parked ends the parked state, as a resume
 * would; its briefing carried the note (resumeFor).
 */
function lostPass(c: Ctx, t: TaskRow): void {
  const parts = launched(c.db, t);
  const s = parkState(t);
  if (s?.kind === 'parked') {
    const back = parts.filter(({ p, launch }) => isLive(p) && launch.requested_at > s.since);
    if (back.length) {
      run(c.db, 'UPDATE tasks SET resumed_at = ? WHERE id = ?', now(), t.id);
      logEvent(c.db, 'unparked', `no longer parked: ${back.map(({ p }) => p.agent_name).join(', ')} started again without callboard resume`, { task: t.id });
      return;
    }
    // A shutdown a stopped watcher left partway, or one waiting for a release.
    if (s.how === 'park') for (const line of shutdown(c, t)) c.out(line);
    return;
  }
  if (s) return;
  if (!parts.length || parts.some(({ p }) => isLive(p) || waitOf(c.db, p.id))) return;
  const lost = parts.filter(({ p }) => isLost(c.db, p));
  if (!lost.length) return;
  const last = lost.map(({ p }) => p.state_at ?? '').sort().at(-1)!;
  if (nowMs() - Date.parse(last) < lostGrace(c.db) * 1000) return;
  for (const { p } of parts) if (typedHold(c.db, p)) releaseHold(c.db, p, 'because its session ended');
  for (const { launch } of lost) clearDeadPane(c, launch);
  run(c.db, "UPDATE tasks SET parked_at = ?, parked_how = 'lost', park_requested_at = NULL, park_reason = NULL, park_by = NULL WHERE id = ?", now(), t.id);
  logEvent(c.db, 'parked', `parked as lost: ${lost.map(({ p }) => `${p.agent_name}'s session ended unexpectedly at ${p.state_at}`).join('; ')}. ${QUIET}`, { task: t.id });
  c.out(`${t.id} parked: its sessions ended unexpectedly`);
}

/** The park step of a watcher pass, for one open task. */
export function parkPass(c: Ctx, t: TaskRow): void {
  if (t.closed_at) return;
  const s = parkState(t);
  if (s?.kind === 'parking') return parkingPass(c, t);
  lostPass(c, t);
}

// ---------------------------------------------------------------- resume

/** Why the task cannot be resumed, or null. */
export function resumeRefusal(db: DB, t: TaskRow): string | null {
  if (t.closed_at) return `${t.id} is closed (${t.outcome}); reopen it first: callboard reopen ${t.id}`;
  if (!active(db, t)) return `${t.id} is not in an active initiative; only a task Callboard runs can be resumed`;
  if (parkState(t)) return null;
  if (launched(db, t).some(({ p }) => isLost(db, p))) return null;
  return `${t.id} is not parked, and none of its sessions has ended: there is nothing to resume`;
}

/**
 * callboard resume: a task being parked keeps its sessions (the notes asked
 * for are no longer needed), unless shutdown has already begun; a parked
 * task, or one with a session that ended unexpectedly, gets fresh sessions
 * for the roles whose session ended, by the same launch rules and memory
 * gate as start; a role waiting for memory starts from the queue. Each fresh session's briefing
 * carries its predecessor's note, or what Callboard knows; the prompts it
 * had not finished are sent to it again (resumeFor).
 */
export function resumeTask(c: Ctx, t0: TaskRow, o: LaunchOpts = {}): { lines: string[]; results: StartResult[] } {
  const refused = resumeRefusal(c.db, t0);
  if (refused) throw new Error(refused);
  let t = t0;
  const lines: string[] = [];
  const first = parkState(t);
  if (first?.kind === 'parking') {
    // One transaction with the cancel of the note requests: a request sendHandoff has claimed is sent; any other is not.
    const called = tx(c.db, () => {
      if (!run(c.db, 'UPDATE tasks SET resumed_at = ? WHERE id = ? AND park_requested_at = ? AND parked_at IS NULL', now(), t.id, first.since).changes) return null;
      const cancelled = run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = 'superseded: the park was called off' WHERE task_id = ? AND kind = ? AND status IN ('pending', 'uncertain')", t.id, PARK_NOTE).changes;
      const sent = all<{ agent_name: string }>(c.db,
        "SELECT p.agent_name FROM handoffs h JOIN participants p ON p.id = h.to_participant WHERE h.task_id = ? AND h.kind = ? AND h.trigger_key LIKE ? AND h.status IN ('sending', 'sent')",
        t.id, PARK_NOTE, `%:${first.since}`).map((r) => r.agent_name);
      logEvent(c.db, 'resumed', `the park was called off before its sessions ended${cancelled ? `; ${cancelled} note request(s) not sent` : ''}${sent.length ? `; already asked for a note: ${sent.join(', ')}` : ''}`, { task: t.id });
      return sent;
    });
    if (called) {
      lines.push(`${t.id} is no longer being parked: its sessions keep running, and what waited for the park goes to them`
        + (called.length ? `. ${called.join(' and ')} already had the request for a handoff note, so ${called.length === 1 ? 'it writes its note and stops' : 'each writes its note and stops'}; what waits for ${called.length === 1 ? 'it' : 'them'} goes to ${called.length === 1 ? 'it' : 'them'} then` : ''));
      return { lines, results: [] };
    }
    t = q.task(c.db, t.id)!; // The watcher began ending the sessions first.
  }
  const s = parkState(t);
  if (s?.kind === 'parked') {
    const held = heldOpen(c.db, t);
    if (held.length) {
      throw new Error(`${t.id} is parked, but you typed into ${held.map((p) => p.agent_name).join(', ')}, so ${held.length === 1 ? 'that session' : 'those sessions'} still ${held.length === 1 ? 'runs' : 'run'}; hand ${held.length === 1 ? 'it' : 'them'} back (${held.map((p) => `callboard release ${p.id}`).join('; ')}), and once Callboard has ended ${held.length === 1 ? 'it' : 'them'}, run callboard resume ${t.id}`);
    }
    const blocked = exitBlocked(c.db, t);
    if (blocked.length) {
      throw new Error(`${t.id} is parked, but ${endingWords(c, t)} (${blocked.map((p) => c.adapter.attachCommand(p.adapter_ref!)).join('; ')}); then run callboard resume ${t.id} again`);
    }
    const ending = stillRunning(c.db, t);
    if (ending.length) {
      throw new Error(`${t.id}'s sessions are being ended for the park now (${ending.map(({ p }) => p.agent_name).join(', ')}); run callboard resume ${t.id} again once they have ended`);
    }
  }
  // A role waiting for memory keeps waiting: the watcher starts it once the task is no longer parked.
  const todo = q.participantsOf(c.db, t.id).filter((p) => p.status !== 'external' && !isLive(p) && !waitOf(c.db, p.id)
    && !!q.latestLaunch(c.db, p.id) && ['ended', 'offline', 'failed'].includes(p.status));
  // Throws when tmux cannot be asked, as each launch would: the task then stays as it is, to resume later.
  if (todo.length) c.adapter.sessions();
  run(c.db, 'UPDATE tasks SET resumed_at = ? WHERE id = ?', now(), t.id);
  logEvent(c.db, 'resumed', `resumed${s ? ` (parked ${s.kind === 'parked' && s.how === 'lost' ? 'as lost' : 'by park'} since ${s.since})` : ''}: fresh sessions for ${todo.map((p) => p.agent_name).join(', ') || 'no role'}`, { task: t.id });
  const results: StartResult[] = [];
  for (const p of todo) {
    // Planned again, as reopen does: a launch that waits for memory starts only a planned, failed, or offline role.
    if (p.status === 'ended') run(c.db, "UPDATE participants SET status = 'planned', state = 'unknown' WHERE id = ?", p.id);
    results.push(launchParticipant(c.db, c.adapter, q.participant(c.db, p.id)!, { via: 'start', ...o }));
  }
  if (!todo.length) lines.push(`${t.id}: every role already has a session or one waiting to start; nothing to launch`);
  return { lines, results };
}

/**
 * The participant's latest session that ran: the one a new launch takes
 * over from. A failed launch never got past startup, so it took in no
 * prompt and wrote no note; the session before it did.
 */
function lastStarted(db: DB, p: ParticipantRow): LaunchRow | undefined {
  return one<LaunchRow>(db, "SELECT * FROM launches WHERE participant_id = ? AND started_at IS NOT NULL AND status <> 'failed' ORDER BY id DESC LIMIT 1", p.id);
}

const CARRIED = 'carried over by callboard resume';

/**
 * The resume section for a participant's launch, when it is the first
 * started session since callboard resume (or, for a parked task, since a
 * start or retry ends the park): what ended the previous session, its note,
 * what Callboard knows, and which prompts it had not finished. Those
 * prompts are sent again (markResumed), so delivery's own rules drop one
 * the work has moved past. Null for any other launch.
 */
export function resumeFor(c: Ctx, p: ParticipantRow): { ctx: P.ResumeCtx; note: NoteRow | undefined; owed: HandoffRow[] } | null {
  const t = q.task(c.db, p.task_id);
  // The advisor and the writer are not resumed: their pool and queue start their own work in fresh sessions.
  if (!t || p.role === 'advisor' || p.role === 'writer') return null;
  const since = parkState(t) ? now() : t.resumed_at;
  const prev = lastStarted(c.db, p);
  if (!since || !prev || prev.requested_at >= since) return null;
  const note = noteOf(c.db, t, p, prev.id);
  // With those an earlier resume carried over and whose launch failed to start: still pending, still owed.
  const carried = all<HandoffRow>(c.db,
    `SELECT * FROM handoffs h WHERE to_participant = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM events e
       WHERE e.kind = 'handoff-requeued' AND e.participant_id = h.to_participant AND e.at >= ? AND e.detail LIKE 'H' || h.id || ' %' || ? || '%') ORDER BY id`,
    p.id, t.resumed_at ?? since, CARRIED);
  const owed = [...carried, ...owedHandoffs(c.db, p, prev.id)];
  const parkedByPark = t.parked_how === 'park' && prev.status === 'ended';
  // A session whose harness had already exited when the park ended it (close.ts's words for a dead or gone session).
  const exitedFirst = parkedByPark && /^(the harness had already exited|no session left to end)/.test(prev.cause ?? '');
  const at = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : 'an unknown time');
  const ended = exitedFirst
    ? `had already ended by itself when ${t.park_by && t.park_by !== 'developer' ? t.park_by : 'the developer'} parked the task at ${at(t.parked_at)}${t.park_reason ? ` (${t.park_reason})` : ''}`
    : parkedByPark
    ? `was ended when ${t.park_by && t.park_by !== 'developer' ? t.park_by : 'the developer'} parked the task at ${at(t.parked_at)}${t.park_reason ? ` (${t.park_reason})` : ''}`
    : prev.status === 'ended' ? `was ended at ${at(prev.resolved_at)}` : `ended unexpectedly at ${at(p.state_at)}`;
  const waiting = one<{ n: number }>(c.db, "SELECT COUNT(*) AS n FROM handoffs WHERE to_participant = ? AND status = 'pending' AND kind <> ?", p.id, PARK_NOTE)!.n - carried.length;
  return {
    ctx: { ended, note: note ? { text: note.text, at: at(note.at) } : null, known: known(c, t, p), owed: owed.map((h) => ({ id: h.id, kind: h.kind })), waiting },
    note, owed,
  };
}

/**
 * For a relaunch that is not a resume (start, retry): the prompts its
 * previous session took in and never finished, which go to the new session
 * as pending handoffs once it is idle. Empty for a role that never had a
 * started session, for the advisor, whose pool requeues its own work, and
 * for the writer, whose next session is for another input: the one an
 * answer belongs to reads it in its first prompt (src/writer.ts).
 */
export function owedOnRelaunch(db: DB, p: ParticipantRow): HandoffRow[] {
  if (p.role === 'advisor' || p.role === 'writer') return [];
  const prev = lastStarted(db, p);
  return prev ? owedHandoffs(db, p, prev.id) : [];
}

/** Puts handoffs a previous session received but never acted on back to pending, for the session of launchId. */
export function requeueOwed(db: DB, p: ParticipantRow, launchId: number, owed: HandoffRow[]): void {
  for (const h of owed) requeueHandoff(db, h, `requeued: L${h.launch_id ?? '?'} took it in and ended before finishing it, so L${launchId} gets it`);
}

/** A handoff sent before, pending again: delivered anew, once, when its recipient is idle. Run inside the caller's transaction. */
export function requeueHandoff(db: DB, h: HandoffRow, why: string): void {
  run(db, "UPDATE handoffs SET status = 'pending', hold_reason = ?, sending_at = NULL, sent_at = NULL, received_at = NULL, receipt = NULL, read_at = NULL, launch_id = NULL WHERE id = ?", why, h.id);
  // The send it replaces no longer makes the recipient look busy.
  run(db, 'DELETE FROM hook_events WHERE spool_name = ?', `delivered-H${h.id}`);
  logEvent(db, 'handoff-requeued', `H${h.id} ${h.kind} is pending again: ${why}`, { task: h.task_id, participant: h.to_participant });
}

/**
 * Handoffs typed into the participant's previous session with no sign it
 * finished them: no round it signed after, and no signal it sent since. A
 * handoff note does not count (it says where the session stopped), nor
 * does a question to the developer (it pauses the prompt; the answer
 * comes as a prompt of its own).
 */
function owedHandoffs(db: DB, p: ParticipantRow, launchId: number): HandoffRow[] {
  return all<HandoffRow>(db, "SELECT * FROM handoffs WHERE to_participant = ? AND launch_id = ? AND status IN ('sent', 'uncertain') AND kind <> ? ORDER BY id", p.id, launchId, PARK_NOTE)
    .filter((h) => !one(db, 'SELECT 1 FROM rounds WHERE task_id = ? AND agent = ? AND n > ?', p.task_id, p.agent_name, h.base_round)
      && !signalSince(db, p, h.sending_at ?? h.created_at, { notes: false, questions: false }));
}

/** What Callboard knows of the task, for a resumed session: the latest submission, the thread, its questions, and the PR. */
function known(c: Ctx, t: TaskRow, p: ParticipantRow): string[] {
  const out: string[] = [];
  const sub = q.latestSubmission(c.db, t.id);
  if (sub && p.role === 'author') out.push(`The latest submission is S${sub.id}: revision ${sub.revision} (commit ${sub.commit_sha.slice(0, 10)}), at ${sub.created_at}.`);
  if (!isSolo(c.db, t.id)) {
    const rounds = all<{ n: number; agent: string; role: string; verdict: string | null }>(c.db, 'SELECT n, agent, role, verdict FROM rounds WHERE task_id = ? ORDER BY n', t.id);
    const last = rounds.at(-1);
    out.push(last
      ? `The review thread has ${rounds.length} round${rounds.length === 1 ? '' : 's'}; the latest, round ${last.n}, is ${last.agent === p.agent_name ? 'yours' : `${last.agent}'s`} (${last.role}${last.verdict ? `, verdict ${last.verdict}` : ''}). Read what you have not read: git review-feedback --as ${p.agent_name} --branch ${t.branch}`
      : 'The review thread has no rounds yet.');
  }
  try {
    out.push(`Callboard's view of the turn: ${describePrediction(taskSnapshot(c, t).prediction)}.`);
  } catch {
    /* the thread cannot be read: the session finds out */
  }
  for (const x of q.openQuestions(c.db, t.id).filter((x) => x.raised_by === p.id)) out.push(`Your question Q${x.id} still waits on the developer: "${x.text}". The answer comes as a prompt.`);
  const pr = q.pr(c.db, t.id);
  if (pr) out.push(`The task's PR: ${prSummary(c.db, pr)} (${pr.url}).`);
  return out;
}

/**
 * Records what a resumed session's briefing carried: its note is given, and
 * each prompt it names is pending again, for the new session once it is
 * idle; delivery drops one the work has moved past. Run inside the
 * launch's transaction. A launch that then fails leaves them pending, and
 * the next one takes them, with the note (resumeFor reads past it).
 */
export function markResumed(db: DB, p: ParticipantRow, launchId: number, r: { note: NoteRow | undefined; owed: HandoffRow[] }): void {
  if (r.note) run(db, 'UPDATE handoff_notes SET given_launch = ? WHERE id = ?', launchId, r.note.id);
  for (const h of r.owed) if (h.status !== 'pending') requeueHandoff(db, h, `${CARRIED}: L${h.launch_id ?? '?'} took it in and ended before finishing it, so the next session gets it`);
  const what = [r.note ? `handoff note N${r.note.id}` : 'no handoff note', ...r.owed.map((h) => `H${h.id} (${h.kind}), sent again`)];
  logEvent(db, 'resume-briefing', `L${launchId}'s briefing carries ${what.join(', ')}`, { task: p.task_id, participant: p.id });
}

// ---------------------------------------------------------------- views

/** What a parked task waits on, in words: its PR, its open questions, else whose turn it is. */
export function waitsOn(c: Ctx, t: TaskRow): string {
  const out: string[] = [];
  const pr = q.pr(c.db, t.id);
  if (pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED') out.push(prSummary(c.db, pr)!);
  for (const x of q.openQuestions(c.db, t.id)) out.push(`your answer to Q${x.id}`);
  if (!out.length) {
    try {
      out.push(describePrediction(taskSnapshot(c, t).prediction));
    } catch {
      out.push('(its thread cannot be read)');
    }
  }
  return out.join('; ');
}

/** status's line for a task being parked or parked, or null. */
export function parkLine(c: Ctx, t: TaskRow, clock: (iso: string) => string): string | null {
  const s = parkState(t);
  if (!s) return null;
  if (s.kind === 'parking') {
    const missing = missingNotes(c.db, t);
    return `being parked since ${clock(s.since)}${s.reason ? ` (${s.reason})` : ''}; ${missing.length ? `waiting for handoff notes from ${missing.map((p) => sessionName(c.db, p)).join(', ')} until ${clock(new Date(parkDeadline(c.db, t)).toISOString())}` : 'its sessions end on the next pass'}`;
  }
  const who = s.how === 'lost' ? 'its sessions ended unexpectedly' : `by ${s.by && s.by !== 'developer' ? s.by : 'you'}${s.reason ? `: ${s.reason}` : ''}`;
  return `parked since ${clock(s.since)}, ${who}; ${endingWords(c, t) ?? `waits on ${waitsOn(c, t)}. Resume: callboard resume ${t.id}`}`;
}

/** What a parked task's shutdown still has to do, in words, or null once its sessions have ended. */
function endingWords(c: Ctx, t: TaskRow): string | null {
  const running = stillRunning(c.db, t).map(({ p }) => p);
  if (!running.length) return null;
  const held = heldOpen(c.db, t);
  if (held.length) {
    return `you typed into ${held.map((p) => sessionName(c.db, p)).join(', ')}, so Callboard ends ${held.length === 1 ? 'that session' : 'those sessions'} once you hand ${held.length === 1 ? 'it' : 'them'} back: ${held.map((p) => `callboard release ${p.id}`).join('; ')}`;
  }
  const blocked = exitBlocked(c.db, t);
  if (blocked.length) {
    return blocked.map((p) => `Callboard typed /exit into ${sessionName(c.db, p)}, tmux did not confirm it, and the session now shows something Callboard did not send, so Callboard leaves it running until you exit it, or clear its input box`).join('; ');
  }
  const busy = running.filter((p) => one(c.db, "SELECT 1 FROM events WHERE participant_id = ? AND kind = 'park-busy' AND at >= ?", p.id, t.parked_at!));
  if (busy.length) {
    return `${busy.map((p) => sessionName(c.db, p)).join(', ')} ${busy.length === 1 ? 'is' : 'are'} busy with something Callboard did not send, perhaps what you typed, so Callboard ends ${busy.length === 1 ? 'it' : 'them'} once that turn ends; `
      + `to end ${busy.length === 1 ? 'it' : 'them'} sooner, exit in ${busy.map((p) => c.adapter.attachCommand(p.adapter_ref!)).join(' and ')}`;
  }
  return `ending ${running.map((p) => sessionName(c.db, p)).join(', ')}'s session${running.length === 1 ? '' : 's'}; resume once ${running.length === 1 ? 'it has' : 'they have'} ended`;
}

/**
 * A parked task's one attention line, while there is something to see or
 * do: the park in progress (notes awaited, sessions still being ended, or
 * one the developer typed into), the sessions lost, or news since the park
 * (a PR review since the developer last looked, which is work for the
 * author, or the advisor waiting on the author's answer), with what it
 * waits on, since when, and resume. A task parked on purpose with nothing
 * new waits only on the developer's resume, whoever parked it: it has no
 * line, and status and the workstreams show it. A merged or closed PR has
 * its own item, so the line is left out then.
 */
export function parkedItem(c: Ctx, t: TaskRow & { ini_name: string }, clock: (iso: string) => string): AttentionItem | null {
  const s = parkState(t);
  if (!s) return null;
  const pr = q.pr(c.db, t.id);
  // A merged PR, or one closed since the developer last looked, has its own item, which says what to do.
  if (pr && (pr.state === 'MERGED' || (pr.state === 'CLOSED' && (pr.state_at ?? '') > (pr.seen_at ?? '')))) return null;
  const title = `${t.id} "${t.title || t.branch}"`;
  if (s.kind === 'parking') {
    const missing = missingNotes(c.db, t);
    const held = launched(c.db, t).filter(({ p }) => isLive(p) && typedHold(c.db, p)).map(({ p }) => p);
    return {
      key: `parking:${t.id}:${s.since}`, kind: 'parked', initiative: t.ini_name, task: t.id, at: s.since, noPush: true,
      waitsOn: held.length ? `your release of ${held.map((p) => sessionName(c.db, p)).join(', ')}` : missing.length ? 'its handoff notes' : 'the watcher ending its sessions',
      text: held.length
        ? `${title} is being parked, but you typed into ${held.map((p) => sessionName(c.db, p)).join(', ')}, so its sessions are not ended until you hand ${held.length === 1 ? 'it' : 'them'} back.`
        : missing.length
          ? `${title} is being parked: waiting for handoff notes from ${missing.map((p) => sessionName(c.db, p)).join(', ')}; its sessions end once they are in, or at ${clock(new Date(parkDeadline(c.db, t)).toISOString())} without them.`
          : `${title} is being parked: every handoff note is in, and the watcher ends its sessions on its next pass.`,
      action: held.length ? held.map((p) => `callboard release ${p.id}`).join('; ') : `nothing; to end the sessions now: callboard park ${t.id} --now; to keep them: callboard resume ${t.id}`,
    };
  }
  const ending = endingWords(c, t);
  if (ending) {
    const held = heldOpen(c.db, t);
    const blocked = held.length ? [] : exitBlocked(c.db, t);
    return {
      key: `parked-ending:${t.id}:${s.since}${held.length ? ':held' : blocked.length ? ':exit' : ''}`, kind: 'parked', initiative: t.ini_name, task: t.id, at: s.since, noPush: !held.length && !blocked.length,
      waitsOn: held.length ? `your release of ${held.map((p) => sessionName(c.db, p)).join(', ')}` : blocked.length ? `you to exit ${blocked.map((p) => sessionName(c.db, p)).join(', ')}` : 'the watcher ending its sessions',
      text: `${title} is parked: ${ending}.`,
      action: held.length ? held.map((p) => `callboard release ${p.id}`).join('; ')
        : blocked.length ? `look in ${blocked.map((p) => c.adapter.attachCommand(p.adapter_ref!)).join(' and ')}: exit there, or clear the input box and Callboard ends it`
          : 'nothing: the watcher ends them',
    };
  }
  const review = pr && pr.state === 'OPEN' && pr.review_at && pr.review_at > (pr.seen_at ?? '') ? pr : null;
  // The advisor's questions to the parked author, sent before the park or held since: its advisor session waits on them, and the developer can answer for the author.
  const asks = awaitedQuestions(c.db, t.id).map((id) => `A${id}`);
  // Parked on purpose, with nothing new: it waits only on a resume, which is the developer's own step (or its delegate's), and nothing asks for it.
  if (s.how === 'park' && !review && !asks.length) return null;
  const notes = parkNotes(c.db, t);
  const how = s.how === 'lost'
    ? `${title}: its sessions ended unexpectedly (${lostWords(c.db, t, clock)}), without handoff notes. Nothing reaches them until you resume it`
    : `${title} is parked${s.reason ? ` (${s.reason})` : ''}${s.by && s.by !== 'developer' ? ` by ${s.by}` : ''}, with ${notes.length ? `handoff notes from ${notes.map((n) => sessionName(c.db, n.p)).join(', ')}` : 'no handoff notes'}`;
  const news = review ? ` PR #${review.number}: ${review.review_decision === 'CHANGES_REQUESTED' ? 'changes are requested' : 'a person reviewed or commented'} (${review.url}); the author has not been told.` : '';
  const asked = asks.length
    ? ` The advisor asks the author ${asks.join(', ')} and waits for ${asks.length === 1 ? 'the answer' : 'the answers'}; to answer yourself: ${asks.map((a) => `callboard advisor answer --task ${t.id} --question ${a} "<answer>"`).join('; ')}.`
    : '';
  const resume = s.how === 'lost'
    ? `callboard resume ${t.id}: fresh sessions start with what Callboard knows (the latest submission, the thread, any prompt they had not finished)`
    : `callboard resume ${t.id} when it can go on: fresh sessions start from the notes`;
  return {
    // A review that needs the author, the advisor waiting on it, or sessions lost, is news, and the delegate's to act on.
    key: `parked:${t.id}:${s.since}${review ? `:${review.review_at}` : ''}${asks.length ? `:${asks.join(',')}` : ''}`, kind: 'parked', initiative: t.ini_name, task: t.id, at: review?.review_at ?? s.since,
    text: `${how}. Parked since ${clock(s.since)}; it waits on ${waitsOn(c, t)}.${news}${asked}`,
    action: review ? `read it on GitHub; to have the author address it: ${resume}; then callboard pr seen ${t.id}` : resume,
  };
}

/**
 * One line for a task some of whose sessions ended unexpectedly while
 * another runs on: the prompts for the ended ones wait, unshown, for
 * resume. When none runs, lost-grace later the task is parked as lost.
 */
export function sessionEndedItem(c: Ctx, t: TaskRow & { ini_name: string }, clock: (iso: string) => string): AttentionItem | null {
  const parts = launched(c.db, t);
  const lost = parts.filter(({ p }) => isLost(c.db, p));
  if (!lost.length || !parts.some(({ p }) => isLive(p))) return null;
  const waiting = one<{ n: number }>(c.db, `SELECT COUNT(*) AS n FROM handoffs WHERE task_id = ? AND status = 'pending' AND to_participant IN (${lost.map(() => '?').join(', ')})`, t.id, ...lost.map(({ p }) => p.id))!.n;
  const last = lost.map(({ p }) => p.state_at ?? '').sort().at(-1)!;
  return {
    key: `session-ended:${t.id}:${last}`, kind: 'session-ended', initiative: t.ini_name, task: t.id, at: last,
    text: `${t.id} "${t.title || t.branch}": ${lost.map(({ p }) => `${sessionName(c.db, p)}'s session`).join(' and ')} ended unexpectedly (${lostWords(c.db, t, clock)})`
      + `${waiting ? `; ${waiting} prompt${waiting === 1 ? '' : 's'} for ${lost.length === 1 ? 'it waits' : 'them wait'} for a fresh session` : ''}.`,
    action: `callboard resume ${t.id}: a fresh session starts with what Callboard knows and any prompt it had not finished`,
  };
}

/** Whose sessions were lost, and when, in words. */
function lostWords(db: DB, t: TaskRow, clock: (iso: string) => string): string {
  return launched(db, t).filter(({ p }) => isLost(db, p)).map(({ p }) => `${sessionName(db, p)} at ${p.state_at ? clock(p.state_at) : '?'}`).join(', ');
}

/** The notes of a task as callboard park show prints them. */
export function notesText(c: Ctx, t: TaskRow, clock: (iso: string) => string): string {
  const s = parkState(t);
  const notes = parkNotes(c.db, t);
  const head = s ? `${t.id}: ${parkLine(c, t, clock)}` : `${t.id} is not parked`;
  if (!notes.length) return `${head}\nNo handoff notes.`;
  return [head, ...notes.map(({ p, note }) => `\n${labelOf(c.db, t, p.role)} ${p.agent_name}, ${note.at}${note.given_launch ? ` (given to L${note.given_launch})` : ''}:\n${note.text.trimEnd()}`)].join('\n');
}
