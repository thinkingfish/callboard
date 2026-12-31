// Messages between tasks' sessions, through the developer (callboard message).
//
// An agent asks Callboard to deliver a message to another task's session in
// its own workspace (message send, a signal through the spool). The
// developer is the gate, or a delegate they gave the messages kind
// (src/delegate.ts): attention lists each one, and they deliver it, edited or
// not, or decline it, and both sessions are told who did. Delivery is a handoff of kind message to the
// target, sent through the engine's own path (sendHandoff), so it waits for
// a busy, held, or parked session as Callboard's other prompts do, and goes
// with delivery on or off: delivering is an explicit step. The
// sender is told the outcome by a handoff of kind message-outcome. Neither
// kind is a turn of the review, and neither asks for a signal.
import { type DB, logEvent, now, tx } from './db.ts';
import { all, one, q, run, type HandoffRow, type ParticipantRow, type TaskRow } from './store.ts';
import { deliverable, sendHandoff, setHold, type Ctx } from './engine.ts';
import { MESSAGE_KINDS, messageOutcomePrompt, messagePrompt } from './core/prompts.ts';
import { DEFERRED, deferring } from './park.ts';
import { isHeld, markDelegated, messageRefusal } from './delegate.ts';
import { markerRefusal } from './speakers.ts';
import type { AttentionItem } from './view.ts';

export interface MessageRow {
  id: number;
  task_id: string;
  from_participant: string;
  to_participant: string;
  to_agent: string;
  spool_name: string | null;
  text: string;
  sent_text: string | null;
  status: 'open' | 'delivering' | 'delivered' | 'declined' | 'undelivered';
  reason: string | null;
  decided_by: string | null;
  decided_at: string | null;
  handoff_id: number | null;
  outcome_handoff: number | null;
  created_at: string;
  settled_at: string | null;
}

/** The roles a message goes to: a task's own sessions, never the workspace's advisor or writer. */
const TARGET_ROLES = new Set(['author', 'reviewer', 'worker']);

export const messageRef = (id: number) => `X${id}`;

/** The ID an X<n> (or a bare number) names, or null. */
export function parseMessageRef(ref: string | undefined): number | null {
  const m = /^[Xx]?(\d+)$/.exec((ref ?? '').trim());
  return m ? Number(m[1]) : null;
}

export function messageOf(db: DB, id: number): MessageRow | undefined {
  return one<MessageRow>(db, 'SELECT * FROM messages WHERE id = ?', id);
}

/** The workspace a task belongs to. */
function workspaceOf(db: DB, taskId: string): string | undefined {
  return one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', taskId)?.client;
}

/**
 * The session a message from a session of senderTask may go to, or why
 * not. A session of another workspace reads as no session at all: an
 * agent does not learn what another workspace holds.
 */
export function messageTarget(db: DB, senderTask: string, to: string): { target: ParticipantRow } | { refuse: string } {
  const client = workspaceOf(db, senderTask);
  const target = q.participant(db, to);
  if (!target || !client || workspaceOf(db, target.task_id) !== client) {
    const example = one<{ id: string }>(db,
      `SELECT p.id FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
       WHERE i.client = ? AND i.lifecycle = 'active' AND t.closed_at IS NULL AND t.id != ? AND p.role IN ('author', 'reviewer', 'worker') ORDER BY t.created_at, p.id LIMIT 1`,
      client ?? '', senderTask)?.id ?? 'demo.2.author';
    return { refuse: `no session ${to} in workspace ${client ?? '?'}; name one as <task>.<role>, for example ${example}` };
  }
  if (target.task_id === senderTask) return { refuse: `${to} is a session of your own task, ${senderTask}: the review exchange carries what it needs to know` };
  const task = q.task(db, target.task_id)!;
  const ini = q.initiative(db, task.initiative_id);
  if (!TARGET_ROLES.has(target.role) || ini?.lifecycle !== 'active') {
    return { refuse: `${to} is the workspace's ${target.role}, not a task's session; a message goes to another task's author, reviewer, or worker` };
  }
  if (task.closed_at) return { refuse: `${task.id} is closed, so ${to} takes no messages` };
  if (target.status === 'external') return { refuse: `${to} runs outside Callboard, which cannot type into it; raise it with callboard ask instead` };
  return { target };
}

/** Why a message's text cannot be sent, or null. */
export function messageTextRefusal(text: string): string | null {
  return markerRefusal(text, 'Callboard starts it with its own line naming you');
}

/**
 * A message signal from the spool: recorded as open, for the developer.
 * Throws, so the signal is rejected, when it may not go. An entry read again
 * (a crash before it was removed) returns the message it recorded.
 */
export function ingestMessage(c: Ctx, d: Record<string, unknown>, spool: string): number {
  const again = one<{ id: number }>(c.db, 'SELECT id FROM messages WHERE spool_name = ?', spool);
  if (again) return again.id;
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`message names unknown task "${String(d['task'] ?? '')}"`);
  if (task.closed_at) throw new Error(`message for ${task.id}, which is closed (${task.outcome}); callboard reopen ${task.id} first`);
  const pid = typeof d['participant'] === 'string' ? d['participant'] : '';
  const from = pid ? q.participant(c.db, pid) : undefined;
  if (!from) throw new Error('a message comes from a session Callboard launched, which names itself; this one named none Callboard knows');
  const text = String(d['text'] ?? '').trim();
  const bad = messageTextRefusal(text);
  if (bad) throw new Error(`message: ${bad}`);
  const to = messageTarget(c.db, task.id, String(d['to'] ?? ''));
  if ('refuse' in to) throw new Error(to.refuse);
  return tx(c.db, () => {
    const id = run(c.db, "INSERT INTO messages (task_id, from_participant, to_participant, to_agent, spool_name, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'open', ?)",
      task.id, from.id, to.target.id, to.target.agent_name, spool, text, String(d['at'] ?? now())).lastId;
    logEvent(c.db, 'message', `X${id} from ${from.agent_name} to ${to.target.id}, for the developer to deliver or decline: ${excerpt(text)}`, { task: task.id, participant: from.id });
    return id;
  });
}

function excerpt(text: string, n = 80): string {
  const flat = text.trim().replace(/\s+/g, ' ');
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat;
}

function lastRound(db: DB, taskId: string): number {
  return one<{ n: number | null }>(db, 'SELECT MAX(n) AS n FROM rounds WHERE task_id = ?', taskId)?.n ?? 0;
}

/** Inserts a handoff whose prompt names its own ID; returns that ID, or the existing one's for the same trigger. */
export function addHandoff(db: DB, task: TaskRow, key: string, kind: string, to: string, prompt: (id: number) => string): number {
  const existing = one<{ id: number }>(db, 'SELECT id FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key);
  if (existing) return existing.id;
  const id = run(db, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
                      VALUES (?, ?, ?, ?, ?, NULL, ?, '', 'pending', ?)`, task.id, key, kind, to, task.branch, lastRound(db, task.id), now()).lastId;
  run(db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', prompt(id), id);
  logEvent(db, 'handoff-created', `H${id} ${kind} to ${to} (${key})`, { task: task.id, participant: to });
  return id;
}

/** Why a handoff of a message waits, or null when it was sent. */
function waitsWhy(c: Ctx, task: TaskRow, h: HandoffRow): string | null {
  if (h.status === 'sent') return null;
  const to = q.participant(c.db, h.to_participant)!;
  if (deferring(task)) return `${task.id} is parked: it goes after callboard resume ${task.id}`;
  return h.hold_reason?.replace(/^waiting: /, '') ?? deliverable(c, to).why;
}

/**
 * Why a prompt to a session waits for its answer, which goes before every
 * other prompt to it (as deliverPending orders them), or null: an answer
 * not sent yet, while delivery sends it, including one the developer gave
 * whose handoff the next pass makes (ensureAnswerHandoffs' rule: answered
 * through Callboard, asked by this session in its own task); or one whose
 * send was cut short (sending, uncertain), until evidence or the developer
 * settles it. An answer lives in its asker's task.
 */
function answerFirst(db: DB, to: string, delivery: boolean): string | null {
  const a = one<HandoffRow>(db, `SELECT * FROM handoffs WHERE to_participant = ? AND kind = 'answer' AND status IN (${delivery ? "'pending', " : ''}'sending', 'uncertain') ORDER BY id LIMIT 1`, to);
  if (a) return `waiting: the answer to ${a.trigger_key.slice('answer:'.length)} (H${a.id}) goes first`;
  if (!delivery) return null;
  const qn = one<{ id: number }>(db, `SELECT qn.id FROM questions qn JOIN participants p ON p.id = qn.raised_by AND p.task_id = qn.task_id
    WHERE qn.raised_by = ? AND qn.status = 'answered' AND qn.answered_via = 'callboard'
      AND NOT EXISTS (SELECT 1 FROM handoffs h WHERE h.task_id = qn.task_id AND h.trigger_key = 'answer:Q' || qn.id) ORDER BY qn.id LIMIT 1`, to);
  return qn ? `waiting: the answer to Q${qn.id} goes first` : null;
}

/** The delegate that decided a message, or null for the developer: decided_by names either, and no delegate is called developer (delegate add). */
const delegateOf = (by: string | null) => (by === 'developer' ? null : by);

/** A decision goes on the log of both tasks, the sender's and the target's. */
function logDecision(db: DB, m: MessageRow, kind: string, detail: string): void {
  logEvent(db, kind, detail, { task: m.task_id, participant: m.from_participant });
  const to = q.participant(db, m.to_participant);
  if (to) logEvent(db, kind, detail, { task: to.task_id, participant: to.id });
}

const byText = (by: string) => (delegateOf(by) ? `by ${by} under delegation (messages)` : 'by the developer');

/** Sends one pending message handoff, or records why it waits: behind a parked task's resume, or its session's answer. */
function trySend(c: Ctx, task: TaskRow, h: HandoffRow): boolean {
  if (deferring(task)) {
    setHold(c, h, DEFERRED);
    return false;
  }
  const first = answerFirst(c.db, h.to_participant, !!q.initiative(c.db, task.initiative_id)?.delivery);
  if (first) {
    setHold(c, h, first);
    return false;
  }
  return sendHandoff(c, task, h);
}

/**
 * The developer, or a delegate, delivers a message: a handoff to the target, typed at once
 * when the session is idle, otherwise sent by the pass that finds it so. The
 * caller holds the tick lock, and a delegate is judged again under it: the
 * delegation may have gone since the command was allowed. by: 'developer', or
 * the delegate's name. edited: their text in place of the sender's, or null.
 */
export function deliverMessage(c: Ctx, id: number, by: string, edited: string | null): { refuse: string } | { handoff: number; waits: string | null } {
  const m = messageOf(c.db, id);
  if (!m) return { refuse: `no message X${id}` };
  if (m.status !== 'open') return { refuse: `X${id} is ${m.status}` };
  const no = delegateOf(by) && messageRefusal(c.db, m, by);
  if (no) return { refuse: no };
  const target = q.participant(c.db, m.to_participant);
  if (!target) return { refuse: `${m.to_participant} is no longer planned: decline X${id} with callboard message decline X${id}` };
  const task = q.task(c.db, target.task_id)!;
  if (task.closed_at) return { refuse: `${task.id} is closed, so X${id} cannot reach ${target.id}: decline it with callboard message decline X${id}` };
  const changed = edited !== null && edited.trim() !== m.text.trim() ? edited.trim() : null;
  if (changed !== null) {
    const bad = messageTextRefusal(changed);
    if (bad) return { refuse: `your text: ${bad}` };
  }
  const from = q.participant(c.db, m.from_participant)!;
  const h = tx(c.db, () => {
    const h = addHandoff(c.db, task, `message:X${id}`, 'message', target.id, (hid) => messagePrompt({
      id: hid, message: id, text: changed ?? m.text, edited: changed !== null, toTask: task.id, by: delegateOf(by),
      from: { agent: from.agent_name, role: from.role, task: m.task_id, participant: from.id },
    }));
    run(c.db, "UPDATE messages SET status = 'delivering', sent_text = ?, decided_by = ?, decided_at = ?, handoff_id = ? WHERE id = ?", changed, by, now(), h, id);
    logDecision(c.db, m, 'message-delivering', `X${id} to ${target.id} approved ${byText(by)}${changed !== null ? ', edited' : ''}: H${h}`);
    return h;
  });
  const row = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE id = ?', h)!;
  trySend(c, task, row);
  settleMessage(c, id);
  return { handoff: h, waits: waitsWhy(c, task, one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE id = ?', h)!) };
}

/**
 * The developer, or a delegate (by), declines a message: open, or approved but
 * not typed yet. A delegate withdraws only what it approved itself. The sender
 * is told, with the reason if any.
 */
export function declineMessage(c: Ctx, id: number, by: string, reason: string | null): { refuse: string } | { told: ParticipantRow | null } {
  const m = messageOf(c.db, id);
  if (!m) return { refuse: `no message X${id}` };
  if (m.status !== 'open' && m.status !== 'delivering') return { refuse: `X${id} is ${m.status}` };
  if (delegateOf(by)) {
    const no = messageRefusal(c.db, m, by);
    if (no) return { refuse: no };
    if (m.status === 'delivering' && m.decided_by !== by) {
      const theirs = delegateOf(m.decided_by);
      return { refuse: `X${id} was approved by ${theirs ?? 'the developer'}, so only ${theirs ? `${theirs} or ` : ''}the developer can withdraw it` };
    }
  }
  const why = reason?.trim() || null;
  // The reason goes into the sender's session, whose hook would read a marker it quotes as Callboard's.
  const bad = why && markerRefusal(why, 'Callboard quotes it to the sender');
  if (bad) return { refuse: `your reason: ${bad}` };
  const ok = tx(c.db, () => {
    // Only a handoff not typed yet is called off: one sending or sent may have reached the session.
    if (m.handoff_id !== null && !run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ? AND status = 'pending'", `declined by ${by}`, m.handoff_id).changes) return null;
    run(c.db, "UPDATE messages SET status = 'declined', reason = ?, decided_by = ?, decided_at = COALESCE(decided_at, ?), settled_at = ? WHERE id = ?", why, by, now(), now(), id);
    logDecision(c.db, m, 'message-declined', `X${id} to ${m.to_participant} declined ${byText(by)}${why ? `: ${why}` : ''}`);
    // In the same transaction: a decline is never recorded without the sender's outcome.
    return { told: tellSender(c.db, id) };
  });
  if (!ok) return { refuse: `X${id} is being typed into ${m.to_participant} already, so it can no longer be declined` };
  return ok;
}

/**
 * The handoff that tells the sender how its message ended, once: none when
 * the sender's task is closed or its session is gone. Returns the sender it
 * goes to, or null. The caller's transaction holds it with the settlement.
 */
function tellSender(db: DB, id: number): ParticipantRow | null {
  const m = messageOf(db, id)!;
  const task = q.task(db, m.task_id);
  const from = q.participant(db, m.from_participant);
  if (!task || !from || task.closed_at) {
    logEvent(db, 'message-outcome', `X${id} ${m.status}; ${m.task_id} is ${task ? 'closed' : 'gone'}, so ${from?.agent_name ?? m.from_participant} is not told`, { task: task?.id });
    return null;
  }
  const agent = q.participant(db, m.to_participant)?.agent_name ?? m.to_agent;
  const outcome = m.status === 'delivered' ? 'delivered' : m.status === 'declined' ? 'declined' : 'undelivered';
  const h = addHandoff(db, task, `message-outcome:X${id}`, 'message-outcome', from.id, (hid) => messageOutcomePrompt({
    id: hid, message: id, to: m.to_participant, agent, outcome, reason: m.reason, edited: m.sent_text, by: delegateOf(m.decided_by),
  }));
  run(db, 'UPDATE messages SET outcome_handoff = ? WHERE id = ?', h, id);
  return from;
}

/**
 * Planned sessions removed before they started (a replan to another shape,
 * or the task discarded): each message still on its way to one is not
 * delivered, and its sender is told why. The caller's transaction removes
 * them, and their handoffs, with this.
 */
export function settleRemoved(db: DB, participants: string[], why: (p: string) => string): void {
  for (const p of participants) {
    for (const m of all<{ id: number }>(db, "SELECT id FROM messages WHERE to_participant = ? AND status IN ('open', 'delivering') ORDER BY id", p)) {
      run(db, "UPDATE messages SET status = 'undelivered', reason = ?, settled_at = ? WHERE id = ?", why(p), now(), m.id);
      logEvent(db, 'message-undelivered', `X${m.id} to ${p} not delivered: ${why(p)}`);
      tellSender(db, m.id);
    }
  }
}

/**
 * Settles a message on its way: delivered once its handoff is sent, not
 * delivered once its handoff was cancelled or the target's task closed
 * before it went. Either way, the sender is told.
 */
function settleMessage(c: Ctx, id: number): void {
  const m = messageOf(c.db, id);
  if (!m || m.status !== 'delivering' || m.handoff_id === null) return;
  const h = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE id = ?', m.handoff_id);
  if (!h) return;
  const target = q.task(c.db, h.task_id)!;
  let status: 'delivered' | 'undelivered' | null = null;
  let reason: string | null = null;
  if (h.status === 'sent') status = 'delivered';
  else if (h.status === 'cancelled') {
    status = 'undelivered';
    // Closing a task cancels its pending handoffs ("task closed"): said in the message's own terms.
    reason = target.closed_at ? `${target.id} closed before it could be delivered` : (h.hold_reason ?? 'its handoff was cancelled');
  } else if (target.closed_at && h.status === 'pending') {
    reason = `${target.id} closed before it could be delivered`;
    if (!run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ? AND status = 'pending'", reason, h.id).changes) return;
    status = 'undelivered';
  }
  if (!status) return;
  tx(c.db, () => {
    run(c.db, 'UPDATE messages SET status = ?, reason = COALESCE(reason, ?), settled_at = ? WHERE id = ?', status, reason, now(), id);
    logEvent(c.db, `message-${status}`, `X${id} to ${m.to_participant} ${status === 'delivered' ? `delivered (H${h.id})` : `not delivered: ${reason}`}`, { task: m.task_id, participant: m.from_participant });
    tellSender(c.db, id);
  });
}

/** Each pass: messages on their way are settled as their handoffs go, or as their targets' tasks close. */
export function settleMessages(c: Ctx): void {
  for (const m of all<{ id: number }>(c.db, "SELECT id FROM messages WHERE status = 'delivering' ORDER BY id")) settleMessage(c, m.id);
}

/**
 * A task's pending message handoffs, sent with delivery on or off: each is
 * an explicit step of the developer's or their delegate's, as a park is. deliverPending leaves them to
 * this.
 */
export function sendMessageHandoffs(c: Ctx, task: TaskRow): void {
  const kinds = [...MESSAGE_KINDS];
  const pending = all<HandoffRow>(c.db, `SELECT * FROM handoffs WHERE task_id = ? AND status = 'pending' AND kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY id`, task.id, ...kinds);
  for (const h of pending) {
    if (trySend(c, task, h)) {
      const m = one<{ id: number }>(c.db, 'SELECT id FROM messages WHERE handoff_id = ?', h.id);
      if (m) settleMessage(c, m.id);
    }
  }
}

/** The delegate that holds an open message now, as attention lists it, or null while it is the developer's. */
function heldBy(db: DB, m: MessageRow): string | null {
  // The task its item stands on (messageItems): the sender's, or the target's once the sender's closed.
  const task = q.task(db, m.task_id)?.closed_at ? q.participant(db, m.to_participant)?.task_id : m.task_id;
  const item: AttentionItem = { key: `message:X${m.id}`, kind: 'message', initiative: '', task: task ?? m.task_id, at: m.created_at, text: '', action: '' };
  markDelegated(db, [item]);
  return isHeld(item) ? item.delegated!.agent : null;
}

/** The messages a workspace's tasks sent, open first, for callboard message list; settled ones only with all. */
export function messagesText(db: DB, client: string | undefined, withSettled: boolean): string {
  const rows = all<MessageRow>(db,
    `SELECT m.* FROM messages m JOIN tasks t ON t.id = m.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE (? IS NULL OR i.client = ?) ${withSettled ? '' : "AND m.status IN ('open', 'delivering')"}
     ORDER BY m.status != 'open', m.id`, client ?? null, client ?? null);
  if (!rows.length) return withSettled ? 'No messages.' : 'No messages wait for you. callboard message list --all shows the settled ones too.';
  const out: string[] = [];
  for (const m of rows) {
    const from = q.participant(db, m.from_participant);
    const to = q.participant(db, m.to_participant);
    const state = m.status === 'open' ? `waits for ${heldBy(db, m) ?? 'you'}` : m.status + (m.reason ? `: ${m.reason}` : '');
    out.push(`X${m.id}  ${m.created_at.slice(0, 16).replace('T', ' ')}  from ${from?.agent_name ?? m.from_participant} (${m.from_participant}) to ${m.to_participant} (${to?.agent_name ?? m.to_agent})  ${state}`);
    // Who edited it is the event's to say: decided_by names whoever withdrew an edit, once someone did.
    // The sender's log, since messages from before both tasks were logged have the event only there.
    if (m.sent_text !== null) out.push(`  (edited: not ${from?.agent_name ?? m.from_participant}'s own words; the message-delivering line for X${m.id} in callboard log ${m.task_id} -n 500 says who edited it; if it is not there, raise -n)`);
    out.push(...(m.sent_text ?? m.text).split('\n').map((l) => `  ${l}`));
    if (m.status === 'open') out.push(`  → callboard message deliver X${m.id} [--file <your edited copy>]; or callboard message decline X${m.id} [--reason "<why>"]`);
  }
  return out.join('\n');
}

/** What the console's message dialog shows: who sent it, to whom, the target's state now, and the text. */
export interface MessageView {
  id: number;
  from: string;
  to: string;
  toAgent: string;
  /** The target's session as it is now, in words: "working", "idle", "planned", "parked". */
  toState: string;
  text: string;
  /** Set when the sender's task is closed: an outcome does not reach it. */
  senderClosed: boolean;
}

/** A task's open messages, as attention lists them: each the developer's to deliver or decline. */
export function messageItems(c: Ctx, t: TaskRow & { ini_name: string }): (AttentionItem & { message: MessageView })[] {
  const out: (AttentionItem & { message: MessageView })[] = [];
  // Its own tasks' messages; and one to its sessions from a task closed since, which no other task lists.
  const open = all<MessageRow>(c.db, `SELECT m.* FROM messages m JOIN tasks s ON s.id = m.task_id JOIN participants p ON p.id = m.to_participant
    WHERE m.status = 'open' AND ((m.task_id = ?1 AND s.closed_at IS NULL) OR (p.task_id = ?1 AND s.closed_at IS NOT NULL)) ORDER BY m.id`, t.id);
  for (const m of open) {
    const senderClosed = m.task_id !== t.id;
    const from = q.participant(c.db, m.from_participant)!;
    const to = q.participant(c.db, m.to_participant)!;
    const toTask = q.task(c.db, to.task_id)!;
    const toState = deferring(toTask) ? 'parked' : to.status === 'running' ? to.state : to.status;
    const who = `X${m.id} from ${from.agent_name} (${from.role} on ${m.task_id}) to ${to.id} (${to.agent_name}, ${to.role} on ${to.task_id})`;
    out.push({
      key: `message:X${m.id}`, kind: 'message', initiative: t.ini_name, task: t.id, at: m.created_at, participant: from.id,
      text: `${who}: ${m.text}`,
      brief: `X${m.id}: ${from.agent_name} asks you to relay a message to ${to.id}; it is in callboard attention`,
      action: `callboard message deliver X${m.id} [--file <your edited copy>]; or callboard message decline X${m.id} [--reason "<why>"]` +
        (toTask.closed_at ? `. ${toTask.id} is closed, so only decline is left` : '') +
        (senderClosed ? `. ${m.task_id} is closed, so ${from.agent_name} is not told the outcome` : ''),
      message: { id: m.id, from: `${from.agent_name} (${from.role} on ${m.task_id})`, to: to.id, toAgent: to.agent_name, toState, text: m.text, senderClosed },
    });
  }
  return out;
}
