// A delegate's own record, per workspace: the standing instructions the
// developer gave it (callboard instruction), each use of one, and every
// change with who made it and why; its working notes (callboard worknote);
// the handoff a fresh session of any harness resumes from (callboard
// delegate handoff); and the questions it asks the developer without naming a
// task (callboard ask --as A). The rules are in src/core/standing.ts; this
// file reads and writes the database, and gathers what the handoff renders.
import { chmodSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { type QuestionRow, type TaskRow, all, one, q, run } from './store.ts';
import { inWorkspace } from './renamemoves.ts';
import { type Ctx, isSolo, taskSnapshot } from './engine.ts';
import { documentDir } from './documents.ts';
import { attention, stage } from './view.ts';
import { scopeLabel, type DelegationRow } from './delegate.ts';
import {
  type HandoffData, type HandoffSeen, type StandingKind, type StandingRow, type StandingState, type WorknoteKind, type WorknoteRow,
  endLabel, renderHandoff, standingState, tasksOf, usesLabel,
} from './core/standing.ts';

/** The delegate a command runs as, and its workspace: set by the CLI's gate for an agent's own record. */
export interface Self {
  agent: string;
  client: string;
}

// ---------------------------------------------------------------- whose record

/** The workspaces where an agent holds a delegation, by name. */
export function delegateWorkspaces(db: DB, agent: string): string[] {
  return all<{ client: string }>(db, 'SELECT DISTINCT client FROM delegations WHERE agent = ? ORDER BY client', agent).map((r) => r.client);
}

/**
 * The workspace of an agent's own record: the one named, or the only one
 * where it holds a delegation. A workspace where it holds none is refused in
 * the same words whether or not it exists.
 */
export function delegateWorkspace(db: DB, agent: string, named?: string): { client: string } | { refuse: string } {
  const ws = delegateWorkspaces(db, agent);
  if (!ws.length) return { refuse: `${agent} holds no delegation in any workspace, so it keeps no standing instructions, working notes, or handoff in Callboard` };
  if (named !== undefined) return ws.includes(named) ? { client: named } : { refuse: `${agent} holds no delegation in a workspace named ${named}` };
  if (ws.length > 1) return { refuse: `${agent} holds delegations in workspaces ${ws.join(', ')}: name one with --workspace` };
  return { client: ws[0]! };
}

/** The task, when it is the workspace's; another workspace's task is unknown here. */
export function taskIn(db: DB, client: string, id: string): TaskRow | null {
  return one<TaskRow>(db, 'SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ? AND i.client = ?', id, client) ?? null;
}

const openTask = (db: DB) => (id: string) => {
  const t = q.task(db, id);
  return !!t && !t.closed_at;
};

// ---------------------------------------------------------------- standing instructions

export function standingOf(db: DB, id: number): StandingRow | null {
  return one<StandingRow>(db, 'SELECT * FROM standing WHERE id = ?', id) ?? null;
}

export function stateOf(db: DB, s: StandingRow): StandingState {
  return standingState(s, nowMs(), openTask(db));
}

/** Instructions, oldest first, of the workspaces and agent named (all of them when none is). */
export function standingRows(db: DB, f: { clients?: string[]; agent?: string } = {}): StandingRow[] {
  return all<StandingRow>(db, 'SELECT * FROM standing ORDER BY client, agent, id')
    .filter((s) => (!f.clients || f.clients.includes(s.client)) && (f.agent === undefined || s.agent === f.agent));
}

export function usesOf(db: DB, id: number): { n: number; last: { at: string; task: string | null } | null } {
  const n = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM standing_uses WHERE standing_id = ?', id)!.n;
  const last = one<{ at: string; task_id: string | null }>(db, 'SELECT at, task_id FROM standing_uses WHERE standing_id = ? ORDER BY id DESC LIMIT 1', id);
  return { n, last: last ? { at: last.at, task: last.task_id } : null };
}

const snapshot = (s: StandingRow) => JSON.stringify({ kind: s.kind, topic: s.topic, text: s.text, source: s.source, source_on: s.source_on, ends_at: s.ends_at, tasks: tasksOf(s), ended_at: s.ended_at });

function log(db: DB, s: StandingRow, action: 'add' | 'change' | 'end', by: string, because: string, before: StandingRow | null): void {
  run(db, 'INSERT INTO standing_log (client, standing_id, action, by, because, before, after, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    s.client, s.id, action, by, because, before ? snapshot(before) : null, snapshot(s), now());
  const who = by === 'developer' ? 'the developer' : by;
  logEvent(db, 'standing', `G${s.id} ${action === 'add' ? 'added' : action === 'change' ? 'changed' : 'ended'} by ${who} for ${s.agent} in workspace ${s.client} ([${s.kind}] ${s.topic}): "${because}"`);
}

export interface StandingFields {
  kind: StandingKind;
  topic: string;
  text: string;
  source: string;
  sourceOn: string;
  endsAt: string | null;
  tasks: string[];
}

export function addStanding(db: DB, client: string, agent: string, f: StandingFields, by: string): StandingRow {
  return tx(db, () => {
    const at = now();
    const r = run(db, 'INSERT INTO standing (client, agent, kind, topic, text, source, source_on, ends_at, tasks_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      client, agent, f.kind, f.topic, f.text, f.source, f.sourceOn, f.endsAt, JSON.stringify(f.tasks), at, at);
    const s = standingOf(db, r.lastId)!;
    log(db, s, 'add', by, f.source, null);
    return s;
  });
}

/** Changes the fields given; returns the names of those that changed. A change with the developer's words makes them its source. */
export function changeStanding(db: DB, s: StandingRow, f: Partial<StandingFields> & { end?: boolean }, by: string, because: string, quoted: boolean): string[] {
  const changed: string[] = [];
  const next = { ...s };
  if (f.kind !== undefined && f.kind !== s.kind) (next.kind = f.kind, changed.push('kind'));
  if (f.topic !== undefined && f.topic !== s.topic) (next.topic = f.topic, changed.push('topic'));
  if (f.text !== undefined && f.text !== s.text) (next.text = f.text, changed.push('text'));
  if (f.end) {
    const tasks = JSON.stringify(f.tasks ?? []);
    if ((f.endsAt ?? null) !== s.ends_at || tasks !== s.tasks_json) {
      next.ends_at = f.endsAt ?? null;
      next.tasks_json = tasks;
      changed.push('end');
    }
  }
  if (!changed.length) return [];
  if (quoted) {
    next.source = because;
    next.source_on = f.sourceOn ?? s.source_on;
  }
  tx(db, () => {
    next.updated_at = now();
    run(db, 'UPDATE standing SET kind = ?, topic = ?, text = ?, source = ?, source_on = ?, ends_at = ?, tasks_json = ?, updated_at = ? WHERE id = ?',
      next.kind, next.topic, next.text, next.source, next.source_on, next.ends_at, next.tasks_json, next.updated_at, s.id);
    log(db, next, 'change', by, because, s);
  });
  return changed;
}

export function endStanding(db: DB, s: StandingRow, by: string, because: string): void {
  tx(db, () => {
    const at = now();
    run(db, 'UPDATE standing SET ended_at = ?, ended_by = ?, updated_at = ? WHERE id = ?', at, by, at, s.id);
    log(db, { ...s, ended_at: at, ended_by: by }, 'end', by, because, s);
  });
}

export function useStanding(db: DB, s: StandingRow, agent: string, task: string | null, note: string | null): number {
  run(db, 'INSERT INTO standing_uses (standing_id, agent, task_id, note, at) VALUES (?, ?, ?, ?, ?)', s.id, agent, task, note, now());
  logEvent(db, 'standing-use', `${agent} acted under G${s.id} (${s.topic})${note ? `: ${note}` : ''}`, { task });
  return usesOf(db, s.id).n;
}

const sentence = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;
const day = (iso: string) => iso.slice(0, 10);

/** Why an instruction is no longer in force, in words. */
export function notInForce(db: DB, s: StandingRow, state: StandingState): string {
  if (state === 'ended') {
    const why = one<{ because: string }>(db, "SELECT because FROM standing_log WHERE standing_id = ? AND action = 'end' ORDER BY id DESC LIMIT 1", s.id)?.because;
    return `ended by ${s.ended_by === 'developer' ? 'the developer' : s.ended_by ?? 'the developer'}${why ? `: "${why}"` : ''}`;
  }
  if (state === 'expired') return `expired ${s.ends_at}`;
  return `its tasks are done (${tasksOf(s).join(', ')})`;
}

function standingLines(db: DB, s: StandingRow): string[] {
  const state = stateOf(db, s);
  const u = usesOf(db, s.id);
  const end = endLabel(s);
  if (state !== 'in force') {
    const when = state === 'ended' ? ` ${day(s.ended_at!)}` : '';
    const why = state === 'ended' ? `ended by ${s.ended_by === 'developer' ? 'the developer' : s.ended_by}${when}` : notInForce(db, s, state);
    return [`G${s.id} [${s.kind}] ${s.topic} (${why}): ${s.text}`];
  }
  return [
    `G${s.id} [${s.kind}] ${s.topic}: ${s.text}`,
    `   From the developer, ${s.source_on}: "${s.source}".${end ? ` ${sentence(end)}.` : ''} ${sentence(usesLabel(u.n, u.last))}.`,
  ];
}

/** The delegates of the workspaces named, with the agent filter: every (workspace, agent) pair holding a delegation, or an instruction. */
function delegatePairs(db: DB, clients: string[] | null, agent?: string): { client: string; agent: string }[] {
  const pairs = all<{ client: string; agent: string }>(db,
    'SELECT DISTINCT client, agent FROM delegations UNION SELECT DISTINCT client, agent FROM standing UNION SELECT DISTINCT client, agent FROM worknotes ORDER BY client, agent');
  return pairs.filter((p) => (!clients || clients.includes(p.client)) && (agent === undefined || p.agent === agent));
}

/** callboard instruction list: by workspace and delegate, the instructions in force, the rest counted (or listed with all), and the log with log. */
export function standingText(db: DB, f: { clients: string[] | null; agent?: string; all?: boolean; log?: boolean }): string {
  const out: string[] = [];
  for (const p of delegatePairs(db, f.clients, f.agent)) {
    const rows = standingRows(db, { clients: [p.client], agent: p.agent });
    const live = rows.filter((s) => stateOf(db, s) === 'in force');
    const rest = rows.filter((s) => stateOf(db, s) !== 'in force');
    if (out.length) out.push('');
    out.push(rows.length
      ? `${p.agent} in workspace ${p.client}: ${live.length} standing instruction${live.length === 1 ? '' : 's'} in force`
      : `${p.agent} in workspace ${p.client}: no standing instructions`);
    for (const s of f.all ? rows : live) out.push(...standingLines(db, s));
    if (!f.all && rest.length) out.push(`   ${rest.length} no longer in force: callboard instruction list --agent ${p.agent} --all`);
    if (f.log) {
      const entries = all<{ standing_id: number; action: string; by: string; because: string; at: string }>(db,
        'SELECT l.standing_id, l.action, l.by, l.because, l.at FROM standing_log l JOIN standing s ON s.id = l.standing_id WHERE s.client = ? AND s.agent = ? ORDER BY l.id',
        p.client, p.agent);
      if (entries.length) out.push('   Changes:');
      for (const e of entries) out.push(`   ${e.at} G${e.standing_id} ${e.action} by ${e.by}: "${e.because}"`);
    }
  }
  return out.length ? out.join('\n') : 'No delegates, so no standing instructions. A delegate is an agent you delegated to: callboard delegate add <agent> ...';
}

/** "3 standing instructions in force", for delegate list; null when none is. */
export function inForceCount(db: DB, client: string, agent: string): number {
  return standingRows(db, { clients: [client], agent }).filter((s) => stateOf(db, s) === 'in force').length;
}

// ---------------------------------------------------------------- working notes

export function worknoteOf(db: DB, id: number): WorknoteRow | null {
  return one<WorknoteRow>(db, 'SELECT * FROM worknotes WHERE id = ?', id) ?? null;
}

export function addWorknote(db: DB, self: Self, kind: WorknoteKind, task: string | null, text: string): number {
  const at = now();
  return run(db, 'INSERT INTO worknotes (client, agent, kind, task_id, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    self.client, self.agent, kind, task, text, at, at).lastId;
}

export function changeWorknote(db: DB, id: number, text: string): void {
  run(db, 'UPDATE worknotes SET text = ?, updated_at = ? WHERE id = ?', text, now(), id);
}

export function doneWorknote(db: DB, id: number, note: string | null): void {
  const at = now();
  run(db, 'UPDATE worknotes SET done_at = ?, done_note = ?, updated_at = ? WHERE id = ?', at, note, at, id);
}

export function openWorknotes(db: DB, client: string, agent: string): WorknoteRow[] {
  return all<WorknoteRow>(db, 'SELECT * FROM worknotes WHERE client = ? AND agent = ? AND done_at IS NULL ORDER BY id', client, agent);
}

/** callboard worknote list: by workspace and delegate, the open notes, or every note with all. */
export function worknoteText(db: DB, f: { clients: string[] | null; agent?: string; all?: boolean }): string {
  const out: string[] = [];
  for (const p of delegatePairs(db, f.clients, f.agent)) {
    const rows = all<WorknoteRow>(db, 'SELECT * FROM worknotes WHERE client = ? AND agent = ? ORDER BY id', p.client, p.agent);
    const shown = f.all ? rows : rows.filter((n) => !n.done_at);
    if (out.length) out.push('');
    const open = rows.filter((n) => !n.done_at).length;
    out.push(`${p.agent} in workspace ${p.client}: ${open ? `${open} open working note${open === 1 ? '' : 's'}` : 'no open working notes'}`);
    for (const n of shown) {
      out.push(`F${n.id} [${n.kind}]${n.task_id ? ` on ${n.task_id}` : ''}: ${n.text}${n.done_at ? ` (done ${day(n.done_at)}${n.done_note ? `: ${n.done_note}` : ''})` : ''}`);
    }
  }
  return out.length ? out.join('\n') : 'No delegates, so no working notes.';
}

// ---------------------------------------------------------------- questions without a task

/** At most this many files go with a question that names no task. */
export const QUESTION_FILES = 5;

export interface QuestionFileRow {
  question_id: number;
  n: number;
  source: string;
  path: string;
  text: string;
}

export function questionFiles(db: DB, id: number): QuestionFileRow[] {
  return all<QuestionFileRow>(db, 'SELECT * FROM question_files WHERE question_id = ? ORDER BY n', id);
}

/**
 * A delegate's question that names no task, with the files it carries: each
 * copied read-only, as it is now, beside the question's documents. Refused
 * unless the agent holds a delegation in the workspace.
 */
export function askAsDelegate(db: DB, client: string, agent: string, text: string, files: { path: string; text: string }[], at: string, context: string | null = null): number {
  if (!q.client(db, client)) throw new Error(`question names unknown workspace "${client}"`);
  if (!delegateWorkspaces(db, agent).includes(client)) throw new Error(`question from ${agent}, which holds no delegation in workspace ${client}`);
  if (!text.trim()) throw new Error('question text is empty');
  if (files.length > QUESTION_FILES) throw new Error(`a question carries at most ${QUESTION_FILES} files`);
  return tx(db, () => {
    const r = run(db, "INSERT INTO questions (task_id, client, raised_by, text, status, created_at, context) VALUES (NULL, ?, ?, ?, 'open', ?, ?)", client, agent, text.trim(), at, context);
    const dir = join(documentDir(r.lastId), 'files');
    if (files.length) mkdirSync(dir, { recursive: true });
    files.forEach((f, i) => {
      const n = i + 1;
      const path = join(dir, `${n}-${basename(f.path)}`);
      const tmp = join(dir, `.${n}.${process.pid}.tmp`);
      writeFileSync(tmp, f.text);
      chmodSync(tmp, 0o444);
      renameSync(tmp, path);
      run(db, 'INSERT INTO question_files (question_id, n, source, path, text) VALUES (?, ?, ?, ?, ?)', r.lastId, n, f.path, path, f.text);
    });
    logEvent(db, 'question', `Q${r.lastId} raised by ${agent}, delegate in workspace ${client}${files.length ? ` (${files.length} file${files.length === 1 ? '' : 's'})` : ''}: ${text.trim()}`);
    return r.lastId;
  });
}

/** Open questions that name no task, of the workspace named or of every one. */
export function openDelegateQuestions(db: DB, client?: string): QuestionRow[] {
  return all<QuestionRow>(db, "SELECT * FROM questions WHERE task_id IS NULL AND status = 'open' ORDER BY id")
    .filter((x) => client === undefined || x.client === client);
}

// ---------------------------------------------------------------- the handoff

/** A delegate's last recorded handoff: when, and what it saw. */
export function lastHandoff(db: DB, client: string, agent: string): { at: string; seen: HandoffSeen } | null {
  const r = one<{ at: string; seen: string }>(db, 'SELECT at, seen FROM delegate_handoffs WHERE client = ? AND agent = ? ORDER BY id DESC LIMIT 1', client, agent);
  return r ? { at: r.at, seen: JSON.parse(r.seen) as HandoffSeen } : null;
}

/**
 * Records a handoff the delegate took, with what it gathered, not a time: a
 * change made in the same millisecond, or after the gathering, is one this
 * handoff did not see, and the next one lists it.
 */
export function recordHandoff(db: DB, h: HandoffData): void {
  inWorkspace(db, { client: h.client }, () => run(db, 'INSERT INTO delegate_handoffs (client, agent, at, seen) VALUES (?, ?, ?, ?)', h.client, h.agent, h.now, JSON.stringify(h.seen)));
}

/** A task's one-line state, as status shows where it stands. */
export function taskState(c: Ctx, t: TaskRow): string {
  if (t.closed_at) return `closed${t.outcome ? ` (${t.outcome})` : ''}`;
  if (!q.participantsOf(c.db, t.id).length) return t.held_at ? 'not started; held' : 'not started';
  try {
    const snap = taskSnapshot(c, t);
    return stage(snap.rounds, snap.prediction, isSolo(c.db, t.id));
  } catch {
    return 'its review thread cannot be read';
  }
}

/** How many days of a delegate's status notes make a task one it follows. */
const NOTE_DAYS = 7;

/** The questions a delegate asked in a workspace: those that name none of its tasks, and those on one. */
function askedBy(db: DB, client: string, agent: string): QuestionRow[] {
  return all<QuestionRow>(db, 'SELECT * FROM questions WHERE raised_by = ? ORDER BY id', agent)
    .filter((x) => x.client === client || (x.task_id !== null && taskIn(db, client, x.task_id) !== null));
}

/** Everything one delegate's handoff renders: from the database, and a task's stage from its review thread (taskSnapshot), as status reads it. */
export function gatherHandoff(c: Ctx, client: string, agent: string): HandoffData {
  const db = c.db;
  const last = lastHandoff(db, client, agent);
  const delegations = all<DelegationRow>(db, 'SELECT * FROM delegations WHERE agent = ? AND client = ? ORDER BY set_at, id', agent, client)
    .map((d) => ({ kind: d.kind, scope: scopeLabel(d) }));

  // One reference time, and one classification of each instruction: the in-force list, the stopped list, and
  // what the record says this handoff saw all come from it, so nothing shown in force is recorded as stopped.
  const atMs = nowMs();
  const open = openTask(db);
  const classified = standingRows(db, { clients: [client], agent }).map((s) => ({ s, state: standingState(s, atMs, open) }));
  const instructions = classified.filter((x) => x.state === 'in force').map(({ s }) => {
    const u = usesOf(db, s.id);
    return { ref: `G${s.id}`, kind: s.kind, topic: s.topic, text: s.text, source: s.source, sourceOn: s.source_on, end: endLabel(s), uses: usesLabel(u.n, u.last) };
  });
  // Stopped since the last handoff: not in force now, and in force when the last one was gathered. A first handoff lists none.
  const stopped = classified.filter((x) => x.state !== 'in force');
  const ended = last === null ? [] : stopped.filter(({ s }) => !last.seen.stopped.includes(s.id))
    .map(({ s, state }) => ({ ref: `G${s.id}`, topic: s.topic, why: notInForce(db, s, state) }));

  const states = new Map<string, string>();
  const stateOfTask = (id: string) => {
    if (!states.has(id)) {
      const t = q.task(db, id);
      states.set(id, t ? taskState(c, t) : 'unknown');
    }
    return states.get(id)!;
  };
  const notes = openWorknotes(db, client, agent).map((n) => ({
    ref: `F${n.id}`, kind: n.kind, task: n.task_id, taskState: n.task_id ? stateOfTask(n.task_id) : null, text: n.text, at: n.created_at,
  }));

  const items = attention(c, client);
  const held = items.flatMap((i): HandoffData['held'] => {
    if (i.delegated?.agent === agent) return [{ kind: i.kind, task: i.task, text: i.text, command: i.delegated.command, state: i.delegated.stale ? 'stale' as const : 'held' as const }];
    if (i.takenBack?.agent === agent) return [{ kind: i.kind, task: i.task, text: i.text, command: i.action, state: 'taken back' as const }];
    return [];
  });

  const asked = askedBy(db, client, agent);
  const questions = {
    open: asked.filter((x) => x.status === 'open').map((x) => ({ ref: `Q${x.id}`, text: x.text, task: x.task_id, at: x.created_at, files: questionFiles(db, x.id).map((f) => f.path) })),
    answered: asked.filter((x) => x.status === 'answered' && !last?.seen.answered.includes(x.id))
      .map((x) => ({ ref: `Q${x.id}`, text: x.text, task: x.task_id, answer: x.answer ?? '', at: x.answered_at ?? x.created_at })),
  };
  const seen = { stopped: stopped.map(({ s }) => s.id), answered: asked.filter((x) => x.status === 'answered').map((x) => x.id) };

  // The tasks it follows: its working notes', the items it holds', and those it posted a status on lately.
  const why = new Map<string, string[]>();
  const because = (id: string, w: string) => why.set(id, [...(why.get(id) ?? []), w]);
  for (const n of notes) if (n.task) because(n.task, `working note ${n.ref}`);
  for (const i of held) if (i.state === 'held' && i.task !== '-') because(i.task, `holds [${i.kind}]`);
  const since = new Date(atMs - NOTE_DAYS * 86_400_000).toISOString();
  for (const n of all<{ task_id: string }>(db, 'SELECT DISTINCT task_id FROM delegate_notes WHERE agent = ? AND at >= ? ORDER BY task_id', agent, since)) {
    const t = taskIn(db, client, n.task_id);
    if (t && !t.closed_at) because(t.id, 'your status note');
  }
  const tasks = [...why].flatMap(([id, w]) => {
    const t = taskIn(db, client, id);
    return t ? [{ id, title: t.title, state: stateOfTask(id), why: [...new Set(w)] }] : [];
  }).sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  return { agent, client, now: new Date(atMs).toISOString(), lastHandoff: last?.at ?? null, delegations, instructions, ended, notes, held, questions, tasks, seen };
}

/** Every answer to a question the delegate asked in the workspace, oldest first, whatever its handoffs recorded. */
export function answersText(db: DB, client: string, agent: string): string {
  const answered = askedBy(db, client, agent).filter((x) => x.status === 'answered');
  if (!answered.length) return `No question of ${agent}'s in workspace ${client} has an answer yet.\n`;
  return answered.map((x) => `Q${x.id}${x.task_id ? ` on ${x.task_id}` : ''}, answered ${x.answered_at ?? x.created_at}: ${x.text}\n  Answer: ${x.answer ?? ''}\n`).join('');
}

/** The handoff as text, and, unless it is only a look (--peek, or the developer's), recorded with what it gathered. */
export function handoffText(c: Ctx, client: string, agent: string, record: boolean): string {
  const h = gatherHandoff(c, client, agent);
  const text = renderHandoff(h);
  // Recorded once rendered, so a failed render records nothing.
  if (record) recordHandoff(c.db, h);
  return text;
}

// ---------------------------------------------------------------- the console

/** One delegate's standing instructions, as the console's delegated view shows them beside its items. */
export interface StandingPane {
  agent: string;
  client: string;
  instructions: { ref: string; kind: StandingKind; topic: string; text: string; source: string; sourceOn: string; end: string | null; uses: string }[];
  /** Instructions no longer in force: ended, expired, or their tasks done. */
  ended: number;
  openNotes: number;
  /** What the developer runs to read what the delegate would resume from. */
  handoff: string;
}

/** A pane per delegate of the workspace in view (every workspace's when none is named). */
export function standingPanes(db: DB, client?: string): StandingPane[] {
  return all<{ client: string; agent: string }>(db, 'SELECT DISTINCT client, agent FROM delegations ORDER BY client, agent')
    .filter((p) => client === undefined || p.client === client)
    .map((p) => {
      const rows = standingRows(db, { clients: [p.client], agent: p.agent });
      const live = rows.filter((s) => stateOf(db, s) === 'in force');
      const several = delegateWorkspaces(db, p.agent).length > 1;
      return {
        agent: p.agent, client: p.client,
        instructions: live.map((s) => {
          const u = usesOf(db, s.id);
          return { ref: `G${s.id}`, kind: s.kind, topic: s.topic, text: s.text, source: s.source, sourceOn: s.source_on, end: endLabel(s), uses: usesLabel(u.n, u.last) };
        }),
        ended: rows.length - live.length,
        openNotes: openWorknotes(db, p.client, p.agent).length,
        handoff: `callboard delegate handoff ${p.agent}${several ? ` --workspace ${p.client}` : ''}`,
      };
    });
}
