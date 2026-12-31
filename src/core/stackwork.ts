// What a task of a stack stands on: pure rules. A task that depends on
// another builds on its branch before that merges, its PR goes into that
// branch, and it rebases when what it should stand on changes.
// src/stackwork.ts reads the facts.

/** A task that another depends on. */
export interface Dep {
  id: string;
  /** Closed, or merged into its base. */
  done: boolean;
  /** It has a branch the other can build on: a pair task in the same repository, with the same base. */
  branch: boolean;
  /** The other may start from it: its PR is open, or, where drafts are off, its review converged. */
  out: boolean;
}

/** The task below: none when the task stands on its own base; closed is without a merge. */
export type Below = 'none' | 'open' | 'merged' | 'closed';

export interface Standing {
  below: Below;
  /** The commit it should stand on; null while there is none. */
  target: string | null;
  /** Its branch contains the target. */
  standsOnTarget: boolean;
  /** Callboard checked every commit between the cut and the target itself, as it does a journal's close. */
  onlyChecked: boolean;
}

/**
 * Which task's branch a task builds on, and which tasks it waits for before it
 * can start. A branch has one base, so of several tasks it depends on, it
 * builds on the one whose branch holds all the others that have one; with no
 * such task it waits until they are done but for one. holds says whether a
 * task builds on another, directly or through others.
 */
export function buildsOn(deps: readonly Dep[], holds: (upper: string, lower: string) => boolean): { on: string | null; waits: string[] } {
  const open = deps.filter((d) => !d.done);
  const branches = open.filter((d) => d.branch);
  const top = branches.find((d) => branches.every((x) => x === d || holds(d.id, x.id)));
  if (!top) return { on: null, waits: open.map((d) => d.id) };
  return { on: top.id, waits: open.filter((d) => (d === top ? !d.out : !holds(top.id, d.id))).map((d) => d.id) };
}

/** Whether a branch must be rebased before it is reviewed again or pushed. */
export function owed(s: Standing): boolean {
  if (s.target === null || s.standsOnTarget) return false;
  // The developer decides first: drop the task below, or reopen it.
  if (s.below === 'closed') return false;
  return s.below !== 'open' || !s.onlyChecked;
}

/** The branch a task's PR should merge into now. */
export function prBase(below: Below, belowBranch: string, base: string): string {
  return below === 'open' || below === 'closed' ? belowBranch : base;
}

/** A rebase a commit owes, as the prompts and refusals tell its author. */
export interface OwedRebase {
  /** The move that asks for it. */
  move: number;
  /** The commit to rebase, the one to rebase it onto, and the cut; no cut when git does not tell. */
  old: string;
  onto: string;
  cut: string | null;
  /** Why, as a sentence. */
  why: string;
  /** What changed below since the cut: its commits, "abc1234 Subject", and files; null when that is the base, or no change of the same task. */
  changed: { commits: string[]; files: string[] } | null;
  /** The files the rebase will conflict in; null when git could not say. */
  conflicts: string[] | null;
}
