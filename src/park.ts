// callboard park and resume. Parking ends a task's sessions while its work
// waits (a PR in review, an answer to come), after each session writes a
// handoff note, and keeps the worktrees and the task; resume starts fresh
// sessions that begin from those notes. A task whose sessions all end
// without park (killed, crashed, ended by hand) is parked by the watcher as
// lost, without notes. While a task is parked, attention shows one line for
// it: what it waits on and how to resume. What a live session would answer
// waits for the resume (handoffs are created but held), and items only a
// live session could resolve are not shown.
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import { type Ctx, describePrediction, handoffText, isSolo, releaseHold, sendHandoff, signalSince, taskCtx, taskSnapshot, typedHold } from './engine.ts';
import * as P from './core/prompts.ts';
import { endLaunchedSession } from './close.ts';
import { prSummary } from './prwatch.ts';
import { labelOf } from './docs.ts';
import { launchParticipant, type LaunchOpts, type StartResult } from './launch.ts';
import { dropWait, waitOf } from './gate.ts';
import type { AttentionItem } from './view.ts';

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
const QUIET = 'Until it is resumed, attention shows one [parked] line for it, and leaves out its idle, stopped, offline, typed, held-prompt, and cleanup items; prompts for its sessions wait for the resume';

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

/** The note a participant's session wrote, if any: the latest from that launch. */
export function noteOf(db: DB, p: ParticipantRow, launchId: number): NoteRow | undefined {
  return one<NoteRow>(db, 'SELECT * FROM handoff_notes WHERE participant_id = ? AND launch_id = ? ORDER BY id DESC LIMIT 1', p.id, launchId);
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
export function parkRefusal(db: DB, t: TaskRow): string | null {
  if (t.closed_at) return `${t.id} is closed (${t.outcome}); there is nothing to park`;
  if (!active(db, t)) return `${t.id} is not in an active initiative; only a task Callboard runs can be parked`;
  const s = parkState(t);
  if (s?.kind === 'parked') return `${t.id} is already parked (since ${s.since}); to start it again: callboard resume ${t.id}`;
  if (s?.kind === 'parking') return `${t.id} is already being parked (since ${s.since}); to park it at once without the notes still missing: callboard park ${t.id} --now`;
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
 * the task is parked at once.
 */
export function parkTask(c: Ctx, t: TaskRow, o: ParkOpts = {}): string[] {
  const refused = parkRefusal(c.db, t);
  if (refused) throw new Error(refused);
  const at = now();
  const reason = o.reason?.trim() || null;
  const by = o.by ?? 'developer';
  run(c.db, 'UPDATE tasks SET park_requested_at = ?, park_reason = ?, park_by = ?, parked_at = NULL, parked_how = NULL WHERE id = ?', at, reason, by, t.id);
  logEvent(c.db, 'park', `park asked by ${by === 'developer' ? 'the developer' : by}${reason ? `: ${reason}` : ''}${o.now ? '; ending the sessions at once, without notes' : ''}`, { task: t.id });
  const lines: string[] = [];
  const live = launched(c.db, t).filter(({ p }) => isLive(p));
  if (o.now || !live.length) {
    lines.push(...finishPark(c, q.task(c.db, t.id)!, o.now ? 'you parked it at once, without notes' : 'no session was running'));
    return lines;
  }
  const fresh = q.task(c.db, t.id)!;
  for (const { p } of live) askForNote(c, fresh, p);
  const until = new Date(parkDeadline(c.db, fresh)).toISOString();
  lines.push(`${t.id}: asked ${live.map(({ p }) => `${labelOf(c.db, t, p.role)} ${p.agent_name}`).join(' and ')} for handoff notes. `
    + `The watcher ends the sessions once ${live.length === 1 ? 'it is' : 'all are'} in, or at ${until} without the rest, and keeps the worktrees. `
    + `To end them now: callboard park ${t.id} --now; to keep them running: callboard resume ${t.id}`);
  return lines;
}

/** Creates the handoff that asks one session for its note, unless it has one for this park. */
function askForNote(c: Ctx, t: TaskRow, p: ParticipantRow): void {
  const key = `park-note:${p.id}:${t.park_requested_at}`;
  if (one(c.db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', t.id, key)) return;
  const until = new Date(parkDeadline(c.db, t)).toISOString();
  tx(c.db, () => {
    const r = run(c.db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, 0, '', 'pending', ?)`, t.id, key, PARK_NOTE, p.id, t.branch, now());
    run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?',
      P.parkNotePrompt(taskCtx(c.db, t), { id: r.lastId, reason: t.park_reason, file: P.handoffNotePath(p.worktree, t.branch, p.role), until }), r.lastId);
    logEvent(c.db, 'handoff-created', `H${r.lastId} ${PARK_NOTE} to ${p.agent_name}`, { task: t.id, participant: p.id });
  });
}

/** The live sessions of a parking task whose note has not come in, with why each is still waited on. */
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
    for (const h of all<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE task_id = ? AND kind = ? AND status = \'pending\' ORDER BY id', t.id, PARK_NOTE)) sendHandoff(c, t, h);
    return;
  }
  const why = missing.length ? `no handoff note from ${missing.map((p) => p.agent_name).join(', ')} within ${parkTimeout(c.db)}s` : 'every handoff note is in';
  for (const line of finishPark(c, t, why)) c.out(line);
}

/** Ends the task's sessions and records it parked. */
function finishPark(c: Ctx, t: TaskRow, why: string): string[] {
  const lines: string[] = [];
  for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND kind = ? AND status IN ('pending', 'uncertain')", t.id, PARK_NOTE)) {
    run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: the task was parked (${why})`, h.id);
  }
  for (const { p, launch } of launched(c.db, t)) {
    if (p.status === 'ended') continue;
    if (typedHold(c.db, p)) releaseHold(c.db, p, 'because its session ended when the task was parked');
    // A role still waiting for memory to start does not start now.
    if (waitOf(c.db, p.id)) dropWait(c.db, p.id);
    lines.push(endLaunchedSession(c, p, launch));
  }
  run(c.db, "UPDATE tasks SET parked_at = ?, parked_how = 'park', park_requested_at = COALESCE(park_requested_at, ?) WHERE id = ?", now(), now(), t.id);
  const notes = parkNotes(c.db, q.task(c.db, t.id)!);
  logEvent(c.db, 'parked', `parked: ${why}; ${notes.length ? `handoff notes from ${notes.map((n) => n.p.agent_name).join(', ')}` : 'no handoff notes'}. ${QUIET}`, { task: t.id });
  lines.push(`${t.id} parked (${why}); its worktrees are kept. Resume it with: callboard resume ${t.id}`);
  return lines;
}

/**
 * Sessions that ended without park: once none of the task's sessions is
 * running and lost-grace has passed since the last one was found gone, the
 * task is parked as lost. A session started again by other means (start,
 * retry) ends a parked state the resume did not end.
 */
function lostPass(c: Ctx, t: TaskRow): void {
  const parts = launched(c.db, t);
  const s = parkState(t);
  if (s?.kind === 'parked') {
    const back = parts.filter(({ p }) => isLive(p));
    if (back.length) {
      // Not a resume: no briefing carries a note for it.
      run(c.db, 'UPDATE tasks SET parked_at = NULL, parked_how = NULL WHERE id = ?', t.id);
      logEvent(c.db, 'unparked', `no longer parked: ${back.map(({ p }) => p.agent_name).join(', ')} started again without callboard resume`, { task: t.id });
    }
    return;
  }
  if (s) return;
  if (!parts.length || parts.some(({ p }) => isLive(p) || waitOf(c.db, p.id))) return;
  const lost = parts.filter(({ p }) => isLost(c.db, p));
  if (!lost.length) return;
  const last = lost.map(({ p }) => p.state_at ?? '').sort().at(-1)!;
  if (nowMs() - Date.parse(last) < lostGrace(c.db) * 1000) return;
  for (const { p } of parts) if (typedHold(c.db, p)) releaseHold(c.db, p, 'because its session ended');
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
 * for are no longer needed); a parked task, or one with a session that
 * ended unexpectedly, gets fresh sessions for the roles without one, by the
 * same launch rules and memory gate as start. Each fresh session's briefing
 * carries its predecessor's note, or what Callboard knows, and the prompts
 * it had not finished.
 */
export function resumeTask(c: Ctx, t: TaskRow, o: LaunchOpts = {}): { lines: string[]; results: StartResult[] } {
  const refused = resumeRefusal(c.db, t);
  if (refused) throw new Error(refused);
  const s = parkState(t);
  const lines: string[] = [];
  if (s?.kind === 'parking') {
    const cancelled = run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = 'superseded: the park was called off' WHERE task_id = ? AND kind = ? AND status IN ('pending', 'uncertain')", t.id, PARK_NOTE).changes;
    run(c.db, 'UPDATE tasks SET resumed_at = ? WHERE id = ?', now(), t.id);
    logEvent(c.db, 'resumed', `the park was called off before its sessions ended${cancelled ? `; ${cancelled} note request(s) not sent` : ''}`, { task: t.id });
    lines.push(`${t.id} is no longer being parked: its sessions keep running, and what waited for the park goes to them`);
    return { lines, results: [] };
  }
  const todo = launched(c.db, t).filter(({ p }) => !isLive(p) && !waitOf(c.db, p.id) && ['ended', 'offline', 'failed'].includes(p.status));
  run(c.db, 'UPDATE tasks SET resumed_at = ? WHERE id = ?', now(), t.id);
  logEvent(c.db, 'resumed', `resumed${s ? ` (parked ${s.how === 'lost' ? 'as lost' : 'by park'} since ${s.since})` : ''}: fresh sessions for ${todo.map(({ p }) => p.agent_name).join(', ') || 'no role'}`, { task: t.id });
  const results: StartResult[] = [];
  for (const { p } of todo) {
    // Planned again, as reopen does: a launch that waits for memory starts only a planned, failed, or offline role.
    if (p.status === 'ended') run(c.db, "UPDATE participants SET status = 'planned', state = 'unknown' WHERE id = ?", p.id);
    results.push(launchParticipant(c.db, c.adapter, q.participant(c.db, p.id)!, { via: 'start', ...o }));
  }
  if (!todo.length) lines.push(`${t.id}: every role already has a session or one waiting to start; nothing to launch`);
  return { lines, results };
}

/**
 * The resume section for a participant's launch, when this launch is the
 * first since callboard resume for a role that had a session: what ended
 * it, its note, what Callboard knows, and the prompts it had not finished.
 * Null for any other launch (start, retry), which starts as it always has.
 */
export function resumeFor(c: Ctx, p: ParticipantRow): { ctx: P.ResumeCtx; note: NoteRow | undefined; owed: HandoffRow[] } | null {
  const t = q.task(c.db, p.task_id);
  if (!t?.resumed_at || p.role === 'advisor') return null;
  const prev = q.latestLaunch(c.db, p.id);
  if (!prev || prev.requested_at >= t.resumed_at || !prev.started_at) return null;
  const note = noteOf(c.db, p, prev.id);
  const owed = owedHandoffs(c.db, p, prev.id);
  const parkedByPark = t.parked_how === 'park' && prev.status === 'ended';
  const at = (iso: string | null) => (iso ? new Date(iso).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC') : 'an unknown time');
  const ended = parkedByPark
    ? `was ended when ${t.park_by && t.park_by !== 'developer' ? t.park_by : 'the developer'} parked the task at ${at(t.parked_at)}${t.park_reason ? ` (${t.park_reason})` : ''}`
    : prev.status === 'ended' ? `was ended at ${at(prev.resolved_at)}` : `ended unexpectedly at ${at(p.state_at)}`;
  const waiting = one<{ n: number }>(c.db, "SELECT COUNT(*) AS n FROM handoffs WHERE to_participant = ? AND status = 'pending' AND kind <> ?", p.id, PARK_NOTE)!.n;
  return {
    ctx: {
      ended, note: note ? { text: note.text, at: at(note.at) } : null, known: known(c, t, p),
      owed: owed.map((h) => ({ id: h.id, kind: h.kind, text: P.unmarked(handoffText({ prompt: h.prompt, prefs: null })) })), waiting,
    },
    note, owed,
  };
}

/**
 * For a relaunch that is not a resume (start, retry): the prompts its
 * previous session took in and never finished, which go to the new session
 * as pending handoffs once it is idle. Empty for a role that never had a
 * started session, and for the advisor, whose pool requeues its own work.
 */
export function owedOnRelaunch(db: DB, p: ParticipantRow): HandoffRow[] {
  if (p.role === 'advisor') return [];
  const prev = q.latestLaunch(db, p.id);
  return prev?.started_at ? owedHandoffs(db, p, prev.id) : [];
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
  if (pr) out.push(`The task's PR: ${prSummary(pr)} (${pr.url}).`);
  return out;
}

/**
 * Records what a resumed session's briefing carried: its note is given, and
 * each prompt it repeats counts as sent to, and received by, the new launch.
 * Run inside the launch's transaction.
 */
export function markResumed(db: DB, p: ParticipantRow, launchId: number, r: { note: NoteRow | undefined; owed: HandoffRow[] }): void {
  if (r.note) run(db, 'UPDATE handoff_notes SET given_launch = ? WHERE id = ?', launchId, r.note.id);
  for (const h of r.owed) {
    run(db, "UPDATE handoffs SET status = 'sent', hold_reason = NULL, launch_id = ?, received_at = ?, receipt = ?, read_at = NULL, acted_at = NULL WHERE id = ?",
      launchId, now(), `carried in the briefing of L${launchId} (callboard resume)`, h.id);
  }
  const what = [r.note ? `handoff note N${r.note.id}` : 'no handoff note', ...r.owed.map((h) => `H${h.id} (${h.kind})`)];
  logEvent(db, 'resume-briefing', `L${launchId}'s briefing carries ${what.join(', ')}`, { task: p.task_id, participant: p.id });
}

// ---------------------------------------------------------------- views

/** What a parked task waits on, in words: its PR, its open questions, else whose turn it is. */
export function waitsOn(c: Ctx, t: TaskRow): string {
  const out: string[] = [];
  const pr = q.pr(c.db, t.id);
  if (pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED') out.push(prSummary(pr)!);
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
    return `being parked since ${clock(s.since)}${s.reason ? ` (${s.reason})` : ''}; ${missing.length ? `waiting for handoff notes from ${missing.map((p) => p.agent_name).join(', ')} until ${clock(new Date(parkDeadline(c.db, t)).toISOString())}` : 'its sessions end on the next pass'}`;
  }
  const who = s.how === 'lost' ? 'its sessions ended unexpectedly' : `by ${s.by && s.by !== 'developer' ? s.by : 'you'}${s.reason ? `: ${s.reason}` : ''}`;
  return `parked since ${clock(s.since)}, ${who}; waits on ${waitsOn(c, t)}. Resume: callboard resume ${t.id}`;
}

/**
 * A parked task's one attention line: what it waits on, since when, and
 * resume. A PR review since the developer last looked is said here, with
 * resume, since that is work for the author. A merged or closed PR has its
 * own item, so the line is left out then.
 */
export function parkedItem(c: Ctx, t: TaskRow & { ini_name: string }, clock: (iso: string) => string): AttentionItem | null {
  const s = parkState(t);
  if (!s) return null;
  const pr = q.pr(c.db, t.id);
  if (pr && (pr.state === 'MERGED' || pr.state === 'CLOSED')) return null;
  const title = `${t.id} "${t.title || t.branch}"`;
  if (s.kind === 'parking') {
    const missing = missingNotes(c.db, t);
    const held = launched(c.db, t).filter(({ p }) => isLive(p) && typedHold(c.db, p)).map(({ p }) => p);
    return {
      key: `parking:${t.id}:${s.since}`, kind: 'parked', initiative: t.ini_name, task: t.id, at: s.since, noPush: true,
      text: held.length
        ? `${title} is being parked, but you typed into ${held.map((p) => p.agent_name).join(', ')}, so its sessions are not ended until you hand ${held.length === 1 ? 'it' : 'them'} back.`
        : missing.length
          ? `${title} is being parked: waiting for handoff notes from ${missing.map((p) => p.agent_name).join(', ')}; its sessions end once they are in, or at ${clock(new Date(parkDeadline(c.db, t)).toISOString())} without them.`
          : `${title} is being parked: every handoff note is in, and the watcher ends its sessions on its next pass.`,
      action: held.length ? held.map((p) => `callboard release ${p.id}`).join('; ') : `nothing; to end the sessions now: callboard park ${t.id} --now; to keep them: callboard resume ${t.id}`,
    };
  }
  const notes = parkNotes(c.db, t);
  const how = s.how === 'lost'
    ? `${title}: its sessions ended unexpectedly (${lostWords(c.db, t, clock)}), without handoff notes. Nothing reaches them until you resume it`
    : `${title} is parked${s.reason ? ` (${s.reason})` : ''}${s.by && s.by !== 'developer' ? ` by ${s.by}` : ''}, with ${notes.length ? `handoff notes from ${notes.map((n) => n.p.agent_name).join(', ')}` : 'no handoff notes'}`;
  const review = pr && pr.state === 'OPEN' && pr.review_at && pr.review_at > (pr.seen_at ?? '') ? pr : null;
  const news = review ? ` PR #${review.number}: ${review.review_decision === 'CHANGES_REQUESTED' ? 'changes are requested' : 'a person reviewed or commented'} (${review.url}); the author has not been told.` : '';
  const resume = s.how === 'lost'
    ? `callboard resume ${t.id}: fresh sessions start with what Callboard knows (the latest submission, the thread, any prompt they had not finished)`
    : `callboard resume ${t.id} when it can go on: fresh sessions start from the notes`;
  return {
    key: `parked:${t.id}:${s.since}${review ? `:${review.review_at}` : ''}`, kind: 'parked', initiative: t.ini_name, task: t.id, at: review?.review_at ?? s.since,
    // Parking is the developer's own step; a review that needs the author, or sessions lost, is news.
    noPush: s.how === 'park' && !review,
    text: `${how}. Parked since ${clock(s.since)}; it waits on ${waitsOn(c, t)}.${news}`,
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
    text: `${t.id} "${t.title || t.branch}": ${lost.map(({ p }) => `${labelOf(c.db, t, p.role)} ${p.agent_name}'s session`).join(' and ')} ended unexpectedly (${lostWords(c.db, t, clock)})`
      + `${waiting ? `; ${waiting} prompt${waiting === 1 ? '' : 's'} for ${lost.length === 1 ? 'it waits' : 'them wait'} for a fresh session` : ''}.`,
    action: `callboard resume ${t.id}: a fresh session starts with what Callboard knows and any prompt it had not finished`,
  };
}

/** Whose sessions were lost, and when, in words. */
function lostWords(db: DB, t: TaskRow, clock: (iso: string) => string): string {
  return launched(db, t).filter(({ p }) => isLost(db, p)).map(({ p }) => `${p.agent_name} at ${p.state_at ? clock(p.state_at) : '?'}`).join(', ');
}

/** The notes of a task as callboard park show prints them. */
export function notesText(c: Ctx, t: TaskRow, clock: (iso: string) => string): string {
  const s = parkState(t);
  const notes = parkNotes(c.db, t);
  const head = s ? `${t.id}: ${parkLine(c, t, clock)}` : `${t.id} is not parked`;
  if (!notes.length) return `${head}\nNo handoff notes.`;
  return [head, ...notes.map(({ p, note }) => `\n${labelOf(c.db, t, p.role)} ${p.agent_name}, ${note.at}${note.given_launch ? ` (given to L${note.given_launch})` : ''}:\n${note.text.trimEnd()}`)].join('\n');
}
