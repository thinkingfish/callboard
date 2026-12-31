// What a task of a stack stands on, read from the database and git: the
// branch it builds on, the commit of it that it should stand on, the commit
// its own changes start from (its cut), and whether GitHub shows all that yet.
// src/core/stackwork.ts has the rules.
//
// Each change of what a task stands on is a move, a row in stack_moves. It is
// pending until GitHub has nothing older (settleMove). A task with no move was
// never stacked, and everything here answers for it as before stacks.
import { bridgeVersion, readThread } from './core/thread.ts';
import { lastConvergence, planVerdicts } from './core/predict.ts';
import { type Below, type Dep, buildsOn, owed, prBase } from './core/stackwork.ts';
import { baseTip } from './conflicts.ts';
import { type DB, logEvent, now } from './db.ts';
import { isAncestor } from './followup.ts';
import { forkPoint } from './privacy.ts';
import { draftAtConvergence } from './prefs.ts';
import { execFileSync } from './spawn.ts';
import { all, one, q, run, submissionRefs, withVerdicts, type TaskRow } from './store.ts';

/** One change of what a task stands on. */
export interface MoveRow {
  id: number;
  task_id: string;
  /** The task whose branch it builds on; null for its own base. */
  on_task: string | null;
  /** The commit there it is to stand on. */
  target: string;
  at: string;
  settled_at: string | null;
}

/** A task's moves that still matter, the latest first: from the last one GitHub showed. */
function movesOf(db: DB, taskId: string): MoveRow[] {
  const rows = all<MoveRow>(db, 'SELECT * FROM stack_moves WHERE task_id = ? ORDER BY id DESC', taskId);
  const settled = rows.findIndex((m) => m.settled_at !== null);
  return settled < 0 ? rows : rows.slice(0, settled + 1);
}

/** The latest move: where the task is to stand. Undefined for a task never stacked. */
export const moveOf = (db: DB, taskId: string): MoveRow | undefined => one<MoveRow>(db, 'SELECT * FROM stack_moves WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId);

export function addMove(db: DB, taskId: string, on: string | null, target: string): void {
  run(db, 'INSERT INTO stack_moves (task_id, on_task, target, at) VALUES (?, ?, ?, ?)', taskId, on, target, now());
  logEvent(db, 'stack', `${taskId} is to stand on ${on ? `${on}'s branch` : 'its own base'} at ${target.slice(0, 10)}`, { task: taskId });
}

/** The commit a task's latest converged review stands on, whatever is under review since; null when none converged. */
export function lastConverged(db: DB, task: TaskRow): string | null {
  if (!bridgeVersion(task.repo)) return null;
  const rounds = withVerdicts(db, task.id, readThread(task.repo, task.branch));
  const submitted = submissionRefs(db, task.id);
  const seen = new Map(all<{ n: number; seen_at: string }>(db, 'SELECT n, seen_at FROM rounds WHERE task_id = ?', task.id).map((r) => [r.n, r.seen_at]));
  const verdicts = planVerdicts(rounds.map((r) => ({ ...r, seenAt: seen.get(r.n) })), submitted, q.sentRequests(db, task.id));
  for (const s of submitted) if (verdicts.has(s.id)) s.roundsBefore = verdicts.get(s.id)! + 1;
  return lastConvergence(rounds, submitted);
}

/** How the task a move builds on stands. */
function belowOf(db: DB, m: MoveRow | undefined): { below: Below; task: TaskRow | null } {
  const task = m?.on_task ? q.task(db, m.on_task) ?? null : null;
  if (!task) return { below: 'none', task };
  const pr = q.pr(db, task.id);
  // Merged into another branch than its base, as by hand into one below it, its work is not where this one is to go.
  if (pr?.state === 'MERGED' && (pr.base_ref ?? task.base) === task.base) return { below: 'merged', task };
  return { below: task.closed_at ? 'closed' : 'open', task };
}

const holdsBranch = (db: DB) => function holds(upper: string, lower: string): boolean {
  const on = moveOf(db, upper)?.on_task;
  return !!on && (on === lower || holds(on, lower));
};

/** What a task that has not started builds on, and which of the tasks it waits for keep it from starting. done: those that closed or merged. */
export function standing(db: DB, task: TaskRow, waits: readonly { id: string; done: boolean }[]): { on: string | null; waits: string[] } {
  return buildsOn(waits.map((w): Dep => {
    const t = q.task(db, w.id);
    if (!t || w.done) return { id: w.id, done: true, branch: false, out: false };
    const branch = t.repo === task.repo && t.base === task.base && clientOf(db, t) === clientOf(db, task)
      && !!one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'author'", t.id);
    return { id: w.id, done: false, branch, out: branch && isOut(db, t) };
  }), holdsBranch(db));
}

const clientOf = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.client;

/** Whether Callboard opens a draft of the task's work once its review converges. */
const drafts = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.delivery === 1 && draftAtConvergence(db, t) !== null;

/** Whether another task may start from this one's branch: its PR is open, or, where nothing opens a draft, its review converged. */
function isOut(db: DB, t: TaskRow): boolean {
  const pr = q.pr(db, t.id);
  if (pr ? pr.state === 'CLOSED' : drafts(db, t)) return false;
  return lastConverged(db, t) !== null;
}

/** What a task builds on, in words, for the item that says it can start: "it builds on demo.1's branch, whose PR #7 is open". */
export function buildsOnText(db: DB, on: string): string {
  const pr = q.pr(db, on);
  return `it builds on ${on}'s branch, whose ${pr ? `PR #${pr.number} is open` : 'review converged'}`;
}

/** What must happen on a task below before another can start from its branch. */
export const outText = (db: DB, on: string): string => `${on}'s ${drafts(db, q.task(db, on)!) ? 'draft PR to open' : 'review to converge'}`;

/** Where a new branch of the task starts when it builds on another's; null when it starts from its own base. */
export function startPoint(db: DB, task: TaskRow): { on: string; commit: string; text: string } | null {
  const waits = all<{ after: string }>(db, 'SELECT after FROM task_after WHERE task_id = ? ORDER BY at, after', task.id)
    .map((r) => ({ id: r.after, done: !!q.task(db, r.after)?.closed_at || q.pr(db, r.after)?.state === 'MERGED' }));
  const s = standing(db, task, waits);
  if (!s.on || s.waits.length) return null;
  const below = q.task(db, s.on)!;
  const commit = lastConverged(db, below)!;
  return { on: s.on, commit, text: `${below.branch} of ${s.on} at ${commit.slice(0, 10)}, where its review converged` };
}

/** Whether the first commit is one the second contains; false when this repository lacks either. */
const holds = (repo: string, a: string, b: string) => isAncestor(repo, a, b);

/**
 * The commit a stacked task's own changes start from: of the commits known of
 * the tasks it stood on since GitHub last showed a move, and where it left its
 * base, the one its commit contains that contains the others. Null when git
 * does not tell, as when neither of two contains the other.
 */
export function cutOf(db: DB, task: TaskRow, commit: string): string | null {
  const moves = movesOf(db, task.id);
  const known = new Set(moves.map((m) => m.target));
  for (const on of new Set(moves.map((m) => m.on_task).filter((x) => x !== null))) {
    for (const r of all<{ c: string }>(db, 'SELECT commit_sha AS c FROM submissions WHERE task_id = ? UNION SELECT commit_sha FROM rounds WHERE task_id = ?', on, on)) known.add(r.c);
  }
  const fork = forkPoint(task.repo, task.base, commit);
  if (fork) known.add(fork);
  const in_ = [...known].filter((c) => c && holds(task.repo, c, commit));
  return in_.find((c) => in_.every((x) => x === c || holds(task.repo, x, c))) ?? null;
}

/**
 * What a task's own changes are measured from, as a base for anything that
 * takes one: its cut while it is stacked, and its base branch otherwise.
 */
export function measuredFrom(db: DB, task: TaskRow, commit: string): string {
  return (moveOf(db, task.id) && cutOf(db, task, commit)) ?? task.base;
}

/** The branch the task's PR is to merge into, and those a pending move is leaving. */
export function baseOf(db: DB, task: TaskRow): { want: string; leaving: string[] } {
  const moves = movesOf(db, task.id);
  const [latest] = moves;
  const { below, task: on } = belowOf(db, latest);
  const want = prBase(below, on?.branch ?? task.base, task.base);
  if (!latest || (latest.settled_at && below !== 'merged')) return { want, leaving: [] };
  const branches = moves.map((m) => (m.on_task ? q.task(db, m.on_task)?.branch : undefined) ?? task.base);
  return { want, leaving: [...new Set([...branches, task.base])].filter((b) => b !== want) };
}

/** Whether a converged commit must be rebased before it goes anywhere. */
export function rebaseOwed(db: DB, task: TaskRow, commit: string): boolean {
  const m = moveOf(db, task.id);
  if (!m) return false;
  const { below } = belowOf(db, m);
  // Its base has the merge, and the move there is recorded once that is fetched.
  if (below === 'merged') return true;
  return owed({ below, target: m.target, standsOnTarget: holds(task.repo, m.target, commit), onlyChecked: false });
}

/** The task whose branch must be on GitHub, with the cut in it, before this one is pushed; null when none must. */
export function belowBranch(db: DB, task: TaskRow): TaskRow | null {
  return belowOf(db, moveOf(db, task.id)).task;
}

/** Whether what the task stands on changed and GitHub does not show it yet. */
export function movePending(db: DB, taskId: string): boolean {
  return moveOf(db, taskId)?.settled_at === null;
}

/** Whether the task builds on no other's branch, and GitHub shows that. */
export function atBottom(db: DB, taskId: string): boolean {
  const m = moveOf(db, taskId);
  return !m || (m.on_task === null && m.settled_at !== null);
}

/** Commits that Callboard itself checked in place of a reviewer, as a journal's close. */
function checkedOnly(db: DB, below: TaskRow, from: string, to: string): boolean {
  let commits: string[];
  try {
    if (!holds(below.repo, from, to)) return false;
    commits = execFileSync('git', ['rev-list', `${from}..${to}`], { cwd: below.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    return false;
  }
  const checked = new Set(all<{ c: string }>(db, "SELECT commit_sha AS c FROM submissions WHERE task_id = ? AND carry IN ('journal', 'notes')", below.id).map((r) => r.c));
  return commits.every((c) => checked.has(c));
}

/**
 * Records the next move of a stacked task when what it should stand on
 * changed: the task below converged on another commit, or merged, or the link
 * to it was cleared. fetch brings origin's base up to date first.
 */
export function restand(db: DB, task: TaskRow, fetch: () => void): void {
  const m = moveOf(db, task.id);
  if (!m || !m.on_task) return;
  const { below, task: on } = belowOf(db, m);
  const linked = one(db, 'SELECT 1 FROM task_after WHERE task_id = ? AND after = ?', task.id, m.on_task);
  if (below === 'merged' || !linked) {
    fetch();
    const tip = baseTip(task.repo, task.base);
    const merge = below === 'merged' ? q.pr(db, m.on_task)!.merge_commit : null;
    if (tip && (!merge || holds(task.repo, merge, tip.commit))) addMove(db, task.id, null, tip.commit);
    return;
  }
  if (below !== 'open') return;
  const target = lastConverged(db, on!);
  if (!target || target === m.target || checkedOnly(db, on!, m.target, target)) return;
  addMove(db, task.id, m.on_task, target);
}

/**
 * Settles the latest move once the converged commit stands where it asks and
 * GitHub has nothing older: the PR, as one poll showed it, or, with no PR, the
 * branch. headThere reads that branch's head; null when there is none.
 */
export function settleMove(db: DB, task: TaskRow, commit: string, headThere: () => string | null): void {
  const m = moveOf(db, task.id);
  if (!m || m.settled_at || rebaseOwed(db, task, commit) || !holds(task.repo, m.target, commit)) return;
  const pr = q.pr(db, task.id);
  if (pr) {
    if (pr.state !== 'OPEN' || !pr.polled_at || pr.polled_at < m.at || pr.head_oid !== commit || pr.base_ref !== baseOf(db, task).want) return;
  } else if (![commit, null].includes(headThere())) return;
  run(db, 'UPDATE stack_moves SET settled_at = ? WHERE id = ?', now(), m.id);
  logEvent(db, 'stack', `${task.id} stands on ${m.on_task ? `${m.on_task}'s branch` : 'its own base'} at ${m.target.slice(0, 10)}, as GitHub shows`, { task: task.id });
}
