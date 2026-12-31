// The daily digest (docs/journal/2026-12-15-briefing-digest.md): once a day,
// at each workspace's digest.at, Callboard settles the day's cut. It waits for
// the writer to finish the inputs it had by the cut, at most six hours, then
// writes one digest of the window since the last cut: the tasks that merged or
// closed, each with its PR and its briefing in brief, what the briefings left
// for the developer, the docs proposals, and the writer's drift. A window with
// nothing to report settles with no digest, so the next starts after it. The
// developer reads a digest (callboard digest show, or the console), records
// whether its docs tasks helped in one step (digest helped), or skips it.
// Nothing waits on any of it. src/core/digest.ts holds the pure rules.
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { all, one, q, run, type TaskRow } from './store.ts';
import { prefsFor } from './prefs.ts';
import { valueOf } from './core/prefs.ts';
import { dueAfter, dueDate } from './core/schedule.ts';
import {
  WRITER_WAIT_MS, briefOf, changeInBrief, cadenceOf, digestMarkdown, digestSummary, flagOf, parseDigestAt, quiet, renderDigest,
  type DigestAt, type DigestBody, type DigestDrift, type DigestTask,
} from './core/digest.ts';
import { DOCS_LABEL } from './core/advisor.ts';
import { inputId } from './core/writer.ts';
import { isDocsTask, lastChecked, readOf, readersOf, recordRead } from './docs.ts';
import { writerOn, type InputRow } from './writer.ts';
import { briefingKind, type BriefingRow, sampleResult, sampleShowed } from './advisor.ts';
import { pointsOf } from './points.ts';
import type { Ctx } from './engine.ts';

export interface DigestRow {
  id: number;
  client: string;
  day: string;
  since: string;
  until: string;
  body: string;
  written_at: string;
  read_at: string | null;
  last_read_at: string | null;
  reads: number;
  skipped_at: string | null;
}

/** The machine's time zone: digest.at's when it names none. */
const machineZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The workspace's digest.at, or off. A value that no longer reads (a zone this machine dropped) is off, and says nothing. */
export function digestAt(db: DB, client: string): DigestAt | 'off' {
  try {
    return parseDigestAt(valueOf(prefsFor(db, { client }), 'digest.at') ?? '18:00', machineZone());
  } catch {
    return 'off';
  }
}

export function bodyOf(db: DB, id: number): DigestBody {
  const d = one<{ body: string }>(db, 'SELECT body FROM digests WHERE id = ?', id);
  if (!d) throw new Error(`no digest D${id}`);
  return JSON.parse(d.body) as DigestBody;
}

/** A drift input's status as the digest compares it: a session working on a waiting input has not changed what it is. */
const settled = (status: string) => (status === 'working' ? 'waiting' : status);

/** Whether the advisor's rules skipped the task's change, and why; and what a skipped one read as a sample showed. */
function routeOfTask(db: DB, taskId: string): Pick<DigestTask, 'skipped' | 'sampled'> {
  const b = one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', taskId);
  if (b?.status === 'skipped') return { skipped: b.reason };
  if (!b?.sampled || b.status !== 'written') return {};
  return { sampled: sampleShowed(db, b) };
}

/** What the window (since, until] has to report for the workspace. open: the writer's inputs still open, when the cut did not wait longer for them. */
function collect(db: DB, client: string, since: string, until: string, open: InputRow[]): DigestBody {
  const inWindow = (col: string) => `(${col} IS NOT NULL AND julianday(${col}) > julianday(?) AND julianday(${col}) <= julianday(?))`;
  // A task not listed yet that merged or closed by the cut, since digests began: a merge the watcher first saw after
  // the cut it happened before is listed in the next window, not lost. Tasks are listed once (digest_tasks).
  const began = getSetting(db, 'digests_since', since);
  const rows = all<TaskRow & { number: number | null; url: string | null; state: string | null }>(db,
    `SELECT t.*, p.number, p.url, p.state FROM tasks t JOIN initiatives i ON i.id = t.initiative_id LEFT JOIN prs p ON p.task_id = t.id
     WHERE i.client = ? AND i.lifecycle NOT IN ('advisor', 'writer') AND t.id NOT IN (SELECT task_id FROM digest_tasks)
       AND (${inWindow('t.closed_at')} OR (p.state = 'MERGED' AND ${inWindow('p.merged_at')}))
     ORDER BY t.id`, client, began, until, began, until);
  const tasks = rows.map((t): DigestTask => {
    const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' ORDER BY round DESC, id DESC LIMIT 1", t.id);
    // The comment the PR carries: the latest briefing's, or an earlier one's when the latest came after the approval and stayed here.
    const comment = one<{ url: string }>(db, 'SELECT posted_url AS url FROM briefings WHERE task_id = ? AND posted_url IS NOT NULL ORDER BY round DESC, id DESC LIMIT 1', t.id);
    const text = b?.text ?? null;
    const kind = briefingKind(db, t);
    const approved = one<{ text: string }>(db, "SELECT d.text FROM questions x JOIN documents d ON d.id = x.approved_doc WHERE x.task_id = ? AND x.kind = 'pr-body' ORDER BY x.id DESC LIMIT 1", t.id);
    return {
      id: t.id, title: t.title || t.branch, outcome: t.outcome, merged: t.state === 'MERGED', closed: !!t.closed_at,
      pr: t.number !== null && t.url ? { number: t.number, url: t.url } : null,
      docs: isDocsTask(db, t) ? { readers: readersOf(db, t.id) } : null,
      brief: approved ? changeInBrief(approved.text) : null,
      briefing: b ? { id: b.id, brief: b.brief ?? (text && b.disagrees === null ? briefOf(text, kind) : null), flagged: b.flagged ?? (text && !pointsOf(db, t.id).some((p) => p.fixed_at) ? flagOf(text) : null), url: comment?.url ?? null } : null,
      ...routeOfTask(db, t.id),
    };
  });
  // New by the cut, or changed since the digest last reported it. One the developer dismissed is no news to them.
  const drift = all<InputRow & { r_id: number | null; r_to: string | null; r_status: string | null }>(db,
    `SELECT w.*, d.input_id AS r_id, d.to_rev AS r_to, d.status AS r_status FROM writer_inputs w LEFT JOIN digest_inputs d ON d.input_id = w.id
     WHERE w.client = ? AND w.kind = 'drift' AND w.status <> 'dismissed' ORDER BY w.id`, client)
    .filter((w) => (w.r_id === null ? Date.parse(w.created_at) <= Date.parse(until) : (w.to_rev ?? '') !== (w.r_to ?? '') || settled(w.status) !== settled(w.r_status ?? '')))
    .map((w): DigestDrift => ({ input: w.id, repo: w.repo ?? '', from: w.from_rev, to: w.to_rev, status: settled(w.status), task: w.task_id, reason: w.reason }));
  const ideas = all<{ id: number; title: string; proposed_by: string | null }>(db,
    `SELECT i.id, i.title, i.proposed_by FROM ideas i JOIN idea_labels l ON l.idea_id = i.id AND l.label = ?
     WHERE i.client = ? AND ${inWindow('i.created_at')} ORDER BY i.id`, DOCS_LABEL, client, since, until)
    .map((i) => ({ id: i.id, title: i.title, by: i.proposed_by ? `proposed by ${i.proposed_by}` : null }));
  const writerWait = open.map((i) => `${inputId(i.id)} (${i.kind}), ${i.status} since ${i.started_at ?? i.created_at}`);
  // Told once: a digest that has it is the record.
  const told = one(db, "SELECT 1 FROM digests WHERE client = ? AND json_extract(body, '$.sample') IS NOT NULL", client);
  const sample = told ? null : sampleResult(db, client, until);
  return { tasks, drift, ideas, writerWait, ...(sample ? { sample } : {}) };
}

/**
 * Settles the workspace's next cut, if it is due: its window's digest
 * written, or none when it has nothing to report, and the cut recorded
 * either way. False when nothing was due: the cut is ahead, or the writer
 * still works on an input it had by the cut, and six hours have not passed.
 */
function settleNext(c: Ctx, client: string): boolean {
  const db = c.db;
  const at = digestAt(db, client);
  if (at === 'off') return false;
  const last = one<{ cut_at: string; day: string }>(db, 'SELECT cut_at, day FROM digest_cuts WHERE client = ? ORDER BY cut_at DESC LIMIT 1', client);
  const since = last?.cut_at ?? getSetting(db, 'digests_since', now());
  let cut = dueAfter(cadenceOf(at), Date.parse(since));
  // digest.at moved later on a day already settled: that day's digest is written; the next is tomorrow's.
  if (last && dueDate(cut, at.tz) === last.day) cut = dueAfter(cadenceOf(at), cut);
  const t = nowMs();
  if (cut > t) return false;
  const until = new Date(cut).toISOString();
  const open = writerOn(db, client)
    ? all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status IN ('waiting', 'working') ORDER BY id", client).filter((i) => Date.parse(i.created_at) <= cut)
    : [];
  if (open.length && t < cut + WRITER_WAIT_MS) return false;
  const day = dueDate(cut, at.tz);
  const body = collect(db, client, since, until, open);
  const id = tx(db, () => {
    let id: number | null = null;
    if (!quiet(body)) {
      id = Number(run(db, 'INSERT INTO digests (client, day, since, until, body, written_at) VALUES (?, ?, ?, ?, ?, ?)', client, day, since, until, JSON.stringify(body), now()).lastId);
      for (const x of body.tasks) run(db, 'INSERT OR IGNORE INTO digest_tasks (task_id, digest_id) VALUES (?, ?)', x.id, id);
      for (const x of body.drift) {
        run(db, 'INSERT INTO digest_inputs (input_id, to_rev, status, digest_id) VALUES (?, ?, ?, ?) ON CONFLICT (input_id) DO UPDATE SET to_rev = excluded.to_rev, status = excluded.status, digest_id = excluded.digest_id',
          x.input, x.to, x.status, id);
      }
    }
    run(db, 'INSERT INTO digest_cuts (client, day, cut_at, settled_at, digest_id) VALUES (?, ?, ?, ?, ?)', client, day, until, now(), id);
    return id;
  });
  if (id !== null) {
    logEvent(db, 'digest-written', `D${id} for ${client}, ${day}: ${digestSummary(body)}${open.length ? `; written without the writer's ${open.map((i) => inputId(i.id)).join(', ')}` : ''}`);
    c.out(`${client}: digest D${id} for ${day}: ${digestSummary(body)}`);
  }
  return true;
}

/** Each workspace's due cuts, in order: a watcher that was down settles each missed day's. Run by the watcher on each pass. */
export function settleDigests(c: Ctx): void {
  for (const { name } of all<{ name: string }>(c.db, 'SELECT name FROM clients ORDER BY name')) {
    try {
      for (let n = 0; n < 400 && settleNext(c, name); n++);
    } catch (e) {
      c.out(`${name}: the digest could not be written: ${(e as Error).message.split('\n')[0]}`);
    }
  }
}

// ---------------------------------------------------------------- reading it

/** A digest by D<n>, or the latest of a workspace (or of every workspace). Throws, saying why, when there is none. */
export function findDigest(db: DB, ref: string | undefined, client: string | undefined): DigestRow {
  if (ref !== undefined) {
    const m = /^D?(\d+)$/.exec(ref);
    const d = m ? one<DigestRow>(db, 'SELECT * FROM digests WHERE id = ?', Number(m[1])) : undefined;
    if (!d) throw new Error(`no digest ${ref}`);
    return d;
  }
  const d = one<DigestRow>(db, `SELECT * FROM digests ${client ? 'WHERE client = ?' : ''} ORDER BY written_at DESC, id DESC LIMIT 1`, ...(client ? [client] : []));
  if (!d) throw new Error(`no digest yet${client ? ` for workspace ${client}` : ''}: Callboard writes one a day, at digest.at, when something merged or closed`);
  return d;
}

/** The developer's read of each docs task in the digest, by task. */
function readsOf(db: DB, b: DigestBody): Record<string, string> {
  const out: Record<string, string> = {};
  for (const t of b.tasks.filter((x) => x.docs)) {
    const round = lastChecked(db, t.id);
    const r = round === null ? null : readOf(db, t.id, round);
    if (r) out[t.id] = r.helped;
  }
  return out;
}

/** The digest as the terminal shows it. developer: the read is counted, and the first recorded. */
export function showDigest(db: DB, d: DigestRow, developer: boolean): string {
  if (developer) {
    const at = now();
    run(db, 'UPDATE digests SET reads = reads + 1, read_at = COALESCE(read_at, ?), last_read_at = ? WHERE id = ?', at, at, d.id);
    if (!d.read_at) logEvent(db, 'digest-read', `digest D${d.id} for ${d.client} read by the developer`);
  }
  const b = bodyOf(db, d.id);
  return renderDigest(d, b, readsOf(db, b)).join('\n');
}

/** callboard digest list: each digest of the workspace (or every one), newest first. */
export function listDigests(db: DB, client: string | undefined): string {
  const rows = all<DigestRow>(db, `SELECT * FROM digests ${client ? 'WHERE client = ?' : ''} ORDER BY written_at DESC, id DESC`, ...(client ? [client] : []));
  if (!rows.length) return `No digest yet${client ? ` for workspace ${client}` : ''}.`;
  return rows.map((d) => {
    const b = bodyOf(db, d.id);
    const state = d.read_at ? 'read' : d.skipped_at ? 'skipped' : 'unread';
    return `D${d.id}  ${d.day}  ${b.tasks.length} task${b.tasks.length === 1 ? '' : 's'}  ${state}  ${client ? '' : `${d.client}  `}${digestSummary(b)}`;
  }).join('\n');
}

/** callboard digest skip: dismissed unread; it leaves attention. */
export function skipDigest(db: DB, d: DigestRow): string {
  if (d.read_at) return `D${d.id}: you read it already; nothing to skip`;
  run(db, 'UPDATE digests SET skipped_at = COALESCE(skipped_at, ?) WHERE id = ?', now(), d.id);
  logEvent(db, 'digest-skipped', `digest D${d.id} for ${d.client} skipped by the developer`);
  return `D${d.id}: skipped; it leaves attention, and callboard digest show D${d.id} still reads it`;
}

/**
 * callboard digest helped D<n> <task>=yes|partly|no...: the developer's read
 * of each named docs task in the digest, for its last converged round, all
 * or none. Throws, recording nothing, when one cannot be recorded.
 */
export function digestHelped(db: DB, d: DigestRow, pairs: string[]): string {
  if (!pairs.length) throw new Error(`usage: digest helped D${d.id} <task>=yes|partly|no...`);
  const b = bodyOf(db, d.id);
  const todo: { task: TaskRow; round: number; helped: 'yes' | 'partly' | 'no' }[] = [];
  for (const p of pairs) {
    const m = /^([^=\s]+)=(.*)$/.exec(p);
    if (!m) throw new Error(`${p}: name each task with its answer, as <task>=yes|partly|no`);
    const [, id, helped] = m as unknown as [string, string, string];
    const inIt = b.tasks.find((x) => x.id === id);
    if (!inIt) throw new Error(`${id} is not in D${d.id}`);
    const task = q.task(db, id);
    if (!task || !inIt.docs || !isDocsTask(db, task)) throw new Error(`${id} is not a docs task: only a docs task's docs are asked whether they helped`);
    if (helped !== 'yes' && helped !== 'partly' && helped !== 'no') throw new Error(`${p}: say yes, partly, or no`);
    const round = lastChecked(db, id);
    if (round === null) throw new Error(`${id} has no converged round to record a read of`);
    if (todo.some((x) => x.task.id === id)) throw new Error(`${id} is named twice`);
    todo.push({ task, round, helped });
  }
  tx(db, () => {
    for (const x of todo) recordRead(db, x.task, x.round, x.helped, null);
  });
  return `D${d.id}: recorded ${todo.length} read${todo.length === 1 ? '' : 's'}: ${todo.map((x) => `${x.task.id} ${x.helped}`).join(', ')}`;
}

/** A digest as the console page's [digest] item carries it: its text as Markdown, and its docs tasks with your read of each so far. */
export interface DigestView {
  id: number;
  client: string;
  day: string;
  read: boolean;
  markdown: string;
  docs: { task: string; title: string; read: string | null }[];
}

export function digestView(db: DB, id: number): DigestView | null {
  const d = one<DigestRow>(db, 'SELECT * FROM digests WHERE id = ?', id);
  if (!d) return null;
  const b = bodyOf(db, d.id);
  const reads = readsOf(db, b);
  return {
    id: d.id, client: d.client, day: d.day, read: !!d.read_at, markdown: digestMarkdown(d, b, reads),
    docs: b.tasks.filter((t) => t.docs).map((t) => ({ task: t.id, title: t.title, read: reads[t.id] ?? null })),
  };
}

/** Whether a digest that carried the briefing was read: for callboard advisor briefings. */
export function readInDigest(db: DB, briefingId: number): boolean {
  for (const d of all<{ body: string }>(db, 'SELECT body FROM digests WHERE read_at IS NOT NULL')) {
    if ((JSON.parse(d.body) as DigestBody).tasks.some((t) => t.briefing?.id === briefingId)) return true;
  }
  return false;
}

/** Attention's [digest] item: the latest digest of each workspace that is neither read nor skipped. */
export function digestItems(db: DB, client?: string): { key: string; kind: string; initiative: string; task: string; at: string; text: string; action: string }[] {
  const out: ReturnType<typeof digestItems> = [];
  const unread = all<DigestRow>(db, `SELECT * FROM digests WHERE read_at IS NULL AND skipped_at IS NULL ${client ? 'AND client = ?' : ''} ORDER BY written_at DESC, id DESC`, ...(client ? [client] : []));
  const seen = new Set<string>();
  for (const d of unread) {
    if (seen.has(d.client)) continue;
    seen.add(d.client);
    const older = unread.filter((x) => x.client === d.client && x.id !== d.id).length;
    out.push({
      key: `digest:D${d.id}`, kind: 'digest', initiative: `Digest for ${d.client}`, task: '-', at: d.written_at,
      text: `Your digest for workspace ${d.client} for ${d.day}: ${digestSummary(bodyOf(db, d.id))}.${older ? ` ${older} older digest${older === 1 ? '' : 's'} not read either.` : ''}`,
      action: `callboard digest show D${d.id}; or skip it: callboard digest skip D${d.id}`,
    });
  }
  return out;
}
