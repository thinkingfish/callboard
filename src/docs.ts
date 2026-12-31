// Docs tasks: the repositories a task tracks and each session's read-only
// worktree of them, the readers it is written for, and the checks Callboard
// runs on its work: the tracked worktrees stay untouched ([docs-scope]),
// code changes only in comments, so nothing the software does changes
// ([behavior-change]), and each round used the
// skills its role always uses ([skills]). Results are cached in docs_checks.
import { execFileSync, spawnSync } from './spawn.ts';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type DB, logEvent, now } from './db.ts';
import { type ParticipantRow, type TaskRow, all, one, q, run, submissionRefs } from './store.ts';
import { ensureExclude, repoRoot, roleLabel, templateOrNull, type Role, type Template } from './launch.ts';
import { keepsJournal } from './followup.ts';
import { forkPoint as baseForkPoint } from './privacy.ts';
import { measuredFrom } from './stackwork.ts';
import { prefsForTask } from './prefs.ts';
import { findCodexRollout } from './adapters/harness.ts';
import { ALWAYS, codexSkillUses, describeWhen, parseDeclared, resolveSkills, sameSkill, short, type DocsCtx, type Skill } from './core/docs.ts';
import { classify, codeHunks, commentsChanged, isScript, parseHunks, sameCode, syntaxFor } from './core/textonly.ts';
import { currentExchangeStart, settleCarries, type DocsBlock, type SubmissionRef } from './core/predict.ts';
import type { Round } from './core/thread.ts';
import { copiesArgs } from './copies.ts';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim();
}

function gitOr(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

export interface TrackedRow {
  task_id: string;
  repo: string;
  rev: string | null;
  paths: string;
  pinned: string | null;
  pinned_at: string | null;
}

export interface TrackedWorktreeRow {
  participant_id: string;
  repo: string;
  path: string;
  rev: string;
  created: number;
}

export const trackedOf = (db: DB, taskId: string) => all<TrackedRow>(db, 'SELECT * FROM tracked WHERE task_id = ? ORDER BY rowid', taskId);
export const readersOf = (db: DB, taskId: string) => all<{ text: string }>(db, 'SELECT text FROM readers WHERE task_id = ? ORDER BY n', taskId).map((r) => r.text);
const pathsOf = (r: TrackedRow) => r.paths.split(',').filter(Boolean);

/** The template a task was planned or added with, or null. */
export function templateOfTask(db: DB, task: TaskRow): Template | null {
  return task.template ? templateOrNull(db, task.template) : null;
}

/** A docs task: one planned (or added) with a template that has docs set. */
export function isDocsTask(db: DB, task: TaskRow): boolean {
  return !!templateOfTask(db, task)?.docs;
}

/** The name the developer sees for a participant's role on its task. */
export function labelOf(db: DB, task: TaskRow, role: Role): string {
  return roleLabel(templateOfTask(db, task), role);
}

/** Records the repositories a task tracks; called once, when the task is added. */
export function addTracked(db: DB, taskId: string, specs: { repo: string; rev: string | null; paths: string[] }[]): void {
  for (const s of specs) {
    run(db, 'INSERT OR REPLACE INTO tracked (task_id, repo, rev, paths) VALUES (?, ?, ?, ?)', taskId, s.repo, s.rev, s.paths.join(','));
  }
}

export function setReaders(db: DB, taskId: string, readers: string[]): void {
  run(db, 'DELETE FROM readers WHERE task_id = ?', taskId);
  readers.forEach((r, i) => run(db, 'INSERT INTO readers (task_id, n, text) VALUES (?, ?, ?)', taskId, i + 1, r));
}

/**
 * The branch a repository's work lands on: origin's HEAD when the remote
 * names one, else main or master, else whatever the primary checkout has.
 * Callboard never fetches; the local branch is the tip it pins.
 */
export function defaultBranch(repo: string): string {
  const remote = gitOr(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (remote) {
    const name = remote.replace(/^origin\//, '');
    if (gitOr(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])) return name;
    return remote;
  }
  for (const b of ['main', 'master']) if (gitOr(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) return b;
  return gitOr(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']) ?? 'HEAD';
}

/** Pins each tracked repository not yet pinned: the named revision, or its default branch's tip. */
export function pinTracked(db: DB, task: TaskRow): void {
  for (const t of trackedOf(db, task.id)) {
    if (t.pinned) continue;
    const ref = t.rev ?? defaultBranch(t.repo);
    const sha = gitOr(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
    if (!sha) throw new Error(`tracked repository ${t.repo} has no revision ${ref}; add the task again with --track ${t.repo}@<rev>`);
    run(db, 'UPDATE tracked SET pinned = ?, pinned_at = ? WHERE task_id = ? AND repo = ?', sha, now(), task.id, t.repo);
    logEvent(db, 'tracked-pinned', `${basename(t.repo)} pinned at ${short(sha)} (${t.rev ? t.rev : `${ref}, its default branch`})`, { task: task.id });
  }
}

/** Why the task cannot start yet, or null: a docs task needs its readers and their goals. */
export function missingReaders(db: DB, task: TaskRow): string | null {
  if (!isDocsTask(db, task) || readersOf(db, task.id).length) return null;
  return `${task.id} is a docs task and names no readers. Say who it is for and what they want to do, then start it again: ` +
    `callboard docs readers ${task.id} --reader "<reader and goal, such as: a new user who wants to run a first review exchange>"`;
}

function trackedPath(task: TaskRow, p: ParticipantRow, repo: string): string {
  return join(repoRoot(repo), '.callboard-worktrees', `track-${task.id.replaceAll('.', '-')}-${p.role}`);
}

/**
 * Gives the session a detached worktree of each tracked repository at its
 * pinned commit, creating it when missing. An existing path is used only
 * when it is a worktree of that repository at that commit.
 */
export function prepareTracked(db: DB, task: TaskRow, p: ParticipantRow): void {
  pinTracked(db, task);
  for (const t of trackedOf(db, task.id)) {
    const path = trackedPath(task, p, t.repo);
    const prior = one<TrackedWorktreeRow>(db, 'SELECT * FROM tracked_worktrees WHERE participant_id = ? AND repo = ?', p.id, t.repo);
    if (existsSync(path)) {
      const head = gitOr(path, ['rev-parse', 'HEAD']);
      const common = gitOr(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      const mine = gitOr(t.repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      if (!common || !mine || realpathSync(common) !== realpathSync(mine)) throw new Error(`${path} exists and is not a worktree of ${t.repo}; move it away, then start again`);
      if (head !== t.pinned) throw new Error(`${path} is at ${head ? short(head) : 'no commit'}, not the pinned ${short(t.pinned!)}; remove it (git -C ${t.repo} worktree remove ${path}), then start again`);
      run(db, 'INSERT OR REPLACE INTO tracked_worktrees (participant_id, repo, path, rev, created) VALUES (?, ?, ?, ?, ?)', p.id, t.repo, path, t.pinned!, prior?.created ?? 0);
      continue;
    }
    ensureExclude(repoRoot(t.repo));
    git(t.repo, ['worktree', 'add', '--detach', path, t.pinned!]);
    run(db, 'INSERT OR REPLACE INTO tracked_worktrees (participant_id, repo, path, rev, created) VALUES (?, ?, ?, ?, 1)', p.id, t.repo, path, t.pinned!);
  }
}

export const trackedWorktreesOf = (db: DB, taskId: string) => all<TrackedWorktreeRow & { role: Role }>(db,
  'SELECT w.*, p.role FROM tracked_worktrees w JOIN participants p ON p.id = w.participant_id WHERE p.task_id = ? ORDER BY p.role, w.repo', taskId);

/** What a briefing says about a docs task, or null for a task that is neither a docs task nor tracks anything. */
export function docsCtx(db: DB, task: TaskRow): DocsCtx | null {
  const t = templateOfTask(db, task);
  const tracked = trackedOf(db, task.id);
  if (!t?.docs && !t?.charter && !t?.skills && !t?.labels && !tracked.length) return null;
  const prefs = prefsForTask(db, task);
  const worktrees = trackedWorktreesOf(db, task.id);
  const skills: DocsCtx['skills'] = {};
  // A repository without an engineering journal gets no journal skill to read about.
  const journal = keepsJournal(task.repo, task.base, task.branch);
  for (const [role, entries] of Object.entries(t?.skills ?? {}) as [Role, NonNullable<Template['skills']>[Role]][]) {
    skills[role] = resolveSkills((entries ?? []).filter((e) => journal || e.work !== 'journal'), prefs);
  }
  return {
    labels: t?.labels ?? {},
    charter: t?.charter ?? '',
    readers: readersOf(db, task.id),
    tracked: tracked.map((r) => ({
      name: basename(r.repo), repo: r.repo, rev: r.pinned ?? r.rev ?? '(pinned when planned)', paths: pathsOf(r),
      worktrees: Object.fromEntries(worktrees.filter((w) => w.repo === r.repo).map((w) => [w.role, w.path])),
    })),
    skills,
    textOnly: !!t?.docs,
  };
}

/** The lines plan show adds for a docs task or a task that tracks repositories. */
export function docsPreview(db: DB, task: TaskRow, p: ParticipantRow): string[] {
  const d = docsCtx(db, task);
  if (!d) return [];
  const lines: string[] = [];
  if (d.textOnly) lines.push(`  readers          ${d.readers.length ? d.readers.join('; ') : `NONE: it cannot start until you add them with callboard docs readers ${task.id} --reader "<reader and goal>"`}`);
  for (const t of d.tracked) {
    const at = t.rev.length >= 40 ? `@${short(t.rev)}` : ` (${t.rev})`;
    lines.push(`  tracked          ${t.name}${at} read-only at ${t.worktrees[p.role] ?? trackedPath(task, p, t.repo)}${t.paths.length ? `; paths ${t.paths.join(', ')}` : ''}`);
  }
  for (const s of d.skills[p.role] ?? []) lines.push(`  skill            ${s.skill}: ${describeWhen(s)}`);
  return lines;
}

// ---------------------------------------------------------------- checks

export interface CheckRow {
  task_id: string;
  kind: 'behavior-change' | 'scope' | 'skills' | 'comments';
  subject: string;
  ok: number;
  detail: string;
  at: string;
  /** A failed behavior-change check's files, as JSON: what attention lists, and what an acceptance covers. */
  problems?: string | null;
}

/** One file a failed behavior-change check lists: its path, and the lines attention shows for it. */
interface Problem { path: string; text: string }

const cached = (db: DB, taskId: string, kind: string, subject: string) =>
  one<CheckRow>(db, 'SELECT * FROM docs_checks WHERE task_id = ? AND kind = ? AND subject = ?', taskId, kind, subject);

function store(db: DB, taskId: string, kind: string, subject: string, ok: boolean, detail: string, problems: Problem[] | null = null): CheckRow {
  const prev = cached(db, taskId, kind, subject);
  const at = now();
  const json = problems ? JSON.stringify(problems) : null;
  run(db, 'INSERT OR REPLACE INTO docs_checks (task_id, kind, subject, ok, detail, at, problems) VALUES (?, ?, ?, ?, ?, ?, ?)', taskId, kind, subject, ok ? 1 : 0, detail, at, json);
  if (kind !== 'comments' && (!prev || prev.ok !== (ok ? 1 : 0))) logEvent(db, `docs-${kind}`, `${subject}: ${ok ? 'passed' : `failed: ${detail.split('\n')[0]}`}`, { task: taskId });
  return { task_id: taskId, kind: kind as CheckRow['kind'], subject, ok: ok ? 1 : 0, detail, at, problems: json };
}

/** A failed behavior-change check stored before its files were (problems NULL): its detail may be cut off. */
const unlisted = (row: CheckRow) => row.kind === 'behavior-change' && !row.ok && row.problems == null;

/** Whether the developer decided this behavior-change check: its stored result is then the record of what they saw. */
const decided = (db: DB, row: CheckRow) =>
  !!one(db, "SELECT 1 FROM docs_decisions WHERE task_id = ? AND kind = 'behavior-change' AND subject = ?", row.task_id, row.subject);

/** Every reason the check gives for a file, in full: what follows "<path>: " on a file's line of a stored detail. Unchanged since 16dd6a8. */
const REASON = /^(?:changes code, not only comments|changes code: its transpiled output(?: \(compared by the comment lexer: transpiling failed\))? differs|not documentation, and not a source file whose comments Callboard can read|deleted, and it is not documentation|renamed from .+, which changes how code finds it|a new source file with code in it|a deleted source file that had code in it)$/;

/**
 * The files a decided check stored before files were names in its detail,
 * where they can be told for certain. A file's line is "<path>: <reason>";
 * a path may itself hold ": " and words of a reason, so a line counts only
 * when exactly one split of it leaves a whole reason, and its path is one
 * git says the commit changes. A path with a line break would split a line
 * in two, so a commit that changes one, as a file or the source of a
 * rename (which its reason names), yields none; so does a commit that is
 * gone. A file that cannot be told stays open: you are asked again.
 */
function namedIn(db: DB, row: CheckRow): Problem[] {
  const task = q.task(db, row.task_id);
  if (!task || gitOr(task.repo, ['cat-file', '-e', `${row.subject}^{commit}`]) === null) return [];
  const fork = forkPoint(db, task, row.subject);
  let diff: Change[];
  try {
    diff = fork ? changes(task.repo, fork, row.subject) : [];
  } catch {
    return [];
  }
  // A rename's source is printed in its reason too, so its line breaks count as the destination's do.
  if (diff.some((c) => c.path.includes('\n') || c.old.includes('\n'))) return [];
  const changed = new Set(diff.map((c) => c.path));
  const out: Problem[] = [];
  for (const line of row.detail.split('\n')) {
    if (/^\s/.test(line)) continue;
    const paths: string[] = [];
    for (let i = line.indexOf(': '); i > 0; i = line.indexOf(': ', i + 1)) if (REASON.test(line.slice(i + 2))) paths.push(line.slice(0, i));
    if (paths.length === 1 && changed.has(paths[0]!)) out.push({ path: paths[0]!, text: line });
  }
  return out;
}

/**
 * The files a failed behavior-change check lists, or null when they cannot
 * be known.
 *
 * A row stored before files were, which you decided, keeps the files its
 * stored detail names, and only those: that detail is what you saw, and
 * checking the commit again now (with another classifier, say, once
 * TypeScript is installed or removed) could list files you never decided.
 * Files past a cut-off in that detail, or that cannot be told for certain
 * (namedIn), are left out, so a later change to one is listed again
 * rather than covered.
 *
 * A row stored before files were that nobody decided is checked again
 * from its commit (checkTextOnly), which lists every file; when the commit
 * is gone, its files are unknown.
 */
function problemsOf(db: DB, row: CheckRow): Problem[] | null {
  let r = row;
  if (unlisted(r)) {
    if (decided(db, r)) return namedIn(db, r);
    const task = q.task(db, r.task_id);
    if (task) r = checkTextOnly(db, task, r.subject);
  }
  if (r.problems == null) return r.ok ? [] : null;
  try {
    return JSON.parse(r.problems) as Problem[];
  } catch {
    return null;
  }
}

/** The files the developer accepted behavior changes in, on any commit of the task: later commits may change them. */
function acceptedFiles(db: DB, taskId: string): { files: Set<string>; last: Decision | null } {
  const rows = all<CheckRow & { note: string | null; decided_at: string }>(db, `SELECT c.*, d.note, d.at AS decided_at FROM docs_decisions d
    JOIN docs_checks c ON c.task_id = d.task_id AND c.kind = d.kind AND c.subject = d.subject
    WHERE d.task_id = ? AND d.kind = 'behavior-change' AND d.decision = 'accept' AND c.ok = 0 ORDER BY d.at`, taskId);
  // An acceptance whose files cannot be known covers none: you are asked again.
  const files = new Set(rows.flatMap((r) => (problemsOf(db, r) ?? []).map((p) => p.path)));
  const l = rows.at(-1);
  return { files, last: l ? { decision: 'accept', note: l.note, at: l.decided_at } : null };
}

/** The files of a failed behavior-change check that no acceptance on the task covers; null when its files cannot be known. */
function uncovered(db: DB, row: CheckRow): { all: Problem[]; open: Problem[] } | null {
  const all = problemsOf(db, row);
  if (!all) return null;
  const { files } = acceptedFiles(db, row.task_id);
  return { all, open: all.filter((p) => !files.has(p.path)) };
}

/**
 * What attention shows of a failed check: for a behavior-change check that
 * an earlier acceptance partly covers, only the files it does not, and how
 * many it leaves out.
 */
function openDetail(db: DB, row: CheckRow): string {
  if (row.kind !== 'behavior-change' || row.ok) return row.detail;
  const u = uncovered(db, row);
  if (!u) return row.detail;
  const { all, open } = u;
  if (!open.length || open.length === all.length) return row.detail;
  let detail = open.map((p) => p.text).join('\n');
  if (detail.length > DETAIL_LIMIT) detail = `${detail.slice(0, DETAIL_LIMIT)}\n  …`;
  const left = all.length - open.length;
  return `${detail}\n(${left} more file${left === 1 ? '' : 's'} you accepted earlier left out)`;
}

type Decision = { decision: 'accept' | 'return'; note: string | null; at: string };

/**
 * The developer's decision on a failed check. An acceptance of behavior
 * changes carries forward: a behavior-change check the developer did not
 * decide is accepted when every file it lists is one the developer accepted
 * changes in on an earlier commit of the task, however those files changed
 * since. A file not in that set brings the item back, listing only the new
 * files (openDetail).
 */
export function decisionOf(db: DB, taskId: string, kind: string, subject: string): Decision | null {
  const own = one<Decision>(db, 'SELECT decision, note, at FROM docs_decisions WHERE task_id = ? AND kind = ? AND subject = ?', taskId, kind, subject);
  if (own || kind !== 'behavior-change') return own ?? null;
  const mine = cached(db, taskId, 'behavior-change', subject);
  if (!mine || mine.ok) return null;
  // Files that cannot be known, or none listed (the check could not run): only your own decision covers it.
  const u = uncovered(db, mine);
  return u && u.all.length && !u.open.length ? acceptedFiles(db, taskId).last : null;
}

/**
 * Checks, at a submission, that no session changed a tracked worktree: each
 * is still at its pinned commit, with nothing modified or untracked.
 */
export function checkScope(db: DB, task: TaskRow, subject: string): CheckRow | null {
  const wts = trackedWorktreesOf(db, task.id);
  if (!wts.length) return null;
  const problems: string[] = [];
  for (const w of wts) {
    if (!existsSync(w.path)) continue;
    const head = gitOr(w.path, ['rev-parse', 'HEAD']);
    const dirty = gitOr(w.path, ['status', '--porcelain', '--untracked-files=all']) ?? '';
    const what: string[] = [];
    if (head !== w.rev) {
      const n = head ? gitOr(w.path, ['rev-list', '--count', `${w.rev}..${head}`]) : null;
      what.push(head ? `HEAD is ${short(head)}, not the pinned ${short(w.rev)}${n && n !== '0' ? ` (${n} commit${n === '1' ? '' : 's'} on top)` : ''}` : 'it has no HEAD');
    }
    if (dirty) {
      const lines = dirty.split('\n');
      what.push(`${lines.length} changed or untracked path${lines.length === 1 ? '' : 's'}: ${lines.slice(0, 5).map((l) => l.slice(3)).join(', ')}${lines.length > 5 ? ', …' : ''}`);
    }
    if (what.length) problems.push(`${basename(w.repo)} worktree of the ${labelOf(db, task, w.role)} at ${w.path}: ${what.join('; ')}`);
  }
  return store(db, task.id, 'scope', subject, problems.length === 0, problems.join('\n'));
}

const TRANSPILE = resolve(import.meta.dirname, 'transpile.ts');
const DETAIL_LIMIT = 4000;

/** Whether typescript can be loaded from the repository, as the transpile comparison needs. */
export function hasTypescript(root: string): boolean {
  return existsSync(join(root, 'node_modules', 'typescript', 'package.json'));
}

/**
 * Compares each TypeScript or JavaScript pair by transpiling both with
 * comments removed, using the typescript package of the target repository,
 * in a child process so its code never runs inside Callboard. Null when the
 * comparison could not run.
 */
export function transpileSame(root: string, files: { name: string; before: string; after: string }[]): boolean[] | null {
  if (!files.length) return [];
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', ...copiesArgs(), TRANSPILE, root], {
    input: JSON.stringify(files), encoding: 'utf8', timeout: 120_000, maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0) return null;
  try {
    const out = JSON.parse(r.stdout) as boolean[];
    return Array.isArray(out) && out.length === files.length ? out : null;
  } catch {
    return null;
  }
}

interface Change {
  status: string;
  path: string;
  old: string;
}

function changes(repo: string, from: string, to: string): Change[] {
  const raw = git(repo, ['diff', '--name-status', '-z', '-M', '--no-ext-diff', from, to]);
  const parts = raw.split('\0').filter((x) => x !== '');
  const out: Change[] = [];
  for (let i = 0; i < parts.length;) {
    const status = parts[i++]!;
    if (/^[RC]/.test(status)) {
      const old = parts[i++]!;
      const path = parts[i++]!;
      out.push({ status: status[0]!, path, old });
    } else {
      const path = parts[i++]!;
      out.push({ status: status[0]!, path, old: path });
    }
  }
  return out;
}

const show = (repo: string, rev: string, path: string) => gitOr(repo, ['show', `${rev}:${path}`]) ?? '';

/**
 * The commit a task's diff starts from: its merge base with the base branch,
 * or with origin's tip of it when that is newer, as where a task's branch
 * starts (src/launch.ts branchStart), so a stale local base adds nothing.
 */
export function forkPoint(db: DB, task: TaskRow, commit: string): string | null {
  return baseForkPoint(task.repo, measuredFrom(db, task, commit), commit);
}

/**
 * The behavior-change check of one commit, against the merge base with the
 * task's base: documentation passes; a source file passes when only its
 * comments changed; anything else fails, with its hunks. Cached by commit.
 * A target with no source file Callboard can read is not a code repository,
 * and passes.
 */
export function checkTextOnly(db: DB, task: TaskRow, commit: string): CheckRow {
  const prior = cached(db, task.id, 'behavior-change', commit);
  // A failure stored before its files were is checked again, while its commit is still there, to list them all;
  // one you decided stays as it is, the record of what you decided on (problemsOf).
  if (prior && !(unlisted(prior) && !decided(db, prior) && gitOr(task.repo, ['cat-file', '-e', `${commit}^{commit}`]) !== null)) return prior;
  const fork = forkPoint(db, task, commit);
  if (!fork) return store(db, task.id, 'behavior-change', commit, false, `cannot find where ${short(commit)} leaves ${task.base}; check it by hand`, []);
  const files = changes(task.repo, fork, commit);
  // A code repository before or after: removing the last source file must not switch the check off.
  const hasSource = (rev: string) => git(task.repo, ['ls-tree', '-r', '--name-only', '-z', rev]).split('\0').some((f) => f && classify(f) === 'source');
  const codeRepo = hasSource(commit) || hasSource(fork);
  let comments = false;
  // hunks: what attention shows, shortened.
  const problems: { path: string; why: string; hunks: string }[] = [];
  const scripts: { change: Change; before: string; after: string }[] = [];
  const root = repoRoot(task.repo);
  const ts = hasTypescript(root);
  const hunksOf = (c: Change, before: string, after: string) => {
    const diff = gitOr(task.repo, ['diff', '-U0', '--no-ext-diff', '-M', fork, commit, '--', ...(c.old !== c.path ? [c.old] : []), c.path]) ?? '';
    const s = syntaxFor(c.path)!;
    const shown = codeHunks(parseHunks(diff), before, after, s);
    const hunkLines = (h: (typeof shown)[number]) => [...h.oldLines.slice(0, 6).map((l) => `-${l}`), ...h.newLines.slice(0, 6).map((l) => `+${l}`)];
    return {
      hunks: shown.slice(0, 6).map((h) => [`  ${h.header}`, ...hunkLines(h).map((l) => `  ${l}`)].join('\n')).join('\n') +
        (shown.length > 6 ? `\n  … ${shown.length - 6} more hunk(s)` : ''),
    };
  };
  for (const c of files) {
    const cls = classify(c.path);
    const oldCls = classify(c.old);
    if (cls === 'docs' && (c.status !== 'R' || oldCls === 'docs')) continue;
    if (cls === 'docs' && c.status === 'D') continue;
    const s = syntaxFor(c.path);
    if (cls !== 'source' || !s) {
      if (c.status === 'D' && oldCls === 'docs') continue;
      problems.push({ path: c.path, why: c.status === 'D' ? 'deleted, and it is not documentation' : 'not documentation, and not a source file whose comments Callboard can read', hunks: '' });
      continue;
    }
    const before = c.status === 'A' ? '' : show(task.repo, fork, c.old);
    const after = c.status === 'D' ? '' : show(task.repo, commit, c.path);
    if (c.status === 'R' && c.old !== c.path) {
      problems.push({ path: c.path, why: `renamed from ${c.old}, which changes how code finds it`, hunks: '' });
      continue;
    }
    if (commentsChanged(before, after, s)) comments = true;
    if (ts && isScript(c.path) && c.status === 'M') {
      scripts.push({ change: c, before, after });
      continue;
    }
    if (!sameCode(before, after, s)) {
      const why = c.status === 'A' ? 'a new source file with code in it' : c.status === 'D' ? 'a deleted source file that had code in it' : 'changes code, not only comments';
      problems.push({ path: c.path, why, ...hunksOf(c, before, after) });
    }
  }
  if (scripts.length) {
    const same = transpileSame(root, scripts.map((x) => ({ name: x.change.path, before: x.before, after: x.after })));
    scripts.forEach((x, k) => {
      const s = syntaxFor(x.change.path)!;
      // The lexer stands in when the transpile could not run.
      const ok = same ? same[k] : sameCode(x.before, x.after, s);
      if (!ok) problems.push({ path: x.change.path, why: `changes code: its transpiled output${same ? '' : ' (compared by the comment lexer: transpiling failed)'} differs`, ...hunksOf(x.change, x.before, x.after) });
    });
  }
  store(db, task.id, 'comments', commit, comments, comments ? 'comments changed' : 'no comment changed');
  if (!codeRepo) return store(db, task.id, 'behavior-change', commit, true, `${task.repo} has no source file Callboard can read, so it is not a code repository and the check does not apply`);
  if (!problems.length) return store(db, task.id, 'behavior-change', commit, true, `${files.length} file(s): documentation and comments only${ts ? ' (scripts compared by transpiling)' : ''}`);
  const listed = problems.map((p) => ({ path: p.path, text: `${p.path}: ${p.why}${p.hunks ? `\n${p.hunks}` : ''}` }));
  let detail = listed.map((p) => p.text).join('\n');
  if (detail.length > DETAIL_LIMIT) detail = `${detail.slice(0, DETAIL_LIMIT)}\n  … (git -C ${task.repo} diff ${short(fork)} ${short(commit)})`;
  return store(db, task.id, 'behavior-change', commit, false, detail, listed);
}

/** Whether code comments changed in the commit's diff: computed with the behavior-change check. */
function commentsChangedAt(db: DB, task: TaskRow, commit: string): boolean {
  checkTextOnly(db, task, commit);
  return cached(db, task.id, 'comments', commit)?.ok === 1;
}

// ---------------------------------------------------------------- skills

/** Records a skill a session was seen to use: observed, by a Claude hook (PostToolUse) or a Codex rollout's MCP call; read, by a Codex rollout's command that read its SKILL.md. */
export function recordObservedSkill(db: DB, participantId: string, launchId: number | null, skill: string, source: string, at: string, how: 'observed' | 'read' = 'observed'): void {
  run(db, "INSERT OR IGNORE INTO skill_uses (participant_id, launch_id, skill, how, source, at) VALUES (?, ?, ?, ?, ?, ?)", participantId, launchId, skill, how, source, at);
}

/**
 * Reads what a Codex session's rollout records of the skills it used (Codex
 * writes each tool call as an item_completed event): the MCP calls of a
 * skills server, as observed, and the commands that read a SKILL.md, as read.
 */
export function syncCodexSkills(db: DB, p: ParticipantRow): void {
  if (p.harness !== 'codex') return;
  for (const l of all<{ id: number; harness_session: string | null }>(db, 'SELECT id, harness_session FROM launches WHERE participant_id = ? AND harness_session IS NOT NULL', p.id)) {
    const f = findCodexRollout(resolve(p.profile), l.harness_session!);
    if (!f) continue;
    let text: string;
    try {
      text = readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      for (const x of codexSkillUses(line)) recordObservedSkill(db, p.id, l.id, x.skill, x.source, x.at ?? now(), x.how);
    }
  }
}

interface Unit {
  subject: string;
  label: string;
  role: 'author' | 'reviewer';
  participant: ParticipantRow;
  at: string;
  text: string;
  commit: string;
}

function unitsOf(db: DB, task: TaskRow, rounds: Round[]): Unit[] {
  const parts = q.participantsOf(db, task.id);
  const author = parts.find((p) => p.role === 'author');
  const units: Unit[] = [];
  // A submission that carried a convergence over (src/carry.ts) is no writing to check: its text was reviewed before it.
  const ordinary = new Set(settleCarries(rounds, submissionRefs(db, task.id)).ordinary.map((s) => s.id));
  for (const s of all<{ id: number; commit_sha: string; note: string; by_participant: string | null; created_at: string }>(db,
    'SELECT id, commit_sha, note, by_participant, created_at FROM submissions WHERE task_id = ? ORDER BY id', task.id)) {
    if (!ordinary.has(s.id)) continue;
    const by = (s.by_participant && q.participant(db, s.by_participant)) || author;
    if (by) units.push({ subject: `S${s.id}`, label: `submission S${s.id}`, role: 'author', participant: by, at: s.created_at, text: s.note, commit: s.commit_sha });
  }
  for (const r of rounds) {
    if (r.role !== 'author' && r.role !== 'reviewer') continue;
    const p = parts.find((x) => x.role === r.role && x.agent_name === r.agent);
    if (!p) continue;
    const written = Date.parse(r.written);
    const at = Number.isFinite(written) ? new Date(written).toISOString() : (one<{ seen_at: string }>(db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', task.id, r.n)?.seen_at ?? now());
    units.push({ subject: `round:${r.n}`, label: `round ${r.n}`, role: r.role, participant: p, at, text: r.body, commit: r.commit });
  }
  return units;
}

/** The skills a role must show in every round of this task, given whether the round changed comments. */
function requiredSkills(db: DB, task: TaskRow, role: Role, comments: () => boolean): Skill[] {
  const t = templateOfTask(db, task);
  const entries = (t?.skills?.[role] ?? []).filter((e) => e.when === ALWAYS);
  if (!entries.length) return [];
  return resolveSkills(entries, prefsForTask(db, task)).filter((s) => s.onlyIf !== 'comments' || comments());
}

/** Evidence is final a few minutes after a round: a late hook or rollout line still counts until then. */
const SETTLE_MS = 5 * 60_000;

/**
 * The skills check of one round or submission: every always skill of its
 * role was observed in the session that wrote it, before it was written, or
 * declared in it. Passing results are cached; a failing one is checked
 * again until its evidence has settled.
 */
function checkSkillsOf(db: DB, task: TaskRow, u: Unit): CheckRow {
  const prior = cached(db, task.id, 'skills', u.subject);
  if (prior && (prior.ok || Date.parse(prior.at) - Date.parse(u.at) > SETTLE_MS)) return prior;
  const required = requiredSkills(db, task, u.role, () => commentsChangedAt(db, task, u.commit));
  const declared = parseDeclared(u.text) ?? [];
  for (const s of declared) run(db, "INSERT OR IGNORE INTO skill_uses (participant_id, launch_id, skill, how, source, at) VALUES (?, NULL, ?, 'declared', ?, ?)", u.participant.id, s, u.subject, u.at);
  if (!required.length) return store(db, task.id, 'skills', u.subject, true, 'no skill is required');
  syncCodexSkills(db, u.participant);
  const launch = one<{ id: number }>(db, 'SELECT id FROM launches WHERE participant_id = ? AND requested_at <= ? ORDER BY id DESC LIMIT 1', u.participant.id, u.at)
    ?? q.latestLaunch(db, u.participant.id);
  const until = Math.floor(Date.parse(u.at) / 1000) * 1000 + 999;
  const observed = launch
    ? [...new Set(all<{ skill: string; at: string }>(db, "SELECT skill, at FROM skill_uses WHERE participant_id = ? AND launch_id = ? AND how IN ('observed', 'read')", u.participant.id, launch.id)
      .filter((x) => Date.parse(x.at) <= until).map((x) => x.skill))]
    : [];
  const missing = required.filter((r) => !observed.some((o) => sameSkill(o, r.skill)) && !declared.some((d) => sameSkill(d, r.skill)));
  const label = labelOf(db, task, u.role);
  const seen = `observed: ${observed.length ? observed.join(', ') : 'none'}; declared: ${declared.length ? declared.join(', ') : 'none'}`;
  const detail = missing.length
    ? `${u.label} by ${u.participant.agent_name} (${label}) misses ${missing.map((m) => m.skill).join(', ')} (${seen})`
    : `${u.label} by ${u.participant.agent_name} (${label}): ${seen}`;
  return store(db, task.id, 'skills', u.subject, missing.length === 0, detail);
}

/** Every round's and submission's skills check, oldest first. */
export function skillChecks(db: DB, task: TaskRow, rounds: Round[]): { unit: Unit; check: CheckRow }[] {
  if (!Object.values(templateOfTask(db, task)?.skills ?? {}).some((l) => l?.some((e) => e.when === ALWAYS))) return [];
  return unitsOf(db, task, rounds).map((u) => ({ unit: u, check: checkSkillsOf(db, task, u) }));
}

// ---------------------------------------------------------------- what holds convergence

/**
 * The failed checks that stand between the editor's converged round and the
 * task converging: the behavior-change check of the converged commit, and the
 * skills check of every round and submission in this exchange, less those
 * the developer accepted. A block the developer sent back names the role it
 * went back to.
 */
export function docsBlocks(db: DB, task: TaskRow, rounds: Round[], submissions: SubmissionRef[]): DocsBlock[] {
  const t = templateOfTask(db, task);
  const last = rounds.at(-1);
  if (!t || !last || last.role !== 'reviewer' || last.verdict !== 'converged') return [];
  const blocks: DocsBlock[] = [];
  if (t.docs) {
    const c = checkTextOnly(db, task, last.commit);
    const d = decisionOf(db, task.id, 'behavior-change', last.commit);
    if (!c.ok && d?.decision !== 'accept') {
      blocks.push({ kind: 'behavior-change', subject: last.commit, reason: `commit ${short(last.commit)} changes behavior (code or configuration)`, detail: openDetail(db, c), returnTo: d ? 'author' : null, note: d?.note ?? null });
    }
  }
  const inExchange = currentUnits(rounds, submissions);
  for (const { unit, check } of skillChecks(db, task, rounds)) {
    if (check.ok || !inExchange.has(unit.subject)) continue;
    const d = decisionOf(db, task.id, 'skills', unit.subject);
    if (d?.decision === 'accept') continue;
    blocks.push({ kind: 'skills', subject: unit.subject, reason: check.detail, detail: check.detail, returnTo: d ? unit.role : null, note: d?.note ?? null });
  }
  return blocks;
}

/** The rounds and submissions of the exchange under way, as skills check subjects. */
function currentUnits(rounds: Round[], submissions: SubmissionRef[]): Set<string> {
  const start = currentExchangeStart(rounds, submissions);
  return new Set([...rounds.slice(start).map((r) => `round:${r.n}`), ...submissions.filter((s) => s.roundsBefore >= start).map((s) => `S${s.id}`)]);
}

/** Records what a converged docs task was checked against: each tracked repository's pinned commit. */
export function recordChecked(db: DB, task: TaskRow, round: number): void {
  // Every docs task's convergence, tracked repositories or not: the developer's read is keyed by it.
  if (isDocsTask(db, task)) run(db, 'INSERT OR IGNORE INTO docs_converged (task_id, round, at) VALUES (?, ?, ?)', task.id, round, now());
  for (const t of trackedOf(db, task.id)) {
    if (!t.pinned) continue;
    const r = run(db, 'INSERT OR IGNORE INTO docs_checked (task_id, round, repo, rev, at) VALUES (?, ?, ?, ?, ?)', task.id, round, t.repo, t.pinned, now());
    if (r.changes) logEvent(db, 'docs-checked', `round ${round} converged; checked against ${basename(t.repo)}@${short(t.pinned)}`, { task: task.id });
  }
}

/** "callboard@e6732e2, skills-mcp@26e7806" for a converged round, or the pins when none is recorded yet. */
export function checkedAgainst(db: DB, task: TaskRow, round: number | null): string {
  const rows = round === null ? [] : all<{ repo: string; rev: string }>(db, 'SELECT repo, rev FROM docs_checked WHERE task_id = ? AND round = ? ORDER BY repo', task.id, round);
  const list = rows.length ? rows : trackedOf(db, task.id).filter((t) => t.pinned).map((t) => ({ repo: t.repo, rev: t.pinned! }));
  return list.map((r) => `${basename(r.repo)}@${short(r.rev)}`).join(', ');
}

export function readOf(db: DB, taskId: string, round: number): { helped: string; note: string | null; at: string } | null {
  return one(db, 'SELECT helped, note, at FROM docs_reads WHERE task_id = ? AND round = ?', taskId, round) ?? null;
}

/** The failed checks attention lists for a task, with the subject each is about. Checks the latest submission and converged commit when not yet checked. */
export function openChecks(db: DB, task: TaskRow, rounds: Round[]): CheckRow[] {
  const t = templateOfTask(db, task);
  const out: CheckRow[] = [];
  const sub = q.latestSubmission(db, task.id);
  if (sub) {
    const scope = cached(db, task.id, 'scope', `S${sub.id}`);
    if (scope && !scope.ok) out.push(scope);
  }
  if (t?.docs) {
    const commits = new Set<string>();
    if (sub) commits.add(sub.commit_sha);
    const last = rounds.at(-1);
    if (last && last.role === 'reviewer' && last.verdict === 'converged') commits.add(last.commit);
    for (const c of commits) {
      const r = checkTextOnly(db, task, c);
      if (!r.ok && decisionOf(db, task.id, 'behavior-change', c)?.decision !== 'accept') out.push({ ...r, detail: openDetail(db, r) });
    }
  }
  const subs = settleCarries(rounds, submissionRefs(db, task.id)).ordinary;
  // A miss in an exchange that has converged since no longer holds anything.
  const current = currentUnits(rounds, subs);
  for (const { check } of skillChecks(db, task, rounds)) {
    if (!check.ok && current.has(check.subject) && decisionOf(db, task.id, 'skills', check.subject)?.decision !== 'accept') out.push(check);
  }
  return out;
}

/** The status lines of a docs task, or of a task that tracks repositories. */
export function docsStatusLines(db: DB, task: TaskRow, rounds: Round[], converged: number | null): string[] {
  const d = docsCtx(db, task);
  if (!d) return [];
  const lines: string[] = [];
  if (d.textOnly) lines.push(`    Readers ${d.readers.length ? d.readers.join('; ') : `none yet: callboard docs readers ${task.id} --reader "<reader and goal>"`}`);
  if (d.tracked.length) {
    const pins = d.tracked.map((t) => `${t.name}${t.rev.length >= 40 ? `@${short(t.rev)}` : ` (${t.rev})`}${t.paths.length ? ` [${t.paths.join(', ')}]` : ''}`).join(', ');
    lines.push(converged !== null ? `    Checked against ${checkedAgainst(db, task, converged)}` : `    Tracks  ${pins}, read-only`);
  }
  for (const { unit, check } of skillChecks(db, task, rounds)) {
    lines.push(`    Skills  ${check.ok ? '' : 'MISSING: '}${check.detail}${!check.ok && decisionOf(db, task.id, 'skills', unit.subject)?.decision === 'accept' ? ' (accepted by you)' : ''}`);
  }
  if (converged !== null && d.textOnly) {
    const read = readOf(db, task.id, converged);
    lines.push(read ? `    Read    you said it helped: ${read.helped}${read.note ? ` (${read.note})` : ''}` : `    Read    did it help the readers it names? callboard docs helped ${task.id} yes|partly|no [--note TEXT]`);
  }
  return lines;
}

/**
 * The tracked worktrees close removes: those Callboard created for the
 * participant, still at their pinned commit with nothing changed. Returns a
 * line per worktree.
 */
export function removeTracked(db: DB, task: TaskRow, p: ParticipantRow): string[] {
  const lines: string[] = [];
  for (const w of all<TrackedWorktreeRow>(db, 'SELECT * FROM tracked_worktrees WHERE participant_id = ?', p.id)) {
    if (!existsSync(w.path)) continue;
    let why: string | null = null;
    if (!w.created) why = 'it existed before Callboard launched the session';
    else if (gitOr(w.path, ['rev-parse', 'HEAD']) !== w.rev) why = `it is no longer at the pinned ${short(w.rev)}`;
    else if (gitOr(w.path, ['status', '--porcelain', '--untracked-files=all'])) why = 'it has changed or untracked paths';
    if (!why) {
      try {
        git(w.repo, ['worktree', 'remove', w.path]);
      } catch (e) {
        why = `git worktree remove failed: ${((e as { stderr?: string }).stderr ?? (e as Error).message).trim().split('\n')[0]}`;
      }
    }
    const line = why ? `kept; ${why}` : `removed (clean, at the pinned ${short(w.rev)})`;
    logEvent(db, why ? 'worktree-kept' : 'worktree-removed', `${w.path}: ${line}`, { task: task.id, participant: p.id });
    lines.push(`tracked worktree ${w.path}: ${line}`);
  }
  return lines;
}


// ---------------------------------------------------------------- the developer's decisions

/**
 * The developer accepts a failed check (it no longer holds the editor's
 * convergence) or sends it back to the role that has to fix it. Accept
 * covers every failed check of the kind that is listed now; return only
 * the ones holding a converged round, since before the editor converges
 * nobody waits on them. Returns what happened, in words.
 */
export function decideDocs(db: DB, task: TaskRow, kind: 'behavior-change' | 'skills', decision: 'accept' | 'return', note: string | null,
  snap: { rounds: Round[]; submissions: SubmissionRef[] }): string[] {
  const what = kind === 'behavior-change' ? 'behavior changes' : 'missing skills';
  // The verb you type: a behavior change is rejected, a missing skill returned; both are stored as return.
  const back = kind === 'behavior-change' ? 'reject' : 'return';
  let subjects: string[];
  if (decision === 'accept') {
    subjects = openChecks(db, task, snap.rounds).filter((c) => c.kind === kind).map((c) => c.subject);
    if (!subjects.length) throw new Error(`${task.id} has no ${what} listed in attention; nothing to accept`);
  } else {
    subjects = docsBlocks(db, task, snap.rounds, snap.submissions).filter((b) => b.kind === kind).map((b) => b.subject);
    if (!subjects.length) {
      const listed = openChecks(db, task, snap.rounds).some((c) => c.kind === kind);
      throw new Error(listed
        ? `the editor has not converged on ${task.id} yet, so there is nothing to send back: the [${kind}] item stays listed and the editor cannot converge past it. Accept it now with callboard verdict ${task.id} ${kind} accept, or ${back} it with callboard verdict ${task.id} ${kind} ${back} once the editor converges`
        : `${task.id} has no ${what} listed in attention; nothing to send back`);
    }
  }
  for (const s of subjects) {
    run(db, 'INSERT OR REPLACE INTO docs_decisions (task_id, kind, subject, decision, note, at) VALUES (?, ?, ?, ?, ?, ?)', task.id, kind, s, decision, note, now());
    logEvent(db, 'docs-verdict', `developer ${decision === 'accept' ? 'accepted' : 'sent back'} ${kind} ${s}${note ? `: ${note}` : ''}`, { task: task.id });
  }
  const list = subjects.map((s) => (s.startsWith('round:') ? `round ${s.slice(6)}` : /^[0-9a-f]{40}/.test(s) ? `commit ${short(s)}` : s)).join(', ');
  const to = kind === 'behavior-change' ? 'author' : 'role that wrote each';
  return decision === 'accept'
    ? [`${task.id}: accepted the ${what} in ${list}; recorded with your decision, and they no longer hold the editor's convergence.`]
    : [`${task.id}: sent the ${what} in ${list} back to the ${to}. Callboard prompts it once its session is idle; the task converges after it answers and the editor converges again.`];
}

/** The developer's read of a converged docs task: did it help the readers it names? */
export function recordRead(db: DB, task: TaskRow, round: number, helped: 'yes' | 'partly' | 'no', note: string | null): string {
  const prev = readOf(db, task.id, round);
  run(db, 'INSERT OR REPLACE INTO docs_reads (task_id, round, helped, note, at) VALUES (?, ?, ?, ?, ?)', task.id, round, helped, note, now());
  logEvent(db, 'docs-read', `developer's read of round ${round}: helped ${helped}${note ? `: ${note}` : ''}${prev ? ` (was ${prev.helped})` : ''}`, { task: task.id });
  return `${task.id}: recorded that the docs converged at round ${round} helped their readers: ${helped}${prev ? ` (it was ${prev.helped})` : ''}. Later docs work on these repositories can read it in callboard docs show.`;
}

/** The latest converged round Callboard recorded for a docs task, if any. */
export function lastChecked(db: DB, taskId: string): number | null {
  return one<{ round: number | null }>(db, 'SELECT MAX(round) AS round FROM docs_converged WHERE task_id = ?', taskId)?.round ?? null;
}

/** Everything Callboard holds about a docs task: readers, tracked repositories, checks, skills, and reads. */
export function docsShow(db: DB, task: TaskRow, full: boolean): string[] {
  const out: string[] = [`${task.id} "${task.title || task.branch}" (template ${task.template ?? 'none'})`];
  const readers = readersOf(db, task.id);
  out.push(`Readers: ${readers.length ? '' : 'none'}`, ...readers.map((r) => `  - ${r}`));
  const tracked = trackedOf(db, task.id);
  out.push(`Tracked: ${tracked.length ? '' : 'none'}`);
  for (const t of tracked) {
    out.push(`  - ${t.repo}${t.rev ? ` @${t.rev}` : ' (default branch)'}${t.pinned ? `, pinned ${t.pinned}` : ', not pinned yet'}${t.paths ? `; paths ${t.paths}` : ''}`);
    for (const w of trackedWorktreesOf(db, task.id).filter((x) => x.repo === t.repo)) out.push(`      ${labelOf(db, task, w.role)}: ${w.path}${w.created ? '' : ' (existed before launch)'}`);
  }
  out.push('Checks:');
  for (const c of all<CheckRow>(db, "SELECT * FROM docs_checks WHERE task_id = ? AND kind != 'comments' ORDER BY at", task.id)) {
    const d = decisionOf(db, task.id, c.kind, c.subject);
    const subject = /^[0-9a-f]{40}/.test(c.subject) ? short(c.subject) : c.subject;
    const detail = full || c.detail.length < 600 ? c.detail : `${c.detail.slice(0, 600)} … (--full)`;
    out.push(`  ${c.kind} ${subject}: ${c.ok ? 'passed' : 'FAILED'}${d ? `; you ${d.decision === 'accept' ? 'accepted it' : 'sent it back'} at ${d.at}${d.note ? ` (${d.note})` : ''}` : ''}`);
    out.push(...detail.split('\n').map((l) => `      ${l}`));
  }
  out.push('Skills invoked:');
  for (const p of q.participantsOf(db, task.id)) {
    const uses = all<{ skill: string; how: string; launch_id: number | null; source: string; at: string }>(db, 'SELECT skill, how, launch_id, source, at FROM skill_uses WHERE participant_id = ? ORDER BY at', p.id);
    out.push(`  ${labelOf(db, task, p.role)} ${p.agent_name}: ${uses.length ? '' : 'none recorded'}`);
    for (const u of uses) out.push(`      ${u.skill} ${u.how === 'read' ? 'read from its SKILL.md' : u.how}${u.launch_id ? ` in L${u.launch_id}` : ''}${u.how === 'declared' ? ` in ${u.source.replace(':', ' ')}` : ''} at ${u.at}`);
  }
  for (const r of all<{ round: number; repo: string; rev: string }>(db, 'SELECT round, repo, rev FROM docs_checked WHERE task_id = ? ORDER BY round, repo', task.id)) {
    out.push(`Converged at round ${r.round}: checked against ${basename(r.repo)}@${short(r.rev)} (${r.rev})`);
  }
  for (const r of all<{ round: number; helped: string; note: string | null; at: string }>(db, 'SELECT round, helped, note, at FROM docs_reads WHERE task_id = ? ORDER BY round', task.id)) {
    out.push(`Your read of round ${r.round}: helped ${r.helped}${r.note ? ` (${r.note})` : ''}, ${r.at}`);
  }
  return out;
}
