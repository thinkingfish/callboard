// The merge line: the order in which a repository's PRs are to merge into a
// base branch, what each shows, and moving one to the front (callboard merge).
// src/core/mergeline.ts has the rules; this reads the facts.
//
// A PR is in the line while it is open for its task's base and the
// developer's approval of its text stands. Nothing is written when one joins:
// the approval is the record. Only a move is stored (tasks.merge_place). The
// line spans workspaces, as the base branch does, so whatever is said for one
// workspace names no other's task or PR. CI's retests (src/retest.ts) and an
// auto-merge run (src/schedule.ts) take their order from here too.
import { ciTrouble, ciPassFor, delivers, failedChecks, mergeLacks } from './cigate.ts';
import { ciVerdict } from './core/ci.ts';
import { taskName } from './core/names.ts';
import { type LineFacts, type LinePr, type LineStand, lineOrder, type Move, moveToFront, standings } from './core/mergeline.ts';
import { refusal } from './cirun.ts';
import { type DB, logEvent, tx } from './db.ts';
import { type Ctx, taskSnapshot } from './engine.ts';
import { journalState } from './followup.ts';
import { deferring } from './park.ts';
import { ciDecides, prefsForTask } from './prefs.ts';
import { ciJobs, othersRun, readingDue, readyWanted, unapproved, unsettledChecks } from './prwatch.ts';
import { approvedBody, headUnread, publishProblem, pushDone } from './publishing/publish.ts';
import { leadMayReuse } from './scope.ts';
import { linksOf, measuredFrom, moveOf, stackState } from './stackwork.ts';
import { all, one, q, run, type PrRow, type TaskRow } from './store.ts';

/** A PR that has not merged whose text the developer approved at some time, with its task. */
interface Entry {
  task: TaskRow;
  pr: PrRow;
  place: number | null;
  approvedAt: string;
  /** Whether the PR and its task are open, and its initiative active. */
  open: boolean;
}

/** One line: a repository's base branch. */
interface Key { repo: string; base: string }

const keyText = (k: Key) => `${k.repo.toLowerCase()}\n${k.base}`;
const clientOf = (db: DB, task: TaskRow) => q.initiative(db, task.initiative_id)!.client;

/** Whether whoever merges the repository's PRs follows Callboard's order (merge.order). */
const followed = (db: DB, task: TaskRow) => prefsForTask(db, task).find((e) => e.key === 'merge.order')!.value !== 'none';

/** The PRs that have not merged, of one repository or all, whose text the developer approved at some time, by number. */
function approvedOnce(db: DB, repo?: string): Entry[] {
  return all<PrRow & { approved: string; is_open: number }>(db, `SELECT p.*, MIN(x.answered_at) AS approved,
       t.closed_at IS NULL AND i.lifecycle = 'active' AND COALESCE(p.state, 'OPEN') = 'OPEN' AS is_open FROM prs p
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     JOIN questions x ON x.task_id = t.id AND x.kind = 'pr-body' AND COALESCE(x.approved_doc, x.lapsed_doc) IS NOT NULL
     WHERE COALESCE(p.state, 'OPEN') != 'MERGED' AND p.repo = COALESCE(?, p.repo) COLLATE NOCASE
     GROUP BY p.task_id ORDER BY p.number`, repo ?? null)
    .map(({ approved, is_open, ...pr }) => {
      const task = q.task(db, pr.task_id)!;
      return { task, pr, place: task.merge_place, approvedAt: approved, open: !!is_open };
    });
}

/** Why the PR has no place in a line, whatever its text; null when it can have one. */
function outside(db: DB, e: Pick<Entry, 'task' | 'pr'>): string | null {
  const { pr, task } = e;
  if (pr.head_repo && pr.head_repo.toLowerCase() !== pr.repo.toLowerCase()) return `PR #${pr.number} is from a fork, so who merges it does not follow Callboard's order`;
  // One in a stack goes into the branch below it for now, and into its task's base in the end.
  if (pr.base_ref && pr.base_ref !== task.base && !moveOf(db, task.id)) return `PR #${pr.number} merges into ${pr.base_ref}, not ${task.base}`;
  return followed(db, task) ? null : `merges in ${pr.repo} follow no order of Callboard's (merge.order none; to have one: callboard pref unset --repo ${task.repo} merge.order)`;
}

/** Whether the PR carries, or is to carry, a text whose approval stands. */
const approved = (db: DB, e: Entry) => approvedBody(db, e.task.id) !== undefined && (!unapproved(db, e.pr) || e.pr.body_question === null);

/** What each task is stacked on that has not merged or closed, for the tasks given and all below them. */
function belowOf(db: DB, tasks: readonly string[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (id: string) => {
    if (out.has(id)) return;
    const on = linksOf(db, id).filter((l) => !l.done).map((l) => l.id);
    out.set(id, on);
    on.forEach(add);
  };
  tasks.forEach(add);
  return out;
}

const linePr = (e: Entry): LinePr => ({ task: e.task.id, number: e.pr.number, place: e.place, approvedAt: e.approvedAt });

/** A line's PRs in order, and what each is stacked on that has not merged. */
interface Ordered extends Key { entries: Entry[]; below: Map<string, string[]> }

/** Every line of one repository or all, in order: the one place that decides who is in a line, and where. */
function ordered(db: DB, repo?: string): Ordered[] {
  const lines = new Map<string, Ordered>();
  for (const e of approvedOnce(db, repo)) {
    if (!e.open || outside(db, e) || !approved(db, e)) continue;
    const key = { repo: e.pr.repo, base: e.task.base };
    const line = lines.get(keyText(key)) ?? { ...key, entries: [], below: new Map<string, string[]>() };
    line.entries.push(e);
    lines.set(keyText(key), line);
  }
  for (const line of lines.values()) {
    line.below = belowOf(db, line.entries.map((e) => e.task.id));
    const order = lineOrder(line.entries.map(linePr), line.below);
    line.entries.sort((a, b) => order.indexOf(a.task.id) - order.indexOf(b.task.id));
  }
  return [...lines.values()];
}

/** The place of each PR of the repository in the order they are to merge, by task, for what CI tests next: each line's own order, and by approval where no line is shown. */
export function mergeOrder(db: DB, repo: string): Map<string, number> {
  const inLine = ordered(db, repo).flatMap((l) => l.entries.map((e) => e.task.id));
  const rest = approvedOnce(db, repo).filter((e) => e.open && approved(db, e) && !inLine.includes(e.task.id)).map((e) => ({ ...linePr(e), place: null }));
  return new Map([...inLine, ...lineOrder(rest, belowOf(db, rest.map((p) => p.task)))].map((id, i) => [id, i]));
}

/** Whether the line holds the PR up, so that others merge before it. Never where no line is shown. */
export const heldUp = (c: Ctx, task: TaskRow, pr: PrRow): boolean => !outside(c.db, { task, pr }) && readyFacts(c, { task, pr }).held !== null;

/** What a person or an agent has to do on the PR before it merges, in a few words; else what it still waits for, once asked. */
function readyFacts(c: Ctx, e: Pick<Entry, 'task' | 'pr'>): Pick<LineFacts, 'held' | 'needs'> {
  const { db } = c;
  const { task, pr } = e;
  const held = (why: string) => ({ held: why, needs: () => null });
  const base = task.base;
  if (deferring(task)) return held('its task is parked');
  const stack = stackState(db, task);
  if (stack?.kind === 'closed') return held('the work it is stacked on closed without a merge');
  if (stack?.kind === 'rebase') return held(`its author is to rebase it onto ${base}`);
  let snap: ReturnType<typeof taskSnapshot>;
  try {
    snap = taskSnapshot(c, task);
  } catch {
    return held('its review cannot be read');
  }
  const on = snap.converged;
  if (!on) return held('a newer revision is in review');
  if (snap.prediction.next === 'waiting-on-yao') return held('it waits for you');
  if (publishProblem(db, task, () => ({ converged: on, delivery: delivers(db, task), parked: false }))) return held('GitHub did not take an update to it');
  if (pr.error) return held('GitHub could not be read');
  if (pr.mergeable === 'CONFLICTING') return held(`conflicts with ${base}`);
  if (pr.review_decision === 'CHANGES_REQUESTED') return held('changes requested on GitHub');
  // An auto-merge run tries each head once (mergeStand in src/schedule.ts).
  if (pr.head_oid && one(db, 'SELECT 1 FROM schedule_runs WHERE task_id = ? AND merge_head = ? AND merge_error IS NOT NULL', task.id, pr.head_oid)) return held('Callboard tried to merge it and failed');
  if (pr.draft && pr.body_question !== null && !readyWanted(db, task.id)) return held('a draft nobody asked to mark ready');
  const pushed = pr.head_oid === on.commit;
  // Pushed since the last read of the PR, whose head is still the one before.
  const sent = !pushed && headUnread(db, task, on.commit);
  // Callboard pushes a commit once, so one it pushed that a later read does not find is for a person to look at.
  if (!pushed && !sent && pushDone(db, task, on.commit)) return held('its branch on GitHub is not at the reviewed commit');
  if (!pushed && !sent && !delivers(db, task)) return held('delivery is off, so its latest commit is not pushed');
  const ci = ciDecides(db, task);
  let lacksCi = false;
  if (pushed) {
    if (failedChecks(db, task, pr)) return held('a check fails');
    if (unsettledBesides(pr, ci).length) return held('a check ended without a result');
    const lacks = mergeLacks(db, task, pr);
    const own = ciVerdict(ciJobs(pr), on.commit).kind;
    if (lacks && !(pr.base_oid && leadMayReuse(task.repo, on.commit, pr.base_oid, pr.base_ref ?? base, ciPassFor(db, task), own === 'none' || own === 'running'))) {
      // Nobody fetches what it lacks until somebody acts.
      if (lacks.moved) return held(refusal(db, pr.repo) ? 'GitHub refuses to start CI' : delivers(db, task) ? 'CI gave no result' : 'delivery is off, so CI does not test it again');
      if (ciTrouble(db, task, on)) return held('CI needs a look');
      lacksCi = true;
    }
  }
  return {
    held: null,
    needs: () => {
      if (!pushed && !sent && pr.polled_at) return 'its latest commit is to be pushed';
      // What the last read said may no longer hold: a merge or a push since asked for a newer one, as the Check line and an auto-merge say too.
      if (!pr.polled_at || sent || stack?.kind === 'unseen' || readingDue(pr) || (ci && othersRun(pr) === null)) return 'GitHub is to be read again';
      if (approvedBody(db, task.id)?.qn.id !== pr.body_question) return 'its approved text is to be set on GitHub';
      if (pr.draft) return 'Callboard is to mark it ready for review';
      if (journalState(task.repo, measuredFrom(db, task, on.commit), on.commit, pr.number).kind === 'open') return 'its journal entry is to be closed';
      if (lacksCi) return `CI on current ${base}`;
      if (pr.mergeable !== 'MERGEABLE') return 'GitHub has not said whether it can merge';
      // What CI runs is told above, and its run on a commit that only closes the journal holds no merge up.
      if (ci ? othersRun(pr) : pr.checks === 'pending') return 'checks running';
      return ci ? 'ready to merge' : null;
    },
  };
}

/** The checks that ended without a result, where CI runs the full check but for its own jobs: what those say is CI's to tell, by whichever run decides. */
function unsettledBesides(pr: PrRow, ci: boolean) {
  const own = ci ? ciJobs(pr).filter((j) => j.result !== 'passed').map((j) => `${j.name}\n${j.result}`) : [];
  return unsettledChecks(pr).filter((u) => {
    const i = own.indexOf(`${u.name}\n${u.result.toLowerCase()}`);
    if (i >= 0) own.splice(i, 1);
    return i < 0;
  });
}

interface Line extends Ordered { stands: Map<string, LineStand> }

/** How another task is named for a reader of one workspace, or of all: by its PR, else its ID. */
function prName(db: DB, id: string, client: string | undefined): string {
  const t = q.task(db, id);
  if (t && client !== undefined && clientOf(db, t) !== client) return 'a PR of another workspace';
  const pr = q.pr(db, id);
  return pr ? `#${pr.number}` : id;
}

/** Every merge line, or one repository's, read now. client: the workspace whose view this is for, which names no other's. */
function readLines(c: Ctx, client: string | undefined, repo?: string): Line[] {
  const { db } = c;
  return ordered(db, repo).map((line) => ({
    ...line,
    stands: standings(line.entries.map((e) => {
      const behind = [...new Set(line.below.get(e.task.id)!.map((id) => prName(db, id, client)))];
      return { task: e.task.id, behind, ...(behind.length ? { held: null, needs: () => null } : readyFacts(c, e)) };
    })),
  }));
}

/** How tasks' PRs stand in their merge lines; each repository is read once, for one view. */
export function lineReader(c: Ctx, client?: string): (taskId: string) => LineStand | null {
  const read = new Map<string, Map<string, LineStand>>();
  return (taskId) => {
    const pr = q.pr(c.db, taskId);
    if (!pr || !approvedBody(c.db, taskId)) return null;
    const repo = pr.repo.toLowerCase();
    let stands = read.get(repo);
    if (!stands) read.set(repo, stands = new Map(readLines(c, client, repo).flatMap((l) => [...l.stands])));
    return stands.get(taskId) ?? null;
  };
}

/** What a move of the task's PR to the front would do, or why it has no place to move. client: as in readLines. */
export function planFirst(c: Ctx, taskId: string, client?: string): (Move & { key: Key }) | { refuse: string } {
  const { db } = c;
  const task = q.task(db, taskId);
  if (!task || (client !== undefined && clientOf(db, task) !== client)) return { refuse: `no task ${taskId}` };
  if (task.closed_at) return { refuse: `${taskId} is closed` };
  const pr = q.pr(db, taskId);
  if (!pr) return { refuse: `${taskId} has no PR yet; it joins the merge line once its PR is open and you approved its title and body` };
  if (pr.state === 'MERGED' || pr.state === 'CLOSED') return { refuse: `PR #${pr.number} of ${taskId} is ${pr.state.toLowerCase()}` };
  const here = approvedOnce(db, pr.repo);
  const me = here.find((e) => e.task.id === taskId && e.open);
  if (!me || !approved(db, me)) return { refuse: `the title and body of PR #${pr.number} are not approved; ${taskId} joins the merge line once they are` };
  const out = outside(db, me);
  if (out) return { refuse: out };
  const line = ordered(db, pr.repo).find((l) => l.entries.some((e) => e.task.id === taskId))!;
  const away = here.filter((e) => e.task.base === task.base && !line.entries.some((x) => x.task.id === e.task.id));
  return { ...moveToFront(line.entries.map(linePr), line.below, taskId, away.map(linePr)), key: { repo: pr.repo, base: task.base } };
}

/** callboard merge first: moves the task's PR, with those it is stacked on, to the front. by: 'developer' or the delegate, with what of the move is beyond its delegation, judged on the move as it is written. Returns what it says; throws on a refusal. */
export function mergeFirst(c: Ctx, taskId: string, by: { name: string; whom: string; beyond?: (m: Move) => string | null }, client?: string): string {
  const { db } = c;
  const done = tx(db, () => {
    const m = planFirst(c, taskId, client);
    if ('refuse' in m) throw new Error(m.refuse);
    const beyond = by.beyond?.(m);
    if (beyond) throw new Error(`merge first: ${beyond}. The line changed since this command began; nothing was moved`);
    // Also where it is first already: one out of the line may have a place before it, and that the developer wants it first counts against a delegate's move.
    writeOrder(db, m.order);
    for (const id of m.moved) noteMover(db, id, by.name);
    return { ...m, already: !m.passed.length };
  });
  const full = (id: string) => `PR #${q.pr(db, id)!.number} (${id})`;
  const mine = (id: string) => client === undefined || clientOf(db, q.task(db, id)!) === client;
  const where = `the merge line for ${done.key.base} of ${done.key.repo}`;
  const withs = done.moved.filter((id) => id !== taskId);
  const stacked = withs.length ? `, with ${withs.map((id) => (mine(id) ? full(id) : 'a PR of another workspace')).join(' and ')}, which it is stacked on` : '';
  // The log is the task's, which its workspace's sessions read: it names no other workspace's PR.
  const workspace = clientOf(db, q.task(db, taskId)!);
  const logged = withs.map((id) => (clientOf(db, q.task(db, id)!) === workspace ? id : 'a PR of another workspace'));
  logEvent(db, 'merge-first', `${full(taskId)} ${done.already ? 'asked for, and already at,' : 'moved to'} the front of ${where}${logged.length ? `, with ${logged.join(', ')}` : ''}${done.passed.length ? `, past ${done.passed.length} PR${done.passed.length > 1 ? 's' : ''}` : ''} ${by.whom}`, { task: taskId });
  const line = readLines(c, client, done.key.repo).find((l) => l.base === done.key.base)!;
  return [done.already ? `${full(taskId)} is at the front of ${where} already${stacked}. The line is:` : `Moved ${full(taskId)} to the front of ${where}${stacked}. The line is now:`, ...rowsOf(db, line, client)].join('\n');
}

/** Who moved a PR last. A delegate's move leaves the developer's on record, so that no delegate clears it and then passes the PR. */
const noteMover = (db: DB, id: string, by: string) =>
  run(db, "UPDATE tasks SET merge_place_by = ? WHERE id = ? AND (? = 'developer' OR merge_place_by IS NOT 'developer')", by, id, by);

const writeOrder = (db: DB, order: readonly string[]) => order.forEach((id, i) => run(db, 'UPDATE tasks SET merge_place = ? WHERE id = ?', i + 1, id));

function rowsOf(db: DB, line: Line, client: string | undefined): string[] {
  return line.entries.map((e, i) => {
    if (client !== undefined && clientOf(db, e.task) !== client) return `  ${i + 1}. a PR of another workspace`;
    return `  ${i + 1}. PR #${e.pr.number} (${e.task.id}) ${taskName(e.task)}  ${line.stands.get(e.task.id)!.text}`;
  });
}

/** callboard merge: each line that holds a PR of the workspace, or of any, in order. */
export function mergeText(c: Ctx, client?: string): string {
  const lines = readLines(c, client).filter((l) => client === undefined || l.entries.some((e) => clientOf(c.db, e.task) === client));
  if (!lines.length) return 'No PR is in a merge line. One joins when its PR is open and you approved its title and body.';
  return [...lines.map((l) => [`Merge line for ${l.base} of ${l.repo}:`, ...rowsOf(c.db, l, client)].join('\n')), 'To move one to the front: callboard merge first <task>'].join('\n\n');
}
