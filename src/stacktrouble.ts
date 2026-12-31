// What is said when a task of a stack will not merge as planned: the task
// below is parked, closed without a merge, or thought out again, or a PR was
// merged into the branch below it. The tasks above keep working. Each one's
// author gets one message, and the developer one [stack] item for the task
// below, which names those above.
import type { DB } from './db.ts';
import { run, all, one, q, type PrRow, type TaskRow } from './store.ts';
import { STACK_NOTE, stackNotePrompt } from './core/prompts.ts';
import { addHandoff } from './message.ts';
import { parkState } from './park.ts';
import { unreadSinceClose } from './prwatch.ts';
import { belowBranch, mergedAway, mergedText, waitingFor } from './stackwork.ts';
import type { AttentionItem } from './view.ts';

interface Trouble {
  /** Names this trouble and its time: told once each. */
  key: string;
  at: string;
  /** "demo.1 was parked", as a clause. */
  what: string;
  /** The PR's branch is gone or going: the developer decides between dropping the task and keeping it. */
  decide: string | null;
}

/** Why the task below may not merge as planned; null while it goes on. */
function troubleOf(db: DB, t: TaskRow): Trouble | null {
  const pr = q.pr(db, t.id);
  // Closed around its merge, it is no trouble; and none is told of while a read is to say whether it merged.
  if (t.closed_at && (mergedText(db, t) || unreadSinceClose(db, t.id))) return null;
  if (t.closed_at) return { key: `closed:${t.closed_at}`, at: t.closed_at, what: `${t.id} was ${t.outcome === 'abandoned' ? 'abandoned' : `closed as ${t.outcome ?? 'done'}, and its work is not in ${t.base} as Callboard sees it`}`, decide: `callboard reopen ${t.id}` };
  if (mergedAway(db, t, pr)) return null; // Told as its own item.
  if (pr?.state === 'CLOSED') return { key: `pr-closed:${pr.state_at}`, at: pr.state_at ?? '', what: `PR #${pr.number} of ${t.id} was closed without merging`, decide: `gh pr reopen ${pr.url}` };
  const parked = parkState(t);
  if (parked) return { key: `parked:${parked.since}`, at: parked.since, what: `${t.id} was parked`, decide: null };
  const sub = q.latestSubmission(db, t.id);
  if (sub?.plan) return { key: `plan:S${sub.id}`, at: sub.created_at, what: `${t.id} has a new plan, so what it does may change`, decide: null };
  return null;
}

/** The open tasks that build on another's branch, each with that task. */
function above(db: DB): { t: TaskRow; on: TaskRow }[] {
  return all<TaskRow>(db, `SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id
    WHERE t.closed_at IS NULL AND i.lifecycle = 'active' AND EXISTS (SELECT 1 FROM stack_moves m WHERE m.task_id = t.id) ORDER BY t.created_at, t.rowid`)
    .flatMap((t) => {
      const on = belowBranch(db, t);
      return on && q.pr(db, t.id)?.state !== 'MERGED' ? [{ t, on }] : [];
    });
}

/** Tells a task's author, once, of trouble in the task whose branch it builds on, and drops what was not typed before that ended. */
export function noteTrouble(db: DB, task: TaskRow): void {
  const on = belowBranch(db, task);
  const trouble = on && troubleOf(db, on);
  const key = trouble && `${STACK_NOTE}:${on.id}:${trouble.key}`;
  run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = 'superseded: it is over' WHERE task_id = ? AND kind = ? AND status = 'pending' AND trigger_key != ?", task.id, STACK_NOTE, key ?? '');
  const author = q.participantsOf(db, task.id).find((p) => p.role === 'author');
  if (!trouble || !author || one(db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key)) return;
  addHandoff(db, task, key!, STACK_NOTE, author.id, (id) => stackNotePrompt({ id, below: on.id, branch: task.branch, what: trouble.what }));
}

/** [stack]: one item for each task below that will not merge as planned, and one for each PR merged into the branch below it. */
export function stackItems(db: DB, client?: string): AttentionItem[] {
  const out: AttentionItem[] = [];
  const mine = (t: TaskRow) => !client || q.initiative(db, t.initiative_id)!.client === client;
  const open = above(db).filter((x) => mine(x.t));
  for (const on of new Map(open.map((x) => [x.on.id, x.on])).values()) {
    const trouble = troubleOf(db, on);
    if (!trouble) continue;
    const tasks = open.filter((x) => x.on.id === on.id).map((x) => x.t);
    const ids = tasks.map((t) => t.id);
    const who = ids.length === 1 ? `${ids[0]} builds` : `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)} build`;
    out.push({
      key: `stack:${on.id}:${trouble.key}`, kind: 'stack', initiative: q.initiative(db, on.initiative_id)!.name, task: on.closed_at ? ids[0]! : on.id, at: trouble.at,
      text: `${trouble.what}. ${who} on its branch, and ${ids.length === 1 ? 'goes' : 'go'} on working; ${ids.length === 1 ? 'its PR waits' : 'their PRs wait'}. ${ids.length === 1 ? 'Its author has' : 'Their authors have'} been told.`,
      action: `${trouble.decide ? '' : `nothing, if ${on.id} goes on later; or `}to go on without it: ${ids.map((id) => `callboard task after ${id} --clear ${on.id}`).join('; ')}, and Callboard asks for a rebase onto ${on.base}${trouble.decide ? `; or to keep it: ${trouble.decide}` : ''}`,
    });
  }
  for (const t of all<TaskRow>(db, "SELECT t.* FROM tasks t JOIN prs p ON p.task_id = t.id WHERE t.closed_at IS NULL AND p.state = 'MERGED' ORDER BY t.created_at, t.rowid")) {
    const pr = q.pr(db, t.id)!;
    if (!mine(t) || !mergedAway(db, t, pr)) continue;
    out.push({
      key: `stack:${t.id}:merged-into:${pr.number}`, kind: 'stack', initiative: q.initiative(db, t.initiative_id)!.name, task: t.id, at: pr.state_at,
      text: `PR #${pr.number} of ${t.id} was merged into ${pr.base_ref}, the branch below it, and not into ${t.base}. Callboard does not count ${t.id} as merged: its work reaches ${t.base} only with that branch's own PR, which no longer shows only its own changes.`,
      action: `take the merge out of ${pr.base_ref} and open ${t.branch}'s PR again; or let that PR carry both, and close this task: callboard close ${t.id}`,
      ...(one(db, 'SELECT 1 FROM tasks WHERE repo = ? AND branch = ?', t.repo, pr.base_ref) ? {} : elsewhere(db, t, pr, client)),
    });
  }
  return out;
}

/** The same item where the PR went into a branch that is no task's, such as a release branch. */
function elsewhere(db: DB, t: TaskRow, pr: PrRow, client?: string): Pick<AttentionItem, 'text' | 'action'> {
  const ids = waitingFor(db, t.id).filter((id) => !client || q.initiative(db, q.task(db, id)!.initiative_id)!.client === client);
  const who = ids.length ? `, so ${ids.join(' and ')} ${ids.length === 1 ? 'waits' : 'wait'}` : '';
  return {
    text: `PR #${pr.number} of ${t.id} was merged into ${pr.base_ref}, and not into ${t.base}. Callboard does not count ${t.id} as merged${who}.`,
    action: `bring its work into ${t.base} by a merge commit, then fetch it here: git -C ${t.repo} fetch origin ${t.base}${ids.length ? `; or go on without it: ${ids.map((id) => `callboard task after ${id} --clear ${t.id}`).join('; ')}` : ''}; or, if this is as it should be: callboard close ${t.id}`,
  };
}
