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
// PR's base as polled (its base branch's tip on GitHub), which is what decides whether CI's pass stands in for
// the lead's check before merging.
//
// The CI check is a repository's workflow named check, whatever its jobs
// are called: Callboard's runs two (unit and CLI, end-to-end), another
// repository's may run one. Every job of its latest run counts, and the run
// stands in only once GitHub says it ended, since a job that waits on
// another (needs:) may not be among the head's checks until it is queued.
import { confirmPr, duration, tipCommand } from './check.ts';

/** The title of the notice a CI check's job writes, naming what it checked. */
export const CHECKED_TITLE = 'callboard check';

/**
 * The CI check's workflow, as .github/workflows/check.yml names it, here and
 * in each repository whose CI Callboard reads (test/ci.test.ts holds
 * Callboard's own to it). CI stands in for the check before merging only
 * when every job of its run passed.
 */
export const CI_WORKFLOW = 'check';

/** One GitHub Actions job among a PR head's checks, as the poll read it. */
export interface ActionsJob {
  /** The job's check run id, which its annotations are read by. */
  id: string;
  /** The Actions run the job is in. */
  run: string;
  name: string;
  /** The workflow the job is in. */
  workflow: string | null;
  /** passed (a success), failed, running, or how else it ended (skipped, neutral, cancelled, ...), lowercased. */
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
 * finished job that wrote none, or absent while it is unread (running, or gh
 * would not give its annotations); and runEnded, true once gh said the job's
 * run ended, after the job finished (runToRead), absent until then.
 */
export interface CiJob extends ActionsJob {
  checked?: Checked | null;
  runEnded?: true;
}

const NOTICE = /^head ([0-9a-f]{40}|[0-9a-f]{64}) merged with base ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether a job is one of the CI check's: any job of its workflow. */
export function isCiJob(j: Pick<ActionsJob, 'workflow'>): boolean {
  return j.workflow === CI_WORKFLOW;
}

/** The latest run of the CI check among jobs, and each of its jobs by its latest attempt: a job run again in the same run is a new check run. */
function latestRun<J extends ActionsJob>(jobs: J[]): { run: string; latest: J[] } | null {
  const ci = jobs.filter(isCiJob);
  if (!ci.length) return null;
  // The latest run, whether or not its jobs have finished: run ids grow, and a run started again later (a new pull_request event on the same head) has a larger one.
  const run = ci.map((j) => j.run).sort((a, b) => Number(b) - Number(a))[0]!;
  const latest = new Map<string, J>();
  for (const j of ci.filter((x) => x.run === run)) {
    const had = latest.get(j.name);
    if (!had || Number(j.id) > Number(had.id)) latest.set(j.name, j);
  }
  return { run, latest: [...latest.values()] };
}

/**
 * The run whose end the poll asks gh for (gh api repos/<o>/<r>/actions/runs/<run>):
 * the latest run of the CI check, once each of its jobs' latest attempt has
 * finished and while one of them has no word that the run ended since it
 * finished. Null when there is none to ask about.
 */
export function runToRead(jobs: CiJob[]): string | null {
  const r = latestRun(jobs);
  if (!r || r.latest.some((j) => j.result === 'running') || r.latest.every((j) => j.runEnded)) return null;
  return r.run;
}

/** Whether gh's answer for an Actions run (gh api repos/<o>/<r>/actions/runs/<run>) says it ended. */
export function runEndedIn(json: unknown): boolean {
  return (json as Record<string, unknown> | null)?.['status'] === 'completed';
}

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
  /** owner/name of the repository the PR is in. */
  repo: string;
  head: string;
  /** Its base branch's tip on GitHub as polled, which is what a merge takes: not gh's baseRefOid, which GitHub does not move with the branch. */
  base: string;
  baseRef: string;
}

/**
 * The CI part of a PR's Check line: the latest run of the CI check on the
 * polled head, how each of its jobs ended and how long each took, and
 * whether its pass stands in for the check before merging: only when the
 * run ended and every job of it passed, and each names the polled head
 * merged into the polled base, and only if both still hold when the lead
 * merges.
 * Null when no job on the head is the CI check's (a repository without the
 * check, or a head CI has not reached).
 */
export function ciSentence(jobs: CiJob[], t: CiTarget): string | null {
  const r = latestRun(jobs);
  if (!r) return null;
  const { run, latest: inRun } = r;
  const each = inRun.map((j) => `${j.name} ${j.result}${j.startedAt && j.completedAt ? ` in ${duration(Date.parse(j.completedAt) - Date.parse(j.startedAt))}` : ''}`).join(', ');
  const what = `run ${run}: ${each}`;
  const named = inRun.filter((j) => j.checked);
  const checked = named[0]?.checked ?? null;
  const differ = named.find((j) => j.checked!.head !== checked!.head || j.checked!.base !== checked!.base);
  if (differ) return `CI: the jobs of run ${run} say they checked different commits (${differ.name}: ${differ.checked!.head.slice(0, 12)} merged with ${differ.checked!.base.slice(0, 12)}), so CI does not stand in for the check before merging.`;
  const on = checked ? `${checked.head === t.head ? 'it' : checked.head.slice(0, 12)} merged with ${t.baseRef} at ${checked.base.slice(0, 12)}` : 'this head';
  if (inRun.some((j) => j.result === 'failed')) return `CI failed on ${on} (${what}); gh run view ${run} --log-failed shows why.`;
  if (inRun.some((j) => j.result === 'running')) return `CI is running on ${on} (${what})${checked ? '' : '; what it checks is read once a job finishes'}.`;
  if (inRun.some((j) => j.result !== 'passed')) return `CI did not pass on ${on} (${what}), so it does not stand in for the check before merging.`;
  // Every job seen passed, but a job that waits on another may not be among the head's checks until it is queued: only the run's end says none is left.
  if (inRun.some((j) => !j.runEnded)) return `CI passed on ${on} so far (${what}), but run ${run} has not ended as last polled, and a job of it may yet start, so it does not stand in for the check before merging.`;
  const unnamed = inRun.filter((j) => !j.checked);
  if (unnamed.length) {
    const why = unnamed.map((j) => j.checked === null ? `${j.name} names no commits it checked` : `what ${j.name} checked is not read yet`).join(', and ');
    return `CI passed on ${on} (${what}), but ${why}, so it does not stand in for the check before merging.`;
  }
  if (checked!.head !== t.head) return `CI passed on ${on} (${what}), which is not the PR's head as polled, so it does not stand in for the check before merging.`;
  if (checked!.base !== t.base) {
    return `CI passed on ${on} (${what}), not on its base as polled, ${t.baseRef} at ${t.base.slice(0, 12)}, so it does not stand in for the check before merging; ` +
      'CI runs again on the PR\'s next push, merged with its base then.';
  }
  return `CI passed on ${on} (${what}), so it stands in for the check before merging if both still hold when you merge: ` +
    `${confirmPr(t.number, t.head, t.baseRef)}, and ${tipCommand(t.repo, t.baseRef)} must show ${t.base}.`;
}
