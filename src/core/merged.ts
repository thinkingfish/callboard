// Whether a task's work is merged into its base: the decision, apart from the
// database and git that src/merged.ts (mergedInto) reads it from. Pure: the
// caller answers each question about refs, and none is asked unless needed.

/**
 * The work a task recorded: its latest round and latest submission, and
 * whether it has a report. A round's n is how many rounds were recorded up
 * to and including it, the count a submission's roundsBefore is taken in:
 * its number, unless a round was abandoned under its claim.
 */
export interface RecordedWork {
  round: { n: number; commit: string } | null;
  submission: { commit: string; roundsBefore: number } | null;
  report: boolean;
}

/** The questions the decision asks of the repository. */
export interface Refs {
  /** The commit the task's branch points at, or null when the branch is gone. */
  branchTip: () => string | null;
  /** Whether a ref exists, such as refs/heads/main. */
  has: (ref: string) => boolean;
  /** Whether a commit is an ancestor of a ref (or the commit the ref points at). */
  isAncestor: (commit: string, ref: string) => boolean;
}

/**
 * The newest revision the task recorded: its latest submission when that
 * was made after its latest round (a submission made after round n has
 * roundsBefore >= n), and its latest round otherwise.
 */
export function newestRecorded(w: RecordedWork): string | null {
  if (w.submission && (!w.round || w.submission.roundsBefore >= w.round.n)) return w.submission.commit;
  return w.round?.commit ?? null;
}

/**
 * "merged into <base>" when the branch tip is in the local base branch or
 * origin's copy of it (checked in that order), else null. With the branch
 * gone, the newest recorded revision stands for it. Only a task with work
 * recorded (a submission, a round, or a report) can have merged; an empty
 * branch is in its base from the start.
 */
export function mergedDecision(w: RecordedWork, base: string, refs: Refs): string | null {
  if (!w.round && !w.submission && !w.report) return null;
  const tip = refs.branchTip() ?? newestRecorded(w);
  if (!tip) return null;
  for (const ref of [`refs/heads/${base}`, `refs/remotes/origin/${base}`]) {
    if (!refs.has(ref)) continue;
    if (refs.isAncestor(tip, ref)) return `merged into ${ref.replace(/^refs\/(heads|remotes)\//, '')}`;
  }
  return null;
}
