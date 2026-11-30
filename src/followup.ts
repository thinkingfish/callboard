// What the engine reads from git to decide an author's next step after
// convergence: whether the branch's journal entry is closed, how a reviewer
// compares a rebased branch with its old head, and where a PR body goes.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { forkPoint } from './privacy.ts';

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

const JOURNAL = 'docs/journal';
/** Statuses that close an entry (engineering-journal). */
const CLOSED = new Set(['shipped', 'no-go', 'abandoned', 'superseded']);

export type JournalState =
  | { kind: 'none' }
  | { kind: 'no-entry' }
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

/**
 * The journal entries the branch adds or changes, as of `commit`: none when
 * the repository keeps no journal, no-entry when the branch changes none,
 * and open with the ones whose status does not close them.
 */
export function journalState(repo: string, base: string, commit: string): JournalState {
  if (git(repo, ['cat-file', '-e', `${commit}:${JOURNAL}`]) === null) return { kind: 'none' };
  const fork = forkPoint(repo, base, commit);
  if (!fork) return { kind: 'no-entry' };
  const changed = (git(repo, ['diff', '--name-only', '--diff-filter=AMR', fork, commit, '--', JOURNAL]) ?? '')
    .split('\n').filter((f) => f.endsWith('.md') && f !== `${JOURNAL}/README.md`);
  if (!changed.length) return { kind: 'no-entry' };
  const open = changed.filter((f) => !CLOSED.has(entryStatus(git(repo, ['show', `${commit}:${f}`]) ?? '') ?? ''));
  return open.length ? { kind: 'open', entries: open } : { kind: 'closed' };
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

/** Where the author writes a PR body: next to its worktree, in pr-bodies/, so it is never committed. */
export function prBodyPath(worktree: string, branch: string): string {
  return join(dirname(worktree), 'pr-bodies', `${branch.replace(/[^\w.-]+/g, '-')}.md`);
}

/** Whether `a` is an ancestor of (or equal to) `b`. */
export function isAncestor(repo: string, a: string, b: string): boolean {
  return git(repo, ['merge-base', '--is-ancestor', a, b]) !== null;
}
