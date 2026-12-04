// What Callboard publishes for a pair task once the developer approved its
// PR body: it pushes each converged commit to the task's branch on origin,
// opens the PR with the approved title and body exactly, and sets the body
// again when the developer approves a new one. It runs in the watcher, with
// the developer's own git and gh credentials, so an author in a lane, parked,
// or gone needs none. A push is never forced. Every attempt is a row in
// publishes; a failed one waits for the developer (attention shows the error
// and the command to run by hand) until they retry it or do it by hand.
import { execFileSync } from 'node:child_process';
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { normalizeRemote, remoteOf } from './derive.ts';
import { hasCommits, isAncestor } from './followup.ts';
import { blocks, checkCommit, gh, githubSlug, mayBePublic, privateNamesFor, visibilityOf } from './privacy.ts';
import { placesOf, redact, scanText } from './core/privacy.ts';
import { parsePrUrl } from './prwatch.ts';
import { storeVersion } from './documents.ts';
import { all, one, q, run, type DocumentRow, type PrRow, type PublishRow, type QuestionRow, type TaskRow } from './store.ts';
import { lineDiff, type DiffLine } from './core/document.ts';

type Out = { db: DB; out: (s: string) => void };

/** A PR body as GitHub may return it: line ends and trailing white space do not count as an edit. */
export function sameBody(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\r\n?/g, '\n').trimEnd();
  return norm(a) === norm(b);
}

/** The task's latest approved PR-body question, with the body version the developer approved. */
export function approvedBody(db: DB, taskId: string): { qn: QuestionRow; doc: DocumentRow } | undefined {
  const qn = one<QuestionRow>(db,
    "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'answered' AND approved_doc IS NOT NULL ORDER BY id DESC LIMIT 1", taskId);
  const doc = qn ? one<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', qn.approved_doc) : undefined;
  return qn && doc ? { qn, doc } : undefined;
}

/** The body Callboard last set on the task's PR (the approved one it carries), or undefined. */
export function bodyOnPr(db: DB, pr: PrRow): { qn: QuestionRow; doc: DocumentRow } | undefined {
  if (pr.body_question === null) return undefined;
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', pr.body_question);
  const doc = qn?.approved_doc ? one<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', qn.approved_doc) : undefined;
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

/**
 * Runs git push without a terminal: a credential prompt fails at once
 * instead of waiting. Throws with git's own lines about what went wrong.
 */
function gitPush(repo: string, commit: string, branch: string): void {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (!env['GIT_SSH_COMMAND'] && !git(repo, ['config', '--get', 'core.sshCommand'])) env['GIT_SSH_COMMAND'] = 'ssh -o BatchMode=yes';
  try {
    execFileSync('git', ['push', 'origin', `${commit}:refs/heads/${branch}`], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000, env });
  } catch (e) {
    const err = e as { stderr?: string; message: string; signal?: string };
    if (err.signal) throw new Error(`git push did not finish in 120 seconds`);
    const lines = (err.stderr ?? '').split('\n').map((l) => l.trim()).filter(Boolean);
    const told = lines.filter((l) => /^(error|fatal|remote:|!|hint: Updates were rejected)/.test(l));
    throw new Error(withoutCredentials((told.length ? told : lines).slice(0, 4).join(' ') || err.message.split('\n')[0] || 'git push failed'));
  }
}

function record(c: Out, task: TaskRow, row: Omit<PublishRow, 'id' | 'task_id' | 'at' | 'retry_at'>): void {
  run(c.db, 'INSERT INTO publishes (task_id, step, commit_sha, question_id, status, error, command, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    task.id, row.step, row.commit_sha, row.question_id, row.status, row.error, row.command, now());
}

/** The latest attempt at one step for one commit or question, or undefined. */
function lastAttempt(db: DB, taskId: string, step: PublishRow['step'], key: { commit: string } | { question: number }): PublishRow | undefined {
  return 'commit' in key
    ? one<PublishRow>(db, 'SELECT * FROM publishes WHERE task_id = ? AND step = ? AND commit_sha = ? ORDER BY id DESC LIMIT 1', taskId, step, key.commit)
    : one<PublishRow>(db, 'SELECT * FROM publishes WHERE task_id = ? AND step = ? AND question_id = ? ORDER BY id DESC LIMIT 1', taskId, step, key.question);
}

/** A failed attempt the developer has not asked Callboard to try again. */
const waiting = (r: PublishRow | undefined) => !!r && r.status === 'failed' && !r.retry_at;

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

/** Pushes the converged commit, never forced; true when it is on origin. */
function push(c: Out, task: TaskRow, commit: string): boolean {
  if (pushed(c.db, task, commit)) return true;
  if (waiting(lastAttempt(c.db, task.id, 'push', { commit }))) return false;
  const to = destination(c.db, task);
  if ('wait' in to) return false;
  if ('problem' in to) {
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error: to.problem, command: null });
    logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: origin is not a repository Callboard can publish to`, { task: task.id });
    c.out(`${task.id}: not pushed: origin is not a repository Callboard can publish to`);
    return false;
  }
  const head = remoteHead(task.repo, task.branch);
  if (head && !isAncestor(task.repo, head, commit)) {
    // A rebased branch: only a force push would take it, and Callboard never makes one.
    const error = `the converged commit ${commit.slice(0, 10)} does not descend from ${head.slice(0, 10)}, the head of ${task.branch} on origin (the branch was rebased, or someone else pushed to it); Callboard never force-pushes`;
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: pushCommand(task, commit, head) });
    logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch}: ${error}`, { task: task.id });
    c.out(`${task.id}: not pushed: ${error}`);
    return false;
  }
  try {
    gitPush(task.repo, commit, task.branch);
  } catch (e) {
    const error = (e as Error).message;
    record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: pushCommand(task, commit) });
    logEvent(c.db, 'publish-failed', `git push of ${commit.slice(0, 10)} to ${task.branch} failed: ${error}`, { task: task.id });
    c.out(`${task.id}: git push failed: ${error}`);
    return false;
  }
  if (to.local) {
    // git reports a push to a path on this machine as done, but GitHub has the commit only if that path reaches it: ask GitHub.
    let there: string | null = null;
    let why = '';
    try {
      there = githubHead(to.slug, task.branch, task.repo);
    } catch (e) {
      why = `: gh could not read it (${(e as Error).message})`;
    }
    if (there !== commit) {
      // Not done. origin/<branch> is left as git set it (a fetch elsewhere may move it at any time): pushed() does not trust it here.
      const error = `git pushed ${commit.slice(0, 10)} to a path on this machine that origin pushes to, but ${task.branch} on ${to.slug} ` +
        `${why ? `could not be checked${why}` : there ? `is at ${there.slice(0, 10)}` : 'does not exist'}, so GitHub does not have the converged commit. ` +
        `Check where origin pushes (git remote get-url --push --all origin)`;
      record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'failed', error, command: null });
      logEvent(c.db, 'publish-failed', `did not push ${commit.slice(0, 10)} to ${task.branch} on ${to.slug}: GitHub's branch is not it`, { task: task.id });
      c.out(`${task.id}: not pushed: GitHub's ${task.branch} is not ${commit.slice(0, 10)}`);
      return false;
    }
  }
  // origin/<branch> is git's to move (a fetch elsewhere may move it at any time); the watcher polls the PR at once instead.
  run(c.db, 'UPDATE prs SET due_at = NULL WHERE task_id = ?', task.id);
  record(c, task, { step: 'push', commit_sha: commit, question_id: null, status: 'done', error: null, command: null });
  logEvent(c.db, 'publish', `Callboard pushed ${commit.slice(0, 10)} to ${task.branch} on origin`, { task: task.id });
  c.out(`${task.id}: pushed ${commit.slice(0, 10)} to origin/${task.branch}`);
  return true;
}

/** A failed attempt for an approved body that would publish a private name: the places, never the names. */
function privateFailure(c: Out, task: TaskRow, step: 'open' | 'body', a: { qn: QuestionRow; doc: DocumentRow }, places: string[]): void {
  const error = `the title or body you approved in Q${a.qn.id} holds a name marked private (not shown here), at ${places.join(', ')}, so Callboard does not publish it. ` +
    `Approve a body without it (the author asks again), or take the name off the list if it may appear here`;
  record(c, task, { step, commit_sha: null, question_id: a.qn.id, status: 'failed', error, command: null });
  logEvent(c.db, 'publish-failed', `did not ${step === 'open' ? 'open the PR' : 'set the PR body'}: Q${a.qn.id}'s title or body holds a private name, at ${places.join(', ')}`, { task: task.id });
  c.out(`${task.id}: Q${a.qn.id} holds a private name; not published`);
}

/** The commit GitHub has at the head of a branch, or null when it has no such branch. Throws when gh fails otherwise. */
function githubHead(slug: string, branch: string, cwd: string): string | null {
  try {
    return gh(['api', `repos/${slug}/git/ref/heads/${branch}`, '--jq', '.object.sha'], cwd).trim() || null;
  } catch (e) {
    if (/\b404\b|Not Found/i.test((e as Error).message)) return null;
    throw e;
  }
}

/**
 * Opens the PR on the converged commit with the approved title and body,
 * and records it as callboard pr would. The commit is pushed again first,
 * never forced: it is a no-op when origin's branch is that commit, and git
 * refuses when someone moved it since. Then GitHub itself is asked for the
 * branch's head, which the PR will take: it must be the converged commit,
 * so a PR never opens on commits whose review did not converge, whatever
 * git's configuration sent the push to.
 */
function open(c: Out, task: TaskRow, a: { qn: QuestionRow; doc: DocumentRow }, commit: string): void {
  if (waiting(lastAttempt(c.db, task.id, 'open', { question: a.qn.id }))) return;
  const slug = githubSlug(remoteOf(task.repo));
  const title = prTitle(task, a.qn);
  const places = privateInBody(c.db, task, title, a.doc.text, a.doc.path);
  if (places.length) return privateFailure(c, task, 'open', a, places);
  const argv = ['pr', 'create', '--repo', slug ?? '<owner>/<repo>', '--base', task.base, '--head', task.branch, '--title', title, '--body-file', a.doc.path];
  const byHand = `${command(['gh', ...argv])}, then record it: callboard pr --task ${task.id} --url <the URL gh printed>`;
  const fail = (error: string) => {
    record(c, task, { step: 'open', commit_sha: null, question_id: a.qn.id, status: 'failed', error, command: byHand });
    logEvent(c.db, 'publish-failed', `could not open the PR for ${task.branch}: ${error}`, { task: task.id });
    c.out(`${task.id}: PR not opened: ${error}`);
  };
  if (!slug) return fail(`origin of ${task.repo} is not a GitHub repository, so gh cannot open a PR there`);
  // The push before creating is a push like any other: origin's push URLs may have changed since the commit was pushed.
  const to = destination(c.db, task);
  if ('wait' in to) return;
  if ('problem' in to) {
    record(c, task, { step: 'open', commit_sha: commit, question_id: a.qn.id, status: 'failed', error: to.problem, command: null });
    logEvent(c.db, 'publish-failed', `did not open the PR for ${task.branch}: origin is not a repository Callboard can publish to`, { task: task.id });
    c.out(`${task.id}: PR not opened: origin is not a repository Callboard can publish to`);
    return;
  }
  try {
    gitPush(task.repo, commit, task.branch);
  } catch (e) {
    record(c, task, {
      step: 'open', commit_sha: commit, question_id: a.qn.id, status: 'failed', command: null,
      error: `${task.branch} on origin is no longer the converged commit ${commit.slice(0, 10)}: pushing it again to check, git refused (${(e as Error).message}). ` +
        `Callboard opens the PR only on the commit whose review converged; see who moved the branch`,
    });
    logEvent(c.db, 'publish-failed', `did not open the PR for ${task.branch}: origin's branch is no longer ${commit.slice(0, 10)}`, { task: task.id });
    c.out(`${task.id}: PR not opened: ${task.branch} on origin moved`);
    return;
  }
  let onGithub: string | null;
  try {
    onGithub = githubHead(slug, task.branch, task.repo);
  } catch (e) {
    return fail(`gh could not read ${task.branch} on ${slug}: ${(e as Error).message}`);
  }
  if (onGithub !== commit) {
    record(c, task, {
      step: 'open', commit_sha: commit, question_id: a.qn.id, status: 'failed', command: null,
      error: `${onGithub ? `${task.branch} on ${slug} is at ${onGithub.slice(0, 10)}` : `${slug} has no branch ${task.branch}`}, not the converged commit ${commit.slice(0, 10)}, ` +
        `so a PR would not show the reviewed commits. Check where origin pushes (git remote get-url --push origin) and who moved the branch`,
    });
    logEvent(c.db, 'publish-failed', `did not open the PR for ${task.branch}: GitHub's branch is not ${commit.slice(0, 10)}`, { task: task.id });
    c.out(`${task.id}: PR not opened: GitHub's ${task.branch} is not the converged commit`);
    return;
  }
  let url: string | undefined;
  try {
    const out = gh(argv, task.repo);
    url = out.split('\n').map((l) => l.trim()).reverse().find((l) => parsePrUrl(l));
    if (!url) return fail(`gh pr create printed no PR URL: ${out.trim().split('\n')[0] ?? ''}`);
  } catch (e) {
    return fail((e as Error).message);
  }
  const pr = parsePrUrl(url)!;
  tx(c.db, () => {
    run(c.db, 'DELETE FROM prs WHERE task_id = ?', task.id);
    // Its head is the branch Callboard pushed, in the repository it opened it in.
    run(c.db, "INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by, body_question, head_repo, head_ref) VALUES (?, ?, ?, ?, ?, 'callboard', ?, ?, ?)",
      task.id, url, pr.repo, pr.number, now(), a.qn.id, slug, task.branch);
    record(c, task, { step: 'open', commit_sha: null, question_id: a.qn.id, status: 'done', error: null, command: null });
    logEvent(c.db, 'pr', `Callboard opened PR #${pr.number} with the body you approved in Q${a.qn.id}: ${url}; Callboard watches it`, { task: task.id });
  });
  c.out(`${task.id}: opened PR #${pr.number} (${url})`);
}

/** Sets a newly approved title and body on the open PR. */
function setBody(c: Out, task: TaskRow, pr: PrRow, a: { qn: QuestionRow; doc: DocumentRow }): void {
  if (waiting(lastAttempt(c.db, task.id, 'body', { question: a.qn.id }))) return;
  // The repository the body goes to is the PR's, wherever origin points now.
  const places = privateInBody(c.db, task, prTitle(task, a.qn), a.doc.text, a.doc.path, prRemote(pr));
  if (places.length) return privateFailure(c, task, 'body', a, places);
  const argv = ['pr', 'edit', pr.url, '--title', prTitle(task, a.qn), '--body-file', a.doc.path];
  try {
    gh(argv, task.repo);
  } catch (e) {
    const error = (e as Error).message;
    record(c, task, { step: 'body', commit_sha: null, question_id: a.qn.id, status: 'failed', error, command: command(['gh', ...argv]) });
    logEvent(c.db, 'publish-failed', `could not set the body you approved in Q${a.qn.id} on PR #${pr.number}: ${error}`, { task: task.id });
    c.out(`${task.id}: PR #${pr.number} body not set: ${error}`);
    return;
  }
  tx(c.db, () => {
    // The next poll reads the body afresh, whatever it read before.
    run(c.db, 'UPDATE prs SET body_question = ?, body = ?, fingerprint = NULL WHERE task_id = ?', a.qn.id, a.doc.text, task.id);
    record(c, task, { step: 'body', commit_sha: null, question_id: a.qn.id, status: 'done', error: null, command: null });
    logEvent(c.db, 'publish', `Callboard set the body you approved in Q${a.qn.id} on PR #${pr.number}`, { task: task.id });
  });
  c.out(`${task.id}: PR #${pr.number} carries the body of Q${a.qn.id}`);
}

/**
 * One pass for a task: with a PR body approved, push the converged commit
 * (`converged`, the commit the latest submission's review converged on, or
 * null while a review is under way), open the PR once that is on origin,
 * and set a newly approved body on an open PR. A private name in the commit
 * holds the push: the author is told to remove it.
 */
export function publishPass(c: Out, task: TaskRow, converged: string | null): void {
  const a = approvedBody(c.db, task.id);
  if (!a) return;
  const pr = q.pr(c.db, task.id);
  if (pr && (pr.state === 'MERGED' || pr.state === 'CLOSED')) return;
  if (converged) {
    // Nothing beyond the base: nothing to push and no PR (the developer decides the task's close instead).
    if (!hasCommits(task.repo, task.base, converged)) return;
    if (blocks(checkCommit(c.db, task, converged))) return;
    if (!push(c, task, converged)) return;
  }
  if (!pr) {
    // Bodies approved before Callboard published were pushed and opened by their authors.
    if (converged && (a.qn.answered_at ?? '') >= getSetting(c.db, 'publishes_since', '')) open(c, task, a, converged);
    return;
  }
  if (pr.body_question !== a.qn.id) setBody(c, task, pr, a);
}

/**
 * What Callboard could not publish for the task and still waits on the
 * developer, or undefined: the latest failure among the operations still
 * outstanding. Each operation (a push of one commit, opening the PR or
 * setting a body for one question) counts by its own latest attempt, so a
 * later success elsewhere (a push of a newer commit) never hides it. An
 * operation is no longer outstanding once its work is done, by Callboard or
 * by hand, or a newer approval or commit replaced it.
 */
export function publishProblem(db: DB, task: TaskRow): PublishRow | undefined {
  const pr = q.pr(db, task.id);
  const approved = approvedBody(db, task.id)?.qn.id;
  const failed = all<PublishRow>(db, "SELECT * FROM publishes WHERE task_id = ? AND status = 'failed' ORDER BY id DESC", task.id);
  for (const r of failed) {
    const latest = r.step === 'push' ? lastAttempt(db, task.id, 'push', { commit: r.commit_sha! }) : lastAttempt(db, task.id, r.step, { question: r.question_id! });
    if (latest?.id !== r.id || !waiting(r)) continue;
    // A push stays outstanding until its commit is on origin, or Callboard pushed a later converged commit since.
    if (r.step === 'push' && (pushed(db, task, r.commit_sha!) || one(db, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'push' AND status = 'done' AND id > ?", task.id, r.id))) continue;
    if (r.step === 'open' && (pr || r.question_id !== approved)) continue;
    if (r.step === 'body' && (pr?.body_question === r.question_id || r.question_id !== approved)) continue;
    return r;
  }
  return undefined;
}

/** callboard pr retry: the failed attempts Callboard tries again on its next pass; how many. */
export function retryPublish(db: DB, taskId: string): number {
  return run(db, "UPDATE publishes SET retry_at = ? WHERE task_id = ? AND status = 'failed' AND retry_at IS NULL", now(), taskId).changes;
}

/**
 * The open PR's body differs from the one Callboard set (someone edited it
 * on GitHub): the approved text, the PR's, and the line diff between them.
 */
export function bodyDrift(db: DB, pr: PrRow | undefined): { qn: QuestionRow; approved: string; github: string; diff: DiffLine[] } | null {
  if (!pr || pr.state !== 'OPEN' || pr.body === null) return null;
  const on = bodyOnPr(db, pr);
  if (!on || sameBody(on.doc.text, pr.body)) return null;
  return { qn: on.qn, approved: on.doc.text, github: pr.body, diff: lineDiff(on.doc.text.replace(/\r\n?/g, '\n').trimEnd(), pr.body.replace(/\r\n?/g, '\n').trimEnd()) };
}

/** callboard pr restore: puts the approved body back on the PR. */
export function restoreBody(db: DB, task: TaskRow): string {
  const pr = q.pr(db, task.id);
  const drift = bodyDrift(db, pr);
  if (!pr || !drift) throw new Error(`${task.id}'s PR carries the body you approved; nothing to restore`);
  const on = bodyOnPr(db, pr)!;
  // The names marked private now, in the PR's own repository: a name marked since the approval is not published again.
  const places = privateInBody(db, task, prTitle(task, on.qn), on.doc.text, on.doc.path, prRemote(pr));
  if (places.length) {
    throw new Error(`the body you approved in Q${on.qn.id} holds a name marked private (not shown here), at ${places.join(', ')}, so Callboard does not put it back. ` +
      `Edit the PR's body on GitHub, or keep GitHub's: callboard pr keep ${task.id}`);
  }
  gh(['pr', 'edit', pr.url, '--body-file', on.doc.path], task.repo);
  run(db, 'UPDATE prs SET body = ?, fingerprint = NULL WHERE task_id = ?', on.doc.text, task.id);
  logEvent(db, 'publish', `the body you approved in Q${on.qn.id} is back on PR #${pr.number}`, { task: task.id });
  return `PR #${pr.number} carries the body you approved in Q${on.qn.id} again`;
}

/** callboard pr keep: the body edited on GitHub becomes the approved one, saved as your version of it. */
export function keepBody(db: DB, task: TaskRow): string {
  const pr = q.pr(db, task.id);
  const drift = bodyDrift(db, pr);
  if (!pr || !drift) throw new Error(`${task.id}'s PR carries the body you approved; nothing to keep`);
  const saved = tx(db, () => {
    const v = storeVersion(db, drift.qn.id, 'developer', pr.body!, null);
    run(db, 'UPDATE questions SET approved_doc = ? WHERE id = ?', v.id, drift.qn.id);
    logEvent(db, 'publish', `you kept PR #${pr.number}'s body as edited on GitHub; it is the approved body of Q${drift.qn.id} now (v${v.version})`, { task: task.id });
    return v;
  });
  return `PR #${pr.number}'s body as edited on GitHub is the approved one now, saved as ${saved.path}`;
}
