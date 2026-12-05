// Tasks that wait their turn. A task is queued while it has no roles planned
// and nothing has happened on it, and planned while its roles are planned and
// no session has started. Either may wait for other tasks (task add --after,
// task after). A task that has not started is [ready] once every task it
// waits for has closed or merged, and at once when it waits for none: the
// decision to do the work was made when it became a task. The developer can
// hold one back (task add --hold, task hold), and a held task is not [ready]
// until released. A delegate with the ready kind plans and starts a [ready]
// task; Callboard never starts one by itself.
import { execFileSync } from 'node:child_process';
import { type DB, logEvent, now } from './db.ts';
import { type TaskRow, all, one, q, run } from './store.ts';
import { mergedDecision } from './core/merged.ts';
import { isNotStarted, type Prediction } from './core/predict.ts';
import type { AttentionItem } from './view.ts';

/** The origin a schedule's run records on its task: "schedule <name>". */
export const SCHEDULE_ORIGIN = 'schedule ';

/** The tasks a task waits for, oldest first. */
export function afterOf(db: DB, taskId: string): string[] {
  return all<{ after: string }>(db, 'SELECT after FROM task_after WHERE task_id = ? ORDER BY at, after', taskId).map((r) => r.after);
}

/** One task waited for: how it is done (closed, or merged into its base), or null while it is not. */
export interface Waited {
  id: string;
  done: string | null;
  /** When it closed; null when it merged or is open. */
  at: string | null;
}

function gitOk(cwd: string, args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function gitOut(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Whether a task's work is merged into its base, as the repository's refs
 * show it: the local base branch or origin's copy of it, so a merge shows
 * once it is pulled or fetched. A squash merge leaves no ancestry, so it
 * counts only once the task is closed. The decision is mergedDecision.
 */
export function mergedInto(db: DB, t: TaskRow): string | null {
  // The latest round, placed by how many rounds were recorded (what a submission's rounds_before counts), not by its number: a round abandoned under its claim leaves a gap in the numbers.
  const round = one<{ commit_sha: string; k: number }>(db, 'SELECT commit_sha, (SELECT COUNT(*) FROM rounds WHERE task_id = ?) AS k FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', t.id, t.id);
  const sub = q.latestSubmission(db, t.id);
  return mergedDecision({
    round: round ? { n: round.k, commit: round.commit_sha } : null,
    submission: sub ? { commit: sub.commit_sha, roundsBefore: sub.rounds_before } : null,
    report: !!q.currentReport(db, t.id),
  }, t.base, {
    branchTip: () => gitOut(t.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}^{commit}`]),
    has: (ref) => gitOk(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]),
    isAncestor: (commit, ref) => gitOk(t.repo, ['merge-base', '--is-ancestor', commit, ref]),
  });
}

/** How a view scoped to one workspace names a task of another, which it never identifies. */
export const OTHER_WORKSPACE_TASK = 'a task of another workspace';

/**
 * Each task this one waits for, and whether it is done. With a workspace (a view
 * scoped with --workspace, as every view from an agent's session is), a task of
 * another workspace is named only as one, and said only to be done or not.
 */
export function waited(db: DB, taskId: string, client?: string): Waited[] {
  return afterOf(db, taskId).map((id) => {
    const t = q.task(db, id);
    if (!t) return { id, done: 'deleted', at: null };
    const w: Waited = t.closed_at
      ? { id, done: t.outcome ? `closed as ${t.outcome}` : 'closed', at: t.closed_at }
      : { id, done: mergedInto(db, t), at: null };
    if (client === undefined || q.initiative(db, t.initiative_id)?.client === client) return w;
    return { id: OTHER_WORKSPACE_TASK, done: w.done ? 'done' : null, at: null };
  });
}

export const names = (ws: Waited[]) => ws.map((w) => w.id).join(', ');

/** Whether the developer holds a task back: it is not [ready] until released. */
export function isTaskHeld(t: Pick<TaskRow, 'held_at'>): boolean {
  return !!t.held_at;
}

/** The command that starts a task that has not started: plan it first when it has no roles. */
export function startCommand(taskId: string, p: Prediction): string {
  return p.next === 'queued' ? `callboard plan ${taskId}, then callboard start ${taskId}` : `callboard start ${taskId}`;
}

/**
 * What status and the console say about a task that has not started: its
 * stage ("queued after callboard.16", "queued, ready", "planned, held, not
 * started") and how it starts. Null for a task that has started.
 */
export function notStartedLines(db: DB, taskId: string, p: Prediction, client?: string): { stage: string; start: string } | null {
  if (!isNotStarted(p)) return null;
  const held = isTaskHeld(q.task(db, taskId) ?? { held_at: null });
  const ws = waited(db, taskId, client);
  const open = ws.filter((w) => !w.done);
  const after = ws.length ? ` after ${ws.map((w) => (w.done ? `${w.id} (${w.done})` : w.id)).join(', ')}` : '';
  const mark = held ? ', held' : open.length ? '' : ', ready';
  const stage = p.next === 'queued' ? `queued${after}${mark}` : `planned${after}${mark}, not started`;
  const cmd = startCommand(taskId, p);
  const waits = open.length ? `waits for ${names(open)} to close or merge` : '';
  const start = held
    ? `held until you release it (callboard task unhold ${taskId})${waits ? `; it also ${waits}` : ''}. A delegate does not start a held task. To start it now: ${cmd}`
    : open.length ? `${waits}; it is then [ready]. To start it sooner: ${cmd}`
      : `ready: ${cmd}`;
  return { stage, start };
}

/**
 * [ready]: a queued or planned task that is not held and has nothing left to
 * wait for, either because it waits for no task or because every task it
 * waits for has closed or merged, can start now. A delegate with the ready
 * kind may plan and start it; Callboard does not start it by itself.
 */
export function readyItem(db: DB, t: TaskRow & { ini_name: string }, p: Prediction, client?: string): AttentionItem | null {
  if (!isNotStarted(p) || isTaskHeld(t)) return null;
  const ws = waited(db, t.id, client);
  if (ws.some((w) => !w.done)) return null;
  const at = ws.length ? ws.map((w) => w.at).filter((x): x is string => !!x).sort().at(-1) ?? null : t.created_at;
  const scheduled = t.origin.startsWith(SCHEDULE_ORIGIN);
  const how = ws.length ? ws.map((w) => `${w.id} ${w.done}`).join(', ') : scheduled ? `schedule ${t.origin.slice(SCHEDULE_ORIGIN.length)} queued it at its due time` : 'nothing to wait for';
  return {
    key: `ready:${t.id}`, kind: 'ready', initiative: t.ini_name, task: t.id, at,
    text: `Task ${t.id} "${t.title || t.branch}" can start now: ${how}. It is ${p.next === 'queued' ? 'queued, with no roles planned' : 'planned, not started'}; ${scheduled ? 'the schedule leaves starting it to you' : 'Callboard does not start it by itself'}.`,
    action: startCommand(t.id, p),
    // Waiting for nothing, it became ready when the developer added or released it: nothing to push. A schedule's run came by itself, so it is pushed.
    ...(ws.length || scheduled ? {} : { noPush: true }),
  };
}

/** Why a task that has not started is not [ready], for a delegate's refusal; null when it is. */
export function notReadyReason(db: DB, t: TaskRow, client?: string): string | null {
  if (isTaskHeld(t)) return `${t.id} is held: the developer holds it back until releasing it with callboard task unhold ${t.id}, and a delegate does not start a held task`;
  const open = waited(db, t.id, client).filter((w) => !w.done);
  return open.length ? `${t.id} is not [ready]: it waits for ${names(open)} to close or merge` : null;
}

/** Whether `from` already waits, directly or through others, for `to`. */
function reaches(db: DB, from: string, to: string, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return afterOf(db, from).some((x) => reaches(db, x, to, seen));
}

/** Makes a task wait for another. Returns what to tell the developer; throws on a refusal. */
export function addAfter(db: DB, taskId: string, other: string): string {
  if (!q.task(db, other)) throw new Error(`no task ${other}`);
  if (other === taskId) throw new Error(`${taskId} cannot wait for itself`);
  if (reaches(db, other, taskId)) throw new Error(`${other} already waits for ${taskId}, so ${taskId} waiting for ${other} would leave both waiting forever`);
  if (afterOf(db, taskId).includes(other)) return `${taskId} already waits for ${other}`;
  run(db, 'INSERT INTO task_after (task_id, after, at) VALUES (?, ?, ?)', taskId, other, now());
  logEvent(db, 'after', `${taskId} waits for ${other}`, { task: taskId });
  return `${taskId} waits for ${other}`;
}

/** Stops a task waiting for another, or for every task when other is null. */
export function clearAfter(db: DB, taskId: string, other: string | null): string {
  const was = afterOf(db, taskId);
  const gone = other ? was.filter((x) => x === other) : was;
  if (!gone.length) return other ? `${taskId} does not wait for ${other}` : `${taskId} waits for no task`;
  for (const x of gone) run(db, 'DELETE FROM task_after WHERE task_id = ? AND after = ?', taskId, x);
  logEvent(db, 'after', `${taskId} no longer waits for ${gone.join(', ')}`, { task: taskId });
  return `${taskId} no longer waits for ${gone.join(', ')}`;
}
