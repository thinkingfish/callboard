// What a repository's CI says about a PR's head, for the Check line: the
// pure rules. The PR poll (src/prwatch.ts) reads the head's GitHub Actions
// jobs from its checks, and each finished job's annotations; a job of the
// CI check names the commits it checked in a notice, which this reads.
//
// The notice is the job's own word for what it checked: a pull_request run
// checks out GitHub's merge of the PR's head into its base, and the job
// prints the two parents of that merge (.github/workflows/check.yml):
//
//   ::notice title=callboard check::head <sha> merged with base <sha>
//
// So the line can say which base CI's pass was on, and whether that is the
// PR's base as polled, which is what decides whether CI's pass stands in for
// the lead's check before merging.
import { duration } from './check.ts';

/** The title of the notice a CI check's job writes, naming what it checked. */
export const CHECKED_TITLE = 'callboard check';

/** One GitHub Actions job among a PR head's checks, as the poll read it. */
export interface ActionsJob {
  /** The job's check run id, which its annotations are read by. */
  id: string;
  /** The Actions run the job is in. */
  run: string;
  name: string;
  /** passed, failed, running, or how else it ended (cancelled, action_required, ...), lowercased. */
  result: string;
  startedAt: string | null;
  completedAt: string | null;
}

/** The commits a CI job checked: the PR's head merged into its base at this commit. */
export interface Checked {
  head: string;
  base: string;
}

/**
 * A job with what its notice says it checked: the commits, null for a
 * finished job that wrote none (a job of another workflow), or absent while
 * it is unread (running, or gh would not give its annotations).
 */
export interface CiJob extends ActionsJob {
  checked?: Checked | null;
}

const NOTICE = /^head ([0-9a-f]{40}|[0-9a-f]{64}) merged with base ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** The commits a job's annotations (gh api .../check-runs/<id>/annotations) say it checked, or null when no notice says. */
export function readCheckedNotice(annotations: unknown): Checked | null {
  if (!Array.isArray(annotations)) return null;
  for (const a of annotations as Record<string, unknown>[]) {
    if (a?.['annotation_level'] !== 'notice' || a['title'] !== CHECKED_TITLE) continue;
    const m = NOTICE.exec(String(a['message'] ?? '').trim());
    if (m) return { head: m[1]!, base: m[2]! };
  }
  return null;
}

/** The PR the line is about, as last polled. */
export interface CiTarget {
  number: number;
  head: string;
  base: string;
  baseRef: string;
}

/**
 * The CI part of a PR's Check line: the latest run of the CI check on the
 * polled head, how each of its jobs ended and how long each took, and
 * whether its pass stands in for the check before merging: only a pass of
 * every job, on the polled head merged into the polled base, and only if
 * both still hold when the lead merges. Null when no job on the head is the
 * CI check's and none is running (a repository without the check, or a head
 * CI has not reached).
 */
export function ciSentence(jobs: CiJob[], t: CiTarget): string | null {
  const ours = jobs.filter((j) => j.checked);
  if (!ours.length) {
    return jobs.some((j) => j.result === 'running') ? 'CI: GitHub Actions jobs are running on this head; what CI checked is read once they finish.' : null;
  }
  // The latest run: run ids grow, and a run started again later (a new pull_request event on the same head) has a larger one.
  const run = ours.map((j) => j.run).sort((a, b) => Number(b) - Number(a))[0]!;
  const inRun = jobs.filter((j) => j.run === run);
  const checked = ours.find((j) => j.run === run)!.checked!;
  const on = `${checked.head === t.head ? 'it' : checked.head.slice(0, 12)} merged with ${t.baseRef} at ${checked.base.slice(0, 12)}`;
  const each = inRun.map((j) => `${j.name} ${j.result}${j.startedAt && j.completedAt ? ` in ${duration(Date.parse(j.completedAt) - Date.parse(j.startedAt))}` : ''}`).join(', ');
  const what = `run ${run}: ${each}`;
  const differ = inRun.find((j) => j.checked && (j.checked.head !== checked.head || j.checked.base !== checked.base));
  if (differ) return `CI: the jobs of run ${run} say they checked different commits (${differ.name}: ${differ.checked!.head.slice(0, 12)} merged with ${differ.checked!.base.slice(0, 12)}), so CI does not stand in for the check before merging.`;
  const failed = inRun.filter((j) => j.result === 'failed');
  if (failed.length) return `CI failed on ${on} (${what}); gh run view ${run} --log-failed shows why.`;
  if (inRun.some((j) => j.result === 'running')) return `CI is running on ${on} (${what}).`;
  const other = inRun.filter((j) => j.result !== 'passed');
  if (other.length) return `CI did not pass on ${on} (${what}), so it does not stand in for the check before merging.`;
  if (checked.head !== t.head) return `CI passed on ${on} (${what}), which is not the PR's head as polled, so it does not stand in for the check before merging.`;
  if (checked.base !== t.base) {
    return `CI passed on ${on} (${what}), not on its base as polled, ${t.baseRef} at ${t.base.slice(0, 12)}, so it does not stand in for the check before merging; ` +
      'CI runs again on the PR\'s next push, merged with its base then.';
  }
  return `CI passed on ${on} (${what}), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view ${t.number} --json headRefOid,baseRefOid must show headRefOid ${t.head} and baseRefOid ${t.base}.`;
}
