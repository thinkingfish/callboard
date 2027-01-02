// Watches each open task's pull request with gh, read-only (and a closed
// one's while its merge may still matter, closedRead): its state, the
// checks on its head, its base branch's tip, whether it conflicts with its
// base, and review activity by humans, and its body, and what the
// repository's CI check said it checked (ciOf). The watcher stores what it
// saw in the prs table; the engine decides from that what to tell the
// author, and the views what to show the developer. A poll whose answers come
// passes later (src/github.ts) is stored with the time it began. A poll runs at most once
// per interval per PR, plus once right after the task's own push; a failing
// gh is reported once and backs off.
import { toldOf, workspaceOfTask } from './rejected.ts';
import { execFileSync } from './spawn.ts';
import { createHash } from 'node:crypto';
import { type DB, getSetting, logEvent, now, setSetting } from './db.ts';
import { nowMs } from './clock.ts';
import { GithubPending, githubStep, letPending } from './github.ts';
import { progress } from './ticklock.ts';
import { checkShown, gh, githubHead } from './privacy.ts';
import { briefingMarkedIn } from './core/advisor.ts';
import { publishesForward, readsForward } from './outage.ts';
import { laterPass } from './cirun.ts';
import { unreachable } from './core/ghwrites.ts';
import { all, one, run, type PrRow } from './store.ts';
import { type ActionsJob, type CiJob, type CiPass, type EndedRun, errorsOf, fullPass, isCiJob, readCheckedNotice, readEndedRun, runEndedIn, runToRead, withEndedRun } from './core/ci.ts';

const FIELDS = 'state,mergedAt,mergeCommit,statusCheckRollup,reviewDecision,headRefOid,baseRefName,headRefName,headRepository,headRepositoryOwner,mergeable,latestReviews,comments,title,body,isDraft';
/** Polls while mergeable is UNKNOWN: GitHub computes it shortly after the base moves. */
const UNKNOWN_RETRY_S = 15;
/** A closed PR may be reopened, but rarely is. */
const CLOSED_INTERVAL_S = 600;
const MAX_BACKOFF_S = 1800;

export function prInterval(db: DB): number {
  return Number(getSetting(db, 'pr_poll_s', '120'));
}

/** owner/name and number of a GitHub pull request URL, or null. */
export function parsePrUrl(url: string): { repo: string; number: number } | null {
  const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?(?:[#?].*)?$/.exec(url.trim());
  return m ? { repo: m[1]!.toLowerCase(), number: Number(m[2]) } : null;
}

/** Whether two URLs name one pull request, however each is spelled (a trailing slash, a comment's anchor). */
export function samePr(a: string, b: string): boolean {
  const [x, y] = [parsePrUrl(a), parsePrUrl(b)];
  return !!x && !!y && x.repo === y.repo && x.number === y.number;
}

export interface FailingCheck {
  name: string;
  /** The Actions run id, when the check links to one. */
  run: string | null;
}

export interface Polled {
  state: string;
  mergedAt: string | null;
  mergeCommit: string | null;
  head: string | null;
  /**
   * The commit at the tip of its base branch on GitHub, read beside the PR on
   * each poll of an open PR (null for a closed one, or a branch GitHub does
   * not have): what a merge would take. Not gh's baseRefOid, which GitHub
   * leaves where it was when the base branch moves.
   */
  base: string | null;
  /** The repository (owner/name) and branch the PR's head is in: a fork's for a PR from one. */
  headRepo: string | null;
  headRef: string | null;
  /** The branch the PR merges into (baseRefName). */
  baseRef: string | null;
  mergeable: string | null;
  checks: 'passing' | 'failing' | 'pending' | 'none';
  failing: FailingCheck[];
  /** Checks that finished neither failing nor succeeding (cancelled, action required, stale, or a result Callboard does not know): never a pass for a merge Callboard makes itself. */
  unsettled: UnsettledCheck[];
  /** Whether a check that is no job of the CI check is still running. */
  othersPending: boolean;
  reviewDecision: string | null;
  /** The latest review or comment by a human other than the developer's own gh account. */
  humanAt: string | null;
  /** The PR's title and body as GitHub has them: compared with what the developer approved. */
  title: string | null;
  body: string | null;
  /** Whether the PR is a draft. */
  draft: boolean;
  /** The head's checks that are GitHub Actions jobs: what CI ran on it (ciOf). */
  jobs: ActionsJob[];
}

const FAILED = ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'];
/** The results that let a check count as passed: a success, or a check that had nothing to do. */
const SUCCEEDED = ['SUCCESS', 'NEUTRAL', 'SKIPPED'];

export interface UnsettledCheck {
  name: string;
  /** The result as GitHub reported it, such as CANCELLED, or 'no result'. */
  result: string;
}

/**
 * The authors of a poll's reviews and comments, with when each wrote. gh pr
 * view gives each author's login only, and gives a GitHub App's as GraphQL
 * does, without the [bot] suffix REST adds (cloudflare-workers-and-pages),
 * so only the author's type says it is a bot (typedHumanAt).
 */
function authorsOf(r: Record<string, unknown>): { login: string; at: string }[] {
  const items = [...(Array.isArray(r['latestReviews']) ? r['latestReviews'] : []), ...(Array.isArray(r['comments']) ? r['comments'] : [])] as Record<string, unknown>[];
  return items.map((p) => ({ login: String((p['author'] as { login?: string } | undefined)?.login ?? ''), at: String(p['submittedAt'] ?? p['createdAt'] ?? '') }));
}

/** A login whose spelling says it is a bot's: REST's [bot] suffix, which no person's login can carry. */
const botByName = (login: string) => /\[bot\]$/i.test(login);

/**
 * The logins of a poll's review and comment authors that may be people:
 * neither the developer's own nor spelled as a bot's. Their type, which gh
 * pr view does not give, decides (typedHumanAt); none means no lookup.
 */
export function unsureAuthors(json: string, viewer: string | null): string[] {
  const r = JSON.parse(json) as Record<string, unknown>;
  return [...new Set(authorsOf(r).map((a) => a.login).filter((l) => l && l !== viewer && !botByName(l)))];
}

/**
 * The PR's comment and review authors, with their type and time, read as gh
 * pr view reads them: every comment, a hundred a page, and the first hundred
 * latest reviews (gh 2.98's preloadPrComments and prLatestReviews).
 */
const AUTHOR_TYPES = 'query($owner:String!,$name:String!,$number:Int!,$endCursor:String){repository(owner:$owner,name:$name){pullRequest(number:$number){'
  + 'comments(first:100,after:$endCursor){nodes{createdAt author{__typename login}} pageInfo{hasNextPage endCursor}} '
  + 'latestReviews(first:100){nodes{submittedAt author{__typename login}}}}}}';

type AuthorNode = { createdAt?: string; submittedAt?: string; author?: { __typename?: string; login?: string } | null };

/**
 * The latest review or comment by a person other than the viewer, read from a
 * gh api graphql --paginate --slurp answer for AUTHOR_TYPES: each item with
 * its own author's type, so an App's item is never a person's, even where an
 * App and a person share a login and a second.
 */
export function readHumanAt(json: string, viewer: string | null): string | null {
  const parsed = JSON.parse(json) as unknown;
  const pages = (Array.isArray(parsed) ? parsed : [parsed]) as { data?: { repository?: { pullRequest?: Record<string, { nodes?: AuthorNode[] } | undefined> } } }[];
  let humanAt: string | null = null;
  for (const page of pages) {
    const pr = page?.data?.repository?.pullRequest;
    if (!pr) throw new Error('gh api graphql gave no pull request for its authors');
    for (const list of [pr['comments'], pr['latestReviews']]) {
      for (const n of list?.nodes ?? []) {
        const login = n.author?.login;
        const at = n.createdAt ?? n.submittedAt;
        if (!login || !at || n.author?.__typename === 'Bot' || botByName(login) || login === viewer) continue;
        if (!humanAt || at > humanAt) humanAt = at;
      }
    }
  }
  return humanAt;
}

/** The latest review or comment by a person (readHumanAt): more gh calls, made only when a poll has an author that may be a person. */
function typedHumanAt(repo: string, number: number, viewer: string | null): string | null {
  const [owner, name] = repo.split('/');
  // A failure fails the poll; pollOne's log line names this read.
  return readHumanAt(gh(['api', 'graphql', '--paginate', '--slurp', '-f', `query=${AUTHOR_TYPES}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `number=${number}`]), viewer);
}

/**
 * What a gh pr view --json poll says, in the terms Callboard acts on. Its
 * humanAt counts every author not spelled as a bot's: where unsureAuthors
 * names any, pollOne takes it from their types instead (typedHumanAt).
 */
export function readPoll(json: string, viewer: string | null): Polled {
  const r = JSON.parse(json) as Record<string, unknown>;
  const rollup = Array.isArray(r['statusCheckRollup']) ? (r['statusCheckRollup'] as Record<string, unknown>[]) : [];
  const failing: FailingCheck[] = [];
  const unsettled: UnsettledCheck[] = [];
  const jobs: ActionsJob[] = [];
  let pending = false;
  let othersPending = false;
  for (const x of rollup) {
    const conclusion = String(x['conclusion'] ?? '').toUpperCase();
    const state = String(x['state'] ?? '').toUpperCase();
    const status = String(x['status'] ?? '').toUpperCase();
    const link = String(x['detailsUrl'] ?? x['targetUrl'] ?? '');
    const name = String(x['name'] ?? x['context'] ?? 'a check');
    let result: ActionsJob['result'];
    if (FAILED.includes(conclusion) || FAILED.includes(state)) {
      failing.push({ name, run: /\/actions\/runs\/(\d+)/.exec(link)?.[1] ?? null });
      result = 'failed';
    } else if ((status && status !== 'COMPLETED') || state === 'PENDING' || state === 'EXPECTED') {
      pending = true;
      result = 'running';
    } else if (!SUCCEEDED.includes(conclusion || state)) {
      unsettled.push({ name, result: conclusion || state || 'no result' });
      result = (conclusion || state || 'no result').toLowerCase();
    } else {
      // Skipped and neutral settle the checks as a whole, but a CI job that ended so did not pass.
      result = (conclusion || state) === 'SUCCESS' ? 'passed' : (conclusion || state).toLowerCase();
    }
    // A job of the CI check: its check run links to the Actions job, whose id is the check run's, which its annotations are read by.
    const job = /\/actions\/runs\/(\d+)\/job\/(\d+)/.exec(link);
    const workflow = (x['workflowName'] as string | null) || null;
    const ofCi = job && isCiJob({ workflow });
    if (result === 'running' && !ofCi) othersPending = true;
    if (ofCi) {
      // gh gives a job not yet finished a completedAt of 0001-01-01T00:00:00Z, not null.
      jobs.push({ id: job[2]!, run: job[1]!, name, workflow, result, startedAt: (x['startedAt'] as string | null) || null, completedAt: result === 'running' ? null : (x['completedAt'] as string | null) || null });
    }
  }
  let humanAt: string | null = null;
  for (const { login, at } of authorsOf(r)) {
    if (!login || botByName(login) || login === viewer) continue;
    if (at && (!humanAt || at > humanAt)) humanAt = at;
  }
  const mc = r['mergeCommit'] as { oid?: string } | null | undefined;
  const owner = (r['headRepositoryOwner'] as { login?: string } | null | undefined)?.login;
  const name = (r['headRepository'] as { name?: string } | null | undefined)?.name;
  return {
    state: String(r['state'] ?? '').toUpperCase(),
    mergedAt: (r['mergedAt'] as string | null) || null,
    mergeCommit: mc?.oid ?? null,
    head: (r['headRefOid'] as string | null) ?? null,
    base: null,
    headRepo: owner && name ? `${owner}/${name}` : null,
    headRef: (r['headRefName'] as string | null) || null,
    baseRef: (r['baseRefName'] as string | null) || null,
    mergeable: (r['mergeable'] as string | null) ?? null,
    checks: failing.length ? 'failing' : pending ? 'pending' : rollup.length ? 'passing' : 'none',
    failing,
    unsettled,
    othersPending,
    reviewDecision: (r['reviewDecision'] as string | null) || null,
    humanAt,
    title: typeof r['title'] === 'string' ? r['title'] : null,
    body: typeof r['body'] === 'string' ? r['body'] : null,
    draft: r['isDraft'] === true,
    jobs,
  };
}

/**
 * What CI checked on the head: each job of the CI check, with the commits its
 * notice says it checked (readCheckedNotice), and, once its run ended, the
 * run's jobs as gh lists them. A finished job's annotations are read once,
 * with gh, and kept with the PR (prs.ci_json), so a poll reads only the jobs
 * that finished since; a running job is read once it finishes. Once every
 * job the head's checks show of the latest run finished, gh is asked
 * whether the run ended, and once it has, for its jobs, of every attempt
 * (runToRead, readEndedRun, withEndedRun), which may name a job the checks left
 * out; those are kept while the head's checks show their run. A read gh
 * refuses, or a run not ended yet, is left unread, and tried again on the
 * next poll (pollOne reads again while one is unread).
 */
export function ciOf(repo: string, jobs: ActionsJob[], known: CiJob[]): CiJob[] {
  const before = new Map(known.map((j) => [j.id, j]));
  let all = jobs.map((j): CiJob => {
    const had = before.get(j.id);
    if (!had) return { ...j };
    // Everything read of it before (its notice, and what gh listed of its run once the run ended) over what the head's checks say now.
    const { id: _id, run: _run, name: _name, workflow: _workflow, result: _result, startedAt: _startedAt, completedAt: _completedAt, ...read } = had;
    return { ...j, ...read };
  });
  const shown = new Set(all.map((j) => j.id));
  const runs = new Set(all.map((j) => j.run));
  all.push(...known.filter((j) => j.runConclusion !== undefined && !shown.has(j.id) && runs.has(j.run)));
  const run = runToRead(all);
  if (run) {
    const ended = endedRun(repo, run);
    if (ended) all = withEndedRun(all, run, ended);
  }
  return all.map((j) => {
    if (j.checked !== undefined || j.result === 'running') return j;
    try {
      const notes = JSON.parse(gh(['api', `repos/${repo}/check-runs/${j.id}/annotations`])) as unknown;
      return { ...j, checked: readCheckedNotice(notes), ...(j.result === 'failed' ? { errors: errorsOf(notes) } : {}) };
    } catch (e) {
      letPending(e);
      return j;
    }
  });
}

/** The run, if it ended, with the jobs that count for it, of every attempt (readEndedRun); null while it has not, or gh will not say. */
function endedRun(repo: string, run: string): EndedRun | null {
  try {
    const r = JSON.parse(gh(['api', `repos/${repo}/actions/runs/${run}`])) as unknown;
    if (!runEndedIn(r)) return null;
    return readEndedRun(r, JSON.parse(gh(['api', `repos/${repo}/actions/runs/${run}/jobs?filter=all&per_page=100`, '--paginate', '--slurp'])) as unknown);
  } catch (e) {
    letPending(e);
    return null;
  }
}

/** The last run of CI that passed in full on any head of a PR, or null. */
export function ciPassed(p: PrRow): CiPass | null {
  return p.ci_passed_json ? (JSON.parse(p.ci_passed_json) as CiPass) : null;
}

/** What CI checked on a PR's head, as last polled: [] before a poll saw an Actions job. */
export function ciJobs(p: PrRow): CiJob[] {
  return p.ci_json ? (JSON.parse(p.ci_json) as CiJob[]) : [];
}

/**
 * Why a repository keeps a base branch's history linear, so that a PR into
 * it that conflicts is fixed by rebasing rather than by merging the base in:
 * a ruleset on the branch, or its classic protection, requires linear
 * history, or the repository merges pull requests only by rebase. Null when
 * none of those holds, or gh cannot say (the protection is readable by the
 * repository's admins only): merging the base in, which needs no force
 * push, is the default.
 */
export function linearHistory(repo: string, base: string): string | null {
  const read = (path: string): unknown => {
    try {
      return JSON.parse(gh(['api', path]));
    } catch (e) {
      letPending(e);
      return null;
    }
  };
  // Each part of the name encoded, as for its tip (githubRefPath): a raw # would end the path and name another branch.
  const branch = base.split('/').map(encodeURIComponent).join('/');
  const rules = read(`repos/${repo}/rules/branches/${branch}`);
  if (Array.isArray(rules) && rules.some((r) => (r as { type?: unknown })?.type === 'required_linear_history')) return `its rules for ${base} require linear history`;
  const protection = read(`repos/${repo}/branches/${branch}/protection`) as { required_linear_history?: { enabled?: unknown } } | null;
  if (protection?.required_linear_history?.enabled === true) return `its branch protection for ${base} requires linear history`;
  const s = read(`repos/${repo}`) as { allow_squash_merge?: unknown; allow_merge_commit?: unknown; allow_rebase_merge?: unknown } | null;
  if (s && s.allow_rebase_merge === true && s.allow_squash_merge === false && s.allow_merge_commit === false) return 'it merges pull requests only by rebase';
  return null;
}

/** The developer's own gh login, so their comments are not news to them; null when gh cannot say. Cached for a day. */
export function viewerLogin(db: DB): string | null {
  const [login, at] = getSetting(db, 'gh_login', '').split(' ');
  if (at && nowMs() - Date.parse(at) < 24 * 3600 * 1000) return login && login !== '-' ? login : null;
  let found = '-';
  try {
    found = String((JSON.parse(gh(['api', 'user'])) as { login?: string }).login ?? '') || '-';
  } catch (e) {
    letPending(e);
    found = '-';
  }
  setSetting(db, 'gh_login', `${found} ${now()}`);
  return found === '-' ? null : found;
}

const later = (s: number) => new Date(nowMs() + s * 1000).toISOString();

function localPushed(repo: string, branch: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

type Watched = PrRow & { task_repo: string; branch: string };

/**
 * Has PRs read again at once. A poll under way is dropped: it began before
 * whatever calls for this, so what it brings may be from before it too.
 */
export function pollAgain(db: DB, where: string, ...params: (string | number)[]): void {
  run(db, `UPDATE prs SET due_at = NULL, poll_started_at = NULL WHERE ${where}`, ...params);
}

/** Whether the task is one whose PR watchPrs goes on reading for its own sake: an open one. A closed one's is read only as closedRead says. */
export function isWatched(db: DB, taskId: string): boolean {
  return one(db, "SELECT 1 FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ? AND t.closed_at IS NULL AND i.lifecycle = 'active'", taskId) !== undefined;
}

/** Whether what the last poll said of an open PR may be out of date: one is under way or asked for, or the last failed. */
export function readingDue(pr: PrRow): boolean {
  return pr.state === 'OPEN' && (pr.poll_started_at !== null || !pr.due_at || pr.error !== null);
}

/** How long after a task closed its PR is still read once for the close, where GitHub could not be reached until then. */
const CLOSE_READ_MS = 7 * 24 * 3600 * 1000;

/** In SQL, of a task t and its PR p: the PR of a closed task was not known to have ended, and no read of it began since the close. */
const UNREAD_SINCE_CLOSE = "(t.closed_at IS NOT NULL AND (p.state IS NULL OR p.state = 'OPEN') AND (p.polled_at IS NULL OR p.polled_at < t.closed_at))";

/**
 * In SQL, whether a closed task's PR is still read: once after the close, so
 * that a merge just before it is known, and for as long as an open task
 * builds on its branch, which goes on only once that merge is.
 */
const closedRead = (since: string) => `(t.closed_at IS NOT NULL AND ((${UNREAD_SINCE_CLOSE} AND t.closed_at > '${since}') OR EXISTS (
  SELECT 1 FROM stack_moves m JOIN tasks u ON u.id = m.task_id JOIN initiatives ui ON ui.id = u.initiative_id
  WHERE m.on_task = t.id AND m.id = (SELECT MAX(id) FROM stack_moves WHERE task_id = u.id) AND u.closed_at IS NULL AND ui.lifecycle = 'active'
    AND NOT EXISTS (SELECT 1 FROM prs up WHERE up.task_id = u.id AND up.state = 'MERGED'))))`;

/**
 * The PR of a closed task of which it is not known yet whether it merged
 * before the close, or undefined: the read owed since then has not come,
 * though nothing but the connection keeps it. One GitHub refuses is no longer
 * waited for.
 */
export function unreadSinceClose(db: DB, taskId: string): PrRow | undefined {
  const pr = one<PrRow>(db, `SELECT p.* FROM prs p JOIN tasks t ON t.id = p.task_id WHERE t.id = ? AND ${UNREAD_SINCE_CLOSE}`, taskId);
  return pr && (!pr.error || unreachable(pr.error)) ? pr : undefined;
}

/** For a close, before it: reads the PR of each task again if it was last seen open. What GitHub does not answer in time, or cannot, the watcher reads after it. */
export function readBeforeClose(c: { db: DB; out: (s: string) => void }, taskIds: readonly string[]): void {
  for (const id of taskIds) {
    if (!one(c.db, "SELECT 1 FROM prs p JOIN tasks t ON t.id = p.task_id WHERE p.task_id = ? AND t.closed_at IS NULL AND (p.state IS NULL OR p.state = 'OPEN')", id)) continue;
    pollAgain(c.db, 'task_id = ?', id);
    watchPrs(c, id);
  }
}

/**
 * One pass over every PR of an open task that is due, that the task just
 * pushed to, or whose poll is under way, and of the closed ones still read
 * (closedRead); the longest due first. only: that task's alone.
 */
export function watchPrs(c: { db: DB; out: (s: string) => void }, only: string | null = null): void {
  const rows = all<Watched>(c.db,
    `SELECT p.*, t.repo AS task_repo, t.branch FROM prs p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE (? IS NULL OR t.id = ?) AND ((t.closed_at IS NULL AND i.lifecycle = 'active') OR ${closedRead(later(-CLOSE_READ_MS / 1000))}) AND (p.state IS NULL OR p.state != 'MERGED') ORDER BY COALESCE(p.due_at, ''), p.task_id`, only, only);
  for (const { task_id, task_repo, branch } of rows) {
    // Read afresh: a sibling's merge, read just now, asks for this one again.
    const row: Watched = { ...one<PrRow>(c.db, 'SELECT * FROM prs WHERE task_id = ?', task_id)!, task_repo, branch };
    const pushed = localPushed(row.task_repo, row.branch);
    const pushedNow = !!pushed && pushed !== row.pushed_oid && row.polled_at !== null;
    const underWay = row.poll_started_at !== null && !pushedNow;
    if (!underWay) {
      if (!pushedNow && row.due_at && now() < row.due_at) continue;
      row.poll_started_at = now();
      row.pushed_oid = pushed;
      run(c.db, 'UPDATE prs SET poll_started_at = ?, pushed_oid = ? WHERE task_id = ?', row.poll_started_at, pushed, row.task_id);
    }
    progress('reading a pull request from GitHub', `PR #${row.number} of ${row.task_id}`);
    try {
      // Named by when it began: a poll begun again asks afresh.
      githubStep(`poll:${row.task_id}:${row.poll_started_at}`, { what: `reading PR #${row.number} of ${row.task_id}`, task: row.task_id }, () => pollOne(c, row));
    } catch (e) {
      if (!(e instanceof GithubPending)) throw e;
    }
  }
}

/** The text a PR shows that Callboard may have published: its title, its body, and each comment that carries a briefing. */
export function shownTexts({ title, body, comments }: { title: string | null; body: string | null; comments: readonly { body?: string }[] }): [label: string, text: string][] {
  return [
    ['the PR title', title ?? ''], ['the PR body', body ?? ''],
    ...comments.flatMap(({ body = '' }): [string, string][] => {
      const briefing = briefingMarkedIn(body);
      return briefing ? [[`the comment with briefing ${briefing}`, body]] : [];
    }),
  ];
}

function pollOne(c: { db: DB; out: (s: string) => void }, row: Watched): void {
  const interval = prInterval(c.db);
  let polled: Polled;
  let json: string;
  let step = 'gh pr view';
  try {
    json = gh(['pr', 'view', row.url, '--json', FIELDS]);
    const viewer = viewerLogin(c.db);
    polled = readPoll(json, viewer);
    if (unsureAuthors(json, viewer).length) {
      step = "gh api graphql's read of its authors' types";
      polled.humanAt = typedHumanAt(row.repo, row.number, viewer);
    }
    // The base a merge would take is its branch's tip now: gh's baseRefOid stays where it was when the branch moves. A read gh
    // refuses fails the poll as a whole, so the stale commit is never taken for it.
    if (polled.state === 'OPEN' && polled.baseRef) {
      step = `gh api's read of ${polled.baseRef}'s tip`;
      polled.base = githubHead(row.repo, polled.baseRef, row.task_repo);
    }
  } catch (e) {
    letPending(e);
    const msg = (e as Error).message;
    const failures = row.failures + 1;
    const backoff = Math.min(Math.max(interval, 1) * 2 ** (failures - 1), MAX_BACKOFF_S);
    // Reported once: a repeat of the same failure only pushes the next poll back.
    if (row.error !== msg) {
      logEvent(c.db, 'pr-watch-failed', `PR #${row.number}: ${step} failed: ${msg}; trying again in ${Math.round(backoff)}s, then less often`, { task: row.task_id });
      c.out(`PR #${row.number} of ${row.task_id}: gh failed: ${msg}`);
    }
    run(c.db, 'UPDATE prs SET failures = ?, error = ?, error_at = CASE WHEN error IS ? THEN error_at ELSE ? END, due_at = ?, poll_started_at = NULL WHERE task_id = ?',
      failures, msg, msg, now(), later(backoff), row.task_id);
    return;
  }
  // On every poll, one that brings nothing new too: the list of names may have changed since.
  checkShown(c.db, row.task_id, row, shownTexts({ title: polled.title, body: polled.body, comments: (JSON.parse(json) as { comments?: { body?: string }[] }).comments ?? [] }));
  settleSeenReady(c.db, row.task_id, polled, row.poll_started_at!);
  const fingerprint = createHash('sha256').update(JSON.stringify(polled)).digest('hex').slice(0, 16);
  const due = polled.state === 'MERGED' ? null
    : polled.state === 'CLOSED' ? later(CLOSED_INTERVAL_S)
    : polled.mergeable === 'UNKNOWN' ? later(Math.min(UNKNOWN_RETRY_S, interval))
    : later(interval);
  const recovered = () => {
    readsForward(c.db);
    if (!row.error) return;
    logEvent(c.db, 'pr-watch-recovered', `PR #${row.number}: gh answers again`, { task: row.task_id });
    // Only then: where reads never failed, a write that cannot get through keeps its own growing pauses.
    if (unreachable(row.error)) publishesForward(c.db);
  };
  // Nothing new: only the schedule moves, unless a finished CI job's annotations are still unread (gh refused them), or its run's end and jobs are, which are read again.
  const known = ciJobs(row);
  const unread = known.some((j) => j.result !== 'running' && j.checked === undefined) || runToRead(known) !== null;
  if (fingerprint === row.fingerprint && !unread) {
    recovered();
    run(c.db, 'UPDATE prs SET polled_at = poll_started_at, poll_started_at = NULL, due_at = ?, failures = 0, error = NULL, error_at = NULL WHERE task_id = ?', due, row.task_id);
    return;
  }
  const at = now();
  const ci = ciOf(row.repo, polled.jobs, known);
  // Kept past the next push, which replaces the head's jobs.
  const passed = fullPass(ci) ?? fullPass(known);
  // How its author fixes a conflict, read once each time the PR begins to conflict, or is retargeted while it conflicts: the settings rarely change.
  const conflicting = polled.mergeable === 'CONFLICTING';
  const linear = conflicting && (row.mergeable !== 'CONFLICTING' || polled.baseRef !== row.base_ref) ? linearHistory(row.repo, polled.baseRef ?? 'main') : row.linear_history;
  // Every read is in: from here on, the poll is stored.
  recovered();
  const stateAt = polled.state !== row.state ? at : row.state_at;
  // Changes requested counts from when Callboard first saw it, unless a human's review is dated later.
  const requestedAt = polled.reviewDecision === 'CHANGES_REQUESTED' && row.review_decision !== 'CHANGES_REQUESTED' ? at : null;
  const reviewAt = [row.review_at, polled.humanAt, requestedAt].filter((x): x is string => !!x).sort().pop() ?? null;
  run(c.db,
    `UPDATE prs SET state = ?, state_at = ?, merged_at = ?, merge_commit = ?, head_oid = ?, base_oid = ?, head_repo = ?, head_ref = ?, base_ref = ?, mergeable = ?, checks = ?, failing_json = ?, unsettled_json = ?, others_pending = ?,
       review_decision = ?, review_at = ?, fingerprint = ?, polled_at = poll_started_at, poll_started_at = NULL, due_at = ?, failures = 0, error = NULL, error_at = NULL, title = ?, body = ?, draft = ?, ci_json = ?, ci_passed_json = COALESCE(?, ci_passed_json), linear_history = ?
     WHERE task_id = ?`,
    polled.state, stateAt, polled.mergedAt, polled.mergeCommit, polled.head, polled.base, polled.headRepo, polled.headRef, polled.baseRef, polled.mergeable, polled.checks, JSON.stringify(polled.failing), JSON.stringify(polled.unsettled), polled.othersPending ? 1 : 0,
    polled.reviewDecision, reviewAt, fingerprint, due, polled.title, polled.body, polled.draft ? 1 : 0, JSON.stringify(ci), passed && JSON.stringify(passed), linear, row.task_id);
  if (polled.state !== row.state) {
    const what = polled.state === 'MERGED' ? `merged as ${polled.mergeCommit?.slice(0, 10) ?? 'an unknown commit'}` : polled.state === 'CLOSED' ? 'closed without merging' : polled.state.toLowerCase();
    logEvent(c.db, 'pr-state', `PR #${row.number} ${what}`, { task: row.task_id });
    c.out(`PR #${row.number} of ${row.task_id} ${what}`);
    if (polled.state === 'MERGED') {
      // Its base moved: the other open task PRs in the repository may conflict now, so poll them at once.
      pollAgain(c.db, "repo = ? AND task_id != ? AND (state IS NULL OR state = 'OPEN')", row.repo, row.task_id);
    }
  }
  if (polled.checks !== row.checks || polled.head !== row.head_oid) {
    if (polled.checks === 'failing') logEvent(c.db, 'pr-checks', `PR #${row.number} checks failing on ${polled.head?.slice(0, 10)}: ${polled.failing.map((f) => f.name).join(', ')}`, { task: row.task_id });
  }
  if (conflicting && row.mergeable !== 'CONFLICTING') {
    logEvent(c.db, 'pr-conflict', `PR #${row.number} conflicts with its base; its author ${linear ? `rebases, since ${linear}` : 'merges the base in'}`, { task: row.task_id });
  }
}

/** Whether the PR is one Callboard opened as a draft, or may have, whose title and body the developer has not approved: neither is on it yet. */
export function unapproved(db: DB, pr: Pick<PrRow, 'repo' | 'number'>): boolean {
  return one(db, 'SELECT 1 FROM draft_prs WHERE repo = ? AND number = ? AND approved_at IS NULL', pr.repo.toLowerCase(), pr.number) !== undefined;
}

/**
 * Why a task cannot record a PR as its own at a time, or null: Callboard
 * opened it as a draft for another task, whose approval was not on it then.
 * Recorded after that, the PR is handed over.
 */
export function othersDraft(db: DB, taskId: string, pr: Pick<PrRow, 'repo' | 'number'>, at: string): { task: string; why: string } | null {
  const d = one<{ task_id: string }>(db,
    'SELECT task_id FROM draft_prs WHERE repo = ? AND number = ? AND own = 1 AND task_id != ? AND (approved_at IS NULL OR approved_at >= ?)', pr.repo.toLowerCase(), pr.number, taskId, at);
  return d ? { task: d.task_id, why: `PR #${pr.number} is the draft Callboard opened for ${d.task_id}, whose title and body you have not approved` } : null;
}

/**
 * Removes each record another task has of a PR Callboard opened as a draft,
 * from before that draft's approval, and tells the developer: a PR on record
 * is the task's own to all that reads it (its publishing, its close, its
 * merge), so none may stay. One arises when a task records the PR before
 * Callboard, whose answer to the create was lost, finds that it is its own.
 */
export function dropOthersDrafts(c: { db: DB; out: (s: string) => void }): void {
  for (const p of all<PrRow & { owner: string }>(c.db,
    `SELECT p.*, d.task_id AS owner FROM prs p JOIN draft_prs d ON d.repo = p.repo AND d.number = p.number
     WHERE d.own = 1 AND d.task_id != p.task_id AND (d.approved_at IS NULL OR d.approved_at >= p.recorded_at)`)) {
    const why = `PR #${p.number} is not ${p.task_id}'s: Callboard opened it as a draft for ${p.owner}, so ${p.task_id} has it on record no longer`;
    run(c.db, 'DELETE FROM prs WHERE task_id = ?', p.task_id);
    const reason = `${why}. If it is to be ${p.task_id}'s: once PR #${p.number} carries the title and body you approve for ${p.owner}, callboard pr --task ${p.task_id} --url ${p.url} hands it over`;
    const client = workspaceOfTask(c.db, p.task_id) ?? null;
    run(c.db, `INSERT INTO rejected_signals (at, spool_name, reason, payload, client, task_id, told) VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(spool_name) DO UPDATE SET at = excluded.at, reason = excluded.reason, payload = excluded.payload, dismissed = 0, client = excluded.client, task_id = excluded.task_id, told = excluded.told`,
      now(), `others-draft:${p.task_id}:${p.repo}#${p.number}`,
      reason,
      JSON.stringify({ kind: 'pr', task: p.task_id, url: p.url }), client, p.task_id, toldOf(c.db, client, p.owner));
    logEvent(c.db, 'pr', why, { task: p.task_id });
    c.out(why);
  }
}

/**
 * The developer's request to mark the task's PR ready, while it is not done:
 * the one their latest approval carries, or callboard pr ready made since. A
 * ready recorded since the request settles it for good, so a PR someone
 * turns back into a draft stays one. With except, as if that question had
 * not been approved.
 */
export function readyWanted(db: DB, taskId: string, except = 0): { question: number; at: string } | null {
  const qn = one<{ id: number; pr_ready: number | null; pr_ready_at: string | null }>(db,
    "SELECT id, pr_ready, pr_ready_at FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'answered' AND approved_doc IS NOT NULL AND id != ? ORDER BY id DESC LIMIT 1", taskId, except);
  if (!qn || qn.pr_ready !== 1 || !qn.pr_ready_at) return null;
  if (one(db, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'ready' AND status = 'done' AND at >= ?", taskId, qn.pr_ready_at)) return null;
  return { question: qn.id, at: qn.pr_ready_at };
}

/** A poll begun since the request that found the PR ready settles it at once, whatever else the pass does or cannot do: the next poll may find it a draft again, which then stays one. */
function settleSeenReady(db: DB, taskId: string, polled: { state: string | null; draft: boolean; head: string | null }, began: string): void {
  if (polled.draft || polled.state !== 'OPEN') return;
  const want = readyWanted(db, taskId);
  if (!want || began < want.at) return;
  run(db, "INSERT INTO publishes (task_id, step, commit_sha, question_id, status, at) VALUES (?, 'ready', ?, ?, 'done', ?)", taskId, polled.head, want.question, now());
}

/** Whether Callboard publishes the task's work: a pair task's, never a solo worker's. */
export function publishesFor(db: DB, taskId: string): boolean {
  return one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'author'", taskId) !== undefined;
}

/** The command that marks a draft PR ready: Callboard's own once it carries a body the developer approved, else gh's. */
export function readyCommand(db: DB, pr: PrRow): string {
  return pr.body_question === null || !publishesFor(db, pr.task_id) ? `gh pr ready ${pr.url}` : `callboard pr ready ${pr.task_id}`;
}

/** Why nobody should merge the open PR yet, or null: its text is not approved, or it is a draft. */
export function prHold(db: DB, pr: PrRow): string | null {
  if (unapproved(db, pr)) return `you have not approved the title and body of PR #${pr.number}${pr.draft ? ', a draft' : ''}`;
  if (!pr.draft) return null;
  return readyWanted(db, pr.task_id) ? `PR #${pr.number} is a draft, which Callboard is to mark ready` : `PR #${pr.number} is a draft (to mark it ready: ${readyCommand(db, pr)})`;
}

/** That checks fail on the PR's head, and which run of CI asked for passed there, which GitHub shows in none of the PR's checks. It claims no order among them: a rerun, or another workflow, may have failed since, and two requested runs may overlap. */
export function failingWords(db: DB, p: PrRow): string {
  const asked = laterPass(db, p);
  return `checks failing${asked ? `; requested CI run ${asked.run} passed on this commit${asked.failed ? `, and requested run ${asked.failed} failed` : ''}` : ''}`;
}

/** The PR on one line, for status and the console: "PR #98 open · checks failing · changes requested". */
export function prSummary(db: DB, p: PrRow | undefined): string | null {
  if (!p) return null;
  const head = `PR #${p.number}`;
  if (p.state === 'MERGED') return `${head} merged${p.merge_commit ? ` as ${p.merge_commit.slice(0, 10)}` : ''}`;
  if (p.state === 'CLOSED') return `${head} closed without merging`;
  const parts = [p.draft ? `${head} draft` : p.state ? `${head} open` : `${head} (not polled yet)`];
  if (unapproved(db, p)) parts.push('title and body not approved yet');
  if (p.checks === 'failing') parts.push(failingWords(db, p));
  else if (p.checks === 'pending') parts.push('checks running');
  else if (p.checks === 'passing') parts.push('checks passing');
  if (p.mergeable === 'CONFLICTING') parts.push('conflicts with its base');
  if (p.review_decision === 'CHANGES_REQUESTED') parts.push('changes requested');
  else if (p.review_decision === 'APPROVED') parts.push('approved');
  if (p.error) parts.push(`gh failing: ${p.error}`);
  return parts.join(' · ');
}

/** A task's PR as a heading shows it beside the task's ID. */
export interface PrRef {
  /** Its number, and in a word how it stands unless it is open and ready: "#198", "#198 draft", "#198 merged", "#198 closed". */
  ref: string;
  url: string;
}

/** The task's PR for a heading; null while it has none. */
export function prRef(p: PrRow | undefined): PrRef | null {
  if (!p) return null;
  const word = p.state === 'MERGED' ? ' merged' : p.state === 'CLOSED' ? ' closed' : p.draft ? ' draft' : '';
  return { ref: `#${p.number}${word}`, url: p.url };
}

export function failingChecks(p: PrRow): FailingCheck[] {
  return p.failing_json ? (JSON.parse(p.failing_json) as FailingCheck[]) : [];
}

/**
 * Whether a check besides the CI check's jobs is still running, as last
 * polled. A version that did not keep it may have polled last: then any check
 * that runs counts, and null where a failure hides whether one does.
 */
export const othersRun = (p: PrRow): boolean | null =>
  p.others_pending !== null ? p.others_pending === 1 : p.checks === 'failing' ? null : p.checks === 'pending';

export function unsettledChecks(p: PrRow): UnsettledCheck[] {
  return p.unsettled_json ? (JSON.parse(p.unsettled_json) as UnsettledCheck[]) : [];
}
