// Whether a task's work is merged into its base, as the repository's refs
// show it: the reads for mergedDecision (src/core/merged.ts). What GitHub says
// of its PR counts too; doneText in src/stackwork.ts asks both.
import { mergedDecision } from './core/merged.ts';
import type { DB } from './db.ts';
import { execFileSync } from './spawn.ts';
import { one, q, type TaskRow } from './store.ts';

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
 * once it is pulled or fetched. A squash merge leaves no ancestry: only its
 * PR shows it. onOrigin: only origin's copy counts, where there is one. The
 * decision is mergedDecision.
 */
export function mergedInto(db: DB, t: TaskRow, onOrigin = false): string | null {
  // The latest round, placed by how many rounds were recorded (what a submission's rounds_before counts), not by its number: a round abandoned under its claim leaves a gap in the numbers.
  const round = one<{ commit_sha: string; k: number }>(db, 'SELECT commit_sha, (SELECT COUNT(*) FROM rounds WHERE task_id = ?) AS k FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', t.id, t.id);
  const sub = q.latestSubmission(db, t.id);
  const has = (ref: string) => gitOk(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return mergedDecision({
    round: round ? { n: round.k, commit: round.commit_sha } : null,
    submission: sub ? { commit: sub.commit_sha, roundsBefore: sub.rounds_before } : null,
    report: !!q.currentReport(db, t.id),
  }, t.base, {
    branchTip: () => gitOut(t.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}^{commit}`]),
    has: (ref) => has(ref) && !(onOrigin && ref.startsWith('refs/heads/') && has(`refs/remotes/origin/${t.base}`)),
    isAncestor: (commit, ref) => gitOk(t.repo, ['merge-base', '--is-ancestor', commit, ref]),
  });
}
