// A converged review carried over to one more commit, which Callboard checks
// itself in place of a reviewer: the close of the branch's journal entries
// once its PR has a number, or, on a docs task, the exact edits of notes the
// editor left in the converged round
// (docs/journal/2026-12-29-docs-convergence.md), or the rebase of a task of a
// stack onto what it is to stand on now, its own changes the same
// (docs/journal/2026-12-30-stacked-work.md).
// Git gives the facts here, and src/core/carry.ts judges the text. Anything
// not recognized, and any failure to read it, refuses the commit, which is
// then reviewed as any other.
import { exactGit, execFileSync } from './spawn.ts';
import { type DB } from './db.ts';
import { closeProblem, type Note, notesProblem, readNotes } from './core/carry.ts';
import type { CarryKind, Convergence } from './core/predict.ts';
import { classify } from './core/textonly.ts';
import { templateOfTask } from './docs.ts';
import { changedEntries, entryPrs, isAncestor, isClosed, JOURNAL } from './followup.ts';
import { tryMerge } from './conflicts.ts';
import { forkPoint } from './privacy.ts';
import { cutOf, measuredFrom, moveOf } from './stackwork.ts';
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

/** Git's answer, byte for byte. It throws where git fails. It reads the commits a push sends (exactGit). */
const raw = (repo: string, ...args: string[]): Buffer =>
  execFileSync('git', args, { cwd: repo, env: exactGit(), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });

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
  const { repo } = task;
  const pr = q.pr(db, task.id);
  if (!pr || pr.state !== 'OPEN') return 'the task has no open PR to close the journal with';
  if (unapproved(db, pr)) return `the title and body of PR #${pr.number} are not approved yet`;
  if (on.carried.some((s) => s.carry?.kind === 'journal')) return `round ${on.round.n}'s convergence already carried over to one journal close`;
  const forks = [on.commit, o.commit].map((c) => forkPoint(repo, measuredFrom(db, task, c), c));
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

/** Bytes as file text is compared here: a round's text is UTF-8, a file's is read one character per byte. */
const bytes = (s: string) => Buffer.from(s, 'utf8').toString('latin1');

/** Why a commit is not some of the converged round's notes applied word for word, or null. */
function notesCommitProblem(task: TaskRow, on: Convergence, files: Changed[], notes: Note[]): string | null {
  if (on.carried.length) return `round ${on.round.n}'s convergence already carried over to one commit`;
  const named = new Set(notes.flatMap((n) => n.pairs.map((p) => p.file)));
  const mayChange = (path: string) => classify(path) === 'docs' && !path.startsWith(`${JOURNAL}/`);
  for (const f of files) {
    if (!mayChange(f.path)) return `${f.path} is ${f.path.startsWith(`${JOURNAL}/`) ? 'a journal entry' : 'not a documentation file'}`;
    if (!named.has(f.path)) return `no note of round ${on.round.n} names ${f.path}`;
    if (f.problem) return `${f.path} ${f.problem}`;
  }
  // Every file a note names, the ones the commit left alone too: a note is taken in all its files or in none.
  const before = new Map<string, string>();
  for (const line of raw(task.repo, 'ls-tree', '-r', '-z', '--full-tree', on.commit).toString('utf8').split('\0')) {
    const m = /^100(?:644|755) blob ([0-9a-f]+)\t(.*)$/s.exec(line);
    if (m && named.has(m[2]!) && mayChange(m[2]!)) before.set(m[2]!, blob(task.repo, m[1]!));
  }
  const after = new Map(before);
  for (const f of files) after.set(f.path, blob(task.repo, f.after));
  const exact = notes.map((n) => ({ name: n.name, pairs: n.pairs.map((p) => ({ file: p.file, before: bytes(p.before), after: bytes(p.after) })) }));
  return notesProblem(before, after, exact) && `its changes are not exactly notes of round ${on.round.n}, each in all its pairs`;
}

/** A task's own changes between two commits, as text that is the same when they are: each path's status and modes, with its added and removed lines, or its contents' names where it is not text. */
function ownChanges(repo: string, from: string, to: string): { paths: string[]; text: string; each: Map<string, string> } {
  const out = raw(repo, 'diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', '--ignore-submodules=none', from, to).toString('latin1').split('\0');
  const each = new Map<string, string>();
  for (let i = 0; i + 1 < out.length; i += 2) {
    const [was, is, before, after, status] = out[i]!.replace(/^:/, '').split(' ');
    const path = Buffer.from(out[i + 1]!, 'latin1').toString('utf8');
    const regular = [was!, is!].every((m) => m === '000000' || m.startsWith('100'));
    const diff = regular
      ? raw(repo, '--literal-pathspecs', 'diff', '--no-renames', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', from, to, '--', path).toString('latin1') : '';
    // After the first hunk's header, every line of the file itself starts with + or -.
    const hunks = diff.indexOf('\n@@ ');
    const isText = regular && (hunks >= 0 || !/^Binary files /m.test(diff));
    each.set(path, `${status} ${was} ${is} ${out[i + 1]}\n${isText ? diff.slice(hunks < 0 ? diff.length : hunks).split('\n').filter((l) => /^[-+\\]/.test(l)).join('\n') : `${before} ${after}`}\n`);
  }
  return { paths: [...each.keys()], text: [...each.values()].join(''), each };
}

/** Why a commit is not the converged one rebased, unchanged, onto what its task is to stand on, or its files. */
function rebased(db: DB, task: TaskRow, on: Convergence, o: Offered): { why: string } | { files: string[] } {
  const { repo } = task;
  const short = (c: string) => c.slice(0, 10);
  if (o.plan) return { why: 'it is a plan' };
  if (o.note.trim()) return { why: 'its --note asks for one' };
  if (o.rebaseOf && o.rebaseOf !== on.commit) return { why: `it rebases ${short(o.rebaseOf)}, not ${short(on.commit)}, where the convergence stands` };
  if (raw(repo, 'rev-parse', '--verify', `refs/heads/${task.branch}^{commit}`).toString('utf8').trim() !== o.commit) return { why: `it is not the tip of ${task.branch}` };
  const { target } = moveOf(db, task.id)!;
  const [was, now] = [cutOf(db, task, on.commit), cutOf(db, task, o.commit)];
  if (now !== target) return { why: `it does not stand on ${short(target)}, which it was to be rebased onto` };
  if (!was) return { why: 'git could not say where its own commits started before' };
  const commits = (from: string, to: string) => raw(repo, 'log', '--reverse', '--format=%P%x00', `${from}..${to}`).toString('latin1');
  if ([commits(was, on.commit), commits(now, o.commit)].some((l) => /[0-9a-f] [0-9a-f]/.test(l))) return { why: 'its commits hold a merge' };
  const m = tryMerge(repo, now, on.commit, was);
  if (m.kind === 'conflict') return { why: `the rebase conflicts in ${m.files.join(', ')}` };
  if (m.kind === 'unknown') return { why: 'git could not say what the rebase alone gives' };
  if (raw(repo, 'rev-parse', `${o.commit}^{tree}`).toString('utf8').trim() !== m.tree) return { why: 'its files are not what the rebase alone gives' };
  const [before, after] = [ownChanges(repo, was, on.commit), ownChanges(repo, now, o.commit)];
  if (before.text !== after.text) return { why: 'its own changes are not the same, since what is below changed the same lines or files' };
  const messages = (from: string, to: string) => raw(repo, 'log', '--reverse', '--format=%an <%ae>%n%B%x00', `${from}..${to}`).toString('latin1');
  if (messages(was, on.commit) !== messages(now, o.commit)) return { why: 'its commit messages are not the same' };
  return { files: after.paths };
}

const differs = new Map<string, string[]>();

/**
 * The files whose change by the task itself is not the same in two of its
 * commits, wherever each stands. null when git cannot say. Two commits give
 * one answer always, so it is kept: attention asks at each reading.
 */
export function ownFilesChanged(db: DB, task: TaskRow, then: string, now: string): string[] | null {
  const [was, is] = [cutOf(db, task, then), cutOf(db, task, now)];
  if (!was || !is) return null;
  const key = [task.repo, was, then, is, now].join(' ');
  let files = differs.get(key);
  if (!files) {
    try {
      const [a, b] = [ownChanges(task.repo, was, then).each, ownChanges(task.repo, is, now).each];
      files = [...new Set([...a.keys(), ...b.keys()])].filter((p) => a.get(p) !== b.get(p)).sort();
    } catch {
      return null;
    }
    differs.set(key, files);
  }
  return files;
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
    if (moveOf(db, task.id) && (o.rebaseOf || !isAncestor(task.repo, on.commit, o.commit))) {
      tell = true;
      const r = rebased(db, task, on, o);
      return 'why' in r ? { carry: null, why: r.why, tell } : { carry: 'rebase', round: on.round.n, from: on.commit, files: r.files };
    }
    const files = changes(task.repo, on.commit, o.commit);
    if (!files.length) return { carry: null, why: 'it changes no file', tell };
    const close = files.every((f) => f.path.startsWith(`${JOURNAL}/`));
    const notes = !close && templateOfTask(db, task)?.docs ? readNotes(on.round.body) : [];
    if (!close && !notes.length) return { carry: null, why: 'it changes files outside the journal', tell };
    tell = true;
    const why = commitProblem(task, on, o, parentsOf(task.repo, o.commit)) ?? (close ? journalProblem(db, task, on, o, files) : notesCommitProblem(task, on, files, notes));
    return why ? { carry: null, why, tell } : { carry: close ? 'journal' : 'notes', round: on.round.n, from: on.commit, files: files.map((f) => f.path) };
  } catch (e) {
    return { carry: null, why: `Callboard could not read it from git (${(e as Error).message.split('\n')[0]})`, tell };
  }
}
