// What waits on CI where a repository has it run the full check
// (check.full, ciDecides in src/prefs.ts), and what a session is told of it.
// The pure rules, such as what CI says of a head, are in src/core/ci.ts.
import { type CiTasks, commonGitDir, readCiTasks, writeCiTasks } from './check.ts';
import { getSetting, setSetting, type DB } from './db.ts';
import { ciDecides } from './prefs.ts';
import type { CiPass } from './core/ci.ts';
import { ciPassed } from './prwatch.ts';
import { all, one, q, type TaskRow } from './store.ts';

/** The git directories a pass last listed tasks in, so a list no task needs any more is taken away. */
const LISTED = 'ci_tasks_listed';

/** Where CI runs the task's full check, the commit it last passed on in full, which a journal's close builds on; else null. */
export function ciPassFor(db: DB, task: TaskRow): CiPass | null {
  const pr = q.pr(db, task.id);
  return pr && ciDecides(db, task) ? ciPassed(pr) : null;
}

/**
 * A pass's part: lists, in each repository's common git directory, the open
 * tasks whose full check CI runs and the commit CI last passed on, for
 * callboard check and submit, which run where this database cannot be read.
 * Asks git nothing while no repository chose CI.
 */
export function noteCiTasks(db: DB): void {
  const before = JSON.parse(getSetting(db, LISTED, '[]')) as string[];
  const chosen = one(db, "SELECT 1 FROM prefs WHERE key = 'check.full' AND value = 'ci'") !== undefined;
  if (!chosen && !before.length) return;
  const lists = new Map<string, CiTasks>(before.map((dir) => [dir, {}]));
  const open = chosen ? all<TaskRow>(db, "SELECT t.* FROM tasks t WHERE t.closed_at IS NULL AND EXISTS (SELECT 1 FROM participants p WHERE p.task_id = t.id AND p.role = 'author') ORDER BY t.id") : [];
  for (const t of open) {
    if (!ciDecides(db, t)) continue;
    const dir = commonGitDir(t.repo);
    if (!dir) continue;
    lists.set(dir, { ...lists.get(dir), [t.id]: { passed: ciPassFor(db, t) } });
  }
  for (const [dir, tasks] of lists) if (JSON.stringify(readCiTasks(dir)) !== JSON.stringify(tasks)) writeCiTasks(dir, tasks);
  const now = JSON.stringify([...lists].filter(([, tasks]) => Object.keys(tasks).length).map(([dir]) => dir));
  if (now !== JSON.stringify(before)) setSetting(db, LISTED, now);
}
