// Recurring tasks (callboard schedule): a saved brief that the watcher
// queues as a task of its initiative at each due time, with the window the
// run covers filled in ({{since}}, {{until}}, {{previous}}).
//
// - No pile-ups: while the last run's task is open, a due time queues
//   nothing and is recorded as skipped. A due time missed while nothing ran
//   (the watcher stopped) runs once on the next pass, covering the ones
//   missed with it, unless the schedule catches up all of them, one at a
//   time.
// - The window never skips or overlaps: a run covers from the end of the
//   last successful run's window to its own due time, so a run that fails
//   leaves its window to the next.
// - A run's pull request follows the schedule's policy: it waits for the
//   developer (review), or Callboard merges it once the run reports done
//   and its checks pass (auto-merge), unless the run asked the developer
//   anything (auto-merge-unless-asked). Callboard merges with gh, bound to
//   the head it checked, never forcing anything, then closes the task.
//
// The rules that need no database (due times, the brief, the briefing's
// section) are in src/core/schedule.ts.
import { existsSync } from 'node:fs';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { closeTask } from './close.ts';
import { renameHolds } from './renamemoves.ts';
import { setReaders } from './docs.ts';
import { TmuxTimeout } from './adapters/tmux.ts';
import { type Ctx, hasAuthor, taskSnapshot } from './engine.ts';
import { getTemplate, planTask, repoRoot, shapeOf, startTask, type TemplateRole } from './launch.ts';
import { journalState } from './followup.ts';
import { measuredFrom, stackHold } from './stackwork.ts';
import { remoteOf } from './derive.ts';
import { previousReportFile } from './paths.ts';
import { GithubPending, githubStep, letPending, settleWrites, startWrite, writeError, writeOf } from './github.ts';
import { mergeLacks } from './cigate.ts';
import { lineReader } from './mergeline.ts';
import { ciDecides } from './prefs.ts';
import { githubHead, githubSlug } from './privacy.ts';
import { pollAgain, prHold, readyWanted, unapproved, unsettledChecks } from './prwatch.ts';
import { SCHEDULE_ORIGIN, notReadyReason } from './queue.ts';
import { all, one, q, run, type PrRow, type TaskRow } from './store.ts';
import { claimBranch, defaultBranch, freeBranch, nextTaskId } from './tasks.ts';
import type { AttentionItem } from './view.ts';
import {
  PLACEHOLDERS, cadenceText, changeCadence, dateStart, dueBy, dueDate, editedCadence, fillBrief, nextDueOf, runBranch, runName, runTitle, scheduleNameProblem, unknownPlaceholders,
  type Cadence, type CatchUp, type Due, type DueState, type Every, type PrPolicy, type RunWindow, type ScheduledCtx,
} from './core/schedule.ts';

export interface ScheduleRow {
  id: number;
  initiative_id: string;
  name: string;
  title: string;
  brief: string;
  every: Every;
  on_day: number | null;
  at_min: number;
  tz: string;
  template: string;
  repo: string;
  base: string | null;
  branch_prefix: string;
  model: string | null;
  pr_policy: PrPolicy;
  start: number;
  catch_up: CatchUp;
  readers_json: string;
  since: string;
  counts_from: string;
  owed_json: string;
  brief_changed_at: string | null;
  paused_at: string | null;
  removed_at: string | null;
  created_at: string;
}

export interface RunRow {
  id: number;
  schedule_id: number;
  due_at: string;
  /** The schedule's zone when the run came due; null only for a row an earlier version wrote since the upgrade. */
  tz: string | null;
  since: string;
  until: string;
  missed: number;
  status: 'queued' | 'skipped' | 'error' | 'succeeded' | 'failed';
  task_id: string | null;
  reason: string | null;
  merge_head: string | null;
  merge_error: string | null;
  merged_at: string | null;
  bare_head: string | null;
  bare_since: string | null;
  previous: string | null;
  previous_report: number | null;
  at: string;
  settled_at: string | null;
}

/** A schedule's id as shown: S<n>. */
export const scheduleId = (id: number) => `S${id}`;

export function cadenceOf(s: ScheduleRow): Cadence {
  return { every: s.every, on: s.on_day, at: s.at_min, tz: s.tz };
}

/** A run's due date, in the zone it came due in: the date its task's title and branch have, whatever the schedule's zone is now. */
const runDate = (s: ScheduleRow, r: RunRow) => dueDate(Date.parse(r.due_at), r.tz ?? s.tz);

/** The workspace a schedule belongs to: its initiative's. */
export function workspaceOf(db: DB, s: ScheduleRow): string {
  return q.initiative(db, s.initiative_id)?.client ?? '';
}

/** The schedules not removed, of one workspace or every one, oldest first. */
export function schedulesOf(db: DB, client?: string | null, o: { removed?: boolean } = {}): ScheduleRow[] {
  return all<ScheduleRow & { client: string }>(db,
    `SELECT s.*, i.client FROM schedules s JOIN initiatives i ON i.id = s.initiative_id ${o.removed ? '' : 'WHERE s.removed_at IS NULL'} ORDER BY s.id`)
    .filter((s) => !client || s.client === client);
}

/**
 * The schedule a name (or S<n>) names, among the schedules not removed of
 * the workspace, or of every workspace when none is given. Throws, saying
 * why, when none does or a name is ambiguous.
 */
export function findSchedule(db: DB, ref: string, client?: string | null): ScheduleRow {
  const m = /^S(\d+)$/.exec(ref);
  const found = schedulesOf(db, client).filter((s) => (m ? s.id === Number(m[1]) : s.name === ref));
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new Error(`${found.length} workspaces have a schedule named ${ref} (${found.map((s) => workspaceOf(db, s)).join(', ')}): name the workspace with --workspace`);
  const names = schedulesOf(db, client).map((s) => s.name);
  throw new Error(`no schedule ${ref}${client ? ` in workspace ${client}` : ''}${names.length ? `; there ${names.length === 1 ? 'is' : 'are'} ${names.join(', ')}` : '; callboard schedule add makes one'}`);
}

export const runsOf = (db: DB, scheduleId: number) => all<RunRow>(db, 'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY due_at, id', scheduleId);

/** The run a task was queued for, with its schedule, or undefined for a task no schedule queued. */
export function runOfTask(db: DB, taskId: string): { r: RunRow; s: ScheduleRow } | undefined {
  const r = one<RunRow>(db, 'SELECT * FROM schedule_runs WHERE task_id = ?', taskId);
  const s = r ? one<ScheduleRow>(db, 'SELECT * FROM schedules WHERE id = ?', r.schedule_id) : undefined;
  return r && s ? { r, s } : undefined;
}

/** How a run stands: settled, or read from its task while the task is open. */
export type RunState = 'skipped' | 'error' | 'running' | 'succeeded' | 'failed';

export function runState(db: DB, r: RunRow): RunState {
  if (r.status !== 'queued') return r.status;
  const t = r.task_id ? q.task(db, r.task_id) : undefined;
  if (!t) return 'failed';
  if (t.closed_at) return t.outcome === 'converged' || t.outcome === 'finished' ? 'succeeded' : 'failed';
  const report = q.currentReport(db, t.id);
  if (report) return report.outcome === 'no-go' ? 'failed' : 'succeeded';
  if (q.pr(db, t.id)?.state === 'MERGED') return 'succeeded';
  return 'running';
}

/** The latest run whose task is still open, if any: while there is one, no other run is queued. */
function openRun(db: DB, s: ScheduleRow): RunRow | undefined {
  return all<RunRow>(db, "SELECT r.* FROM schedule_runs r JOIN tasks t ON t.id = r.task_id WHERE r.schedule_id = ? AND t.closed_at IS NULL ORDER BY r.due_at DESC", s.id)[0];
}

/** The last run that succeeded before the due time, if any. */
function lastSucceeded(db: DB, s: ScheduleRow, before: string): RunRow | undefined {
  return all<RunRow>(db, "SELECT * FROM schedule_runs WHERE schedule_id = ? AND task_id IS NOT NULL AND due_at < ? ORDER BY due_at DESC", s.id, before)
    .find((r) => runState(db, r) === 'succeeded');
}

/** Longest report {{previous}} carries; a longer one is whole in the file the run's sessions are given (previousReport). */
const PREVIOUS_REPORT_MAX = 4096;

/**
 * The last successful run, in words, for the {{previous}} of the run whose
 * task is reader: its task and due date, its PR, and its report; and which
 * report that is.
 */
function previousText(db: DB, s: ScheduleRow, r: RunRow, reader: string): { text: string; report: number | null } {
  const parts = [`${r.task_id} (due ${runDate(s, r)}, covering ${r.since} to ${r.until})`];
  const pr = r.task_id ? q.pr(db, r.task_id) : undefined;
  if (pr) parts.push(`its pull request: ${pr.url}${pr.state ? ` (${pr.state.toLowerCase()})` : ''}`);
  const report = r.task_id ? one<{ id: number; text: string }>(db, "SELECT id, text FROM reports WHERE task_id = ? AND outcome = 'done' ORDER BY id DESC LIMIT 1", r.task_id) : undefined;
  if (report) {
    const { text } = report;
    parts.push(`its report:\n${text.length > PREVIOUS_REPORT_MAX
      ? `${text.slice(0, PREVIOUS_REPORT_MAX)}\n[… the first ${PREVIOUS_REPORT_MAX} of ${text.length} characters. The whole report is in ${previousReportFile(reader)}. Read that whole file before you start.]`
      : text.trimEnd()}`);
  }
  return { text: parts.join('; '), report: report?.id ?? null };
}

/** The window a run due at until covers: from the end of the last successful run's, or the schedule's start; and that run, if any. */
function windowFor(db: DB, s: ScheduleRow, until: string): { since: string; until: string; last: RunRow | undefined } {
  const last = lastSucceeded(db, s, until);
  return { since: last ? last.until : s.since, until, last };
}

/**
 * What a queued run was told of the run before it, and the report that is
 * from: as kept when it was queued, so nothing done to that run's task since
 * changes it. A run queued before that was kept is looked up as it stands.
 */
function previousOf(db: DB, s: ScheduleRow, r: RunRow): { text: string | null; report: number | null } {
  if (r.previous !== null) return { text: r.previous || null, report: r.previous_report };
  const last = windowFor(db, s, r.due_at).last;
  return last ? previousText(db, s, last, r.task_id!) : { text: null, report: null };
}

/** The whole report of the run before a scheduled run, as it was given, and the file its sessions read it in; null when their brief shows all of it, or the task is no schedule's. */
export function previousReport(db: DB, taskId: string): { file: string; text: string } | null {
  const x = runOfTask(db, taskId);
  const id = x && previousOf(db, x.s, x.r).report;
  const text = id ? one<{ text: string }>(db, 'SELECT text FROM reports WHERE id = ?', id)?.text : undefined;
  return text !== undefined && text.length > PREVIOUS_REPORT_MAX ? { file: previousReportFile(taskId), text } : null;
}

/** The role that runs the routine, whose model --model sets: the worker of a solo template, else the author. */
function runningRole(template: string, db: DB): TemplateRole {
  return shapeOf(getTemplate(db, template)) === 'solo' ? 'worker' : 'author';
}

/** What the briefing of a scheduled run's session says about its schedule; null for a task no schedule queued. */
export function scheduledCtx(db: DB, taskId: string): ScheduledCtx | null {
  const x = runOfTask(db, taskId);
  if (!x) return null;
  let solo = false;
  try {
    solo = runningRole(x.s.template, db) === 'worker';
  } catch {
    solo = false;
  }
  return {
    schedule: x.s.name, cadence: cadenceText(cadenceOf(x.s)), due: runDate(x.s, x.r),
    window: { since: x.r.since, until: x.r.until, previous: previousOf(db, x.s, x.r).text },
    policy: x.s.pr_policy, solo, missed: x.r.missed,
  };
}

// ---------------------------------------------------------------- the pass

/**
 * The watcher's step: for each schedule, settle the runs whose tasks closed,
 * merge what its policy lets Callboard merge, and act on a due time that came.
 * One schedule's failure is logged and stops no other.
 */
export function schedulePass(c: Ctx): void {
  settleMerges(c);
  for (const s of schedulesOf(c.db, null, { removed: true })) {
    try {
      settle(c, s);
      for (const r of all<RunRow>(c.db, "SELECT r.* FROM schedule_runs r JOIN tasks t ON t.id = r.task_id WHERE r.schedule_id = ? AND r.status = 'queued' AND t.closed_at IS NULL", s.id)) mergeStep(c, s, r);
      settle(c, s);
      const ini = q.initiative(c.db, s.initiative_id);
      // While a rename has still to move the workspace's folders, its run could not start, and nothing would start it later: the due time waits.
      if (!s.removed_at && !s.paused_at && ini?.lifecycle === 'active' && !renameHolds(c.db, ini.client)) dueStep(c, s);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
      // GitHub has not answered yet: a later pass goes on.
      if (e instanceof GithubPending) continue;
      logEvent(c.db, 'error', `schedule ${s.name}: ${(e as Error).message}`);
      c.out(`error in schedule ${s.name}: ${(e as Error).message}`);
    }
  }
}

/** A queued run whose task closed takes the task's outcome. */
function settle(c: Ctx, s: ScheduleRow): void {
  for (const r of all<RunRow & { outcome: string | null; closed_at: string }>(c.db,
    "SELECT r.*, t.outcome, t.closed_at FROM schedule_runs r JOIN tasks t ON t.id = r.task_id WHERE r.schedule_id = ? AND r.status = 'queued' AND t.closed_at IS NOT NULL", s.id)) {
    const ok = r.outcome === 'converged' || r.outcome === 'finished';
    run(c.db, 'UPDATE schedule_runs SET status = ?, reason = ?, settled_at = ? WHERE id = ?', ok ? 'succeeded' : 'failed', `${r.task_id} closed as ${r.outcome}`, now(), r.id);
    logEvent(c.db, 'schedule', `${s.name}: the run due ${runDate(s, r)} ${ok ? 'succeeded' : 'failed'}: ${r.task_id} closed as ${r.outcome}`, { task: r.task_id });
  }
}

/** What decides the schedule's due times. */
function dueState(db: DB, s: ScheduleRow): DueState {
  const last = one<{ due_at: string }>(db, 'SELECT due_at FROM schedule_runs WHERE schedule_id = ? ORDER BY due_at DESC LIMIT 1', s.id);
  return { cadence: cadenceOf(s), countsFrom: Date.parse(s.counts_from), last: last ? Date.parse(last.due_at) : null, owed: (JSON.parse(s.owed_json) as { at: string; tz: string }[]).map((d) => ({ at: Date.parse(d.at), tz: d.tz })) };
}

/**
 * A due time that came: the run queued, skipped while the last run's task is
 * open, or, catching up all, the oldest due time waiting its turn.
 */
function dueStep(c: Ctx, s: ScheduleRow): void {
  const db = c.db;
  const state = dueState(db, s);
  const t = nowMs();
  const open = openRun(db, s);
  if (s.catch_up === 'all') {
    // Every due time runs, in turn: the next waits while a run's task is open.
    if (open) return;
    const next = nextDueOf(state);
    if (next.at <= t) queueRun(c, s, next, 0);
    return;
  }
  const due = dueBy(state, t);
  if (!due.length) return;
  const { at, tz } = due[due.length - 1]!;
  const missed = due.length - 1;
  if (open) {
    const w = windowFor(db, s, new Date(at).toISOString());
    run(db, "INSERT INTO schedule_runs (schedule_id, due_at, tz, since, until, missed, status, reason, at) VALUES (?, ?, ?, ?, ?, ?, 'skipped', ?, ?)",
      s.id, w.until, tz, w.since, w.until, missed, open.task_id, now());
    logEvent(db, 'schedule', `${s.name}: the run due ${dueDate(at, tz)} was skipped: ${open.task_id}, its last run, is still open`, { task: open.task_id });
    c.out(`schedule ${s.name}: skipped the run due ${dueDate(at, tz)}; ${open.task_id} is still open`);
    return;
  }
  queueRun(c, s, { at, tz }, missed);
}

/** Queues the run due at: its task added, planned, and started if the schedule says so; or an error recorded. */
function queueRun(c: Ctx, s: ScheduleRow, { at, tz }: Due, missed: number): void {
  const db = c.db;
  const date = dueDate(at, tz);
  const w = windowFor(db, s, new Date(at).toISOString());
  let id: string;
  try {
    if (!existsSync(s.repo)) throw new Error(`its repository, ${s.repo}, is not there any more`);
    const repo = repoRoot(s.repo);
    getTemplate(db, s.template);
    id = nextTaskId(db, s.initiative_id);
    const branch = githubStep(`branch:${s.id}:${at}`, { what: `asking origin for a branch name schedule ${s.name} can use` }, () => freeBranch(db, repo, runBranch(s.branch_prefix, date)));
    const base = s.base ?? defaultBranch(repo);
    const previous = w.last ? previousText(db, s, w.last, id) : null;
    tx(db, () => {
      claimBranch(db, repo, branch);
      run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, base, title, name, origin, brief, created_at, template, idea, held_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
        id, s.initiative_id, repo, branch, base, runTitle(s.title, date), runName(s.name, date), `${SCHEDULE_ORIGIN}${s.name}`, fillBrief(s.brief, { since: w.since, until: w.until, previous: previous?.text ?? null }), now(), s.template);
      run(db, 'INSERT OR IGNORE INTO repos (initiative_id, path) VALUES (?, ?)', s.initiative_id, repo);
      setReaders(db, id, JSON.parse(s.readers_json) as string[]);
      run(db, "INSERT INTO schedule_runs (schedule_id, due_at, tz, since, until, missed, status, task_id, previous, previous_report, at) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?)",
        s.id, w.until, tz, w.since, w.until, missed, id, previous?.text ?? '', previous?.report ?? null, now());
      logEvent(db, 'schedule', `${id} queued by schedule ${s.name} for its run due ${date}, covering ${w.since} to ${w.until}${missed ? ` (and ${missed} missed due time${missed === 1 ? '' : 's'})` : ''}`, { task: id });
    });
  } catch (e) {
    letPending(e);
    const why = (e as Error).message.split('\n')[0]!;
    run(db, "INSERT INTO schedule_runs (schedule_id, due_at, tz, since, until, missed, status, reason, at) VALUES (?, ?, ?, ?, ?, ?, 'error', ?, ?)",
      s.id, w.until, tz, w.since, w.until, missed, why, now());
    logEvent(db, 'schedule', `${s.name}: no task was queued for the run due ${date}: ${why}`);
    c.out(`schedule ${s.name}: could not queue the run due ${date}: ${why}`);
    return;
  }
  const what = startRun(c, s, id);
  logEvent(db, 'schedule', `${id}: ${what}`, { task: id });
  c.out(`schedule ${s.name} queued ${id} for its run due ${date}: ${what}`);
}

/** Plans the run's task from the schedule's template and model, and starts it when the schedule says so and it is [ready]. */
function startRun(c: Ctx, s: ScheduleRow, taskId: string): string {
  try {
    const role = runningRole(s.template, c.db);
    planTask(c.db, taskId, { template: s.template, models: s.model ? { [role]: s.model } : {} });
  } catch (e) {
    return `queued, not planned: ${(e as Error).message.split('\n')[0]}. To plan it: callboard plan ${taskId}`;
  }
  if (!s.start) return `planned and [ready]; the schedule leaves starting it to you: callboard start ${taskId}`;
  const why = notReadyReason(c.db, q.task(c.db, taskId)!);
  if (why) return `planned, not started: ${why}`;
  const results = startTask(c.db, c.adapter, taskId, undefined, { via: 'start', by: { by: 'callboard' } });
  return results.map((r) => `${r.participant}: ${r.outcome}`).join('; ');
}

// ---------------------------------------------------------------- merging

/** Where a run's PR stands under an auto-merge policy: what Callboard does next, and why. */
export type MergeStand =
  | { act: 'wait'; why: string }
  | { act: 'hold'; why: string; pr: PrRow | null; foreign?: boolean; /** What the developer can do besides merging it. */ fix?: string }
  | { act: 'merge'; pr: PrRow }
  | { act: 'close'; why: string };

/** Whether the run asked the developer anything (a pr-body question is the review's, not the run's). */
function askedDuringRun(db: DB, taskId: string): boolean {
  return one(db, "SELECT 1 FROM questions WHERE task_id = ? AND kind IS NULL AND status != 'withdrawn'", taskId) !== undefined;
}

/** How long a PR head with no check reported on it waits before Callboard merges it: a CI that registers its checks late is not read as having none. */
export const BARE_HEAD_WAIT_MS = 10 * 60_000;

/**
 * What Callboard does with an auto-merge run's PR now. Reads the database,
 * the task's thread, and its git history, never GitHub. The PR must be the
 * run's own (its head the task's branch in the PR's repository, its base the
 * task's base), its checks must all have succeeded, or none reported for a
 * while, and a pair run's journal entry must be closed in the head to merge.
 * Where CI runs the full check, a pair run also needs it passed on this head
 * and the base as polled (mergeLacks).
 */
export function mergeStand(c: Ctx, s: ScheduleRow, r: RunRow, t: TaskRow): MergeStand {
  const db = c.db;
  const asked = q.openQuestions(db, t.id).filter((x) => x.kind === null);
  if (asked.length) return { act: 'wait', why: `waits for your answer to ${asked.map((x) => `Q${x.id}`).join(', ')}` };
  const pr = q.pr(db, t.id) ?? null;
  // A PR read from GitHub that is not the run's comes first, whatever else holds it: what needs fixing is the record or the PR.
  const foreign = pr?.state && pr.head_oid ? notTheRuns(t, pr) : null;
  if (pr && foreign) return { act: 'hold', why: foreign, pr, foreign: true };
  if (s.pr_policy === 'auto-merge-unless-asked' && askedDuringRun(db, t.id)) {
    return { act: 'hold', why: `the run asked you a question, so ${pr ? `PR #${pr.number}` : 'its work'} waits for you, as under review`, pr };
  }
  const snap = taskSnapshot(c, t);
  let converged: string | null = null;
  if (snap.solo) {
    const report = q.currentReport(db, t.id);
    if (!report) return { act: 'wait', why: 'the run has not reported yet' };
    if (report.outcome === 'no-go') return { act: 'wait', why: 'the run reported no-go; it stays open for you' };
  } else {
    if (snap.prediction.next !== 'converged') return { act: 'wait', why: 'its review has not converged' };
    converged = snap.prediction.commit;
  }
  if (!pr) return snap.solo ? { act: 'close', why: 'the run reported done and opened no pull request: nothing to merge' } : { act: 'wait', why: 'its PR is not open yet' };
  if (!pr.state || !pr.head_oid) return { act: 'wait', why: `PR #${pr.number} has not been read from GitHub yet` };
  // The worker names the PR it records: only the run's own branch, into the task's base, is the run's work, merged or not (checked above).
  if (pr.state === 'MERGED') return { act: 'close', why: `PR #${pr.number} merged` };
  if (pr.state === 'CLOSED') return { act: 'hold', why: `PR #${pr.number} was closed without merging`, pr };
  // Merged, though GitHub's read does not show it yet (or it waits in a merge queue): never merged twice.
  if (r.merged_at && r.merge_head === pr.head_oid) return { act: 'wait', why: `Callboard merged PR #${pr.number}, which GitHub does not show as merged yet` };
  // A read asked for and not made yet: a merge or a push of Callboard's ended since the last one, so what it said may no longer hold.
  if (!pr.due_at) return { act: 'wait', why: `PR #${pr.number} is to be read again first` };
  // Nor on what is older than a read GitHub has not answered yet.
  if (pr.poll_started_at) return { act: 'wait', why: `GitHub has not answered the read of PR #${pr.number} begun at ${pr.poll_started_at} yet` };
  // What a failed read left is stale: nothing merges on it.
  if (pr.error) return { act: 'wait', why: `gh could not read PR #${pr.number} on the last try: ${pr.error}` };
  if (converged) {
    if (!pr.head_oid.startsWith(converged) && !converged.startsWith(pr.head_oid)) return { act: 'wait', why: `PR #${pr.number}'s head is not the converged commit yet` };
    // Once the PR is open, the author closes the journal entry, and the convergence carries over to that commit (src/carry.ts) or the reviewer converges on it: the PR merges with the close.
    if (journalState(t.repo, measuredFrom(db, t, converged), converged, pr.number).kind === 'open') return { act: 'wait', why: `its journal entry is not closed in PR #${pr.number}'s head yet` };
  }
  const below = stackHold(db, t);
  if (below) return { act: 'wait', why: `PR #${pr.number} is not to merge yet: ${below}` };
  if (unapproved(db, pr)) return { act: 'wait', why: `waits for your approval of the title and body of PR #${pr.number}` };
  if (pr.draft && readyWanted(db, t.id)) return { act: 'wait', why: `PR #${pr.number} is a draft until Callboard marks it ready, as you asked` };
  if (pr.draft) return { act: 'hold', why: prHold(db, pr)!, pr };
  if (pr.review_decision === 'CHANGES_REQUESTED') return { act: 'hold', why: `a reviewer requested changes on PR #${pr.number}`, pr };
  if (pr.checks === 'failing') return { act: 'hold', why: `PR #${pr.number}'s checks fail`, pr };
  if (pr.checks === 'pending') return { act: 'wait', why: `PR #${pr.number}'s checks are running` };
  const unsettled = unsettledChecks(pr);
  if (unsettled.length) return { act: 'hold', why: `PR #${pr.number}'s checks did not all succeed: ${unsettled.map((u) => `${u.name} ${u.result.toLowerCase().replaceAll('_', ' ')}`).join(', ')}`, pr };
  // Before what CI lacks: none of its runs is coming while the PR conflicts.
  if (pr.mergeable === 'CONFLICTING') return { act: 'hold', why: `PR #${pr.number} conflicts with its base`, pr };
  // Where CI runs a pair run's full check, neither green checks, which may be of an older base, nor their absence say it passed.
  const lacks = snap.solo ? null : mergeLacks(db, t, pr);
  if (lacks) return lacks.moved ? { act: 'hold', why: lacks.why, pr, fix: lacks.fix } : { act: 'wait', why: lacks.why };
  if (pr.checks !== 'passing') {
    if (r.bare_head !== pr.head_oid || !r.bare_since) return { act: 'wait', why: `no check has reported on PR #${pr.number}'s head yet` };
    const by = bareDeadline(r);
    if (nowMs() < by) return { act: 'wait', why: `no check has reported on PR #${pr.number}'s head yet; with none by ${new Date(by).toISOString()}, Callboard merges it` };
    // Only a read from after the wait shows no check came: an older one may predate a check that did.
    if (!pr.polled_at || Date.parse(pr.polled_at) < by) return { act: 'wait', why: `no check had reported on PR #${pr.number}'s head by ${new Date(by).toISOString()}; Callboard reads it again before it merges` };
  }
  if (pr.mergeable !== 'MERGEABLE') return { act: 'wait', why: `GitHub has not said whether PR #${pr.number} can merge` };
  if (r.merge_error && r.merge_head === pr.head_oid) return { act: 'hold', why: `merging PR #${pr.number} failed: ${r.merge_error}`, pr };
  // Its text approved, it has a place in the merge line, and Callboard's own merges keep to that order too.
  const line = lineReader(c, clientOfTask(db, t))(t.id);
  if (line && line.kind !== 'next') return { act: 'wait', why: `PR #${pr.number} is not the one that merges next: ${line.text} (the order: callboard merge; to move it: callboard merge first ${t.id})` };
  return { act: 'merge', pr };
}

const clientOfTask = (db: DB, t: TaskRow) => q.initiative(db, t.initiative_id)!.client;

/** When the wait for a check on a head no check reported on ends. */
const bareDeadline = (r: RunRow) => Date.parse(r.bare_since ?? '') + BARE_HEAD_WAIT_MS;

/**
 * Why the PR is not the run's, or null when it is: its head is the task's
 * branch in the GitHub repository the task's checkout fetches from, and its
 * base the task's base, as last polled. A repository Callboard cannot name
 * on GitHub is not a match: the worker names the PR it records.
 */
function notTheRuns(t: TaskRow, pr: PrRow): string | null {
  const slug = githubSlug(remoteOf(t.repo));
  if (!slug) return `${t.repo}'s origin is not a GitHub repository Callboard can name, so it cannot tell PR #${pr.number} (${pr.repo}) is this run's`;
  if (pr.repo.toLowerCase() !== slug.toLowerCase()) return `PR #${pr.number} is in ${pr.repo}, not the run's repository ${slug}`;
  if (!pr.head_repo || !pr.head_ref || !pr.base_ref) return `GitHub did not say which branch PR #${pr.number} is from and into, so Callboard cannot tell it is this run's`;
  if (pr.head_repo.toLowerCase() !== slug.toLowerCase() || pr.head_ref !== t.branch) return `PR #${pr.number} is from ${pr.head_ref} on ${pr.head_repo}, not the run's branch ${t.branch} on ${slug}`;
  if (pr.base_ref !== t.base) return `PR #${pr.number} merges into ${pr.base_ref}, not the run's base ${t.base}`;
  return null;
}

/** The command that merges a run's PR, bound to the head Callboard checked: the one Callboard runs, and the one to run by hand. */
export function mergeArgs(pr: PrRow): string[] {
  return ['pr', 'merge', pr.url, '--squash', '--match-head-commit', pr.head_oid ?? ''];
}

/** How long Callboard tries again, quietly, to close a run's task it may close, before it tells the developer. */
const CLOSE_PATIENCE_MS = 10 * 60_000;

/** What a merge was for: its run, and the head it was bound to. */
interface MergeCtx {
  run: number;
  schedule: string;
  policy: string;
  number: number;
  head: string;
}

/**
 * Records the outcome of each merge that ended, of one task or of all. The PR
 * is read again at once whatever it was: a merge whose answer was lost may
 * have gone through, and is tried again only once that read says the PR is
 * still open, on the same head.
 */
function settleMerges(c: Ctx, taskId: string | null = null): void {
  settleWrites(c.db, ['merge'], taskId, (r, end, finish) => {
    const x = JSON.parse(r.ctx_json!) as MergeCtx;
    const task = r.task_id!;
    finish(() => {
      pollAgain(c.db, 'task_id = ?', task);
      if (end.code === 0) {
        run(c.db, 'UPDATE schedule_runs SET merge_head = ?, merge_error = NULL, merged_at = ? WHERE id = ?', x.head, now(), x.run);
        logEvent(c.db, 'schedule-merge', `Callboard merged PR #${x.number} at ${x.head.slice(0, 10)} (schedule ${x.schedule}, ${x.policy})`, { task });
        c.out(`schedule ${x.schedule}: merged PR #${x.number} of ${task}`);
        return;
      }
      if (end.how === 'gone') {
        logEvent(c.db, 'schedule-merge', `merging PR #${x.number} was interrupted; Callboard reads the PR again first`, { task });
        return;
      }
      const why = writeError('gh pr merge', end);
      run(c.db, 'UPDATE schedule_runs SET merge_head = ?, merge_error = ? WHERE id = ?', x.head, why, x.run);
      logEvent(c.db, 'schedule-merge', `merging PR #${x.number} failed: ${why}`, { task });
      c.out(`schedule ${x.schedule}: merging PR #${x.number} of ${task} failed: ${why}`);
    });
  });
}

/**
 * Whether the PR's base moved since it was last polled, read from GitHub
 * just before a merge that rests on that base (mergeLacks): the PR is then
 * read again first, as it is when GitHub will not say. Only where CI runs
 * the full check; throws GithubPending while GitHub has not answered.
 */
function baseMoved(c: Ctx, t: TaskRow, pr: PrRow): boolean {
  if (!hasAuthor(c.db, t.id) || !ciDecides(c.db, t)) return false;
  try {
    const tip = githubStep(`merge-base:${t.id}:${pr.polled_at}`, { what: `reading ${pr.base_ref}'s tip before merging PR #${pr.number}`, task: t.id }, () => githubHead(pr.repo, pr.base_ref!, t.repo));
    if (tip === pr.base_oid) return false;
  } catch (e) {
    letPending(e);
  }
  pollAgain(c.db, 'task_id = ?', t.id);
  return true;
}

function mergeStep(c: Ctx, s: ScheduleRow, r: RunRow): void {
  if (s.pr_policy === 'review') return;
  if (writeOf(c.db, r.task_id!)) return;
  const t = q.task(c.db, r.task_id!)!;
  // A head with no check reported on it starts the wait before Callboard merges it.
  const pr = q.pr(c.db, t.id);
  if (pr?.state === 'OPEN' && pr.head_oid && pr.checks === 'none' && r.bare_head !== pr.head_oid) {
    run(c.db, 'UPDATE schedule_runs SET bare_head = ?, bare_since = ? WHERE id = ?', pr.head_oid, now(), r.id);
    r = { ...r, bare_head: pr.head_oid, bare_since: now() };
  }
  // Its wait over, a head no check reported on is read again on the next pass, whatever the poll interval, and merges only on that read.
  // A read that failed since keeps the watcher's own retry time, so an outage does not read the PR on every pass.
  if (pr?.state === 'OPEN' && pr.checks === 'none' && !pr.error && pr.due_at !== null && r.bare_head === pr.head_oid && nowMs() >= bareDeadline(r) && (!pr.polled_at || Date.parse(pr.polled_at) < bareDeadline(r))) {
    pollAgain(c.db, 'task_id = ?', t.id);
  }
  const st = mergeStand(c, s, r, t);
  if (st.act === 'merge') {
    if (baseMoved(c, t, st.pr)) return;
    startWrite(c.db, {
      task: t.id, step: 'merge', what: `merging PR #${st.pr.number} of ${t.id}`,
      ctx: { run: r.id, schedule: s.name, policy: s.pr_policy, number: st.pr.number, head: st.pr.head_oid! } satisfies MergeCtx,
      command: () => ({ file: 'gh', args: mergeArgs(st.pr) }),
    });
    settleMerges(c, t.id);
    return;
  }
  if (st.act !== 'close') return;
  const res = closeTask(c, t, { reason: `scheduled run of ${s.name}: ${st.why}`, waitReady: true });
  if (res.refused.length) {
    // A worker that just reported is often still ending its turn, or turns busy after the readiness check: tried again on each pass, and raised only once it has refused for a while.
    const since = r.merged_at ?? q.currentReport(c.db, t.id)?.at ?? r.at;
    if (nowMs() - Date.parse(since) < CLOSE_PATIENCE_MS) return;
    const why = `Callboard could not close ${t.id}: ${res.refused.join('; ')}`;
    if (r.merge_error !== why) {
      run(c.db, 'UPDATE schedule_runs SET merge_error = ? WHERE id = ?', why, r.id);
      logEvent(c.db, 'schedule-merge', why, { task: t.id });
    }
    return;
  }
  c.out(`schedule ${s.name}: closed ${t.id}: ${st.why}`);
}

// ---------------------------------------------------------------- views

/** The due time the next run is for, or the next skip, for an active schedule: of several that have come, the last, or the first when each one runs. Null when paused or removed. */
export function nextDue(db: DB, s: ScheduleRow): Due | null {
  if (s.paused_at || s.removed_at) return null;
  const state = dueState(db, s);
  return (s.catch_up === 'latest' ? dueBy(state, nowMs()).at(-1) : undefined) ?? nextDueOf(state);
}

/** What the watcher does with a next due time that has come, as dueStep decides it; '' for one still to come. */
function dueNote(db: DB, s: ScheduleRow, next: number): string {
  if (next > nowMs()) return '';
  const open = openRun(db, s)?.task_id;
  if (!open) return ' (due now: the watcher queues it on its next pass)';
  return s.catch_up === 'all' ? ` (due now: the watcher queues it once ${open} closes)` : ` (due now, but ${open} is still open: the watcher skips it on its next pass)`;
}

/** The skips at the end of a schedule's runs: how many in a row, the last one first. */
function trailingSkips(runs: RunRow[]): RunRow[] {
  const out: RunRow[] = [];
  for (let i = runs.length - 1; i >= 0 && runs[i]!.status === 'skipped'; i--) out.push(runs[i]!);
  return out;
}

/** The due times those skips stand for: one row records the latest of the due times that came between two passes, and counts the rest. */
const skippedTimes = (skips: RunRow[]) => skips.reduce((n, r) => n + 1 + r.missed, 0);
const dueTimesText = (n: number) => `${n} due time${n === 1 ? '' : 's'}`;

export const stateWord = (s: ScheduleRow) => (s.removed_at ? 'removed' : s.paused_at ? 'paused' : 'active');

const RUN_WORDS: Record<RunState, string> = { skipped: 'skipped', error: 'not queued', running: 'running', succeeded: 'succeeded', failed: 'failed' };

/** One run, in a line: its due date, its state, and its task or reason. */
export function runLine(db: DB, s: ScheduleRow, r: RunRow): string {
  const st = runState(db, r);
  const date = runDate(s, r);
  const missed = r.missed ? `, covering ${dueTimesText(r.missed).replace('due time', 'missed due time')} too` : '';
  if (st === 'skipped') return `due ${date}: skipped${r.missed ? `, with the ${dueTimesText(r.missed)} before it` : ''}, since ${r.reason} was still open`;
  if (st === 'error') return `due ${date}: no task queued: ${r.reason}`;
  if (!r.task_id) return `due ${date}: ${RUN_WORDS[st]}: ${r.reason}`;
  const merged = r.merged_at ? '; Callboard merged its PR' : r.merge_error ? `; ${r.merge_error}` : '';
  return `due ${date}: ${r.task_id} ${RUN_WORDS[st]}${missed}${merged}`;
}

/** What one schedule is, for schedule show and the console. */
export interface ScheduleView {
  id: string;
  name: string;
  workspace: string;
  initiative: string;
  title: string;
  cadence: string;
  template: string;
  policy: PrPolicy;
  start: boolean;
  catchUp: CatchUp;
  model: string | null;
  repo: string;
  state: 'active' | 'paused' | 'removed';
  /** The next due time as YYYY-MM-DD HH:MM in its zone, and, once it has come, what the watcher does with it (dueNote). */
  next: { at: string; note: string } | null;
  last: { line: string; state: RunState; task: string | null } | null;
  /** The newest runs first. */
  runs: { line: string; state: RunState; task: string | null }[];
  skippedInARow: number;
}

function localTime(ms: number, tz: string): string {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  return `${dueDate(ms, tz)} ${f.format(new Date(ms))} ${tz}`;
}

const catchUpText = (c: CatchUp) => (c === 'all' ? 'every missed due time, in turn' : 'a missed due time once');

export function scheduleView(db: DB, s: ScheduleRow, max = 10): ScheduleView {
  const runs = runsOf(db, s.id);
  const shown = runs.slice(-max).reverse().map((r) => ({ line: runLine(db, s, r), state: runState(db, r), task: r.task_id }));
  const next = nextDue(db, s);
  return {
    id: scheduleId(s.id), name: s.name, workspace: workspaceOf(db, s), initiative: s.initiative_id, title: s.title,
    cadence: cadenceText(cadenceOf(s)), template: s.template, policy: s.pr_policy, start: !!s.start, catchUp: s.catch_up, model: s.model, repo: s.repo,
    state: stateWord(s), next: next === null ? null : { at: localTime(next.at, next.tz), note: dueNote(db, s, next.at) }, last: shown[0] ?? null, runs: shown,
    skippedInARow: skippedTimes(trailingSkips(runs)),
  };
}

/** schedule list: one line per schedule of the workspaces in view. */
export function scheduleListText(db: DB, client?: string | null): string {
  const list = schedulesOf(db, client);
  if (!list.length) return `No schedules${client ? ` in workspace ${client}` : ''}. To add one: callboard schedule add <name> --initiative I --every day|week --brief-file F`;
  return list.map((s) => {
    const v = scheduleView(db, s, 1);
    return `${v.id} ${v.name}  ${v.workspace}/${v.initiative} · ${v.cadence} · ${v.template} · PR ${v.policy}${v.start ? ' · starts itself' : ''} · ${v.state}\n` +
      `    last  ${v.last?.line ?? 'none yet'}\n` +
      `    next  ${v.next ? `${v.next.at}${v.next.note}` : `none while ${v.state}`}`;
  }).join('\n');
}

/** schedule show: one schedule, its settings, and its runs. */
export function scheduleShowText(db: DB, s: ScheduleRow): string {
  const v = scheduleView(db, s, 1000);
  const out = [
    `${v.id} ${v.name}: ${v.title}`,
    `  Workspace  ${v.workspace}, initiative ${v.initiative}, repository ${v.repo}`,
    `  Runs       ${v.cadence}, catching up ${catchUpText(v.catchUp)}`,
    `  Template   ${v.template}${v.model ? `, model ${v.model}` : ''}; ${v.start ? 'each run starts once queued' : 'each run waits [ready] for you to start it'}`,
    `  PR         ${v.policy}`,
    `  State      ${v.state}${s.paused_at ? ` since ${s.paused_at}: callboard schedule resume ${v.name}` : ''}`,
    `  Next       ${v.next ? `${v.next.at}${v.next.note}` : `none while ${v.state}`}`,
    `  Window     the next run covers from ${windowFor(db, s, new Date(nowMs()).toISOString()).since}`,
  ];
  const skips = trailingSkips(runsOf(db, s.id));
  if (skippedTimes(skips) >= 2) out.push(`  Skipped    ${dueTimesText(skippedTimes(skips))} in a row, while ${skips[0]!.reason} stayed open`);
  out.push(`  History    ${v.runs.length ? '' : 'none yet'}`);
  for (const r of v.runs) out.push(`    ${r.line}`);
  const when = s.brief_changed_at ? `last changed ${s.brief_changed_at}` : `as saved when the schedule was added, ${s.created_at}`;
  out.push('', `The brief, ${when} ({{since}}, {{until}}, and {{previous}} are filled for each run):`, s.brief);
  return out.join('\n');
}

/** What keeps Callboard from merging an auto-merge run's PR, or from closing its task; null when it is only to be closed, which the next pass does. */
function unmergedLine(c: Ctx, s: ScheduleRow, r: RunRow, t: TaskRow): string | null {
  // As mergeStep does: while a write of the task's is under way, nothing else decides.
  const write = writeOf(c.db, t.id);
  if (write) return `not merged yet: ${write.what}, begun at ${write.started_at}, is not settled yet`;
  let st: MergeStand;
  try {
    st = mergeStand(c, s, r, t);
  } catch (e) {
    // What it reads of the repository can fail; the rest of status stands.
    return `whether its PR can merge is not known: ${(e as Error).message.split('\n')[0]}`;
  }
  if (st.act === 'wait') return `not merged yet: ${st.why}`;
  if (st.act === 'hold') return `not merged by itself: ${st.why}`;
  // It may still wait there for GitHub to say whether the base moved (baseMoved).
  if (st.act === 'merge') return `not merged yet: nothing is known to hold PR #${st.pr.number}; Callboard's next pass takes it up`;
  return r.merge_error;
}

/**
 * What status says on a scheduled run's task: which schedule queued it and
 * the window it covers, why its PR is not merged yet under an auto-merge
 * policy, and the due times skipped while it stayed open.
 */
export function taskScheduleLines(c: Ctx, t: TaskRow): string[] {
  const { db } = c;
  const taskId = t.id;
  const x = runOfTask(db, taskId);
  if (!x) return [];
  const out = [`Run of schedule ${x.s.name}, due ${runDate(x.s, x.r)}, covering ${x.r.since} to ${x.r.until}; PR ${x.s.pr_policy}`];
  const unmerged = x.s.pr_policy === 'review' ? null : unmergedLine(c, x.s, x.r, t);
  if (unmerged) out.push(unmerged);
  const skipped = all<RunRow>(db, "SELECT * FROM schedule_runs WHERE schedule_id = ? AND status = 'skipped' AND reason = ? ORDER BY due_at", x.s.id, taskId);
  if (skipped.length) {
    const n = skippedTimes(skipped);
    out.push(`Skipped ${dueTimesText(n)}, the last due ${runDate(x.s, skipped.at(-1)!)}, since this task was still open; close it to let the next run queue`);
  }
  return out;
}

/**
 * Attention's schedule items: a run Callboard could not queue, two or more
 * due times skipped in a row, and an auto-merge run's PR that needs the
 * developer. A failed run is the task's own [no-go] or question item.
 */
export function scheduleItems(c: Ctx, client?: string): AttentionItem[] {
  const db = c.db;
  const items: AttentionItem[] = [];
  // A removed schedule queues nothing more, but Callboard still merges its last run: what holds that merge is still the developer's.
  for (const s of schedulesOf(db, client, { removed: true })) {
    const ini = q.initiative(db, s.initiative_id);
    const initiative = ini?.name ?? s.initiative_id;
    const runs = runsOf(db, s.id);
    const last = runs.at(-1);
    if (last?.status === 'error' && !s.paused_at && !s.removed_at) {
      items.push({
        key: `schedule-error:R${last.id}`, kind: 'schedule-error', initiative, task: '-', at: last.at, participant: null,
        text: `Schedule ${s.name} could not queue its run due ${runDate(s, last)}: ${last.reason}. It tries again at its next due time.`,
        action: `fix the cause, then wait for the next due time, or pause it: callboard schedule pause ${s.name}`,
      });
    }
    const skips = trailingSkips(runs);
    const open = skips[0]?.reason ?? '';
    // Once the open run's task closes, the next due time queues: nothing is left for the developer to do.
    if (skippedTimes(skips) >= 2 && !s.paused_at && !s.removed_at && q.task(db, open) && !q.task(db, open)!.closed_at) {
      items.push({
        key: `schedule-skipped:${s.id}:R${skips[0]!.id}`, kind: 'schedule-skipped', initiative, task: open, at: skips[0]!.at,
        text: `Schedule ${s.name} skipped ${dueTimesText(skippedTimes(skips))} in a row, the last due ${runDate(s, skips[0]!)}: its last run, ${open}, is still open, and no run queues while it is.`,
        action: `finish or close ${open} (callboard status shows where it stands), or pause the schedule: callboard schedule pause ${s.name}`,
      });
    }
    if (s.pr_policy === 'review') continue;
    for (const r of runs.filter((x) => x.status === 'queued' && x.task_id)) {
      const t = q.task(db, r.task_id!);
      if (!t || t.closed_at) continue;
      let st: MergeStand;
      try {
        st = mergeStand(c, s, r, t);
      } catch {
        continue;
      }
      if (st.act !== 'hold' && !(st.act === 'close' && r.merge_error)) continue;
      const why = st.act === 'hold' ? st.why : r.merge_error!;
      const pr = st.act === 'hold' ? st.pr : null;
      items.push({
        key: `schedule-merge:${t.id}:${createKey(why)}`, kind: 'schedule-merge', initiative, task: t.id, at: pr?.polled_at ?? r.at,
        text: `Callboard does not merge ${t.id}'s work by itself (schedule ${s.name}, ${s.pr_policy}): ${why}.`,
        // A PR that is not the run's is never offered to merge: the record, or the PR, is what needs fixing.
        // Only a PR established as the run's is offered to merge by hand.
        action: (st.act === 'hold' && st.foreign) || (pr && pr.state && pr.head_oid && notTheRuns(t, pr))
          ? `if the run opened another PR, record it (callboard pr --task ${t.id} --url <its URL>); if this is the run's PR, point it at ${t.branch} into ${t.base}; then Callboard checks it on its next pass. Or look at the run and callboard close ${t.id}`
          : st.act === 'hold' && st.fix ? st.fix
          : pr && pr.state === 'OPEN' && pr.head_oid
          ? `review it and merge it yourself (gh ${mergeArgs(pr).join(' ')}), then callboard close ${t.id}; or fix what holds it and Callboard merges on its next pass`
          : `look at it, then callboard close ${t.id}`,
      });
    }
  }
  return items;
}

/** A short stable key for an item's reason, so a new reason is a new item. */
function createKey(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------- changes

export interface ScheduleSpec {
  name: string;
  initiative: string;
  cadence: Cadence;
  brief: string;
  title?: string;
  template?: string;
  repo?: string;
  base?: string;
  branchPrefix?: string;
  model?: string;
  policy?: PrPolicy;
  start?: boolean;
  catchUp?: CatchUp;
  readers?: string[];
  /** The first run's {{since}}: YYYY-MM-DD (midnight in the schedule's zone) or an ISO time; left out, when it is added. */
  from?: string;
}

/** Throws, saying why, for a brief no run could use. */
function checkBrief(brief: string): void {
  if (!brief.trim()) throw new Error('the brief is empty: --brief-file names the file that says what each run does');
  const unknown = unknownPlaceholders(brief);
  if (unknown.length) throw new Error(`the brief has ${unknown.join(', ')}, which a run does not fill; the placeholders are ${PLACEHOLDERS.map((p) => `{{${p}}}`).join(', ')}`);
}

/** A title on one line. */
const oneLine = (title: string) => title.replace(/\s+/g, ' ').trim();

/** Adds a schedule; returns it. Throws an Error that says what is wrong, and nothing is added. */
export function addSchedule(db: DB, o: ScheduleSpec): ScheduleRow {
  const problem = scheduleNameProblem(o.name);
  if (problem) throw new Error(problem);
  const ini = q.initiative(db, o.initiative);
  if (!ini) throw new Error(`no initiative ${o.initiative}`);
  if (schedulesOf(db, ini.client).some((s) => s.name === o.name)) throw new Error(`workspace ${ini.client} already has a schedule named ${o.name}; callboard schedule show ${o.name} shows it`);
  checkBrief(o.brief);
  const template = o.template ?? 'solo';
  const tpl = getTemplate(db, template);
  if (tpl.docs && !(o.readers ?? []).length) throw new Error(`a docs schedule names its readers, as a docs task does: --reader "<reader and goal>"`);
  let repoArg = o.repo;
  if (repoArg === undefined) {
    const repos = all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ? ORDER BY rowid', o.initiative).map((r) => r.path);
    if (!repos.length) throw new Error(`initiative ${o.initiative} has no repository, so name the one each run works in: --repo PATH`);
    if (repos.length > 1) throw new Error(`initiative ${o.initiative} has ${repos.length} repositories (${repos.join(', ')}), so name the one each run works in with --repo PATH`);
    repoArg = repos[0]!;
  }
  let repo: string;
  try {
    repo = repoRoot(repoArg);
  } catch {
    throw new Error(`${repoArg} is not a git repository`);
  }
  const at = now();
  let since = at;
  if (o.from !== undefined) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(o.from.trim());
    // A date is its midnight where the schedule keeps time.
    const ms = date ? dateStart(o.from, o.cadence.tz) : Date.parse(o.from);
    if (!Number.isFinite(ms)) throw new Error(`--from is a date, YYYY-MM-DD, or an ISO time, not "${o.from}"`);
    if (ms > nowMs()) throw new Error(`--from ${o.from} is in the future; the first run covers from it up to its due time, so it is a date already past`);
    since = new Date(ms).toISOString();
  }
  const r = run(db, `INSERT INTO schedules (initiative_id, name, title, brief, every, on_day, at_min, tz, template, repo, base, branch_prefix, model, pr_policy, start, catch_up, readers_json, since, counts_from, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    o.initiative, o.name, oneLine(o.title ?? '') || o.name, o.brief, o.cadence.every, o.cadence.on, o.cadence.at, o.cadence.tz, template, repo, o.base ?? null,
    o.branchPrefix ?? `${o.name}-`, o.model ?? null, o.policy ?? 'review', o.start ? 1 : 0, o.catchUp ?? 'latest', JSON.stringify(o.readers ?? []), since, at, at);
  const s = one<ScheduleRow>(db, 'SELECT * FROM schedules WHERE id = ?', r.lastId)!;
  logEvent(db, 'schedule', `schedule ${s.name} (${scheduleId(s.id)}) added in ${o.initiative}: ${cadenceText(o.cadence)}, template ${template}, PR ${s.pr_policy}`);
  return s;
}

/** What schedule edit changes; what is left out stays. */
export interface ScheduleEdit {
  brief?: string;
  every?: string;
  on?: string;
  after?: string;
  tz?: string;
  title?: string;
  /** null: the template's. */
  model?: string | null;
  start?: boolean;
  catchUp?: CatchUp;
}

/**
 * Changes a schedule in place: its runs and its window stay, and a run
 * already queued keeps its brief. Due times the old cadence owes are kept
 * (changeCadence). Returns what to tell the developer. Throws an Error that
 * says what is wrong, and nothing is changed.
 */
export function editSchedule(db: DB, ref: ScheduleRow, o: ScheduleEdit): string {
  const title = o.title === undefined ? undefined : oneLine(o.title);
  if (title === '') throw new Error('--title is empty');
  if (o.model !== undefined && o.model !== null && !o.model.trim()) throw new Error("--model is empty; --no-model goes back to the template's model");
  if (o.brief !== undefined) checkBrief(o.brief);
  return tx(db, () => {
    const s = one<ScheduleRow>(db, 'SELECT * FROM schedules WHERE id = ?', ref.id)!;
    if (s.removed_at) throw new Error(`${s.name} was removed`);
    const was = cadenceOf(s);
    const cad = editedCadence(was, o);
    const set: Record<string, string | number | null> = {};
    const said: string[] = [];
    if (o.brief !== undefined && o.brief !== s.brief) {
      Object.assign(set, { brief: o.brief, brief_changed_at: now() });
      said.push('its brief');
    }
    if (cadenceText(cad) !== cadenceText(was)) {
      const left = changeCadence(dueState(db, s), cad, nowMs(), !!s.paused_at);
      Object.assign(set, { every: cad.every, on_day: cad.on, at_min: cad.at, tz: cad.tz, owed_json: JSON.stringify(left.owed.map((d) => ({ at: new Date(d.at).toISOString(), tz: d.tz }))), counts_from: new Date(left.countsFrom).toISOString() });
      said.push(`${cadenceText(cad)}, was ${cadenceText(was)}`);
    }
    if (title !== undefined && title !== s.title) {
      set['title'] = title;
      said.push(`title "${title}", was "${s.title}"`);
    }
    if (o.model !== undefined && o.model !== s.model) {
      const modelText = (m: string | null) => m ?? "the template's";
      set['model'] = o.model;
      said.push(`model ${modelText(o.model)}, was ${modelText(s.model)}`);
    }
    if (o.start !== undefined && o.start !== !!s.start) {
      set['start'] = o.start ? 1 : 0;
      said.push(o.start ? 'each run starts once queued' : 'each run waits [ready] for you to start it');
    }
    if (o.catchUp !== undefined && o.catchUp !== s.catch_up) {
      set['catch_up'] = o.catchUp;
      said.push(`catching up ${catchUpText(o.catchUp)}`);
    }
    if (!said.length) return `nothing changed: schedule ${s.name} is already so`;
    const cols = Object.keys(set);
    run(db, `UPDATE schedules SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...Object.values(set), s.id);
    logEvent(db, 'schedule', `schedule ${s.name} (${scheduleId(s.id)}) edited: ${said.join('; ')}`);
    const after = one<ScheduleRow>(db, 'SELECT * FROM schedules WHERE id = ?', s.id)!;
    const next = nextDue(db, after);
    const open = openRun(db, after);
    return [
      `schedule ${s.name} (${scheduleId(s.id)}) edited: ${said.join('; ')}`,
      next === null ? `it is paused: no run is queued until you resume it (callboard schedule resume ${s.name})`
        : `its next run is due ${localTime(next.at, next.tz)}${dueNote(db, after, next.at)}, and covers from ${windowFor(db, after, new Date(next.at).toISOString()).since}`,
      ...(open ? [`${open.task_id} is still open, and keeps the brief it has; ${after.catch_up === 'all' ? 'the next run waits until it closes' : 'a due time that comes while it is open is skipped'}`] : []),
    ].join('\n');
  });
}

/** Pauses a schedule: no due time queues a run until it is resumed. Returns what to tell the developer. */
export function pauseSchedule(db: DB, s: ScheduleRow): string {
  if (s.paused_at) return `${s.name} is already paused, since ${s.paused_at}`;
  run(db, 'UPDATE schedules SET paused_at = ? WHERE id = ?', now(), s.id);
  logEvent(db, 'schedule', `schedule ${s.name} paused`);
  return `${s.name} paused: no run is queued until you resume it (callboard schedule resume ${s.name}). A run already queued goes on`;
}

/**
 * Resumes a schedule. Due times that passed while it was paused queue
 * nothing: it counts again from now, and its next run's window still starts
 * where the last successful run stopped, so nothing is left uncovered.
 */
export function resumeSchedule(db: DB, s: ScheduleRow): string {
  if (!s.paused_at) return `${s.name} is not paused`;
  run(db, "UPDATE schedules SET paused_at = NULL, counts_from = ?, owed_json = '[]' WHERE id = ?", now(), s.id);
  logEvent(db, 'schedule', `schedule ${s.name} resumed`);
  const r = one<ScheduleRow>(db, 'SELECT * FROM schedules WHERE id = ?', s.id)!;
  const next = nextDue(db, r)!;
  return `${s.name} resumed: its next run is due ${localTime(next.at, next.tz)}, and covers from ${windowFor(db, r, new Date(next.at).toISOString()).since}, where the last successful run stopped`;
}

/** Removes a schedule: it queues nothing more, and its name is free; its runs' tasks go on, and its history is kept. */
export function removeSchedule(db: DB, s: ScheduleRow): string {
  run(db, 'UPDATE schedules SET removed_at = ? WHERE id = ?', now(), s.id);
  logEvent(db, 'schedule', `schedule ${s.name} (${scheduleId(s.id)}) removed`);
  const open = openRun(db, s);
  return `${s.name} removed: it queues no more runs${open ? `; its last run, ${open.task_id}, is still open and goes on until you close it` : ''}`;
}
