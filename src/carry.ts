// A converged review carried over to one more commit, which Callboard checks
// itself in place of a reviewer: the close of the branch's journal entries
// once its PR has a number (docs/journal/2026-12-29-docs-convergence.md).
// Git gives the facts here, and src/core/carry.ts judges the text. Anything
// not recognized, and any failure to read it, refuses the commit, which is
// then reviewed as any other.
import { execFileSync } from './spawn.ts';
import { type DB } from './db.ts';
import { closeProblem } from './core/carry.ts';
import type { CarryKind, Convergence } from './core/predict.ts';
import { changedEntries, entryPrs, isClosed, JOURNAL } from './followup.ts';
import { forkPoint } from './privacy.ts';
import { unapproved } from './prwatch.ts';
import { q, type TaskRow } from './store.ts';

/** What a submission asks for: anything beyond its commit asks a reviewer something. */
export interface Offered {
  commit: string;
  plan: boolean;
  rebaseOf: string | null;
  note: string;
}

export type CarryResult =
  | { carry: CarryKind; round: number; from: string; files: string[] }
  /** tell: the commit looks like one meant to carry over, so the log says why it does not. */
  | { carry: null; why: string; tell: boolean };

/** Git's answer, byte for byte. It throws where git fails. Replacement refs are off: what is pushed is the commit itself. */
const raw = (repo: string, ...args: string[]): Buffer =>
  execFileSync('git', ['--no-replace-objects', ...args], { cwd: repo, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

/** A commit's parents as the commit names them, whatever grafts say. */
function parentsOf(repo: string, commit: string): string[] {
  const head = raw(repo, 'cat-file', 'commit', commit).toString('latin1').split('\n\n', 1)[0]!;
  return head.split('\n').filter((l) => l.startsWith('parent ')).map((l) => l.slice(7));
}

interface Changed { path: string; before: string; after: string; problem: string | null }

/** Each path that differs between two commits, with its two blobs, and why it is not a plain edit of a regular file, if so. */
function changes(repo: string, from: string, to: string): Changed[] {
  const out = raw(repo, 'diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', from, to).toString('utf8').split('\0');
  const list: Changed[] = [];
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [was, is, before, after, status] = out[i]!.replace(/^:/, '').split(' ');
    const path = out[i + 1]!;
    const problem = path.includes('\uFFFD') ? 'has a name Callboard cannot read'
      : status !== 'M' ? `is ${status === 'A' ? 'added' : status === 'D' ? 'deleted' : 'changed in type'}`
      : was !== is ? 'changes its mode'
      : was !== '100644' && was !== '100755' ? 'is not a regular file' : null;
    list.push({ path, before: before!, after: after!, problem });
  }
  return list;
}

const blob = (repo: string, id: string) => raw(repo, 'cat-file', 'blob', id).toString('latin1');

/** What a carried commit of either kind must be: the branch's tip, one commit after the one that stands, with nothing asked of a reviewer. */
function commitProblem(task: TaskRow, on: Convergence, o: Offered, parents: string[]): string | null {
  if (o.plan) return 'it is a plan';
  if (o.rebaseOf) return 'it is a rebase';
  if (o.note.trim()) return 'its --note asks for one';
  if (parents.length !== 1) return parents.length ? 'it is a merge' : 'it has no parent';
  if (parents[0] !== on.commit) return `its parent is ${parents[0]!.slice(0, 10)}, not ${on.commit.slice(0, 10)}, where the convergence stands`;
  if (raw(task.repo, 'rev-parse', '--verify', `refs/heads/${task.branch}^{commit}`).toString('utf8').trim() !== o.commit) return `it is not the tip of ${task.branch}`;
  return null;
}

/** Why a commit is not the close of the branch's journal entries, or null. */
function journalProblem(db: DB, task: TaskRow, on: Convergence, o: Offered, files: Changed[]): string | null {
  const { repo, base } = task;
  const pr = q.pr(db, task.id);
  if (!pr || pr.state !== 'OPEN') return 'the task has no open PR to close the journal with';
  if (unapproved(db, pr)) return `the title and body of PR #${pr.number} are not approved yet`;
  if (on.carried.some((s) => s.carry?.kind === 'journal')) return `round ${on.round.n}'s convergence already carried over to one journal close`;
  const forks = [on.commit, o.commit].map((c) => forkPoint(repo, base, c));
  const [mine, now] = [on.commit, o.commit].map((c, i) => (forks[i] ? changedEntries(repo, forks[i]!, c) : null));
  if (!mine || !now) return 'git could not say which entries the branch changed';
  for (const f of files) {
    if (f.problem) return `${f.path} ${f.problem}`;
    if (!mine.includes(f.path)) return `${f.path} is not an entry the branch had changed before`;
    const why = closeProblem(blob(repo, f.before), blob(repo, f.after), pr.number);
    if (why) return `${f.path} ${why}`;
  }
  if (mine.join('\0') !== now.join('\0')) return 'the entries the branch changes are not the ones it changed before';
  for (const path of now) {
    const text = raw(repo, 'cat-file', 'blob', `${o.commit}:${path}`).toString('utf8');
    if (!isClosed(text) || !entryPrs(text).includes(pr.number)) return `${path} is not closed with PR #${pr.number}`;
  }
  return null;
}

/**
 * Whether a commit submitted after a convergence keeps it. `on` is where the
 * convergence stood before the submission: null while the review has not
 * converged, or a docs check holds it. Never throws: what cannot be read is
 * refused.
 */
export function checkCarry(db: DB, task: TaskRow, on: Convergence | null, o: Offered): CarryResult {
  if (!on || o.commit === on.commit) return { carry: null, why: 'the review had not converged before it', tell: false };
  let tell = false;
  try {
    const files = changes(task.repo, on.commit, o.commit);
    if (!files.length) return { carry: null, why: 'it changes no file', tell };
    tell = files.every((f) => f.path.startsWith(`${JOURNAL}/`));
    if (!tell) return { carry: null, why: 'it changes files outside the journal', tell };
    const why = commitProblem(task, on, o, parentsOf(task.repo, o.commit)) ?? journalProblem(db, task, on, o, files);
    return why ? { carry: null, why, tell } : { carry: 'journal', round: on.round.n, from: on.commit, files: files.map((f) => f.path) };
  } catch (e) {
    return { carry: null, why: `Callboard could not read it from git (${(e as Error).message.split('\n')[0]})`, tell };
  }
}
