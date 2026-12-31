// Which files a merge would conflict on, read with git merge-tree, which
// writes objects but touches no checkout, index, or ref: a branch against its
// base (the prompts src/engine.ts writes), and an open PR against the other
// open PRs of its workspace (status's Check line). Nothing here fetches.
// What git cannot tell is unknown, and is never said to be a conflict.
import type { DB } from './db.ts';
import { exactGit, execFileSync } from './spawn.ts';
import { all, one, type PrRow, type TaskRow } from './store.ts';
import { moveOf, sameLine } from './stackwork.ts';
import { fileNames } from './core/conflicts.ts';

export type MergeTry = { kind: 'clean'; tree: string } | { kind: 'conflict'; files: string[]; /** What git could make of it, with the conflicts marked in those files. */ tree: string } | { kind: 'unknown' };

/**
 * What merging two commits would do. from: the commit to take as their merge
 * base: then it is what rebasing theirs' commits since that one onto ours gives.
 */
export function tryMerge(repo: string, ours: string, theirs: string, from?: string): MergeTry {
  try {
    const out = execFileSync('git', ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ...(from ? [`--merge-base=${from}`] : []), ours, theirs], { cwd: repo, env: exactGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
    return { kind: 'clean', tree: out.split('\0')[0]!.trim() };
  } catch (e) {
    // Status 1 is a conflict: the tree git could make, then each file that conflicts. Any other is a failure to try, as of a git older than 2.38.
    const { status, stdout } = e as { status?: number | null; stdout?: string };
    if (status !== 1) return { kind: 'unknown' };
    const [tree, ...rest] = (stdout ?? '').split('\0');
    const files = rest.filter(Boolean);
    return tree && files.length ? { kind: 'conflict', files, tree: tree.trim() } : { kind: 'unknown' };
  }
}

/** The commit a ref names, or null. */
export function commitAt(repo: string, ref: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** The tip of a base branch, and the name to merge it by: origin's as last fetched, else the local branch. */
export function baseTip(repo: string, base: string): { commit: string; name: string } | null {
  for (const [ref, name] of [[`refs/remotes/origin/${base}`, `origin/${base}`], [`refs/heads/${base}`, base]] as const) {
    const commit = commitAt(repo, ref);
    if (commit) return { commit, name };
  }
  return null;
}

/**
 * What the lead reads of a PR that conflicts with other open PRs of the
 * workspace into the same base in the end, but for those it builds on or that build on it, at their heads as polled; null when none
 * does. A PR that conflicts with the base itself is left out, as that is told
 * already, and so is one whose head is not in this repository. Whether the
 * second to merge will conflict depends on where each left the base too, so
 * this says only that it may.
 */
export function otherPrConflicts(db: DB, task: TaskRow, pr: PrRow): string | null {
  // The PR of a task that is closed, or whose initiative is, is mostly as last polled: watchPrs reads a closed one's only while its merge may matter (closedRead).
  const watched = one(db, "SELECT 1 FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ? AND t.closed_at IS NULL AND i.lifecycle = 'active'", task.id);
  if (!watched || pr.state !== 'OPEN' || pr.mergeable === 'CONFLICTING' || !pr.head_oid || !pr.base_ref) return null;
  // A PR in a stack goes into the branch below it for now, and into its task's base in the end.
  const base = moveOf(db, task.id) ? task.base : pr.base_ref;
  const others = all<{ task_id: string; number: number; head_oid: string }>(db,
    `SELECT p.task_id, p.number, p.head_oid FROM prs p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE i.client = (SELECT client FROM initiatives WHERE id = ?) AND lower(p.repo) = lower(?) AND p.number <> ?
       AND CASE WHEN EXISTS (SELECT 1 FROM stack_moves m WHERE m.task_id = t.id) THEN t.base ELSE p.base_ref END = ?
       AND t.closed_at IS NULL AND i.lifecycle = 'active'
       AND p.state = 'OPEN' AND p.head_oid IS NOT NULL AND COALESCE(p.mergeable, '') <> 'CONFLICTING' ORDER BY p.number`,
    task.initiative_id, pr.repo, pr.number, base).filter((o) => !sameLine(db, task.id, o.task_id));
  const notes = others.flatMap((o) => {
    const m = tryMerge(task.repo, pr.head_oid!, o.head_oid);
    return m.kind === 'conflict' ? [`open PR #${o.number} (${o.task_id}) in ${fileNames(m.files)}`] : [];
  });
  return notes.length ? `PR #${pr.number} conflicts with ${notes.join('; and with ')}: once one of them merges, the other may conflict with ${base}.` : null;
}
