// What a task of a stack stands on, read from the database and git: the
// branch it builds on, the commit of it that it should stand on, the commit
// its own changes start from (its cut), and whether GitHub shows all that yet.
// src/core/stackwork.ts has the rules.
//
// Each change of what a task stands on is a move, a row in stack_moves. It is
// pending until GitHub has nothing older (settleMove). A task with no move was
// never stacked, and everything here answers for it as before stacks.
import { bridgeVersion, readThread } from './core/thread.ts';
import { lastConvergence, planVerdicts } from './core/predict.ts';
import { type Below, type Dep, type OwedRebase, buildsOn, owed, prBase } from './core/stackwork.ts';
import { commonGitDir, readStacks, type Stacks, writeStacks } from './check.ts';
import { baseTip, tryMerge } from './conflicts.ts';
import { cutAmong, NO_CUT, within } from './cut.ts';
import { type DB, getSetting, logEvent, now, setSetting } from './db.ts';
import { isAncestor } from './followup.ts';
import { shapeOf, templateOrNull } from './launch.ts';
import { mergedInto } from './merged.ts';
import { baseRefFor } from './privacy.ts';
import { draftAtConvergence } from './prefs.ts';
import { unreadSinceClose } from './prwatch.ts';
import { execFileSync } from './spawn.ts';
import { all, one, q, run, submissionRefs, withVerdicts, type PrRow, type TaskRow } from './store.ts';

/** One change of what a task stands on. */
export interface MoveRow {
  id: number;
  task_id: string;
  /** The task whose branch it builds on; null for its own base. */
  on_task: string | null;
  /** The commit there it is to stand on. */
  target: string;
  at: string;
  settled_at: string | null;
}

/** A task's moves that still matter, the latest first: from the last one GitHub showed. */
function movesOf(db: DB, taskId: string): MoveRow[] {
  const rows = all<MoveRow>(db, 'SELECT * FROM stack_moves WHERE task_id = ? ORDER BY id DESC', taskId);
  const settled = rows.findIndex((m) => m.settled_at !== null);
  return settled < 0 ? rows : rows.slice(0, settled + 1);
}

/** The latest move: where the task is to stand. Undefined for a task never stacked. */
export const moveOf = (db: DB, taskId: string): MoveRow | undefined => one<MoveRow>(db, 'SELECT * FROM stack_moves WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId);

/** Records a move. there: GitHub has nothing older, as when the branch is where it always was. */
export function addMove(db: DB, taskId: string, on: string | null, target: string, there = false): void {
  const at = now();
  run(db, 'INSERT INTO stack_moves (task_id, on_task, target, at, settled_at) VALUES (?, ?, ?, ?, ?)', taskId, on, target, at, there ? at : null);
  logEvent(db, 'stack', `${taskId} is to stand on ${on ? `${on}'s branch` : 'its own base'} at ${target.slice(0, 10)}`, { task: taskId });
}

/** The commit a task's latest converged review stands on, whatever is under review since; null when none converged. */
export function lastConverged(db: DB, task: TaskRow): string | null {
  if (!bridgeVersion(task.repo)) return null;
  const rounds = withVerdicts(db, task.id, readThread(task.repo, task.branch));
  const submitted = submissionRefs(db, task.id);
  const seen = new Map(all<{ n: number; seen_at: string }>(db, 'SELECT n, seen_at FROM rounds WHERE task_id = ?', task.id).map((r) => [r.n, r.seen_at]));
  const verdicts = planVerdicts(rounds.map((r) => ({ ...r, seenAt: seen.get(r.n) })), submitted, q.sentRequests(db, task.id));
  for (const s of submitted) if (verdicts.has(s.id)) s.roundsBefore = verdicts.get(s.id)! + 1;
  return lastConvergence(rounds, submitted);
}

/** How the task a move builds on stands. */
function belowOf(db: DB, m: MoveRow | undefined): { below: Below; task: TaskRow | null } {
  const task = m?.on_task ? q.task(db, m.on_task) ?? null : null;
  if (!task) return { below: 'none', task };
  if (mergedPr(db, task)) return { below: 'merged', task };
  // A merge that only git shows may be from an old copy of the base: nothing moves until restand has fetched it.
  return { below: task.closed_at && !mergedText(db, task) ? 'closed' : 'open', task };
}

const holdsBranch = (db: DB) => function holds(upper: string, lower: string): boolean {
  const on = moveOf(db, upper)?.on_task;
  return !!on && (on === lower || holds(on, lower));
};

/** What a task that has not started builds on, and which of the tasks it waits for keep it from starting. done: those that closed or merged. */
export function standing(db: DB, task: TaskRow, waits: readonly { id: string; done: boolean }[]): { on: string | null; waits: string[] } {
  return buildsOn(waits.map((w): Dep => {
    const t = q.task(db, w.id);
    if (!t || w.done) return { id: w.id, done: true, branch: false, out: false };
    const branch = canHold(db, task, t);
    return { id: w.id, done: false, branch, out: branch && isOut(db, t) };
  }), holdsBranch(db));
}

/** Whether one of two tasks builds on the other's branch, directly or through others. */
export const sameLine = (db: DB, a: string, b: string): boolean => holdsBranch(db)(a, b) || holdsBranch(db)(b, a);

/** The PRs of open tasks above that still go into a task's branch, which must not be deleted before they are moved off it. */
export function goingInto(db: DB, task: TaskRow): { number: number; task: string }[] {
  return all<{ number: number; task: string }>(db, `SELECT p.number, p.task_id AS task FROM prs p JOIN tasks t ON t.id = p.task_id
    WHERE t.repo = ? AND t.id != ? AND t.closed_at IS NULL AND COALESCE(p.state, 'OPEN') = 'OPEN'
      AND COALESCE(p.base_ref, (SELECT o.branch FROM stack_moves m JOIN tasks o ON o.id = m.on_task WHERE m.id = (SELECT MAX(id) FROM stack_moves WHERE task_id = p.task_id))) = ? ORDER BY p.number`, task.repo, task.id, task.branch)
    .filter((x) => moveOf(db, x.task));
}

const clientOf = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.client;

/** Whether Callboard opens a draft of the task's work once its review converges. */
const drafts = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)?.delivery === 1 && draftAtConvergence(db, t) !== null;

/** Whether another task may start from this one's branch: its PR is open, or, where nothing opens a draft, its review converged. */
function isOut(db: DB, t: TaskRow): boolean {
  const pr = q.pr(db, t.id);
  // One that merged and is still waited for merged into another branch than the base.
  if (pr ? pr.state === 'CLOSED' || pr.state === 'MERGED' : drafts(db, t)) return false;
  return lastConverged(db, t) !== null;
}

/** What a task builds on, in words, for the item that says it can start: "it builds on demo.1's branch, whose PR #7 is open". */
export function buildsOnText(db: DB, on: string): string {
  const pr = q.pr(db, on);
  return `it builds on ${on}'s branch, whose ${pr ? `PR #${pr.number} is open` : 'review converged'}`;
}

/** What must happen on a task below before another can start from its branch. */
export function outText(db: DB, on: string): string {
  const t = q.task(db, on)!;
  if (mergedAway(db, t, q.pr(db, on))) return `${on}'s work to reach ${t.base}`;
  return `${on}'s ${drafts(db, t) ? 'draft PR to open' : 'review to converge'}`;
}

/**
 * How a task's work got into its base, or null: its PR merged there, as
 * GitHub says, or its commits are there, as git does. A PR merged into another
 * branch, as by hand into one below it, does not count by itself.
 */
export function mergedText(db: DB, t: TaskRow): string | null {
  const pr = mergedPr(db, t);
  if (pr) return `merged into ${t.base} as PR #${pr.number}`;
  // Merged elsewhere, it waits for noteInBase: what git shows here may be an old copy of the base.
  if (mergedAway(db, t, q.pr(db, t.id))) return null;
  return mergedInto(db, t);
}

/** A task's PR, if GitHub said that it merged into the task's own base. */
function mergedPr(db: DB, t: TaskRow): PrRow | undefined {
  const pr = q.pr(db, t.id);
  return pr?.state === 'MERGED' && pr.base_ref === t.base ? pr : undefined;
}

/** How a task that others wait for is done, closed or merged; null while it is not. The one answer for whether they may start, where they start, and whether their PRs may merge. */
export function doneText(db: DB, t: TaskRow): string | null {
  return t.closed_at ? (t.outcome ? `closed as ${t.outcome}` : 'closed') : mergedText(db, t);
}

/** The tasks a task depends on, and which of them closed or merged. */
export function linksOf(db: DB, taskId: string): { id: string; done: boolean }[] {
  return all<{ after: string }>(db, 'SELECT after FROM task_after WHERE task_id = ? ORDER BY at, after', taskId).map(({ after }) => {
    const t = q.task(db, after);
    return { id: after, done: !t || doneText(db, t) !== null };
  });
}

/** Whether a pair task depends on one that is not closed, and that GitHub does not say merged. */
export const waitsOpen = (db: DB, task: TaskRow): boolean => hasAuthor(db, task.id) && linksOf(db, task.id).some((l) => {
  const t = q.task(db, l.id);
  return t && !t.closed_at && !mergedPr(db, t);
});

/** The open tasks that wait for this one. */
export const waitingFor = (db: DB, taskId: string): string[] =>
  all<{ id: string }>(db, 'SELECT t.id FROM task_after a JOIN tasks t ON t.id = a.task_id WHERE a.after = ? AND t.closed_at IS NULL ORDER BY t.created_at, t.rowid', taskId).map((r) => r.id);

/**
 * Whether the PR of a task that builds on another, or that others wait for,
 * was merged into another branch than the task's base, and its work is not
 * known to have reached the base since (noteInBase).
 */
export function mergedAway(db: DB, task: TaskRow, pr: PrRow | undefined): boolean {
  return pr?.state === 'MERGED' && !!pr.base_ref && pr.base_ref !== task.base && (moveOf(db, task.id) !== undefined || waitingFor(db, task.id).length > 0)
    && getSetting(db, inBaseKey(task), '') !== pr.url;
}

/** The PR merged elsewhere whose work a pass found in the task's base. */
const inBaseKey = (task: TaskRow) => `in_base:${task.id}`;

/**
 * Records that the work of a task whose PR was merged into another branch is
 * in its base after all, which ends what that merge held up. Only as origin
 * has the base after a fetch that succeeded: what this repository has of it
 * may be old, and the task then closes by itself.
 */
export function noteInBase(db: DB, task: TaskRow, fetch: () => boolean): void {
  const pr = q.pr(db, task.id);
  if (!mergedAway(db, task, pr) || !mergedInto(db, task, true) || !fetch() || !mergedInto(db, task, true)) return;
  setSetting(db, inBaseKey(task), pr!.url);
  logEvent(db, 'stack', `the work of ${task.id} is in ${task.base}, though PR #${pr!.number} was merged into ${pr!.base_ref}`, { task: task.id });
}

/**
 * Prepares a task that is running for a link to another: from then on it may
 * be moved onto that one's branch. Returns whether it will be. Throws when
 * its PR could be merged into the branch below at once.
 */
export function linkRunning(db: DB, task: TaskRow, other: TaskRow): boolean {
  const tip = task.closed_at || !hasAuthor(db, task.id) ? null : gitAt(task.repo, `refs/heads/${task.branch}`);
  if (!tip || !one(db, 'SELECT 1 FROM submissions WHERE task_id = ? UNION SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id = ?', task.id, task.id)) return false;
  if (!canHold(db, task, other)) return false;
  const pr = q.pr(db, task.id);
  if (pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED' && pr.draft === 0) {
    throw new Error(`PR #${pr.number} of ${task.id} is ready for review, so once it goes into ${other.branch} it could be merged there. Make it a draft first: gh pr ready --undo ${pr.url}; after the next poll, link it again. Once ${other.id} has merged and ${task.id} is rebased, mark it ready: callboard pr ready ${task.id}`);
  }
  if (!moveOf(db, task.id)) {
    const from = cutAmong(task.repo, task.base, [], tip);
    if (!from) return false;
    addMove(db, task.id, null, from, true);
  }
  return true;
}

const gitAt = (repo: string, ref: string): string | null => gitLine(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);

const gitLine = (repo: string, ...args: string[]): string | null => {
  try {
    return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
};

/** Whether a task can build on another's branch: a pair task's, in the same repository and workspace, with the same base. A solo task cannot: nobody would be asked to rebase it. */
const canHold = (db: DB, task: TaskRow, below: TaskRow): boolean =>
  below.repo === task.repo && below.base === task.base && clientOf(db, below) === clientOf(db, task) && hasAuthor(db, below.id) && !isSolo(db, task);

/** Whether a task is a solo one: by the roles it has, or, before it is planned, by the template planTask would take. */
function isSolo(db: DB, task: TaskRow): boolean {
  if (one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'worker'", task.id)) return true;
  const t = hasAuthor(db, task.id) ? null : templateOrNull(db, task.template ?? 'pair');
  return !!t && shapeOf(t) === 'solo';
}

const hasAuthor = (db: DB, taskId: string): boolean => !!one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'author'", taskId);

/**
 * Why a task's PR is not to be merged yet because of its place in a stack,
 * as "it waits for PR #7 (demo.1), below it"; null when it may be.
 */
export const stackHold = (db: DB, task: TaskRow): string | null => stackState(db, task)?.text ?? null;

/** The same, with its kind. waits: what it builds on has not merged; closed: that closed without a merge; rebase: its author is to rebase it; unseen: GitHub does not show the rebase yet. */
export function stackState(db: DB, task: TaskRow): { kind: 'waits' | 'closed' | 'rebase' | 'unseen'; text: string } | null {
  const waits = linksOf(db, task.id).filter((l) => !l.done).map(({ id }) => {
    // Shown in views and prompts of the task's own workspace, which name no other's task.
    const t = q.task(db, id);
    if (t && clientOf(db, t) !== clientOf(db, task)) return 'a task of another workspace';
    const pr = q.pr(db, id);
    return pr && pr.state !== 'MERGED' ? `PR #${pr.number} (${id})` : id;
  });
  if (waits.length) return { kind: 'waits', text: `it waits for ${waits.join(' and ')}, below it` };
  if (atBottom(db, task.id)) return null;
  const m = moveOf(db, task.id)!;
  const { below, task: on } = belowOf(db, m);
  if (below === 'closed') {
    const unread = unreadSinceClose(db, on!.id);
    return { kind: 'closed', text: `it builds on the branch of ${on!.id}, which closed${unread ? `, and GitHub has not said yet whether PR #${unread.number} merged` : ' without a merge'}` };
  }
  const tip = gitAt(task.repo, `refs/heads/${task.branch}`);
  return m.on_task || !tip || rebaseOwed(db, task, tip) ? { kind: 'rebase', text: `it is to be rebased onto ${task.base}` } : { kind: 'unseen', text: `it was rebased onto ${task.base}, and GitHub does not show that yet` };
}

/** Where a new branch of the task starts when it builds on another's; null when it starts from its own base. */
export function startPoint(db: DB, task: TaskRow): { on: string; commit: string; text: string } | null {
  const s = standing(db, task, linksOf(db, task.id));
  if (!s.on || s.waits.length) return null;
  const below = q.task(db, s.on)!;
  const commit = lastConverged(db, below)!;
  return { on: s.on, commit, text: `${below.branch} of ${s.on} at ${commit.slice(0, 10)}, where its review converged` };
}

/**
 * Whether a branch holds what a task below it has on GitHub, for a run of CI
 * after that one: the commit of it that it holds, and those it lacks, which
 * only Callboard checked; or the lowest task that has to be rebased first.
 * null when the upper task does not build on the lower. headOf reads the
 * head of a task's branch on GitHub.
 */
export function heldBelow(db: DB, upper: TaskRow, lower: TaskRow, headOf: (t: TaskRow) => string): { commit: string; without: string[] } | { rebase: string } | null {
  if (!holdsBranch(db)(upper.id, lower.id)) return null;
  const held = (t: TaskRow, below: TaskRow): string | null => {
    const [mine, theirs] = [headOf(t), headOf(below)];
    if (holds(t.repo, theirs, mine)) return theirs;
    const from = gitLine(t.repo, 'merge-base', theirs, mine);
    return from && checkedOnly(db, below, from, theirs) ? from : null;
  };
  let behind: string | null = null;
  for (let t = upper; t.id !== lower.id;) {
    const below = q.task(db, moveOf(db, t.id)!.on_task!)!;
    if (!held(t, below)) behind = t.id;
    t = below;
  }
  const commit = held(upper, lower);
  if (behind || !commit) return { rebase: behind ?? upper.id };
  const without = (gitLine(lower.repo, 'rev-list', '--reverse', `${commit}..${headOf(lower)}`) ?? '').split('\n').filter(Boolean);
  return { commit, without };
}

/** Whether the first commit is one the second contains; false when this repository lacks either. */
const holds = (repo: string, a: string, b: string) => isAncestor(repo, a, b);

/**
 * The commits known of every task a task ever stood on, those of settled moves
 * too: a commit from before its last rebase, as the one an approval was for,
 * is still measured from where it stood then. Only those a commit contains
 * count for it.
 */
function knownBelow(db: DB, task: TaskRow): string[] {
  const moves = all<MoveRow>(db, 'SELECT * FROM stack_moves WHERE task_id = ?', task.id);
  const known = new Set(moves.map((m) => m.target));
  for (const on of new Set(moves.map((m) => m.on_task).filter((x) => x !== null))) {
    for (const r of all<{ c: string }>(db, 'SELECT commit_sha AS c FROM submissions WHERE task_id = ? UNION SELECT commit_sha FROM rounds WHERE task_id = ?', on, on)) known.add(r.c);
  }
  return [...known].filter(Boolean);
}

/** The commit a stacked task's own changes start from (src/cut.ts); null when git does not tell. */
export const cutOf = (db: DB, task: TaskRow, commit: string): string | null => cutAmong(task.repo, task.base, knownBelow(db, task), commit);

/** The commits below a commit's own changes: its cut, or, where git does not tell it, each known one that the commit contains. */
export function groundOf(db: DB, task: TaskRow, commit: string): string[] {
  const cut = cutOf(db, task, commit);
  return cut ? [cut] : within(task.repo, task.base, knownBelow(db, task), commit);
}

/** The git directories a pass last listed stacked tasks in. */
const LISTED = 'stacks_listed';

/** A pass's part: lists each repository's stacked tasks for callboard check and submit, which run where this database cannot be read. */
export function noteStacks(db: DB): void {
  const before = JSON.parse(getSetting(db, LISTED, '[]')) as string[];
  const open = all<TaskRow>(db, 'SELECT * FROM tasks t WHERE t.closed_at IS NULL AND EXISTS (SELECT 1 FROM stack_moves m WHERE m.task_id = t.id) ORDER BY t.id');
  if (!open.length && !before.length) return;
  const lists = new Map<string, Stacks>(before.map((dir) => [dir, {}]));
  for (const t of open) {
    const dir = commonGitDir(t.repo);
    if (dir) lists.set(dir, { ...lists.get(dir), [t.id]: { base: t.base, known: knownBelow(db, t) } });
  }
  for (const [dir, stacks] of lists) if (JSON.stringify(readStacks(dir)) !== JSON.stringify(stacks)) writeStacks(dir, stacks);
  const now_ = JSON.stringify([...lists].filter(([, x]) => Object.keys(x).length).map(([dir]) => dir));
  if (now_ !== JSON.stringify(before)) setSetting(db, LISTED, now_);
}

/**
 * What a task's own changes are measured from, as a base for anything that
 * takes one: its cut while it is stacked, and its base branch otherwise.
 */
export function measuredFrom(db: DB, task: TaskRow, commit: string): string {
  return (moveOf(db, task.id) && cutOf(db, task, commit)) ?? task.base;
}

/** The same for the scope of a check, which is the full one where git does not tell the cut. */
export function scopedFrom(db: DB, task: TaskRow, commit: string): string {
  return moveOf(db, task.id) ? cutOf(db, task, commit) ?? NO_CUT : task.base;
}

/** The same, as a ref for git commands in a prompt: the cut, or the base or origin's copy of it. */
export function measuredRef(db: DB, task: TaskRow, revision: string): string {
  const cut = moveOf(db, task.id) && cutOf(db, task, revision);
  return cut ? cut.slice(0, 12) : baseRefFor(task.repo, task.base, revision);
}

/** The branch the task's PR is to merge into, and those a pending move is leaving. */
export function baseOf(db: DB, task: TaskRow): { want: string; leaving: string[] } {
  const moves = movesOf(db, task.id);
  const [latest] = moves;
  const { below, task: on } = belowOf(db, latest);
  const want = prBase(below, on?.branch ?? task.base, task.base);
  if (!latest || (latest.settled_at && below !== 'merged')) return { want, leaving: [] };
  const branches = moves.map((m) => (m.on_task ? q.task(db, m.on_task)?.branch : undefined) ?? task.base);
  return { want, leaving: [...new Set([...branches, task.base])].filter((b) => b !== want) };
}

/**
 * Whether a commit stands where a move asks: it contains that commit, and its
 * own changes start there, or at a newer commit of the same branch. A commit
 * that merely contains it may also hold work that is no longer below: a task
 * whose link was cleared, or a commit taken back. Where git does not tell the
 * cut, as after a merge of the base into an upper branch, each commit known
 * from below must be on that branch, or on the base.
 */
function standsOn(db: DB, task: TaskRow, m: MoveRow, commit: string): boolean {
  if (!holds(task.repo, m.target, commit)) return false;
  const ground = groundOf(db, task, commit);
  if (ground.length === 1 && ground[0] === m.target) return true;
  const base = baseTip(task.repo, task.base)?.commit;
  const tip = m.on_task ? gitAt(task.repo, `refs/heads/${q.task(db, m.on_task)!.branch}`) : base;
  if (ground.length === 1) return !tip || holds(task.repo, ground[0]!, tip);
  return ground.every((c) => [tip, base].some((t) => t && holds(task.repo, c, t)));
}

/** Whether a converged commit must be rebased before it goes anywhere. */
export function rebaseOwed(db: DB, task: TaskRow, commit: string): boolean {
  const m = moveOf(db, task.id);
  if (!m) return false;
  const { below } = belowOf(db, m);
  // Its base has the merge, and the move there is recorded once that is fetched.
  if (below === 'merged') return true;
  return owed({ below, target: m.target, standsOnTarget: standsOn(db, task, m, commit), onlyChecked: false });
}

const LISTED_COMMITS = 20;

/** The rebase a commit owes, or null when it owes none, or what it is to be rebased onto is not fetched yet. */
export function owedRebase(db: DB, task: TaskRow, commit: string): OwedRebase | null {
  if (!rebaseOwed(db, task, commit)) return null;
  const [m, before] = movesOf(db, task.id);
  if (belowOf(db, m).below === 'merged') return null;
  const cut = cutOf(db, task, commit);
  const git = (end: '\n' | '\0', ...args: string[]) => {
    try {
      return execFileSync('git', args, { cwd: task.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(end).filter(Boolean);
    } catch {
      return [];
    }
  };
  const on = m!.on_task ? q.task(db, m!.on_task)! : null;
  const from = before?.on_task ? q.task(db, before.on_task)! : null;
  const same = on !== null && on.id === from?.id;
  const pr = from && q.pr(db, from.id);
  const why = same ? `${on.id}, which ${task.branch} builds on, changed: its review converged at ${m!.target.slice(0, 10)}.`
    : on ? `${task.id} depends on ${on.id} and now builds on its branch ${on.branch}, at ${m!.target.slice(0, 10)}, where its review converged.`
      : pr?.state === 'MERGED' ? `PR #${pr.number} of ${from!.id}, which ${task.branch} builds on, merged into ${task.base}.`
        : from && mergedText(db, from) ? `The work of ${from.id}, which ${task.branch} builds on, is in ${task.base} now.`
        : `${task.id} no longer depends on ${from?.id ?? 'another task'}, so ${task.branch} is to stand on ${task.base}, without that task's changes.`;
  const merge = cut ? tryMerge(task.repo, m!.target, commit, cut) : null;
  const commits = same && cut ? git('\n', 'log', '--reverse', '--format=%h %s', `${cut}..${m!.target}`) : [];
  return {
    move: m!.id, old: commit, onto: m!.target, cut, why,
    changed: same && cut ? { commits: commits.length > LISTED_COMMITS ? [`${commits.length - LISTED_COMMITS} earlier commits`, ...commits.slice(-LISTED_COMMITS)] : commits, files: git('\0', 'diff', '-z', '--name-only', cut, m!.target) } : null,
    conflicts: merge?.kind === 'conflict' ? merge.files : merge?.kind === 'clean' ? [] : null,
  };
}

/** The range-diff of a stacked task's old and rebased commits; null when git does not tell where either starts. */
export function stackRange(db: DB, task: TaskRow, old: string, commit: string): string | null {
  const [was, is] = [cutOf(db, task, old), cutOf(db, task, commit)];
  const s = (c: string) => c.slice(0, 12);
  return was && is ? `git range-diff ${s(was)}..${s(old)} ${s(is)}..${s(commit)}` : null;
}

/** The task whose branch must be on GitHub, with the cut in it, before this one is pushed; null when none must. */
export function belowBranch(db: DB, task: TaskRow): TaskRow | null {
  return belowOf(db, moveOf(db, task.id)).task;
}

/** Whether what the task stands on changed and GitHub does not show it yet. */
export function movePending(db: DB, taskId: string): boolean {
  return moveOf(db, taskId)?.settled_at === null;
}

/** Whether the task builds on no other's branch, and GitHub shows that. */
export function atBottom(db: DB, taskId: string): boolean {
  const m = moveOf(db, taskId);
  return !m || (m.on_task === null && m.settled_at !== null);
}

/** Commits that Callboard itself checked in place of a reviewer, as a journal's close. */
function checkedOnly(db: DB, below: TaskRow, from: string, to: string): boolean {
  let commits: string[];
  try {
    if (!holds(below.repo, from, to)) return false;
    commits = execFileSync('git', ['rev-list', `${from}..${to}`], { cwd: below.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n').filter(Boolean);
  } catch {
    return false;
  }
  const checked = new Set(all<{ c: string }>(db, "SELECT commit_sha AS c FROM submissions WHERE task_id = ? AND carry IN ('journal', 'notes')", below.id).map((r) => r.c));
  return commits.every((c) => checked.has(c));
}

/**
 * Records the next move of a stacked task when what it should stand on
 * changed: the task below converged on another commit, or merged, or the link
 * to it was cleared. fetch brings origin's base up to date first, and says
 * whether it could: a task moves to its base only as origin has it now.
 */
export function restand(db: DB, task: TaskRow, fetch: () => boolean): void {
  const m = moveOf(db, task.id);
  if (!m) return;
  const { below, task: on } = belowOf(db, m);
  const links = linksOf(db, task.id);
  /** The base's tip, if it holds the commit; without one, as it is. */
  const baseWith = (commit: string | null) => {
    const tip = baseTip(task.repo, task.base)?.commit;
    return tip && (!commit || holds(task.repo, commit, tip)) ? tip : null;
  };
  const cleared = on !== null && !links.some((l) => l.id === on.id);
  if (on && (below === 'merged' || cleared)) {
    const merge = below === 'merged' ? q.pr(db, on.id)!.merge_commit : null;
    if (below === 'merged' && !merge) return;
    const tip = fetch() ? baseWith(merge) : null;
    if (tip) addMove(db, task.id, null, tip);
    return;
  }
  // Merged by hand, with no PR into the base: it is there once its work is. What this repository has of the base may be old, or from another repository, so it is asked again after a fetch.
  const byHand = () => (on && mergedInto(db, on, true) ? baseWith(null) : null);
  if (byHand() && fetch()) {
    const tip = byHand();
    if (tip) return addMove(db, task.id, null, tip);
  }
  if (below === 'closed') return;
  // A task linked while this one runs: it builds on that one's branch once that is out, unless it stands on another already that the new one does not hold.
  const next = standing(db, task, links);
  if (next.on && next.on !== m.on_task && !next.waits.includes(next.on) && (!on || holdsBranch(db)(next.on, on.id))) {
    return addMove(db, task.id, next.on, lastConverged(db, q.task(db, next.on)!)!);
  }
  if (!on) return;
  const target = lastConverged(db, on);
  if (!target || target === m.target || checkedOnly(db, on, m.target, target)) return;
  addMove(db, task.id, m.on_task, target);
}

/**
 * Settles the latest move once the converged commit stands where it asks and
 * GitHub has nothing older: the PR, as one poll showed it, or, with no PR, the
 * branch. headThere reads that branch's head: null when there is none, and
 * undefined when that cannot be told now.
 */
export function settleMove(db: DB, task: TaskRow, commit: string, headThere: () => string | null | undefined): void {
  const m = moveOf(db, task.id);
  if (!m || m.settled_at || rebaseOwed(db, task, commit) || !standsOn(db, task, m, commit)) return;
  const pr = q.pr(db, task.id);
  if (pr) {
    if (pr.state !== 'OPEN' || !pr.polled_at || pr.polled_at < m.at || pr.head_oid !== commit || pr.base_ref !== baseOf(db, task).want) return;
  } else {
    const head = headThere();
    if (head !== null && head !== commit) return;
  }
  run(db, 'UPDATE stack_moves SET settled_at = ? WHERE id = ?', now(), m.id);
  logEvent(db, 'stack', `${task.id} stands on ${m.on_task ? `${m.on_task}'s branch` : 'its own base'} at ${m.target.slice(0, 10)}, as GitHub shows`, { task: task.id });
}
