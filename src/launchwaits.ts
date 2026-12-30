// What waiting launches ask of anyone, as attention items: one for a task,
// never one for each role. src/gate.ts says why a launch waits: a shortage
// nobody chose, or a policy the developer set (the session limit).
//
// - A shortage is an item. It is the delegate's when that delegate started
//   the task, as its failed launches are.
// - A wait on the session limit alone ends by itself, so it is no item: status
//   and the console show its place in line. Two cases are items. A delegate
//   that started the task and can close a finished one is told so. And when
//   every session holding a place waits on the developer, no place frees
//   without them: one item, for the workspace, names that work.
import { nowMs } from './clock.ts';
import { all, one, q, type ParticipantRow, type TaskRow } from './store.ts';
import { taskSnapshot, type Ctx } from './engine.ts';
import { consumersLine, heldLaunches, measure, onlyPolicy, SESSION_LIMIT, setCommand, viewOf, waitText, type HeldLaunch, type Measured, type View } from './gate.ts';
import { deferring } from './park.ts';
import { coveringTask, isYours, waitDelegate } from './delegate.ts';
import { mergedCloseWaits } from './close.ts';
import { stoppedAfterMinutes } from './speakers.ts';
import { ackedAt, mergeWait, plural, type AttentionItem } from './view.ts';

/** Items that say a session cannot go on until someone acts, whatever the thread says comes next. */
const STOPS = new Set(['decision', 'permission', 'typed', 'stopped', 'relay', 'launch-unconfirmed', 'launch-ambiguous', 'handoff-uncertain', 'handoff-unconfirmed', 'close-left']);

/** A task whose sessions hold places under the session limit, and what frees them. */
interface Holder {
  task: TaskRow;
  sessions: ParticipantRow[];
  /** finished, no-go, or converged; null while its work goes on. */
  ended: string | null;
  /** Ended, idle, and waiting for nothing but its close. */
  done: boolean;
  /** What of the developer's it waits on, in words; null when it can free its places without them, or a delegate can. */
  waitsOnYou: string | null;
  /** When its last session went quiet. */
  quietAt: string;
}

/** The tasks whose sessions the workspace's session limit counts, each with what it waits on. `items` are attention's other items, their delegates marked. */
function holdersOf(c: Ctx, client: string, items: readonly AttentionItem[]): Holder[] {
  const rows = all<ParticipantRow>(c.db, `SELECT p.* FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE i.client = ? AND i.lifecycle NOT IN ('advisor', 'writer') AND p.status IN ('launching', 'running', 'unconfirmed', 'ambiguous') ORDER BY t.created_at, t.id, p.id`, client);
  return [...new Set(rows.map((p) => p.task_id))].map((id) => {
    const task = q.task(c.db, id)!;
    const sessions = rows.filter((p) => p.task_id === id);
    return { task, sessions, quietAt: sessions.map((p) => p.state_at ?? '').sort().at(-1)!, ...standing(c, task, sessions, items.filter((i) => i.task === id)) };
  });
}

function standing(c: Ctx, task: TaskRow, sessions: readonly ParticipantRow[], items: readonly AttentionItem[]): Pick<Holder, 'ended' | 'done' | 'waitsOnYou'> {
  const goesOn = { ended: null, done: false, waitsOnYou: null };
  // One that works, or is still starting or ending, can free its place by itself.
  if (deferring(task) || sessions.some((p) => p.status === 'launching' || !['idle', 'exited', 'permission'].includes(p.state))) return goesOn;
  const stop = items.find((i) => STOPS.has(i.kind) && isYours(i));
  const stopped = stop ? (stop.kind === 'decision' ? `your answer to ${stop.key.split(':')[1]}` : `its [${stop.kind}] item`) : null;
  if (task.closed_at) return { ...goesOn, waitsOnYou: stopped };
  // A prompt Callboard has still to type, one typed since its session last went quiet, or a briefing still being written: work goes on.
  const coming = one(c.db, `SELECT 1 FROM handoffs h JOIN participants p ON p.id = h.to_participant WHERE h.task_id = ?
      AND (h.status IN ('pending', 'sending') OR (h.status = 'sent' AND h.sending_at > COALESCE(p.state_at, '')))`, task.id)
    || one(c.db, "SELECT 1 FROM briefings WHERE task_id = ? AND status IN ('queued', 'briefing')", task.id);
  let next;
  try {
    next = taskSnapshot(c, task).prediction;
  } catch {
    return goesOn;
  }
  if (next.next !== 'converged' && next.next !== 'finished') {
    if (stopped) return { ...goesOn, waitsOnYou: stopped };
    return next.next === 'waiting-on-yao' ? { ...goesOn, waitsOnYou: next.why === 'question' ? 'your answer' : 'your decision' } : goesOn;
  }
  const ended = next.next === 'converged' ? 'converged' : next.report.outcome === 'no-go' ? 'no-go' : 'finished';
  if (stopped) return { ended, done: false, waitsOnYou: stopped };
  if (coming) return { ...goesOn, ended };
  const pr = q.pr(c.db, task.id);
  if (pr?.state === 'OPEN') {
    // Checks, a push, or a conflict still to settle are the author's or a delegate's.
    const merge = next.next === 'converged' ? mergeWait(c.db, task.id, next.round.commit) : undefined;
    return { ended, done: false, waitsOnYou: merge ?? null };
  }
  const delegated = coveringTask(c.db, 'cleanup', task.id).length > 0 || (ended === 'converged' && coveringTask(c.db, 'converged', task.id).length > 0);
  // Converged with nothing merged and not acknowledged: its PR, or what happens to it, is still to be decided.
  if (next.next === 'converged' && pr?.state !== 'MERGED' && !ackedAt(c.db, task.id, next.round.n)) {
    return { ended, done: false, waitsOnYou: delegated ? null : `what to do with its converged review: callboard ack ${task.id}` };
  }
  // Callboard closes a merged task by itself unless something of the developer's holds that.
  const closing = mergedCloseWaits(c, task);
  if (Array.isArray(closing) && !closing.some((x) => x.command)) return { ...goesOn, ended };
  return { ended, done: true, waitsOnYou: delegated ? null : 'your close' };
}

/** The done tasks a delegate may close now, as checkDelegated judges it: under cleanup only one attention lists as sitting idle. */
function closableBy(c: Ctx, holders: readonly Holder[], agent: string, items: readonly AttentionItem[]): Holder[] {
  return holders.filter((h) => h.done && ((h.ended === 'converged' && coveringTask(c.db, 'converged', h.task.id, agent).length > 0)
    || (coveringTask(c.db, 'cleanup', h.task.id, agent).length > 0 && items.some((i) => i.key.startsWith(`cleanup:idle:${h.task.id}:`)))));
}

const and = (xs: readonly string[]) => (xs.length < 3 ? xs.join(' and ') : `${xs.slice(0, -1).join(', ')}, and ${xs.at(-1)}`);

/** "author fake-author and reviewer fake-reviewer of demo.3 wait to start (start)". */
function whoWaits(held: readonly HeldLaunch[]): string {
  return `${and(held.map((h) => `${h.p.role} ${h.p.agent_name}`))} of ${held[0]!.task.id} ${held.length === 1 ? 'waits' : 'wait'} to start (${held[0]!.w.via})`;
}

/** The command that raises the session limit just enough for these launches to start. */
function raiseLimit(c: Ctx, held: readonly HeldLaunch[]): string {
  const last = held.at(-1)!;
  return setCommand(c.db, last.task, SESSION_LIMIT, String(last.gate.sessions + (last.place ?? 1)));
}

const PLACEHOLDER: Record<string, string> = { 'resources.min-available': '<smaller size>', 'resources.max-pressure': '<higher percentage>' };

/**
 * The [waiting: ...] items. Built from attention's other items, once
 * markDelegated has marked them: whether a session that holds a place waits
 * on the developer is what those items say.
 */
export function launchWaitItems(c: Ctx, client: string | undefined, others: readonly AttentionItem[]): AttentionItem[] {
  const v: View = viewOf(c.db, client);
  const tasks = new Map<string, HeldLaunch[]>();
  // One waiting for a fetch needs nothing from anyone, and [tmux] says what one waiting for tmux needs.
  for (const h of heldLaunches(c.db)) {
    if ((v.client === null || h.client === v.client) && !h.until && !h.gate.ok && !deferring(h.task)) tasks.set(h.task.id, [...(tasks.get(h.task.id) ?? []), h]);
  }
  if (!tasks.size) return [];
  const items: AttentionItem[] = [];
  const seen = new Map<string, Holder[]>();
  const holders = (cl: string) => seen.get(cl) ?? (seen.set(cl, holdersOf(c, cl, others)), seen.get(cl)!);
  let m: Measured | null = null;
  const onLimit = new Map<string, HeldLaunch[]>();
  for (const held of tasks.values()) {
    const { task, client: cl, gate, w } = held[0]!;
    const ini = q.initiative(c.db, task.initiative_id)!;
    const agent = waitDelegate(c.db, task.id);
    const kind = `waiting: ${[...new Set(gate.reasons.map((r) => r.cause))].join(' and ')}`;
    const base = { kind, initiative: ini.name, task: task.id, participant: held[0]!.p.id };
    const start = `start it now: callboard start ${task.id}${held.length === 1 ? ` --role ${held[0]!.p.role}` : ''} --force`;
    const closes = agent ? closableBy(c, holders(cl), agent, others) : [];
    const delegateCloses = closes.map((h) => h.task.id);
    if (!onlyPolicy(gate.reasons)) {
      m ??= measure(c, v);
      // Another workspace's reservation is not this view's to change, so no command for it.
      const raise = gate.reasons.filter((r) => PLACEHOLDER[r.key]).map((r) => setCommand(c.db, task, r.key, PLACEHOLDER[r.key]!));
      const policy = gate.reasons.some((r) => r.kind === 'policy');
      const done = holders(cl).filter((h) => h.done).slice(0, 2).map((h) => `close a task that is done: callboard close ${h.task.id}`);
      items.push({
        ...base, key: `waiting:${task.id}:${w.since}`, at: w.since, delegateCloses,
        text: `${whoWaits(held)}: ${waitText(held)}. Largest consumers: ${consumersLine(v, m.tasks, m.tmpfs, m.mem)}. Callboard starts it by itself once there is room, oldest first.`,
        action: [...done, ...(raise.length ? [`raise the threshold: ${raise.join(' or ')}`] : []), ...(policy ? [`raise the session limit: ${raiseLimit(c, held)}`] : []), start].join('; or '),
      });
      continue;
    }
    if (closes.length) {
      // It could do nothing before the first of those tasks went quiet, so its time to answer counts from then.
      const since = closes.map((h) => h.quietAt).sort()[0]!;
      items.push({
        ...base, key: `waiting-limit:${task.id}:${w.since}`, at: [w.since, since].sort().at(-1)!, delegateCloses,
        text: `${whoWaits(held)}: ${waitText(held)}. ${and(closes.map((h) => `${h.task.id} (${h.ended})`))} ${closes.length === 1 ? 'is' : 'are'} done and ${closes.length === 1 ? 'holds' : 'hold'} ${plural(closes.reduce((n, h) => n + h.sessions.length, 0), 'place')}.`,
        action: `close what is done: callboard close ${delegateCloses.join(' ')}; or raise the session limit: ${raiseLimit(c, held)}`,
      });
      continue;
    }
    onLimit.set(cl, [...(onLimit.get(cl) ?? []), ...held]);
  }
  for (const [cl, held] of onLimit) {
    const hs = holders(cl);
    // Just gone quiet, a session may still be asking its question or taking its next prompt: the grace [stopped] gives it.
    const quiet = nowMs() - stoppedAfterMinutes(c.db) * 60_000;
    if (!hs.length || hs.some((h) => !h.waitsOnYou || Date.parse(h.quietAt) > quiet)) continue;
    const first = held[0]!;
    const waiting = [...new Set(held.map((h) => h.task.id))];
    const done = hs.filter((h) => h.done);
    const rest = hs.filter((h) => !h.done);
    items.push({
      key: `waiting-you:${first.task.id}:${first.w.since}`, kind: 'waiting: you', initiative: q.initiative(c.db, first.task.initiative_id)!.name, task: first.task.id, participant: null,
      at: [first.w.since, ...hs.map((h) => h.quietAt)].sort().at(-1)!,
      text: `Every session of workspace ${cl} that holds a place waits on you, so ${and(waiting)} cannot start: ${hs.map((h) => `${h.task.id} (${h.done ? h.ended : h.waitsOnYou})`).join(', ')}.`,
      action: [
        ...(done.length ? [`${and(done.map((h) => h.task.id))} ${done.length === 1 ? 'is' : 'are'} done: callboard close ${done.map((h) => h.task.id).join(' ')}`] : []),
        ...(rest.length ? [`settle ${rest.map((h) => `${h.task.id}: ${h.waitsOnYou}`).join('; ')}`] : []),
        `raise the session limit: ${raiseLimit(c, held)}`,
      ].join('; or '),
    });
  }
  return items;
}
