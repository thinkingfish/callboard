// The developer's ideas: work discussed but not yet scheduled, kept in
// Callboard to choose the next work from. The CLI (callboard idea) and the
// console's ideas view run these; an agent's proposal arrives through the
// spool (proposeIdea). The rules for showing them are in src/core/ideas.ts.
import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { expandHome } from './paths.ts';
import { all, one, q, run, type ParticipantRow } from './store.ts';
import {
  BLOCKER_KINDS, LABEL, type BlockerKind, type IdeaStatus, type IdeaTask, type ShownStatus,
  blockerLabel, blockerText, compareIdeas, ideaId, isBlockerKind, parseIdeaId, progressText, shownStatus, stagesText, validDay,
} from './core/ideas.ts';
import { taskName, titleBeyond } from './core/names.ts';

/** A proposal's note, which becomes its brief: at most this many bytes. */
export const IDEA_NOTE_LIMIT = 64 * 1024;

export interface IdeaRow {
  id: number;
  client: string;
  initiative: string | null;
  title: string;
  brief: string | null;
  brief_path: string | null;
  blocker_kind: BlockerKind;
  blocker_ref: string | null;
  blocker: string | null;
  first_discussed: string;
  source: string | null;
  status: IdeaStatus;
  drop_reason: string | null;
  proposed_by: string | null;
  parent: number | null;
  created_at: string;
  updated_at: string;
}

/** An idea as the list, the console, and idea show present it. */
export interface IdeaView {
  id: string;
  n: number;
  client: string;
  initiative: string | null;
  title: string;
  labels: string[];
  status: IdeaStatus;
  shown: ShownStatus;
  /** "3 tasks: 2 merged, 1 running", and for a parent "2 stages: 1 done, 1 open"; '' for neither. */
  progress: string;
  blockerKind: BlockerKind;
  blockerRef: string | null;
  blocker: string | null;
  /** "needs you", "waits on callboard.41"; '' for none. */
  blockerLabel: string;
  firstDiscussed: string;
  source: string | null;
  proposedBy: string | null;
  dropReason: string | null;
  parent: string | null;
  children: string[];
  /** name: shown beside the ID (taskName); tagline: the title when it says more than the name (titleBeyond), else ''. */
  tasks: { id: string; title: string; name: string; tagline: string; stage: string; closed: boolean }[];
  /** The brief's text, or null when the brief is a document (briefPath) or there is none. */
  brief: string | null;
  briefPath: string | null;
  /** It has a brief, as text or a document. */
  hasBrief: boolean;
  /** When it last changed: the console reads its brief again after a change. */
  updatedAt: string;
  /** Your answers to it, oldest first, each with the question it answered. */
  answers: IdeaAnswer[];
}

/** An answer to an idea that needed the developer. */
export interface IdeaAnswer {
  at: string;
  /** at in local time: "2026-11-30 14:05". */
  when: string;
  /** The blocker's text when it was answered. */
  question: string | null;
  answer: string;
}

export interface IdeaFields {
  client?: string;
  initiative?: string | null;
  title?: string;
  brief?: string | null;
  briefPath?: string | null;
  blockerKind?: BlockerKind;
  blockerRef?: string | null;
  blocker?: string | null;
  firstDiscussed?: string;
  source?: string | null;
  parent?: number | null;
}

/** Today on Callboard's clock, in the developer's time zone: YYYY-MM-DD. */
export function today(): string {
  const d = new Date(nowMs());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A time in local time, as today() reads the day: "2026-11-30 14:05". */
export function localTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (x: number) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function getIdea(db: DB, n: number): IdeaRow | undefined {
  return one<IdeaRow>(db, 'SELECT * FROM ideas WHERE id = ?', n);
}

/** The idea named "I3", or an error naming what went wrong. With workspace, another workspace's idea is refused as one that does not exist. */
export function ideaOf(db: DB, ref: string | undefined, client?: string): IdeaRow {
  const n = parseIdeaId(ref);
  if (n === null) throw new Error(`expected an idea like I3, got "${ref ?? ''}"`);
  const row = getIdea(db, n);
  if (!row || (client && row.client !== client)) throw new Error(`no idea ${ideaId(n)}${client ? ` for workspace ${client}` : ''}; callboard idea list shows them`);
  return row;
}

export function labelsOf(db: DB, n: number): string[] {
  return all<{ label: string }>(db, 'SELECT label FROM idea_labels WHERE idea_id = ? ORDER BY label', n).map((r) => r.label);
}

function oneLine(text: string, what: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) throw new Error(`the ${what} is empty`);
  if (t.length > 200) throw new Error(`the ${what} is ${t.length} characters; keep it to one line of at most 200`);
  return t;
}

/**
 * Checks fields against the idea's workspace and resolves them to what is
 * stored: the brief as text or as a document's absolute path, never both;
 * the blocker's kind, reference, and text, which go together.
 */
function checked(db: DB, client: string, f: IdeaFields, self: number | null): IdeaFields {
  const out: IdeaFields = { ...f };
  if (f.title !== undefined) out.title = oneLine(f.title, 'title: say in one line what the idea does for you');
  if (f.initiative) {
    const i = q.initiative(db, f.initiative);
    if (!i || i.client !== client) throw new Error(`no initiative ${f.initiative} for workspace ${client}`);
  }
  if (f.brief !== undefined && f.brief !== null) {
    if (!f.brief.trim()) throw new Error('the brief is empty; leave it out for none');
    out.briefPath = null;
  }
  if (f.briefPath !== undefined && f.briefPath !== null) {
    const p = resolve(expandHome(f.briefPath));
    if (!existsSync(p) || !statSync(p).isFile()) throw new Error(`no file at ${p}: --brief-path names the design document that is the brief`);
    out.briefPath = p;
    out.brief = null;
  }
  if (f.blockerKind !== undefined) {
    if (!isBlockerKind(f.blockerKind)) throw new Error(`the blocker kind is one of ${BLOCKER_KINDS.join(', ')}, not ${String(f.blockerKind)}`);
    const k = f.blockerKind;
    const ref = f.blockerRef ?? null;
    const text = f.blocker?.trim() || null;
    if (k === 'none') {
      if (ref || text) throw new Error('a blocker of kind none takes no --blocker-ref or --blocker');
      out.blockerRef = null;
      out.blocker = null;
    } else if (k === 'task') {
      if (!ref) throw new Error('a blocker of kind task names the task: --blocker-ref <task>');
      const owner = one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', ref);
      if (owner?.client !== client) throw new Error(`no task ${ref} for workspace ${client}`);
      out.blockerRef = ref;
      out.blocker = text;
    } else if (k === 'idea') {
      if (!ref) throw new Error('a blocker of kind idea names the idea: --blocker-ref I<n>');
      const other = ideaOf(db, ref, client);
      if (other.id === self) throw new Error('an idea cannot wait on itself');
      out.blockerRef = ideaId(other.id);
      out.blocker = text;
    } else {
      if (ref) throw new Error(`a blocker of kind ${k} names no task or idea; say what it waits for with --blocker "<text>"`);
      if (!text) throw new Error(`say what it waits for: --blocker "<text>"${k === 'decision' ? ', the decision you have to make' : ''}`);
      out.blockerRef = null;
      out.blocker = text;
    }
  } else if (f.blockerRef !== undefined || f.blocker !== undefined) {
    throw new Error('--blocker and --blocker-ref go with --blocker-kind');
  }
  if (f.firstDiscussed !== undefined && !validDay(f.firstDiscussed)) throw new Error(`first discussed is a date like 2026-11-30, not ${f.firstDiscussed}`);
  if (f.source !== undefined && f.source !== null) out.source = f.source.replace(/\s+/g, ' ').trim() || null;
  if (f.parent !== undefined && f.parent !== null) {
    const p = getIdea(db, f.parent);
    if (!p || p.client !== client) throw new Error(`no idea ${ideaId(f.parent)} for workspace ${client}`);
    // A stage of its own stage would make a loop.
    for (let at: IdeaRow | undefined = p; at; at = at.parent ? getIdea(db, at.parent) : undefined) {
      if (at.id === self) throw new Error(`${ideaId(f.parent)} is a stage of ${ideaId(self!)}, so it cannot be its parent`);
    }
  }
  return out;
}

/** Adds an idea; returns its number. proposedBy names the agent that proposed it, which makes it proposed. */
export function addIdea(db: DB, client: string, f: IdeaFields & { title: string }, proposedBy: string | null = null): number {
  return tx(db, () => insertIdea(db, client, f, proposedBy));
}

/**
 * A proposal Callboard makes on an agent's behalf, with its labels, inside a
 * transaction the caller holds: the caller records what it proposed in the
 * same one. Returns its number.
 */
export function insertProposal(db: DB, client: string, f: IdeaFields & { title: string }, proposedBy: string, labels: string[]): number {
  const bad = labels.filter((l) => !LABEL.test(l));
  if (bad.length) throw new Error(`${bad.join(', ')}: not a label`);
  const n = insertIdea(db, client, f, proposedBy);
  for (const l of labels) run(db, 'INSERT OR IGNORE INTO idea_labels (idea_id, label) VALUES (?, ?)', n, l);
  return n;
}

function insertIdea(db: DB, client: string, f: IdeaFields & { title: string }, proposedBy: string | null): number {
  if (!q.client(db, client)) throw new Error(`no workspace ${client}`);
  const c = checked(db, client, { blockerKind: 'none', ...f }, null);
  const at = now();
  const r = run(db, `INSERT INTO ideas (client, initiative, title, brief, brief_path, blocker_kind, blocker_ref, blocker, first_discussed, source, status, proposed_by, parent, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  client, c.initiative ?? null, c.title!, c.brief ?? null, c.briefPath ?? null, c.blockerKind!, c.blockerRef ?? null, c.blocker ?? null,
  c.firstDiscussed ?? today(), c.source ?? null, proposedBy ? 'proposed' : 'open', proposedBy, c.parent ?? null, at, at);
  const n = r.lastId;
  logEvent(db, 'idea', `${ideaId(n)} ${proposedBy ? `proposed by ${proposedBy}` : 'added'} for workspace ${client}: ${c.title}`);
  return n;
}

/** Changes the fields given; the event keeps what each was before. */
export function editIdea(db: DB, n: number, f: IdeaFields): string {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (f.client !== undefined && f.client !== row.client) throw new Error(`${ideaId(n)} is workspace ${row.client}'s; an idea stays with its workspace`);
  const c = checked(db, row.client, f, n);
  const cols: [keyof IdeaFields, keyof IdeaRow][] = [
    ['initiative', 'initiative'], ['title', 'title'], ['brief', 'brief'], ['briefPath', 'brief_path'], ['blockerKind', 'blocker_kind'],
    ['blockerRef', 'blocker_ref'], ['blocker', 'blocker'], ['firstDiscussed', 'first_discussed'], ['source', 'source'], ['parent', 'parent'],
  ];
  const changes = cols.filter(([k, col]) => c[k] !== undefined && (c[k] ?? null) !== row[col]);
  if (!changes.length) return `${ideaId(n)} is unchanged`;
  tx(db, () => {
    for (const [k, col] of changes) run(db, `UPDATE ideas SET ${col} = ? WHERE id = ?`, (c[k] ?? null) as string | number | null, n);
    run(db, 'UPDATE ideas SET updated_at = ? WHERE id = ?', now(), n);
    logEvent(db, 'idea', `${ideaId(n)} edited: ${changes.map(([, col]) => `${col} was ${JSON.stringify(row[col])}`).join('; ')}`);
  });
  return `${ideaId(n)} changed: ${changes.map(([, col]) => col.replace(/_/g, ' ')).join(', ')}`;
}

/** Attaches labels to an idea, or with remove takes them off. */
export function labelIdea(db: DB, n: number, labels: string[], remove = false): string {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (!labels.length) throw new Error('name at least one label');
  const bad = labels.filter((l) => !LABEL.test(l));
  if (bad.length) throw new Error(`${bad.map((l) => JSON.stringify(l)).join(', ')}: a label is one word of letters, digits, dots, dashes, underscores, or colons, at most 40 characters`);
  tx(db, () => {
    for (const l of labels) {
      if (remove) run(db, 'DELETE FROM idea_labels WHERE idea_id = ? AND label = ?', n, l);
      else run(db, 'INSERT OR IGNORE INTO idea_labels (idea_id, label) VALUES (?, ?)', n, l);
    }
    run(db, 'UPDATE ideas SET updated_at = ? WHERE id = ?', now(), n);
  });
  const left = labelsOf(db, n);
  return `${ideaId(n)} labels: ${left.length ? left.join(', ') : 'none'}`;
}

function setStatus(db: DB, row: IdeaRow, status: IdeaStatus, reason: string | null, what: string): void {
  tx(db, () => writeStatus(db, row, status, reason, what));
}

/** setStatus's write, inside a transaction the caller holds. */
function writeStatus(db: DB, row: IdeaRow, status: IdeaStatus, reason: string | null, what: string): void {
  run(db, 'UPDATE ideas SET status = ?, drop_reason = ?, updated_at = ? WHERE id = ?', status, reason, now(), row.id);
  logEvent(db, 'idea', `${ideaId(row.id)} ${what} (was ${row.status}${row.drop_reason ? `, dropped because: ${row.drop_reason}` : ''})`);
}

/** The developer marks an idea done: closed tasks never do. */
export function markDone(db: DB, n: number): string {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (row.status === 'proposed') throw new Error(`${ideaId(n)} is proposed: accept it first (callboard idea accept ${ideaId(n)}), or drop it`);
  if (row.status !== 'open') throw new Error(`${ideaId(n)} is ${row.status} already; callboard idea reopen ${ideaId(n)} opens it again`);
  setStatus(db, row, 'done', null, 'marked done');
  const open = ideaTasks(db, [n]).get(n)?.filter((t) => !t.closed) ?? [];
  return `${ideaId(n)} is done${open.length ? `; its task${open.length === 1 ? '' : 's'} ${open.map((t) => t.id).join(', ')} ${open.length === 1 ? 'is' : 'are'} still open` : ''}`;
}

/**
 * Drops an idea, with the reason: it is kept, so it is not proposed again.
 * With question, only while the idea still asks it: the answer dialog
 * passes the question it showed.
 */
export function dropIdea(db: DB, n: number, reason: string, question?: string): string {
  const why = reason.replace(/\s+/g, ' ').trim();
  if (!why) throw new Error('say why it is dropped: --reason "<text>". The reason is kept, so the idea is not proposed again');
  // Read, checked, and written in one transaction, so a question changed by another process in between is never dropped unread.
  tx(db, () => {
    const row = getIdea(db, n);
    if (!row) throw new Error(`no idea ${ideaId(n)}`);
    const stale = staleQuestion(row, question);
    if (stale) throw new Error(stale);
    if (row.status === 'dropped') throw new Error(`${ideaId(n)} is dropped already: ${row.drop_reason}`);
    writeStatus(db, row, 'dropped', why, `dropped: ${why}`);
  });
  return `${ideaId(n)} dropped; it stays in callboard idea list --all with the reason`;
}

/** Why the idea takes no answer now, or null when it does: it must be open and need you. */
export function unanswerable(row: IdeaRow): string | null {
  const id = ideaId(row.id);
  if (row.status === 'proposed') return `${id} is proposed: accept it first (callboard idea accept ${id}), then answer it`;
  if (row.status !== 'open') return `${id} is ${row.status}: callboard idea reopen ${id} first, then answer it`;
  if (row.blocker_kind !== 'decision') {
    const what = row.blocker_kind === 'none' ? 'waits on nothing' : blockerText(row.blocker_kind, row.blocker_ref, row.blocker);
    return `${id} ${what}, so it has no question for you. Only an idea that needs you takes an answer; to change what it waits for: callboard idea edit ${id} --blocker-kind K`;
  }
  return null;
}

/**
 * Why an answer or a drop meant for question is stale, or null when the
 * idea still asks it (or no question was given): its question changed, or
 * it was answered, since whoever acts read it.
 */
export function staleQuestion(row: IdeaRow, question: string | undefined): string | null {
  if (question === undefined || (row.blocker_kind === 'decision' && row.blocker === question)) return null;
  const id = ideaId(row.id);
  const now = row.blocker_kind === 'decision' ? `it asks "${row.blocker}" now` : 'it needs you no longer';
  return `${id} no longer asks "${question}": ${now}, so nothing was changed. Read it again (callboard idea show ${id}), then act on what it asks now`;
}

/** The answer as kept: trimmed; an error names what is wrong with it. Checked before idea answer --queue adds the task. */
export function checkedAnswer(n: number, text: string): string {
  const answer = text.trim();
  if (!answer) throw new Error(`write the answer: callboard idea answer ${ideaId(n)} "<text>"`);
  const bytes = Buffer.byteLength(answer);
  if (bytes > IDEA_NOTE_LIMIT) throw new Error(`the answer is ${bytes} bytes; keep it to ${IDEA_NOTE_LIMIT}, and put the rest in the brief (callboard idea edit ${ideaId(n)} --brief-file F)`);
  return answer;
}

/**
 * Answers an idea that needs you: the answer is kept with the question it
 * answered (the blocker's text), and the blocker is cleared. With question,
 * only while the idea still asks it: the answer dialog passes the question
 * it showed, so an answer is never kept against another question.
 */
export function answerIdea(db: DB, n: number, text: string, question?: string): string {
  const answer = checkedAnswer(n, text);
  const at = now();
  // Read, checked, and written in one transaction, so the answer is kept against the question it was checked against.
  tx(db, () => {
    const row = getIdea(db, n);
    if (!row) throw new Error(`no idea ${ideaId(n)}`);
    const stale = staleQuestion(row, question);
    if (stale) throw new Error(stale);
    const why = unanswerable(row);
    if (why) throw new Error(why);
    run(db, 'INSERT INTO idea_answers (idea_id, at, question, answer) VALUES (?, ?, ?, ?)', n, at, row.blocker, answer);
    run(db, "UPDATE ideas SET blocker_kind = 'none', blocker_ref = NULL, blocker = NULL, updated_at = ? WHERE id = ?", at, n);
    logEvent(db, 'idea', `${ideaId(n)} answered: it needed you for ${JSON.stringify(row.blocker)}; the blocker is cleared`);
  });
  return `${ideaId(n)} answered: it needs you no longer. callboard idea show ${ideaId(n)} shows your answers`;
}

/** Each idea's answers, oldest first. */
function ideaAnswers(db: DB, ns: number[]): Map<number, IdeaAnswer[]> {
  const out = new Map<number, IdeaAnswer[]>();
  if (!ns.length) return out;
  const rows = all<{ idea_id: number; at: string; question: string | null; answer: string }>(db,
    `SELECT idea_id, at, question, answer FROM idea_answers WHERE idea_id IN (${ns.map(() => '?').join(',')}) ORDER BY at, id`, ...ns);
  for (const r of rows) out.set(r.idea_id, [...(out.get(r.idea_id) ?? []), { at: r.at, when: localTime(r.at), question: r.question, answer: r.answer }]);
  return out;
}

/** A done or dropped idea is open again. */
export function reopenIdea(db: DB, n: number): string {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (row.status !== 'done' && row.status !== 'dropped') throw new Error(`${ideaId(n)} is ${row.status}, not done or dropped`);
  setStatus(db, row, 'open', null, 'reopened');
  return `${ideaId(n)} is open again`;
}

/** An agent's proposal becomes one of the developer's open ideas. */
export function acceptIdea(db: DB, n: number): string {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (row.status !== 'proposed') throw new Error(`${ideaId(n)} is ${row.status}, not proposed`);
  setStatus(db, row, 'open', null, 'accepted');
  return `${ideaId(n)} accepted: it is open`;
}

/** Child ideas under an idea, one per title: the stages of a staged design. They take its workspace, initiative, first discussed day, and source. */
export function splitIdea(db: DB, n: number, titles: string[]): number[] {
  const row = getIdea(db, n);
  if (!row) throw new Error(`no idea ${ideaId(n)}`);
  if (!titles.length) throw new Error('name each stage: callboard idea split I<n> "<stage title>"...');
  if (row.status === 'dropped') throw new Error(`${ideaId(n)} is dropped; reopen it first`);
  const shown = titles.map((t) => oneLine(t, 'stage title'));
  return tx(db, () => shown.map((title) => insertIdea(db, row.client, {
    title, initiative: row.initiative, firstDiscussed: row.first_discussed, source: row.source, parent: n,
  }, null)));
}

/** Each idea's tasks, as the idea rules read them. */
export function ideaTasks(db: DB, ns: number[]): Map<number, (IdeaTask & { title: string; name: string; tagline: string })[]> {
  const out = new Map<number, (IdeaTask & { title: string; name: string; tagline: string })[]>();
  if (!ns.length) return out;
  const rows = all<{ idea: number; id: string; title: string; name: string; branch: string; closed_at: string | null; outcome: string | null; merged: number; started: number }>(db,
    `SELECT t.idea, t.id, t.title, t.name, t.branch, t.closed_at, t.outcome,
       EXISTS (SELECT 1 FROM prs p WHERE p.task_id = t.id AND p.state = 'MERGED') AS merged,
       EXISTS (SELECT 1 FROM participants x WHERE x.task_id = t.id AND x.status NOT IN ('planned', 'failed')) AS started
     FROM tasks t WHERE t.idea IN (${ns.map(() => '?').join(',')}) ORDER BY t.created_at, t.id`, ...ns);
  for (const r of rows) {
    const list = out.get(r.idea) ?? [];
    list.push({ id: r.id, title: r.title, name: taskName(r), tagline: titleBeyond(r), closed: !!r.closed_at, outcome: r.outcome, merged: !!r.merged, started: !!r.started });
    out.set(r.idea, list);
  }
  return out;
}

export interface IdeaFilter {
  client?: string;
  /** Only these statuses; by default proposed and open (done and dropped are hidden). */
  status?: IdeaStatus[];
  /** Every status. */
  all?: boolean;
  label?: string;
}

/** The ideas, as views, in the list's order: proposed first, then newest first discussed. */
export function ideaViews(db: DB, f: IdeaFilter = {}): IdeaView[] {
  const rows = all<IdeaRow>(db, 'SELECT * FROM ideas' + (f.client ? ' WHERE client = ?' : ''), ...(f.client ? [f.client] : []));
  const views = viewsOf(db, rows);
  const statuses = f.all ? null : f.status ?? ['proposed', 'open'];
  return rows.sort(compareIdeas).map((r) => views.get(r.id)!)
    .filter((v) => (!statuses || statuses.includes(v.status)) && (!f.label || v.labels.includes(f.label)));
}

/** One idea as a view. */
export function ideaView(db: DB, n: number): IdeaView | null {
  const row = getIdea(db, n);
  if (!row) return null;
  const rows = all<IdeaRow>(db, 'SELECT * FROM ideas WHERE client = ?', row.client);
  return viewsOf(db, rows).get(n) ?? null;
}

/** Views of the rows, each parent's from its children's; every child of a parent must be among the rows (one workspace's ideas are). */
function viewsOf(db: DB, rows: IdeaRow[]): Map<number, IdeaView> {
  const tasks = ideaTasks(db, rows.map((r) => r.id));
  const answers = ideaAnswers(db, rows.map((r) => r.id));
  const labels = new Map<number, string[]>();
  for (const r of all<{ idea_id: number; label: string }>(db, 'SELECT idea_id, label FROM idea_labels ORDER BY label')) {
    labels.set(r.idea_id, [...(labels.get(r.idea_id) ?? []), r.label]);
  }
  const kids = new Map<number, IdeaRow[]>();
  for (const r of rows) if (r.parent !== null) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r]);
  const shown = new Map<number, ShownStatus>();
  const shownOf = (r: IdeaRow, seen: Set<number>): ShownStatus => {
    const had = shown.get(r.id);
    if (had) return had;
    if (seen.has(r.id)) return r.status;
    seen.add(r.id);
    const s = shownStatus(r.status, tasks.get(r.id) ?? [], (kids.get(r.id) ?? []).map((k) => shownOf(k, seen)));
    shown.set(r.id, s);
    return s;
  };
  const out = new Map<number, IdeaView>();
  for (const r of rows) {
    const ts = tasks.get(r.id) ?? [];
    const children = (kids.get(r.id) ?? []).sort((a, b) => a.id - b.id);
    const progress = [progressText(ts), stagesText(children.map((k) => shownOf(k, new Set())))].filter(Boolean).join('; ');
    out.set(r.id, {
      id: ideaId(r.id), n: r.id, client: r.client, initiative: r.initiative, title: r.title, labels: labels.get(r.id) ?? [],
      status: r.status, shown: shownOf(r, new Set()), progress,
      blockerKind: r.blocker_kind, blockerRef: r.blocker_ref, blocker: r.blocker, blockerLabel: blockerLabel(r.blocker_kind, r.blocker_ref),
      firstDiscussed: r.first_discussed, source: r.source, proposedBy: r.proposed_by, dropReason: r.drop_reason,
      parent: r.parent === null ? null : ideaId(r.parent), children: children.map((k) => ideaId(k.id)),
      tasks: ts.map((t) => ({ id: t.id, title: t.title, name: t.name, tagline: t.tagline, stage: stageWord(t), closed: t.closed })),
      brief: r.brief, briefPath: r.brief_path, hasBrief: !!(r.brief || r.brief_path), updatedAt: r.updated_at,
      answers: answers.get(r.id) ?? [],
    });
  }
  return out;
}

function stageWord(t: IdeaTask): string {
  if (t.merged) return 'merged';
  if (t.closed) return t.outcome ? `closed (${t.outcome})` : 'closed';
  return t.started ? 'running' : 'queued';
}

/** The table callboard idea list prints. */
export function ideaListText(views: IdeaView[], f: IdeaFilter): string {
  if (!views.length) {
    const what = f.all ? '' : f.status ? ` ${f.status.join(' or ')}` : ' proposed or open';
    return `No${what} ideas${f.label ? ` labelled ${f.label}` : ''}${f.client ? ` for workspace ${f.client}` : ''}.${f.all ? '' : ' --all lists every idea, done and dropped ones too.'} Add one: callboard idea add "<title>"`;
  }
  const cols = views.map((v) => [
    v.id, v.shown === 'proposed' ? `proposed by ${v.proposedBy ?? 'an agent'}` : v.shown, v.firstDiscussed, v.title,
    [v.progress, blockerText(v.blockerKind, v.blockerRef, v.blocker), v.parent ? `stage of ${v.parent}` : '', v.source ? `from ${v.source}` : '', v.dropReason ? `dropped because: ${v.dropReason}` : '',
      v.labels.length ? `[${v.labels.join(', ')}]` : ''].filter(Boolean).join(' · '),
  ]);
  const w = [0, 1, 2].map((i) => Math.max(...cols.map((c) => c[i]!.length)));
  return cols.map((c) => `${[c[0]!.padEnd(w[0]!), c[1]!.padEnd(w[1]!), c[2]!.padEnd(w[2]!), c[3]].join('  ')}${c[4] ? `\n${' '.repeat(w[0]! + 2)}${c[4]}` : ''}`).join('\n');
}

/** What callboard idea show prints. */
export function ideaShowText(v: IdeaView): string {
  const line = (k: string, val: string | null | undefined) => (val ? `${k.padEnd(16)}${val}` : null);
  return [
    `${v.id}  ${v.title}`,
    line('status', v.shown === 'proposed' ? `proposed by ${v.proposedBy ?? 'an agent'}: callboard idea accept ${v.id}, or idea drop ${v.id} --reason "<why>"` : v.shown),
    line('progress', v.progress),
    line('workspace', v.client),
    line('initiative', v.initiative),
    line('labels', v.labels.join(', ')),
    line('blocker', blockerText(v.blockerKind, v.blockerRef, v.blocker)),
    ...v.answers.flatMap((a, i) => [
      `${(i ? '' : 'answers').padEnd(16)}${a.when} · you were asked: ${a.question ?? 'no question was recorded'}`,
      ...a.answer.split('\n').map((l, j) => `${''.padEnd(16)}${j ? '  ' : '→ '}${l}`),
    ]),
    line('first discussed', v.firstDiscussed),
    line('source', v.source),
    line('dropped because', v.dropReason),
    line('stage of', v.parent),
    line('stages', v.children.join(', ')),
    ...v.tasks.map((t, i) => `${(i ? '' : 'tasks').padEnd(16)}${t.id} ${t.name} · ${t.stage}${t.tagline ? ` · ${t.tagline}` : ''}`),
    v.briefPath ? `\nbrief: ${v.briefPath}` : v.brief ? `\nbrief:\n${v.brief}` : '\nno brief yet: callboard idea edit ' + v.id + ' --brief-file F',
  ].filter((x) => x !== null).join('\n');
}

/**
 * An agent's proposal, from the spool: a proposed idea in the workspace of the
 * proposing session's own task, with the task and the agent as its source.
 */
export function proposeIdea(db: DB, by: ParticipantRow, title: string, note: string | null): number {
  const t = q.task(db, by.task_id);
  if (!t) throw new Error(`no task ${by.task_id}`);
  const client = q.initiative(db, t.initiative_id)!.client;
  return addIdea(db, client, { title, initiative: t.initiative_id, brief: note?.trim() ? note : null, source: `proposed by ${by.agent_name} (${by.role} on ${t.id})` }, by.agent_name);
}
