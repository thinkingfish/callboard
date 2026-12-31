// What waits on CI where a repository has it run the full check
// (check.full, ciDecides in src/prefs.ts), and what a session is told of it.
// The pure rules, such as what CI says of a head, are in src/core/ci.ts.
import { type CiTasks, commonGitDir, readCiTasks, standingOf, writeCiTasks } from './check.ts';
import { nowMs } from './clock.ts';
import { getSetting, setSetting, type DB } from './db.ts';
import { chainForTask, ciDecides } from './prefs.ts';
import { type CiPass, type CiVerdict, ciVerdict } from './core/ci.ts';
import { duration } from './core/check.ts';
import { askedFor } from './cirun.ts';
import { hasCommits, isAncestor } from './followup.ts';
import type { Convergence } from './core/predict.ts';
import { factsOf } from './policy.ts';
import { ciJobs, ciPassed, failingChecks } from './prwatch.ts';
import { approvedBody, mayDraft, publishProblem } from './publish.ts';
import { placeOf } from './repository.ts';
import { needView, standingWith } from './scope.ts';
import { baseOf, measuredFrom, scopedFrom } from './stackwork.ts';
import { all, one, q, type PrRow, type TaskRow } from './store.ts';

/** The git directories a pass last listed tasks in, so a list no task needs any more is taken away. */
const LISTED = 'ci_tasks_listed';

/** Where CI runs the task's full check, the commit it last passed on in full, which a journal's close builds on; else null. */
export function ciPassFor(db: DB, task: TaskRow): CiPass | null {
  const pr = q.pr(db, task.id);
  return pr && ciDecides(db, task) ? ciPassed(pr) : null;
}

/**
 * A pass's part: lists, in each repository's common git directory, the open
 * tasks whose full check CI runs and the commit CI last passed on, for
 * callboard check and submit, which run where this database cannot be read.
 * Asks git nothing while no repository chose CI.
 */
export function noteCiTasks(db: DB): void {
  const before = JSON.parse(getSetting(db, LISTED, '[]')) as string[];
  const chosen = one(db, "SELECT 1 FROM prefs WHERE key = 'check.full' AND value = 'ci'") !== undefined;
  if (!chosen && !before.length) return;
  const lists = new Map<string, CiTasks>(before.map((dir) => [dir, {}]));
  const open = chosen ? all<TaskRow>(db, "SELECT t.* FROM tasks t WHERE t.closed_at IS NULL AND EXISTS (SELECT 1 FROM participants p WHERE p.task_id = t.id AND p.role = 'author') ORDER BY t.id") : [];
  for (const t of open) {
    if (!ciDecides(db, t)) continue;
    const dir = commonGitDir(t.repo);
    if (!dir) continue;
    lists.set(dir, { ...lists.get(dir), [t.id]: { passed: ciPassFor(db, t) } });
  }
  for (const [dir, tasks] of lists) if (JSON.stringify(readCiTasks(dir)) !== JSON.stringify(tasks)) writeCiTasks(dir, tasks);
  const now = JSON.stringify([...lists].filter(([, tasks]) => Object.keys(tasks).length).map(([dir]) => dir));
  if (now !== JSON.stringify(before)) setSetting(db, LISTED, now);
}

/** What a converged commit waits on CI for, and what CI says of it so far. */
export interface CiHold {
  verdict: Exclude<CiVerdict, { kind: 'passed' }>;
  pr: PrRow | null;
  /** The developer has approved no PR body, so the advisor, the body, and its question wait; else only the merge does. */
  beforeBody: boolean;
}

/**
 * Why the converged commit waits on CI, or null when it does not: this
 * machine runs the full check, CI passed on the commit (whatever the base:
 * only the merge asks for the current one), or a full check of it is
 * recorded here. A round no draft PR opens for (mayDraft) is not held before
 * its body. Once a body is approved, a commit whose own need a recorded run
 * covers, as a journal's close after CI's pass on the same base, waits no
 * more either, but where Callboard itself is to merge it (mergeLacks).
 */
export function ciHold(db: DB, task: TaskRow, on: Convergence): CiHold | null {
  if (!ciDecides(db, task)) return null;
  const pr = q.pr(db, task.id) ?? null;
  const onIt = pr?.head_oid === on.commit;
  const approved = approvedBody(db, task.id) !== undefined;
  if (approved ? !onIt : !mayDraft(db, task, on.round.n)) return null;
  const verdict: CiVerdict = pr && onIt ? ciVerdict(ciJobs(pr), on.commit) : { kind: 'none' };
  if (verdict.kind === 'passed') return null;
  if (approved && mergesItself(db, task)) {
    // Nobody but CI, or a full check on the current base, lets that merge go (mergeLacks), whatever a lead could go by.
    if (!mergeLacks(db, task, pr!)) return null;
  } else {
    if (standingOf(task.repo, on.commit).kind === 'passed') return null;
    const passed = ciPassFor(db, task);
    if (approved && standingWith(task.repo, on.commit, needView(task.repo, on.commit, scopedFrom(db, task, on.commit), baseOf(db, task).want, false, passed?.base === pr!.base_oid ? passed : null)).kind === 'passed') return null;
  }
  // Nothing beyond the base gets no PR, and so no CI: the developer decides its close instead.
  if (!hasCommits(task.repo, measuredFrom(db, task, on.commit), on.commit)) return null;
  return { verdict, pr, beforeBody: !approved };
}

/** Whether Callboard is to merge the task's PR by itself: it is an open run of a schedule whose policy says so. */
function mergesItself(db: DB, task: TaskRow): boolean {
  return one(db, "SELECT 1 FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE r.task_id = ? AND r.status = 'queued' AND s.pr_policy != 'review'", task.id) !== undefined;
}

/** A check that failed on a PR's head, with what its annotations say failed when it is CI's. */
export interface FailedCheck {
  name: string;
  run: string | null;
  errors?: string[];
}

/**
 * The failed checks of a PR's head its author is to be told of, and the key
 * they are told under, once each: null when there are none. Where CI runs
 * the full check its verdict decides, not the PR's own list, which can lack
 * a failed job; its failure is told once its run is over, and again when it
 * is run again and fails again. Another workflow's failure is told as it is
 * anywhere else.
 */
export function failedChecks(db: DB, task: TaskRow, pr: PrRow): { key: string; failing: FailedCheck[] } | null {
  const listed = pr.checks === 'failing' ? failingChecks(pr) : [];
  const key = `checks:${pr.head_oid}`;
  if (!ciDecides(db, task)) return listed.length ? { key, failing: listed } : null;
  const jobs = ciJobs(pr);
  const runs = new Set(jobs.map((j) => j.run));
  const others = listed.filter((f) => !f.run || !runs.has(f.run));
  const v = ciVerdict(jobs, pr.head_oid!);
  if (v.kind === 'failed') return { key: `${key}:${Math.max(...jobs.filter((j) => j.result === 'failed').map((j) => Number(j.id)))}`, failing: [...v.failed, ...others] };
  return others.length ? { key, failing: others } : null;
}

/** How long after the push CI may take to start, and GitHub may fail to be read, before attention says so. */
const START_MS = 10 * 60_000;
/** The least time CI's run may take before attention says so; beyond it, three times what it usually takes. */
const RUN_MS = 30 * 60_000;

/** When the commit reached GitHub in the PR, as Callboard recorded it; for one it did not push, when it saw the round. */
function onGithubSince(db: DB, task: TaskRow, on: Convergence): string {
  const at = one<{ at: string | null }>(db,
    "SELECT MAX(at) AS at FROM publishes WHERE task_id = ? AND status = 'done' AND (step IN ('draft', 'open') OR (step = 'push' AND commit_sha = ?))", task.id, on.commit)?.at;
  return at ?? one<{ seen_at: string }>(db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', task.id, on.round.n)?.seen_at ?? on.round.written;
}

/**
 * What the developer must see to while a converged commit waits on CI, for
 * attention's [ci] item: CI did not start, runs far longer than usual, ended
 * with neither a pass nor a failure to act on, or cannot be read. Null while
 * CI is on its way, and for what is told elsewhere: a failure or a conflict
 * goes to the author (with delivery off no prompt does, so it is told here),
 * and a push or draft that failed is a [publish] item.
 */
export function ciTrouble(db: DB, task: TaskRow, on: Convergence): { key: string; at: string; text: string; action: string } | null {
  const hold = ciHold(db, task, on);
  if (!hold || publishProblem(db, task)) return null;
  const { verdict: v, pr } = hold;
  if (pr && (pr.state === 'CLOSED' || pr.state === 'MERGED')) return null;
  const conflicts = pr?.mergeable === 'CONFLICTING';
  // With delivery off nothing is pushed before a body is approved, and no prompt takes a failure or a conflict to the author.
  const off = q.initiative(db, task.initiative_id)?.delivery !== 1;
  if (!off && (v.kind === 'failed' || conflicts)) return null;
  const since = onGithubSince(db, task, on);
  const for_ = (at: string) => nowMs() - Date.parse(at);
  const commit = on.commit.slice(0, 10);
  const what = `${commit}, the converged commit of ${task.id}${pr ? `, on PR #${pr.number}` : ''}`;
  const waits = hold.beforeBody ? 'the PR body and the advisor wait for it' : 'the merge waits for it';
  const auto = !hold.beforeBody && mergesItself(db, task) && !(pr?.base_oid && isAncestor(task.repo, pr.base_oid, on.commit));
  const here = auto ? `or have ${task.id}'s author merge ${pr!.base_ref} into ${task.branch} and submit it, which CI then runs on`
    : `or check the commit here instead: callboard check --task ${task.id}, with ${commit} checked out and nothing uncommitted`;
  const item = (state: string, at: string, text: string, action: string) => ({ key: `ci:${task.id}:${commit}:${state}`, at, text: `${text}; ${waits}.`, action: `${action}; ${here}` });
  const turnOn = `turn it on: callboard delivery on ${task.initiative_id}`;
  if (off && pr && pr.head_oid !== on.commit) {
    return item('undelivered', since, `Delivery is off for ${task.initiative_id}, so Callboard does not push ${commit}, the converged commit of ${task.id}, to PR #${pr.number}, and CI cannot run on it`, turnOn);
  }
  const untold = `Delivery is off for ${task.initiative_id}, so Callboard does not prompt the author to fix it`;
  if (conflicts) return item('conflict', since, `PR #${pr!.number} conflicts with ${pr!.base_ref}, so CI cannot run on it. ${untold}`, turnOn);
  if (v.kind === 'failed') return item(`failed:${v.run}`, since, `CI's run ${v.run} failed on ${what} (${v.failed.map((f) => f.name).join(', ')}). ${untold}`, turnOn);
  if (pr?.error) {
    const last = pr.polled_at ?? pr.error_at ?? since;
    return for_(last) < START_MS ? null
      : item('unread', last, `Callboard has not been able to read what CI says of ${what} since ${last}: ${pr.error}`, `check that gh works and is logged in: gh pr view ${pr.url}`);
  }
  if (v.kind === 'none') {
    if (for_(since) < START_MS) return null;
    return pr ? item('none', since, `CI has not started on ${what}, ${duration(for_(since))} after it was pushed`, `see why the check workflow did not run on it: gh run list --repo ${pr.repo} --commit ${on.commit}`)
      : item('no-pr', since, `No draft PR is open yet for ${what}, ${duration(for_(since))} after its review converged, so CI has not started`, `see what holds it: callboard status`);
  }
  const look = `look at it: gh run view ${v.run} --repo ${pr!.repo}, then run it again (gh run rerun ${v.run} --repo ${pr!.repo}) or fix what stopped it`;
  if (v.kind === 'unclear') return item(`unclear:${v.run}`, since, `CI's ${v.why}, on ${what}`, look);
  const began = v.startedAt ?? since;
  if (for_(began) < RUN_MS) return null;
  const client = chainForTask(db, task).client!;
  const usual = factsOf(db, client, placeOf(db, client, task.repo).scope).ci?.ms ?? null;
  if (for_(began) < 3 * (usual ?? 0)) return null;
  return item(`running:${v.run}`, began, `CI's run ${v.run} on ${what}, has run for ${duration(for_(began))}${usual === null ? '' : `, where it usually takes ${duration(usual)}`}`, look);
}

/**
 * What a merge Callboard makes itself lacks where CI runs the full check, or
 * null when it lacks nothing, or this machine runs it: CI passed on the PR's
 * head merged with its base as polled, or a full check of a head that
 * contains that base is recorded here. A run asked for (callboard ci run)
 * speaks for CI when it is the latest on that head and base. That only a journal changed since a
 * pass spares a lead the wait, never this. moved: CI passed on the head, but
 * on another base, or the latest run asked for did not pass, so nothing
 * more is coming and the developer decides.
 */
export function mergeLacks(db: DB, task: TaskRow, pr: PrRow): { why: string; moved: boolean; fix?: string } | null {
  if (!ciDecides(db, task)) return null;
  const head = pr.head_oid!;
  const v = ciVerdict(ciJobs(pr), head);
  const asked = askedFor(db, pr).decides;
  if (asked ? asked.outcome === 'passed' : v.kind === 'passed' && v.pass.base === pr.base_oid) return null;
  if (pr.base_oid && standingOf(task.repo, head).kind === 'passed' && isAncestor(task.repo, pr.base_oid, head)) return null;
  if (asked?.outcome === null) return { why: `the run of CI asked for on PR #${pr.number} at ${asked.askedAt} has not ended`, moved: false };
  if (asked) {
    return {
      why: `the run of CI asked for on PR #${pr.number} at ${asked.askedAt} ${asked.outcome === 'failed' ? 'failed' : asked.why}`, moved: true,
      fix: `${asked.run ? `see gh run view ${asked.run} --repo ${pr.repo}, then ` : ''}ask again: callboard ci run ${task.id}; or have the author fix it and submit, which CI then runs on`,
    };
  }
  if (v.kind !== 'passed') return { why: `CI, which runs the full check here, has not passed on PR #${pr.number}'s head`, moved: false };
  return {
    why: `CI passed on PR #${pr.number} merged with ${pr.base_ref} at ${v.pass.base.slice(0, 12)}, and ${pr.base_ref} is at ${pr.base_oid?.slice(0, 12) ?? 'an unknown commit'} now`, moved: true,
    fix: `check it on ${pr.base_ref} as it is now: callboard ci run ${task.id}, where the workflow takes it; or merge ${pr.base_ref} into ${task.branch} and have the author submit it, which CI then runs on; or run callboard check --task ${task.id} on that merge and merge the PR yourself: gh pr merge ${pr.url} --squash --match-head-commit ${head}`,
  };
}
