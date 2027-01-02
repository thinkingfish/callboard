// Has CI test PRs again by itself where it runs the full check (check.full,
// ciDecides): when a base branch moves, each PR that is ready to merge, on
// its new tip; and the second in order after the first, so that its result is
// there when the first merges. The rules are in src/core/retest.ts; this
// reads what they need, and writes the requests src/cirun.ts sends, finds,
// and reads. It runs once a pass, after the PRs were polled, and reads
// GitHub only for what a base's new tip is (readTip), where a stacked run may
// have tested it. In a repository where CI does not decide it does nothing.
import { appliesAsked, delivers } from './cigate.ts';
import { ask, askedFor, BY_CALLBOARD, type CiRunRow, noteMatch, readTip, refusal, tipIs, unmade } from './cirun.ts';
import { type DB, logEvent } from './db.ts';
import { type Ctx, hasAuthor, taskSnapshot } from './engine.ts';
import { journalState } from './followup.ts';
import { GithubPending } from './github.ts';
import { deferring } from './park.ts';
import { ciDecides, chainForTask } from './prefs.ts';
import { ciJobs, pollAgain, unapproved } from './prwatch.ts';
import { approvedBody } from './publishing/publish.ts';
import { ciVerdict, ownRun } from './core/ci.ts';
import { nextRetests, type Result, type RetestPr, type Retests, type Tip, tipsOf } from './core/retest.ts';
import { measuredFrom, stackHold } from './stackwork.ts';
import { all, one, q, type PrRow, type TaskRow } from './store.ts';

/** An open PR as polled, of an open task whose full check CI runs. */
type Row = PrRow & { head_oid: string; base_oid: string; base_ref: string; polled_at: string };

/** The open PRs of each repository with one whose full check CI runs. Asks nothing while no repository chose CI. */
function openPrs(db: DB): Map<string, Row[]> {
  const repos = new Map<string, Row[]>();
  if (!one(db, "SELECT 1 FROM prefs WHERE key = 'check.full' AND value = 'ci'")) return repos;
  for (const p of all<Row>(db, `SELECT p.* FROM prs p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE t.closed_at IS NULL AND i.lifecycle = 'active' AND p.state = 'OPEN' AND p.head_oid IS NOT NULL AND p.base_oid IS NOT NULL AND p.base_ref IS NOT NULL AND p.polled_at IS NOT NULL ORDER BY p.number`)) {
    if (!hasAuthor(db, p.task_id) || !ciDecides(db, q.task(db, p.task_id)!)) continue;
    const key = p.repo.toLowerCase();
    repos.set(key, [...(repos.get(key) ?? []), p]);
  }
  return repos;
}

/** How CI stands on the PR's head merged with its base as polled, by whichever run decides; null when nothing says. */
export function resultOn(db: DB, pr: PrRow): Result | null {
  const { decides } = askedFor(db, pr);
  if (decides) return decides.outcome ?? 'going';
  const own = ownRun(ciJobs(pr));
  const v = ciVerdict(ciJobs(pr), pr.head_oid ?? '');
  if (v.kind === 'passed' && v.pass.base === pr.base_oid) return 'passed';
  // One that failed before it named its commits is its author's to look at as it is.
  if (v.kind === 'failed' && (own!.base === null || own!.base === pr.base_oid)) return 'failed';
  return unmade(db, pr)?.outcome ?? null;
}

/** While the PR's own run goes on, which may be on the base as it is now, the Check line says that. */
const OWN_RUNS = 'its own run of CI has ended';

/** What the PR waits for before it is ready to merge, whatever CI says of it, following "once"; null when it is ready. */
function notReady(c: Ctx, task: TaskRow, pr: Row, tip: string): string | null {
  const { db } = c;
  if (!delivers(db, task)) return `delivery is on for ${task.initiative_id}`;
  if (deferring(task)) return `${task.id} is resumed`;
  if (unapproved(db, pr) || pr.body_question === null || approvedBody(db, task.id)?.qn.id !== pr.body_question) return 'it carries a title and body you approved';
  if (pr.draft) return 'it is ready for review and no draft';
  if (pr.base_ref !== task.base) return `it merges into ${task.base}`;
  // Moved there after a merge below, its branch is to be rebased still: a run now would test a head about to go.
  if (stackHold(db, task)) return `it is rebased onto ${task.base} with nothing left to merge below it`;
  if (!pr.head_repo || pr.head_repo.toLowerCase() !== pr.repo.toLowerCase()) return `its branch is in ${pr.repo}`;
  let converged: string | null = null;
  try {
    const snap = taskSnapshot(c, task);
    converged = snap.prediction.next === 'converged' ? snap.converged?.commit ?? null : null;
  } catch { /* its thread cannot be read, which is told elsewhere */ }
  if (converged === null) return 'its review has converged';
  if (converged !== pr.head_oid) return 'Callboard has pushed the converged commit';
  if (pr.error || !pr.due_at) return 'it has been read from GitHub again';
  // What the last poll said may be from before a push or a close that this one reads.
  if (pr.poll_started_at) return 'GitHub has answered the newer read of it';
  if (pr.base_oid !== tip) return `it has been read from GitHub since ${pr.base_ref} moved`;
  if (pr.mergeable === 'CONFLICTING') return `it no longer conflicts with ${pr.base_ref}`;
  if (pr.mergeable !== 'MERGEABLE') return 'GitHub has said whether it can merge';
  const v = ciVerdict(ciJobs(pr), pr.head_oid);
  if (v.kind === 'none' || v.kind === 'running') return OWN_RUNS;
  // Its author is asked for that commit, which replaces this head: a run on it, or of another PR after it, would be cancelled. Read last, as it asks git.
  if (journalState(task.repo, measuredFrom(db, task, converged), converged, pr.number).kind === 'open') return 'its journal entry is closed';
  return null;
}

/** Everything the rules say of one repository now. */
function standing(c: Ctx, repo: string, prs: Row[]): Retests & { prs: RetestPr[] } {
  const { db } = c;
  const tips = new Map<string, Tip>([...tipsOf(prs.map((p) => ({ baseRef: p.base_ref, base: p.base_oid, polledAt: p.polled_at })))].map(([ref, commit]) => [ref, { commit, is: tipIs(db, repo, commit) }]));
  const facts = prs.map((p): RetestPr => ({
    task: p.task_id, number: p.number, head: p.head_oid, baseRef: p.base_ref, base: p.base_oid, result: resultOn(db, p),
    approvedAt: one<{ at: string | null }>(db, "SELECT MIN(answered_at) AS at FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'answered' AND approved_doc IS NOT NULL", p.task_id)?.at ?? '',
    wait: notReady(c, q.task(db, p.task_id)!, p, tips.get(p.base_ref)!.commit),
  }));
  const runs = all<CiRunRow>(db, 'SELECT * FROM ci_runs WHERE repo = ? COLLATE NOCASE', repo);
  return {
    prs: facts,
    ...nextRetests({
      repo, prs: facts, tips, inProgress: runs.filter((r) => r.outcome === null).length, stopped: refusal(db, repo) !== null,
      // One within a stack takes a place, and says nothing of what these rules ask for: it merged nothing first.
      runs: runs.filter((r) => r.after_head === null).map((r) => ({ task: r.task_id, head: r.head, base: r.base, baseRef: r.base_ref, after: r.after_commit, tree: r.after_tree, outcome: r.outcome })),
    }),
  };
}

/** A pass's part: writes a request for each run the rules want now. */
export function retestPass(c: Ctx): void {
  const { db } = c;
  for (const [repo, prs] of openPrs(db)) {
    const tips = tipsOf(prs.map((p) => ({ baseRef: p.base_ref, base: p.base_oid, polledAt: p.polled_at })));
    for (const p of prs) {
      const tip = tips.get(p.base_ref)!;
      // Another PR's poll saw the base move: this one is read again now, not at its own time.
      if (p.base_oid !== tip && !p.error && p.due_at) pollAgain(db, 'task_id = ?', p.task_id);
      // Whether a stacked run on the PR's head tested what the base now is.
      if (!one(db, `SELECT 1 FROM ci_runs WHERE task_id = ? AND repo = ? COLLATE NOCASE AND head = ? AND base_ref = ? AND base != ? AND after_commit IS NOT NULL AND after_head IS NULL AND sent_at IS NOT NULL
         AND (outcome IS NULL OR (outcome IN ('passed', 'failed') AND after_tree IS NOT NULL))`, p.task_id, repo, p.head_oid, p.base_ref, tip)) continue;
      try {
        readTip(db, p.repo, tip, p.task_id);
        noteMatch(db, p, tip);
      } catch (e) {
        if (!(e instanceof GithubPending)) throw e;
      }
    }
    for (const a of standing(c, repo, prs).ask) {
      const pr = prs.find((p) => p.task_id === a.task)!;
      const after = a.after === null ? null : prs.find((p) => p.task_id === a.after)!;
      ask(db, {
        task_id: a.task, repo: pr.repo, branch: pr.head_ref!, head: pr.head_oid, base_ref: pr.base_ref, base: a.base,
        after_task: a.after, after_commit: after?.head_oid ?? null, asked_by: BY_CALLBOARD,
      });
      logEvent(db, 'ci-run', `Callboard asks CI by itself to test PR #${pr.number} on ${pr.base_ref} at ${a.base.slice(0, 12)}${after ? ` after PR #${after.number}` : ''}`, { task: a.task });
    }
  }
}

/** What the Check line says of a PR CI is to test again by itself and has no result on its base as polled; null when there is nothing to say. */
export function retestLine(c: Ctx, task: TaskRow, pr: PrRow): string | null {
  const { db } = c;
  if (!appliesAsked(db, task, pr) || !pr.base_oid || !pr.base_ref || resultOn(db, pr) !== null) return null;
  if (pr.base_ref !== task.base) return `Callboard does not have CI test it again by itself while it merges into ${pr.base_ref}, not ${task.base}.`;
  const repo = pr.repo.toLowerCase();
  const { waits } = standing(c, repo, openPrs(db).get(repo) ?? []);
  if (!waits.has(task.id)) return null;
  const w = waits.get(task.id)!;
  if (w === OWN_RUNS) return null;
  return `Callboard asks CI to test it on ${pr.base_ref} at ${pr.base_oid.slice(0, 12)} by itself, ${w === null ? 'on its next pass' : `once ${w}`}.`;
}

/** The PRs the item of refusedItem is about, for the workspace of the task: those ready and without a result. */
function heldByRefusal(c: Ctx, task: TaskRow, pr: PrRow): RetestPr[] {
  const { db } = c;
  if (!refusal(db, pr.repo) || pr.state !== 'OPEN' || !ciDecides(db, task)) return [];
  const repo = pr.repo.toLowerCase();
  const client = chainForTask(db, task).client;
  const mine = (openPrs(db).get(repo) ?? []).filter((p) => chainForTask(db, q.task(db, p.task_id)!).client === client);
  return standing(c, repo, mine).prs.filter((p) => p.wait === null && (p.result === null || p.result === 'refused'));
}

/** Whether the repository's item names the task's PR, so that its own refused request needs none. */
export const inRefusedItem = (c: Ctx, task: TaskRow, pr: PrRow): boolean => heldByRefusal(c, task, pr).some((p) => p.task === task.id);

/**
 * Attention's [ci] item for a repository in which GitHub refused to start a
 * run, while Callboard asks for none there by itself: one for each
 * workspace, on the first of its PRs that are ready and have no result.
 */
export function refusedItem(c: Ctx, task: TaskRow, pr: PrRow): { key: string; at: string; text: string; action: string } | null {
  const no = refusal(c.db, pr.repo);
  const without = no ? heldByRefusal(c, task, pr) : [];
  if (!no || without[0]?.task !== task.id) return null;
  return {
    key: `ci:refused:${pr.repo.toLowerCase()}:${no.id}`, at: no.at,
    text: `GitHub refused to start a run of CI in ${pr.repo}: ${no.why.replace(/\.$/, '')}. Callboard asks for none there by itself until one you ask for starts, and these are not tested on their base as it is now: ${without.map((p) => `PR #${p.number}`).join(', ')}.`,
    action: `fix what GitHub names (the check workflow on the default branch must take workflow_dispatch), then ask for one: callboard ci run ${task.id}`,
  };
}
