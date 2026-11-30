// Tasks that wait their turn. A task is queued while it has no roles planned
// and nothing has happened on it, and planned while its roles are planned and
// no session has started. Either may wait for other tasks (task add --after,
// task after). Once every task it waits for has closed or merged, attention
// raises [ready]: the one point where the developer is needed. Callboard
// never starts the task by itself.
import { execFileSync } from 'node:child_process';
import { type DB, logEvent, now } from './db.ts';
import { type TaskRow, all, one, q, run } from './store.ts';
import { isNotStarted, type Prediction } from './core/predict.ts';
import type { AttentionItem } from './view.ts';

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
 * once it is pulled or fetched. Only a task with work recorded (a submission,
 * a round, or a report) can have merged; an empty branch is in its base from
 * the start. A squash merge leaves no ancestry, so it counts only once the
 * task is closed.
 */
export function mergedInto(db: DB, t: TaskRow): string | null {
  const round = one<{ n: number; commit_sha: string }>(db, 'SELECT n, commit_sha FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', t.id);
  const sub = q.latestSubmission(db, t.id);
  const report = !!q.currentReport(db, t.id);
  if (!round && !sub && !report) return null;
  // With the branch gone, the newest recorded revision stands for it: a
  // submission made after round n has rounds_before >= n.
  const recorded = sub && (!round || sub.rounds_before >= round.n) ? sub.commit_sha : round?.commit_sha;
  const tip = gitOut(t.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}^{commit}`]) ?? recorded;
  if (!tip) return null;
  for (const ref of [`refs/heads/${t.base}`, `refs/remotes/origin/${t.base}`]) {
    if (!gitOk(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])) continue;
    if (gitOk(t.repo, ['merge-base', '--is-ancestor', tip, ref])) return `merged into ${ref.replace(/^refs\/(heads|remotes)\//, '')}`;
  }
  return null;
}

/** How a view scoped to one client names a task of another, which it never identifies. */
export const OTHER_CLIENT_TASK = 'a task of another client';

/**
 * Each task this one waits for, and whether it is done. With a client (a view
 * scoped with --client, as every view from an agent's session is), a task of
 * another client is named only as one, and said only to be done or not.
 */
export function waited(db: DB, taskId: string, client?: string): Waited[] {
  return afterOf(db, taskId).map((id) => {
    const t = q.task(db, id);
    if (!t) return { id, done: 'deleted', at: null };
    const w: Waited = t.closed_at
      ? { id, done: t.outcome ? `closed as ${t.outcome}` : 'closed', at: t.closed_at }
      : { id, done: mergedInto(db, t), at: null };
    if (client === undefined || q.initiative(db, t.initiative_id)?.client === client) return w;
    return { id: OTHER_CLIENT_TASK, done: w.done ? 'done' : null, at: null };
  });
}

const names = (ws: Waited[]) => ws.map((w) => w.id).join(', ');

/** The command that starts a task that has not started: plan it first when it has no roles. */
export function startCommand(taskId: string, p: Prediction): string {
  return p.next === 'queued' ? `callboard plan ${taskId}, then callboard start ${taskId}` : `callboard start ${taskId}`;
}

/**
 * What status and the console say about a task that has not started: its
 * stage ("queued after callboard.16") and how it starts. Null for a task that
 * has started.
 */
export function notStartedLines(db: DB, taskId: string, p: Prediction, client?: string): { stage: string; start: string } | null {
  if (!isNotStarted(p)) return null;
  const ws = waited(db, taskId, client);
  const open = ws.filter((w) => !w.done);
  const after = ws.length ? ` after ${ws.map((w) => (w.done ? `${w.id} (${w.done})` : w.id)).join(', ')}` : '';
  const stage = p.next === 'queued' ? `queued${after}` : `planned${after}, not started`;
  const cmd = startCommand(taskId, p);
  const start = open.length
    ? `waits for ${names(open)} to close or merge; attention then lists it as [ready]. To start it sooner: ${cmd}`
    : ws.length ? `ready: ${cmd}` : `when you choose: ${cmd}`;
  return { stage, start };
}

/**
 * [ready]: a queued or planned task whose waited-for tasks have all closed or
 * merged can start now. A task that waits for nothing raises none: it starts
 * when the developer chooses.
 */
export function readyItem(db: DB, t: TaskRow & { ini_name: string }, p: Prediction, client?: string): AttentionItem | null {
  if (!isNotStarted(p)) return null;
  const ws = waited(db, t.id, client);
  if (!ws.length || ws.some((w) => !w.done)) return null;
  const at = ws.map((w) => w.at).filter((x): x is string => !!x).sort().at(-1) ?? null;
  const how = ws.map((w) => `${w.id} ${w.done}`).join(', ');
  return {
    key: `ready:${t.id}`, kind: 'ready', initiative: t.ini_name, task: t.id, at,
    text: `Task ${t.id} "${t.title || t.branch}" can start now: ${how}. It is ${p.next === 'queued' ? 'queued, with no roles planned' : 'planned, not started'}; Callboard does not start it by itself.`,
    action: startCommand(t.id, p),
  };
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
