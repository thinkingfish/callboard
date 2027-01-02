// What the engine reads from git to decide an author's next step after
// convergence: whether the branch's journal entry is closed, how a reviewer
// compares a rebased branch with its old head, and where a PR body goes.
import { exactGit, execFileSync, spawnSync } from './spawn.ts';
import { dirname, join } from 'node:path';
import { JOURNAL } from './core/scope.ts';
import { forkPoint } from './privacy.ts';
import { tryMerge } from './conflicts.ts';

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: repo, env: exactGit(), encoding: 'utf8', maxBuffer: PATCH_BYTES, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** Past this much of a change, git's answer is taken for none. */
const PATCH_BYTES = 64 * 1024 * 1024;

export { JOURNAL };
/** Statuses that close an entry (engineering-journal). */
const CLOSED = new Set(['shipped', 'no-go', 'abandoned', 'superseded']);

export type JournalState =
  | { kind: 'none' }
  | { kind: 'no-entry'; unread?: true }
  | { kind: 'closed' }
  | { kind: 'open'; entries: string[] };

/** An entry's lifecycle status from its frontmatter, or null. */
export function entryStatus(text: string): string | null {
  const fm = /^---\n([\s\S]*?)\n---/.exec(text);
  return fm ? /^status:\s*["']?([\w-]+)/m.exec(fm[1]!)?.[1]?.toLowerCase() ?? null : null;
}

/**
 * Whether a task's repository keeps an engineering journal: docs/journal
 * is committed at its base, or on its branch, which may adopt one (and then
 * gets the journal steps at convergence, from journalState). Briefings and
 * prompts name the journal only then.
 */
export function keepsJournal(repo: string, base: string, branch: string): boolean {
  return [base, branch].some((ref) => git(repo, ['cat-file', '-e', `${ref}:${JOURNAL}`]) !== null);
}

/** Whether an entry's status closes it. */
export const isClosed = (text: string): boolean => CLOSED.has(entryStatus(text) ?? '');

/** The PR numbers an entry's frontmatter names in prs:. */
export function entryPrs(text: string): number[] {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const v = fm ? /^prs:[ \t]*(.*)$/m.exec(fm[1]!)?.[1] ?? '' : '';
  return [...v.replace(/(^|\s)#.*$/, '').matchAll(/\d+/g)].map((m) => Number(m[0]));
}

/** The entries' paths a branch adds or changes from its fork point to `ref`; null when git cannot say. Read with -z: git quotes a name such as é.md otherwise, and it would be dropped. */
export function changedEntries(repo: string, fork: string, ref: string): string[] | null {
  return git(repo, ['diff', '-z', '--name-only', '--diff-filter=AMR', fork, ref, '--', JOURNAL])
    ?.split('\0').filter((f) => f.endsWith('.md') && f !== `${JOURNAL}/README.md`) ?? null;
}

/**
 * The journal entries the branch adds or changes, as of `commit`: none when
 * the repository keeps no journal, no-entry when the branch changes none
 * (unread when git could not say which it changes),
 * and open with the ones whose status does not close them, or, given the
 * task's PR, whose prs: does not name it.
 */
export function journalState(repo: string, base: string, commit: string, pr?: number): JournalState {
  if (git(repo, ['cat-file', '-e', `${commit}:${JOURNAL}`]) === null) return { kind: 'none' };
  const fork = forkPoint(repo, base, commit);
  const changed = fork ? changedEntries(repo, fork, commit) : null;
  if (!changed) return { kind: 'no-entry', unread: true };
  if (!changed.length) return { kind: 'no-entry' };
  const open = changed.filter((f) => {
    const text = git(repo, ['show', `${commit}:${f}`]) ?? '';
    return !isClosed(text) || (pr !== undefined && !entryPrs(text).includes(pr));
  });
  return open.length ? { kind: 'open', entries: open } : { kind: 'closed' };
}

/** The journal entries (their file names) a branch adds or changes since it forked from its base, as of `ref`. */
export function branchEntries(repo: string, base: string, ref: string): string[] {
  const fork = forkPoint(repo, base, ref);
  if (!fork) return [];
  return (changedEntries(repo, fork, ref) ?? []).map((f) => f.slice(JOURNAL.length + 1));
}

/** The repository's shared git directory, which every worktree of it names alike; null outside git. */
export function commonDir(repo: string): string | null {
  const d = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir'])?.trim();
  return d || null;
}

/**
 * The command that compares a rebased branch's commits with its old ones:
 * the old commits since their fork point, against the new commits since the
 * base they now sit on. Null when git cannot work it out.
 */
export function rangeDiff(repo: string, base: string, old: string, commit: string): string | null {
  const from = git(repo, ['merge-base', old, commit])?.trim();
  const onto = forkPoint(repo, base, commit);
  if (!from || !onto) return null;
  return `git range-diff ${from.slice(0, 12)}..${old.slice(0, 12)} ${onto.slice(0, 12)}..${commit.slice(0, 12)}`;
}

/** Each comparison made, since two commits never compare differently: the board asks at every build. */
const compared = new Map<string, string[]>();

/**
 * The files, journal entries aside, in which what a branch changes differs
 * between two of its commits: none when only its journal or its base moved,
 * as after a merge of the base or a clean rebase. Each is measured from what
 * the task built on at that commit (measuredFrom). The older change is put on
 * what the newer one stands on, as a rebase would, and the two results are
 * compared, so a change made in another place is another change. A file that
 * conflicts there was settled by hand, and differs. Null when git cannot say.
 */
export function changedSince(repo: string, old: { base: string; commit: string }, now: { base: string; commit: string }): string[] | null {
  const key = JSON.stringify([repo, old, now]);
  const known = compared.get(key);
  if (known) return known;
  const [from, onto] = [forkPoint(repo, old.base, old.commit), forkPoint(repo, now.base, now.commit)];
  if (!from || !onto) return null;
  const moved = from === onto ? null : tryMerge(repo, onto, old.commit, from);
  if (moved?.kind === 'unknown') return null;
  const differ = git(repo, ['diff', '-z', '--name-only', '--no-renames', '--no-ext-diff', moved?.tree ?? old.commit, now.commit, '--', '.', `:(exclude)${JOURNAL}`])
    ?.split('\0').filter(Boolean);
  if (!differ) return null;
  // Not every conflict leaves marks: a file one side edited and the other took away stays whole.
  const settled = moved?.kind === 'conflict' ? moved.files.filter((f) => !f.startsWith(`${JOURNAL}/`)) : [];
  const files = [...new Set([...differ, ...settled])].sort();
  if (compared.size > 500) compared.clear();
  compared.set(key, files);
  return files;
}

/** Where the author writes a PR body: next to its worktree, in pr-bodies/, so it is never committed. */
export function prBodyPath(worktree: string, branch: string): string {
  return join(dirname(worktree), 'pr-bodies', `${branch.replace(/[^\w.-]+/g, '-')}.md`);
}

/**
 * Whether the branch at `commit` has commits beyond its base: false when
 * `commit` is where it forked (nothing to push, so no PR). A branch Callboard
 * cannot place counts as having commits, so it takes the usual steps.
 */
export function hasCommits(repo: string, base: string, commit: string): boolean {
  const fork = forkPoint(repo, base, commit);
  const sha = git(repo, ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`])?.trim();
  return !fork || !sha || fork !== sha;
}

/** Whether the branch itself, where it is now, has commits beyond its base: some may not be submitted yet. False when there is no such branch. */
export function branchHasCommits(repo: string, base: string, branch: string): boolean {
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])?.trim();
  return !!tip && hasCommits(repo, base, tip);
}

/** Whether `a` is an ancestor of (or equal to) `b`. */
export function isAncestor(repo: string, a: string, b: string): boolean {
  return git(repo, ['merge-base', '--is-ancestor', a, b]) !== null;
}

/** The same, where a read that failed is no answer: null. A commit the repository does not have is in no other. */
export function isIn(repo: string, a: string, b: string): boolean | null {
  const { status } = gitStatus(repo, ['merge-base', '--is-ancestor', a, b]);
  if (status === 0 || status === 1) return status === 0;
  return gitStatus(repo, ['cat-file', '-e', a]).status === 1 && gitStatus(repo, ['cat-file', '-e', b]).status === 0 ? false : null;
}

/** Commits of a branch: those `head` has and `from` does not. */
export interface Series { from: string; head: string }

/**
 * Whether a branch has the change a commit made, as a clean rebase leaves it
 * (git patch-id, whitespace included: a string or an indent may be the whole
 * change), and did not have it before: more of its commits make the change
 * than did in any series of `before`. A change made once, taken back, and
 * made again is in the branch's history whether or not the last one is, so
 * that one commit makes it proves nothing. Null when git does not say.
 */
export function makesChange(repo: string, commit: string, now: Series, before: Series[]): boolean | null {
  // A commit git no longer has shows no change to look for.
  if (gitStatus(repo, ['cat-file', '-e', commit]).status === 1) return false;
  const ids = (...log: string[]): string[] | null => {
    // As bytes: read as UTF-8, two that are not would become the same mark, and two changes one.
    const patch = gitBytes(repo, ['log', '-p', '--no-merges', '--no-color', '--no-show-signature', '--no-ext-diff', '--no-textconv', '--format=commit %H', ...log]);
    const r = patch === null ? null : gitStatus(repo, ['patch-id', '--verbatim'], patch);
    return r?.status === 0 ? r.out.split('\n').filter(Boolean).map((l) => l.split(' ')[0]!) : null;
  };
  // Of the commit itself: a merge makes no change of its own here, and its parent's is not its.
  const want = ids('--no-walk', commit);
  if (!want?.length) return want && false;
  const times = (x: Series): number | null => ids(x.head, `^${x.from}`)?.filter((id) => id === want[0]).length ?? null;
  const has = times(now);
  if (!has) return has === null ? null : false;
  const had = before.map(times);
  return had.includes(null) ? null : had.every((n) => n! < has);
}

/** What a git command wrote, as it wrote it, or null when it failed. */
function gitBytes(repo: string, args: string[]): Buffer | null {
  const r = spawnSync('git', args, { cwd: repo, env: exactGit(), maxBuffer: PATCH_BYTES, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 && !r.error ? r.stdout : null;
}

function gitStatus(repo: string, args: string[], input?: Buffer): { status: number | null; out: string } {
  const r = spawnSync('git', args, { cwd: repo, env: exactGit(), encoding: 'utf8', maxBuffer: PATCH_BYTES, ...(input === undefined ? {} : { input }), stdio: ['pipe', 'pipe', 'ignore'] });
  return { status: r.status, out: r.stdout ?? '' };
}
