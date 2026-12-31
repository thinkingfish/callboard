// Tasks that wait their turn, and the order they wait in: an initiative is a
// queue, and tasks of it that depend on each other make a stack in it
// (src/core/stacks.ts has the rules). A task is queued while it has no roles planned
// and nothing has happened on it, and planned while its roles are planned and
// no session has started. Either may wait for other tasks (task add --after,
// task after). A task that has not started is [ready] once every task it
// waits for has closed or merged, and at once when it waits for none: the
// decision to do the work was made when it became a task. The developer can
// hold one back (task add --hold, task hold), and a held task is not [ready]
// until released. A delegate with the ready kind plans and starts a [ready]
// task; Callboard never starts one by itself.
import { execFileSync } from './spawn.ts';
import { type DB, logEvent, now, tx } from './db.ts';
import { type TaskRow, all, one, q, run } from './store.ts';
import { mergedDecision } from './core/merged.ts';
import { isNotStarted, type Prediction } from './core/predict.ts';
import { type Group, type Link, type Member, type Where, groupsOf, later, move, ordinal, queueOrder, stackText, undrawn } from './core/stacks.ts';
import { taskName } from './core/names.ts';
import { type Ctx, hasStarted, taskSnapshot } from './engine.ts';
import { buildsOnText, linkRunning, outText, standing } from './stackwork.ts';
import type { AttentionItem } from './view.ts';

/** The origin a schedule's run records on its task: "schedule <name>". */
export const SCHEDULE_ORIGIN = 'schedule ';

/** The tasks a task waits for, oldest first. */
export function afterOf(db: DB, taskId: string): string[] {
  return all<{ after: string }>(db, 'SELECT after FROM task_after WHERE task_id = ? ORDER BY at, after', taskId).map((r) => r.after);
}

/** One task waited for: how it is done (closed, or merged into its base), or null while it is not. */
export interface Waited {
  id: string;
  done: string | null;
  /** When it closed; null when it merged or is open. */
  at: string | null;
}

function gitOk(cwd: string, args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function gitOut(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Whether a task's work is merged into its base, as the repository's refs
 * show it: the local base branch or origin's copy of it, so a merge shows
 * once it is pulled or fetched. A squash merge leaves no ancestry, so it
 * counts only once the task is closed. The decision is mergedDecision.
 */
export function mergedInto(db: DB, t: TaskRow): string | null {
  // The latest round, placed by how many rounds were recorded (what a submission's rounds_before counts), not by its number: a round abandoned under its claim leaves a gap in the numbers.
  const round = one<{ commit_sha: string; k: number }>(db, 'SELECT commit_sha, (SELECT COUNT(*) FROM rounds WHERE task_id = ?) AS k FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', t.id, t.id);
  const sub = q.latestSubmission(db, t.id);
  return mergedDecision({
    round: round ? { n: round.k, commit: round.commit_sha } : null,
    submission: sub ? { commit: sub.commit_sha, roundsBefore: sub.rounds_before } : null,
    report: !!q.currentReport(db, t.id),
  }, t.base, {
    branchTip: () => gitOut(t.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${t.branch}^{commit}`]),
    has: (ref) => gitOk(t.repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]),
    isAncestor: (commit, ref) => gitOk(t.repo, ['merge-base', '--is-ancestor', commit, ref]),
  });
}

/** How a view scoped to one workspace names a task of another, which it never identifies. */
export const OTHER_WORKSPACE_TASK = 'a task of another workspace';

/**
 * Each task this one waits for, and whether it is done. With a workspace (a view
 * scoped with --workspace, as every view from an agent's session is), a task of
 * another workspace is named only as one, and said only to be done or not.
 */
export function waited(db: DB, taskId: string, client?: string): Waited[] {
  return afterOf(db, taskId).map((id) => {
    const t = q.task(db, id);
    if (!t) return { id, done: 'deleted', at: null };
    const w: Waited = t.closed_at
      ? { id, done: t.outcome ? `closed as ${t.outcome}` : 'closed', at: t.closed_at }
      : { id, done: mergedInto(db, t), at: null };
    if (client === undefined || q.initiative(db, t.initiative_id)?.client === client) return w;
    return { id: OTHER_WORKSPACE_TASK, done: w.done ? 'done' : null, at: null };
  });
}

export const names = (ws: Waited[]) => ws.map((w) => w.id).join(', ');

/** What a task that has not started builds on, and what keeps it from starting, in words; waits is empty when it can start. */
export function toStart(db: DB, taskId: string, client?: string): { on: string | null; waits: string | null } {
  const task = q.task(db, taskId)!;
  const all = waited(db, taskId);
  const s = standing(db, task, all.map((w) => ({ id: w.id, done: !!w.done })));
  if (!s.waits.length) return { on: s.on, waits: null };
  const shown = waited(db, taskId, client);
  const merges = shown.filter((_, i) => s.waits.includes(all[i]!.id) && all[i]!.id !== s.on);
  const on = s.on !== null && s.waits.includes(s.on) ? s.on : null;
  // Of this workspace's tasks alone: another's are not named here, nor where they are.
  const elsewhere = (ws: typeof merges) => {
    const mine = ws.map((w) => (w.id ? q.task(db, w.id) : undefined));
    return mine.length && mine.every((x) => x && x.repo !== task.repo) ? `, since ${mine.length > 1 ? 'they are' : 'it is'} in another repository` : '';
  };
  return { on: s.on, waits: [on && `for ${outText(db, on)}`, merges.length && `for ${names(merges)} to close or merge${elsewhere(merges)}`].filter(Boolean).join(', and ') };
}

/** Whether the developer holds a task back: it is not [ready] until released. */
export function isTaskHeld(t: Pick<TaskRow, 'held_at'>): boolean {
  return !!t.held_at;
}

/** The command that starts a task that has not started: plan it first when it has no roles. */
export function startCommand(taskId: string, p: Prediction): string {
  return p.next === 'queued' ? `callboard plan ${taskId}, then callboard start ${taskId}` : `callboard start ${taskId}`;
}

/**
 * What status and the console say about a task that has not started: its
 * stage ("queued after callboard.16", "queued, ready", "planned, held, not
 * started"), the stage in a word, and how it starts. Null for a task that
 * has started. Read the word, never the stage: that names tasks, whose IDs
 * can hold any of the words.
 */
export function notStartedLines(db: DB, taskId: string, p: Prediction, client?: string): { stage: string; word: 'queued' | 'planned' | 'held' | 'ready'; start: string } | null {
  if (!isNotStarted(p)) return null;
  const held = isTaskHeld(q.task(db, taskId) ?? { held_at: null });
  const ws = waited(db, taskId, client);
  const after = ws.length ? ` after ${ws.map((w) => (w.done ? `${w.id} (${w.done})` : w.id)).join(', ')}` : '';
  const { on, waits: left } = toStart(db, taskId, client);
  const word = held ? 'held' : !left ? 'ready' : p.next === 'queued' ? 'queued' : 'planned';
  const mark = held || !left ? `, ${word}` : '';
  const stage = p.next === 'queued' ? `queued${after}${mark}` : `planned${after}${mark}, not started`;
  const cmd = startCommand(taskId, p);
  const waits = left ? `waits ${left}` : '';
  const start = held
    ? `held until you release it (callboard task unhold ${taskId})${waits ? `; it also ${waits}` : ''}. A delegate does not start a held task. To start it now: ${cmd}`
    : left ? `${waits}; it is then [ready]. To start it sooner: ${cmd}`
      : `ready${on ? `, and ${buildsOnText(db, on)}` : ''}: ${cmd}`;
  return { stage, word, start };
}

/**
 * [ready]: a queued or planned task that is not held and has nothing left to
 * wait for, either because it waits for no task or because every task it
 * waits for has closed or merged, can start now. A delegate with the ready
 * kind may plan and start it; Callboard does not start it by itself.
 */
export function readyItem(db: DB, t: TaskRow & { ini_name: string }, p: Prediction, client?: string): AttentionItem | null {
  if (!isNotStarted(p) || isTaskHeld(t)) return null;
  const ws = waited(db, t.id, client);
  const { on, waits } = toStart(db, t.id, client);
  if (waits) return null;
  const at = ws.length ? ws.map((w) => w.at).filter((x): x is string => !!x).sort().at(-1) ?? null : t.created_at;
  const scheduled = t.origin.startsWith(SCHEDULE_ORIGIN);
  const how = ws.length ? [on && buildsOnText(db, on), ...ws.filter((w) => w.done).map((w) => `${w.id} ${w.done}`)].filter(Boolean).join(', ') : scheduled ? `schedule ${t.origin.slice(SCHEDULE_ORIGIN.length)} queued it at its due time` : 'nothing to wait for';
  return {
    key: `ready:${t.id}`, kind: 'ready', initiative: t.ini_name, task: t.id, at,
    text: `Task ${t.id} "${t.title || t.branch}" can start now: ${how}. It is ${p.next === 'queued' ? 'queued, with no roles planned' : 'planned, not started'}; ${scheduled ? 'the schedule leaves starting it to you' : 'Callboard does not start it by itself'}.`,
    action: startCommand(t.id, p),
    // Waiting for nothing, it became ready when the developer added or released it: nothing to push. A schedule's run came by itself, so it is pushed.
    ...(ws.length || scheduled ? {} : { noPush: true }),
  };
}

/** Why a task that has not started is not [ready], for a delegate's refusal; null when it is. */
export function notReadyReason(db: DB, t: TaskRow, client?: string): string | null {
  if (isTaskHeld(t)) return `${t.id} is held: the developer holds it back until releasing it with callboard task unhold ${t.id}, and a delegate does not start a held task`;
  const { waits } = toStart(db, t.id, client);
  return waits ? `${t.id} is not [ready]: it waits ${waits}` : null;
}

/** Whether `from` already waits, directly or through others, for `to`. */
function reaches(db: DB, from: string, to: string, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from)) return false;
  seen.add(from);
  return afterOf(db, from).some((x) => reaches(db, x, to, seen));
}

/** Makes a task wait for another. Returns what to tell the developer; throws on a refusal. */
export function addAfter(db: DB, taskId: string, other: string): string {
  if (!q.task(db, other)) throw new Error(`no task ${other}`);
  if (other === taskId) throw new Error(`${taskId} cannot wait for itself`);
  if (reaches(db, other, taskId)) throw new Error(`${other} already waits for ${taskId}, so ${taskId} waiting for ${other} would leave both waiting forever`);
  if (afterOf(db, taskId).includes(other)) return `${taskId} already waits for ${other}`;
  const moves = linkRunning(db, q.task(db, taskId)!, q.task(db, other)!);
  run(db, 'INSERT INTO task_after (task_id, after, at) VALUES (?, ?, ?)', taskId, other, now());
  logEvent(db, 'after', `${taskId} waits for ${other}`, { task: taskId });
  return `${taskId} waits for ${other}${moves ? `; it is running, so Callboard asks its author to rebase onto ${other}'s branch once ${outText(db, other).replace(/ to (open|converge)$/, (_, w) => ` ${w}s`)}` : ''}`;
}

/** Stops a task waiting for another, or for every task when other is null. */
export function clearAfter(db: DB, taskId: string, other: string | null): string {
  const was = afterOf(db, taskId);
  const gone = other ? was.filter((x) => x === other) : was;
  if (!gone.length) return other ? `${taskId} does not wait for ${other}` : `${taskId} waits for no task`;
  for (const x of gone) run(db, 'DELETE FROM task_after WHERE task_id = ? AND after = ?', taskId, x);
  logEvent(db, 'after', `${taskId} no longer waits for ${gone.join(', ')}`, { task: taskId });
  return `${taskId} no longer waits for ${gone.join(', ')}`;
}

// ---------------------------------------------------------------- the queue and its stacks

/** An initiative's open tasks as the views show them. */
export interface InitiativeQueue {
  members: Member[];
  /** The links between any of its open tasks and any open task, oldest first. */
  links: Link[];
  /** In the order they are shown. */
  groups: Group[];
}

/** Whether a task has left the queue: it is not queued or planned. One whose thread cannot be read goes by its sessions. */
function leftQueue(c: Ctx, t: TaskRow): boolean {
  try {
    return !isNotStarted(taskSnapshot(c, t).prediction);
  } catch {
    return hasStarted(c.db, q.participantsOf(c.db, t.id));
  }
}

export function queueOf(c: Ctx, initiative: string): InitiativeQueue {
  const members = all<TaskRow>(c.db, 'SELECT * FROM tasks WHERE initiative_id = ? AND closed_at IS NULL ORDER BY created_at, rowid', initiative)
    .map((t) => ({ id: t.id, started: leftQueue(c, t), place: t.queue_place }));
  const links = all<Link>(c.db, `SELECT a.task_id AS task, a.after FROM task_after a JOIN tasks t ON t.id = a.task_id JOIN tasks o ON o.id = a.after
    WHERE t.initiative_id = ? AND t.closed_at IS NULL AND o.closed_at IS NULL ORDER BY a.at, a.rowid`, initiative);
  return { members, links, groups: groupsOf(members, links) };
}

/** The next task to start: the first in the queue that is not held and waits for nothing. Null when none can start. */
export function nextInQueue(db: DB, iq: InitiativeQueue, ready = (id: string) => !isTaskHeld(q.task(db, id)!) && !toStart(db, id).waits): string | null {
  return queueOrder(iq.members, iq.links).find(ready) ?? null;
}

/** "demo.3 console copy": a task with its name. */
const withName = (db: DB, id: string) => `${id} ${taskName(q.task(db, id)!)}`;

/** What status says of the queue under its initiative: "3 places; next to start: demo.3 console copy". Null when it is empty. */
export function queueLine(db: DB, iq: InitiativeQueue, next: string | null): string | null {
  const n = iq.groups.filter((g) => g.place !== null).length;
  if (!n) return null;
  return `${n} place${n === 1 ? '' : 's'}; ${next ? `next to start: ${withName(db, next)}` : 'none can start yet'}`;
}

export interface QueueStand {
  /** "2nd in the queue, with its stack; next to start"; null once it has started. */
  place: string | null;
  /** "2nd of 3 from the bottom; above demo.1, below demo.3"; null for a task that stands alone. */
  stack: string | null;
  /** The open tasks it depends on that its stack does not show under it: "demo.1, in another stack"; null when there are none. */
  needs: string | null;
}

/** Where an open task stands, in the words status and the console share. A view of one workspace names no other's task. */
export function standOf(db: DB, iq: InitiativeQueue, id: string, next: string | null, client?: string): QueueStand {
  const g = iq.groups.find((x) => x.tasks.includes(id))!;
  const started = iq.members.find((m) => m.id === id)!.started;
  const place = started || g.place === null ? null : `${ordinal(g.place)} in the queue${g.tasks.length > 1 ? ', with its stack' : ''}${id === next ? '; next to start' : ''}`;
  const mine = q.task(db, id)!.initiative_id;
  const needs = undrawn([g], iq.links.filter((l) => l.task === id)).flatMap((l) => {
    const o = q.task(db, l.after)!;
    if (mergedInto(db, o)) return [];
    if (client !== undefined && q.initiative(db, o.initiative_id)?.client !== client) return [OTHER_WORKSPACE_TASK];
    if (o.initiative_id !== mine) return [`${o.id}, of initiative ${o.initiative_id}`];
    return [`${o.id}${iq.groups.some((x) => x.tasks.length > 1 && x.tasks.includes(o.id)) ? ', in another stack' : ''}`];
  });
  return { place, stack: stackText(g, id), needs: needs.join('; ') || null };
}

function writeOrder(db: DB, order: readonly string[]): void {
  order.forEach((id, i) => run(db, 'UPDATE tasks SET queue_place = ? WHERE id = ?', i + 1, id));
}

function openTask(db: DB, id: string): TaskRow {
  const t = q.task(db, id);
  if (!t) throw new Error(`no task ${id}`);
  if (t.closed_at) throw new Error(`${id} is closed (${t.outcome}), so it is in no queue`);
  return t;
}

/** Moves a task, with the rest of its stack, to another place in its initiative's queue. Returns what to tell the developer; throws on a refusal. */
export function moveTask(c: Ctx, id: string, where: Where): string {
  const ini = openTask(c.db, id).initiative_id;
  if ('other' in where) {
    const other = openTask(c.db, where.other).initiative_id;
    if (other !== ini) throw new Error(`${where.other} is in initiative ${other}, and ${id} in ${ini}: each has a queue of its own`);
  }
  const moved = tx(c.db, () => {
    const iq = queueOf(c, ini);
    const m = move(iq.members, iq.links, id, where);
    writeOrder(c.db, m.order);
    for (const x of m.moved) logEvent(c.db, 'queue', `${x} moved ${where.at}${'other' in where ? ` ${where.other}` : ''} in the queue of ${ini}${x === id ? '' : `, with ${id}, of its stack`}`, { task: x });
    return m.moved;
  });
  const iq = queueOf(c, ini);
  const place = ordinal(iq.groups.find((g) => g.tasks.includes(id))!.place!);
  const next = nextInQueue(c.db, iq);
  return `${moved.length > 1 ? `${moved.slice(0, -1).join(', ')} and ${moved.at(-1)}, a stack, are` : `${id} is`} ${place} in the queue of ${ini}; ${next ? `next to start: ${withName(c.db, next)}` : 'none can start yet'}`;
}

const clearWait = (id: string, other: string) => `callboard task after ${id} --clear ${other}`;

/** The links a task waits on: those to tasks that are still open and not merged. */
function openWaits(db: DB, id: string): string[] {
  return waited(db, id).filter((w) => !w.done).map((w) => w.id);
}

/**
 * Every wait between open tasks, one line each, with the command that makes it
 * a place in the queue, or, for a task of another initiative, whose queue is
 * another, the one that clears it; then what those commands do. A view of one
 * workspace names no other's task.
 */
export function waitsList(db: DB, client?: string): string[] {
  const tasks = all<TaskRow & { client: string }>(db, `SELECT DISTINCT t.*, i.client FROM task_after a JOIN tasks t ON t.id = a.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE t.closed_at IS NULL AND i.lifecycle = 'active' ORDER BY t.initiative_id, t.created_at, t.rowid`).filter((t) => client === undefined || t.client === client);
  let places = false;
  let clears = false;
  const list = tasks.flatMap((t) => {
    const on = openWaits(db, t.id);
    return on.map((o) => {
      const ini = q.initiative(db, q.task(db, o)!.initiative_id)!;
      const waits = `${withName(db, t.id)} waits for`;
      if (ini.id === t.initiative_id) places = true;
      else clears = true;
      if (client !== undefined && ini.client !== client) return `${waits} ${OTHER_WORKSPACE_TASK}: no place in this queue can stand for it. callboard task later without --workspace names it, with the command that clears it`;
      if (ini.id !== t.initiative_id) return `${waits} ${withName(db, o)}, of initiative ${ini.id}, so no place in this queue can stand for it. To clear the wait: ${clearWait(t.id, o)}`;
      return `${waits} ${withName(db, o)}: callboard task later ${t.id}${on.length > 1 ? ` --for ${o}` : ''}`;
    });
  });
  if (!list.length) return ['No task waits for an open task.'];
  // Only the commands listed are explained, each by its own effect: a cleared wait leaves no order behind.
  return [...list, 'A wait whose task depends on the other stays as it is. For one that only meant "later":',
    ...(places ? ['callboard task later <task> puts it behind the other in the queue.'] : []),
    ...(clears ? ['callboard task after <task> --clear <other> keeps no order between the two.'] : []),
    'After that the task no longer waits for the other. One that waits for nothing else can start at once, even before the other. To keep it back: callboard task hold <task>'];
}

/**
 * Turns the tasks' waits, or only those for one task, into places in the
 * queue: each stays behind what it waited for, and no longer depends on it.
 * Returns what to tell the developer; throws on a refusal, having changed nothing.
 */
export function makeLater(c: Ctx, ids: readonly string[], only?: string): string[] {
  const db = c.db;
  const drop: Link[] = [];
  for (const id of new Set(ids)) {
    openTask(db, id);
    const on = openWaits(db, id).filter((o) => only === undefined || o === only);
    if (!on.length) throw new Error(only === undefined ? `${id} waits for no open task` : `${id} does not wait for ${only}, or that task is done`);
    const mine = q.task(db, id)!.initiative_id;
    for (const o of on) {
      const ini = q.task(db, o)!.initiative_id;
      if (ini !== mine) throw new Error(`${id} waits for ${o}, of initiative ${ini}, so no place in the queue of ${mine} can keep it later. Nothing was changed. To clear that wait, so that nothing keeps ${id} behind ${o}: ${clearWait(id, o)}${on.length > 1 ? `. To make another of its waits a place: callboard task later ${id} --for <task>` : ''}`);
    }
    drop.push(...on.map((after) => ({ task: id, after })));
  }
  const inis = [...new Set(drop.map((d) => q.task(db, d.task)!.initiative_id))];
  tx(db, () => {
    for (const ini of inis) {
      const iq = queueOf(c, ini);
      const mine = drop.filter((d) => iq.members.some((m) => m.id === d.task));
      const { order } = later(iq.members, iq.links, mine);
      for (const d of mine) {
        run(db, 'DELETE FROM task_after WHERE task_id = ? AND after = ?', d.task, d.after);
        logEvent(db, 'after', `${d.task} no longer waits for ${d.after}: it is later in the queue`, { task: d.task });
      }
      writeOrder(db, order);
    }
  });
  const out: string[] = [];
  const free: string[] = [];
  for (const ini of inis) {
    const iq = queueOf(c, ini);
    for (const id of new Set(drop.map((d) => d.task))) {
      const m = iq.members.find((x) => x.id === id);
      if (!m) continue;
      const place = standOf(db, iq, id, null).place;
      out.push(`${id} no longer waits for ${drop.filter((d) => d.task === id).map((d) => d.after).join(', ')}${place ? `; it is ${place}` : ''}`);
      if (!m.started && !isTaskHeld(q.task(db, id)!) && !openWaits(db, id).length) free.push(id);
    }
  }
  if (free.length) out.push(`can start now: ${free.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).join(', ')}. A delegate with ready may start ${free.length === 1 ? 'it' : 'them'}; to keep one back: callboard task hold <task>`);
  return out;
}

/** [ready] items in the order of their initiatives' queues, in the places the list gives such items. */
export function readyInOrder(c: Ctx, items: AttentionItem[]): AttentionItem[] {
  const at = items.flatMap((i, k) => (i.kind === 'ready' ? [k] : []));
  if (at.length < 2) return items;
  const iniOf = (i: AttentionItem) => q.task(c.db, i.task)!.initiative_id;
  const out = [...items];
  for (const ini of new Set(at.map((k) => iniOf(items[k]!)))) {
    const slots = at.filter((k) => iniOf(items[k]!) === ini);
    if (slots.length < 2) continue;
    const iq = queueOf(c, ini);
    const order = queueOrder(iq.members, iq.links);
    const mine = slots.map((k) => items[k]!).sort((a, b) => order.indexOf(a.task) - order.indexOf(b.task));
    slots.forEach((k, n) => { out[k] = mine[n]!; });
  }
  return out;
}
