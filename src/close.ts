// callboard close: the developer says a task is done (or abandoned). Callboard
// records the outcome, ends the sessions it launched for the task by typing
// /exit the way it delivers a prompt, and removes the worktrees it created
// when that loses nothing. External sessions are never touched.
import { execFileSync } from './spawn.ts';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs, sleepSync } from './clock.ts';
import { readSpool } from './spool.ts';
import { pollAgain } from './prwatch.ts';
import { draftsLeft } from './publishing/publish.ts';
import { measuredFrom, mergedAway } from './stackwork.ts';
import { type LaunchRow, type ParticipantRow, type QuestionRow, type TaskRow, all, one, q, run } from './store.ts';
import { closesWithNoPr } from './core/document.ts';
import { CLOSED_UNSENT, deliverable, holdReopened, isSolo, noPrStale, taskSnapshot, typedHold, type Ctx, type TaskSnapshot } from './engine.ts';
import type { Prediction } from './core/predict.ts';
import { repoRoot } from './launch.ts';
import { ackedAt, answerCommand, blockedByQuestion, endingAck, endingBehindQuestion, endingOf, endingText, questionRef } from './view.ts';
import { NOT_ANSWERING, TmuxTimeout, composerDraft, unlessStuck } from './adapters/tmux.ts';
import { EXIT_CONFIRM_KEY, exitConfirmation, pathSlug } from './adapters/harness.ts';
import { diskUsage } from './resources.ts';
import { fmt } from './gate.ts';
import { removeTracked } from './docs.ts';
import { briefingFile, previousReportFile } from './paths.ts';
import { isScratchPath } from './lanes.ts';
import { branchHasCommits } from './followup.ts';
import { releaseCommand } from './delegate.ts';
import { ADVISOR_LIFECYCLE, adviceToCome, briefingsOnClose } from './advisor.ts';
import { WRITER_LIFECYCLE } from './writer.ts';
import { parkState, parkTimeout } from './park.ts';
import { type LeftRunning, leftRunning, stopLeftRunning, stoppedText } from './background.ts';
import { pausePoint } from './faults.ts';

export const CLOSE_GRACE_SETTING = 'close_grace_s';

export function closeGrace(db: DB): number {
  return Number(getSetting(db, CLOSE_GRACE_SETTING, '15'));
}

export interface CloseOpts {
  abandon?: boolean;
  reason?: string;
  force?: boolean;
  /**
   * The watcher's close, as of a task whose PR merged or a scheduled run: it
   * records the close only
   * once every session it ends took /exit. A session no longer ready for
   * /exit when its turn comes (it turned busy after the readiness check)
   * stops the close, which leaves the task open for a later pass, and the
   * session running, with nothing left over.
   */
  waitReady?: boolean;
  /**
   * Only these participants' shutdowns: the watcher finishing a close that
   * left them running. Every other participant, and its worktree, was dealt
   * with by the close that left them, and is not looked at again.
   */
  only?: string[];
}

/** A participant Callboard launched, with the session its latest launch names. */
interface Launched {
  p: ParticipantRow;
  launch: LaunchRow;
}

function launchedParticipants(db: DB, task: TaskRow): Launched[] {
  const out: Launched[] = [];
  for (const p of q.participantsOf(db, task.id)) {
    if (p.status === 'external') continue;
    const launch = q.latestLaunch(db, p.id);
    if (launch) out.push({ p, launch });
  }
  return out;
}

/**
 * What the session named by a launch is now: gone, someone else's, exited,
 * live, or unknown, when tmux could not be asked: gone only when tmux
 * confirms there is no such session (absent).
 */
function sessionState(c: Ctx, launch: LaunchRow): 'gone' | 'foreign' | 'dead' | 'live' | 'unknown' {
  if (!launch.adapter_ref) return 'gone';
  const info = unlessStuck(() => c.adapter.status(launch.adapter_ref), 'unknown' as const);
  if (info === 'unknown') return info;
  if (!info) return c.adapter.absent(launch.adapter_ref) ? 'gone' : 'unknown';
  if (info.launchId !== launch.id) return 'foreign';
  return info.alive ? 'live' : 'dead';
}

/**
 * Every reason the close cannot go ahead. Nothing has changed when this
 * returns a refusal. A closed task can be closed again, to finish shutting
 * down what an earlier close left running; its outcome is not re-recorded.
 */
export function closeRefusals(c: Ctx, task: TaskRow, o: CloseOpts): string[] {
  const out: string[] = [];
  if (q.initiative(c.db, task.initiative_id)?.lifecycle === ADVISOR_LIFECYCLE) {
    return [`${task.id} holds a workspace's advisor, which is never closed; to end its session and start a fresh one: callboard advisor restart`];
  }
  if (q.initiative(c.db, task.initiative_id)?.lifecycle === WRITER_LIFECYCLE) {
    return [`${task.id} holds a workspace's writer, which is never closed; to end its session: callboard writer restart, and to stop it: callboard pref set --workspace <workspace> writer off`];
  }
  if (!task.closed_at) {
    let snap: TaskSnapshot | null = null;
    try {
      snap = taskSnapshot(c, task);
    } catch (e) {
      // Without a readable thread, only an abandon can close the task.
      if (!o.abandon) out.push(`${task.id}: cannot read its thread (${(e as Error).message.split('\n')[0]}); to close it anyway: callboard close ${task.id} --abandon --reason "<text>"`);
    }
    const end = snap ? endingOf(c.db, snap.prediction) : null;
    if (o.abandon) {
      if (!o.reason?.trim()) out.push(`${task.id}: --abandon needs --reason "<text>"`);
      if (end) out.push(`${task.id} ${endingText(end)}; close it without --abandon`);
    } else if (snap && !end) {
      out.push(`${blockedByQuestion(c.db, task.id, snap) ?? `${task.id} has not ${isSolo(c.db, task.id) ? 'finished' : 'converged'}`}; to close it anyway: callboard close ${task.id} --abandon --reason "<text>"`);
    }
  }
  if (o.force) return out;
  for (const { l, why } of notReadyToExit(c, task, { automatic: !!o.waitReady })) {
    if (o.only && !o.only.includes(l.p.id)) continue;
    out.push(`${l.p.id} (${l.launch.adapter_ref}) is not ready to exit: ${why}. Callboard types /exit only into a session it would deliver to. ` +
      `Finish in ${c.adapter.attachCommand(l.launch.adapter_ref)} and close again, or pass --force to kill the session.`);
  }
  return out;
}

/**
 * The task's live sessions that a close would not type /exit into, each with
 * why: the ones that refuse a close without --force. With `settle: false`,
 * by the checks that do not wait for a screen to settle (deliverable).
 * With `automatic`, for a close the watcher makes: it types /exit into a
 * launch once, so a session that had its /exit holds nothing up, whatever
 * its screen shows; the close leaves it running (exitGiven).
 */
function notReadyToExit(c: Ctx, task: TaskRow, o: { settle?: boolean; automatic: boolean }): { l: Launched; why: string }[] {
  const out: { l: Launched; why: string }[] = [];
  for (const l of launchedParticipants(c.db, task)) {
    if (sessionState(c, l.launch) !== 'live' || (o.automatic && exitGiven(c.db, l))) continue;
    const d = deliverable(c, l.p, { settle: o.settle });
    if (!d.ok) out.push({ l, why: d.why });
  }
  return out;
}

/** One thing a close the watcher makes waits on, and the command that ends the wait, when one does. */
export interface CloseWait {
  what: string;
  command: string | null;
  /** An open question, which refuses the developer's own close too. */
  question?: true;
}

/** The open questions that stand between a task and its ending, as waits on the developer's answers. */
function questionWaits(db: DB, questions: QuestionRow[]): CloseWait[] {
  return questions.map((x) => ({ what: `your answer to ${questionRef(db, x)}`, command: answerCommand(x), question: true }));
}

/**
 * What the watcher's close of a task whose PR merged still waits on, in the
 * order the developer meets them: its ending acknowledged (callboard ack),
 * no park under way, and each session ready to take /exit, by the checks that do not sleep. Empty when nothing waits, and the
 * watcher closes it (closeMerged). Null for a task the watcher does not
 * close: one closed already, outside an active initiative, whose PR has not
 * merged, a scheduled run (its schedule closes it), or one in an initiative
 * with delivery off, or reopened since the merge (`off` says so: its close
 * is the developer's, and `questions` what would refuse it).
 */
export function mergedCloseWaits(c: Ctx, task: TaskRow): CloseWait[] | { off: string; questions: CloseWait[] } | null {
  const ini = q.initiative(c.db, task.initiative_id);
  if (task.closed_at || ini?.lifecycle !== 'active' || q.pr(c.db, task.id)?.state !== 'MERGED' || mergedAway(c.db, task, q.pr(c.db, task.id))) return null;
  if (one(c.db, 'SELECT 1 FROM schedule_runs WHERE task_id = ?', task.id)) return null;
  const off = !ini.delivery ? `Delivery is off in ${ini.id}, so Callboard leaves its close to you`
    : reopenedSinceMerge(c.db, task) ? `You reopened ${task.id} after its PR merged, so Callboard leaves its close to you` : null;
  const waits: CloseWait[] = [];
  let snap: TaskSnapshot;
  try {
    snap = taskSnapshot(c, task);
  } catch (e) {
    if (off) return { off, questions: [] };
    return [{ what: `a thread Callboard can read (${(e as Error).message.split('\n')[0]})`, command: null }];
  }
  const held = endingBehindQuestion(c.db, task.id, snap);
  if (off) return { off, questions: questionWaits(c.db, held?.questions ?? []) };
  if (held) waits.push(...questionWaits(c.db, held.questions));
  const end = held?.end ?? endingOf(c.db, snap.prediction);
  if (!end) {
    waits.push({ what: isSolo(c.db, task.id) ? 'its worker to signal done' : 'its review to converge', command: null });
  } else if (!endingAck(c.db, task.id, end)) {
    waits.push(end.kind === 'converged'
      ? { what: `your acknowledgment of round ${end.round.n}`, command: `callboard ack ${task.id}` }
      : { what: `your acknowledgment of report R${end.report.id}`, command: `callboard ack ${task.id}` });
  }
  if (parkState(task)?.kind === 'parking') waits.push({ what: 'its park, which is collecting the sessions\' notes', command: null });
  // Without waiting for a screen to settle: attention and every pass read this. closeTask settles each session before it types /exit.
  // What the advisor is about to say of the change goes with its session: a few minutes for it, and no longer.
  const coming = adviceToCome(c.db, task.id);
  if (coming) waits.push({ what: coming, command: `callboard briefing skip ${task.id}` });
  for (const { l, why } of notReadyToExit(c, task, { settle: false, automatic: true })) waits.push({ what: `${l.p.id} (${l.p.agent_name}) to be ready for /exit: ${why}`, command: null });
  return waits;
}

/** Whether the developer reopened the task since its PR merged, which the watcher's close must not undo. As times, not text: GitHub gives whole seconds, and 12:00:00.999Z sorts before 12:00:00Z. */
function reopenedSinceMerge(db: DB, task: TaskRow): boolean {
  const pr = q.pr(db, task.id);
  return !!one(db, "SELECT 1 FROM events WHERE task_id = ? AND kind = 'reopen' AND julianday(at) >= julianday(?)", task.id, pr?.merged_at ?? pr?.state_at ?? '');
}

/**
 * Closes each task whose PR merged once nothing waits on its close
 * (mergedCloseWaits), as callboard close would: its sessions end with
 * /exit, and its worktrees go when that loses nothing. Run by the watcher.
 */
export function closeMerged(c: Ctx): void {
  const tasks = all<TaskRow>(c.db,
    `SELECT t.* FROM tasks t JOIN prs p ON p.task_id = t.id JOIN initiatives i ON i.id = t.initiative_id
     WHERE t.closed_at IS NULL AND i.lifecycle = 'active' AND p.state = 'MERGED' ORDER BY t.id`);
  for (const task of tasks) {
    const waits = mergedCloseWaits(c, task);
    if (!Array.isArray(waits) || waits.length) continue;
    const pr = q.pr(c.db, task.id)!;
    let res: CloseResult;
    try {
      res = closeTask(c, task, { reason: `closed by Callboard: PR #${pr.number} merged, and nothing else waited on the close`, waitReady: true });
    } catch (e) {
      // closeTask logged close-failed; the other merged tasks still close.
      c.out(`${task.id}: the close after PR #${pr.number} merged failed: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    // A session that turned busy since: tried again on the next pass, and the [merged] item says what it waits on.
    if (res.refused.length) {
      c.out(`${task.id}: the close after PR #${pr.number} merged waits: ${res.refused.join('; ')}`);
      continue;
    }
    c.out(`${task.id}: closed; PR #${pr.number} merged${res.leftRunning.length ? `; ${res.leftRunning.length} session(s) left running` : ''}`);
  }
}

/** The close reason of a task closed by "close it", the answer to Callboard's decision on a branch with no commits. */
export const answeredCloseReason = (t: TaskRow): string => `no PR: ${t.branch} has no commits beyond ${t.base}`;

/**
 * An open task the developer answered "close it" about, which could not be
 * closed then, or null. `waits`: what the close waits on; `ready`: its live
 * sessions that wait for nothing by the checks that do not sleep, but for one
 * that had its /exit, which the close leaves running; `soon`:
 * nothing is needed from the developer yet, since only sessions finishing
 * their turn hold it, for no longer than a park gives them. `overtaken`: why
 * the answer closes nothing for now, because the author has gone on: it
 * submitted again (`review`), and what that review comes to is put to the
 * developer, or it committed and has not submitted. A reopen since the answer, a later
 * convergence, commits, or a PR ends it.
 */
export function answeredClose(c: Ctx, task: TaskRow, given?: TaskSnapshot): { qn: QuestionRow } & ({ overtaken: string; review: boolean } | { waits: CloseWait[]; ready: ParticipantRow[]; soon: boolean }) | null {
  if (task.closed_at || q.initiative(c.db, task.initiative_id)?.lifecycle !== 'active') return null;
  const qn = one<QuestionRow>(c.db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'no-pr' ORDER BY id DESC LIMIT 1", task.id);
  if (qn?.status !== 'answered' || qn.answered_via !== 'callboard' || !closesWithNoPr(qn.answer ?? '')) return null;
  if (one(c.db, "SELECT 1 FROM events WHERE task_id = ? AND kind = 'reopen' AND at >= ?", task.id, qn.answered_at!)) return null;
  const snap = given ?? taskSnapshot(c, task);
  const stale = noPrStale(c.db, task, qn, snap.converged);
  if (stale) return snap.converged || q.pr(c.db, task.id) ? null : { qn, overtaken: stale, review: true };
  // The converged commit is empty, but the branch may have moved since: closing would drop work nobody has seen.
  if (branchHasCommits(task.repo, measuredFrom(c.db, task, task.branch), task.branch)) return { qn, overtaken: `${task.branch} has commits beyond ${task.base} now, not submitted for review`, review: false };
  const questions = questionWaits(c.db, endingBehindQuestion(c.db, task.id, snap)?.questions ?? []);
  const busy = notReadyToExit(c, task, { settle: false, automatic: true });
  const waits = [...questions, ...busy.map(({ l, why }) => ({
    what: `${l.p.agent_name} to be ready for /exit: ${why}`, command: typedHold(c.db, l.p) ? releaseCommand(c.db, l.p) : null,
  }))];
  const ready = launchedParticipants(c.db, task).filter((l) => l.p.status !== 'ended' && !busy.some((b) => b.l.p.id === l.p.id) && !exitGiven(c.db, l) && sessionState(c, l.launch) === 'live').map((l) => l.p);
  return { qn, waits, ready, soon: !questions.length && busy.every(({ l }) => finishing(c.db, l.p, qn.answered_at!)) && nowMs() - Date.parse(qn.answered_at!) <= parkTimeout(c.db) * 1000 };
}

/**
 * Closes each task the developer answered "close it" about once nothing
 * blocks it. The answer is their explicit step, as callboard close is, so it
 * goes with delivery off too. Run by the watcher.
 */
export function closeAnswered(c: Ctx): void {
  const tasks = all<TaskRow>(c.db,
    `SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.closed_at IS NULL AND i.lifecycle = 'active'
       AND EXISTS (SELECT 1 FROM questions x WHERE x.task_id = t.id AND x.kind = 'no-pr' AND x.status = 'answered') ORDER BY t.id`);
  for (const task of tasks) {
    if (closeInProgress(c.db, task)) continue; // The answer's own close, or another.
    try {
      const a = answeredClose(c, task);
      if (!a || 'overtaken' in a || a.waits.length) continue;
      const res = closeTask(c, task, { reason: answeredCloseReason(task), waitReady: true });
      c.out(res.refused.length ? `${task.id}: the close you asked for in Q${a.qn.id} waits: ${res.refused.join('; ')}` : `${task.id}: closed, as you answered Q${a.qn.id}`);
    } catch (e) {
      // The other tasks still close.
      c.out(`${task.id}: the close asked for in its answered question failed: ${(e as Error).message.split('\n')[0]}`);
    }
  }
}

/**
 * Whether a close typed /exit into this launch's session since the task was
 * last reopened. The watcher types it once: a session that took it and
 * stayed is the developer's to end.
 */
export function exitTyped(db: DB, p: ParticipantRow, launchId: number): boolean {
  return !!one(db, `SELECT 1 FROM events WHERE participant_id = ? AND kind = 'exit-typed' AND detail LIKE ?
    AND id > COALESCE((SELECT MAX(id) FROM events WHERE task_id = ? AND kind = 'reopen'), 0)`, p.id, `L${launchId} %`, p.task_id);
}

/** Whether the watcher leaves this live session to a later exit, or to the developer: it had its one /exit, and the developer has not typed into it since. */
function exitGiven(db: DB, l: Launched): boolean {
  return exitTyped(db, l.p, l.launch.id) && !typedHold(db, l.p);
}

/**
 * Finishes each close that left sessions running. First, a live session no
 * close has typed /exit into (it was working when its turn came, as one
 * asked for a park's note is) takes it once it is ready, by the checks any
 * close makes, so never while it works or the developer has typed into it.
 * Then, once a session has exited or is gone and none still runs or is
 * unknown (tmux could not be asked): as callboard close on the closed
 * task would, for those sessions only, it kills each dead tmux session and
 * removes each of their worktrees whose removal loses nothing. A close
 * still under way, a live session that took /exit and stayed (which only
 * the developer ends, or --force), and a session that carries another
 * launch are left alone. Run by the watcher.
 */
export function finishLeftCloses(c: Ctx): void {
  const tasks = all<TaskRow>(c.db,
    `SELECT t.* FROM tasks t WHERE t.closed_at IS NOT NULL
       AND EXISTS (SELECT 1 FROM participants p WHERE p.task_id = t.id AND p.status NOT IN ('ended', 'external'))
     ORDER BY t.closed_at, t.id`);
  for (const task of tasks) {
    if (closeInProgress(c.db, task)) continue;
    for (const l of launchedParticipants(c.db, task)) {
      if (l.p.status === 'ended' || sessionState(c, l.launch) !== 'live' || exitTyped(c.db, l.p, l.launch.id) || !deliverable(c, l.p, { settle: false }).ok) continue;
      try {
        const res = closeTask(c, task, { only: [l.p.id], waitReady: true });
        if (!res.refused.length && !res.leftRunning.length) c.out(`${task.id}: ended ${l.p.id} (${l.p.agent_name}), which its close had left running`);
      } catch (e) {
        c.out(`${task.id}: ending ${l.p.id} failed: ${(e as Error).message.split('\n')[0]}`);
      }
    }
    const left = launchedParticipants(c.db, task).filter((l) => l.p.status !== 'ended');
    const states = left.map((l) => sessionState(c, l.launch));
    // A session tmux could not be asked about may still run: nothing is finished until tmux says.
    if (!states.some((s) => s === 'dead' || s === 'gone') || states.includes('live') || states.includes('unknown')) continue;
    let res: CloseResult;
    try {
      res = closeTask(c, task, { only: left.map((l) => l.p.id) });
    } catch (e) {
      // closeTask logged close-failed; the other tasks' closes still finish.
      c.out(`${task.id}: finishing its close failed: ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    if (res.refused.length) continue;
    c.out(`${task.id}: finished its close, now that the session(s) it left have exited${res.leftRunning.length ? `; ${res.leftRunning.length} still not ended` : ''}`);
  }
}

/** A SessionEnd hook event for this launch at or after `since`, ingested or still in the spool. */
function sessionEndAt(db: DB, launchId: number, since: string): string | null {
  const row = one<{ at: string }>(db, "SELECT at FROM hook_events WHERE launch_id = ? AND event = 'SessionEnd' AND at >= ? ORDER BY at LIMIT 1", launchId, since);
  if (row) return row.at;
  // Read only: the watcher, if one runs, ingests and removes these.
  for (const { data } of readSpool()) {
    if (data['kind'] === 'hook' && data['event'] === 'SessionEnd' && Number(data['launch']) === launchId && String(data['at'] ?? '') >= since) {
      return String(data['at']);
    }
  }
  return null;
}

export interface SessionOutcome {
  participant: string;
  ended: boolean;
  line: string;
  /** Under waitReady: why the session was not ready for /exit, which it was not sent. */
  notReady?: string;
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

/**
 * How long close keeps reading a dead pane for its exit status. tmux marks a
 * pane dead as soon as it reads the end of the pane's terminal, which the
 * harness closes as it exits, and records the status only once it reaps the
 * process. A busy machine can put close's first look between the two.
 */
export const EXIT_STATUS_WAIT_MS = 2000;

/** How a session ended, once tmux no longer shows it live: no session left, another launch under its name, or a dead pane. */
type SessionEnd = 'gone' | 'replaced' | 'dead';

function endOf(info: { launchId: number | null } | null, launchId: number): SessionEnd {
  return !info ? 'gone' : info.launchId !== launchId ? 'replaced' : 'dead';
}

/**
 * Reads a dead pane that has no exit status yet until tmux records one, for
 * at most EXIT_STATUS_WAIT_MS: its status then, or null. A look that finds
 * no session, or another launch under the name, ends the wait with that.
 */
function awaitExitStatus(c: Ctx, ref: string, launchId: number): { end: SessionEnd; status: number | null } {
  const until = nowMs() + EXIT_STATUS_WAIT_MS;
  while (nowMs() < until) {
    sleepSync(50);
    const s = unlessStuck(() => c.adapter.status(ref), null);
    // No answer from tmux is no news: only a confirmed absence ends the wait as gone.
    if (!s && !c.adapter.absent(ref)) continue;
    const end = endOf(s, launchId);
    if (end !== 'dead') return { end, status: null };
    if (s!.exitStatus !== null) return { end, status: s!.exitStatus };
  }
  return { end: 'dead', status: null };
}

/**
 * The last lines of a screen with text, quoted on one line: rules and
 * blank lines dropped, runs of spaces collapsed, lines joined with " / ".
 */
export function screenQuote(screen: string, max = 8): string {
  const lines = screen.split('\n').map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l !== '' && !/^[─━═▔▁▀▄-]+$/.test(l));
  let text = lines.slice(-max).join(' / ');
  if (text.length > 600) text = `…${text.slice(-600)}`;
  return text ? `"${text}"` : '(nothing)';
}

/**
 * Ends one launched session: /exit, wait for the harness to exit, then kill
 * the tmux session. With exitOver set, it had an earlier /exit, and is typed
 * no other: a session still live is killed when that /exit had its grace
 * (true), and left as it is when not (false). A tmux that stops answering
 * part way leaves the session as it is recorded: never ended on a guess.
 */
function endSession(c: Ctx, l: Launched, o: CloseOpts & { exitOver?: boolean }, grace: number): SessionOutcome {
  const { p, launch } = l;
  const ref = launch.adapter_ref;
  const who = `${p.id} (${p.agent_name}, ${p.harness}, ${ref})`;
  let state = sessionState(c, l.launch);
  // The background commands under a live session, read before it ends: stopped once it has, so none outlives it (I104).
  const panes = state === 'live' ? unlessStuck(() => c.adapter.sessions(), null) : new Map<string, { pid: number | null }>();
  if (!panes) state = 'unknown';
  const left: LeftRunning[] = state === 'live' ? leftRunning(panes?.get(ref)?.pid) : [];
  const ended = (what: string): SessionOutcome => {
    const stopped = stopLeftRunning(left);
    const how = stopped.length ? `${what}; ${stoppedText(stopped)}` : what;
    tx(c.db, () => {
      // A launch that already failed or was superseded keeps its own record.
      run(c.db, "UPDATE launches SET status = 'ended', cause = ?, resolved_at = ? WHERE id = ? AND status NOT IN ('failed', 'superseded')", how, now(), launch.id);
      // The participant only while this launch is still its latest: a shutdown that finishes late never ends the session that replaced it.
      run(c.db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM launches WHERE participant_id = ? AND id > ?)", now(), p.id, p.id, launch.id);
      logEvent(c.db, 'session-ended', `L${launch.id} ${p.role} ${p.harness} ${ref}: ${how}`, { task: p.task_id, participant: p.id });
    });
    return { participant: p.id, ended: true, line: `${who}: ${how}` };
  };

  /** The session left running, as recorded in the event log. */
  const stays = (how: string, hint = ''): SessionOutcome => {
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}${hint}` };
  };
  /** Kills the tmux session, which ends it; or, when tmux does not answer, leaves it: the kill may still land, and a later look tells. */
  const killed = (how: string): SessionOutcome => {
    try {
      c.adapter.kill(ref);
    } catch (e) {
      if (!(e instanceof TmuxTimeout)) throw e;
      if (o.waitReady) return { participant: p.id, ended: false, line: `${who}: ${NOT_ANSWERING}`, notReady: NOT_ANSWERING };
      return stays(`${NOT_ANSWERING}, so its tmux session may not have been killed; left as it is`, '; close again once tmux answers');
    }
    return ended(how);
  };

  // A launch that failed or was given up keeps its own status, so the log says whether a close before this one recorded its end.
  const recorded = () => one(c.db, "SELECT 1 FROM events WHERE participant_id = ? AND kind = 'session-ended' AND detail LIKE ?", p.id, `L${launch.id} %`) !== undefined;
  if (state === 'gone' && (launch.status === 'ended' || recorded())) {
    // A reopen planned the participant again and nothing started it since: how and when its session ended stays as recorded.
    run(c.db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ?", now(), p.id);
    return { participant: p.id, ended: true, line: `${who}: its session had ended before` };
  }
  if (state === 'gone') return ended('no session left to end');
  if (state === 'unknown') {
    // It may still run: never ended, and its worktree kept, on a failed look.
    const how = 'Callboard could not read its tmux session; left as it is';
    if (o.waitReady) return { participant: p.id, ended: false, line: `${who}: ${how}`, notReady: 'Callboard could not read its tmux session' };
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}; close again once tmux answers` };
  }
  if (state === 'foreign') {
    // A session by that name carries another launch: never touch it.
    const how = `the session named ${ref} carries another launch; left alone`;
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}` };
  }
  if (state === 'dead') return killed('the harness had already exited; tmux session killed');
  if (o.exitOver) return killed(`/exit typed earlier; no exit within ${grace}s; killed`);
  if (o.exitOver === false) return { participant: p.id, ended: false, line: `${who}: /exit typed earlier, and it still runs; left for a later look` };
  // The watcher types /exit into a launch once. The close goes on without this session, which [close-left] lists.
  if (o.waitReady && exitGiven(c.db, l)) return { participant: p.id, ended: false, line: `${who}: /exit typed earlier, and it still runs; left running` };

  // Re-checked here: the session may have changed since the refusal pass.
  const d = deliverable(c, p);
  if (!d.ok) {
    if (o.force) return killed(`killed with --force without /exit (${d.why})`);
    // Nothing typed and nothing left over: the close that waits for it tries again.
    if (o.waitReady) return { participant: p.id, ended: false, line: `${who}: not ready for /exit: ${d.why}`, notReady: d.why };
    const how = `not ended: ${d.why}; left running`;
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}` };
  }

  const since = now();
  const t0 = nowMs();
  const res = c.adapter.deliver(ref, '/exit');
  if (res.unsure) {
    // It may exit yet, or have /exit in its input box: no second /exit from the watcher, and no kill, even with --force, before tmux answers.
    logEvent(c.db, 'exit-typed', `L${launch.id} ${p.role}: /exit typed into ${ref}, unconfirmed: ${res.detail}`, { task: p.task_id, participant: p.id });
    return stays(`/exit may have been typed, but tmux stopped answering (${res.detail}); left running`, '; look at it once tmux answers');
  }
  if (!res.accepted) {
    if (o.force) return killed(`/exit could not be typed (${res.detail}); killed with --force`);
    // Nothing reached the session: the close that waits for it tries again.
    if (o.waitReady) return { participant: p.id, ended: false, line: `${who}: /exit could not be typed (${res.detail})`, notReady: `/exit could not be typed (${res.detail})` };
    const how = `/exit could not be typed (${res.detail}); left running`;
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}` };
  }

  logEvent(c.db, 'exit-typed', `L${launch.id} ${p.role}: /exit typed into ${ref}`, { task: p.task_id, participant: p.id });

  let hookAt: number | null = null;
  let deadAt: number | null = null;
  let exitStatus: number | null = null;
  let end: SessionEnd | null = null;
  // What answering Claude Code's exit confirmation did, once it was answered.
  let confirmed: string | null = null;
  const deadline = t0 + grace * 1000;
  for (;;) {
    const info = unlessStuck(() => c.adapter.inspect(ref), null);
    // No answer from tmux is no news, not a session gone: look again until the grace runs out.
    const unread = !info && !c.adapter.absent(ref);
    if (!unread && (!info || info.launchId !== launch.id || !info.alive)) {
      deadAt = nowMs();
      end = endOf(info, launch.id);
      exitStatus = info?.exitStatus ?? null;
      if (end === 'dead' && exitStatus === null) ({ end, status: exitStatus } = awaitExitStatus(c, ref, launch.id));
      break;
    }
    // Answered once, and only when the screen is exactly that dialog.
    const ask: { stopping: string[] } | null = confirmed === null && info ? exitConfirmation(info.screen) : null;
    if (ask) {
      const r = c.adapter.press(ref, EXIT_CONFIRM_KEY);
      const stopping: string = `stopping ${ask.stopping.map((s) => `"${s}"`).join(', ')}`;
      confirmed = r.accepted
        ? `asked to confirm the exit after ${secs(nowMs() - t0)}; pressed ${EXIT_CONFIRM_KEY} (Exit and stop tasks), ${stopping}`
        : `asked to confirm the exit; pressing ${EXIT_CONFIRM_KEY} failed (${r.detail})`;
    }
    if (hookAt === null && sessionEndAt(c.db, launch.id, since)) hookAt = nowMs();
    // After SessionEnd, give the process a moment to finish exiting on its own.
    if (hookAt !== null && nowMs() - hookAt > 2000) break;
    if (nowMs() > deadline) break;
    sleepSync(200);
  }
  if (hookAt === null && sessionEndAt(c.db, launch.id, since)) hookAt = deadAt ?? nowMs();

  const typed = `/exit typed${confirmed ? `; ${confirmed}` : ''}`;
  if (hookAt === null && deadAt === null) {
    const after = unlessStuck(() => c.adapter.inspect(ref), null);
    const draft = after ? composerDraft(after.rawScreen) : null;
    const stuck = draft && /\/exit/.test(draft) ? '; /exit is sitting unsubmitted in the input box' : '';
    // What the session shows, so the developer knows what it waits on without attaching.
    const shows = after ? `; its screen ends with: ${screenQuote(after.screen)}` : '';
    if (o.force) return killed(`${typed}; no exit within ${grace}s${stuck}; killed with --force${shows}`);
    const how = `${typed}; no exit within ${grace}s${stuck}; left running${shows}`;
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}. Close it in ${c.adapter.attachCommand(ref)}, or: callboard close ${p.task_id} --force` };
  }
  const parts = [typed];
  if (hookAt !== null) parts.push(`SessionEnd hook after ${secs(hookAt - t0)}`);
  if (end === 'replaced') {
    // As when the session carried another launch before /exit: never touch it, and do not end this participant, whose worktree that launch may use.
    parts.push(`after ${secs(deadAt! - t0)} the session named ${ref} carries another launch; left alone`);
    const how = parts.join('; ');
    logEvent(c.db, 'session-left', `L${launch.id} ${p.role}: ${how}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, ended: false, line: `${who}: ${how}` };
  }
  if (end === 'gone') parts.push(`session gone after ${secs(deadAt! - t0)}`);
  else if (deadAt !== null) parts.push(`pane dead after ${secs(deadAt - t0)} (${exitStatus !== null ? `exit status ${exitStatus}` : `tmux recorded no exit status within ${secs(EXIT_STATUS_WAIT_MS)}`})`);
  else parts.push('pane still alive 2s after SessionEnd');
  if (end === 'gone') return ended(parts.join('; '));
  return killed([...parts, 'tmux session killed'].join('; '));
}

/**
 * Kills the tmux session a launch left behind once its harness exited: a
 * dead pane holds nothing, and a fresh launch, or a parked task, does not
 * need it. A session that is live, gone, or another launch's is left alone.
 */
export function clearDeadPane(c: Ctx, launch: LaunchRow): void {
  if (!launch.adapter_ref || sessionState(c, launch) !== 'dead') return;
  c.adapter.kill(launch.adapter_ref);
  logEvent(c.db, 'session-cleared', `killed ${launch.adapter_ref}: L${launch.id}'s harness had exited, leaving an empty session`, { participant: launch.participant_id });
}

/**
 * Ends one launched session for callboard park, as close would with
 * --force: /exit when the session would take it, killed when it does not
 * exit within close-grace or would not take it. Park checks for a typed
 * hold first, and asks the session for its note before this. For a session
 * that had its /exit, exitOver says whether its grace is over: see endSession.
 */
export function endLaunchedSession(c: Ctx, p: ParticipantRow, launch: LaunchRow, o: { exitOver?: boolean } = {}): string {
  return endSession(c, { p, launch }, { force: true, ...o }, closeGrace(c.db)).line;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function gitOk(cwd: string, args: string[]): boolean {
  try {
    git(cwd, args);
    return true;
  } catch {
    return false;
  }
}

/**
 * What Callboard itself recorded that publishes a task's commits: each
 * commit it pushed to the task's branch (publish's push step that
 * succeeded), and the head of the task's PR once the watcher saw it merged.
 * Neither leaves a trace git keeps: Callboard's push sets no upstream, and
 * once GitHub deletes a merged branch, a fetch with --prune drops
 * origin/<branch>; a squash or rebase merge puts none of the branch's
 * commits in the base.
 */
export interface Published {
  pushed: string[];
  merged: { number: number; head: string } | null;
}

export function publishedOf(db: DB, task: TaskRow): Published {
  const pushed = all<{ commit_sha: string }>(db,
    "SELECT commit_sha FROM publishes WHERE task_id = ? AND step = 'push' AND status = 'done' AND commit_sha IS NOT NULL ORDER BY id DESC", task.id).map((r) => r.commit_sha);
  const pr = q.pr(db, task.id);
  return { pushed, merged: pr?.state === 'MERGED' && pr.head_oid ? { number: pr.number, head: pr.head_oid } : null };
}

/**
 * Whether the participant's worktree can go without losing anything, and why.
 * It must be one Callboard created under <repo>/.callboard-worktrees/, be
 * clean, and its checked-out commit must be published: in the task branch's
 * upstream or origin/<branch>, in a commit Callboard pushed, merged into the
 * task's base, locally or on origin (baseRefs), or in the head of the task's
 * PR once it merged (pub, from publishedOf).
 */
export function worktreeVerdict(task: TaskRow, p: ParticipantRow, pub: Published): { remove: boolean; why: string } {
  const root = repoRoot(task.repo);
  const dir = join(root, '.callboard-worktrees');
  if (!existsSync(p.worktree)) return { remove: false, why: 'already gone' };
  const real = realpathSync(p.worktree);
  if (!existsSync(dir) || !real.startsWith(realpathSync(dir) + '/')) return { remove: false, why: `not under ${dir}/` };
  // Before Callboard kept track (NULL), a worktree at the exact path it plans counts as its own.
  const conventional = join(dir, `${task.branch.replaceAll('/', '-')}-${p.role}`);
  if (p.worktree_created === 0) return { remove: false, why: 'it existed before Callboard launched the session' };
  if (p.worktree_created === null && p.worktree !== conventional) return { remove: false, why: 'not recorded as created by Callboard' };
  const listed = git(root, ['worktree', 'list', '--porcelain']).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9));
  const idx = listed.findIndex((w) => existsSync(w) && realpathSync(w) === real);
  if (idx < 0) return { remove: false, why: 'git does not list it as a worktree' };
  if (idx === 0) return { remove: false, why: 'it is the main checkout' };
  const dirty = git(real, ['status', '--porcelain', '--untracked-files=all']);
  if (dirty) {
    const n = dirty.split('\n').length;
    return { remove: false, why: `${n} uncommitted or untracked path${n === 1 ? '' : 's'} (git -C ${real} status)` };
  }
  const head = git(real, ['rev-parse', 'HEAD']);
  const short = head.slice(0, 10);
  let upstream: string | null = null;
  try {
    upstream = git(root, ['rev-parse', '--abbrev-ref', '--verify', '--quiet', `${task.branch}@{upstream}`]);
  } catch {
    upstream = null;
  }
  const contains = (ref: string) => gitOk(root, ['merge-base', '--is-ancestor', head, ref]);
  if (upstream && contains(upstream)) return { remove: true, why: `clean; ${short} is pushed (${upstream} contains it)` };
  // Pushed without an upstream, as Callboard pushes: origin/<branch>, as git moved it on that push.
  const tracking = `origin/${task.branch}`;
  const tracked = tracking !== upstream && gitOk(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${tracking}^{commit}`]);
  if (tracked && contains(`refs/remotes/${tracking}`)) return { remove: true, why: `clean; ${short} is pushed (${tracking} contains it)` };
  const ours = pub.pushed.find(contains);
  if (ours) return { remove: true, why: `clean; ${short} is pushed (Callboard pushed ${ours.slice(0, 10)} to ${task.branch})` };
  const bases = baseRefs(root, task.base);
  const merged = bases.find(contains);
  if (merged) return { remove: true, why: `clean; ${short} is merged into ${merged}` };
  // A squash or rebase merge puts none of the branch's commits in the base: the head the PR merged holds them.
  const pr = pub.merged && contains(pub.merged.head) ? pub.merged : null;
  if (pr) return { remove: true, why: `clean; ${short} is merged (PR #${pr.number} merged ${pr.head.slice(0, 10)}, which contains it)` };
  const notPushed = [
    upstream ? `${upstream} does not contain it` : `${task.branch} has no upstream`,
    ...(tracked ? [`${tracking} does not contain it`] : []),
    ...(pub.pushed.length ? ['no commit Callboard pushed contains it'] : []),
  ];
  const notMerged = `not merged into ${bases.length ? bases.join(' or ') : `${task.base} (no such ref)`}${pub.merged ? `, nor into ${pub.merged.head.slice(0, 10)}, the head PR #${pub.merged.number} merged` : ''}`;
  return { remove: false, why: `${short} is not pushed (${notPushed.join('; ')}) and ${notMerged}` };
}

/**
 * The refs that hold a task's base, as close checks them: the local branch,
 * origin's copy of it, and origin's default branch. A local base can lag
 * behind origin (one not pulled for days), and work merged upstream is not
 * lost because the local branch has not caught up. Only refs that exist,
 * each once, local first.
 */
function baseRefs(root: string, base: string): string[] {
  const out: string[] = [];
  const add = (name: string, ref: string) => {
    if (out.includes(name) || !gitOk(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) return;
    out.push(name);
  };
  add(base, `refs/heads/${base}`);
  // A base given as something other than a local branch (a tag, origin/main itself).
  add(base, base);
  add(`origin/${base}`, `refs/remotes/origin/${base}`);
  let dflt: string | null = null;
  try {
    dflt = git(root, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  } catch {
    dflt = null;
  }
  if (dflt) add(dflt, `refs/remotes/${dflt}`);
  return out;
}

export interface CloseResult {
  refused: string[];
  lines: string[];
  /** Sessions left running; the close is complete when this is empty. */
  leftRunning: string[];
}

/** Marks a task's close as under way, before closeTask starts; the function returned ends that, unless a close has started since. */
export function beginClose(db: DB, taskId: string): () => void {
  const started = now();
  run(db, 'UPDATE tasks SET close_started_at = ?, close_progress_at = ?, close_finished_at = NULL WHERE id = ?', started, started, taskId);
  return () => void run(db, 'UPDATE tasks SET close_finished_at = ? WHERE id = ? AND close_started_at = ?', now(), taskId, started);
}

/** Records the close (first time only), ends launched sessions, and removes worktrees that lose nothing. */
export function closeTask(c: Ctx, task: TaskRow, o: CloseOpts): CloseResult {
  const refused = closeRefusals(c, task, o);
  if (refused.length) return { refused, lines: [], leftRunning: [] };
  pausePoint('close-checked');
  const lines: string[] = [];
  // Until it finishes, the sessions this close is ending are not left over.
  const finished = beginClose(c.db, task.id);
  let failure: Error | null = null;
  try {
    return shutDown(c, task, o, lines);
  } catch (e) {
    failure = e as Error;
    throw e;
  } finally {
    finished();
    if (failure) logEvent(c.db, 'close-failed', `the close stopped before it finished: ${failure.message.split('\n')[0]}`, { task: task.id });
  }
}

/** Records the close: its outcome, the acknowledgment it implies, and the handoffs it cancels. A closed task's is recorded already. */
function recordClose(c: Ctx, task: TaskRow, o: CloseOpts, lines: string[]): void {
  if (!task.closed_at) {
    let pred: Prediction | null = null;
    try {
      pred = taskSnapshot(c, task).prediction;
    } catch {
      pred = null; // Only an abandon gets here without a readable thread.
    }
    const end = pred ? endingOf(c.db, pred) : null;
    const outcome = o.abandon ? 'abandoned' : end?.kind === 'finished' ? (end.report.outcome === 'no-go' ? 'no-go' : 'finished') : 'converged';
    tx(c.db, () => {
      run(c.db, 'UPDATE tasks SET closed_at = ?, outcome = ?, close_reason = ? WHERE id = ?', now(), outcome, o.reason?.trim() || null, task.id);
      // It may have merged since it was last read: the watcher reads it once more (closedRead in prwatch.ts).
      pollAgain(c.db, "task_id = ? AND (state IS NULL OR state = 'OPEN')", task.id);
      // Closing a converged or finished task acknowledges it.
      if (end?.kind === 'converged' && !ackedAt(c.db, task.id, end.round.n)) {
        run(c.db, "INSERT INTO acks (task_id, round, commit_sha, at, via) VALUES (?, ?, ?, ?, 'close')", task.id, end.round.n, end.commit, now());
        logEvent(c.db, 'ack', `acknowledged by callboard close at round ${end.round.n} (${end.commit.slice(0, 10)})`, { task: task.id });
      }
      if (end?.kind === 'finished' && !end.report.acked_at) {
        run(c.db, "UPDATE reports SET acked_at = ?, acked_via = 'close' WHERE id = ?", now(), end.report.id);
        logEvent(c.db, 'ack', `report R${end.report.id} acknowledged by callboard close`, { task: task.id });
      }
      const cancelled = run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = CASE status WHEN 'pending' THEN ? ELSE 'task closed' END WHERE task_id = ? AND status IN ('pending', 'uncertain')", CLOSED_UNSENT, task.id).changes;
      logEvent(c.db, 'close', `closed as ${outcome}${o.reason?.trim() ? `: ${o.reason.trim()}` : ''}${cancelled ? `; ${cancelled} pending handoff(s) cancelled` : ''}`, { task: task.id });
    });
    const acked = end?.kind === 'converged' ? ` (round ${end.round.n} acknowledged)` : end?.kind === 'finished' ? ` (report R${end.report.id} acknowledged)` : '';
    lines.push(`${task.id} closed as ${outcome}${acked}${o.reason?.trim() ? `: ${o.reason.trim()}` : ''}`);
  } else {
    lines.push(`${task.id} was closed as ${task.outcome} at ${task.closed_at}; finishing its shutdown`);
  }
}

/** The close after its refusal check: records it, ends the sessions, and removes worktrees. */
function shutDown(c: Ctx, task: TaskRow, o: CloseOpts, lines: string[]): CloseResult {
  // Under waitReady, recorded once every session took /exit; otherwise first, so a close that dies part way is still recorded.
  const later = !!o.waitReady && !task.closed_at;
  if (!later) recordClose(c, task, o, lines);
  lines.push(...draftsLeft(c.db, task));
  for (const p of q.participantsOf(c.db, task.id)) {
    if (p.status === 'external') lines.push(`${p.id} (${p.agent_name}, ${p.harness}): external session recorded with callboard assign; it is yours to close, and its worktree is left alone`);
  }
  const grace = closeGrace(c.db);
  const leftRunning: string[] = [];
  const endedIds = new Set<string>();
  const mine = (id: string) => !o.only || o.only.includes(id);
  for (const l of launchedParticipants(c.db, task)) {
    if (!mine(l.p.id)) continue;
    if (l.p.status === 'ended') {
      endedIds.add(l.p.id);
      continue;
    }
    run(c.db, 'UPDATE tasks SET close_progress_at = ? WHERE id = ?', now(), task.id);
    const r = endSession(c, l, o, grace);
    if (r.notReady !== undefined) {
      // Sessions ended before this one stay ended: nothing of theirs is waited on again.
      const why = `${l.p.id} (${l.p.agent_name}) is not ready for /exit: ${r.notReady}`;
      // Once per reason in a row: a close that waits on the same thing pass after pass says so once.
      const detail = `the close waits for a later pass: ${why}`;
      const last = one<{ kind: string; detail: string }>(c.db, 'SELECT kind, detail FROM events WHERE task_id = ? ORDER BY id DESC LIMIT 1', task.id);
      if (last?.kind !== 'close-waits' || last.detail !== detail) logEvent(c.db, 'close-waits', detail, { task: task.id, participant: l.p.id });
      lines.push(r.line);
      return { refused: [why], lines, leftRunning: [] };
    }
    lines.push(r.line);
    if (r.ended) endedIds.add(r.participant);
    else leftRunning.push(r.participant);
  }
  if (later) {
    const sessions = lines.splice(0);
    recordClose(c, task, o, lines);
    lines.push(...sessions);
  }
  run(c.db, 'UPDATE tasks SET close_progress_at = ? WHERE id = ?', now(), task.id);
  // A launch that waited for memory never starts now.
  run(c.db, 'DELETE FROM launch_waits WHERE participant_id IN (SELECT id FROM participants WHERE task_id = ?)', task.id);
  for (const id of endedIds) removeTempDirs(c, task, q.participant(c.db, id)!, lines);
  // The last run's report that a scheduled run's sessions read: a session started after a reopen gets it again.
  rmSync(previousReportFile(task.id), { force: true });
  const pub = publishedOf(c.db, task);
  for (const p of q.participantsOf(c.db, task.id)) {
    if (p.status === 'external' || !q.latestLaunch(c.db, p.id) || !mine(p.id)) continue;
    if (!endedIds.has(p.id)) {
      lines.push(`worktree ${p.worktree}: kept; ${p.id}'s session was not ended`);
      continue;
    }
    let v: { remove: boolean; why: string };
    try {
      v = worktreeVerdict(task, p, pub);
    } catch (e) {
      v = { remove: false, why: `could not check it: ${(e as Error).message.split('\n')[0]}` };
    }
    if (v.why === 'already gone') continue;
    if (v.remove) {
      try {
        git(repoRoot(task.repo), ['worktree', 'remove', p.worktree]);
      } catch (e) {
        v = { remove: false, why: `git worktree remove failed: ${((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n')[0]}` };
      }
    }
    const line = v.remove ? `removed (${v.why})` : `kept; ${v.why}`;
    logEvent(c.db, v.remove ? 'worktree-removed' : 'worktree-kept', `${p.worktree}: ${line}`, { task: task.id, participant: p.id });
    lines.push(`worktree ${p.worktree}: ${line}`);
  }
  // A docs task's read-only worktrees of its tracked repositories go once their session has ended.
  for (const id of endedIds) lines.push(...removeTracked(c.db, task, q.participant(c.db, id)!));
  // The task's briefings are the developer's only while it is open; the advisor's checkout and case go with them.
  lines.push(...briefingsOnClose(c, task));
  const pending = launchedParticipants(c.db, task).filter((l) => leftRunning.includes(l.p.id) && sessionState(c, l.launch) === 'live' && !exitTyped(c.db, l.p, l.launch.id));
  if (pending.length) lines.push(`${pending.map((l) => l.p.id).join(', ')}: the watcher ends ${pending.length === 1 ? 'it' : 'them'} once idle; nothing to do`);
  const others = leftRunning.length - pending.length;
  if (others) lines.push(`${others} session(s) left running; listed in callboard attention until they end`);
  return { refused: [], lines, leftRunning };
}

/**
 * Removes the temp files each of the participant's ended sessions kept, at
 * the path recorded at launch. Only a path of the shape the harness uses
 * for that session (<harness>-<uid>/<worktree slug>/<session id>), or of a
 * laned session's scratch (lanes/<workspace>/<tmux session>), is removed, so a
 * wrong record never removes anything else. A scratch is normally gone
 * already: the pass after its session ended removed it.
 */
function removeTempDirs(c: Ctx, task: TaskRow, p: ParticipantRow, lines: string[]): void {
  // A briefing Callboard wrote to a file, being too long for the command line, goes with them.
  for (const { id } of all<{ id: number }>(c.db, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id', p.id)) {
    const file = briefingFile(id);
    if (!existsSync(file)) continue;
    try {
      rmSync(file, { force: true });
      lines.push(`briefing file of ${p.id} (L${id}): removed ${file}`);
    } catch (e) {
      lines.push(`briefing file of ${p.id} (L${id}) at ${file}: kept; ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const launches = all<LaunchRow>(c.db, 'SELECT * FROM launches WHERE participant_id = ? AND temp_dir IS NOT NULL ORDER BY id', p.id);
  const uid = process.getuid?.() ?? 0;
  const client = q.initiative(c.db, task.initiative_id)!.client;
  for (const l of launches) {
    const path = l.temp_dir!;
    if (!existsSync(path)) continue;
    const shaped = isScratchPath(path, client, l.adapter_ref) || !!l.harness_session && basename(path) === l.harness_session && basename(dirname(path)) === pathSlug(p.worktree)
      && /^(claude|fake)-\d+$/.test(basename(dirname(dirname(path)))) && basename(dirname(dirname(path))).endsWith(`-${uid}`);
    if (!shaped) {
      lines.push(`temp files of ${p.id} (L${l.id}) at ${path}: kept; the path is not one ${p.harness} or a lane uses for that session`);
      continue;
    }
    const size = diskUsage([path]).get(path) ?? null;
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (e) {
      lines.push(`temp files of ${p.id} (L${l.id}) at ${path}: kept; ${(e as Error).message.split('\n')[0]}`);
      continue;
    }
    logEvent(c.db, 'temp-removed', `${path} (${fmt(size)}) of L${l.id}`, { task: task.id, participant: p.id });
    lines.push(`temp files of ${p.id} (L${l.id}): removed ${path} (${fmt(size)})`);
  }
}

/**
 * What closing this task would do, without doing it: each session it would
 * end and how (with /exit, or killed under --force and why), each external
 * session it leaves alone, and what would happen to each worktree. It uses
 * the same readiness check as the close, which runs it again when it acts.
 */
export function closePreview(c: Ctx, task: TaskRow, o: CloseOpts): string[] {
  const lines: string[] = [];
  const grace = closeGrace(c.db);
  const pub = publishedOf(c.db, task);
  lines.push(...draftsLeft(c.db, task));
  for (const p of q.participantsOf(c.db, task.id)) {
    if (p.status === 'external') lines.push(`${p.id} (${p.agent_name}, ${p.harness}): external session; left alone, with its worktree`);
  }
  for (const l of launchedParticipants(c.db, task)) {
    const who = `${l.p.id} (${l.p.agent_name}, ${l.p.harness}, ${l.launch.adapter_ref})`;
    if (l.p.status === 'ended') continue;
    const state = sessionState(c, l.launch);
    // Whether the session would end, and so whether its worktree can go.
    let ends = state !== 'foreign';
    let how: string;
    if (state === 'live') {
      const d = deliverable(c, l.p);
      if (d.ok) {
        how = `session ends with /exit; ${o.force ? `killed with --force if it has not exited within ${grace}s` : `left running if it has not exited within ${grace}s`}`;
      } else if (o.force) {
        how = `killed with --force without /exit (${d.why})`;
      } else {
        how = `not ready to exit (${d.why}); the close of ${task.id} is refused unless it changes`;
        ends = false;
      }
    } else {
      how = state === 'dead' ? 'the harness has exited; its tmux session is killed'
        : state === 'foreign' ? `the session named ${l.launch.adapter_ref} carries another launch; left alone`
        : state === 'unknown' ? 'Callboard could not read its tmux session; left as it is'
        : 'no session left to end';
      if (state === 'unknown') ends = false;
    }
    lines.push(`${who}: ${how}`);
    if (state === 'foreign') continue;
    let v: { remove: boolean; why: string };
    try {
      v = worktreeVerdict(task, l.p, pub);
    } catch (e) {
      v = { remove: false, why: `could not check it: ${(e as Error).message.split('\n')[0]}` };
    }
    if (v.why === 'already gone') continue;
    const line = !ends ? `kept while ${l.p.id}'s session runs` : v.remove ? `removed${state === 'live' ? ' if the session ends' : ''} (${v.why})` : `kept; ${v.why}`;
    lines.push(`worktree ${l.p.worktree}: ${line}`);
    for (const w of all<{ path: string; created: number }>(c.db, 'SELECT path, created FROM tracked_worktrees WHERE participant_id = ?', l.p.id)) {
      if (existsSync(w.path)) lines.push(`tracked worktree ${w.path}: ${!ends ? 'kept while the session runs' : w.created ? 'removed if it is still unchanged at its pinned commit' : 'kept; it existed before Callboard launched the session'}`);
    }
  }
  return lines;
}

/**
 * Makes a closed task active again. Sessions start fresh with callboard
 * start. A solo task's report is superseded, so its worker works again until
 * it signals done anew. A park the close cut short, or left, ends here: the
 * fresh sessions are not the ones it was to end.
 */
export function reopenTask(db: DB, task: TaskRow): string[] {
  if (!task.closed_at) throw new Error(`${task.id} is not closed`);
  const planned: string[] = [];
  tx(db, () => {
    run(db, 'UPDATE tasks SET closed_at = NULL, outcome = NULL, close_reason = NULL WHERE id = ?', task.id);
    if (parkState({ ...task, closed_at: null })) run(db, 'UPDATE tasks SET resumed_at = ? WHERE id = ?', now(), task.id);
    run(db, 'UPDATE reports SET superseded_at = ? WHERE task_id = ? AND superseded_at IS NULL', now(), task.id);
    for (const p of all<ParticipantRow>(db, "SELECT * FROM participants WHERE task_id = ? AND status = 'ended'", task.id)) {
      run(db, "UPDATE participants SET status = 'planned', state = 'unknown' WHERE id = ?", p.id);
      planned.push(p.id);
    }
    // A session still up is one Callboard types into again: what someone typed there since its /exit holds now.
    for (const p of all<ParticipantRow>(db, "SELECT * FROM participants WHERE task_id = ? AND status IN ('running', 'offline')", task.id)) holdReopened(db, p);
    logEvent(db, 'reopen', `reopened by the developer (was closed as ${task.outcome} at ${task.closed_at})`, { task: task.id });
  });
  return [
    `${task.id} reopened`,
    planned.length ? `${planned.join(', ')} planned again; start fresh sessions with: callboard start ${task.id}` : 'no ended sessions to plan again',
  ];
}

/**
 * How long a close may go without recording progress before it is presumed
 * dead. Each step it records progress before is one session's shutdown, which
 * waits at most close-grace, plus 2s after SessionEnd; the margin covers that,
 * the kill, and the worktree checks.
 */
export const CLOSE_STALL_MARGIN_S = 30;

/**
 * Whether a close of this task is still ending its sessions: it started and
 * has not finished, and it recorded progress within close-grace plus the
 * margin. A close whose process died is presumed dead after that, so the
 * sessions it did not end are reported as left over.
 */
export function closeInProgress(db: DB, task: TaskRow): boolean {
  if (!task.close_started_at) return false;
  if (task.close_finished_at && task.close_finished_at >= task.close_started_at) return false;
  const last = Date.parse(task.close_progress_at ?? task.close_started_at);
  return nowMs() - last <= (closeGrace(db) + CLOSE_STALL_MARGIN_S) * 1000;
}

/** A session of a closed task that a finished close left running. */
export interface Leftover {
  task: TaskRow;
  p: ParticipantRow;
  launch: LaunchRow;
  exited: boolean;
  /** Live, and no close has typed /exit into it: the watcher does once it is ready (finishLeftCloses). */
  pending: boolean;
}

/**
 * Whether a leftover needs nothing from the developer yet: the watcher ends
 * it once its turn is over, nobody typed into it, and the close is no older
 * than the time a park gives a session to write its note.
 */
export function endsByItself(db: DB, l: Leftover): boolean {
  return l.pending && finishing(db, l.p, l.task.closed_at!);
}

/** Whether a session is only finishing its turn, nobody typed into it, and `since`, when its end was asked for, is no longer ago than park-timeout. */
function finishing(db: DB, p: ParticipantRow, since: string): boolean {
  return ['working', 'idle'].includes(p.state) && !typedHold(db, p) && nowMs() - Date.parse(since) <= parkTimeout(db) * 1000;
}

/** Sessions of closed tasks that a finished close left running, for attention. */
export function leftoverSessions(c: Ctx): Leftover[] {
  const out: Leftover[] = [];
  for (const task of all<TaskRow>(c.db, 'SELECT * FROM tasks WHERE closed_at IS NOT NULL ORDER BY closed_at')) {
    // A close still ending sessions has left nothing over yet.
    if (closeInProgress(c.db, task)) continue;
    for (const l of launchedParticipants(c.db, task)) {
      if (l.p.status === 'ended') continue;
      const s = sessionState(c, l.launch);
      if (s === 'live' || s === 'dead') out.push({ task, ...l, exited: s === 'dead', pending: s === 'live' && !exitTyped(c.db, l.p, l.launch.id) });
    }
  }
  return out;
}
