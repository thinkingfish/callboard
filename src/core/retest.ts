// Which runs of CI Callboard asks for by itself, where CI runs the full check
// and a PR's base moved (src/retest.ts): the pure rules. They read what the
// last polls said of a repository's PRs, the runs asked for so far, and each
// base branch's tip, and say what to ask for now and what each PR waits for.
//
// For each base branch, with the PRs that are ready to merge in the order of
// the merge line (src/core/mergeline.ts): the first one on the base; the second one
// after the first (a stacked run), of those the line does not hold up; then
// every other on the base, the second included. A run is asked for once for each PR's head, base, and commit
// merged first, whatever became of it. Two PRs on one head each have their
// own: a run is its task's, which is told of it and whose close cancels it.
import type { AskedOutcome } from './cirun.ts';

/** The most of Callboard's runs in progress in one repository: the rest of the account's jobs stay for pushes. */
export const RUNS_AT_ONCE = 2;

/** How CI stands on a PR's head merged with its base as polled, by whichever run decides; going: that run has not ended. */
export type Result = AskedOutcome | 'going';

export interface RetestPr {
  task: string;
  number: number;
  head: string;
  /** The branch it merges into, and that branch's tip as this PR's own poll saw it. */
  baseRef: string;
  base: string;
  /** Its place in the order the repository's PRs are to merge; Infinity while it has none. */
  place: number;
  /** Whether the merge line holds it up until somebody acts on it, so that others merge before it; asked only of those that may be one of the first two. */
  held: () => boolean;
  /** What has to happen before it is ready, following "once"; null when it is. */
  wait: string | null;
  /** Null when nothing says how CI stands on that head and base. */
  result: Result | null;
}

/** A run asked for, whoever asked. */
export interface RetestRun {
  /** The task it was asked for, the only one it says anything of. */
  task: string;
  head: string;
  base: string;
  baseRef: string;
  /** The commit merged into the base first; null for none. */
  after: string | null;
  /** The tree that gave, as every job of the run names it. */
  tree: string | null;
  outcome: AskedOutcome | null;
}

/** What GitHub says a base branch's tip is. */
export interface BaseCommit {
  parents: string[];
  tree: string;
}

/** A base branch's tip, and what it is: null while that has not been read, 'unknown' once Callboard gave up reading it. */
export interface Tip {
  commit: string;
  is: BaseCommit | 'unknown' | null;
}

/**
 * What a stacked run on another base says of the tip:
 * - match: the tip has the tested base as its one parent and exactly the tree
 *   the run gave the first merge, so the second merge has the same inputs,
 *   and the run's result is one on the tip;
 * - may: it still runs, and the tip has that parent;
 * - unread: what the tip is has not been read;
 * - none: it says nothing of it.
 */
export function stackedOn(r: Pick<RetestRun, 'base' | 'tree' | 'outcome'>, is: Tip['is']): 'match' | 'may' | 'unread' | 'none' {
  if (r.outcome !== null && (r.tree === null || (r.outcome !== 'passed' && r.outcome !== 'failed'))) return 'none';
  if (is === null) return 'unread';
  if (is === 'unknown' || is.parents.length !== 1 || is.parents[0] !== r.base) return 'none';
  if (r.outcome === null) return 'may';
  return r.tree === is.tree ? 'match' : 'none';
}

/** The tip of each base branch: the one the latest poll of a PR into it saw. Each PR's row has its own copy, and two can differ for a while. */
export function tipsOf(prs: { baseRef: string; base: string; polledAt: string }[]): Map<string, string> {
  const latest = new Map<string, { base: string; polledAt: string }>();
  for (const p of prs) if (!latest.has(p.baseRef) || p.polledAt >= latest.get(p.baseRef)!.polledAt) latest.set(p.baseRef, p);
  return new Map([...latest].map(([ref, p]) => [ref, p.base]));
}

export interface RetestAsk {
  task: string;
  base: string;
  /** The task whose PR's head is merged first; null for none. */
  after: string | null;
}

export interface Retests {
  /** What to ask for now, in order. */
  ask: RetestAsk[];
  /** What each PR without a result on its base waits for, by task, following "once"; null: nothing, it is asked for now. */
  waits: Map<string, string | null>;
}

const ENDED_BADLY: Result[] = ['failed', 'cancelled', 'lost', 'unreadable', 'refused'];

/** The PRs in the order they are to merge. */
const inOrder = (prs: RetestPr[]) => [...prs].sort((a, b) => (a.place === b.place ? a.number - b.number : a.place - b.place));

/**
 * What to ask for in one repository. inProgress: the requests of Callboard's
 * there that have not ended, sent or not, so those made on demand go first.
 * stopped: GitHub refused a request, and none on demand has started since.
 */
export function nextRetests(o: { repo: string; prs: RetestPr[]; runs: RetestRun[]; tips: Map<string, Tip>; inProgress: number; stopped: boolean }): Retests {
  const waits = new Map<string, string | null>();
  const wanted: RetestAsk[][] = [[], [], []];
  const asked = (p: RetestPr, base: string, after: string | null) => o.runs.some((r) => r.task === p.task && r.head === p.head && r.base === base && r.after === after);
  const order = inOrder(o.prs);
  for (const p of order) if (p.wait !== null && p.result === null) waits.set(p.task, p.wait);
  for (const [ref, tip] of o.tips) {
    const ready = order.filter((p) => p.wait === null && p.baseRef === ref);
    // One that is held up is tested by itself below, which may be what it needs, and the first two are those that merge before it.
    const sound = (p: RetestPr) => !ENDED_BADLY.includes(p.result!) && !p.held();
    const first = ready.find(sound);
    // One on the first's own head has nothing to add to it.
    const second = first && ready.slice(ready.indexOf(first) + 1).find((p) => p.head !== first.head && sound(p));
    if (first && second && !asked(second, tip.commit, first.head)) wanted[1]!.push({ task: second.task, base: tip.commit, after: first.task });
    for (const p of ready) {
      if (p.result !== null || asked(p, tip.commit, null)) continue;
      const stacked = o.runs.filter((r) => r.task === p.task && r.head === p.head && r.after !== null && r.baseRef === ref && r.base !== tip.commit).map((r) => stackedOn(r, tip.is));
      if (stacked.includes('unread')) waits.set(p.task, `GitHub has said what ${ref}'s new commit is, which an earlier run may have tested`);
      else if (stacked.includes('may')) waits.set(p.task, `the run of it after the PR that has merged has ended, which may count for ${ref} as it is now`);
      else wanted[p === first ? 0 : 2]!.push({ task: p.task, base: tip.commit, after: null });
    }
  }
  const all = wanted.flat();
  const ask = o.stopped ? [] : all.slice(0, Math.max(0, RUNS_AT_ONCE - o.inProgress));
  for (const w of all) {
    if (w.after !== null) continue;
    waits.set(w.task, ask.includes(w) ? null : o.stopped ? 'a run someone asks for has started, since GitHub refused the last request here'
      : `a place is free: ${RUNS_AT_ONCE} of its runs are in progress in ${o.repo}`);
  }
  return { ask, waits };
}
