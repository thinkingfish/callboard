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
// Where CI runs the full check, a pass also writes requests by itself
// (src/retest.ts), asked by BY_CALLBOARD.
//
// A row counts for the PR's head and base it names, and no other, but that a
// stacked run counts for the base's new tip once that is exactly what the run
// made first (stackedOn). Whoever decides on CI's word reads askedFor.
import { randomBytes } from 'node:crypto';
import { parseArgs } from 'node:util';
import { nowMs } from './clock.ts';
import { type DB, logEvent, now, tx } from './db.ts';
import { type CallRow, githubStep, GithubPending, letPending, settleWrites, startWrite, writeError, writeOf } from './github.ts';
import { gh, githubHead } from './privacy.ts';
import { progress } from './ticklock.ts';
import { attemptIn, type CiJob, type CiPass, errorsOf, ownRun, readEndedRun, runEndedIn } from './core/ci.ts';
import { ASKED_WORKFLOW_FILE, type AskedNotice, type AskedOutcome, askedOutcome, type AskedRun, dispatchAnswer, noBranch, ownIsLater, readAskedNotice, runTitled } from './core/cirun.ts';
import { type BaseCommit, RUNS_AT_ONCE, stackedOn, type Tip } from './core/retest.ts';
import { ciDecides } from './prefs.ts';
import { ciJobs, isWatched, pollAgain, prInterval, readingDue } from './prwatch.ts';
import { heldBelow } from './stackwork.ts';
import { all, one, type PrRow, q, run } from './store.ts';

/** The version of GitHub's API whose answer to a request names the run it started. */
const API_VERSION = '2026-03-10';
/** Who asked for a run no one did: a pass, by itself. */
export const BY_CALLBOARD = 'callboard';
/** How often a base's tip is asked about before Callboard goes on without knowing what it is. */
const TIP_READS = 3;
/** How long after a request a list of runs without it says GitHub started none. */
const LISTED_MS = 5 * 60_000;
/** How long GitHub may fail to be read before Callboard gives a run up, and with it its place. */
const UNREAD_MS = 60 * 60_000;

export interface CiRunRow {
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
  matched_tip: string | null;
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
const byWhom = (r: Pick<CiRunRow, 'asked_by'>) => (r.asked_by === 'developer' ? 'the developer' : r.asked_by === BY_CALLBOARD ? 'Callboard' : r.asked_by);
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
  // Each branch is read once, so the request names the very commits that were checked: a push meanwhile shows as a move at the next poll.
  const tips = new Map<string, string>();
  const tip = (branch: string) => {
    const at = tips.get(branch) ?? githubHead(pr.repo, branch, cwd);
    if (!at) throw new Error(`${pr.repo} has no branch ${branch}`);
    tips.set(branch, at);
    return at;
  };
  // A PR that builds on the other holds its commits already, so it is merged alone, with the base of them all.
  const held = below ? heldBelow(db, task, below, (t) => tip(t.branch)) : null;
  // What was checked is the tasks' branches, and what runs is the PRs'.
  if (held) for (const [p, t] of [[pr, task], [first!, below!]] as const) if (p.head_ref !== t.branch) throw new Error(`PR #${p.number} is from ${p.head_ref}, not ${t.id}'s branch ${t.branch}`);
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

/** Writes a request for the watcher to send. */
export function ask(db: DB, r: Pick<CiRunRow, 'task_id' | 'repo' | 'branch' | 'head' | 'base_ref' | 'base' | 'after_task' | 'after_commit' | 'asked_by'> & { after_head?: string | null }, repeatOf: number | null = null): void {
  run(db, 'INSERT INTO ci_runs (request, repeat_of, task_id, repo, branch, head, base_ref, base, after_task, after_commit, after_head, asked_by, asked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), repeatOf, r.task_id, r.repo, r.branch, r.head, r.base_ref, r.base, r.after_task, r.after_commit, r.after_head ?? null, r.asked_by, now());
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
    if (r.asked_by === BY_CALLBOARD) {
      const named = [r.task_id, r.after_task].filter((t) => t !== null);
      // Forgotten, not ended, while requests are stopped or a PR it names is no longer read: it is made again if it is wanted once that changes.
      if (refusal(c.db, r.repo) || !named.every((t) => isWatched(c.db, t))) return void run(c.db, 'DELETE FROM ci_runs WHERE id = ?', r.id);
      // It names what the PRs were when last polled, and is sent for the branch as it is now: a newer read has the word first.
      if (named.some((t) => readingDue(q.pr(c.db, t)!))) return;
    }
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

/**
 * Why nobody needs the request any more, or null. Of one on demand, only a
 * poll begun after it was made can say so, as its commits were read from
 * GitHub then; one Callboard makes itself names what the last poll to end
 * said, so any that ends later is newer.
 */
function mootBy(db: DB, r: CiRunRow): string | null {
  if (q.task(db, r.task_id)!.closed_at) return `${r.task_id} closed`;
  const polled = (taskId: string) => {
    const pr = q.pr(db, taskId);
    return pr && pr.repo.toLowerCase() === r.repo.toLowerCase() && pr.polled_at && (r.asked_by === BY_CALLBOARD || pr.polled_at > r.asked_at) ? pr : null;
  };
  const pr = polled(r.task_id);
  if (pr) {
    if (pr.state !== 'OPEN') return `PR #${pr.number} is ${pr.state?.toLowerCase()}`;
    if (pr.head_oid !== r.head) return `${r.branch} moved`;
    // Within a stack it runs on the base of them all, not on the branch the PR goes into.
    if (r.after_head === null && pr.base_oid !== r.base && !mayCount(db, r, pr)) return `${r.base_ref} moved`;
  }
  const first = r.after_task === null ? null : polled(r.after_task);
  if (first && first.state === 'CLOSED') return `PR #${first.number} is closed`;
  // One already sent may count for the base that holds the merge (stackedOn); one not sent would test that PR merged twice.
  if (first && first.state === 'MERGED' && r.asked_by === BY_CALLBOARD && !r.sent_at) return `PR #${first.number} is merged`;
  if (first && first.head_oid !== (r.after_head ?? r.after_commit)) return `${first.head_ref} moved`;
  return null;
}

/** Whether a stacked run already sent may yet count for the base's new tip, which it is then not dropped for (one not sent would cost what the ordinary run does): the tip has the tested base as its one parent, or is not read yet. Only where Callboard reads tips (readTip). */
function mayCount(db: DB, r: CiRunRow, pr: PrRow): boolean {
  if (r.after_commit === null || !r.sent_at || pr.base_ref !== r.base_ref || !pr.base_oid || !ciDecides(db, q.task(db, r.task_id)!)) return false;
  return ['may', 'unread'].includes(stackedOn({ base: r.base, tree: null, outcome: null }, tipIs(db, r.repo, pr.base_oid)));
}

/** What Callboard knows a base branch's tip to be. */
export function tipIs(db: DB, repo: string, commit: string): Tip['is'] {
  const t = one<{ parents_json: string | null; tree: string | null; tries: number }>(db, 'SELECT * FROM base_commits WHERE repo = ? COLLATE NOCASE AND commit_sha = ?', repo, commit);
  if (t?.parents_json && t.tree) return { parents: JSON.parse(t.parents_json) as string[], tree: t.tree } satisfies BaseCommit;
  return t && t.tries >= TIP_READS ? 'unknown' : null;
}

/** Keeps, on each stacked run of the PR's head that ended, that its base branch's tip is exactly what it tested: a tip's own row does not say which branch it was on. */
export function noteMatch(db: DB, pr: Pick<PrRow, 'task_id' | 'repo' | 'head_oid' | 'base_ref'>, tip: string): void {
  const is = tipIs(db, pr.repo, tip);
  for (const r of all<CiRunRow>(db, `SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND base_ref = ?
     AND after_commit IS NOT NULL AND after_head IS NULL AND outcome IS NOT NULL AND matched_tip IS NULL`, pr.task_id, pr.repo, pr.head_oid, pr.base_ref)) {
    if (stackedOn({ base: r.base, tree: r.after_tree, outcome: r.outcome }, is) === 'match') run(db, 'UPDATE ci_runs SET matched_tip = ? WHERE id = ?', tip, r.id);
  }
}

/** Reads what a base branch's tip is, once, or at most TIP_READS times while GitHub does not say. */
export function readTip(db: DB, repo: string, commit: string, task: string): void {
  if (tipIs(db, repo, commit) !== null) return;
  const key = [repo.toLowerCase(), commit] as const;
  run(db, 'INSERT INTO base_commits (repo, commit_sha) VALUES (?, ?) ON CONFLICT DO NOTHING', ...key);
  const { tries, due_at } = one<{ tries: number; due_at: string | null }>(db, 'SELECT tries, due_at FROM base_commits WHERE repo = ? AND commit_sha = ?', ...key)!;
  if (due_at && now() < due_at) return;
  try {
    const said = githubStep(`base:${key.join(':')}:${tries}`, { what: `reading what ${short(commit)} is`, task }, () =>
      JSON.parse(gh(['api', `repos/${repo}/git/commits/${commit}`])) as { parents?: { sha?: unknown }[]; tree?: { sha?: unknown } } | null);
    const parents = Array.isArray(said?.parents) ? said.parents.map((p) => p?.sha) : [null];
    if (typeof said?.tree?.sha !== 'string' || !parents.every((p) => typeof p === 'string')) throw new Error('GitHub gave no commit');
    run(db, 'UPDATE base_commits SET parents_json = ?, tree = ? WHERE repo = ? AND commit_sha = ?', JSON.stringify(parents), said.tree.sha, ...key);
  } catch (e) {
    letPending(e);
    const due = new Date(nowMs() + prInterval(db) * 1000).toISOString();
    run(db, 'UPDATE base_commits SET tries = tries + 1, due_at = ? WHERE repo = ? AND commit_sha = ?', due, ...key);
    if (tries + 1 >= TIP_READS) logEvent(db, 'ci-run', `what ${short(commit)}, the tip of a base branch in ${repo}, is could not be read: ${(e as Error).message}; the PR a stacked run tested is tested again`, { task });
  }
}

function send(c: Ctx, r: CiRunRow): void {
  const { n } = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM ci_runs WHERE outcome IS NULL AND sent_at IS NOT NULL AND repo = ? COLLATE NOCASE', r.repo)!;
  if (n >= RUNS_AT_ONCE || writeOf(c.db, r.task_id)) return;
  if (r.asked_by === BY_CALLBOARD && !stillOpen(c, r)) return;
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

/**
 * Whether the PRs a request of Callboard's own names are open, asked just
 * before it is sent: a base that moved may be one of them merging, and a poll
 * can see the base after that and the PR before it. One that is not open, or
 * that GitHub does not show, is polled again, which drops the request.
 */
function stillOpen(c: Ctx, r: CiRunRow): boolean {
  const prs = [r.task_id, r.after_task].filter((t) => t !== null).map((t) => q.pr(c.db, t)!);
  return githubStep(`ci-open:${r.id}`, { what: `reading whether the PR of ${r.task_id} is open`, task: r.task_id }, () => prs.every((pr) => {
    try {
      if ((JSON.parse(gh(['pr', 'view', pr.url, '--json', 'state'])) as { state?: string }).state === 'OPEN') return true;
    } catch (e) {
      letPending(e);
    }
    pollAgain(c.db, 'task_id = ?', pr.task_id);
    return false;
  }));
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
      else if (a.kind === 'refused') {
        finish(c, r, 'refused', a.why);
        // The PR merged or closed since it was read, most likely: nothing is made of the request then.
        if (noBranch(a.why)) pollAgain(c.db, 'task_id = ?', r.task_id);
      }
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
  const jobs = ended.jobs.map((j): CiJob => {
    const notes = JSON.parse(gh(['api', `repos/${r.repo}/check-runs/${j.id}/annotations`])) as unknown;
    notices.set(j.id, readAskedNotice(notes));
    // What failed, for the prompt to its author.
    return j.result === 'failed' ? { ...j, errors: errorsOf(notes) } : j;
  });
  const o = askedOutcome(ended, notices, { head: r.head, base: r.base, after: r.after_head ? null : r.after_commit });
  finish(c, r, o.outcome, o.outcome === 'cancelled' ? cancelledWhy(r) : o.why, { jobs, tree: o.tree });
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

/** The requests that say how CI stands on the PR's head and base as polled: those on them, and each stacked one whose first merge is what the base now is. The latest first. One within a stack merged nothing first and is none of them. */
function speaking(db: DB, pr: PrRow): { rows: CiRunRow[]; matches: Set<number>; stacked: CiRunRow[] } {
  if (!pr.head_oid || !pr.base_oid) return { rows: [], matches: new Set(), stacked: [] };
  const of = all<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND after_head IS NULL ORDER BY id DESC', pr.task_id, pr.repo, pr.head_oid);
  const is = of.some((r) => r.after_commit !== null && r.base !== pr.base_oid) ? tipIs(db, pr.repo, pr.base_oid) : null;
  const matches = new Set(of.filter((r) => r.after_commit !== null && r.base !== pr.base_oid && r.base_ref === pr.base_ref && stackedOn({ base: r.base, tree: r.after_tree, outcome: r.outcome }, is) === 'match').map((r) => r.id));
  return {
    rows: of.filter((r) => matches.has(r.id) || (r.after_commit === null && r.base === pr.base_oid)), matches,
    stacked: of.filter((r) => r.after_commit !== null && r.base === pr.base_oid),
  };
}

/** A request that never became a run: GitHub refused it, or it was dropped before it was sent. */
const neverWas = (r: CiRunRow) => r.outcome === 'refused' || (r.outcome === 'cancelled' && !r.sent_at);

/** A request's place among other runs (ownIsLater). */
const placed = (r: CiRunRow) => ({ run: r.run, at: r.sent_at ?? r.asked_at, attempt: r.attempt !== null && r.attempt_at ? { n: r.attempt, at: r.attempt_at } : null });

/**
 * The last run asked for that passed on the PR's head, unless a later run of
 * the PR's own outweighs it, or null; failed: one asked for after it that
 * failed, which takes nothing back. It is what releases a PR's text before the
 * developer approved it. Nothing may withdraw it then that nobody is told of:
 * an asked failure goes to no one, and no run is asked for by itself. So it
 * stands when the base moves on, as a pass of the PR's own run does, and a
 * stacked one counts once its base branch has been what it tested (noteMatch). Of runs on
 * two bases the newer run tested the newer base, but that the PR's own,
 * started again, never outweighs a pass on the base as polled.
 */
export function laterPass(db: DB, pr: PrRow): { run: string; failed: string | null } | null {
  if (!pr.head_oid) return null;
  const ended = all<CiRunRow>(db, "SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND outcome IN ('passed', 'failed') AND (after_commit IS NULL OR matched_tip IS NOT NULL) ORDER BY id DESC", pr.task_id, pr.repo, pr.head_oid);
  const at = ended.findIndex((x) => x.outcome === 'passed');
  if (at < 0) return null;
  const r = ended[at]!;
  const base = r.matched_tip ?? r.base;
  const own = ownRun(ciJobs(pr));
  const outweighed = own && (own.base === null || own.base === base ? ownIsLater(own, placed(r)) : base !== pr.base_oid && Number(own.run) > Number(r.run));
  return outweighed ? null : { run: r.run!, failed: at > 0 ? ended[0]!.run : null };
}

/**
 * The requests about the PR's head on its base, both as polled. The latest
 * run decides, whether asked for or the PR's own, so a later failure
 * outweighs an earlier pass; one that never was is passed over. ownIsLater says whether the
 * PR's own run is the later one; it counts where it tested this base, or does
 * not say yet which.
 */
export function askedFor(db: DB, pr: PrRow): AskedFor {
  const { rows, matches, stacked } = speaking(db, pr);
  const last = rows.find((r) => !neverWas(r));
  const own = ownRun(ciJobs(pr));
  const later = last && own && (own.base === null || own.base === pr.base_oid) && ownIsLater(own, placed(last));
  // One within its stack ran on another base than the PR's.
  const within = one<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND after_head IS NOT NULL ORDER BY id DESC LIMIT 1', pr.task_id, pr.repo, pr.head_oid);
  // One Callboard asked for itself that came to nothing leaves the lead nothing to do: the ordinary run covers the PR.
  const told = stacked.find((r) => r.asked_by !== BY_CALLBOARD || r.outcome === null || r.outcome === 'passed' || r.outcome === 'failed');
  const also = [rows[0]?.outcome === 'refused' ? rows[0] : undefined, told, within];
  const see = (r: CiRunRow) => view(db, r, matches.has(r.id));
  return { decides: last && !later ? see(last) : null, also: also.filter((r) => r !== undefined).map(see), any: rows.length > 0 || stacked.length > 0 || !!within };
}

/** The latest request on the PR's head and base that never became a run, where nothing else says how CI stands on them. */
export function unmade(db: DB, pr: PrRow): AskedRun | null {
  const { rows } = speaking(db, pr);
  return rows[0] && rows.every(neverWas) ? view(db, rows[0], false) : null;
}

/** The last run asked for that passed for the PR, on whichever head, and that no later one on the same head and base outweighs. */
export function askedPass(db: DB, pr: PrRow): CiPass | null {
  const { matches } = speaking(db, pr);
  const ended = all<CiRunRow>(db, "SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND outcome IN ('passed', 'failed') ORDER BY id DESC", pr.task_id, pr.repo)
    .flatMap((r) => (r.after_commit === null ? [{ r, base: r.base }] : matches.has(r.id) ? [{ r, base: pr.base_oid! }] : []));
  const hit = ended.find((x, i) => x.r.outcome === 'passed' && !ended.slice(0, i).some((y) => y.r.head === x.r.head && y.base === x.base));
  return hit ? { head: hit.r.head, base: hit.base, run: hit.r.run! } : null;
}

/** The last request GitHub refused in a repository, but for one about a PR's missing branch alone (noBranch), while no run that someone asked for was sent after it and started: Callboard asks for none there by itself meanwhile. One it sent itself beside the refused one ends nothing. */
export function refusal(db: DB, repo: string): { id: number; why: string; at: string } | null {
  const r = all<CiRunRow>(db, "SELECT * FROM ci_runs WHERE repo = ? COLLATE NOCASE AND outcome = 'refused' ORDER BY sent_at DESC, id DESC", repo).find((x) => !noBranch(x.why));
  if (!r || one(db, 'SELECT 1 FROM ci_runs WHERE repo = ? COLLATE NOCASE AND asked_by != ? AND run IS NOT NULL AND (sent_at > ? OR (sent_at = ? AND id > ?))', repo, BY_CALLBOARD, r.sent_at, r.sent_at, r.id)) return null;
  return { id: r.id, why: r.why ?? '', at: r.ended_at ?? r.asked_at };
}

/** The run asked for on the PR's head that has been under way longest. */
export function underWay(db: DB, pr: PrRow): AskedRun | null {
  const r = one<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND outcome IS NULL AND run IS NOT NULL ORDER BY sent_at LIMIT 1', pr.task_id, pr.repo, pr.head_oid ?? '');
  return r ? view(db, r, false) : null;
}

function view(db: DB, r: CiRunRow, matches: boolean): AskedRun {
  return {
    task: r.task_id, run: r.run, outcome: r.outcome, why: r.why, after: r.after_commit, afterTask: r.after_task, afterPr: r.after_task === null ? null : q.pr(db, r.after_task)?.number ?? null,
    ...(matches ? { matches } : {}), ...(r.after_head ? { within: { baseRef: r.base_ref, base: r.base } } : {}), askedAt: r.asked_at, sentAt: r.sent_at, error: r.error,
    jobs: r.jobs_json ? (JSON.parse(r.jobs_json) as CiJob[]) : [],
  };
}
