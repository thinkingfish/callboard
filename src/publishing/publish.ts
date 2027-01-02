// What Callboard publishes for a pair task once the developer approved its
// PR body: it pushes each converged commit to the task's branch on origin,
// opens the PR with the approved title and body exactly, and sets the body
// again when the developer approves a new one. It runs in the watcher, with
// the developer's own git and gh credentials, so an author in a lane, parked,
// or gone needs none. Where pr.draft-at-convergence is on, it pushes and
// opens the PR at the convergence, before the approval, as a draft whose text
// says nothing of the task (draftText). A push is forced only for a rebase that
// Callboard asked for in a stack (src/stackwork.ts), and only over a commit it
// put there itself. Every attempt is a row in
// publishes; a failed one waits for the developer (attention shows the error
// and the command to run by hand) until they retry it or do it by hand. One
// that could not reach GitHub needs neither: it is tried again by itself
// (src/outage.ts), with the same looks at what GitHub has as any retry.
//
// GitHub may answer a write passes after it was asked, or never. Each write
// runs as a child of its own (src/github.ts), and its outcome is recorded by
// what it was for (its ctx) whenever it ends: a task has one at a time, and
// publishes nothing else meanwhile. An open or an edit that did not end well
// may still have reached GitHub, so it is compared with what GitHub has
// before anything is recorded. Only one that could not reach GitHub is made
// again by itself, and that one looks first.
//
// What to do next is one pure function's to say (nextPublish,
// src/core/publish.ts): publishPass reads the facts it asks for and does it.
import { fileURLToPath } from 'node:url';
import { fetchBase } from '../launch.ts';
import { execFileSync } from '../spawn.ts';
import { type DB, getSetting, logEvent, now, tx } from '../db.ts';
import { normalizeRemote, remoteOf } from '../derive.ts';
import { hasCommits, isAncestor } from '../followup.ts';
import { blocks, checkCommit, checkedCommit, checkedThere, gh, githubHead, githubSlug, mayBePublic, privateNamesFor, visibilityOf } from '../privacy.ts';
import { placesOf, redact, scanText } from '../core/privacy.ts';
import { githubRefPath } from '../core/check.ts';
import { LISTED_FIELDS, STOPPED, draftText, editOutcome, listArgs, lostOpen, newestBefore, openedSince, sameBody, sameTitle, textAmong, unreachable, type ListedPr, type PrText, type WriteRead, type WriteSpec } from '../core/ghwrites.ts';
import { nextPublish, NOT_THERE, UNCHECKED, type Act, type Ask, type Attempt } from '../core/publish.ts';
import { type CallRow, type Ended, firstLine, gotNoAnswer, letPending, settleWrites, startWrite, writeError, writeFile, writeOf } from '../github.ts';
import { nextTry, publishesForward, readsForward, unreached, unsent } from '../outage.ts';
import { dropOthersDrafts, failingWords, parsePrUrl, pollAgain, publishesFor, readyWanted, samePr, unapproved, viewerLogin } from '../prwatch.ts';
import { draftAtConvergence } from '../prefs.ts';
import { baseOf, belowBranch, goingInto, groundOf, measuredFrom, moveOf, movePending, rebaseOwed, stackHold } from '../stackwork.ts';
import { storeVersion } from '../documents.ts';
import { copiesArgs } from '../copies.ts';
import { all, one, q, run, type DocumentRow, type PrRow, type PublishRow, type QuestionRow, type TaskRow } from '../store.ts';
import { lineDiff, type DiffLine } from '../core/document.ts';

type Out = { db: DB; out: (s: string) => void };

export { sameBody };

/**
 * The commit of a revision the author handed in after the one given, which
 * the developer saw, or null: with a submission, or with a round of the
 * review. The one they saw may have come either way too.
 */
export function newerRevision(db: DB, taskId: string, seen: string | null): string | null {
  const last = q.latestSubmission(db, taskId);
  if (!seen || !last) return null;
  const own = one<{ id: number | null }>(db, 'SELECT MAX(id) AS id FROM submissions WHERE task_id = ? AND commit_sha = ?', taskId, seen)?.id;
  const round = one<{ n: number | null }>(db, 'SELECT MAX(n) AS n FROM rounds WHERE task_id = ? AND commit_sha = ?', taskId, seen)?.n;
  if (last.commit_sha !== seen && (own ? last.id > own : !!round && last.rounds_before >= round)) return last.commit_sha;
  const reply = round ? one<{ commit_sha: string }>(db, "SELECT commit_sha FROM rounds WHERE task_id = ? AND role = 'author' AND n > ? AND commit_sha != ? ORDER BY n DESC LIMIT 1", taskId, round, seen) : undefined;
  return reply?.commit_sha ?? null;
}

/**
 * Whether an approval counts no more: the author submitted a newer revision
 * before it took effect, which is when the PR carries its text, or that of a
 * later one. One from before Callboard published is its author's to act on.
 */
function lapsed(db: DB, qn: QuestionRow): boolean {
  const pr = q.pr(db, qn.task_id!);
  if (pr?.state === 'MERGED' || (pr?.body_question ?? 0) >= qn.id) return false;
  return (qn.answered_at ?? '') >= getSetting(db, 'publishes_since', '') && newerRevision(db, qn.task_id!, qn.commit_sha) !== null;
}

/** What a command that approves the question names its commit with, so that it is refused once the question is for another: " --commit <sha>", or "". */
export const forCommit = (qn: QuestionRow | undefined): string => (qn?.commit_sha ? ` --commit ${qn.commit_sha.slice(0, 10)}` : '');

/** The task's approved PR-body questions, the latest first. */
const approvals = (db: DB, taskId: string) =>
  all<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'answered' AND approved_doc IS NOT NULL ORDER BY id DESC", taskId);

/** The approvals of the task that lapsed and were not asked again yet, the oldest first. None while GitHub may still take one: what comes of that decides. */
export function lapsedApprovals(db: DB, taskId: string): QuestionRow[] {
  const step = writeOf(db, taskId)?.step;
  return step === 'open' || step === 'body' ? [] : approvals(db, taskId).filter((x) => lapsed(db, x)).reverse();
}

/** The task's latest approved PR-body question whose approval counts, with the body version the developer approved. */
export function approvedBody(db: DB, taskId: string): { qn: QuestionRow; doc: DocumentRow } | undefined {
  const qn = approvals(db, taskId).find((x) => !lapsed(db, x));
  const doc = qn ? one<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', qn.approved_doc) : undefined;
  return qn && doc ? { qn, doc } : undefined;
}

/** The body Callboard last set on the task's PR (the approved one it carries), or undefined. */
export function bodyOnPr(db: DB, pr: PrRow): { qn: QuestionRow; doc: DocumentRow } | undefined {
  if (pr.body_question === null) return undefined;
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ? AND task_id = ?', pr.body_question, pr.task_id);
  const text = qn?.approved_doc ?? qn?.lapsed_doc;
  const doc = text ? one<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', text) : undefined;
  return qn && doc ? { qn, doc } : undefined;
}

/**
 * Where a PR title or body would publish a name the developer marked
 * private, as places (never the names): empty when no names are marked, or
 * the repository is known to be private.
 */
export function privateInBody(db: DB, task: TaskRow, title: string, text: string, label: string, remote = remoteOf(task.repo)): string[] {
  const names = privateNamesFor(db, task);
  if (!names.length || !mayBePublic(visibilityOf(remote, db).visibility)) return [];
  return placesOf([...scanText('the PR title', title, names), ...scanText(label, text, names)]);
}

/** The repository a recorded PR is in, as remoteOf names one. */
export const prRemote = (pr: Pick<PrRow, 'repo'>) => `github.com/${pr.repo}`.toLowerCase();

/** The PR's title: the one the developer approved with the body, else the task's title, else its branch. */
export function prTitle(task: TaskRow, qn: QuestionRow): string {
  return (qn.title ?? '').trim() || task.title.trim() || task.branch;
}

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** origin/<branch> as this machine last saw it: after Callboard's own push, the commit it pushed. */
export function remoteHead(repo: string, branch: string): string | null {
  return git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]) || null;
}

const sq = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
const command = (argv: string[]) => argv.map(sq).join(' ');

function pushCommand(task: TaskRow, commit: string, lease?: string): string {
  return command(['git', '-C', task.repo, 'push', ...(lease ? [`--force-with-lease=refs/heads/${task.branch}:${lease}`] : []), 'origin', `${commit}:refs/heads/${task.branch}`]);
}

/** git push without a terminal: a credential prompt fails at once instead of waiting. */
function pushEnv(repo: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (!env['GIT_SSH_COMMAND'] && !git(repo, ['config', '--get', 'core.sshCommand'])) env['GIT_SSH_COMMAND'] = 'ssh -o BatchMode=yes';
  return env;
}

/** lease: the commit on GitHub that the push may replace, and no other. */
const pushArgs = (commit: string, branch: string, lease: string | null = null) =>
  ['push', '--porcelain', ...(lease ? [`--force-with-lease=refs/heads/${branch}:${lease}`] : []), 'origin', `${commit}:refs/heads/${branch}`];

/** Whether git said, with --porcelain, that this push moved the branch: a commit that was there already is not one it put there. */
const movedBranch = (out: string, branch: string) => out.split('\n').some((l) => /^[ +*]\t/.test(l) && l.split('\t')[1]!.endsWith(`:refs/heads/${branch}`));

/** git's own lines about what went wrong with a push. */
function pushError(stderr: string): string {
  const lines = stderr.split('\n').map((l) => l.trim()).filter(Boolean);
  const told = lines.filter((l) => /^(error|fatal|remote:|!|hint: Updates were rejected)/.test(l));
  return withoutCredentials((told.length ? told : lines).slice(0, 4).join(' ') || 'git push failed');
}

function record(c: Out, task: TaskRow, row: Pick<PublishRow, 'step' | 'commit_sha' | 'question_id' | 'status' | 'error' | 'command'> & { before?: WriteRead | null; retryAt?: string; to?: { slug: string; confirmed: boolean } }): void {
  // It could not reach GitHub before, and now it did: the others need not wait out their pauses. Any other success says nothing new.
  if (row.status === 'done' && unreached(latestLike(c.db, task.id, row))) publishesForward(c.db);
  run(c.db, 'INSERT INTO publishes (task_id, step, commit_sha, question_id, status, error, command, at, before_json, retry_at, repo, ref, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    task.id, row.step, row.commit_sha, row.question_id, row.status, row.error, row.command, now(), row.before ? JSON.stringify(row.before) : null, row.retryAt ?? null,
    row.to?.slug ?? null, row.to ? task.branch : null, row.to?.confirmed ? 1 : 0);
}

/**
 * Records a failed attempt, and tells of it. lost: the error that says GitHub
 * could not be reached, or null; such an attempt is made again by itself, and
 * told of only the first time in a row.
 */
function recordFailure(c: Out, task: TaskRow, row: Omit<Parameters<typeof record>[2], 'status' | 'retryAt'>, lost: string | null, event: string, said: string): void {
  if (!lost) record(c, task, { ...row, status: 'failed' });
  else {
    const { unreachable, at } = nextTry(latestLike(c.db, task.id, row));
    record(c, task, { ...row, status: 'failed', before: { ...row.before, unreachable }, retryAt: at });
    if (unreachable.tries > 1) return;
  }
  logEvent(c.db, 'publish-failed', lost ? `${event}; Callboard tries again by itself, less often each time` : event, { task: task.id });
  c.out(`${task.id}: ${said}`);
}

/** Why a write did not get through to GitHub, or null: it ended otherwise, or GitHub refused it. */
const lostWrite = (file: string, end: Ended): string | null => (end.how === 'limit' ? writeError(file, end) : end.how === 'exited' && end.code !== 0 ? unreachable(end.err) : null);

/** The latest attempt at one step for one commit or question, or undefined. */
function lastAttempt(db: DB, taskId: string, step: PublishRow['step'], key: { commit: string } | { question: number } | 'any'): PublishRow | undefined {
  if (key === 'any') return one<PublishRow>(db, 'SELECT * FROM publishes WHERE task_id = ? AND step = ? ORDER BY id DESC LIMIT 1', taskId, step);
  return 'commit' in key
    ? one<PublishRow>(db, 'SELECT * FROM publishes WHERE task_id = ? AND step = ? AND commit_sha = ? ORDER BY id DESC LIMIT 1', taskId, step, key.commit)
    : one<PublishRow>(db, 'SELECT * FROM publishes WHERE task_id = ? AND step = ? AND question_id = ? ORDER BY id DESC LIMIT 1', taskId, step, key.question);
}

/** The latest attempt at what this one was for: one commit's push or base change, one question's open, edit, or ready, or any draft. */
function latestLike(db: DB, taskId: string, r: Pick<PublishRow, 'step' | 'commit_sha' | 'question_id'>): PublishRow | undefined {
  return lastAttempt(db, taskId, r.step, r.step === 'push' || r.step === 'retarget' ? { commit: r.commit_sha! } : r.step === 'draft' ? 'any' : { question: r.question_id! });
}

/** A failed attempt that is not to be made again now: the developer has not asked for it, or its next try by itself is not due. */
const waiting = (r: PublishRow | undefined) => !!r && r.status === 'failed' && (!r.retry_at || r.retry_at > now());

const attemptNow = (r: PublishRow | undefined): Attempt => (r?.status !== 'failed' ? 'none' : waiting(r) ? 'failed' : 'retry');

/**
 * Whether the converged commit is published already: Callboard pushed it, or
 * the developer did. With a PR recorded, only the PR counts: its head as the
 * watcher last read it from GitHub, or a push Callboard made since the PR was
 * recorded, which destination() checked was to the PR's head branch. Nothing
 * else says the PR has the commit: origin/<branch> may be where an earlier
 * push URL went, and an older push may be to a branch the PR does not follow.
 * Without a PR, Callboard's push counts, and so does origin/<branch> when
 * every push URL is on GitHub: git moves it on a push to a path on this
 * machine too, which GitHub may never see.
 */
function pushed(db: DB, task: TaskRow, commit: string): boolean {
  const last = lastAttempt(db, task.id, 'push', { commit });
  const done = last?.status === 'done' ? last : undefined;
  const pr = q.pr(db, task.id);
  if (pr) return pr.head_oid === commit || (!!done && (done.at >= pr.recorded_at || pr.recorded_by === 'callboard') && followsBranch(task, pr));
  if (done) return true;
  return remoteHead(task.repo, task.branch) === commit && !pushUrls(task.repo).some(localPath);
}

/** Whether the PR's head, as the watcher read it, is the task's branch in origin's repository. */
function followsBranch(task: TaskRow, pr: PrRow): boolean {
  const slug = githubSlug(remoteOf(task.repo));
  return !!slug && !!pr.head_repo && pr.head_repo.toLowerCase() === slug.toLowerCase() && pr.head_ref === task.branch && prRemote(pr) === `github.com/${slug}`;
}

/** origin's push URLs: git pushes to each. */
function pushUrls(repo: string): string[] {
  return (git(repo, ['remote', 'get-url', '--push', '--all', 'origin']) ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
}

/**
 * Where a push to origin lands, or why Callboard does not push there. The
 * repository is the GitHub one origin's fetch URL names (remoteOf): the one
 * Callboard checks for private names and opens the PR in. Callboard pushes
 * only when it can name it, so an ssh host alias or a host other than GitHub
 * is refused before any transfer. Once a PR is recorded it must be the PR's,
 * so later commits go where the PR is. Git pushes to every push URL of
 * origin (its pushurl values, else its url values, each rewritten by
 * url.<base>.pushInsteadOf), so each must name that repository too, or be a
 * path on this machine, which publishes nothing; `local` then says GitHub
 * must be asked whether it has the commit. The text never shows a credential
 * a URL carries.
 */
export function destination(db: DB, task: TaskRow): { problem: string } | { wait: string } | { slug: string; local: boolean } {
  const urls = (args: string[]) => (git(task.repo, ['remote', 'get-url', ...args, 'origin']) ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
  const fetchUrl = urls([])[0];
  const pushUrls = urls(['--push', '--all']);
  const names = privateNamesFor(db, task);
  const say = (text: string) => ({ problem: redact(withoutCredentials(text), names) });
  if (!fetchUrl || !pushUrls.length) return say(`${task.repo} has no origin to push to`);
  const home = remoteOf(task.repo);
  const slug = githubSlug(home);
  if (!slug) {
    return say(`origin fetches from ${fetchUrl}, which Callboard cannot tell is a GitHub repository (an ssh host alias, or another host), so it can neither check it for private names nor open the PR there. ` +
      `To publish from Callboard, set origin's URL to the repository's GitHub URL (git remote set-url origin https://github.com/<owner>/<name>.git), or push and open the PR by hand`);
  }
  const pr = q.pr(db, task.id);
  if (pr && prRemote(pr) !== home) {
    return say(`origin is ${slug} now, but PR #${pr.number} is on ${pr.repo}, so pushing there would not update the PR. ` +
      `To publish from Callboard, point origin back at the PR's repository (git remote set-url origin https://github.com/${pr.repo}.git), or push by hand`);
  }
  // The PR follows its head: a branch that may be in a fork, or named otherwise than the task's.
  if (pr && (!pr.head_repo || !pr.head_ref)) return { wait: `the watcher has not read PR #${pr.number}'s head yet` };
  if (pr && (pr.head_repo!.toLowerCase() !== slug.toLowerCase() || pr.head_ref !== task.branch)) {
    return say(`PR #${pr.number} follows ${pr.head_ref} on ${pr.head_repo}, not ${task.branch} on ${slug}, so pushing ${task.branch} would not update it. ` +
      `Push the converged commit to the PR's branch by hand, or record a PR whose head is ${task.branch} (callboard pr --task ${task.id} --url <its URL>)`);
  }
  const off = pushUrls.filter((u) => !localPath(u) && normalizeRemote(u) !== home);
  if (off.length) {
    const what = (u: string) => normalizeRemote(u) === null ? 'which Callboard cannot tell is the same repository' : 'a different repository';
    const where = off.length === 1 ? `${off[0]!}, ${what(off[0]!)}` : off.map((u) => `${u} (${what(u)})`).join(' and ');
    const fix = git(task.repo, ['config', '--get-all', 'remote.origin.pushurl'])
      ? `remove origin's push URL so that git pushes where it fetches (git config --unset-all remote.origin.pushurl)`
      : urls(['--all']).length > 1
        ? `keep one URL for origin, since git pushes to each (git config --get-all remote.origin.url lists them)`
        : `remove the url.<base>.pushInsteadOf rule that rewrites it (git config --get-regexp 'pushinsteadof$' shows it)`;
    return say(`origin fetches from ${fetchUrl} but ${off.length < pushUrls.length ? 'also ' : ''}pushes to ${where}. ` +
      `Callboard pushes only to the repository it checks for private names and opens the PR in; to publish from Callboard, ${fix}, or push and open the PR by hand`);
  }
  return { slug, local: pushUrls.some(localPath) };
}

/** Text with the user and password a URL may carry (https://user:token@host/…) taken out. */
export const withoutCredentials = (text: string) => text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, '$1');

/** A remote that is a path on this machine: pushing there publishes nothing. */
const localPath = (url: string) => /^(\/|\.\.?\/|~\/|file:\/\/)/.test(url.trim());

/** Why Callboard does not push the converged commit, which waits for the developer: origin is no repository it can publish to, or only a force push would do. */
function refusePush(c: Out, task: TaskRow, commit: string, why: { problem: string } | { protected: string } | { head: string; slug: string }): void {
  if ('problem' in why) {
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error: why.problem, command: null });
    logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: origin is not a repository Callboard can publish to`, { task: task.id });
    c.out(`${task.id}: not pushed: origin is not a repository Callboard can publish to`);
    return;
  }
  if ('protected' in why) {
    const error = `${task.branch} was rebased as Callboard asked, so it has to be pushed over what GitHub has, and ${why.protected}`;
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: null });
    logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: ${error}`, { task: task.id });
    c.out(`${task.id}: not pushed: ${error}`);
    return;
  }
  if (movePending(c.db, task.id)) {
    const head = why.head.slice(0, 10);
    const error = `${task.branch} was rebased as Callboard asked, but it is at ${head} on GitHub, which Callboard cannot tell is a commit it pushed itself (someone else pushed it, or GitHub's answer to the push was lost), so it does not replace it`;
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: null, before: { head: why.head }, to: { slug: why.slug, confirmed: false } });
    logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: ${error}`, { task: task.id });
    c.out(`${task.id}: not pushed: ${error}`);
    return;
  }
  const error = `the converged commit ${commit.slice(0, 10)} does not descend from ${why.head.slice(0, 10)}, the head of ${task.branch} on origin (the branch was rebased, or someone else pushed to it); Callboard never force-pushes`;
  record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: pushCommand(task, commit, why.head) });
  logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: ${error}`, { task: task.id });
  c.out(`${task.id}: not pushed: ${error}`);
}

/** Pushes the converged commit, forced only over the commit given as the lease; true when that ended well within the pass's wait. */
function push(c: Out, task: TaskRow, commit: string, to: { slug: string; local: boolean }, lease: string | null = null): boolean {
  const ctx: PushCtx = { commit, slug: to.slug, local: to.local, lease };
  startWrite(c.db, {
    task: task.id, step: 'push', what: `pushing ${commit.slice(0, 10)} to ${task.branch} for ${task.id}`, ctx,
    command: () => ({ file: 'git', args: pushArgs(commit, task.branch, lease), cwd: task.repo, env: pushEnv(task.repo) }),
  });
  settlePublishes(c, task.id);
  return !writeOf(c.db, task.id) && lastAttempt(c.db, task.id, 'push', { commit })?.status === 'done';
}

/** What a push was for: the commit, and the GitHub repository it is to reach, by a path on this machine or not. */
interface PushCtx {
  commit: string;
  slug: string;
  local: boolean;
  /** The commit it may replace; none for a push that is not forced. */
  lease?: string | null;
}

function settlePush(c: Out, task: TaskRow, r: CallRow, end: Ended, finish: (fn: () => void) => void): void {
  const { commit, slug, local, lease } = JSON.parse(r.ctx_json!) as PushCtx;
  const failed = (error: string, command: string | null, event: string, said: string, lost: string | null) =>
    finish(() => recordFailure(c, task, { step: 'push', commit_sha: commit, question_id: null, error, command }, lost, event, said));
  const ok = end.code === 0;
  let there: string | null = null;
  let unread: string | null = null;
  if (!ok || local) {
    // git reports a push to a path on this machine as done, but GitHub has the commit only if that path reaches it; and
    // a push whose answer was lost may have arrived: ask GitHub.
    try {
      there = githubHead(slug, task.branch, task.repo);
    } catch (e) {
      letPending(e);
      unread = (e as Error).message;
    }
  }
  if (!ok && there !== commit) {
    // Its process went with no word: pushed again, on this pass or the next. Forced or not, git refuses if the branch has other commits than it was read with.
    if (end.how === 'gone') return finish(() => {
      // Recorded as one to try again: from here on, GitHub may have the branch.
      record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error: 'interrupted', command: null });
      run(c.db, 'UPDATE publishes SET retry_at = at WHERE id = last_insert_rowid()');
      logEvent(c.db, 'publish', `the push of ${commit.slice(0, 10)} to ${task.branch} was interrupted; Callboard pushes it again`, { task: task.id });
    });
    const lost = lostWrite('git push', end);
    const error = lost ? withoutCredentials(lost) : pushError(`${end.err}\n${end.out}`);
    return failed(error, pushCommand(task, commit, lease ?? undefined), `git push of ${commit.slice(0, 10)} to ${task.branch} failed: ${error}`, `git push failed: ${error}`, lost);
  }
  if (ok && local && unread !== null) {
    // Nobody knows whether GitHub has it: the next try asks again.
    const to = `${task.branch} on ${slug}`;
    return failed(
      `git pushed ${commit.slice(0, 10)} to a path on this machine that origin pushes to, and whether ${to} has it could not be checked: gh could not read it (${unread})`,
      null, `could not check whether ${to} has ${commit.slice(0, 10)}, which git pushed to a path on this machine: ${unread}`, `push not checked: gh could not read ${to}: ${unread}`, unreachable(unread));
  }
  if (ok && local && there !== commit) {
    // Not done. origin/<branch> is left as git set it (a fetch elsewhere may move it at any time): pushed() does not trust it here.
    return failed(
      `git pushed ${commit.slice(0, 10)} to a path on this machine that origin pushes to, but ${task.branch} on ${slug} ` +
        `${there ? `is at ${there.slice(0, 10)}` : 'does not exist'}, so GitHub does not have the converged commit. ` +
        `Check where origin pushes (git remote get-url --push --all origin)`,
      null, `did not push ${commit.slice(0, 10)} to ${task.branch} on ${slug}: GitHub's branch is not it`, `not pushed: GitHub's ${task.branch} is not ${commit.slice(0, 10)}`, null);
  }
  finish(() => {
    // origin/<branch> is git's to move (a fetch elsewhere may move it at any time); the watcher polls the PR at once instead.
    pollAgain(c.db, 'task_id = ?', task.id);
    readsForward(c.db);
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'done', error: null, command: null, to: { slug, confirmed: ok && !local && movedBranch(end.out, task.branch) } });
    logEvent(c.db, 'publish', `Callboard pushed ${commit.slice(0, 10)} to ${task.branch} on origin${lease ? `, in place of ${lease.slice(0, 10)}, which it had pushed before the rebase` : ''}`, { task: task.id });
    c.out(`${task.id}: pushed ${commit.slice(0, 10)} to origin/${task.branch}`);
  });
}

/** The child that reads, checks, and writes in one process (src/publishing/ghwrite.ts), told what to do by the spec.json beside its answers. */
function guarded(task: TaskRow, spec: WriteSpec): Pick<Parameters<typeof startWrite>[1], 'command' | 'files'> {
  return {
    files: { 'spec.json': JSON.stringify(spec) },
    command: (dir) => ({ file: process.execPath, args: [...copiesArgs(), fileURLToPath(new URL('./ghwrite.ts', import.meta.url)), dir], cwd: task.repo, env: pushEnv(task.repo) }),
  };
}

const readOf = (r: CallRow): WriteRead | null => {
  const s = writeFile(r, 'read.json');
  return s ? (JSON.parse(s) as WriteRead) : null;
};

/** What the last failed attempt at this step for this question read before it wrote, or null. */
function beforeOf(last: PublishRow | undefined): WriteRead | null {
  return last?.status === 'failed' && last.before_json ? (JSON.parse(last.before_json) as WriteRead) : null;
}

/** A failed attempt for an approved body that would publish a private name: the places, never the names. */
function privateFailure(c: Out, task: TaskRow, step: 'open' | 'body', a: { qn: QuestionRow; doc: DocumentRow }, places: string[]): void {
  const error = `the title or body you approved in Q${a.qn.id} holds a name marked private (not shown here), at ${places.join(', ')}, so Callboard does not publish it. ` +
    `Approve a body without it (the author asks again), or take the name off the list if it may appear here`;
  record(c, task, { step, commit_sha: null, question_id: a.qn.id, status: 'failed', error, command: null });
  logEvent(c.db, 'publish-failed', `did not ${step === 'open' ? 'open the PR' : 'set the PR body'}: Q${a.qn.id}'s title or body holds a private name, at ${places.join(', ')}`, { task: task.id });
  c.out(`${task.id}: Q${a.qn.id} holds a private name; not published`);
}

/** An approved PR body. */
type Approval = { qn: QuestionRow; doc: DocumentRow };

/** What opening the PR takes: gh's arguments, and what the attempt is for. */
type Opening = Pick<OpenCtx, 'step' | 'question' | 'title' | 'body' | 'after' | 'drafted' | 'asDraft' | 'byHand'> & { argv: string[] };

/** The PR to open with the approved title and body, or, with none approved, as a draft with the placeholder text; in the repository given, the one checked (null: origin names none on GitHub). */
function openingOf(db: DB, task: TaskRow, a: Approval | undefined, slug: string | null): Opening {
  const argv = (title: string, args: string[]) =>
    ['pr', 'create', '--repo', slug ?? '<owner>/<repo>', '--base', baseOf(db, task).want, '--head', task.branch, '--title', title, ...args];
  const drafted = newestFound(db, task.id, 'draft');
  if (!a) {
    const { title, body } = draftText(task.branch);
    // A draft opened by hand would not wait for the approval, so no command to open one is given.
    return { step: 'draft', question: null, title, body, drafted: drafted !== null, after: drafted, argv: argv(title, ['--body', body, '--draft']), byHand: null };
  }
  const title = prTitle(task, a.qn);
  // One that waits for a task below it opens as a draft too, whatever was asked: a request to mark it ready then waits for the bottom of the stack.
  const asDraft = a.qn.pr_ready === 0 || stackHold(db, task) !== null;
  const create = argv(title, ['--body-file', a.doc.path, ...(asDraft ? ['--draft'] : [])]);
  return {
    step: 'open', question: a.qn.id, title, body: a.doc.text, drafted: drafted !== null, after: newestFound(db, task.id, 'open') ?? drafted, asDraft,
    argv: create, byHand: `${command(['gh', ...create])}, then record it: callboard pr --task ${task.id} --url <the URL gh printed>`,
  };
}

/** The newest PR number that failed attempts at this step found before the first of them, whichever approval each was for: a PR any of them opened is above it. Null when none came that far. */
function newestFound(db: DB, taskId: string, step: 'draft' | 'open'): number | null {
  const r = one<PublishRow>(db, "SELECT * FROM publishes WHERE task_id = ? AND step = ? AND status = 'failed' AND json_extract(before_json, '$.newest') IS NOT NULL ORDER BY id DESC LIMIT 1", taskId, step);
  return beforeOf(r)?.newest ?? null;
}

/** What an attempt to open the PR is called in what Callboard says of it. */
const noun = (step: 'draft' | 'open', branch: string) => (step === 'draft' ? `a draft PR for ${branch}` : `the PR for ${branch}`);

/** The branch's name is private, and the placeholder title gives it. */
function privateDraft(c: Out, task: TaskRow, commit: string): void {
  const error = `the branch name, which the draft's title gives, holds a name marked private (not shown here)`;
  record(c, task, { step: 'draft', commit_sha: commit, question_id: null, status: 'failed', error, command: null });
  logEvent(c.db, 'publish-failed', `did not open a draft PR: ${error}`, { task: task.id });
  c.out(`${task.id}: draft PR not opened: ${error}`);
}

/** Origin is no repository Callboard can open the PR in. */
function refuseOpen(c: Out, task: TaskRow, commit: string, problem: string, a: Approval | undefined): void {
  const slug = githubSlug(remoteOf(task.repo));
  const o = openingOf(c.db, task, a, slug);
  const what = noun(o.step, task.branch);
  if (!slug) {
    const error = `origin of ${task.repo} is not a GitHub repository, so gh cannot open a PR there`;
    record(c, task, { step: o.step, commit_sha: null, question_id: o.question, status: 'failed', error, command: o.byHand });
    logEvent(c.db, 'publish-failed', `could not open ${what}: ${error}`, { task: task.id });
    c.out(`${task.id}: PR not opened: ${error}`);
    return;
  }
  record(c, task, { step: o.step, commit_sha: commit, question_id: o.question, status: 'failed', error: problem, command: null });
  logEvent(c.db, 'publish-failed', `did not open ${what}: origin is not a repository Callboard can publish to`, { task: task.id });
  c.out(`${task.id}: PR not opened: origin is not a repository Callboard can publish to`);
}

/**
 * Opens the PR on the converged commit and records it as callboard pr would.
 * The commit is pushed again first, never forced: it is a no-op when
 * origin's branch is that commit, and git refuses when someone moved it
 * since. That push is one like any other: origin's push URLs may have changed
 * since the commit was pushed, so the destination was checked again. Then
 * GitHub itself is asked for the branch's head, which the PR will take: it
 * must be the converged commit, so a PR never opens on commits whose review
 * did not converge, whatever git's configuration sent the push to.
 */
function open(c: Out, task: TaskRow, commit: string, slug: string, o: Opening): void {
  const { argv, ...rest } = o;
  const ctx: OpenCtx = { ...rest, commit, slug };
  startWrite(c.db, {
    task: task.id, step: o.step, what: `opening ${noun(o.step, task.branch)} of ${task.id}`, ctx,
    ...guarded(task, {
      kind: 'open', push: pushArgs(commit, task.branch), head: ['api', githubRefPath(slug, task.branch), '--jq', '.object.sha'],
      list: listArgs(slug, task.branch, baseOf(c.db, task).want, 'number'), commit, after: o.after, create: argv,
    }),
  });
  settlePublishes(c, task.id);
}

/**
 * What an open was for: a draft before any approval, or the PR with an
 * approved text; that text, the commit it was for, the newest PR number an
 * earlier attempt found before it (null for a first attempt), and whether an
 * earlier attempt may have opened a draft.
 */
interface OpenCtx {
  step: 'draft' | 'open';
  commit: string;
  /** The approved question; null for a draft. */
  question: number | null;
  slug: string;
  title: string;
  body: string;
  byHand: string | null;
  after: number | null;
  drafted: boolean;
  /** open: the developer keeps the PR a draft. */
  asDraft?: boolean;
}

function settleOpen(c: Out, task: TaskRow, r: CallRow, end: Ended, finish: (fn: () => void) => void): void {
  const x = JSON.parse(r.ctx_json!) as OpenCtx;
  // One begun before drafts existed.
  x.step ??= 'open';
  const what = noun(x.step, task.branch);
  const read = readOf(r);
  const newest = newestBefore(x.after, read);
  const before: WriteRead | null = newest === null ? null : { newest };
  const fail = (error: string, command: string | null = x.byHand, commit: string | null = null, event = `could not open ${what}: ${error}`, said = `PR not opened: ${error}`, lost: string | null = null) =>
    finish(() => recordFailure(c, task, { step: x.step, commit_sha: commit, question_id: x.question, error, command, before }, lost, event, said));
  /** One that did not get through to GitHub, which is tried again by itself. */
  const unsent = (error: string, lost: string) => fail(withoutCredentials(error), x.byHand, null, undefined, undefined, lost);
  /** draft: what it opened is a draft with the placeholder text, whichever attempt opened it. carries: the approval whose text it has, and whether it is a draft. */
  const opened = (url: string, how = 'opened', draft = x.step === 'draft', carries = { question: x.question, asDraft: x.asDraft }) => finish(() => {
    const pr = parsePrUrl(url)!;
    if (draft) recordDraft(c, task, { ...pr, url }, true);
    const had = q.pr(c.db, task.id);
    if (had && !samePr(had.url, url)) {
      // An open starts only while no PR is recorded, so someone recorded this one meanwhile: it stays, and the developer decides about the other.
      const error = `Callboard opened PR #${pr.number} (${url}) for ${task.branch}, but PR #${had.number} was recorded for ${task.id} meanwhile, so #${had.number} stays the task's`;
      record(c, task, { step: x.step, commit_sha: null, question_id: x.question, status: 'failed', error, command: null, before: { opened: url } });
      logEvent(c.db, 'publish-failed', error, { task: task.id });
      c.out(`${task.id}: ${error}`);
      return;
    }
    run(c.db, 'DELETE FROM prs WHERE task_id = ?', task.id);
    // Its head is the branch Callboard pushed, in the repository it opened it in.
    run(c.db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by, body_question, head_repo, head_ref, draft) VALUES (?, ?, ?, ?, ?, 'callboard', ?, ?, ?, ?)",
      task.id, url, pr.repo, pr.number, now(), draft ? null : carries.question, x.slug, task.branch, draft || carries.asDraft ? 1 : 0);
    record(c, task, { step: draft ? 'draft' : 'open', commit_sha: draft ? x.commit : null, question_id: draft ? null : carries.question, status: 'done', error: null, command: null });
    if (draft) {
      logEvent(c.db, 'pr', `Callboard ${how} draft PR #${pr.number} for ${task.branch}, whose text waits for your approval: ${url}; Callboard watches it`, { task: task.id });
      c.out(`${task.id}: opened draft PR #${pr.number} (${url})`);
      return;
    }
    // Opened ready, so a request to mark it ready is done.
    if (!carries.asDraft && readyWanted(c.db, task.id)?.question === carries.question) record(c, task, { step: 'ready', commit_sha: x.commit, question_id: carries.question, status: 'done', error: null, command: null });
    logEvent(c.db, 'pr', `Callboard ${how} PR #${pr.number}${carries.asDraft ? ', a draft,' : ''} with the body you approved in Q${carries.question}: ${url}; Callboard watches it`, { task: task.id });
    c.out(`${task.id}: opened PR #${pr.number} (${url})`);
  });
  const url = end.code === 0 ? end.out.split('\n').map((l) => l.trim()).reverse().find((l) => parsePrUrl(l)) : undefined;
  if (url) return opened(url);
  const stop = end.code === STOPPED ? read?.stop : undefined;
  const short = x.commit.slice(0, 10);
  const cut = stop ? unreachable(stop.error) : lostWrite('gh pr create', end);
  if (stop?.at === 'push') {
    if (cut) return unsent(cut, cut);
    return fail(`${task.branch} on origin is no longer the converged commit ${short}: pushing it again to check, git refused (${pushError(stop.error)}). ` +
      `Callboard opens the PR only on the commit whose review converged; see who moved the branch`, null, x.commit,
    `did not open ${what}: origin's branch is no longer ${short}`, `PR not opened: ${task.branch} on origin moved`);
  }
  if (stop?.at === 'head' || stop?.at === 'list') {
    const error = `gh could not ${stop.at === 'head' ? `read ${task.branch}` : `list the pull requests from ${task.branch}`} on ${x.slug}: ${firstLine(stop.error) ?? 'gh failed'}`;
    return cut ? unsent(error, cut) : fail(error);
  }
  if (stop?.at === 'moved') {
    return fail(`${read!.head ? `${task.branch} on ${x.slug} is at ${read!.head.slice(0, 10)}` : `${x.slug} has no branch ${task.branch}`}, not the converged commit ${short}, ` +
      `so a PR would not show the reviewed commits. Check where origin pushes (git remote get-url --push origin) and who moved the branch`, null, x.commit,
    `did not open ${what}: GitHub's branch is not ${short}`, `PR not opened: GitHub's ${task.branch} is not the converged commit`);
  }
  const said = end.code === 0 ? `gh pr create printed no PR URL: ${end.out.trim().split('\n')[0] ?? ''}` : stop ? 'an earlier attempt may have opened one' : writeError('gh pr create', end);
  // It never came to the write: the child ended first.
  if (newest === null) return cut ? unsent(said, cut) : fail(said);
  // GitHub may have the PR all the same: look for one opened since, in any state.
  let since: ListedPr[];
  let login: string | null;
  try {
    since = openedSince(JSON.parse(gh(listArgs(x.slug, task.branch, baseOf(c.db, task).want, LISTED_FIELDS), task.repo)) as ListedPr[], newest);
    login = since.length ? viewerLogin(c.db) : null;
  } catch (e) {
    letPending(e);
    const error = `${said}. Whether GitHub opened it is not known: gh could not list the pull requests (${(e as Error).message})`;
    // What GitHub refused is the developer's; else the next try looks for it first (the guard's number).
    const refused = !stop && end.how === 'exited' && end.code !== 0 && !cut;
    const lost = cut ?? (refused ? null : unreachable((e as Error).message));
    return lost ? unsent(error, lost) : fail(error);
  }
  if (!since.length) return cut ? unsent(said, cut) : fail(said);
  // An attempt before the approval may have opened a draft, or one under an earlier approval the PR with its text: that one is the task's PR, and the approved text goes on it next.
  const own = lostOpen(since, { slug: x.slug, branch: task.branch, commit: x.commit, login, step: x.step, drafted: x.drafted, title: x.title, body: x.body, earlier: x.question === null ? [] : approvedBefore(c.db, task, x.question) });
  if (own) return opened(own.pr.url, 'found the answer it lost: it opened', own.draft, own.text && { question: own.text.question, asDraft: own.pr.isDraft === true });
  // A PR that may be a draft of Callboard's own counts as one if the developer records it.
  if (x.step === 'draft' || x.drafted) for (const p of since) recordDraft(c, task, { ...parsePrUrl(p.url)!, url: p.url }, false);
  const listed = since.map((p) => `#${p.number}`).join(', ');
  fail(`${said}. ${since.length === 1 ? `PR ${listed} was` : `PRs ${listed} were`} opened from ${task.branch} since, and Callboard cannot tell that ${since.length === 1 ? 'it is' : 'one is'} its own, so it changed nothing there`,
    since.map((p) => `callboard pr --task ${task.id} --url ${p.url}`).join(', or '));
}

/** Keeps that a PR is a draft Callboard opened (own), or may be, whose text no approval is on. No other task keeps its own on record. */
function recordDraft(c: Out, task: TaskRow, pr: { repo: string; number: number; url: string }, own: boolean): void {
  run(c.db, `INSERT INTO draft_prs (repo, number, task_id, url, own, opened_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT (repo, number) DO UPDATE SET own = MAX(own, excluded.own)`, pr.repo, pr.number, task.id, pr.url, own ? 1 : 0, now());
  if (own) dropOthersDrafts(c);
}

/** What setting the PR's base was for. */
interface RetargetCtx { url: string; number: number; to: string; from: string[]; target: string; byHand: string }

/** Sets the branch the PR merges into, only from one the task no longer builds on. */
function retarget(c: Out, task: TaskRow, pr: PrRow): void {
  const { want, leaving } = baseOf(c.db, task);
  const edit = ['pr', 'edit', pr.url, '--base', want];
  startWrite(c.db, {
    task: task.id, step: 'retarget', what: `setting PR #${pr.number} of ${task.id} to merge into ${want}`,
    ctx: { url: pr.url, number: pr.number, to: want, from: leaving, target: moveOf(c.db, task.id)!.target, byHand: command(['gh', ...edit]) } satisfies RetargetCtx,
    // Into another task's branch, only a draft goes: GitHub would let anyone merge a ready one there.
    ...guarded(task, { kind: 'base', view: ['pr', 'view', pr.url, '--json', 'baseRefName,isDraft'], to: want, from: leaving, draft: want !== task.base, edit }),
  });
  settlePublishes(c, task.id);
}

/** Someone set the PR to merge into a branch that is none of the task's: it stays, and the developer is told. */
const otherBase = (number: number, base: string, want: string) => `PR #${number} merges into ${base}, which someone chose, not ${want}, so Callboard left it as it is`;

function settleRetarget(c: Out, task: TaskRow, r: CallRow, end: Ended, finish: (fn: () => void) => void): void {
  const x = JSON.parse(r.ctx_json!) as RetargetCtx;
  const read = readOf(r);
  const stop = end.code === STOPPED ? read?.stop : undefined;
  /** The error that says GitHub was not reached: the base is then set again by itself. */
  const lost = stop?.at === 'view' ? unreachable(stop.error) : stop ? null : lostWrite('gh pr edit', end);
  let error: string | null = null;
  if (stop?.at === 'changed') error = otherBase(x.number, read!.base!, x.to);
  else if (stop?.at === 'not a draft') error = `PR #${x.number} is ready for review, so it could be merged into ${x.to} at once. Make it a draft first: gh pr ready --undo ${x.url}`;
  else if (stop?.at === 'view') error = firstLine(stop.error) ?? 'gh failed';
  else if (end.code !== 0 && !stop) {
    // GitHub may have taken it all the same: read it back.
    error = writeError('gh pr edit', end);
    try {
      if ((JSON.parse(gh(['pr', 'view', x.url, '--json', 'baseRefName'], task.repo)) as { baseRefName?: string }).baseRefName === x.to) error = null;
    } catch (e) {
      letPending(e);
    }
    // Its process went with no word: set again, on this pass or the next, and only from the branches it may leave.
    if (error !== null && end.how === 'gone') return finish(() => logEvent(c.db, 'publish', `setting PR #${x.number} to merge into ${x.to} was interrupted; Callboard does it again`, { task: task.id }));
  }
  finish(() => {
    if (error === null) pollAgain(c.db, 'task_id = ?', task.id);
    const pr = q.pr(c.db, task.id);
    if (error === null && pr && samePr(pr.url, x.url)) run(c.db, 'UPDATE prs SET base_ref = ? WHERE task_id = ?', x.to, task.id);
    const row = { step: 'retarget' as const, commit_sha: x.target, question_id: null };
    if (error !== null) {
      return recordFailure(c, task, { ...row, error: lost ?? error, command: stop?.at === 'changed' || stop?.at === 'not a draft' ? null : x.byHand }, lost,
        `could not set PR #${x.number} to merge into ${x.to}: ${lost ?? error}`, `PR #${x.number}'s base not set: ${lost ?? error}`);
    }
    record(c, task, { ...row, status: 'done', error, command: null });
    logEvent(c.db, 'publish', `PR #${x.number} merges into ${x.to} now`, { task: task.id });
    c.out(`${task.id}: PR #${x.number} merges into ${x.to}`);
  });
}

/** Sets a newly approved title and body on the open PR. */
function setBody(c: Out, task: TaskRow, pr: PrRow, a: Approval): void {
  const approved: PrText = { title: prTitle(task, a.qn), body: a.doc.text };
  const earlier = beforeOf(lastAttempt(c.db, task.id, 'body', { question: a.qn.id }))?.text ?? null;
  const expected = !earlier && unapproved(c.db, pr) ? [draftText(task.branch), ...approvedBefore(c.db, task, a.qn.id)] : null;
  // Never read yet, it has the text it was opened with, as far as Callboard knows.
  const on = bodyOnPr(c.db, pr);
  const known = expected ? null : pr.title !== null && pr.body !== null ? { title: pr.title, body: pr.body } : on ? { title: prTitle(task, on.qn), body: on.doc.text } : null;
  const edit = ['pr', 'edit', pr.url, '--title', approved.title, '--body-file', a.doc.path];
  startWrite(c.db, {
    task: task.id, step: 'body', what: `setting the title and body of PR #${pr.number} of ${task.id}`,
    ctx: { question: a.qn.id, url: pr.url, number: pr.number, ...approved, earlier, expected: expected?.[0] ?? null, known, byHand: command(['gh', ...edit]) } satisfies BodyCtx,
    // A retry writes only over what the failed attempt found, or its own text: never over an edit made since.
    // The first edit of a draft with no approved text goes only over the placeholder, or an approval's text: never over someone's changes to it.
    ...guarded(task, { kind: 'body', view: viewText(pr.url), allow: earlier ? [earlier, approved] : expected && [...expected, approved], edit }),
  });
  settlePublishes(c, task.id);
}

/** The texts the developer approved for the task before this question, those that lapsed too, the oldest first: a write whose answer was lost may have put one on the PR. */
function approvedBefore(db: DB, task: TaskRow, question: number): (PrText & { question: number })[] {
  return all<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND COALESCE(approved_doc, lapsed_doc) IS NOT NULL AND id < ? ORDER BY id", task.id, question)
    .map((x) => ({ question: x.id, title: prTitle(task, x), body: one<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', (x.approved_doc ?? x.lapsed_doc)!)!.text }));
}

const viewText = (url: string) => ['pr', 'view', url, '--json', 'title,body'];

/** The task's approved title and body are on the PR: one Callboard opened for it as a draft, or may have for any task, no longer waits for an approval. Only on evidence of that. */
function textApproved(db: DB, task: TaskRow, url: string): void {
  const pr = parsePrUrl(url)!;
  if (run(db, 'UPDATE draft_prs SET approved_at = ? WHERE repo = ? AND number = ? AND approved_at IS NULL AND (own = 0 OR task_id = ?)', now(), pr.repo, pr.number, task.id).changes) {
    logEvent(db, 'publish', `PR #${pr.number} carries the title and body you approved`, { task: task.id });
  }
}

/**
 * The approval whose text the PR has, as GitHub was last read, though it is
 * not on record as carrying it, or null: in a poll begun since the latest
 * approval, the developer set that one by hand; or, on a draft no approval is
 * known to be on, an edit or a restore arrived though its answer was lost.
 */
function carriesApproved(db: DB, task: TaskRow, pr: PrRow, latest: { qn: QuestionRow; doc: DocumentRow } | undefined): number | null {
  if (pr.title === null || pr.body === null) return null;
  const draft = unapproved(db, pr);
  if (!draft && pr.body_question === latest?.qn.id) return null;
  const text = { title: pr.title, body: pr.body };
  const has = (a: { qn: QuestionRow; doc: DocumentRow }) => textAmong(text, [{ title: prTitle(task, a.qn), body: a.doc.text }]);
  if (latest && (pr.polled_at ?? '') >= latest.qn.answered_at! && has(latest)) return latest.qn.id;
  if (!draft) return null;
  const on = bodyOnPr(db, pr);
  return on && has(on) ? on.qn.id : null;
}

/** Records which approval's text the PR is compared with; a draft of Callboard's keeps it when another PR is recorded meanwhile. */
function setBodyQuestion(db: DB, task: TaskRow, at: { repo: string; number: number }, question: number): void {
  run(db, 'UPDATE prs SET body_question = ? WHERE task_id = ? AND repo = ? AND number = ?', question, task.id, at.repo, at.number);
  run(db, 'UPDATE draft_prs SET body_question = ? WHERE repo = ? AND number = ? AND task_id = ?', question, at.repo, at.number, task.id);
}

/**
 * What an edit was for: the approved title and body, the text an earlier
 * attempt found (null for a first attempt), the placeholder a first edit of a
 * draft expects to find (null for any other PR), and the text of any other PR
 * as the watcher last read it, or before that as Callboard opened it (null
 * when neither is known): when the edit cannot reach GitHub, a try made by
 * itself later writes over that one alone.
 */
interface BodyCtx extends PrText {
  question: number;
  url: string;
  number: number;
  earlier: PrText | null;
  expected?: PrText | null;
  known?: PrText | null;
  byHand: string;
}

function settleBody(c: Out, task: TaskRow, r: CallRow, end: Ended, finish: (fn: () => void) => void): void {
  const x = JSON.parse(r.ctx_json!) as BodyCtx;
  const read = readOf(r);
  const stop = end.code === STOPPED ? read?.stop : undefined;
  // Text that stopped the edit is someone's, never what a retry may write over.
  const before = x.earlier ?? (stop?.at === 'changed' ? x.expected : read?.text) ?? null;
  const cut = stop ? unreachable(stop.error) : lostWrite('gh pr edit', end);
  const fail = (error: string) => finish(() => {
    const text = before ?? (cut ? x.known : null);
    // With nothing to tell someone's edit by, a try by itself could write over one: the developer decides.
    const blind = !!cut && !text && !x.expected;
    if (blind) error += `. Callboard has never read PR #${x.number}, so it cannot tell whether someone edits it meanwhile, and a retry puts the approved text over whatever is there`;
    recordFailure(c, task, { step: 'body', commit_sha: null, question_id: x.question, error, command: x.byHand, before: text ? { text } : null }, blind ? null : cut,
      `could not set the body you approved in Q${x.question} on PR #${x.number}: ${error}`, `PR #${x.number} body not set: ${error}`);
  });
  /** The PR now carries this question's approval, with this body; a poll under way may have read the one before. */
  const carries = (now: PrText) => {
    const pr = q.pr(c.db, task.id);
    if (pr && samePr(pr.url, x.url)) run(c.db, 'UPDATE prs SET title = ?, body = ?, fingerprint = NULL, poll_started_at = NULL WHERE task_id = ?', now.title, now.body, task.id);
    setBodyQuestion(c.db, task, parsePrUrl(x.url)!, x.question);
  };
  const done = () => finish(() => {
    // The next poll reads the body afresh, whatever it read before.
    carries(x);
    textApproved(c.db, task, x.url);
    record(c, task, { step: 'body', commit_sha: null, question_id: x.question, status: 'done', error: null, command: null });
    logEvent(c.db, 'publish', `Callboard set the body you approved in Q${x.question} on PR #${x.number}`, { task: task.id });
    c.out(`${task.id}: PR #${x.number} carries the body of Q${x.question}`);
  });
  if (end.code === 0) return done();
  if (stop?.at === 'view') return fail(firstLine(stop.error) ?? 'gh failed');
  const said = stop ? 'someone edited it on GitHub since the last attempt' : writeError('gh pr edit', end);
  // Ended before it read the PR: it wrote nothing.
  if (!before) return fail(said);
  let text: PrText;
  if (stop) text = read!.text!;
  else {
    // GitHub may have taken it all the same: read the PR back.
    try {
      const t = JSON.parse(gh(viewText(x.url), task.repo)) as Partial<PrText>;
      text = { title: t.title ?? '', body: t.body ?? '' };
    } catch (e) {
      letPending(e);
      return fail(said);
    }
  }
  const outcome = editOutcome(text, x, before);
  if (outcome === 'done') return done();
  // Not made again at once: what was just read may be a pass old, and an edit made since would be lost. A later try reads it again first.
  if (outcome === 'missing') return fail(said);
  finish(() => {
    // Someone else's text: it stays. The PR's body is compared with this approval from here on, so [pr-body-edited] offers both.
    carries(text);
    const error = `someone edited PR #${x.number}'s title or body on GitHub ${stop && !x.earlier ? 'before' : 'while'} Callboard set the one you approved in Q${x.question}, so Callboard left it as it is`;
    record(c, task, { step: 'body', commit_sha: null, question_id: x.question, status: 'failed', error, command: null });
    logEvent(c.db, 'publish-failed', error, { task: task.id });
    c.out(`${task.id}: ${error}`);
    const newer = approvedBody(c.db, task.id);
    if (newer && newer.qn.id !== x.question) {
      record(c, task, {
        step: 'body', commit_sha: null, question_id: newer.qn.id, status: 'failed', command: null, before: { text },
        error: `someone edited PR #${x.number}'s title or body on GitHub since; callboard pr retry puts yours over that edit, and over no later one`,
      });
    }
  });
}

const viewReady = (url: string) => ['pr', 'view', url, '--json', 'state,isDraft,headRefOid,title,body'];

/**
 * Marks the PR ready, as the developer asked, once GitHub has the converged
 * commit on it with the approved title and body: the child reads all of that
 * again just before it writes. A poll since the request that finds the PR
 * ready already settles it too (prwatch).
 */
function markReady(c: Out, task: TaskRow, pr: PrRow, a: Approval, commit: string, question: number): void {
  const text: PrText = { title: prTitle(task, a.qn), body: a.doc.text };
  startWrite(c.db, {
    task: task.id, step: 'ready', what: `marking PR #${pr.number} of ${task.id} ready`,
    ctx: { question, url: pr.url, number: pr.number, commit } satisfies ReadyCtx,
    ...guarded(task, { kind: 'ready', view: viewReady(pr.url), commit, text, ready: ['pr', 'ready', pr.url] }),
  });
  settlePublishes(c, task.id);
}

/** What a ready was for: the approval that asked for it, and the commit the PR was to be on. */
interface ReadyCtx {
  question: number;
  url: string;
  number: number;
  commit: string;
}

function settleReady(c: Out, task: TaskRow, r: CallRow, end: Ended, finish: (fn: () => void) => void): void {
  const x = JSON.parse(r.ctx_json!) as ReadyCtx;
  const read = readOf(r);
  const row = { step: 'ready' as const, commit_sha: x.commit, question_id: x.question };
  const update = (set: string, ...params: (string | number)[]) => {
    const pr = q.pr(c.db, task.id);
    if (pr && samePr(pr.url, x.url)) run(c.db, `UPDATE prs SET ${set}, fingerprint = NULL, poll_started_at = NULL WHERE task_id = ?`, ...params, task.id);
  };
  const done = (how: string) => finish(() => {
    update('draft = 0');
    record(c, task, { ...row, status: 'done', error: null, command: null });
    logEvent(c.db, 'publish', `PR #${x.number} ${how}`, { task: task.id });
    c.out(`${task.id}: PR #${x.number} ${how}`);
  });
  const stop = end.code === STOPPED ? read?.stop : undefined;
  const cut = stop ? unreachable(stop.error) : lostWrite('gh pr ready', end);
  const fail = (error: string) => finish(() => recordFailure(c, task, { ...row, error, command: command(['gh', 'pr', 'ready', x.url]) }, cut,
    `could not mark PR #${x.number} ready: ${error}`, `PR #${x.number} not marked ready: ${error}`));
  if (end.code === 0) return done('marked ready for review, as you asked');
  switch (stop?.at) {
    case 'ready': return done('was marked ready for review already');
    case 'view': return fail(firstLine(stop.error) ?? 'gh failed');
    // The poll says so, and [pr-closed] with it: asked again only if it is reopened.
    case 'closed': return finish(() => pollAgain(c.db, 'task_id = ?', task.id));
    case 'moved': return fail(`it is at ${read!.head?.slice(0, 10) ?? 'an unknown commit'}, not the converged commit ${x.commit.slice(0, 10)}`);
    // Someone's edit: [pr-body-edited] offers both, and the ready goes on once you choose.
    case 'changed': return finish(() => {
      update('title = ?, body = ?', read!.text!.title, read!.text!.body);
      logEvent(c.db, 'publish', `PR #${x.number} stays a draft: someone edited its title or body on GitHub since you approved them`, { task: task.id });
    });
  }
  const said = writeError('gh pr ready', end);
  // Ended before it read the PR: it wrote nothing.
  if (!read) return fail(said);
  let draft: boolean | undefined;
  try {
    draft = (JSON.parse(gh(viewReady(x.url), task.repo)) as { isDraft?: boolean }).isDraft;
  } catch (e) {
    letPending(e);
    return fail(`${said}. Whether GitHub marked it ready is not known: gh could not read it (${firstLine((e as Error).message) ?? 'gh failed'})`);
  }
  return draft === false ? done('marked ready for review, as you asked') : fail(said);
}

/** Why an approval cannot keep the PR a draft, or null: it is ready already, and turning it back is not Callboard's. */
export function draftRefusal(pr: PrRow | undefined): string | null {
  return pr && pr.draft === 0 && pr.state === 'OPEN' ? `PR #${pr.number} is ready for review already. To make it a draft again: gh pr ready --undo ${pr.url}; then approve` : null;
}

/** What an approval may do with the PR beyond setting its text: mark it ready, or keep it a draft. */
export interface ReadyChoice {
  /** The default. */
  ready: boolean;
  /** Whether the approval opens the PR. */
  opens: boolean;
}

/**
 * The choice the approval of a PR body has, with its default: a PR to be
 * opened, or a draft whose text was never approved, is marked ready; an
 * approved draft stays one. A choice the developer made before that is still
 * to be carried out stands: with this question's body while the advisor
 * checked it, or with an earlier approval. Null when the PR is ready already,
 * or is not Callboard's to publish.
 */
function readyChoice(db: DB, qn: QuestionRow): ReadyChoice | null {
  if (qn.kind !== 'pr-body' || !qn.task_id || !publishesFor(db, qn.task_id)) return null;
  const pr = q.pr(db, qn.task_id);
  if (pr?.draft === 0 && pr.state === 'OPEN') return null;
  const said = one<{ pr_ready: number }>(db, 'SELECT pr_ready FROM advisor_checks WHERE question_id = ? AND pr_ready IS NOT NULL ORDER BY id DESC LIMIT 1', qn.id);
  const before = one<{ pr_ready: number | null }>(db,
    "SELECT pr_ready FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'answered' AND approved_doc IS NOT NULL AND id != ? ORDER BY id DESC LIMIT 1", qn.task_id, qn.id);
  const ready = said ? said.pr_ready === 1 : !pr || unapproved(db, pr) ? before?.pr_ready !== 0 : readyWanted(db, qn.task_id, qn.id) !== null;
  return { ready, opens: !pr };
}

/** Keeps with an approval what the developer chose for the PR, or the default (readyChoice). Run in the transaction that approves. */
export function requestReady(db: DB, qn: QuestionRow, ready?: boolean): void {
  const choice = readyChoice(db, qn);
  const want = choice && (ready ?? choice.ready);
  run(db, 'UPDATE questions SET pr_ready = ?, pr_ready_at = ? WHERE id = ?', want === null ? null : want ? 1 : 0, now(), qn.id);
}

/** How the PR's checks stand, in words. */
export const checksWord = (db: DB, pr: PrRow): string => (pr.checks === 'failing' ? failingWords(db, pr) : pr.checks === 'pending' ? 'checks running' : pr.checks === 'passing' ? 'checks passing' : 'no checks reported yet');

/** For the approval dialog of a PR body: where the task's PR stands, and the choice the approval has. Null for any other question. */
export function questionPr(db: DB, qn: QuestionRow): { line: string; choice: ReadyChoice | null } | null {
  if (qn.kind !== 'pr-body' || !qn.task_id) return null;
  const pr = q.pr(db, qn.task_id);
  const choice = readyChoice(db, qn);
  if (!pr) return { line: 'No PR is open yet.', choice };
  if (pr.state === 'CLOSED') return { line: `PR #${pr.number} is closed on GitHub: Callboard publishes nothing until it is reopened.`, choice };
  if (pr.state === 'MERGED') return { line: `PR #${pr.number} merged.`, choice: null };
  const how = pr.draft === 0 ? 'open for review' : unapproved(db, pr) ? 'open as a draft with placeholder text' : pr.draft ? 'a draft' : 'open';
  return { line: `PR #${pr.number} is ${how} (${checksWord(db, pr)}).`, choice };
}

/** callboard pr ready: the developer asks for the task's approved draft to be marked ready. */
export function askReady(db: DB, task: TaskRow): string {
  const pr = q.pr(db, task.id);
  if (!pr) throw new Error(`${task.id} has no PR yet; its approval opens one: callboard answer Q<n> --approve --ready`);
  if (pr.state === 'MERGED' || pr.state === 'CLOSED') throw new Error(`PR #${pr.number} of ${task.id} is ${pr.state === 'MERGED' ? 'merged' : `closed on GitHub; to reopen it: gh pr reopen ${pr.url}`}`);
  const a = approvedBody(db, task.id);
  if (!a) refuseUnasked(db, task, pr);
  if (pr.draft === 0) return `PR #${pr.number} is ready for review already; nothing changed`;
  if (!a || !publishesFor(db, task.id)) throw new Error(`Callboard did not publish PR #${pr.number}, so it does not mark it ready: gh pr ready ${pr.url}`);
  tx(db, () => {
    run(db, 'UPDATE questions SET pr_ready = 1, pr_ready_at = ? WHERE id = ?', now(), a.qn.id);
    logEvent(db, 'publish', `the developer asked for PR #${pr.number} to be marked ready for review`, { task: task.id });
  });
  const hold = stackHold(db, task);
  if (hold) return `Callboard marks PR #${pr.number} ready for review once nothing below it is left to merge: ${hold}`;
  return `Callboard marks PR #${pr.number} ready for review on its next pass, or once the latest review of ${task.id} has converged and that commit is on the PR`;
}

/** Records the outcome of each push, open, edit, and ready that ended, of one task or of all, closed ones too. */
export function settlePublishes(c: Out, taskId: string | null = null): void {
  settleWrites(c.db, ['push', 'draft', 'open', 'body', 'ready', 'retarget'], taskId, (r, end, finish) => {
    const task = q.task(c.db, r.task_id!);
    if (!task) return finish(() => {});
    (r.step === 'push' ? settlePush : r.step === 'body' ? settleBody : r.step === 'ready' ? settleReady : r.step === 'retarget' ? settleRetarget : settleOpen)(c, task, r, end, finish);
  });
}

/** Whether pr.draft-at-convergence was on when Callboard first saw the round. */
const draftAllowedThen = (db: DB, task: TaskRow, round: number) => one(db, 'SELECT 1 FROM rounds WHERE task_id = ? AND n = ? AND draft_ok = 1', task.id, round) !== undefined;
const draftAllowedNow = (db: DB, task: TaskRow) => draftAtConvergence(db, task, { fresh: true }) !== null;

/** Whether the setting lets the task's converged round be published before the developer approves a PR body: on when Callboard first saw the round, and on now. */
export function mayDraft(db: DB, task: TaskRow, round: number): boolean {
  return draftAllowedThen(db, task, round) && draftAllowedNow(db, task);
}

/** What a pass brings to a task's publishing: the commit the latest submission's review converged on, and its round (null while a review is under way), whether the task's delivery is on, and whether it is parked. */
export interface PublishInput {
  converged: { commit: string; round: { n: number } } | null;
  delivery: boolean;
  parked: boolean;
}

const PR_STATES: Record<string, 'closed' | 'merged'> = { CLOSED: 'closed', MERGED: 'merged' };

/** What a fact was read from, kept for what the decision then says to do: the same reading, not a second one. */
interface Found {
  carried?: number;
  to?: ReturnType<typeof destination>;
  /** origin/<branch>, as read for whether the commit descends from it. */
  head?: string | null;
  places?: string[];
  /** Why a forced push may not go there. */
  protected?: string | null;
}

/** Logs what a task waits for once, not in every pass: again only after something else of that kind. */
export function logOnce(db: DB, kind: string, text: string, task: string): void {
  const last = one<{ detail: string }>(db, 'SELECT detail FROM events WHERE task_id = ? AND kind LIKE ? ORDER BY id DESC LIMIT 1', task, `${kind.split('-')[0]}%`);
  if (last?.detail !== text) logEvent(db, kind, text, { task });
}

/** GitHub could not be read, so what depends on it waits for a later pass; nothing else of the task does. */
class Unread extends Error {}

/**
 * Records that the next step for a task did not go, as GitHub could not be
 * read first: the push, or, with that done, the opening of its PR. It is
 * tried again as a write that failed the same way is (recordFailure).
 */
function recordUnread(c: Out, task: TaskRow, x: PublishInput, pushedNow: boolean, approved: Approval | undefined, e: Unread): void {
  const commit = x.converged?.commit ?? null;
  const toPush = commit !== null && !pushedNow && !pushed(c.db, task, commit);
  const error = withoutCredentials(firstLine(e.message) ?? 'gh failed');
  const lost = gotNoAnswer(e) ? unreachable(error) ?? error : null;
  const step = toPush ? 'push' : approved ? 'open' : 'draft';
  const what = toPush ? `push ${commit.slice(0, 10)} to ${task.branch}` : `open a PR for ${task.branch}`;
  recordFailure(c, task, {
    step, commit_sha: toPush ? commit : null, question_id: step === 'open' ? approved!.qn.id : null, command: null, before: { unread: true },
    error: lost ?? `GitHub does not say what it has there, which Callboard reads first: ${error}`,
  }, lost, `did not ${what}: GitHub could not be read first: ${error}`, `did not ${what}: GitHub could not be read first: ${error}`);
}

/** Whether what the task publishes next waits, as GitHub could not be read first: until its next try, or for the developer. */
export function unreadHeld(db: DB, task: TaskRow, x: PublishInput): boolean {
  const r = publishProblem(db, task, () => x);
  return unsent(r) && waiting(r);
}

/** What could not reach GitHub, and is due, no longer waits for that: GitHub was read since, and the task waits for something else. It is tried again once that is over. */
function settleReached(db: DB, taskId: string): void {
  run(db, "UPDATE publishes SET before_json = json_remove(before_json, '$.unreachable') WHERE task_id = ? AND status = 'failed' AND retry_at <= ? AND json_extract(before_json, '$.unreachable') IS NOT NULL", taskId, now());
}

/** A read of GitHub, whose failure is Unread. */
function unread<T>(read: () => T): T {
  try {
    return read();
  } catch (e) {
    letPending(e);
    throw new Unread((e as Error).message);
  }
}

/** Why a rebased branch may not be pushed by force where destination() says, or null. What GitHub does not say is a reason too. */
function noForce(task: TaskRow, to: Checked, names: Parameters<typeof redact>[1]): string | null {
  const never = 'which Callboard never rewrites';
  if (task.branch === task.base) return `it is the base its work merges into, ${never}`;
  // git pushes to each of origin's push URLs, and only GitHub's branch was checked.
  if (to.local) {
    const paths = pushUrls(task.repo).filter(localPath);
    return `origin also pushes to ${redact(paths.join(' and '), names)}, whose branch Callboard did not check. Leave origin one push URL, on GitHub (git remote get-url --push --all origin lists them)`;
  }
  const main = (JSON.parse(unread(() => gh(['api', `repos/${to.slug}`], task.repo))) as { default_branch?: unknown }).default_branch;
  if (typeof main !== 'string' || !main) return `GitHub does not say which branch of ${to.slug} is the default, ${never}`;
  return main === task.branch ? `${task.branch} is the default branch of ${to.slug}, ${never}` : null;
}

/** Whether a push of the task's branch was ever sent, by Callboard or from this repository: with none, GitHub has nothing of it. */
export function everPushed(db: DB, task: TaskRow): boolean {
  return !!one(db, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND COALESCE(json_extract(before_json, '$.unread'), 0) = 0 UNION SELECT 1 FROM github_calls WHERE task_id = ? AND step = 'push'", task.id, task.id) || remoteHead(task.repo, task.branch) !== null;
}

/** Reads once, when first asked. */
function once<T>(read: () => T): () => T {
  let got: { value: T } | undefined;
  return () => (got ??= { value: read() }).value;
}

/** The facts, and the rows some were read from: what is done uses the same ones. */
interface PassFacts {
  ask: Ask;
  found: Found;
  approved: () => Approval | undefined;
  pr: () => PrRow | undefined;
}

/** The facts the decision may ask for, each read when it is asked for, and nothing before. done: what this pass did already, which is not asked again. attemptOf: how an attempt's record counts. */
function factsOf(c: Out, task: TaskRow, x: PublishInput, done: { noted: boolean; pushed: boolean }, attemptOf = attemptNow): PassFacts {
  const approved = once(() => approvedBody(c.db, task.id));
  const pr = once(() => q.pr(c.db, task.id));
  const commit = x.converged?.commit;
  const found: Found = {};
  const last = (step: PublishRow['step'], key: Parameters<typeof lastAttempt>[3]) => lastAttempt(c.db, task.id, step, key);
  /** A branch's head on GitHub, in the repository the push goes to. */
  const there = (branch: string) => unread(() => githubHead((found.to as Checked).slug, branch, task.repo));
  const ask: Ask = {
    writeUnderWay: () => writeOf(c.db, task.id) !== undefined,
    approval: () => {
      const a = approved();
      return !a ? 'none' : (a.qn.answered_at ?? '') >= getSetting(c.db, 'publishes_since', '') ? 'yes' : 'before-publishing';
    },
    delivery: () => x.delivery,
    converged: () => x.converged !== null,
    parked: () => x.parked,
    draftAllowedThen: () => draftAllowedThen(c.db, task, x.converged!.round.n),
    draftAllowedNow: () => draftAllowedNow(c.db, task),
    pr: () => {
      const p = pr();
      return !p ? 'none' : PR_STATES[p.state ?? ''] ?? (p.state !== 'OPEN' ? 'unread' : p.draft === 0 ? 'ready' : 'draft');
    },
    hasApprovedText: () => {
      const has = done.noted ? null : carriesApproved(c.db, task, pr()!, approved());
      if (has !== null) found.carried = has;
      return has !== null;
    },
    hasCommits: () => hasCommits(task.repo, measuredFrom(c.db, task, commit!), commit!),
    privateCommit: () => blocks(checkCommit(c.db, task, commit!)),
    pushed: () => done.pushed || pushed(c.db, task, commit!),
    pushAttempt: () => attemptOf(last('push', { commit: commit! })),
    destination: () => {
      const to = (found.to = destination(c.db, task));
      return 'wait' in to ? 'wait' : 'problem' in to ? 'problem' : 'ok';
    },
    descends: () => {
      // While a rebase is on its way, what GitHub has decides, not what was last fetched: the push may be forced over it.
      const head = (found.head = movePending(c.db, task.id) ? there(task.branch) : remoteHead(task.repo, task.branch));
      return !head || isAncestor(task.repo, head, commit!);
    },
    draftAttempt: () => attemptOf(last('draft', 'any')),
    openAttempt: () => attemptOf(last('open', { question: approved()!.qn.id })),
    privateText: () => {
      const a = approved();
      const p = pr();
      const { title, body } = a ? { title: prTitle(task, a.qn), body: a.doc.text } : draftText(task.branch);
      // The repository an edit goes to is the PR's, wherever origin points now.
      found.places = privateInBody(c.db, task, title, body, a ? a.doc.path : 'the PR body', p && prRemote(p));
      return found.places.length > 0;
    },
    textSet: () => pr()!.body_question === approved()!.qn.id,
    bodyAttempt: () => attemptOf(last('body', { question: approved()!.qn.id })),
    readyWanted: () => readyWanted(c.db, task.id) !== null,
    // Whatever Callboard changes on the PR makes it due for a read at once.
    readSince: () => pr()!.due_at !== null,
    headConverged: () => pr()!.head_oid === commit,
    readyAttempt: () => {
      const want = readyWanted(c.db, task.id)!;
      const r = last('ready', { question: want.question });
      return r && r.at >= want.at ? attemptOf(r) : 'none';
    },
    textEdited: () => bodyDrift(c.db, pr()) !== null,
    base: () => {
      const { want, leaving } = baseOf(c.db, task);
      const base = pr()!.base_ref;
      if (!moveOf(c.db, task.id) || !base || base === want) return 'ok';
      return leaving.includes(base) ? 'retarget' : 'changed';
    },
    retargetAttempt: () => attemptOf(last('retarget', { commit: moveOf(c.db, task.id)!.target })),
    rebaseOwed: () => rebaseOwed(c.db, task, commit!),
    belowThere: () => {
      if (!moveOf(c.db, task.id)) return true;
      // One that stands on its base again is asked too: this repository's copy of the base may be old, or from elsewhere.
      const below = belowBranch(c.db, task);
      const head = below && there(below.branch);
      const rest = groundOf(c.db, task, commit!).filter((x) => !head || !isAncestor(task.repo, x, head));
      if (!rest.length) return true;
      // Its base as GitHub has it there now: origin/<base> may be from another repository, which origin named before.
      const base = there(task.base);
      if (!base) return false;
      // Also so that what goes by origin/<base> elsewhere, as whether the task below merged, is put right.
      if (remoteHead(task.repo, task.base) !== base) fetchBase(task.repo, task.base);
      return rest.every((x) => isAncestor(task.repo, x, base));
    },
    scanHolds: () => checkedThere(c.db, task, commit!, () => there(task.base), () => void fetchBase(task.repo, task.base)),
    movePending: () => movePending(c.db, task.id),
    forceable: () => (found.protected = noForce(task, found.to as Checked, privateNamesFor(c.db, task))) === null,
    ours: () => putThere(c.db, task, (found.to as Checked).slug, found.head!, commit!),
    atBottom: () => stackHold(c.db, task) === null,
  };
  return { ask, found, approved, pr };
}

/**
 * One pass for a task: does what nextPublish says comes next, and asks it
 * again only after it noted a text GitHub has, or after a push that ended
 * well. Each happens once a pass, so a pass pushes at most once.
 */
export function publishPass(c: Out, task: TaskRow, x: PublishInput): void {
  const done = { noted: false, pushed: false };
  for (;;) {
    const facts = factsOf(c, task, x, done);
    let act: Act;
    try {
      act = nextPublish(facts.ask);
    } catch (e) {
      if (!(e instanceof Unread)) throw e;
      return recordUnread(c, task, x, done.pushed, facts.approved(), e);
    }
    if (act.do === 'wait' && (act.why === NOT_THERE || act.why === UNCHECKED)) logOnce(c.db, 'publish-waits', `${task.branch} is not published yet: ${act.why}`, task.id);
    if (act.do === 'nothing' || act.do === 'wait') {
      // Only a pass that came as far as what is read of GitHub.
      if (facts.found.to) settleReached(c.db, task.id);
      return;
    }
    if (act.do === 'note-text') {
      const pr = facts.pr()!;
      tx(c.db, () => {
        if (!unapproved(c.db, pr)) logEvent(c.db, 'publish', `PR #${pr.number} carries the title and body you approved in Q${facts.found.carried!}`, { task: task.id });
        setBodyQuestion(c.db, task, pr, facts.found.carried!);
        textApproved(c.db, task, pr.url);
      });
      done.noted = true;
    } else if (act.do === 'push' || act.do === 'force-push') {
      if (!push(c, task, x.converged!.commit, facts.found.to as Checked, act.do === 'force-push' ? facts.found.head : null)) return;
      done.pushed = true;
    } else return perform(c, task, act, x.converged?.commit ?? null, facts);
  }
}

/**
 * Whether the commit on GitHub is one a push of Callboard's put on this
 * branch of this repository, as git confirmed, or one the developer let this
 * push replace there: with this commit, and no other. One it only found there, when an answer was lost or someone else
 * pushed the same commit first, is not known to be its own.
 */
function putThere(db: DB, task: TaskRow, slug: string, head: string, commit: string): boolean {
  return !!one(db, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND lower(repo) = lower(?) AND ref = ? AND ((status = 'done' AND confirmed = 1 AND commit_sha = ?) OR (over_sha = ? AND commit_sha = ?))",
    task.id, slug, task.branch, head, head, commit);
}

/** The PR merges into a branch nobody asked Callboard for. */
function refuseBase(c: Out, task: TaskRow, pr: PrRow): void {
  const error = otherBase(pr.number, pr.base_ref!, baseOf(c.db, task).want);
  record(c, task, { step: 'retarget', commit_sha: moveOf(c.db, task.id)!.target, question_id: null, status: 'failed', error, command: null });
  logEvent(c.db, 'publish-failed', error, { task: task.id });
  c.out(`${task.id}: ${error}`);
}

/** The repository destination() found no problem with. */
type Checked = { slug: string; local: boolean };

/** Does what ends a pass: an open, an edit, a ready, or the record of why there is none. */
function perform(c: Out, task: TaskRow, act: Exclude<Act, { do: 'nothing' | 'wait' | 'note-text' | 'push' | 'force-push' }>, commit: string | null, { found, approved, pr }: PassFacts): void {
  switch (act.do) {
    case 'draft':
    case 'open': {
      const { slug } = found.to as Checked;
      return open(c, task, commit!, slug, openingOf(c.db, task, approved(), slug));
    }
    case 'retarget':
      return retarget(c, task, pr()!);
    case 'set-text':
      return setBody(c, task, pr()!, approved()!);
    case 'ready':
      return markReady(c, task, pr()!, approved()!, commit!, readyWanted(c.db, task.id)!.question);
    case 'refuse':
      if (act.why === 'private text') return act.step === 'draft' ? privateDraft(c, task, commit!) : privateFailure(c, task, act.step, approved()!, found.places!);
      if (act.why === 'base') return refuseBase(c, task, pr()!);
      if (act.why === 'protected') return refusePush(c, task, commit!, { protected: found.protected! });
      if (act.why === 'force') return refusePush(c, task, commit!, { head: found.head!, slug: (found.to as Checked).slug });
      const { problem } = found.to as { problem: string };
      return act.step === 'push' ? refusePush(c, task, commit!, { problem }) : refuseOpen(c, task, commit!, problem, approved());
  }
}

/** Whether the PR's head on record is from before Callboard pushed this commit: only a read begun since says what is there now. */
function headUnread(db: DB, task: TaskRow, commit: string): boolean {
  const push = lastAttempt(db, task.id, 'push', { commit });
  return push?.status === 'done' && (q.pr(db, task.id)!.polled_at ?? '') <= push.at;
}

/**
 * Whether a failed publish still applies: Callboard is to try it again, as
 * nextPublish says, once GitHub answers and its pause is over, or, for one
 * GitHub refused, once the developer asks. What a pass
 * settles by itself on the way (a write under way, a read of GitHub) is taken
 * as settled, and so is what it refuses, which it records then. Views ask
 * this, so nothing here calls GitHub or writes.
 */
function triedAgain(db: DB, task: TaskRow, r: PublishRow, x: PublishInput): boolean {
  const { ask, approved } = factsOf({ db, out: () => {} }, task, x, { noted: true, pushed: false }, (a) => (a?.status === 'failed' ? 'retry' : 'none'));
  const act = nextPublish({
    ...ask,
    writeUnderWay: () => false,
    privateCommit: () => privateNamesFor(db, task).length > 0 && blocks(checkedCommit(db, task.id, x.converged!.commit)),
    destination: () => 'ok',
    descends: () => true,
    privateText: () => false,
    readSince: () => true,
    headConverged: () => ask.headConverged() || headUnread(db, task, x.converged!.commit),
    // Once GitHub says that it is not there, the pass settles that (settleReached).
    belowThere: () => true,
    scanHolds: () => true,
  });
  switch (act.do) {
    // A base someone chose is refused, once this is due.
    case 'refuse':
    case 'retarget': return r.step === 'retarget' && r.commit_sha === moveOf(db, task.id)!.target;
    case 'push': return r.step === 'push' && r.commit_sha === x.converged!.commit;
    case 'draft': return r.step === 'draft';
    case 'open': return r.step === 'open' && r.question_id === approved()!.qn.id;
    case 'set-text': return r.step === 'body' && r.question_id === approved()!.qn.id;
    case 'ready': {
      const want = readyWanted(db, task.id)!;
      return r.step === 'ready' && r.question_id === want.question && r.at >= want.at;
    }
    default: return false;
  }
}

/**
 * What Callboard could not publish for the task, which waits on the
 * developer, or on GitHub to be reached (unreached), or undefined: the
 * failure that keeps the next step from being done. Each operation (a push of
 * one commit, opening the PR or setting a body for one question) counts by its
 * own latest attempt. It is told of only while trying it again is what a pass
 * would do (triedAgain): not once its work is done, by Callboard or by hand, a
 * newer approval or commit replaced it, the PR closed, or a review reopened;
 * and one behind another failure waits its turn. x: what a pass would bring,
 * read only when something failed; null when it cannot be read, and no pass
 * publishes.
 */
export function publishProblem(db: DB, task: TaskRow, x: () => PublishInput | null): PublishRow | undefined {
  let input: PublishInput | null | undefined;
  const pr = q.pr(db, task.id);
  const failed = all<PublishRow>(db, "SELECT * FROM publishes WHERE task_id = ? AND status = 'failed' ORDER BY id DESC", task.id);
  for (const r of failed) {
    if (latestLike(db, task.id, r)?.id !== r.id || !(waiting(r) || unreached(r))) continue;
    // A PR opened beside the one recorded waits until the developer clears it, or follows it instead.
    const other = openedBeside(r);
    if (other) {
      if (pr && samePr(pr.url, other)) continue;
      return r;
    }
    if (input === undefined) input = x();
    if (input && triedAgain(db, task, r, input)) return r;
  }
  return undefined;
}

/** The PR an open made while another was recorded for the task, or null. */
export function openedBeside(r: PublishRow): string | null {
  return r.step === 'open' || r.step === 'draft' ? beforeOf(r)?.opened ?? null : null;
}

/** The commit on GitHub that kept a rebased branch from being pushed, which the developer may let Callboard replace, or null. */
export const overCommit = (r: PublishRow | undefined): string | null => (r?.step === 'push' ? beforeOf(r)?.head ?? null : null);

/** callboard pr retry --over: lets the push that waits replace that commit on GitHub, and no other. Throws when no push waits on it. */
export function allowOver(db: DB, taskId: string, over: string): void {
  const r = one<PublishRow>(db, "SELECT * FROM publishes WHERE task_id = ? AND step = 'push' ORDER BY id DESC LIMIT 1", taskId);
  const head = overCommit(r);
  if (!head) throw new Error(`${taskId} has no rebased branch that waits for you to let its push replace a commit`);
  if (!/^[0-9a-f]{7,64}$/.test(over) || !head.startsWith(over)) throw new Error(`the push of ${taskId} waits on ${head}, not on ${over}; look at that commit, then name it`);
  run(db, 'UPDATE publishes SET over_sha = ? WHERE id = ?', head, r!.id);
  logEvent(db, 'publish-retry', `the developer let Callboard replace ${head.slice(0, 10)} on GitHub`, { task: taskId });
}

/** callboard pr retry: the failed attempts Callboard tries again on its next pass, those it would try later by itself too; how many. */
export function retryPublish(db: DB, taskId: string): number {
  return run(db, "UPDATE publishes SET retry_at = ? WHERE task_id = ? AND status = 'failed' AND (retry_at IS NULL OR retry_at > ?)", now(), taskId, now()).changes;
}

/**
 * The open PR's body, or its title, differs from the one Callboard set
 * (someone edited it on GitHub): the approved text, the PR's, and the line
 * diff between the bodies.
 */
export interface BodyDrift {
  qn: QuestionRow;
  title: { approved: string; github: string } | null;
  approved: string;
  github: string;
  diff: DiffLine[];
}

/** How the open PR's text differs from what the developer approved, or null. */
export function bodyDrift(db: DB, pr: PrRow | undefined): BodyDrift | null {
  if (!pr || pr.state !== 'OPEN' || pr.body === null) return null;
  const on = bodyOnPr(db, pr);
  if (!on) return null;
  // The title counts only while the approval is still being carried out: edited later, it raises nothing.
  const approved = prTitle(q.task(db, pr.task_id)!, on.qn);
  const title = pr.title !== null && !sameTitle(approved, pr.title) && (unapproved(db, pr) || (pr.draft !== 0 && readyWanted(db, pr.task_id))) ? { approved, github: pr.title } : null;
  if (!title && sameBody(on.doc.text, pr.body)) return null;
  return { qn: on.qn, title, approved: on.doc.text, github: pr.body, diff: lineDiff(on.doc.text.replace(/\r\n?/g, '\n').trimEnd(), pr.body.replace(/\r\n?/g, '\n').trimEnd()) };
}

/** restore and keep choose between the approved text and GitHub's: with none approved yet, there is nothing to choose. */
function refuseUnasked(db: DB, task: TaskRow, pr: PrRow | undefined): void {
  if (!pr || pr.body_question !== null || !unapproved(db, pr)) return;
  const open = q.openQuestions(db, task.id).find((x) => x.kind === 'pr-body');
  throw new Error(`you have not approved a title and body for ${task.id}'s PR #${pr.number} yet${open ? `; approve them first: callboard answer Q${open.id} --approve${forCommit(open)}` : ', and its author has not asked you to'}`);
}

/** The drafts Callboard opened for the task whose text the developer has not approved and that are not known to be closed, as its close names them, and why its branch must stay. */
export function draftsLeft(db: DB, task: TaskRow): string[] {
  const pr = q.pr(db, task.id);
  const left = all<{ number: number; url: string }>(db, 'SELECT number, url FROM draft_prs WHERE task_id = ? AND own = 1 AND approved_at IS NULL ORDER BY number', task.id)
    .filter((d) => !(pr && samePr(pr.url, d.url) && (pr.state === 'MERGED' || pr.state === 'CLOSED')))
    .map((d) => `PR #${d.number} stays open on GitHub as a draft with placeholder text; to close it: gh pr close ${d.url}`);
  if (writeOf(db, task.id)?.step === 'draft') left.push(`Callboard is still opening a draft PR for ${task.branch}, which stays open on GitHub with placeholder text; callboard log ${task.id} gives its URL once it is open`);
  const above = goingInto(db, task);
  if (above.length) left.push(`do not delete ${task.branch} on GitHub: ${above.map((x) => `PR #${x.number} of ${x.task}`).join(' and ')} ${above.length > 1 ? 'go' : 'goes'} into it. Callboard moves ${above.length > 1 ? 'them' : 'it'} off first`);
  return left;
}

/** callboard pr restore: puts the approved body back on the PR. */
export function restoreBody(db: DB, task: TaskRow): string {
  const pr = q.pr(db, task.id);
  refuseUnasked(db, task, pr);
  const drift = bodyDrift(db, pr);
  if (!pr || !drift) throw new Error(`${task.id}'s PR carries the body you approved; nothing to restore`);
  const on = bodyOnPr(db, pr)!;
  // The names marked private now, in the PR's own repository: a name marked since the approval is not published again.
  const places = privateInBody(db, task, prTitle(task, on.qn), on.doc.text, on.doc.path, prRemote(pr));
  if (places.length) {
    throw new Error(`the body you approved in Q${on.qn.id} holds a name marked private (not shown here), at ${places.join(', ')}, so Callboard does not put it back. ` +
      `Edit the PR's body on GitHub, or keep GitHub's: callboard pr keep ${task.id}`);
  }
  const title = drift.title?.approved;
  gh(['pr', 'edit', pr.url, ...(title === undefined ? [] : ['--title', title]), '--body-file', on.doc.path], task.repo);
  tx(db, () => {
    run(db, 'UPDATE prs SET title = COALESCE(?, title), body = ?, fingerprint = NULL, poll_started_at = NULL WHERE task_id = ?', title ?? null, on.doc.text, task.id);
    textApproved(db, task, pr.url);
  });
  logEvent(db, 'publish', `the body you approved in Q${on.qn.id} is back on PR #${pr.number}`, { task: task.id });
  return `PR #${pr.number} carries the body you approved in Q${on.qn.id} again`;
}

/** callboard pr keep: the body edited on GitHub becomes the approved one, saved as your version of it. */
export function keepBody(db: DB, task: TaskRow): string {
  const pr = q.pr(db, task.id);
  refuseUnasked(db, task, pr);
  const drift = bodyDrift(db, pr);
  if (!pr || !drift) throw new Error(`${task.id}'s PR carries the body you approved; nothing to keep`);
  const saved = tx(db, () => {
    const v = sameBody(drift.approved, drift.github) ? bodyOnPr(db, pr)!.doc : storeVersion(db, drift.qn.id, 'developer', pr.body!, null);
    run(db, 'UPDATE questions SET approved_doc = ?, title = COALESCE(?, title) WHERE id = ?', v.id, drift.title?.github ?? null, drift.qn.id);
    textApproved(db, task, pr.url);
    logEvent(db, 'publish', `you kept PR #${pr.number}'s ${drift.title ? 'title and body' : 'body'} as edited on GitHub; it is the approved body of Q${drift.qn.id} now (v${v.version})`, { task: task.id });
    return v;
  });
  return `PR #${pr.number}'s ${drift.title ? `title (${drift.title.github}) and body` : 'body'} as edited on GitHub is the approved one now, saved as ${saved.path}`;
}
