// Which converged changes the advisor reads: gathers what the rules in
// src/core/routing.ts decide on, from the change's files, the tasks beside
// it, and its review.
import type { DB } from './db.ts';
import { all, q, type TaskRow } from './store.ts';
import { changedBetween, scopeDeclAt } from './scope.ts';
import { forkPoint } from './privacy.ts';
import { doneText, measuredFrom, moveOf, waitingFor } from './stackwork.ts';
import { isDocsTask } from './docs.ts';
import { prefsForTask } from './prefs.ts';
import { type AdvisorSetting, valueOf } from './core/prefs.ts';
import { type AdvisorPaths, matches } from './core/scope.ts';
import { pathFacts, type Route, SAMPLE_SIZE, secondOpinion, settledRoute } from './core/routing.ts';

/** The converged change the rules judge: its commit, how many review rounds had findings on the implementation, and the converging round's text. */
export interface ChangeAt {
  commit: string;
  findings: number;
  round: string;
}

/** What counts as no code where the repository declares nothing: two tasks that both change a README do not touch each other's work. */
const PLAIN_DOCS = ['docs/**', '**/*.md'];

export function decideRoute(db: DB, task: TaskRow, at: ChangeAt): Route & { sampled: boolean } {
  const setting = (valueOf(prefsForTask(db, task), 'advisor') ?? 'on') as AdvisorSetting;
  const { files, fork } = changeOf(db, task, at.commit);
  const decl = fork ? scopeDeclAt(task.repo, fork) : null;
  const paths = decl && !('error' in decl) ? decl.advisor ?? null : null;
  return settledRoute({
    setting, ...pathFacts(files, paths),
    linked: linkedTo(db, task), shared: sharedWith(db, task, files, paths),
    rounds: at.findings, docs: isDocsTask(db, task), reviewer: secondOpinion(at.round),
  }, task.id, sampleOpen(db, task));
}

/** The files a task's own commits change up to a commit, and where they start. */
function changeOf(db: DB, task: TaskRow, commit: string): { files: string[]; fork: string | null } {
  const fork = forkPoint(task.repo, measuredFrom(db, task, commit), commit);
  return { fork, files: fork ? changedBetween(task.repo, fork, commit) ?? [] : [] };
}

/** Whether the workspace's sample has a place for this task: one on its way holds its own, and one that failed gives it back. */
function sampleOpen(db: DB, task: TaskRow): boolean {
  return all(db, "SELECT DISTINCT task_id FROM briefings WHERE client = ? AND sampled = 1 AND status IN ('queued', 'briefing', 'written') AND task_id != ?", workspaceOf(db, task) ?? '', task.id).length < SAMPLE_SIZE;
}

const workspaceOf = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.client;

/** An open task this one builds on, or that builds on it, as words; null for none. */
function linkedTo(db: DB, task: TaskRow): string | null {
  const below = all<{ after: string }>(db, 'SELECT after FROM task_after WHERE task_id = ? ORDER BY at, after', task.id).map((r) => r.after);
  for (const id of [moveOf(db, task.id)?.on_task, ...below, ...waitingFor(db, task.id)]) {
    const t = id ? q.task(db, id) : undefined;
    if (!t || t.closed_at || doneText(db, t)) continue;
    // Shown in this task's workspace, which names no other's task.
    return workspaceOf(db, t) === workspaceOf(db, task) ? t.id : "another workspace's task";
  }
  return null;
}

/** A code file of this change that another open task of the workspace changes on its own branch. */
function sharedWith(db: DB, task: TaskRow, files: readonly string[], decl: AdvisorPaths | null): { file: string; task: string } | null {
  const plain = decl ? decl.skip.map((c) => c.paths) : [PLAIN_DOCS];
  const code = files.filter((f) => !plain.some((p) => matches(f, p)));
  if (!code.length) return null;
  const others = all<TaskRow>(db, `SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id
    WHERE i.client = ? AND i.lifecycle = 'active' AND t.repo = ? AND t.closed_at IS NULL AND t.id != ? ORDER BY t.created_at, t.rowid`, workspaceOf(db, task) ?? '', task.repo, task.id);
  for (const t of others) {
    // A task not started yet has no branch, and one whose work is in its base changes nothing beside this one.
    if (doneText(db, t)) continue;
    const theirs = changeOf(db, t, `refs/heads/${t.branch}`).files;
    const file = code.find((f) => theirs.includes(f));
    if (file) return { file, task: t.id };
  }
  return null;
}
