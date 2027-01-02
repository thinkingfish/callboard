// What waits on CI where a repository has it run the full check
// (check.full, ciDecides in src/prefs.ts), and what a session is told of it.
// The pure rules, such as what CI says of a head, are in src/core/ci.ts.
import { type CiTasks, commonGitDir, readCiTasks, standingOf, writeCiTasks } from './check.ts';
import { nowMs } from './clock.ts';
import { getSetting, setSetting, type DB } from './db.ts';
import { chainForTask, ciDecides } from './prefs.ts';
import { type CiJob, type CiPass, type CiVerdict, ciVerdict } from './core/ci.ts';
import { duration } from './core/check.ts';
import { unreachable } from './core/ghwrites.ts';
import { askedFor, askedPass, laterPass, refusal, underWay, unmade } from './cirun.ts';
import type { AskedRun } from './core/cirun.ts';
import { RUNS_AT_ONCE } from './core/retest.ts';
import { hasCommits, isAncestor } from './followup.ts';
import type { Convergence } from './core/predict.ts';
import { factsOf } from './policy.ts';
import { ciJobs, ciPassed, failingChecks, unapproved } from './prwatch.ts';
import { deferring } from './park.ts';
import { approvedBody, mayDraft, publishProblem } from './publishing/publish.ts';
import { placeOf } from './repository.ts';
import { needView, standingWith } from './scope.ts';
import { baseOf, measuredFrom, scopedFrom } from './stackwork.ts';
import { all, one, q, type PrRow, type TaskRow } from './store.ts';

/** The git directories a pass last listed tasks in, so a list no task needs any more is taken away. */
const LISTED = 'ci_tasks_listed';

/**
 * Where CI runs the task's full check, the commit it last passed on in full,
 * which a journal's close builds on; else null. A pass of a run asked for
 * counts as one of the PR's own: of two, that on the base as polled, else the
 * later run's.
 */
export function ciPassFor(db: DB, task: TaskRow): CiPass | null {
  const pr = q.pr(db, task.id);
  if (!pr || !ciDecides(db, task)) return null;
  const [own, asked] = [ciPassed(pr), askedPass(db, pr)];
  if (!own || !asked) return own ?? asked;
  const current = [own, asked].filter((p) => p.base === pr.base_oid);
  return current.length === 1 ? current[0]! : Number(asked.run) > Number(own.run) ? asked : own;
}

/** Whether runs asked for speak for CI to the task's author and to attention: where CI runs the full check, once the PR carries the text the developer approved. Before that only a pass of one counts (ciHold): no run is asked for by itself then, so one that failed or came to nothing holds nothing and is told to nobody. */
export function appliesAsked(db: DB, task: TaskRow, pr: PrRow): boolean {
  return ciDecides(db, task) && !unapproved(db, pr) && approvedBody(db, task.id) !== undefined;
}

/** Whether Callboard prompts the task's author and has CI test its PR again by itself: delivery is on. */
export function delivers(db: DB, task: TaskRow): boolean {
  return q.initiative(db, task.initiative_id)?.delivery === 1;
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
 * recorded here. Before a body is approved, a pass of a run asked for on the
 * commit counts too, unless a later run of the PR's own outweighs it (laterPass). A round no draft PR opens for (mayDraft) is not held before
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
  if (!approved && onIt && laterPass(db, pr!)) return null;
  if (approved && askedFor(db, pr!).decides?.outcome === 'passed') return null;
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

/** What the prompt about failed checks tells: which failed, and, for a run on a base that moved since the author's push, that base. */
export interface FailedChecks {
  key: string;
  failing: FailedCheck[];
  base?: { ref: string; commit: string };
}

/**
 * The failed checks of a PR's head its author is to be told of, and the key
 * they are told under, once each: null when there are none. Where CI runs
 * the full check its verdict decides, not the PR's own list, which can lack
 * a failed job; its failure is told once its run is over, and again when it
 * is run again and fails again. A failure of a run asked for on the PR's
 * base as polled is told once too, and again when another one asked for on
 * the same commits fails, unless the PR conflicts with that base, which its own prompt tells; a later pass
 * outweighs what the PR's own run said, before the approval too. Another workflow's failure is told as
 * it is anywhere else.
 */
export function failedChecks(db: DB, task: TaskRow, pr: PrRow): FailedChecks | null {
  const listed = pr.checks === 'failing' ? failingChecks(pr) : [];
  const key = `checks:${pr.head_oid}`;
  if (!ciDecides(db, task)) return listed.length ? { key, failing: listed } : null;
  const jobs = ciJobs(pr);
  const runs = new Set(jobs.map((j) => j.run));
  const others = listed.filter((f) => !f.run || !runs.has(f.run));
  const asked = appliesAsked(db, task, pr) ? askedFor(db, pr).decides : null;
  if (asked?.outcome === 'failed') {
    // Until GitHub says the PR merges cleanly, the failure may be the conflict's.
    if (pr.mergeable === 'MERGEABLE') {
      const failed = asked.jobs.filter((j) => j.result === 'failed').map((j: CiJob) => ({ name: j.name, run: j.run, errors: j.errors ?? [] }));
      return { key: `${key}:${pr.base_oid}:${asked.run}`, failing: [...failed, ...others], base: { ref: pr.base_ref!, commit: pr.base_oid! } };
    }
  }
  const v = ciVerdict(jobs, pr.head_oid!);
  if (v.kind === 'failed' && asked?.outcome !== 'passed' && !laterPass(db, pr)) return { key: `${key}:${Math.max(...jobs.filter((j) => j.result === 'failed').map((j) => Number(j.id)))}`, failing: [...v.failed, ...others] };
  return others.length ? { key, failing: others } : null;
}

/** How long after the push CI may take to start, and GitHub may fail to be read, before attention says so. */
const START_MS = 10 * 60_000;
/** The least time CI's run may take before attention says so; beyond it, three times what it usually takes. */
const RUN_MS = 30 * 60_000;

/**
 * Since when CI may be expected on the converged commit: its push, as
 * Callboard recorded it, and never before the review converged on it. A PR
 * opened for an earlier commit says nothing of one that is not pushed yet.
 */
function onGithubSince(db: DB, task: TaskRow, on: Convergence): string {
  const at = one<{ at: string | null }>(db,
    "SELECT MAX(at) AS at FROM publishes WHERE task_id = ? AND status = 'done' AND (step IN ('draft', 'open') OR (step = 'push' AND commit_sha = ?))", task.id, on.commit)?.at;
  // A commit Callboard checked itself stands since it was submitted, not since the round.
  const over = on.carried.at(-1);
  const stands = (over ? one<{ at: string }>(db, 'SELECT created_at AS at FROM submissions WHERE id = ?', over.id)?.at
    : one<{ at: string }>(db, 'SELECT seen_at AS at FROM rounds WHERE task_id = ? AND n = ?', task.id, on.round.n)?.at) ?? on.round.written;
  return at && Date.parse(at) > Date.parse(stands) ? at : stands;
}

/** Whether a run under way since then has gone on for long enough to say so, and its usual time, where known. */
function overlong(db: DB, task: TaskRow, began: string): { usual: number | null } | null {
  const ms = nowMs() - Date.parse(began);
  if (ms < RUN_MS) return null;
  const client = chainForTask(db, task).client!;
  const usual = factsOf(db, client, placeOf(db, client, task.repo).scope).ci?.ms ?? null;
  return ms < 3 * (usual ?? 0) ? null : { usual };
}

const hasRun = (began: string, usual: number | null) => `has run for ${duration(nowMs() - Date.parse(began))}${usual === null ? '' : `, where it usually takes ${duration(usual)}`}`;

/**
 * What the developer must see to about the runs asked for on an approved PR
 * whose head is the converged commit, for attention's [ci] item: one that
 * ended with neither a pass nor a failure, that GitHub refused, or that goes
 * on far too long. undefined where none was asked for on its base as polled,
 * and what the PR's own run says stands. A refusal is marked, since
 * the repository's item (refusedItem in src/retest.ts) may tell it already,
 * and a failure goes to the author.
 */
function askedTrouble(db: DB, task: TaskRow, on: Convergence, pr: PrRow): Trouble | null | undefined {
  if (pr.state !== 'OPEN' || pr.head_oid !== on.commit || !appliesAsked(db, task, pr)) return undefined;
  const { decides } = askedFor(db, pr);
  const long = underWay(db, pr);
  const over = long && overlong(db, task, long.sentAt!);
  const at = `PR #${pr.number} merged with ${pr.base_ref} at ${pr.base_oid?.slice(0, 12)}`;
  const again = `ask again: callboard ci run ${task.id}`;
  const item = (r: AskedRun, state: string, since: string, text: string, action: string): Trouble => ({ key: `ci:${task.id}:${on.commit.slice(0, 10)}:asked:${r.run ?? r.askedAt}:${state}`, at: since, text: `${text}; the merge waits for it.`, action });
  const look = (run: string) => `look at it: gh run view ${run} --repo ${pr.repo}, then `;
  if (long?.after && over) {
    return {
      key: `ci:${task.id}:${on.commit.slice(0, 10)}:asked:${long.run}:running`, at: long.sentAt!,
      text: `CI's run ${long.run}, asked for on PR #${pr.number} ${long.within ? 'with' : 'after'} PR #${long.afterPr}'s ${long.after.slice(0, 12)}${long.within ? ' in it' : ''}, ${hasRun(long.sentAt!, over.usual)}; it takes one of the ${RUNS_AT_ONCE} places for such runs in ${pr.repo}.`,
      action: `${look(long.run!)}cancel it there: gh run cancel ${long.run} --repo ${pr.repo}`,
    };
  }
  if (long && over) return item(long, 'running', long.sentAt!, `CI's run ${long.run}, asked for on ${at}, ${hasRun(long.sentAt!, over.usual)}`, `${look(long.run!)}cancel it there (gh run cancel ${long.run} --repo ${pr.repo}) and ${again}`);
  const r = decides ?? unmade(db, pr);
  if (!r) return undefined;
  // What lets the merge go anyway: the PR's own later run, or a full check here on this base.
  if (r.outcome === null || r.outcome === 'passed' || !mergeLacks(db, task, pr)) return null;
  // Its author's to fix first, whatever the run said.
  if (pr.mergeable === 'CONFLICTING') {
    return delivers(db, task) ? null : item(r, 'conflict', r.askedAt, `PR #${pr.number} conflicts with ${pr.base_ref}, which its run of CI there ${r.outcome === 'failed' ? 'failed on' : 'cannot get past'}. Delivery is off for ${task.initiative_id}, so Callboard does not prompt the author to fix it`, `turn it on: callboard delivery on ${task.initiative_id}`);
  }
  if (r.outcome === 'failed') {
    if (delivers(db, task)) return null;
    return item(r, 'failed', r.askedAt, `CI's run ${r.run} failed on ${at}. Delivery is off for ${task.initiative_id}, so Callboard does not prompt the author to fix it`, `turn it on: callboard delivery on ${task.initiative_id}; or, once it is fixed, ${again}`);
  }
  if (r.outcome === 'refused') return { ...item(r, 'refused', r.askedAt, `GitHub refused to start the run of CI on ${at}: ${r.why?.replace(/\.$/, '')}`, again), refused: true };
  return item(r, r.outcome, r.askedAt, `The run of CI asked for on ${at}${r.run ? ` (run ${r.run})` : ''} ${r.why}`, `${r.run ? look(r.run) : ''}${again}`);
}

/** An item of attention's, without its kind; refused: it tells of a request GitHub refused. */
type Trouble = { key: string; at: string; text: string; action: string; refused?: true };

/** What waits for a read of the PR that cannot reach GitHub, for what CI says of the converged commit; null when nothing does. */
export function unreadCi(db: DB, task: TaskRow, on: Convergence): string | null {
  const hold = ciHold(db, task, on);
  return hold && `${hold.beforeBody ? 'its PR body and the advisor wait' : 'its merge waits'} for what CI says there`;
}

/**
 * What the developer must see to while a converged commit waits on CI, for
 * attention's [ci] item: CI did not start, runs far longer than usual, ended
 * with neither a pass nor a failure to act on, or cannot be read. Null while
 * CI is on its way, and for what is told elsewhere: a failure or a conflict
 * goes to the author (with delivery off no prompt does, so it is told here),
 * and a push or draft that failed is a [publish] item.
 */
export function ciTrouble(db: DB, task: TaskRow, on: Convergence): Trouble | null {
  const polled = q.pr(db, task.id);
  const asked = polled && askedTrouble(db, task, on, polled);
  if (asked !== undefined) return asked;
  const hold = ciHold(db, task, on);
  if (!hold || publishProblem(db, task, () => ({ converged: on, delivery: delivers(db, task), parked: deferring(task) }))) return null;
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
  // While GitHub cannot be reached, attention's [github] item stands for it (unreadCi).
  if (pr?.error && unreachable(pr.error)) return null;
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
  const over = overlong(db, task, began);
  return over && item(`running:${v.run}`, began, `CI's run ${v.run} on ${what}, ${hasRun(began, over.usual)}`, look);
}

/**
 * What a merge Callboard makes itself lacks where CI runs the full check, or
 * null when it lacks nothing, or this machine runs it: CI passed on the PR's
 * head merged with its base as polled, or a full check of a head that
 * contains that base is recorded here. A run asked for (callboard ci run)
 * speaks for CI when it is the latest on that head and base. That only a journal changed since a
 * pass spares a lead the wait, never this. moved: nothing more is coming, so
 * the developer decides: CI passed on the head, but on another base, or the
 * latest run asked for came to nothing, and Callboard asks for no other by
 * itself, since delivery is off, the task is parked, or GitHub refused one. Else a retest is
 * coming (src/retest.ts), or the author or attention's [ci] item has it.
 */
export function mergeLacks(db: DB, task: TaskRow, pr: PrRow): { why: string; moved: boolean; fix?: string } | null {
  if (!ciDecides(db, task)) return null;
  const head = pr.head_oid!;
  const v = ciVerdict(ciJobs(pr), head);
  const asked = askedFor(db, pr).decides;
  if (asked ? asked.outcome === 'passed' : v.kind === 'passed' && v.pass.base === pr.base_oid) return null;
  if (pr.base_oid && standingOf(task.repo, head).kind === 'passed' && isAncestor(task.repo, pr.base_oid, head)) return null;
  if (asked?.outcome === null) return { why: `the run of CI asked for on PR #${pr.number} at ${asked.askedAt} has not ended`, moved: false };
  const auto = delivers(db, task) && !deferring(task) && !refusal(db, pr.repo);
  const none = asked ? null : unmade(db, pr);
  const said = asked ?? none;
  if (said) {
    const why = said.outcome === 'refused' ? `GitHub refused to start the run of CI on PR #${pr.number}: ${said.why}` : `the run of CI asked for on PR #${pr.number} at ${said.askedAt} ${said.outcome === 'failed' ? 'failed' : said.why}`;
    return {
      why, moved: !auto || said.outcome === 'refused',
      fix: `${said.run ? `see gh run view ${said.run} --repo ${pr.repo}, then ` : ''}ask again: callboard ci run ${task.id}; or have the author fix it and submit, which CI then runs on`,
    };
  }
  if (v.kind !== 'passed') return { why: `CI, which runs the full check here, has not passed on PR #${pr.number}'s head`, moved: false };
  return {
    why: `CI passed on PR #${pr.number} merged with ${pr.base_ref} at ${v.pass.base.slice(0, 12)}, and ${pr.base_ref} is at ${pr.base_oid?.slice(0, 12) ?? 'an unknown commit'} now${auto ? ', which Callboard has CI test by itself' : ''}`, moved: !auto,
    fix: `check it on ${pr.base_ref} as it is now: callboard ci run ${task.id}, where the workflow takes it; or merge ${pr.base_ref} into ${task.branch} and have the author submit it, which CI then runs on; or run callboard check --task ${task.id} on that merge and merge the PR yourself: gh pr merge ${pr.url} --squash --match-head-commit ${head}`,
  };
}
