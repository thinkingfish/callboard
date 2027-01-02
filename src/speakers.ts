// Who talks to a session, and what an agent owes after it is talked to.
//
// Callboard tags every prompt it types ([callboard launch …], [callboard
// handoff …], [callboard shadow relay]); a delegate types with callboard
// say, which starts the message with [<agent>] and ends it with a
// [callboard say M<n>] marker; the developer types without a tag. The prompt
// hook keeps only the tags and whether some prompt had none (typed), so the
// last speaker is read from hook events, never from prompt text.
//
// An agent that stops on its turn after Callboard or a delegate prompted it,
// with no signal since, may have asked something in its chat, which nobody
// reads: attention lists it within minutes ([stopped], stoppedItems).
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs, sleepSync } from './clock.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, all, one, q, run } from './store.ts';
import { type Ctx, eventState, ownThread, ownThreadOf, renewedQuestion, signalSince, stateOfEvent, taskSnapshot, turnBegan, TURN_FAILED, typedHold } from './engine.ts';
import { isTurn } from './core/predict.ts';
import { readSpool } from './spool.ts';
import { NOT_ANSWERING, composerDraft, unlessStuck } from './adapters/tmux.ts';
import { extractNonces } from './adapters/harness.ts';
import { ASIDE_KINDS, type PartCtx, sayNonce, sayTail } from './core/prompts.ts';
import { claimTyping, holdCausedBy } from './delegate.ts';
import { type Procs, idleBackground } from './background.ts';
import { failedChecks } from './cigate.ts';
import { commitAt } from './conflicts.ts';
import { journalState, type JournalState } from './followup.ts';
import { unapproved } from './prwatch.ts';
import { turnError, type TurnError } from './turnerrors.ts';

/** Who gave a session a prompt. */
export type Speaker =
  | { who: 'developer' }
  | { who: 'callboard'; kind: 'launch' | 'handoff' | 'relay'; id: number | null }
  | { who: 'delegate'; agent: string; say: number };

export interface Prompt {
  /** The hook event (or Callboard's own record of typing it) that reports the prompt. */
  spool: string;
  at: string;
  speaker: Speaker;
}

/** The hook event that carries a prompt's tags: Claude's UserPromptSubmit (also the fake harness's), Codex's turn end. */
function isPromptEvent(harness: string, event: string): boolean {
  return harness === 'codex' ? event === 'agent-turn-complete' : event === 'UserPromptSubmit';
}

/** The Callboard speaker a nonce names, or null for a say marker. */
function callboardOf(nonce: string): Speaker | null {
  const m = /^\[callboard (?:launch L(\d+)|handoff H(\d+)|(shadow relay))\]$/.exec(nonce);
  if (!m) return null;
  if (m[1]) return { who: 'callboard', kind: 'launch', id: Number(m[1]) };
  if (m[2]) return { who: 'callboard', kind: 'handoff', id: Number(m[2]) };
  return { who: 'callboard', kind: 'relay', id: null };
}

function sayOf(db: DB, nonces: string[]): Speaker | null {
  for (const n of nonces) {
    const m = /^\[callboard say M(\d+)\]$/.exec(n);
    if (!m) continue;
    const row = one<{ agent: string }>(db, 'SELECT agent FROM says WHERE id = ?', Number(m[1]));
    if (row) return { who: 'delegate', agent: row.agent, say: Number(m[1]) };
  }
  return null;
}

/**
 * Who gave one hook event's prompt, or null when it carries none: a
 * prompt the harness submitted by itself, or an event that is not a prompt.
 * A Codex turn can carry several prompts; one typed without a tag makes it
 * the developer's.
 */
function speakerOf(db: DB, harness: string, row: { event: string; payload: string }): Speaker | null {
  const pl = JSON.parse(row.payload) as { nonces?: string[]; typed?: boolean; internal?: boolean };
  const nonces = pl.nonces ?? [];
  if (row.event === 'said') return sayOf(db, nonces);
  if (row.event === 'delivered') return nonces.map(callboardOf).find((x) => x) ?? null;
  if (!isPromptEvent(harness, row.event)) return null;
  // An event from before the hook stored typed: no tag and not the harness's own.
  const typed = pl.typed ?? (nonces.length === 0 && !pl.internal);
  if (typed) return { who: 'developer' };
  return sayOf(db, nonces) ?? nonces.map(callboardOf).filter((x) => x).at(-1) ?? null;
}

/**
 * The prompts a participant's current session was given, newest first. Codex
 * reports a turn's prompts only as it ends well, and a launch types nothing
 * that is recorded, so a briefing whose turn broke off is in no event. A
 * confirmed Codex launch took it all the same: only its marker confirms one.
 */
export function promptsOf(db: DB, p: ParticipantRow): Prompt[] {
  const launch = q.latestLaunch(db, p.id);
  if (!launch) return [];
  const own = ownThread(launch);
  const rows = all<{ spool_name: string; at: string; event: string; payload: string }>(db,
    `SELECT spool_name, at, event, payload FROM hook_events WHERE launch_id = ? AND event IN ('UserPromptSubmit', 'agent-turn-complete', 'delivered', 'said') AND ${own.sql}
     ORDER BY at DESC, spool_name DESC`, launch.id, ...own.args);
  const out: Prompt[] = [];
  for (const r of rows) {
    const speaker = speakerOf(db, p.harness, r);
    if (speaker) out.push({ spool: r.spool_name, at: r.at, speaker });
  }
  if (p.harness === 'codex' && launch.status === 'confirmed' && !out.some((x) => x.speaker.who === 'callboard' && x.speaker.kind === 'launch')) {
    out.push({ spool: `launch-L${launch.id}`, at: launch.started_at ?? launch.requested_at, speaker: { who: 'callboard', kind: 'launch', id: launch.id } });
  }
  return out;
}

/**
 * The last prompt the developer typed into any of a task's sessions, and
 * which session: from the prompt hooks, so a release does not erase it and
 * a delegate's callboard say never counts as the developer's. Only each
 * launch's own thread counts (ownThread): another thread of the harness,
 * such as Codex's title generation or a subagent, is not the developer,
 * and before the launch is confirmed a Codex turn end counts only once its
 * thread is known to be the session's.
 */
export function developerTypedLast(db: DB, taskId: string): { at: string; agent: string } | null {
  const rows = all<{ at: string; event: string; payload: string; harness: string; agent: string }>(db,
    `SELECT h.at, h.event, h.payload, p.harness, p.agent_name AS agent FROM hook_events h
     JOIN launches l ON l.id = h.launch_id JOIN participants p ON p.id = l.participant_id
     WHERE p.task_id = ? AND h.event IN ('UserPromptSubmit', 'agent-turn-complete')
       AND ${ownThreadOf('h', 'l.harness_session')}
       AND (l.harness_session IS NULL OR h.session_id IS NULL OR h.session_id = l.harness_session)
     ORDER BY h.at DESC, h.spool_name DESC`, taskId);
  for (const r of rows) if (speakerOf(db, r.harness, r)?.who === 'developer') return { at: r.at, agent: r.agent };
  return null;
}

/** Handoffs after which the author is told to stop: nothing more is owed. */
const NOTHING_OWED = new Set(['push', 'pr-merged']);

/**
 * Whether a Callboard prompt asks for a signal back: the author's and the
 * worker's briefings (the work, then submit or done), every handoff but the
 * ones that end with "stop", and a relay. The reviewer's briefing asks only
 * for "ready" in the chat. An approved PR body's answer ends with "stop"
 * too: Callboard publishes it, and the author does nothing.
 */
function owesSignal(db: DB, p: ParticipantRow, s: Speaker): boolean {
  if (s.who !== 'callboard') return false;
  if (s.kind === 'launch') return p.role === 'author' || p.role === 'worker';
  if (s.kind === 'relay') return true;
  const h = one<HandoffRow>(db, 'SELECT * FROM handoffs WHERE id = ?', s.id);
  if (!h || NOTHING_OWED.has(h.kind)) return false;
  const qid = h.kind === 'answer' ? /^answer:Q(\d+)$/.exec(h.trigger_key)?.[1] : undefined;
  if (!qid) return true;
  const qn = one<{ created_at: string; kind: string | null; approved_doc: number | null }>(db, 'SELECT created_at, kind, COALESCE(approved_doc, lapsed_doc) AS approved_doc FROM questions WHERE id = ?', Number(qid));
  if (!qn) return true;
  // A PR body's answer: approved, Callboard publishes it; commented, the author asks again, however many revisions came between.
  if (qn.kind === 'pr-body') return qn.approved_doc === null;
  // An answer that arrives after the session already moved on, with work it sent since asking, finds nothing left to do.
  return !workSince(db, p, qn.created_at);
}

/** Whether a Callboard prompt is an answer that can leave nothing to do: any but a comment on a PR body, after which the author asks again. */
function mayRest(db: DB, s: Speaker): boolean {
  if (s.who !== 'callboard' || s.kind !== 'handoff') return false;
  const h = one<{ kind: string; trigger_key: string }>(db, 'SELECT kind, trigger_key FROM handoffs WHERE id = ?', s.id);
  return h?.kind === 'answer' && !one(db, "SELECT 1 FROM questions WHERE 'answer:Q' || id = ? AND kind = 'pr-body'", h.trigger_key);
}

const journalDone = (j: JournalState): boolean => j.kind !== 'open' && !(j.kind === 'no-entry' && j.unread);

/**
 * Whether nothing is left for the author of a pair task to do, so an answer
 * it got asks for no signal: the review converged and the branch is still at
 * the commit that stands on (a journal close Callboard checked included), the
 * PR is open with its approved text, the journal is closed with the PR's
 * number, and the PR has no conflict or failed check its author is told of
 * (ensureFollowUps). What cannot be read is not at rest.
 */
function atRest(c: Ctx, p: ParticipantRow): boolean {
  const task = q.task(c.db, p.task_id);
  const pr = q.pr(c.db, p.task_id);
  if (!task || p.role !== 'author' || pr?.state !== 'OPEN' || pr.mergeable === 'CONFLICTING' || unapproved(c.db, pr)) return false;
  try {
    const on = taskSnapshot(c, task).prediction;
    return on.next === 'converged' && commitAt(task.repo, `refs/heads/${task.branch}`) === on.commit
      && journalDone(journalState(task.repo, task.base, on.commit, pr.number)) && !failedChecks(c.db, task, pr);
  } catch {
    return false;
  }
}

/**
 * Work the participant sent after `after`: a review round, a submission, or
 * a report. Not a question: one asked later moves nothing forward. A round
 * counts by when it was written, not when Callboard read it, which can be
 * after a question asked meanwhile. Its stamp has whole seconds, so one in
 * the same second as `after` does not count; with no stamp that parses,
 * when Callboard read it stands in.
 */
function workSince(db: DB, p: ParticipantRow, after: string): string | null {
  const afterMs = Date.parse(after);
  for (const r of all<{ n: number; written: string | null; seen_at: string }>(db, 'SELECT n, written, seen_at FROM rounds WHERE task_id = ? AND agent = ? ORDER BY n', p.task_id, p.agent_name)) {
    const written = r.written ? Date.parse(r.written) : NaN;
    if (Number.isFinite(written) ? written >= Math.floor(afterMs / 1000) * 1000 + 1000 : r.seen_at > after) return `round ${r.n}`;
  }
  const found = one<{ what: string }>(db, `
    SELECT 'submission S' || id AS what, created_at AS at FROM submissions WHERE by_participant = ?1 AND created_at > ?2
    UNION ALL SELECT 'report R' || id, at FROM reports WHERE by_participant = ?1 AND at > ?2
    ORDER BY at LIMIT 1`, p.id, after);
  return found?.what ?? null;
}

/**
 * When a prompt reached the session, which a signal answering it comes
 * after. A handoff's delivered record is stamped when typing began. Claude's
 * prompt hook fires when the prompt is submitted. Codex reports a turn's
 * prompts only when the turn ends, after the agent has usually signalled,
 * so its prompt came after the turn before it ended, or after the launch.
 */
function promptStart(db: DB, p: ParticipantRow, launch: LaunchRow, prompt: Prompt): string {
  const s = prompt.speaker;
  if (s.who === 'callboard' && s.kind === 'handoff') {
    const d = one<{ at: string }>(db, 'SELECT at FROM hook_events WHERE spool_name = ?', `delivered-H${s.id}`);
    if (d && d.at < prompt.at) return d.at;
  }
  if (p.harness !== 'codex' || prompt.spool.startsWith('delivered-') || prompt.spool.startsWith('said-')) return prompt.at;
  const own = ownThread(launch);
  const before = one<{ at: string }>(db,
    `SELECT at FROM hook_events WHERE launch_id = ? AND event = 'agent-turn-complete' AND ${own.sql} AND (at < ? OR (at = ? AND spool_name < ?))
     ORDER BY at DESC, spool_name DESC LIMIT 1`,
    launch.id, ...own.args, prompt.at, prompt.at, prompt.spool);
  return before?.at ?? launch.started_at ?? launch.requested_at;
}

/** A signal the participant sent at or after since: a submission, question, report, PR, derivation, or review round. */
function signalled(db: DB, p: ParticipantRow, since: string): string | null {
  const s = signalSince(db, p, since, { carried: true });
  if (s) return s;
  const r = one<{ n: number }>(db, 'SELECT n FROM rounds WHERE task_id = ? AND agent = ? AND seen_at >= ? ORDER BY n LIMIT 1', p.task_id, p.agent_name, since);
  return r ? `round ${r.n}` : null;
}

/** The latest draft the session wrote in its harness's plan folder since a time, from its hook, or null (planDraft in src/cli/talking.ts). */
export function draftSince(db: DB, p: ParticipantRow, since: string): string | null {
  const launch = q.latestLaunch(db, p.id);
  if (!launch) return null;
  return one<{ draft: string | null }>(db, "SELECT json_extract(payload, '$.draft') AS draft FROM hook_events WHERE launch_id = ? AND at >= ? AND json_extract(payload, '$.draft') IS NOT NULL ORDER BY at DESC, spool_name DESC LIMIT 1", launch.id, since)?.draft ?? null;
}

export interface Stop {
  /** The last prompt the session was given: Callboard's or a delegate's. */
  last: Prompt;
  /** The Callboard prompt that asked for the signal not sent yet, or the delegate's message whose turn ended on an error. */
  owed: Prompt;
  /**
   * When it stopped with nothing in flight: when it went idle after the last
   * prompt, or, when later, when its turn began, or when the watcher last
   * saw background work it waited on making progress.
   */
  at: string;
  /** Whether owed is a delegate's message, which asked for no signal, so the turn on it is all that broke off. */
  message?: true;
  /** The error its turn ended on, and the turns in a row that did. */
  error?: TurnError;
  /** The draft it wrote in its harness's plan folder since that prompt, which nobody is told of. */
  draft?: string;
}

/**
 * The Callboard prompt whose signal a session still owes, and who holds the
 * turn; null when it owes none: it sent one since, the turn is another's or
 * has not been seen to begin, or, with nobody on turn, a question of its own
 * waits on the developer.
 */
function owes(c: Ctx, p: ParticipantRow, launch: LaunchRow, prompts: Prompt[]): { owed: Prompt; turn: ReturnType<typeof turnOf> } | null {
  // A relayed message, its outcome, or a refused signal's notice asks for nothing: the obligation is the Callboard prompt before them.
  const owed = prompts.find((x) => x.speaker.who === 'callboard' && !isAside(c.db, x.speaker));
  if (!owed || !owesSignal(c.db, p, owed.speaker) || signalled(c.db, p, promptStart(c.db, p, launch, owed))) return null;
  const turn = turnOf(c, p);
  // Its own turn, which no pass has seen begin: Callboard has not prompted it for that turn yet.
  if (turn.who === 'other' || (turn.who === 'own' && !turn.began)) return null;
  if (turn.who === 'nobody' && awaitsAnswer(c.db, p, renewing(c.db, owed.speaker))) return null;
  return { owed, turn };
}

/** Whether a turn has ended well since a prompt: the prompt's own, or one that went on after an error. Codex reports a prompt and its turn's end in one event. */
function endedWell(db: DB, launch: LaunchRow, prompt: Prompt): boolean {
  const own = ownThread(launch);
  return !!one(db, `SELECT 1 FROM hook_events WHERE launch_id = ? AND event IN ('Stop', 'agent-turn-complete') AND ${own.sql} AND (at > ? OR spool_name = ?)`,
    launch.id, ...own.args, prompt.at, prompt.spool);
}

/**
 * What a session whose turn broke off has left to do: the signal it owes, or
 * a delegate's message, the last work it was given, with no signal and no
 * turn that ended well since. A message is work whoever has the turn, but
 * asks for no signal (asked): an answer in the chat settles it.
 */
function unfinished(c: Ctx, p: ParticipantRow, launch: LaunchRow, prompts: Prompt[]): { owed: Prompt; turn: ReturnType<typeof turnOf>; asked: boolean } | null {
  const due = owes(c, p, launch, prompts);
  if (due) return { ...due, asked: true };
  // Callboard's own asides, a prompt to go on among them, change nothing about who gave the work.
  const last = prompts.find((x) => !isAside(c.db, x.speaker));
  if (last?.speaker.who !== 'delegate' || endedWell(c.db, launch, last) || signalled(c.db, p, promptStart(c.db, p, launch, last))) return null;
  return { owed: last, turn: turnOf(c, p), asked: false };
}

/** Whether a task's session whose turn broke off has work to go on with. With none, going on could have an author change what is under review. */
export function leftUndone(c: Ctx, p: ParticipantRow): boolean {
  const launch = q.latestLaunch(c.db, p.id);
  return !!launch && unfinished(c, p, launch, promptsOf(c.db, p)) !== null;
}

/**
 * A launched session that stopped on its turn without a signal: idle after
 * the last prompt, which Callboard or a delegate gave it, with no signal
 * since the Callboard prompt that asked for one. Only on its own turn, or
 * when nobody holds the turn: not while another session of the task does,
 * nor, with nobody on turn, while a question of its own waits on the
 * developer, whenever it asked: before a relaunch too.
 * Not while background work it waits on runs (a command, or a subagent or
 * task in its harness that still makes progress), and not when the
 * developer typed into it last, or holds it: the developer is there. A
 * Codex turn its provider ended with an error is a stop too, though Codex
 * runs no notify for it: the watcher reads it from the rollout. Nor after an
 * answer that left nothing to do (atRest), which a comment on a PR body never does.
 * A turn on a delegate's message that ended on an error is a stop whoever has the
 * turn (unfinished).
 */
export function unsignalledStop(c: Ctx, p: ParticipantRow, procs: () => Procs): Stop | null {
  if (p.status !== 'running' || !p.adapter_ref || p.state !== 'idle') return null;
  const launch = q.latestLaunch(c.db, p.id);
  if (!launch || launch.status !== 'confirmed') return null;
  const prompts = promptsOf(c.db, p);
  const last = prompts[0];
  if (!last || last.speaker.who === 'developer') return null;
  if (typedHold(c.db, p) && !holdCausedBy(c.db, p)) return null;
  const due = unfinished(c, p, launch, prompts);
  if (!due) return null;
  const { owed, turn } = due;
  const rests = !due.asked || (mayRest(c.db, owed.speaker) && atRest(c, p));
  const ev = eventState(c.db, p);
  if (ev.state !== 'idle') return null;
  // When it went idle: the first event after the last prompt that says so (Claude's later idle_prompt notification does not move it).
  // A message from another Claude session is no speaker, so it moves neither who spoke last nor what is owed, but the session worked on it.
  const peer = one<{ at: string | null }>(c.db, "SELECT MAX(at) AS at FROM hook_events WHERE launch_id = ? AND at > ? AND json_extract(payload, '$.peer') IS NOT NULL", launch.id, last.at)?.at;
  const after = all<{ event: string; at: string; payload: string }>(c.db,
    `SELECT event, at, payload FROM hook_events WHERE launch_id = ? AND ${ownThread(launch).sql} AND at >= ? ORDER BY at, spool_name`, launch.id, ...ownThread(launch).args, peer ?? last.at);
  const stop = after.find((r) => stateOfEvent(p.harness, r.event, r.payload) === 'idle');
  // A turn its provider ended with an error did not finish what was asked, whatever is left to do.
  if (!stop || (rests && stop.event !== TURN_FAILED)) return null;
  // Waiting on its own background work: not stopped, unless that work has made no progress past idle-after.
  const bg = idleBackground(procs, p);
  if (bg && !bg.stale) return null;
  // Work that just ended: the harness is about to give the agent its result, so the wait counts from then.
  // Nor does a stop on its own turn count from before that turn began.
  const at = [stop.at, p.background_live_at, turn.who === 'own' ? turn.began : null].filter((x): x is string => !!x).sort().at(-1)!;
  const error = stop.event === TURN_FAILED ? turnError(c.db, p, launch) : null;
  const draft = draftSince(c.db, p, promptStart(c.db, p, launch, owed));
  return { last, owed, at, ...(due.asked ? {} : { message: true as const }), ...(error ? { error } : {}), ...(draft ? { draft } : {}) };
}

/**
 * Who holds the task's turn, seen from one session: another, which one idle
 * meanwhile waits on, as a resumed author does on the reviewer's turn,
 * whatever prompt it ended its turn on; itself, and since when (turnBegan);
 * or nobody (converged, or held for the developer), when the session's own
 * prompt decides. An unreadable thread hides nothing: nobody.
 */
function turnOf(c: Ctx, p: ParticipantRow): { who: 'other' | 'nobody' } | { who: 'own'; began: string | null } {
  const task = q.task(c.db, p.task_id);
  try {
    const pr = task && taskSnapshot(c, task).prediction;
    if (!pr || !isTurn(pr) || !pr.target) return { who: 'nobody' };
    return pr.target.participantId === p.id ? { who: 'own', began: turnBegan(c.db, p.task_id, pr) } : { who: 'other' };
  } catch {
    return { who: 'nobody' };
  }
}

/** The question whose PR text a Callboard prompt has the author renew, which waits on that author and not on the developer; null for any other prompt. */
function renewing(db: DB, s: Speaker): number | null {
  if (s.who !== 'callboard' || s.kind !== 'handoff') return null;
  const h = one<{ trigger_key: string }>(db, 'SELECT trigger_key FROM handoffs WHERE id = ?', s.id);
  return h ? renewedQuestion(h.trigger_key) : null;
}

/** Whether a question the session asked is still open, or waits for another than the session itself (the advisor's points are its own to answer), or answered through Callboard with the answer not yet delivered to it; but: one whose text the session is asked to renew. */
function awaitsAnswer(db: DB, p: ParticipantRow, but: number | null): boolean {
  return !!one(db, `SELECT 1 FROM questions x WHERE x.raised_by = ? AND x.task_id = ? AND x.id IS NOT ? AND (x.status = 'open' OR (x.status = 'waiting' AND x.advice IS NOT 'author')
    OR (x.status = 'answered' AND x.answered_via = 'callboard' AND NOT EXISTS
      (SELECT 1 FROM handoffs h WHERE h.task_id = x.task_id AND h.trigger_key = 'answer:Q' || x.id AND h.status IN ('sent', 'cancelled'))))`, p.id, p.task_id, but);
}

/** Whether a Callboard prompt is a message between tasks, its outcome, or a refused signal's notice (ASIDE_KINDS), which owes no signal. */
function isAside(db: DB, s: Speaker): boolean {
  if (s.who !== 'callboard' || s.kind !== 'handoff') return false;
  const h = one<{ kind: string }>(db, 'SELECT kind FROM handoffs WHERE id = ?', s.id);
  return !!h && ASIDE_KINDS.has(h.kind);
}

/** Minutes an unsignalled stop waits before attention lists it. */
export const STOPPED_SETTING = 'stopped_after_min';
export function stoppedAfterMinutes(db: DB): number {
  return Number(getSetting(db, STOPPED_SETTING, '2'));
}

/** A prompt in words, for the developer: "its briefing", "handoff H12 (findings)", "claude-lead's message M3". */
export function describePrompt(db: DB, s: Speaker): string {
  if (s.who === 'developer') return 'your typing';
  if (s.who === 'delegate') return `${s.agent}'s message M${s.say} (callboard say)`;
  if (s.kind === 'launch') return "Callboard's briefing";
  if (s.kind === 'relay') return "Callboard's prompt you relayed";
  const h = one<HandoffRow>(db, 'SELECT * FROM handoffs WHERE id = ?', s.id);
  return `Callboard's prompt H${s.id}${h ? ` (${h.kind})` : ''}`;
}

// ---------------------------------------------------------------- callboard say

/** Most text a delegate may say in one message. */
export const SAY_LIMIT = 16 * 1024;

/**
 * Why a delegate's text cannot be said as it is, or null. The text must not
 * pass for Callboard's (a [callboard …] start, or a Callboard marker
 * anywhere, which the prompt hook would read as Callboard's), nor start
 * with another agent's tag.
 */
export function sayRefusal(text: string, agent: string): string | null {
  const t = text.trim();
  const marked = markerRefusal(t, 'Callboard starts it with your tag instead');
  if (marked) return marked;
  const tag = /^\[([^\]\n]{1,64})\]/.exec(t);
  if (tag && tag[1] !== agent) return `the text starts with [${tag[1]}], another agent's tag; Callboard starts it with yours, [${agent}]`;
  return null;
}

/**
 * Why text cannot be typed into a session as part of a message, or null: it
 * is empty, too large, or would pass for Callboard's own prompt (a
 * [callboard start, or a Callboard marker anywhere), which the session's
 * prompt hook would read as Callboard's. `instead`: what Callboard does in
 * place of the [callboard start. say uses it, and so does a message between
 * tasks (src/message.ts).
 */
export function markerRefusal(text: string, instead: string): string | null {
  const t = text.trim();
  if (!t) return 'there is no text to say';
  if (Buffer.byteLength(t) > SAY_LIMIT) return `the text is larger than ${SAY_LIMIT / 1024} KiB`;
  if (/^\[callboard/i.test(t)) return `the text starts with [callboard, which marks a message from Callboard itself; ${instead}`;
  if (extractNonces(t).length) return `the text holds ${extractNonces(t)[0]}, a Callboard marker; leave it out`;
  return null;
}

/** What the session receives: the delegate's tag, the text, where a task's session sends its work and questions, and the marker line. */
export function sayText(agent: string, text: string, id: number, role?: ParticipantRow['role']): string {
  const body = text.trim().replace(new RegExp(`^\\[${agent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\s*`), '');
  return `[${agent}] ${body}\n\n${sayTail(role as PartCtx['role'] | undefined)}${sayNonce(id)}`;
}

/**
 * Types a delegate's message into a session, as callboard say. The caller
 * holds the tick lock, so no pass types into the session meanwhile. The
 * session must be idle at an empty input box, and not held by the
 * developer's typing. The message holds delivery to the session, as typing
 * does, and the hold is the delegate's to release. unsure: tmux stopped
 * answering part way, so the text may or may not have arrived; it is kept
 * and held as typed, since saying it again could type it twice.
 */
export function say(c: Ctx, p: ParticipantRow, agent: string, text: string): { id: number; at: string; unsure?: boolean } | { refuse: string } {
  const bad = sayRefusal(text, agent);
  if (bad) return { refuse: bad };
  const task = q.task(c.db, p.task_id);
  if (!task || task.closed_at) return { refuse: `${p.task_id} is closed` };
  if (p.status !== 'running' || !p.adapter_ref) return { refuse: `${p.agent_name} is ${p.status}, not a running session Callboard launched` };
  const launch = q.latestLaunch(c.db, p.id);
  if (!p.verified || !launch || launch.status !== 'confirmed' || launch.adapter_ref !== p.adapter_ref) return { refuse: `${p.agent_name} has no confirmed launch` };
  const held = typedHold(c.db, p);
  if (held && holdCausedBy(c.db, p) !== agent) {
    return { refuse: `the developer typed into ${p.agent_name} at ${held.at} and has not released it, so it is theirs: Callboard will not type into it, and neither will say` };
  }
  const ev = eventState(c.db, p);
  if (ev.state !== 'idle') return { refuse: `${p.agent_name} is ${ev.state === 'unknown' ? 'in an unknown state' : ev.state}; say it once the session is idle` };
  const ref = p.adapter_ref;
  const settled = unlessStuck(() => c.adapter.settledIdle(ref), null);
  if (!settled) return { refuse: `${NOT_ANSWERING}; nothing was typed` };
  if (!settled.info || settled.info.tag !== p.adapter_tag || settled.info.launchId !== launch.id) return { refuse: `${p.agent_name}'s session ${p.adapter_ref} was replaced or is gone` };
  if (!settled.idle) return { refuse: `${p.agent_name}: ${settled.why}; say it once the session is idle with an empty input box` };

  const at = now();
  const id = run(c.db, 'INSERT INTO says (participant_id, launch_id, agent, text, at) VALUES (?, ?, ?, ?, ?)', p.id, launch.id, agent, text.trim(), at).lastId;
  const res = c.adapter.deliver(p.adapter_ref, sayText(agent, text, id, p.role));
  if (!res.accepted && !res.unsure) {
    run(c.db, 'DELETE FROM says WHERE id = ?', id);
    return { refuse: `tmux did not take the text: ${res.detail}` };
  }
  const hook = `said-M${id}`;
  tx(c.db, () => {
    // Claimed only once tmux took the text, as of when typing began: a failed attempt claims nothing,
    // so typing the developer does afterwards stays the developer's.
    claimTyping(c.db, p, agent, at);
    // Stamped when typing began, as a handoff's delivered record is: the session's prompt hook and Stop come after it.
    run(c.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'callboard', 'said', NULL, ?)",
      hook, at, launch.id, p.id, JSON.stringify({ nonces: [sayNonce(id)] }));
    // The hold a delegate's typing causes, which its claim makes the delegate's.
    const since = held ? (p.hold_since ?? p.typed_at) : at;
    run(c.db, "UPDATE participants SET typed_at = ?, typed_hook = ?, hold_since = ?, state = 'working', state_at = ? WHERE id = ?", at, hook, since, at, p.id);
    logEvent(c.db, 'said', `${agent} said to ${p.agent_name} (${p.id}) M${id}: "${excerpt(text)}"${res.unsure ? ', but tmux stopped answering part way, so it may not have arrived' : ''}; delivery held until: callboard release ${p.id} --as ${agent}`, { task: p.task_id, participant: p.id });
  });
  return { id, at, ...(res.unsure ? { unsure: true } : {}) };
}

export function excerpt(text: string, n = 80): string {
  const flat = text.trim().replace(/\s+/g, ' ');
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
}

/**
 * Evidence that the session submitted message M<id>: its prompt hook
 * reported the marker (in the spool, or already ingested). Records the
 * receipt and returns it, or null.
 */
export function sayReceipt(db: DB, id: number): string | null {
  const s = one<{ launch_id: number; received_at: string | null; receipt: string | null }>(db, 'SELECT launch_id, received_at, receipt FROM says WHERE id = ?', id);
  if (!s) return null;
  if (s.received_at) return s.receipt;
  const nonce = sayNonce(id);
  const has = (pl: { nonces?: unknown }) => Array.isArray(pl.nonces) && pl.nonces.includes(nonce);
  let found: string | null = null;
  for (const r of all<{ event: string; payload: string }>(db, "SELECT event, payload FROM hook_events WHERE launch_id = ? AND event != 'said'", s.launch_id)) {
    if (has(JSON.parse(r.payload) as { nonces?: unknown })) found = `the harness reported a prompt carrying ${nonce} (${r.event})`;
  }
  if (!found) {
    for (const e of readSpool()) {
      if (e.data['kind'] === 'hook' && String(e.data['launch']) === String(s.launch_id) && has(e.data)) found = `the harness reported a prompt carrying ${nonce} (${String(e.data['event'])})`;
    }
  }
  if (found) run(db, 'UPDATE says SET received_at = ?, receipt = ? WHERE id = ?', now(), found, id);
  return found;
}

/**
 * Waits up to waitMs for the session to report message M<id>. Without
 * that, the screen tells whether the text was left in the input box.
 */
export function awaitSay(c: Ctx, p: ParticipantRow, id: number, waitMs: number): { ok: true; receipt: string } | { ok: false; why: string } {
  const end = nowMs() + waitMs;
  for (;;) {
    const r = sayReceipt(c.db, id);
    if (r) return { ok: true, receipt: r };
    if (nowMs() >= end) break;
    sleepSync(250);
  }
  const info = p.adapter_ref ? unlessStuck(() => c.adapter.inspect(p.adapter_ref!), null) : null;
  const draft = info ? composerDraft(info.rawScreen) : null;
  return draft
    ? { ok: false, why: `the text is still in ${p.agent_name}'s input box ("${excerpt(draft, 40)}"): it was not submitted` }
    : { ok: false, why: `${p.agent_name} has not reported the message after ${Math.round(waitMs / 1000)}s` };
}
