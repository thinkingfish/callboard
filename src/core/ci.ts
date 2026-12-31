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
// are called: Callboard's runs six, each a part of the tests its name ends
// in (partsProblem), another repository's may run one. The head's checks show the jobs of its latest
// run as far as they have got: a job that waits on another (needs:) may not
// be among them until it is queued, and two jobs may share a name. So the
// run stands in only once it ended in success, and on the jobs gh lists for
// it then, each by its id: those of its latest attempt, and of an earlier
// attempt each job no later attempt ran again (readEndedRun, withEndedRun).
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
 * (success, failure, ...), on each job that counts for the run as gh listed
 * its jobs once it ended (withEndedRun), absent on any other job, with
 * runAmbiguous where which jobs count is unclear, and runAttempt (EndedRun).
 */
export interface CiJob extends ActionsJob {
  checked?: Checked | null;
  runConclusion?: string;
  runAmbiguous?: string;
  runAttempt?: Attempt;
  /** What a failed job's error annotations say failed (errorsOf); absent for any other. */
  errors?: string[];
}

/** A run's latest attempt, from 1, and when it began: a run started again keeps its id. */
export interface Attempt {
  n: number;
  at: string;
}

/**
 * A run that ended: its conclusion, and the jobs that count for it, as gh
 * lists them: each job of its latest attempt, and each of an earlier attempt
 * that no later attempt ran again, which a later job of the same name does.
 * Where the latest attempt to run a name ran fewer jobs of it than an
 * earlier attempt had, which of them it ran again is unclear: ambiguous
 * names it, and the run does not stand in.
 */
export interface EndedRun {
  conclusion: string;
  jobs: ActionsJob[];
  ambiguous?: string;
  /** Absent where gh does not say when it began. */
  attempt?: Attempt;
}

const NOTICE = /^head ([0-9a-f]{40}|[0-9a-f]{64}) merged with base ([0-9a-f]{40}|[0-9a-f]{64})$/;

/** Whether a job is one of the CI check's: any job of its workflow. */
export function isCiJob(j: Pick<ActionsJob, 'workflow'>): boolean {
  return j.workflow === CI_WORKFLOW;
}

/**
 * The latest run of the CI check among jobs, and its jobs: once it ended,
 * the jobs that count for it as gh listed them (EndedRun), each by its id; until
 * then, what the head's checks show of it, each name by its latest attempt
 * (a job run again in the same run is a new check run), which never stands
 * in. A job of the run newer than every one gh listed is of an attempt
 * started since it ended, which is running again.
 */
function latestRun(jobs: CiJob[]): { run: string; inRun: CiJob[]; ended: string | null; ambiguous?: string } | null {
  const ci = jobs.filter(isCiJob);
  if (!ci.length) return null;
  // The latest run, whether or not its jobs have finished: run ids grow, and a run started again later (a new pull_request event on the same head) has a larger one.
  const run = ci.map((j) => j.run).sort((a, b) => Number(b) - Number(a))[0]!;
  const ofRun = ci.filter((x) => x.run === run);
  const listed = ofRun.filter((j) => j.runConclusion !== undefined);
  const newest = Math.max(...listed.map((j) => Number(j.id)));
  if (listed.length && !ofRun.some((j) => j.runConclusion === undefined && Number(j.id) > newest)) return { run, inRun: listed, ended: listed[0]!.runConclusion!, ...(listed[0]!.runAmbiguous !== undefined ? { ambiguous: listed[0]!.runAmbiguous } : {}) };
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

/** How long the head's latest run of the CI check took, from its first job's start to its last job's end, and when that was; null unless it passed. */
export function ciRunTime(jobs: CiJob[]): { ms: number; at: string } | null {
  const r = latestRun(jobs);
  if (r?.ended !== 'success') return null;
  const starts = r.inRun.map((j) => Date.parse(j.startedAt ?? ''));
  const ends = r.inRun.map((j) => Date.parse(j.completedAt ?? ''));
  const ms = Math.max(...ends) - Math.min(...starts);
  return ms > 0 ? { ms, at: new Date(Math.max(...ends)).toISOString() } : null;
}

/** The head's latest run of the CI check, as far as its place among other runs goes. */
export interface OwnRun {
  run: string;
  /** The base its jobs name; null while none does. */
  base: string | null;
  /** Its latest attempt, once it ended and gh said when that began. */
  attempt: Attempt | null;
  /** While it runs, when the first job of the attempt under way started; null once it ended. */
  going: string | null;
  /** Whether what runs is a further attempt of a run that had ended. */
  again: boolean;
}

export function ownRun(jobs: CiJob[]): OwnRun | null {
  const r = latestRun(jobs);
  if (!r) return null;
  const listed = jobs.filter((j) => isCiJob(j) && j.run === r.run && j.runConclusion !== undefined);
  // Jobs newer than every one gh listed are of the attempt under way (latestRun).
  const newest = Math.max(...listed.map((j) => Number(j.id)));
  const under = r.ended === null ? r.inRun.filter((j) => !listed.length || Number(j.id) > newest) : [];
  return {
    run: r.run, base: r.inRun.find((j) => j.checked)?.checked?.base ?? null,
    attempt: r.ended === null ? null : r.inRun[0]!.runAttempt ?? null,
    going: under.flatMap((j) => (j.startedAt ? [j.startedAt] : [])).sort()[0] ?? null,
    again: r.ended === null && listed.length > 0,
  };
}

/** The latest attempt, in gh's answer for an Actions run; null where it does not say. */
export function attemptIn(json: unknown): Attempt | null {
  const r = json as Record<string, unknown> | null;
  const [n, at] = [r?.['run_attempt'], r?.['run_started_at']];
  return typeof n === 'number' && typeof at === 'string' ? { n, at } : null;
}

/** Whether gh's answer for an Actions run (gh api repos/<o>/<r>/actions/runs/<run>) says it ended. */
export function runEndedIn(json: unknown): boolean {
  return (json as Record<string, unknown> | null)?.['status'] === 'completed';
}

/** A job's result from its conclusion as the Actions API gives it (lowercased), in ActionsJob's terms. */
const FAILED = ['failure', 'timed_out', 'startup_failure'];

/**
 * The run that ended, from gh's answer for it (gh api
 * repos/<o>/<r>/actions/runs/<run>) and the pages of all its jobs, of every
 * attempt (.../jobs?filter=all, with --paginate --slurp): null unless it
 * ended, the pages hold as many jobs as each says it has (total_count), and
 * every job is finished and of an attempt up to the run's, which at least
 * one job is of: else the list is not all of the run, and is read again.
 */
export function readEndedRun(run: unknown, pages: unknown): EndedRun | null {
  const r = run as Record<string, unknown> | null;
  if (!runEndedIn(r) || typeof r!['conclusion'] !== 'string' || typeof r!['run_attempt'] !== 'number') return null;
  const attempt = r!['run_attempt'] as number;
  const began = attemptIn(r);
  const list = (Array.isArray(pages) ? pages : [pages]) as (Record<string, unknown> | null)[];
  const totals = new Set(list.map((p) => p?.['total_count']));
  const listed = list.flatMap((p) => (Array.isArray(p?.['jobs']) ? (p!['jobs'] as Record<string, unknown>[]) : [null]));
  const ids = new Set(listed.map((j) => String(j?.['id'])));
  if (!listed.length || listed.includes(null) || totals.size !== 1 || ids.size !== listed.length || [...totals][0] !== ids.size) return null;
  const all: (ActionsJob & { attempt: number })[] = [];
  for (const j of listed as Record<string, unknown>[]) {
    const at = j['run_attempt'];
    if (j['status'] !== 'completed' || typeof at !== 'number' || at > attempt || String(j['run_id']) !== String(r!['id'])) return null;
    const conclusion = String(j['conclusion'] ?? 'no result').toLowerCase();
    all.push({
      id: String(j['id']), run: String(j['run_id']), name: String(j['name']), workflow: (j['workflow_name'] as string | null) || CI_WORKFLOW,
      result: conclusion === 'success' ? 'passed' : FAILED.includes(conclusion) ? 'failed' : conclusion,
      startedAt: (j['started_at'] as string | null) || null, completedAt: (j['completed_at'] as string | null) || null,
      attempt: at,
    });
  }
  if (!all.some((j) => j.attempt === attempt)) return null;
  // A job counts unless a later attempt ran its name again.
  const kept = all.filter((j) => !all.some((k) => k.name === j.name && k.attempt > j.attempt));
  // A name whose latest attempt ran fewer jobs of it than an earlier attempt had: which of those it ran again is unclear.
  const ambiguous = all.map((j) => j.name).find((n) => {
    const of = all.filter((j) => j.name === n);
    const last = Math.max(...of.map((j) => j.attempt));
    const inAttempt = (a: number) => of.filter((j) => j.attempt === a).length;
    return of.some((j) => inAttempt(j.attempt) > inAttempt(last));
  });
  return { conclusion: String(r!['conclusion']), jobs: kept.map(({ attempt: _, ...j }) => j), ...(began ? { attempt: began } : {}), ...(ambiguous !== undefined ? { ambiguous } : {}) };
}

/**
 * The jobs with what gh listed for an ended run: each job that counts for it
 * (EndedRun) is the run's, with what was read of its notice before, and the
 * run's conclusion; a job of the run that does not count (one a later
 * attempt ran again) is not; a job that counts that the head's checks left
 * out is added, its notice unread.
 */
export function withEndedRun(jobs: CiJob[], run: string, ended: EndedRun): CiJob[] {
  const listed = new Map(ended.jobs.map((j) => [j.id, j]));
  const mark = { runConclusion: ended.conclusion, ...(ended.ambiguous !== undefined ? { runAmbiguous: ended.ambiguous } : {}), ...(ended.attempt ? { runAttempt: ended.attempt } : {}) };
  const out = jobs.map((j): CiJob => {
    if (j.run !== run) return j;
    const l = listed.get(j.id);
    const { runConclusion: _, runAmbiguous: __, runAttempt: ___, ...rest } = j;
    return l ? { ...rest, ...l, ...mark } : rest;
  });
  const have = new Set(jobs.map((j) => j.id));
  for (const l of ended.jobs) if (!have.has(l.id)) out.push({ ...l, ...mark });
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

/** The most failures kept of one job, as many as a step may annotate, and the longest text of one. */
const ERRORS_KEPT = 10;
const ERROR_LENGTH = 200;

/**
 * What a failed job's annotations say failed: each error's title and
 * message on one line, but not GitHub's own line for any step that failed.
 * The text is the workflow's, so whatever a branch's tests print: control
 * characters and those that reorder text go, for a prompt is typed into a
 * terminal, and its length is bounded.
 */
export function errorsOf(annotations: unknown): string[] {
  if (!Array.isArray(annotations)) return [];
  const line = (v: unknown) => (typeof v === 'string' ? v : '').replace(/[\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  return (annotations as Record<string, unknown>[])
    .filter((a) => a?.['annotation_level'] === 'failure')
    .map((a) => [line(a['title']), line(a['message'])])
    .filter(([, message]) => !/^Process completed with exit code \d+\.$/.test(message!))
    .map((parts) => parts.filter(Boolean).join(': ').slice(0, ERROR_LENGTH))
    .filter(Boolean).slice(0, ERRORS_KEPT);
}

/** A job of CI that failed, and what its annotations say failed in it. */
export interface FailedJob {
  name: string;
  run: string | null;
  errors: string[];
}

/**
 * What CI says of one commit, the PR's head. The gate before the PR body,
 * the author's prompt, attention's [ci] item, and the Check line where CI
 * runs the full check all read this, so no state falls between them.
 * - none: no run of it is on the head.
 * - running: its run, or the reading of it, is not over.
 * - passed: every job passed on this head merged with one base (fullPass),
 *   whichever: only the merge asks for the current one.
 * - failed: jobs of it failed, once none is still running.
 * - unclear: it is over, and is neither; why follows "CI's" in a sentence.
 */
export type CiVerdict =
  | { kind: 'none' }
  | { kind: 'running'; run: string; startedAt: string | null }
  | { kind: 'passed'; pass: CiPass }
  | { kind: 'failed'; run: string; failed: FailedJob[] }
  | { kind: 'unclear'; run: string; why: string };

export function ciVerdict(jobs: CiJob[], head: string): CiVerdict {
  const r = latestRun(jobs);
  if (!r) return { kind: 'none' };
  const { run, inRun, ended } = r;
  const unclear = (why: string): CiVerdict => ({ kind: 'unclear', run, why: `run ${run} ${why}` });
  // Of the jobs still running, where one is: those an earlier attempt ran may have ended long ago.
  const going = inRun.filter((j) => j.result === 'running');
  const starts = (going.length ? going : inRun).flatMap((j) => (j.startedAt ? [j.startedAt] : [])).sort();
  const running: CiVerdict = { kind: 'running', run, startedAt: (going.length ? starts[0] : starts.at(-1)) ?? null };
  if (going.length) return running;
  if (r.ambiguous !== undefined) return unclear(`was run again in part, and which of its jobs named ${r.ambiguous} count is unclear`);
  const failed = inRun.filter((j) => j.result === 'failed');
  if (failed.length) return { kind: 'failed', run, failed: failed.map((j) => ({ name: j.name, run: j.run, errors: j.errors ?? [] })) };
  if (ended === null) return running;
  if (ended === 'failure') return unclear('ended in failure, but no failed job of it is named');
  if (ended !== 'success') return unclear(`ended ${ended}`);
  const other = inRun.find((j) => j.result !== 'passed');
  if (other) return unclear(`ended in success, but ${other.name} ended ${other.result}`);
  // Its notice is read on the next poll.
  if (inRun.some((j) => j.checked === undefined)) return running;
  const unnamed = inRun.find((j) => !j.checked);
  if (unnamed) return unclear(`passed, but ${unnamed.name} names no commits it checked`);
  const parts = partsProblem(inRun);
  if (parts) return unclear(`passed, but ${parts}`);
  const pass = fullPass(jobs);
  if (!pass) return unclear('passed, but its jobs checked different commits');
  return pass.head === head ? { kind: 'passed', pass } : unclear(`passed on ${pass.head.slice(0, 12)}, not on this commit`);
}

/** The part of the check a job's name ends in: "end-to-end (part 6 of 6)". */
const PART = /\(part (\d{1,3}) of (\d{1,3})\)$/;

/** 1, 2 or 6 */
const either = (list: number[]) => (list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list.at(-1)}` : String(list[0]));

/**
 * Why a run's jobs are not each part of the check once, for a check that is
 * divided into parts: a part dropped from the workflow would otherwise leave
 * a run that ended in success on every job it had. Null when they are, and
 * when no job's name ends in a part: a check that is not divided. The names
 * say it, not a notice: gh lists each job with its name, so none is missing
 * or still to be read. A job beside the parts that names none is no part.
 */
export function partsProblem(jobs: Pick<CiJob, 'name'>[]): string | null {
  const parts = jobs.flatMap((j) => {
    const m = PART.exec(j.name);
    return m ? [{ n: Number(m[1]), of: Number(m[2]) }] : [];
  });
  if (!parts.length) return null;
  const totals = [...new Set(parts.map((p) => p.of))].sort((a, b) => a - b);
  if (totals.length > 1) return `its jobs name parts of ${totals.join(' and of ')}`;
  const of = totals[0]!;
  const beyond = parts.find((p) => p.n < 1 || p.n > of);
  if (beyond) return `a job of it is part ${beyond.n} of ${of}`;
  const count = (n: number) => parts.filter((p) => p.n === n).length;
  const all = Array.from({ length: of }, (_, i) => i + 1);
  const missing = all.filter((n) => !count(n));
  if (missing.length) return `no job of it is part ${either(missing)} of ${of}`;
  const twice = all.find((n) => count(n) > 1);
  return twice === undefined ? null : `${count(twice)} jobs of it are part ${twice} of ${of}`;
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

/** A run that passed in full: every job named this head merged with this base. */
export interface CiPass {
  head: string;
  base: string;
  run: string;
}

/** The latest run among jobs, when it ended in success, holds every part of a check in parts, and every job that counts for it passed and named the same head and base; else null. */
export function fullPass(jobs: CiJob[]): CiPass | null {
  const r = latestRun(jobs);
  if (!r || r.ended !== 'success' || r.ambiguous !== undefined || partsProblem(r.inRun)) return null;
  const at = r.inRun[0]?.checked;
  if (!at || r.inRun.some((j) => j.result !== 'passed' || j.checked?.head !== at.head || j.checked.base !== at.base)) return null;
  return { head: at.head, base: at.base, run: r.run };
}

/**
 * An earlier full pass of CI on the PR, and what decides whether it spares
 * the merge a wait for CI on the head: whether the head descends from its
 * commit and differs from it only in the journal, and the head's own latest
 * recorded check, in words that follow "and" or "but".
 */
export interface Spared extends CiPass {
  journalOnly: boolean;
  check: { ok: boolean; words: string };
  /** The command whose passing run on the head would make its check pass. */
  command: string;
}

/**
 * Whether the merge has to wait for a run of CI that has not ended, or not
 * started, on the PR's head. It need not when CI passed in full on an
 * earlier commit merged with the base as polled, only the journal changed
 * since, and the head's own check passed. Null when the head changes more
 * than that, and there is nothing to say.
 */
function spareSentence(p: Spared, t: CiTarget): string | null {
  if (!p.journalOnly || p.head === t.head) return null;
  const since = `only the journal changed since`;
  const head = p.head.slice(0, 12);
  if (p.base !== t.base) return `The merge waits for CI: ${since} ${head}, which run ${p.run} passed on, but merged with ${t.baseRef} at ${p.base.slice(0, 12)}, not at ${t.base.slice(0, 12)} as polled.`;
  if (!p.check.ok) return `The merge waits for CI: ${since} ${head}, which run ${p.run} passed on, but ${p.check.words}. Once ${p.command} passes on it, the merge need not wait.`;
  return `The merge need not wait for CI on it: run ${p.run} passed on ${head} merged with ${t.baseRef} at ${p.base.slice(0, 12)}, ${since}, and ${p.check.words}. ` +
    `It may go ahead if both still hold when you merge: ${confirmPr(t.number, t.head, t.baseRef)}, and ${tipCommand(t.repo, t.baseRef)} must show ${t.base}.`;
}

/**
 * The CI part of a PR's Check line: what CI says of the head (headSentence)
 * and, while its run there has not ended and nothing in it failed, whether
 * an earlier pass spares the merge the wait (spareSentence).
 */
export function ciSentence(jobs: CiJob[], t: CiTarget, earlier: Spared | null = null): string | null {
  const own = headSentence(jobs, t);
  const r = latestRun(jobs);
  const open = !r || (r.ended === null && r.inRun.every((j) => j.result === 'passed' || j.result === 'running'));
  const spare = earlier && open ? spareSentence(earlier, t) : null;
  return spare ? `${own ?? 'CI has not started on it as last polled.'} ${spare}` : own;
}

/** Each job, how it ended, and how long it took. */
export function eachJob(jobs: ActionsJob[]): string {
  return jobs.map((j) => `${j.name} ${j.result}${j.startedAt && j.completedAt ? ` in ${duration(Date.parse(j.completedAt) - Date.parse(j.startedAt))}` : ''}`).join(', ');
}

/** How a sentence about a pass on the head and base as polled ends: what the lead confirms before merging on it. */
export function standsInIf(t: CiTarget): string {
  return `so it stands in for the check before merging if both still hold when you merge: ${confirmPr(t.number, t.head, t.baseRef)}, and ${tipCommand(t.repo, t.baseRef)} must show ${t.base}.`;
}

/**
 * What CI says of the PR's head: the latest run of the CI check on the
 * polled head, how each of its jobs ended and how long each took, and
 * whether its pass stands in for the check before merging: only when the
 * run ended in success and every job that counts for it as gh listed them
 * passed, the parts it is divided into are all there (partsProblem), and each names the polled head merged into the polled base, and
 * only if both still hold when the lead merges.
 * Null when no job on the head is the CI check's (a repository without the
 * check, or a head CI has not reached).
 */
function headSentence(jobs: CiJob[], t: CiTarget): string | null {
  const r = latestRun(jobs);
  if (!r) return null;
  const { run, inRun, ended, ambiguous } = r;
  const what = `run ${run}: ${eachJob(inRun)}`;
  const named = inRun.filter((j) => j.checked);
  const checked = named[0]?.checked ?? null;
  const differ = named.find((j) => j.checked!.head !== checked!.head || j.checked!.base !== checked!.base);
  if (differ) return `CI: the jobs of run ${run} say they checked different commits (${differ.name}: ${differ.checked!.head.slice(0, 12)} merged with ${differ.checked!.base.slice(0, 12)}), so CI does not stand in for the check before merging.`;
  const on = checked ? `${checked.head === t.head ? 'it' : checked.head.slice(0, 12)} merged with ${t.baseRef} at ${checked.base.slice(0, 12)}` : 'this head';
  if (ambiguous !== undefined) {
    return `CI's run ${run} on ${on} was run again in part, and more than one of its jobs is named ${ambiguous}, so which earlier job each later one replaced is unclear (${what}), ` +
      'and it does not stand in for the check before merging.';
  }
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
      'CI runs again on the PR\'s next push, merged with its base then, or now if you ask: callboard ci run <task>.';
  }
  const parts = partsProblem(inRun);
  if (parts) return `CI passed on ${on} (${what}), but ${parts}, so it does not stand in for the check before merging.`;
  return `CI passed on ${on} (${what}), ${standsInIf(t)}`;
}
