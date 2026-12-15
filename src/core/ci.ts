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
// repository's may run one. The head's checks show the jobs of its latest
// run as far as they have got: a job that waits on another (needs:) may not
// be among them until it is queued, and two jobs may share a name. So the
// run stands in only once it ended in success, and on the jobs gh lists for
// its latest attempt then, each by its id (readEndedRun, withEndedRun).
import { confirmPr, duration, tipCommand } from './check.ts';

/** The title of the notice a CI check's job writes, naming what it checked. */
export const CHECKED_TITLE = 'callboard check';

/**
 * The CI check's workflow, as .github/workflows/check.yml names it, here and
 * in each repository whose CI Callboard reads (test/ci.test.ts holds
 * Callboard's own to it). CI stands in for the check before merging only
 * when its run ended in success and every job of it passed.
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
 * would not give its annotations); and runConclusion, its run's conclusion
 * (success, failure, ...), on each job gh listed for the run's latest
 * attempt once the run ended (withEndedRun), absent on any other job.
 */
export interface CiJob extends ActionsJob {
  checked?: Checked | null;
  runConclusion?: string;
}

/** A run that ended: its conclusion, and every job of its latest attempt, as gh lists them. */
export interface EndedRun {
  conclusion: string;
  jobs: ActionsJob[];
}

const NOTICE = /^head ([0-9a-f]{40}|[0-9a-f]{64}) merged with base ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether a job is one of the CI check's: any job of its workflow. */
export function isCiJob(j: Pick<ActionsJob, 'workflow'>): boolean {
  return j.workflow === CI_WORKFLOW;
}

/**
 * The latest run of the CI check among jobs, and its jobs: once it ended,
 * the jobs gh listed for its latest attempt (ended), each by its id; until
 * then, what the head's checks show of it, each name by its latest attempt
 * (a job run again in the same run is a new check run), which never stands
 * in. A job of the run newer than every one gh listed is of an attempt
 * started since it ended, which is running again.
 */
function latestRun(jobs: CiJob[]): { run: string; inRun: CiJob[]; ended: string | null } | null {
  const ci = jobs.filter(isCiJob);
  if (!ci.length) return null;
  // The latest run, whether or not its jobs have finished: run ids grow, and a run started again later (a new pull_request event on the same head) has a larger one.
  const run = ci.map((j) => j.run).sort((a, b) => Number(b) - Number(a))[0]!;
  const ofRun = ci.filter((x) => x.run === run);
  const listed = ofRun.filter((j) => j.runConclusion !== undefined);
  const newest = Math.max(...listed.map((j) => Number(j.id)));
  if (listed.length && !ofRun.some((j) => j.runConclusion === undefined && Number(j.id) > newest)) return { run, inRun: listed, ended: listed[0]!.runConclusion! };
  const latest = new Map<string, CiJob>();
  for (const j of ofRun) {
    const had = latest.get(j.name);
    if (!had || Number(j.id) > Number(had.id)) latest.set(j.name, j);
  }
  return { run, inRun: [...latest.values()], ended: null };
}

/**
 * The run the poll asks gh about (gh api repos/<o>/<r>/actions/runs/<run>,
 * then its jobs): the latest run of the CI check, once each job the head's
 * checks show of it has finished, until gh has listed its jobs as ended.
 * Null when there is none to ask about.
 */
export function runToRead(jobs: CiJob[]): string | null {
  const r = latestRun(jobs);
  if (!r || r.ended !== null || r.inRun.some((j) => j.result === 'running')) return null;
  return r.run;
}

/** Whether gh's answer for an Actions run (gh api repos/<o>/<r>/actions/runs/<run>) says it ended. */
export function runEndedIn(json: unknown): boolean {
  return (json as Record<string, unknown> | null)?.['status'] === 'completed';
}

/** A job's result from its conclusion as the Actions API gives it (lowercased), in ActionsJob's terms. */
const FAILED = ['failure', 'timed_out', 'startup_failure'];

/**
 * The run that ended, from gh's answer for it (gh api
 * repos/<o>/<r>/actions/runs/<run>) and the pages of its jobs (.../jobs?filter=latest,
 * with --paginate --slurp): null unless it ended, and every job listed is of
 * its latest attempt and finished, so the list is all of that attempt.
 */
export function readEndedRun(run: unknown, pages: unknown): EndedRun | null {
  const r = run as Record<string, unknown> | null;
  if (!runEndedIn(r) || typeof r!['conclusion'] !== 'string') return null;
  const listed = (Array.isArray(pages) ? pages : [pages]).flatMap((p) => (p as Record<string, unknown> | null)?.['jobs'] ?? []);
  if (!Array.isArray(listed) || !listed.length) return null;
  const jobs: ActionsJob[] = [];
  for (const j of listed as Record<string, unknown>[]) {
    if (j?.['status'] !== 'completed' || j['run_attempt'] !== r!['run_attempt'] || String(j['run_id']) !== String(r!['id'])) return null;
    const conclusion = String(j['conclusion'] ?? 'no result').toLowerCase();
    jobs.push({
      id: String(j['id']), run: String(j['run_id']), name: String(j['name']), workflow: (j['workflow_name'] as string | null) || CI_WORKFLOW,
      result: conclusion === 'success' ? 'passed' : FAILED.includes(conclusion) ? 'failed' : conclusion,
      startedAt: (j['started_at'] as string | null) || null, completedAt: (j['completed_at'] as string | null) || null,
    });
  }
  return { conclusion: String(r!['conclusion']), jobs };
}

/**
 * The jobs with what gh listed for an ended run: each job it listed is the
 * run's, with what was read of its notice before, and the run's conclusion;
 * a job of the run it did not list (an earlier attempt) is not; a job it
 * listed that the head's checks left out is added, its notice unread.
 */
export function withEndedRun(jobs: CiJob[], run: string, ended: EndedRun): CiJob[] {
  const listed = new Map(ended.jobs.map((j) => [j.id, j]));
  const out = jobs.map((j): CiJob => {
    if (j.run !== run) return j;
    const l = listed.get(j.id);
    const { runConclusion: _, ...rest } = j;
    return l ? { ...rest, ...l, runConclusion: ended.conclusion } : rest;
  });
  const have = new Set(jobs.map((j) => j.id));
  for (const l of ended.jobs) if (!have.has(l.id)) out.push({ ...l, runConclusion: ended.conclusion });
  return out;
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
 * run ended in success and every job gh listed for its latest attempt then
 * passed, and each names the polled head merged into the polled base, and
 * only if both still hold when the lead merges.
 * Null when no job on the head is the CI check's (a repository without the
 * check, or a head CI has not reached).
 */
export function ciSentence(jobs: CiJob[], t: CiTarget): string | null {
  const r = latestRun(jobs);
  if (!r) return null;
  const { run, inRun, ended } = r;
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
  // Every job seen passed, but a job that waits on another may not be among the head's checks until it is queued: only the jobs gh lists once the run ended are all of them.
  if (ended === null) return `CI passed on ${on} so far (${what}), but run ${run} has not ended as last polled, and a job of it may yet start, so it does not stand in for the check before merging.`;
  if (ended !== 'success') return `CI's run ${run} on ${on} ended ${ended} (${what}), so it does not stand in for the check before merging.`;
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

