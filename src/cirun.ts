// callboard ci run: asks GitHub for a run of the CI check on a PR's branch,
// merged in the runner with its base as it is now, or after another PR's head,
// and keeps what came of it. Nothing is pushed. The rules are in
// src/core/cirun.ts; the workflow's side is .github/workflows/check.yml.
//
// The command writes a request, a row in ci_runs. A pass of the watcher
// (watchRuns) sends it, as a write of the task's (src/github.ts), so that a
// watcher that dies midway leaves a call the next one settles. Each row goes
// one way: sent; matched to its run, by GitHub's answer or, where that was
// lost, by the request's ID in the run's title; read until the run ends; and
// its outcome kept. No outcome makes a new request, but that one no run is
// listed for is made once more, under an ID of its own.
//
// A row counts for the PR's head and base it names, and no other. Whoever
// decides on CI's word reads askedFor.
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { nowMs } from './clock.ts';
import { type DB, logEvent, now, tx } from './db.ts';
import { type CallRow, githubStep, GithubPending, letPending, settleWrites, startWrite, writeError, writeOf } from './github.ts';
import { gh, githubHead } from './privacy.ts';
import { progress } from './ticklock.ts';
import { attemptIn, type CiJob, ownRun, readEndedRun, runEndedIn } from './core/ci.ts';
import { ASKED_WORKFLOW_FILE, type AskedNotice, type AskedOutcome, askedOutcome, type AskedRun, dispatchAnswer, ownIsLater, readAskedNotice, runTitled } from './core/cirun.ts';
import { ciJobs, pollAgain, prInterval } from './prwatch.ts';
import { heldBelow } from './stackwork.ts';
import { all, one, type PrRow, q, run } from './store.ts';

/** The version of GitHub's API whose answer to a request names the run it started. */
const API_VERSION = '2026-03-10';
/** The most of Callboard's runs in progress in one repository: the rest of the account's jobs stay for pushes. */
const RUNS_AT_ONCE = 2;
/** How long after a request a list of runs without it says GitHub started none. */
const LISTED_MS = 5 * 60_000;
/** How long GitHub may fail to be read before Callboard gives a run up, and with it its place. */
const UNREAD_MS = 60 * 60_000;

interface CiRunRow {
  id: number;
  request: string;
  repeat_of: number | null;
  task_id: string;
  repo: string;
  branch: string;
  head: string;
  base_ref: string;
  base: string;
  after_task: string | null;
  after_commit: string | null;
  after_head: string | null;
  after_tree: string | null;
  asked_by: string;
  asked_at: string;
  sent_at: string | null;
  run: string | null;
  attempt: number | null;
  attempt_at: string | null;
  moot: string | null;
  cancel_at: string | null;
  outcome: AskedOutcome | null;
  why: string | null;
  jobs_json: string | null;
  ended_at: string | null;
  reading_at: string | null;
  due_at: string | null;
  error: string | null;
  error_at: string | null;
}

type Ctx = { db: DB; out: (s: string) => void };

export const CI_RUN_USAGE = 'ci run <task> [--after <task>]';

/** The tasks callboard ci run names, or null for anything but its usage: read here for the command and for the gate that lets a delegate run it, so both judge the same tasks. */
export function ciRunArgs(argv: string[]): { task: string; after: string | null } | null {
  try {
    const { positionals, values } = parseArgs({ args: argv, options: { after: { type: 'string', multiple: true } }, allowPositionals: true });
    const [word, task, ...more] = positionals;
    const after = values.after ?? [];
    return word === 'run' && task && !more.length && after.length < 2 && after[0] !== '' ? { task, after: after[0] ?? null } : null;
  } catch {
    return null;
  }
}

const newId = () => `cb-${randomBytes(8).toString('hex')}`;
const short = (sha: string) => sha.slice(0, 12);
const byWhom = (r: Pick<CiRunRow, 'asked_by'>) => (r.asked_by === 'developer' ? 'the developer' : r.asked_by);
/** What a request tests: "<head> merged with main at <base> after demo.2's <commit>". */
const tests = (r: Pick<CiRunRow, 'head' | 'base_ref' | 'base' | 'after_task' | 'after_commit' | 'after_head'>) =>
  `${short(r.head)} merged with ${r.base_ref} at ${short(r.base)}${r.after_head ? ` with ${r.after_task}'s ${short(r.after_commit!)} in it` : r.after_commit ? ` after ${r.after_task}'s ${short(r.after_commit)}` : ''}`;

/** The task's PR, if a run can be asked for on it; throws saying why not. */
function openPr(db: DB, taskId: string): PrRow & { head_ref: string; base_ref: string } {
  if (!q.task(db, taskId)) throw new Error(`no task ${taskId}`);
  const pr = q.pr(db, taskId);
  if (!pr) throw new Error(`${taskId} has no PR on record, and CI runs only on a branch that is on GitHub`);
  if (pr.state === 'CLOSED' || pr.state === 'MERGED') throw new Error(`PR #${pr.number} is ${pr.state.toLowerCase()}`);
  if (!pr.head_repo || !pr.head_ref || !pr.base_ref) throw new Error(`Callboard has not read PR #${pr.number} from GitHub yet; try again after its next pass`);
  if (pr.head_repo.toLowerCase() !== pr.repo.toLowerCase()) throw new Error(`PR #${pr.number} is from a fork (${pr.head_repo}), and GitHub starts such a run only on a branch of ${pr.repo}`);
  return pr as PrRow & { head_ref: string; base_ref: string };
}

/**
 * callboard ci run: asks for a run on the task's PR, against its base as
 * GitHub has it now, or with another task's PR merged first. Says what was
 * asked; throws when there is nothing to ask for.
 */
export function askRun(db: DB, taskId: string, afterId: string | null, by: string): string {
  if (taskId === afterId) throw new Error(`${taskId} cannot be merged before itself`);
  const pr = openPr(db, taskId);
  const first = afterId === null ? null : openPr(db, afterId);
  if (first && first.repo.toLowerCase() !== pr.repo.toLowerCase()) throw new Error(`PR #${first.number} is in ${first.repo}, and PR #${pr.number} in ${pr.repo}`);
  const [task, below] = [q.task(db, taskId)!, afterId === null ? undefined : q.task(db, afterId)];
  const cwd = q.task(db, taskId)!.repo;
  const tip = (branch: string) => {
    const at = githubHead(pr.repo, branch, cwd);
    if (!at) throw new Error(`${pr.repo} has no branch ${branch}`);
    return at;
  };
  // A PR that builds on the other holds its commits already, so it is merged alone, with the base of them all.
  const held = below ? heldBelow(db, task, below, (t) => tip(t.branch)) : null;
  if (held && 'rebase' in held) throw new Error(`${pr.head_ref} does not hold ${afterId}'s ${short(tip(first!.head_ref))} yet: ${held.rebase} has to be rebased and pushed first`);
  if (first && !held && first.base_ref !== pr.base_ref) throw new Error(`PR #${first.number} merges into ${first.base_ref}, and PR #${pr.number} into ${pr.base_ref}`);
  const baseRef = held ? task.base : pr.base_ref;
  const r = { task_id: taskId, repo: pr.repo, branch: pr.head_ref, head: tip(pr.head_ref), base_ref: baseRef, base: tip(baseRef), after_task: afterId, after_commit: held ? held.commit : first && tip(first.head_ref), after_head: held && tip(first!.head_ref), asked_by: by };
  const under = one<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE outcome IS NULL AND moot IS NULL AND task_id = ? AND repo = ? AND head = ? AND base = ? AND after_commit IS ? AND after_head IS ?', taskId, r.repo, r.head, r.base, r.after_commit, r.after_head);
  if (under) throw new Error(`${taskId}: this run is under way already, asked for at ${under.asked_at}; callboard status shows how it stands`);
  tx(db, () => {
    ask(db, r);
    // The Check line speaks of the head and base as polled.
    pollAgain(db, 'task_id = ?', taskId);
  });
  return `${taskId}: Callboard asks CI on its next pass to test ${tests(r)}${held?.without.length ? `, and without ${held.without.map(short).join(', ')}, which only Callboard checked` : ''}; callboard status shows how it stands on the task's Check line`;
}

function ask(db: DB, r: Pick<CiRunRow, 'task_id' | 'repo' | 'branch' | 'head' | 'base_ref' | 'base' | 'after_task' | 'after_commit' | 'after_head' | 'asked_by'>, repeatOf: number | null = null): void {
  run(db, 'INSERT INTO ci_runs (request, repeat_of, task_id, repo, branch, head, base_ref, base, after_task, after_commit, after_head, asked_by, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), repeatOf, r.task_id, r.repo, r.branch, r.head, r.base_ref, r.base, r.after_task, r.after_commit, r.after_head, r.asked_by, now());
}

/** One pass over the requests that have not ended, the oldest first: settles, sends, matches, reads, and cancels. */
export function watchRuns(c: Ctx): void {
  settleRequests(c);
  for (const { id } of all<{ id: number }>(c.db, 'SELECT id FROM ci_runs WHERE outcome IS NULL ORDER BY id')) {
    const r = rowOf(c.db, id);
    try {
      step(c, r);
    } catch (e) {
      if (!(e instanceof GithubPending)) throw e;
    }
  }
}

const rowOf = (db: DB, id: number) => one<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE id = ?', id)!;

function step(c: Ctx, r: CiRunRow): void {
  if (r.moot === null) {
    r.moot = mootBy(c.db, r);
    if (r.moot !== null) run(c.db, 'UPDATE ci_runs SET moot = ? WHERE id = ?', r.moot, r.id);
  }
  if (!r.sent_at) {
    if (r.moot !== null) return finish(c, r, 'cancelled', `was not sent, since ${r.moot}`);
    return send(c, r);
  }
  // Its own request is still on its way: until that ends, no list says it is lost.
  if (requestOf(c.db, r)) return;
  if (r.moot !== null && r.run && !r.cancel_at) cancel(c, r);
  if (r.due_at && now() < r.due_at) return;
  read(c, r);
}

/** The call that sends the request, while it is not settled. */
function requestOf(db: DB, r: CiRunRow): CallRow | null {
  const w = writeOf(db, r.task_id);
  return w?.step === 'dispatch' && (JSON.parse(w.ctx_json!) as { row: number }).row === r.id ? w : null;
}

/** Why nobody needs the request any more, or null: only a poll begun after it was made can say so, as its commits were read from GitHub then. */
function mootBy(db: DB, r: CiRunRow): string | null {
  if (q.task(db, r.task_id)!.closed_at) return `${r.task_id} closed`;
  const polled = (taskId: string) => {
    const pr = q.pr(db, taskId);
    return pr && pr.repo.toLowerCase() === r.repo.toLowerCase() && pr.polled_at && pr.polled_at > r.asked_at ? pr : null;
  };
  const pr = polled(r.task_id);
  if (pr) {
    if (pr.state !== 'OPEN') return `PR #${pr.number} is ${pr.state?.toLowerCase()}`;
    if (pr.head_oid !== r.head) return `${r.branch} moved`;
    // Within a stack it runs on the base of them all, not on the branch the PR goes into.
    if (r.after_head === null && pr.base_oid !== r.base) return `${r.base_ref} moved`;
  }
  const first = r.after_task === null ? null : polled(r.after_task);
  if (first && first.state === 'CLOSED') return `PR #${first.number} is closed`;
  if (first && first.head_oid !== (r.after_head ?? r.after_commit)) return `${first.head_ref} moved`;
  return null;
}

function send(c: Ctx, r: CiRunRow): void {
  const { n } = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM ci_runs WHERE outcome IS NULL AND sent_at IS NOT NULL AND repo = ? COLLATE NOCASE', r.repo)!;
  if (n >= RUNS_AT_ONCE || writeOf(c.db, r.task_id)) return;
  // On file first: a pass that dies before the call starts leaves a request whose answer is lost, which is looked for and made again.
  run(c.db, 'UPDATE ci_runs SET sent_at = ? WHERE id = ?', now(), r.id);
  const inputs = { base: r.base, ...(r.after_commit && !r.after_head ? { after: r.after_commit } : {}), request: r.request };
  startWrite(c.db, {
    task: r.task_id, step: 'dispatch', what: `asking CI to test ${tests(r)}`, ctx: { row: r.id },
    command: () => ({ file: 'gh', args: ['api', `repos/${r.repo}/actions/workflows/${ASKED_WORKFLOW_FILE}/dispatches`, '-X', 'POST', '-H', `X-GitHub-Api-Version: ${API_VERSION}`,
      '-f', `ref=${r.branch}`, ...Object.entries(inputs).flatMap(([k, v]) => ['-f', `inputs[${k}]=${v}`])] }),
  });
  settleRequests(c, r.task_id);
}

/** Cancels the run of a request nobody needs, once: what became of it is read from the run, as for any other. */
function cancel(c: Ctx, r: CiRunRow): void {
  if (writeOf(c.db, r.task_id)) return;
  r.cancel_at = now();
  r.due_at = null;
  run(c.db, 'UPDATE ci_runs SET cancel_at = ?, due_at = NULL WHERE id = ?', r.cancel_at, r.id);
  startWrite(c.db, {
    task: r.task_id, step: 'cancel', what: `cancelling run ${r.run} of CI, since ${r.moot}`, ctx: { row: r.id },
    command: () => ({ file: 'gh', args: ['api', `repos/${r.repo}/actions/runs/${r.run}/cancel`, '-X', 'POST'] }),
  });
  settleRequests(c, r.task_id);
}

/** Records what GitHub answered to each request and each cancelling that ended. */
function settleRequests(c: Ctx, taskId: string | null = null): void {
  settleWrites(c.db, ['dispatch', 'cancel'], taskId, (w, end, done) => {
    const r = rowOf(c.db, (JSON.parse(w.ctx_json!) as { row: number }).row);
    if (w.step === 'cancel') {
      // One that ended meanwhile cannot be cancelled, and need not be.
      return done(() => {
        if (end.code !== 0) logEvent(c.db, 'ci-run', `run ${r.run} of CI was not cancelled: ${writeError('gh', end)}`, { task: r.task_id });
      });
    }
    const a = dispatchAnswer(end);
    done(() => {
      if (a.kind === 'run') matched(c, r, a.run);
      else if (a.kind === 'refused') finish(c, r, 'refused', a.why);
      else logEvent(c.db, 'ci-run', `whether GitHub started the run of CI asked for on ${tests(r)} is not known${end.code === 0 ? '' : ` (${writeError('gh', end)})`}; Callboard looks for it by its ID, ${r.request}`, { task: r.task_id });
    });
  });
}

function matched(c: Ctx, r: CiRunRow, id: string): void {
  run(c.db, 'UPDATE ci_runs SET run = ? WHERE id = ?', id, r.id);
  r.run = id;
  logEvent(c.db, 'ci-run', `run ${id} of CI, asked for by ${byWhom(r)}, tests ${tests(r)}`, { task: r.task_id });
}

function finish(c: Ctx, r: CiRunRow, outcome: AskedOutcome, why: string | null, o: { jobs?: CiJob[]; tree?: string | null } = {}): void {
  run(c.db, 'UPDATE ci_runs SET outcome = ?, why = ?, jobs_json = ?, after_tree = ?, ended_at = ?, reading_at = NULL, error = NULL, error_at = NULL WHERE id = ?',
    outcome, why, o.jobs ? JSON.stringify(o.jobs) : null, o.tree ?? null, now(), r.id);
  const what = r.run ? `run ${r.run} of CI, asked for by ${byWhom(r)},` : `the run of CI asked for by ${byWhom(r)}`;
  const said = outcome === 'refused' ? `GitHub refused to start ${what} on ${tests(r)}: ${why}`
    : outcome === 'passed' || outcome === 'failed' ? `${what} ${outcome} on ${tests(r)}`
    : `${what} on ${tests(r)} ${why}`;
  logEvent(c.db, 'ci-run', said, { task: r.task_id });
  c.out(`${r.task_id}: ${said}`);
}

/** Looks for the request's run, or reads how it stands. A read that fails says nothing, and is tried again at the interval of the PR polls. */
function read(c: Ctx, r: CiRunRow): void {
  if (r.reading_at === null) {
    r.reading_at = now();
    run(c.db, 'UPDATE ci_runs SET reading_at = ? WHERE id = ?', r.reading_at, r.id);
  }
  const again = () => new Date(nowMs() + prInterval(c.db) * 1000).toISOString();
  progress('reading a run of CI from GitHub', r.run ?? r.request);
  try {
    // Named by when it began, as a poll is: a read begun again asks afresh.
    githubStep(`ci-run:${r.id}:${r.reading_at}`, { what: `reading a run of CI asked for on ${r.task_id}`, task: r.task_id }, () => (r.run ? readRun(c, r) : findRun(c, r)));
    run(c.db, 'UPDATE ci_runs SET reading_at = NULL, due_at = ?, error = NULL, error_at = NULL WHERE id = ?', again(), r.id);
  } catch (e) {
    letPending(e);
    const msg = (e as Error).message;
    const since = r.error_at ?? now();
    if (r.error !== msg) logEvent(c.db, 'ci-run', `the run of CI asked for on ${tests(r)} could not be read: ${msg}`, { task: r.task_id });
    if (nowMs() - Date.parse(since) >= UNREAD_MS) return finish(c, r, r.run ? 'unreadable' : 'lost', `could not be read from GitHub since ${since}: ${msg}`);
    run(c.db, 'UPDATE ci_runs SET reading_at = NULL, due_at = ?, error = ?, error_at = ? WHERE id = ?', again(), msg, since, r.id);
  }
}

/** Finds the run of a request whose answer was lost. Only the whole list, as GitHub gave it long enough after the request, says there is none. */
function findRun(c: Ctx, r: CiRunRow): void {
  const list = JSON.parse(gh(['api', `repos/${r.repo}/actions/workflows/${ASKED_WORKFLOW_FILE}/runs?event=workflow_dispatch&branch=${encodeURIComponent(r.branch)}&per_page=100`, '--paginate', '--slurp'])) as unknown;
  const id = runTitled(list, r.request);
  if (id) return matched(c, r, id);
  if (Date.parse(r.reading_at!) - Date.parse(r.sent_at!) < LISTED_MS) return;
  tx(c.db, () => {
    finish(c, r, 'lost', `could not be found on GitHub, which lists no run with its ID, ${r.request}`);
    if (r.repeat_of === null && r.moot === null) ask(c.db, r, r.id);
  });
}

/** Reads the run and, once it ended, its jobs and what each says it checked. */
function readRun(c: Ctx, r: CiRunRow): void {
  const path = `repos/${r.repo}/actions/runs/${r.run}`;
  const said = JSON.parse(gh(['api', path])) as Record<string, unknown> | null;
  // Kept while it runs too: a run started again may be later than a pass of the PR's own.
  const attempt = attemptIn(said);
  if (attempt) run(c.db, 'UPDATE ci_runs SET attempt = ?, attempt_at = ? WHERE id = ?', attempt.n, attempt.at, r.id);
  if (!runEndedIn(said)) return;
  const pages = JSON.parse(gh(['api', `${path}/jobs?filter=all&per_page=100`, '--paginate', '--slurp'])) as { total_count?: unknown }[];
  // A run cancelled, or refused by GitHub, before it had a job.
  if (Array.isArray(pages) && pages.length && pages.every((p) => p?.total_count === 0)) {
    return said!['conclusion'] === 'cancelled' ? finish(c, r, 'cancelled', cancelledWhy(r)) : finish(c, r, 'unreadable', `ended ${String(said!['conclusion'])} with no job`);
  }
  const ended = readEndedRun(said, pages);
  if (!ended) throw new Error(`GitHub's list of the jobs of run ${r.run} is not whole yet`);
  const notices = new Map<string, AskedNotice | null>();
  for (const j of ended.jobs) notices.set(j.id, readAskedNotice(JSON.parse(gh(['api', `repos/${r.repo}/check-runs/${j.id}/annotations`]))));
  const o = askedOutcome(ended, notices, { head: r.head, base: r.base, after: r.after_head ? null : r.after_commit });
  finish(c, r, o.outcome, o.outcome === 'cancelled' ? cancelledWhy(r) : o.why, { jobs: ended.jobs, tree: o.tree });
}

const cancelledWhy = (r: CiRunRow) => (r.cancel_at ? `was cancelled, since ${r.moot}` : 'was cancelled');

/** What the runs asked for on a PR's head and base as polled say of them. */
export interface AskedFor {
  /** The one that says how CI stands, in place of the PR's own run; null where the PR's own does. */
  decides: AskedRun | null;
  /** What is only reported: a newer request GitHub refused, and the latest stacked run. */
  also: AskedRun[];
  /** Whether a run was asked for on them at all. */
  any: boolean;
}

/**
 * The requests about the PR's head on its base, both as polled. The latest
 * run decides, whether asked for or the PR's own, so a later failure
 * outweighs an earlier pass; one that never was, since GitHub refused it or it
 * was dropped before it was sent, is passed over. ownIsLater says whether the
 * PR's own run is the later one; it counts where it tested this base, or does
 * not say yet which.
 */
export function askedFor(db: DB, pr: PrRow): AskedFor {
  if (!pr.head_oid || !pr.base_oid) return { decides: null, also: [], any: false };
  const rows = all<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND base = ? ORDER BY id DESC', pr.task_id, pr.repo, pr.head_oid, pr.base_oid);
  const plain = rows.filter((r) => r.after_commit === null);
  const last = plain.find((r) => r.outcome !== 'refused' && !(r.outcome === 'cancelled' && !r.sent_at));
  const own = ownRun(ciJobs(pr));
  const later = last && own && (own.base === null || own.base === pr.base_oid) && ownIsLater(own, {
    run: last.run, at: last.sent_at ?? last.asked_at, attempt: last.attempt !== null && last.attempt_at ? { n: last.attempt, at: last.attempt_at } : null,
  });
  // One within its stack ran on another base than the PR's.
  const within = one<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND after_head IS NOT NULL ORDER BY id DESC LIMIT 1', pr.task_id, pr.repo, pr.head_oid);
  const also = [plain[0]?.outcome === 'refused' ? plain[0] : undefined, rows.find((r) => r.after_commit !== null && r.after_head === null), within];
  return { decides: last && !later ? view(last) : null, also: also.filter((r) => r !== undefined).map(view), any: rows.length > 0 || !!within };
}

function view(r: CiRunRow): AskedRun {
  return {
    task: r.task_id, run: r.run, outcome: r.outcome, why: r.why, after: r.after_commit, afterTask: r.after_task, ...(r.after_head ? { within: { baseRef: r.base_ref, base: r.base } } : {}), askedAt: r.asked_at, sentAt: r.sent_at, error: r.error,
    jobs: r.jobs_json ? (JSON.parse(r.jobs_json) as CiJob[]) : [],
  };
}
