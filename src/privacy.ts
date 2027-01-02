// Private names (privacy.names) against what a task's branch would publish:
// whether its origin is public, which places of a commit hold a name, and the
// check Callboard records per commit. Names never go into events, prompts, or
// any text an agent reads; only the developer's unscoped views show them.
import { exactGit, execFileSync } from './spawn.ts';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { measuredFrom } from './stackwork.ts';
import { type DB, getSetting, logEvent, now, setSetting } from './db.ts';
import { insideTestRoot, nowMs } from './clock.ts';
import { callboardHome } from './paths.ts';
import { githubRead, letPending } from './github.ts';
import { normalizeRemote, remoteOf } from './derive.ts';
import { githubRefPath } from './core/check.ts';
import { identityText, noBaseText, notOwnText, resetText } from './core/prompts.ts';
import { countedIn, inIdentity, logRecords, placesOf, redact, scanDiff, scanMessages, scanPaths, scanPeople, scanText, type Hit } from './core/privacy.ts';
import { all, one, run, q, type PrivateCheckRow, type TaskRow } from './store.ts';

/** Runs gh read-only; throws with gh's own first line of error. Under the tick lock it waits only so long, then throws GithubPending (src/github.ts). */
export function gh(args: string[], cwd?: string): string {
  return githubRead({ file: 'gh', args, cwd });
}

/** The commit GitHub has at the head of a branch, or null when it has no such branch (tipCommand in src/core/check.ts says it for a person to run). Throws when gh fails otherwise. */
export function githubHead(slug: string, branch: string, cwd?: string): string | null {
  try {
    return gh(['api', githubRefPath(slug, branch), '--jq', '.object.sha'], cwd).trim() || null;
  } catch (e) {
    letPending(e);
    if (/\b404\b|Not Found/i.test((e as Error).message)) return null;
    throw e;
  }
}

/** owner/name for a github.com remote (as normalizeRemote gives it), or null. */
export function githubSlug(remote: string | null): string | null {
  const m = remote ? /^github\.com\/([^/]+\/[^/]+)$/.exec(remote) : null;
  return m ? m[1]! : null;
}

export type Visibility = 'public' | 'private' | 'internal' | 'none' | 'unknown';

const VISIBILITY_TTL_MS = 60 * 60 * 1000;

/** What gh said of a repository on GitHub within the hour, or null. */
export function knownVisibility(db: DB, slug: string): Visibility | null {
  const [v, at] = getSetting(db, `visibility:${slug}`, '').split(' ');
  return v && at && nowMs() - Date.parse(at) < VISIBILITY_TTL_MS ? v as Visibility : null;
}

/**
 * Whether a repository's origin is public, from gh. No origin is none; a
 * remote gh cannot answer for is unknown, which counts as possibly public.
 * With a database, an answer is reused for an hour.
 */
export function visibilityOf(remote: string | null, db?: DB): { visibility: Visibility; why: string | null } {
  if (!remote) return { visibility: 'none', why: null };
  const slug = githubSlug(remote);
  if (!slug) return { visibility: 'unknown', why: `${remote} is not on GitHub, so Callboard cannot ask whether it is public` };
  const known = db && knownVisibility(db, slug);
  if (known) return { visibility: known, why: null };
  try {
    const v = String((JSON.parse(gh(['repo', 'view', slug, '--json', 'visibility'])) as { visibility?: string }).visibility ?? '').toLowerCase();
    if (v !== 'public' && v !== 'private' && v !== 'internal') return { visibility: 'unknown', why: `gh reported visibility "${v}" for ${slug}` };
    if (db) setSetting(db, `visibility:${slug}`, `${v} ${now()}`);
    return { visibility: v, why: null };
  } catch (e) {
    letPending(e);
    return { visibility: 'unknown', why: `gh could not tell whether ${slug} is public: ${(e as Error).message}` };
  }
}

/** Public, or possibly public: a name there must be reported. */
export function mayBePublic(v: Visibility): boolean {
  return v === 'public' || v === 'unknown';
}

/**
 * Git prints commits as text to search, whatever the developer's settings:
 * in UTF-8, which is how it is read here; a path's accented letters as they
 * are, not as escapes; and no signature lines among git log's records.
 */
const PLAIN = ['-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'core.quotePath=false', '-c', 'log.showSignature=false'];

/** Git's answer about the commits a push sends (exactGit), or null where it fails. */
function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('git', [...PLAIN, ...args], { cwd: repo, env: exactGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: answerMb() * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** Git could not read what a check for private names needs, so whether the commits hold one is not known: never the same as none found. */
export class Unscanned extends Error {
  /** The answer itself was the trouble: more than git may give at once, or a list of paths too long for a command. */
  tooLong = false;
  /** Files of a commit cannot be read, and will not be on another try. */
  files = false;
}

/** The most git may answer at once, in MB; a test home may set less. */
function answerMb(): number {
  const set = process.env['CALLBOARD_GIT_ANSWER_MB'];
  return set && insideTestRoot(callboardHome()) ? Number(set) : 64;
}
const tooLarge = () => `it is more than ${answerMb()} MB`;

/** Git's answer, where a failure must not pass for an empty one: throws Unscanned with git's own reason, which may hold a name. */
function read(repo: string, args: string[], what: string): string {
  try {
    return execFileSync('git', [...PLAIN, ...args], { cwd: repo, env: exactGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: answerMb() * 1024 * 1024 });
  } catch (e) {
    const { stderr, code, message } = e as Error & { stderr?: string; code?: string };
    const failed = new Unscanned(`git could not read ${what}: ${code === 'ENOBUFS' ? tooLarge() : stderr?.trim().split('\n')[0] || message.split('\n')[0]}`);
    failed.tooLong = code === 'ENOBUFS' || code === 'E2BIG';
    throw failed;
  }
}

/** origin's address as remoteOf gives it. Null only where there is none, or none it can name: throws Unscanned when git cannot say. */
function originOf(repo: string): string | null {
  const remote = remoteOf(repo);
  if (remote || !read(repo, ['remote'], "the repository's remotes").split('\n').includes('origin')) return remote;
  return normalizeRemote(read(repo, ['remote', 'get-url', 'origin'], "origin's address"));
}

/**
 * The ref a revision's change is measured from: of the base and origin/<base>,
 * the one the revision forked from latest (as forkPoint picks), so a branch
 * that started from origin's base (src/launch.ts branchStart) is measured
 * from there even after the local base moves on by itself. Where both give
 * the same fork point, the base as named. The review request and the
 * bridge's rounds name it, and submit checks a commit against it. A revision
 * that does not resolve is measured from the base as named.
 */
export function baseRefFor(repo: string, base: string, revision: string): string {
  const onOrigin = `refs/remotes/origin/${base}`;
  const fork = (ref: string) => git(repo, ['merge-base', ref, revision])?.trim() || null;
  const remote = fork(onOrigin);
  if (!remote) return base;
  const local = fork(base);
  if (!local) return `origin/${base}`;
  return local !== remote && git(repo, ['merge-base', '--is-ancestor', local, remote]) !== null ? `origin/${base}` : base;
}

/**
 * Where the branch at `commit` forked from its base: the newer of its merge
 * bases with origin/<base> and <base>, so a stale local base adds nothing.
 */
export function forkPoint(repo: string, base: string, commit: string): string | null {
  const bases = [`refs/remotes/origin/${base}`, base]
    .map((ref) => git(repo, ['merge-base', ref, commit])?.trim())
    .filter((x): x is string => !!x);
  if (!bases.length) return null;
  return bases.reduce((a, b) => (git(repo, ['merge-base', '--is-ancestor', a, b]) !== null ? b : a));
}

/**
 * What one commit itself introduces, as a diff. For a merge of two parents,
 * that is what its resolution changed against the automatic merge
 * (--remerge-diff, git 2.36 and later), so content both parents already had
 * is not counted again. git skips --remerge-diff for an octopus merge (more
 * than two parents) and still exits 0, so such a merge, and any merge on a git
 * without it, gets the diff against its first parent instead: that also
 * counts what the merge brought in, which over-reports but misses nothing.
 * Throws Unscanned when git gives neither. Every file is read as text, also
 * one git shows no diff of: a binary one, or one its attributes mark -diff. It
 * is read as the push sends it, not as a converter of the developer's gives it.
 * paths: instead of the diff, the path of each file in it that the commit
 * leaves there, each ended by a NUL. only: the diff of those files alone.
 */
function commitDiff(repo: string, sha: string, parents: number, o: { paths?: boolean; only?: readonly string[] } = {}): string {
  // A deleted file adds no line, so its old text is left out of the answer.
  const flags = ['--format=', '--no-color', '--no-ext-diff', '-M', '--diff-filter=d', ...(o.paths ? ['--name-only', '-z'] : ['--unified=0', '--text', '--no-textconv'])];
  const what = `the changes of commit ${sha.slice(0, 7)}`;
  const files = o.only ? ['--', ...o.only.map((p) => `:(top,literal)${p}`)] : [];
  if (parents < 2) return read(repo, ['show', ...flags, sha, ...files], what);
  const firstParent = () => read(repo, ['diff', ...flags.slice(1), `${sha}^1`, sha, ...files], what);
  if (parents > 2) return firstParent();
  try {
    return read(repo, ['show', '--remerge-diff', ...flags, sha, ...files], what);
  } catch (e) {
    // Too long an answer is read in parts, which the longer one against a parent would only make more of.
    if (!(e instanceof Unscanned) || e.tooLong) throw e;
    return firstParent();
  }
}

/** Commits with files too large to read, by repository and commit, and why: that does not change, so no pass reads up to the limit again to find it out. */
const unreadable = new Map<string, string>();

/**
 * The names in the lines one commit adds. Where git's answer would be longer
 * than it may be, the commit is read in parts, by file, each half again in
 * halves as needed. A file renamed there is then read whole, as an added one:
 * that over-reports but misses nothing. Throws Unscanned, naming each, when
 * there are files that cannot be read even alone.
 */
function scanAdded(repo: string, sha: string, parents: number, paths: string, names: readonly string[]): Hit[] {
  const key = `${repo}\0${sha}`;
  const fail = (why: string): never => {
    unreadable.set(key, why);
    throw Object.assign(new Unscanned(why), { files: true });
  };
  const known = unreadable.get(key);
  if (known) return fail(known);
  const left: string[] = [];
  const parts = (only: readonly string[]): Hit[] => {
    // Naming no file, git would answer for all of them.
    if (!only.length) return [];
    try {
      return scanDiff(commitDiff(repo, sha, parents, { only }), names);
    } catch (e) {
      if (!(e instanceof Unscanned) || !e.tooLong) throw e;
      if (only.length === 1) {
        left.push(`${only[0]} in commit ${sha.slice(0, 7)}: ${tooLarge()}`);
        return [];
      }
      const half = only.length >> 1;
      return [...parts(only.slice(0, half)), ...parts(only.slice(half))];
    }
  };
  try {
    return scanDiff(commitDiff(repo, sha, parents), names);
  } catch (e) {
    if (!(e instanceof Unscanned) || !e.tooLong) throw e;
  }
  const files = paths.split('\0').filter(Boolean);
  // A path that is not UTF-8 cannot be given back to git, which would find no such file and say nothing.
  const odd = files.filter((p) => p.includes('\ufffd'));
  const hits = parts(files.filter((p) => !odd.includes(p)));
  left.push(...odd.map((p) => `${p} in commit ${sha.slice(0, 7)}: its path is not UTF-8, and the commit's changes are more than ${answerMb()} MB`));
  return left.length ? fail(`git could not read ${left.join('; ')}`) : hits;
}

/** The branch of origin's whose commits count as published, as last fetched. */
const originBase = (t: TaskRow) => `refs/remotes/origin/${t.base}`;

/** Where checkedThere keeps what GitHub has of a base that this repository's copy does not show: "<the copy's commit> <GitHub's, or none>". */
const thereKey = (t: TaskRow, remote: string | null) => `base_there:${remote}/${t.base}`;

/**
 * What of its base origin holds, for a check: this repository's copy, or,
 * while that is still at the commit GitHub was found to disagree with, what
 * GitHub said. So the author's own check, the prompt, and the next pass go by
 * what held the push, and a fetch that moves the copy ends it. held is null
 * when origin has nothing of it; missing: GitHub said it has no such branch.
 * remote: origin's address, as the caller read it (originOf).
 */
function heldBase(db: DB, t: TaskRow, remote: string | null): { held: string | null; missing: boolean } {
  const copy = git(t.repo, ['rev-parse', '--verify', '--quiet', originBase(t)])?.trim() || null;
  const [at, there] = getSetting(db, thereKey(t, remote), '').split(' ');
  if (!copy || at !== copy || !there) return { held: copy, missing: false };
  return there === 'none' ? { held: null, missing: true } : { held: there, missing: false };
}

/**
 * The commit up to which a push of `commit` publishes nothing new: where it
 * left what origin holds (`held`, a ref or commit), or null when git finds
 * none, and every commit counts as new. Never by the local base, which may
 * hold commits origin does not (forkPoint is for measuring a task's change),
 * nor by origin's other branches: that reads too much, never too little.
 */
const publishedTo = (repo: string, held: string | null, commit: string): string | null =>
  held ? git(repo, ['merge-base', held, commit])?.trim() || null : null;

/** Whether a check that read from `since` read all that one from `from` would. */
const covers = (repo: string, since: string | null, from: string | null): boolean =>
  since === '' || (!!since && !!from && git(repo, ['merge-base', '--is-ancestor', since, from]) !== null);

/**
 * The places in a branch that hold a name: each commit's own diff after
 * `since` (all of them when null), merges included (a push publishes every
 * commit, so a name a later commit removed still counts), its commit
 * messages, each commit's author and committer, and its name. Throws Unscanned when git cannot read any of it.
 */
export function scanBranch(repo: string, since: string | null, commit: string, branch: string, names: readonly string[]): Hit[] {
  const range = since ? `${since}..${commit}` : commit;
  const hits: Hit[] = [];
  // Each line is a commit followed by its parents.
  const commits = read(repo, ['rev-list', '--parents', range], 'the list of commits').split('\n').filter(Boolean).reverse();
  for (const line of commits) {
    const [sha, ...parents] = line.split(' ');
    const paths = commitDiff(repo, sha!, parents.length, { paths: true });
    const found = [...scanPaths(paths, names), ...scanAdded(repo, sha!, parents.length, paths, names)];
    for (const h of found) hits.push({ ...h, place: `${h.place} in commit ${sha!.slice(0, 7)}` });
  }
  const logged = (fields: string[], what: string) => {
    const records = logRecords(read(repo, ['log', '-z', `--format=${fields.join('%x00')}`, range], what), fields.length, commits.length);
    if (!records) throw new Unscanned(`git gave an incomplete answer for ${what}`);
    return records;
  };
  // One by one: a call takes only so many arguments, and there may be more hits than that.
  for (const h of scanMessages(logged(['%H', '%B'], 'the commit messages'), names)) hits.push(h);
  for (const h of scanPeople(logged(['%H', '%an', '%ae', '%cn', '%ce'], 'who made the commits'), names)) hits.push(h);
  if (branch) hits.push(...scanText('the branch name', branch, names).map((h) => ({ ...h, place: 'the branch name' })));
  return hits;
}

/**
 * The private names for a task: the global list and its workspace's, together.
 * A workspace's list adds to the global one rather than replacing it.
 */
export function privateNamesFor(db: DB, t: TaskRow): string[] {
  const ini = q.initiative(db, t.initiative_id)!;
  const rows = all<{ value: string }>(db,
    "SELECT value FROM prefs WHERE key = 'privacy.names' AND ((layer = 'global' AND scope = '') OR (layer = 'client' AND scope = ?))", ini.client);
  return [...new Set(rows.flatMap((r) => r.value.split('\n')).filter(Boolean))];
}

function namesKey(names: readonly string[]): string {
  return createHash('sha256').update(names.join('\n')).digest('hex').slice(0, 16);
}

/**
 * Checks what a push of one commit of a task's branch would publish, once per
 * commit, list of names, and range, and records the result. Null when no
 * names are marked private. Throws Unscanned, and records no result, when
 * git cannot read what it needs: the log and attention say so (unscanned)
 * until a check of the task succeeds.
 */
export function checkCommit(db: DB, t: TaskRow, commit: string): PrivateCheckRow | null {
  const names = privateNamesFor(db, t);
  try {
    const row = names.length ? checked(db, t, commit, names) : null;
    if (unscanned(db, t.id)) setSetting(db, unscannedKey(t.id), '');
    return row;
  } catch (e) {
    if (!(e instanceof Unscanned)) throw e;
    const why = redact(e.message, names);
    const had = unscanned(db, t.id);
    if (had?.commit !== commit || had.why !== why) {
      setSetting(db, unscannedKey(t.id), JSON.stringify({ commit, why, at: now(), files: e.files }));
      logEvent(db, 'private-name', `commit ${commit.slice(0, 10)} could not be checked for private names, so it is not pushed: ${why}`, { task: t.id });
    }
    throw e;
  }
}

const unscannedKey = (taskId: string) => `private_unscanned:${taskId}`;

/** The commit of a task whose latest check could not be made, why (with no name in it), since when, and whether for files that no other try reads; null when it was made. */
export const unscanned = (db: DB, taskId: string): { commit: string; why: string; at: string; files?: boolean } | null =>
  JSON.parse(getSetting(db, unscannedKey(taskId), '') || 'null') as { commit: string; why: string; at: string; files?: boolean } | null;

/** checkCommit's check itself. */
function checked(db: DB, t: TaskRow, commit: string, names: string[]): PrivateCheckRow | null {
  // A check from before authors and committers were read has the list's hash alone, and one from before every file was
  // read as text has +people: its dismissal stands, but it is made again.
  const list = namesKey(names);
  const key = `${list}+text`;
  const had = checkedCommit(db, t.id, commit);
  const remote = originOf(t.repo);
  const vis = visibilityOf(remote, db);
  // A result holds for the repository it was checked for: origin may point elsewhere since, or that repository
  // may have been made public. A check that scanned holds while the names are the same and it read every commit
  // that a push would publish now, so a dismissal stays.
  const same = had && [key, `${list}+people`, list].includes(had.names_key) && had.remote === remote ? had : null;
  if (same && !mayBePublic(vis.visibility)) return same;
  const from = publishedTo(t.repo, heldBase(db, t, remote).held, commit);
  if (same && same.names_key === key && mayBePublic(same.visibility as Visibility) && covers(t.repo, same.read_from, from)) return same;
  const hits = mayBePublic(vis.visibility) ? scanBranch(t.repo, from, commit, t.branch, names) : [];
  // Read again over other commits: what the developer dismissed stays so unless there is more.
  const before = same ? hitsOf(same) : [];
  const seen = new Set(before.map((h) => JSON.stringify([h.place, h.name])));
  const more = hits.some((h) => !seen.has(JSON.stringify([h.place, h.name])) && !countedIn(h, before));
  run(db, `INSERT INTO private_checks (task_id, commit_sha, names_key, remote, visibility, why, hits_json, checked_at, dismissed_at, read_from)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(task_id, commit_sha) DO UPDATE SET names_key = excluded.names_key, remote = excluded.remote, visibility = excluded.visibility,
             why = excluded.why, hits_json = excluded.hits_json, checked_at = excluded.checked_at, dismissed_at = excluded.dismissed_at, read_from = excluded.read_from`,
  t.id, commit, key, remote, vis.visibility, vis.why, JSON.stringify(hits), now(), more ? null : same?.dismissed_at ?? null, from ?? '');
  if (more) {
    // The event names the places, never the names: the log is shown in scoped views.
    logEvent(db, 'private-name', redact(`commit ${commit.slice(0, 10)} holds a private name in ${placesOf(hits).length} place(s), and ${remote ?? 'its origin'} is ${vis.visibility === 'public' ? 'public' : 'possibly public'}`, names), { task: t.id });
  }
  return checkedCommit(db, t.id, commit);
}

/** The check on record of a commit, or null: it scans nothing, so a view may ask. */
export const checkedCommit = (db: DB, taskId: string, commit: string): PrivateCheckRow | null =>
  one<PrivateCheckRow>(db, 'SELECT * FROM private_checks WHERE task_id = ? AND commit_sha = ?', taskId, commit) ?? null;

export function hitsOf(row: PrivateCheckRow): Hit[] {
  return JSON.parse(row.hits_json) as Hit[];
}

/**
 * Whether the check of a commit stands by what GitHub has now, before a push:
 * its base must hold what the check left out as published. Where it does not,
 * as after its history was rewritten, or origin names another repository, the
 * commit is checked again, leaving out only what it does hold, and so is
 * every check until the base is fetched (heldBase). head: its
 * base's head there, or null when it has no such branch. False while that
 * head is not in this repository, so nothing here tells, and when the new
 * check blocks.
 */
export function checkedThere(db: DB, t: TaskRow, commit: string, head: () => string | null, fetch: () => void): boolean {
  const row = checkCommit(db, t, commit);
  if (!row) return true;
  // This check may have read more than the pass's first: what it found counts, however it came to read it.
  if (blocks(row)) return false;
  // A push goes to origin, so there is one: a check that saw none knows nothing.
  if (row.visibility === 'none') return false;
  if (!mayBePublic(row.visibility as Visibility) || row.read_from === '') return true;
  const base = head();
  const copy = () => git(t.repo, ['rev-parse', '--verify', '--quiet', originBase(t)])?.trim() ?? '';
  if (base && copy() !== base) fetch();
  if (base && git(t.repo, ['cat-file', '-e', `${base}^{commit}`]) === null) return false;
  setSetting(db, thereKey(t, row.remote), copy() === base ? '' : `${copy()} ${base ?? 'none'}`);
  const again = checkCommit(db, t, commit);
  // Asked of git itself, whatever was kept above: what the check left out is in what GitHub has.
  return !blocks(again) && (again!.read_from === '' || (!!base && covers(t.repo, again!.read_from, base)));
}

/**
 * Where the commits to rewrite for a private name start, and the commit up to
 * which they are not the task's own: on a stack, or where GitHub has no such
 * base, so that a push would publish all that came before the task. from:
 * null while nothing here says what origin has of its base.
 */
export function rewriteFrom(db: DB, t: TaskRow, commit: string, remote: string | null): { from: string | null; notOwn: string | null } {
  const measured = measuredFrom(db, t, commit);
  if (measured !== t.base) return { from: measured, notOwn: measured };
  const { held, missing } = heldBase(db, t, remote);
  const own = missing ? forkPoint(t.repo, t.base, commit) : null;
  return { from: own ?? publishedTo(t.repo, held, commit), notOwn: own };
}

/** What a PR shows on GitHub that holds a name marked private, as last read. */
interface Shown {
  url: string;
  hits: Hit[];
  at: string;
  /** Since when the developer says it may stay. */
  dismissed: string | null;
  public: boolean;
}

const shownKey = (taskId: string) => `private_shown:${taskId}`;
const shownOf = (db: DB, taskId: string) => JSON.parse(getSetting(db, shownKey(taskId), '') || 'null') as Shown | null;

/**
 * Checks the text a task's PR shows on GitHub, each by a label, against the
 * names marked private now: a name may be marked after the text went up. Made
 * on each read of the PR (src/prwatch.ts), before it writes anything, since it
 * may ask GitHub whether the repository is public, and on the one read of a PR
 * no longer polled (src/pastprs.ts), which knows that. It records what attention
 * shows the developer, and changes nothing on GitHub. What they dismissed
 * stays so, on whichever line of that text it now is, unless there is more.
 */
export function checkShown(db: DB, taskId: string, pr: { url: string; number: number; repo: string }, texts: readonly (readonly [label: string, text: string])[], known?: Visibility): void {
  const names = privateNamesFor(db, q.task(db, taskId)!);
  const found = texts.flatMap(([label, text]) => scanText(label, text, names));
  const vis = found.length ? known ?? visibilityOf(`github.com/${pr.repo}`.toLowerCase(), db).visibility : 'none';
  const hits = mayBePublic(vis) ? found : [];
  const last = shownOf(db, taskId);
  const had = last?.url === pr.url ? last : null;
  if (!hits.length) {
    if (last) setSetting(db, shownKey(taskId), '');
    return;
  }
  const where = (h: Hit) => JSON.stringify([h.place.replace(/:\d+$/, ''), h.name]);
  const seen = new Set(had?.hits.map(where));
  const more = hits.some((h) => !seen.has(where(h)));
  const next: Shown = { url: pr.url, hits, at: more ? now() : had!.at, dismissed: more ? null : had!.dismissed, public: vis === 'public' };
  if (JSON.stringify(next) !== JSON.stringify(had)) setSetting(db, shownKey(taskId), JSON.stringify(next));
  if (more) logEvent(db, 'private-name', `PR #${pr.number} shows a private name in ${placesOf(hits).length} place(s) on GitHub`, { task: taskId });
}

/** What the task's PR shows that holds a name still marked private, for attention; null when nothing does, or the developer said it may stay. */
export function shownNames(db: DB, t: TaskRow, url: string): Shown | null {
  const s = shownOf(db, t.id);
  if (!s || s.url !== url || s.dismissed) return null;
  const names = privateNamesFor(db, t);
  const hits = s.hits.filter((h) => names.includes(h.name));
  return hits.length ? { ...s, hits } : null;
}

/** The developer says the names the task's PR shows may stay there; false when nothing waited on that. */
export function dismissShown(db: DB, taskId: string): boolean {
  const s = shownOf(db, taskId);
  if (!s || s.dismissed) return false;
  setSetting(db, shownKey(taskId), JSON.stringify({ ...s, dismissed: now() }));
  return true;
}

/** A check that holds back a push: names found, and the developer has not said it is fine. */
export function blocks(row: PrivateCheckRow | null | undefined): boolean {
  return !!row && !row.dismissed_at && hitsOf(row).length > 0;
}

/** The task's latest check that blocks, for attention. */
export function blockingCheck(db: DB, taskId: string): PrivateCheckRow | null {
  const row = one<PrivateCheckRow>(db, 'SELECT * FROM private_checks WHERE task_id = ? ORDER BY checked_at DESC LIMIT 1', taskId);
  return blocks(row) ? row! : null;
}

/**
 * callboard private-check: the author's own check before it pushes or asks,
 * run in its checkout. It reports places, never names, and exits 1 when it
 * finds any in a repository that may be public.
 */
export function privateCheck(db: DB, t: TaskRow, cwd: string, files: string[]): { code: number; text: string } {
  const names = privateNamesFor(db, t);
  if (!names.length) return { code: 0, text: `No names are marked private for ${t.id}; nothing to check.` };
  // Not known is not clean: nothing may be pushed on it.
  const unread = (e: unknown) => {
    if (!(e instanceof Unscanned)) throw e;
    return { code: 2, text: redact(`Callboard could not read every commit of ${t.branch}, so it cannot say whether a private name is in them: ${e.message}. Do not push. Run this check again; if it goes on failing, ask the developer.`, names) };
  };
  let remote: string | null;
  try {
    remote = originOf(t.repo);
  } catch (e) {
    return unread(e);
  }
  const vis = visibilityOf(remote);
  if (!mayBePublic(vis.visibility)) {
    return { code: 0, text: `${remote ? redact(remote, names) : 'This repository'} is ${vis.visibility === 'none' ? 'not pushed anywhere (it has no origin)' : vis.visibility}, so private names may appear in it. Nothing to fix.` };
  }
  const head = git(cwd, ['rev-parse', 'HEAD'])?.trim();
  if (!head) return { code: 2, text: `${cwd} is not a git checkout; run callboard private-check in your worktree` };
  const { from, notOwn } = rewriteFrom(db, t, head, remote);
  let hits: Hit[];
  try {
    hits = scanBranch(t.repo, publishedTo(t.repo, heldBase(db, t, remote).held, head), head, t.branch, names);
  } catch (e) {
    return unread(e);
  }
  for (const f of files) {
    let text: string;
    try {
      text = readFileSync(f, 'utf8');
    } catch (e) {
      return { code: 2, text: redact(`cannot read ${f}: ${(e as Error).message}`, names) };
    }
    for (const h of scanText(f, text, names)) hits.push(h);
  }
  const checked = redact(`each commit of ${t.branch} that origin/${t.base}, as last known here, does not hold, their messages, authors, and committers, the branch name${files.length ? `, and ${files.join(', ')}` : ''}`, names);
  if (!hits.length) return { code: 0, text: `No private names found in ${checked}.` };
  const where = redact(vis.visibility === 'public' ? `${remote} is public` : `Callboard cannot tell whether ${remote ?? 'the origin'} is public (${vis.why})`, names);
  return {
    code: 1,
    text: `A name the developer marked private (not shown here) appears in:\n${placesOf(hits).map((p) => `  - ${p}`).join('\n')}\n` +
      `${where}, so it must not be pushed. A push publishes every commit, so remove the name from the commits themselves, not only from the latest files: ` +
      `rewrite those commits and reword those messages (git commit --amend for the latest commit; for older ones, ${resetText(t.base, from && from.slice(0, 12))} and commit again, ` +
      `or a rebase with GIT_SEQUENCE_EDITOR and GIT_EDITOR set to scripts, since an interactive editor will not work here). ` +
      (notOwn ? `${notOwnText(t.id, notOwn)} ` : from ? '' : `${noBaseText(t.id, t.base)} `) +
      (inIdentity(placesOf(hits)) ? `${identityText(t.id)} ` : '') +
      `Then run this check again.`,
  };
}
