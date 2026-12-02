// The advisor: the developer's coworker, who reads each converged change
// cold and briefs the developer before the author drafts the PR body
// (docs/journal/2026-11-30-advisor-core.md), and answers the developer's
// questions about what they read in the console
// (docs/journal/2026-12-01-advisor-console.md). Each briefing's depth
// follows what the developer already knows, a docs task's has sections of
// its own, and at close its note for the docs becomes the developer's idea
// (docs/journal/2026-12-01-advisor-depth.md).
//
// A client's advisors are a pool of up to advisor.max-sessions sessions.
// Each slot is a participant in a task of its own, in the client's advisor
// initiative (lifecycle 'advisor'), so it launches, reports hooks, counts
// usage, and keeps to its client's lane like every session, while the views
// of active work leave it out. Each session is fresh, with only the client's
// one memory and its own case, and serves one briefing or one item's
// conversation; a later question on the same task or idea goes to it while
// it lives. The memory is the client's, shared by every slot: a change to a
// note another session changed since this one started is refused.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type QuestionRow, type TaskRow, all, one, q, run } from './store.ts';
import { deliverable, eventState, sendHandoff, settleHandoffs, typedHold, type Ctx } from './engine.ts';
import { launchParticipant, ensureExclude, repoRoot, resolveProfile, type StartResult } from './launch.ts';
import { prefsFor, prefsForTask } from './prefs.ts';
import { DEFAULT_ADVISOR_SESSIONS, valueOf } from './core/prefs.ts';
import { callboardHome } from './paths.ts';
import { forkPoint } from './privacy.ts';
import { readThread } from './core/thread.ts';
import { latestConverged } from './core/codediff.ts';
import { dropWait, waitOf } from './gate.ts';
import { ago, plural } from './view.ts';
import { answerWithDocument } from './documents.ts';
import { laneOn } from './lanes.ts';
import { docsShow, isDocsTask } from './docs.ts';
import { developerTypedLast } from './speakers.ts';
import { insertProposal, localTime } from './ideas.ts';
import { ideaId } from './core/ideas.ts';
import {
  ANSWER_LIMIT, BRIEFING_LIMIT, CONSULT_LIMIT, DOCS_LABEL, DOCS_NOTE_LIMIT, MEMORY_KIND_HEADING, MEMORY_KINDS, NOTE_LIMIT, QUESTION_LIMIT, TOPIC_LIMIT,
  advisorAnswerPrompt, advisorBriefing, memoryRefusedPrompt, advisorQuestionPrompt, checkPrompt, consultPrompt, isDepth, isMemoryKind, itemKey, itemWords, knowsLines, missingSections,
  bySectionOf, parseDocsNote, parseFindings, parseItem, renderMemory, sectionOf, sectionText, sectionsFor,
  type AskedFor, type BriefingKind, type BriefingNote, type CaseBase, type CaseCtx, type Depth, type Item, type Knows, type MemoryKind, type Note, type SectionKey,
} from './core/advisor.ts';
import type { HarnessName } from './adapters/harness.ts';
import { taskLabel, titleBeyond } from './core/names.ts';

/** An advisor initiative's lifecycle: never 'active', so no view of active work lists it. */
export const ADVISOR_LIFECYCLE = 'advisor';

export interface BriefingRow {
  id: number;
  task_id: string;
  round: number;
  commit_sha: string;
  client: string;
  status: 'queued' | 'briefing' | 'written' | 'failed' | 'off';
  reason: string | null;
  advisor: string | null;
  launch_id: number | null;
  case_dir: string | null;
  checkout: string | null;
  text: string | null;
  created_at: string;
  started_at: string | null;
  written_at: string | null;
  done_at: string | null;
  read_at: string | null;
  last_read_at: string | null;
  deleted_at: string | null;
  /** The depth the advisor chose, and how many times the developer read it. */
  depth: Depth | null;
  reads: number;
  /** The "for the docs" note it handed over, or why it had none; and the idea close proposed from the note. */
  docs_note: string | null;
  docs_none: string | null;
  docs_idea: number | null;
  /** Why close did not propose the note: the task was abandoned, or the note could not be read as an idea. */
  docs_dropped: string | null;
}

export interface AdvisorQuestionRow {
  id: number;
  briefing_id: number | null;
  task_id: string;
  section: SectionKey | null;
  text: string;
  asked_by: string;
  asked_at: string;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  consult_id: number | null;
  check_id: number | null;
}

export interface ConsultRow {
  id: number;
  client: string;
  item: string;
  task_id: string | null;
  question: string | null;
  asked_at: string;
  status: 'waiting' | 'answered' | 'failed';
  reason: string | null;
  advisor: string | null;
  launch_id: number | null;
  answer: string | null;
  answered_at: string | null;
  deleted_at: string | null;
}

export interface CheckRow {
  id: number;
  client: string;
  question_id: number;
  task_id: string;
  version: number;
  comment: string;
  status: 'waiting' | 'clean' | 'findings' | 'failed' | 'replaced';
  reason: string | null;
  advisor: string | null;
  launch_id: number | null;
  findings: string | null;
  count: number | null;
  requested_at: string;
  done_at: string | null;
  decision: 'sent' | 'anyway' | 'revised' | null;
  decided_at: string | null;
}

/** What one slot's current session serves. */
interface SessionRow {
  participant: string;
  client: string;
  task_id: string | null;
  item: string;
  case_dir: string | null;
  checkout: string | null;
  commit_sha: string | null;
  round: number | null;
  assigned_at: string;
  launch_id: number | null;
}

interface NoteRow extends Note {
  client: string;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
}

/**
 * The client's advisor initiative, and one slot's task and participant: the
 * first slot is advisor-<client>, the k-th advisor-<client>-<k>.
 */
export function advisorIds(client: string, slot = 1): { initiative: string; task: string; participant: string } {
  const id = `advisor-${client}`;
  const task = slot === 1 ? id : `${id}-${slot}`;
  return { initiative: id, task, participant: `${task}.advisor` };
}

/** The advisor's own directory: its working directory between briefings, and for a conversation with no task. */
export function advisorHome(client: string): string {
  return join(callboardHome(), 'advisors', client);
}

/** The client's first advisor slot, if one was ever set up. */
export function advisorOf(db: DB, client: string): ParticipantRow | undefined {
  const p = q.participant(db, advisorIds(client).participant);
  return p?.role === 'advisor' ? p : undefined;
}

/** Every advisor slot of the client set up so far, in slot order. */
export function advisorsOf(db: DB, client: string): ParticipantRow[] {
  return all<ParticipantRow>(db, "SELECT p.* FROM participants p JOIN tasks t ON t.id = p.task_id WHERE t.initiative_id = ? AND p.role = 'advisor'", advisorIds(client).initiative)
    .map((p) => ({ p, k: slotOf(client, p) }))
    .filter((x) => x.k > 0)
    .sort((a, b) => a.k - b.k)
    .map((x) => x.p);
}

/** A participant's slot number among its client's advisors, or 0. */
function slotOf(client: string, p: ParticipantRow): number {
  for (let k = 1; k <= 64; k++) if (advisorIds(client, k).participant === p.id) return k;
  return 0;
}

/** How many advisor sessions the client runs at once: advisor.max-sessions. */
export function maxSessions(db: DB, client: string): number {
  return Number(valueOf(prefsFor(db, { client }), 'advisor.max-sessions') ?? DEFAULT_ADVISOR_SESSIONS) || DEFAULT_ADVISOR_SESSIONS;
}

/** The client an advisor participant advises, or null for any other participant. */
export function advisorClient(db: DB, p: ParticipantRow | undefined): string | null {
  if (!p || p.role !== 'advisor') return null;
  const ini = one<{ client: string; lifecycle: string }>(db,
    'SELECT i.client, i.lifecycle FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', p.task_id);
  return ini?.lifecycle === ADVISOR_LIFECYCLE ? ini.client : null;
}

export function clientOfTask(db: DB, taskId: string): string | null {
  return one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', taskId)?.client ?? null;
}

/** The harness and model the client's advisor runs on: advisor.harness and advisor.model, on the client's layer or globally. */
export function advisorSettings(db: DB, client: string): { harness: HarnessName; model: string } {
  const eff = prefsFor(db, { client });
  return { harness: (valueOf(eff, 'advisor.harness') ?? 'codex') as HarnessName, model: valueOf(eff, 'advisor.model') ?? '' };
}

/** Whether the advisor briefs on this task: the advisor preference, by client, initiative, or globally. */
export function advisorOn(db: DB, task: TaskRow): boolean {
  return valueOf(prefsForTask(db, task), 'advisor') !== 'off';
}

/** What a task's briefing is about: a docs task's documentation, or a code change. */
export function briefingKind(db: DB, task: TaskRow): BriefingKind {
  return isDocsTask(db, task) ? 'docs' : 'code';
}

/** The default depth of the task's briefings, briefing.depth, and where it is set. */
export function depthDefault(db: DB, task: TaskRow): { depth: Depth; from: string } {
  const e = prefsForTask(db, task).find((x) => x.key === 'briefing.depth');
  const v = e?.value ?? 'normal';
  return { depth: isDepth(v) ? v : 'normal', from: !e?.from || e.from === 'default' ? 'the default' : e.from === 'global' ? 'set by you for all work' : `set for ${e.from}` };
}

/**
 * The last time the developer looked at a task, as Callboard records it:
 * an answer to a question on it, a read of its briefing, a question to the
 * advisor about it, an acknowledgement, a read of its docs, or typing into
 * one of its sessions; each the developer's own, not a delegate's. Null
 * when none is recorded.
 */
export function lastLooked(db: DB, taskId: string): { at: string; what: string } | null {
  const seen: { at: string | null; what: string }[] = [
    ...all<{ id: number; at: string }>(db, "SELECT id, answered_at AS at FROM questions WHERE task_id = ? AND status = 'answered' AND answered_at IS NOT NULL", taskId)
      .map((r) => ({ at: r.at, what: `answered Q${r.id}` })),
    ...all<{ round: number; at: string }>(db, 'SELECT round, COALESCE(last_read_at, read_at) AS at FROM briefings WHERE task_id = ? AND read_at IS NOT NULL', taskId)
      .map((r) => ({ at: r.at, what: `read the briefing on round ${r.round}` })),
    ...all<{ id: number; at: string }>(db, 'SELECT id, asked_at AS at FROM advisor_consults WHERE task_id = ?', taskId)
      .map((r) => ({ at: r.at, what: `asked the advisor C${r.id}` })),
    // A close acknowledges without looking, and a delegate's ack is not theirs.
    ...all<{ round: number; at: string }>(db, "SELECT round, at FROM acks WHERE task_id = ? AND (via IS NULL OR via != 'close') AND by_agent IS NULL", taskId)
      .map((r) => ({ at: r.at, what: `acknowledged round ${r.round}` })),
    ...all<{ round: number; at: string }>(db, 'SELECT round, at FROM docs_reads WHERE task_id = ?', taskId)
      .map((r) => ({ at: r.at, what: `recorded whether the docs of round ${r.round} helped` })),
  ];
  const typed = developerTypedLast(db, taskId);
  if (typed) seen.push({ at: typed.at, what: `typed into ${typed.agent}` });
  const last = seen.filter((x): x is { at: string; what: string } => !!x.at).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))[0];
  return last ?? null;
}

/** What the developer already knows of a task, for case.md: the advisor sets the briefing's depth from it. */
function knowsOf(db: DB, task: TaskRow, round: number): Knows {
  const d = depthDefault(db, task);
  const qs = one<{ answered: number; open: number }>(db,
    "SELECT COUNT(CASE WHEN status = 'answered' THEN 1 END) AS answered, COUNT(CASE WHEN status = 'open' THEN 1 END) AS open FROM questions WHERE task_id = ?", task.id)!;
  const looked = lastLooked(db, task.id);
  const earlier = all<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND round < ? AND written_at IS NOT NULL ORDER BY round", task.id, round)
    .map((b) => ({ round: b.round, ago: ago(b.written_at), read: !!b.read_at, docs: !!b.docs_note }));
  // Notes still held that a briefing on another task of this repository made or changed.
  const rel = all<{ task_id: string; title: string; note_id: number }>(db, `SELECT DISTINCT l.task_id, t.title, l.note_id FROM advisor_memory_log l
    JOIN advisor_notes n ON n.id = l.note_id JOIN tasks t ON t.id = l.task_id
    WHERE n.client = ? AND n.removed_at IS NULL AND l.briefing_id IS NOT NULL AND l.action != 'remove' AND l.task_id != ? AND t.repo = ?
    ORDER BY l.task_id, l.note_id`, clientOfTask(db, task.id), task.id, task.repo);
  const related: Knows['related'] = [];
  for (const r of rel) {
    const at = related.find((x) => x.task === r.task_id) ?? (related.push({ task: r.task_id, title: r.title, notes: [] }), related.at(-1)!);
    at.notes.push(r.note_id);
  }
  return {
    depth: d.depth, depthFrom: d.from, answered: qs.answered, open: qs.open, added: ago(task.created_at),
    lastLooked: looked ? { ago: ago(looked.at), what: looked.what } : null, earlier, related,
  };
}

const LIVE = ['requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous'];

/**
 * Sets up one of the client's advisor slots (its initiative, task, and
 * participant) the first time it is needed, and brings its harness, model,
 * and profile up to date while it has no live session. Throws when the
 * client cannot run one: no profile bound for its harness.
 */
export function ensureAdvisor(db: DB, client: string, slot = 1): ParticipantRow {
  const s = advisorSettings(db, client);
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) throw new Error(prof.problem!);
  const ids = advisorIds(client, slot);
  const home = advisorHome(client);
  const ini = q.initiative(db, ids.initiative);
  if (ini && ini.lifecycle !== ADVISOR_LIFECYCLE) throw new Error(`initiative ${ids.initiative} exists and is not the advisor's; rename it to give client ${client} an advisor`);
  const task = q.task(db, ids.task);
  if (task && task.initiative_id !== ids.initiative) throw new Error(`task ${ids.task} exists and is not an advisor's; rename it to give client ${client} advisor ${slot}`);
  const name = `${s.harness}-advisor${slot === 1 ? '' : `-${slot}`}`;
  tx(db, () => {
    if (!ini) {
      run(db, 'INSERT INTO initiatives (id, name, client, goal, lifecycle, delivery, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        ids.initiative, `Advisor for ${client}`, client, 'Brief the developer on each converged change', ADVISOR_LIFECYCLE, now());
      logEvent(db, 'advisor', `advisor set up for client ${client}`, { task: ids.task });
    }
    if (!task) {
      // Tasks are unique by repository and branch: each slot's branch is its name, never a real one.
      run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, '', ?, ?)",
        ids.task, ids.initiative, home, slot === 1 ? 'advisor' : `advisor-${slot}`, `Advisor ${slot === 1 ? '' : `${slot} `}for client ${client}`, now());
    }
    const p = q.participant(db, ids.participant);
    const live = p && LIVE.includes(q.latestLaunch(db, p.id)?.status ?? '');
    if (!p) {
      run(db, `INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, context_json, status)
               VALUES (?, ?, 'advisor', ?, ?, '', ?, ?, ?, '[]', 'planned')`,
        ids.participant, ids.task, s.harness, s.model, home, name, prof.profile);
    } else if (!live && (p.harness !== s.harness || p.model !== s.model || p.profile !== prof.profile)) {
      run(db, 'UPDATE participants SET harness = ?, model = ?, agent_name = ?, profile = ? WHERE id = ?', s.harness, s.model, name, prof.profile, p.id);
      logEvent(db, 'advisor', `advisor ${p.id} now runs on ${s.harness}${s.model ? ` (model ${s.model})` : ''} under ${prof.profile}`, { task: ids.task, participant: p.id });
    }
  });
  return q.participant(db, ids.participant)!;
}

// ---------------------------------------------------------------- briefings

export function briefingOf(db: DB, taskId: string, round: number): BriefingRow | undefined {
  return one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? AND round = ?', taskId, round);
}

/** The task's latest briefing. */
export function latestBriefing(db: DB, taskId: string): BriefingRow | undefined {
  return one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', taskId);
}

export function questionsOf(db: DB, briefingId: number): AdvisorQuestionRow[] {
  return all<AdvisorQuestionRow>(db, 'SELECT * FROM advisor_questions WHERE briefing_id = ? ORDER BY id', briefingId);
}

function setBriefing(db: DB, b: BriefingRow, status: BriefingRow['status'], reason: string | null, extra: Partial<BriefingRow> = {}): void {
  const cols = Object.keys(extra);
  run(db, `UPDATE briefings SET status = ?, reason = ?${cols.map((k) => `, ${k} = ?`).join('')} WHERE id = ?`,
    status, reason, ...cols.map((k) => (extra as Record<string, string | number | null>)[k]!), b.id);
  if (status !== b.status) logEvent(db, `briefing-${status}`, `briefing B${b.id} on round ${b.round}${reason ? `: ${reason}` : ''}`, { task: b.task_id });
}

/**
 * Where the briefing on this convergence stands, for the author's PR-body
 * prompt: 'wait' while the advisor works on it, else what to tell the
 * author. The first call records the briefing as due; every call moves the
 * client's advisor along, so a briefing that cannot start says so in the
 * same pass.
 */
export function briefingGate(c: Ctx, task: TaskRow, round: { n: number; commit: string }): BriefingNote | 'wait' {
  let b = briefingOf(c.db, task.id, round.n);
  if (!b) {
    const client = clientOfTask(c.db, task.id)!;
    const on = advisorOn(c.db, task);
    const [status, reason] = on ? ['queued', null] : ['off', 'the advisor is turned off for this work'];
    run(c.db, 'INSERT OR IGNORE INTO briefings (task_id, round, commit_sha, client, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      task.id, round.n, round.commit, client, status, reason, now());
    logEvent(c.db, `briefing-${status}`, `${status === 'queued' ? 'briefing due' : 'no briefing'} on round ${round.n} (${round.commit.slice(0, 10)})${reason ? `: ${reason}` : ''}`, { task: task.id });
    b = briefingOf(c.db, task.id, round.n)!;
  }
  if (b.status === 'queued' || b.status === 'briefing') {
    driveAdvisor(c, b.client);
    b = briefingOf(c.db, task.id, round.n)!;
  }
  return noteOf(b);
}

/** A briefing's state as the author's prompt tells it, or 'wait' while it is coming. */
export function noteOf(b: BriefingRow): BriefingNote | 'wait' {
  if (b.status === 'written') return { kind: 'ready', collaborators: b.text ? sectionText(b.text, 'collaborators') : null };
  if (b.status === 'failed' || b.status === 'off') return { kind: 'none', reason: b.reason ?? b.status };
  return 'wait';
}

/** How long a briefing, a question, or a check may wait before attention flags it to the developer. */
export const FLAG_AFTER_MS = 30 * 60_000;

/** Every client with advisor work to start, finish, or deliver: the watcher moves each one's advisors along. */
export function advise(c: Ctx): void {
  const clients = all<{ client: string }>(c.db, `
    SELECT client FROM briefings WHERE status IN ('queued', 'briefing') OR (status = 'written' AND done_at IS NULL AND deleted_at IS NULL)
    UNION SELECT client FROM advisor_consults WHERE status = 'waiting'
    UNION SELECT client FROM advisor_checks WHERE status = 'waiting'
    UNION SELECT i.client FROM handoffs h JOIN tasks t ON t.id = h.task_id JOIN initiatives i ON i.id = t.initiative_id
      WHERE i.lifecycle = 'advisor' AND (h.status IN ('pending', 'sending', 'uncertain') OR (h.status = 'sent' AND h.received_at IS NULL))
    ORDER BY client`);
  for (const { client } of clients) {
    try {
      driveAdvisor(c, client);
    } catch (e) {
      logEvent(c.db, 'error', `advisor for ${client}: ${(e as Error).message}`);
      c.out(`error in the advisor for ${client}: ${(e as Error).message}`);
    }
  }
}

/** The launch serving a briefing: its advisor's first launch since the briefing started. */
function launchFor(db: DB, b: BriefingRow): LaunchRow | undefined {
  if (!b.advisor || !b.started_at) return undefined;
  if (b.launch_id) return one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', b.launch_id);
  return one<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? AND requested_at >= ? ORDER BY id LIMIT 1', b.advisor, b.started_at);
}

/** Work that needs an advisor session: a briefing due, or a question or check not yet given to one. */
type Unit =
  | { kind: 'briefing'; b: BriefingRow; task: string; item: string; at: string }
  | { kind: 'consult'; x: ConsultRow; task: string | null; item: string; at: string }
  | { kind: 'check'; k: CheckRow; task: string; item: string; at: string };

/** How a unit's reason starts while every slot is busy: attention's [advisor-full] lists those, at once. */
const POOL_FULL = 'waiting for a free advisor session';

const unitKey = (u: Unit) => (u.kind === 'briefing' ? `B${u.b.id}` : u.kind === 'consult' ? `C${u.x.id}` : `K${u.k.id}`);
const unitRow = (u: Unit) => (u.kind === 'briefing' ? u.b : u.kind === 'consult' ? u.x : u.k);

function unitWords(u: Unit): string {
  if (u.kind === 'briefing') return `your briefing on ${u.task}`;
  if (u.kind === 'consult') return `your question C${u.x.id} on ${u.item}`;
  return `the check K${u.k.id} of your PR body for Q${u.k.question_id}`;
}

function waitingUnits(db: DB, client: string): Unit[] {
  const out: Unit[] = [
    ...all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'queued' ORDER BY id", client)
      .map((b): Unit => ({ kind: 'briefing', b, task: b.task_id, item: `briefing:${b.task_id}`, at: b.created_at })),
    ...all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' AND advisor IS NULL ORDER BY id", client)
      .map((x): Unit => ({ kind: 'consult', x, task: x.task_id, item: x.item, at: x.asked_at })),
    ...all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE client = ? AND status = 'waiting' AND advisor IS NULL ORDER BY id", client)
      .map((k): Unit => ({ kind: 'check', k, task: k.task_id, item: `pr-body:Q${k.question_id}`, at: k.requested_at })),
  ];
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

/**
 * Moves one client's advisors along. Briefings in progress fail when their
 * session does; a written one holds its session until its turn ends, which
 * is when its memory updates are in. Then each briefing due, question, and
 * check goes, oldest first, to the session serving its task (or idea), or to
 * a free slot, in a fresh session; one that cannot be placed waits without
 * holding up the rest. Last, the questions and checks given to a session are
 * typed into it when it is free.
 */
export function driveAdvisor(c: Ctx, client: string, skip: ReadonlySet<string> = new Set()): void {
  const db = c.db;
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id", client)) checkInProgress(c, b);
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'written' AND done_at IS NULL AND deleted_at IS NULL ORDER BY id", client)) memoryDone(c, b);
  settleConversations(c, client);
  for (const u of waitingUnits(db, client)) {
    if (skip.has(unitKey(u))) continue;
    try {
      place(c, client, u);
    } catch (e) {
      failUnit(c, u, `Callboard could not give it to an advisor: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  deliverOwn(c, client);
}

/** A briefing in progress fails when the task closed, its advisor is gone, or its session failed or exited before writing it. */
function checkInProgress(c: Ctx, b: BriefingRow): void {
  const db = c.db;
  const task = q.task(db, b.task_id);
  if (!task || task.closed_at) return setBriefing(db, b, 'failed', 'the task closed');
  const p = b.advisor ? q.participant(db, b.advisor) : undefined;
  if (!p) return setBriefing(db, b, 'failed', 'the advisor is gone');
  const launch = launchFor(db, b);
  if (!launch) {
    if (waitOf(db, p.id)) return; // Its launch waits for memory; the watcher starts it.
    return setBriefing(db, b, 'failed', `the advisor's session never started${p.status === 'failed' ? '' : ` (it is ${p.status})`}`);
  }
  if (!b.launch_id) run(db, 'UPDATE briefings SET launch_id = ?, reason = NULL WHERE id = ?', launch.id, b.id);
  if (['failed', 'superseded', 'ended'].includes(launch.status)) {
    return setBriefing(db, b, 'failed', `the advisor's session L${launch.id} ${launch.status === 'failed' ? 'failed' : launch.status === 'ended' ? 'was ended' : 'was abandoned'}${launch.cause ? `: ${launch.cause}` : ''}`);
  }
  if (launch.status === 'confirmed' && q.latestLaunch(db, p.id)?.id === launch.id && p.status === 'offline') {
    setBriefing(db, b, 'failed', `the advisor's session L${launch.id} exited before it wrote the briefing`);
  }
}

/**
 * The written briefing's session ended its turn after writing it, so its
 * memory updates for it are in, or the session is gone and can add none.
 */
function memoryDone(c: Ctx, b: BriefingRow): boolean {
  const p = b.advisor ? q.participant(c.db, b.advisor) : undefined;
  const launch = launchFor(c.db, b);
  const latest = p ? q.latestLaunch(c.db, p.id) : undefined;
  // A session still starting may already have written it: only a session that is gone is done.
  let done = !p || !launch || latest?.id !== launch.id || !LIVE.includes(launch.status) || ['offline', 'failed', 'ended'].includes(p.status);
  if (!done) {
    const ev = eventState(c.db, p!);
    done = ev.state === 'idle' && !!ev.at && ev.at >= (b.written_at ?? '');
  }
  if (done) {
    run(c.db, 'UPDATE briefings SET done_at = ? WHERE id = ?', now(), b.id);
    logEvent(c.db, 'briefing-done', `briefing B${b.id}: the advisor's turn ended after writing it`, { task: b.task_id });
  }
  return done;
}

/** A slot's current session: what it serves, its live launch, and whether it is the session that row describes (or one about to start for it). */
function slotState(c: Ctx, p: ParticipantRow): { s: SessionRow | undefined; launch: LaunchRow | undefined; ours: boolean; live: boolean } {
  const db = c.db;
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const latest = q.latestLaunch(db, p.id);
  const launch = latest && LIVE.includes(latest.status) ? latest : undefined;
  // A launch that waited for memory is made later, by the watcher: the first one since the row was written is its session.
  if (s && s.launch_id === null && latest && latest.requested_at >= s.assigned_at) {
    run(db, 'UPDATE advisor_sessions SET launch_id = ? WHERE participant = ?', latest.id, p.id);
    s.launch_id = latest.id;
  }
  const waiting = !!s && s.launch_id === null && !!waitOf(db, p.id);
  const ours = !!s && ((!!launch && s.launch_id === launch.id) || waiting);
  return { s, launch, ours, live: !!launch || waiting };
}

/** Why a slot's session cannot take other work now, or null when it is free. */
export function busyReason(c: Ctx, p: ParticipantRow): string | null {
  const db = c.db;
  const b = one<BriefingRow>(db, `SELECT * FROM briefings WHERE advisor = ? AND (status = 'briefing' OR (status = 'written' AND done_at IS NULL AND deleted_at IS NULL)) ORDER BY id LIMIT 1`, p.id);
  if (b) return b.status === 'briefing' ? `it is writing the briefing on ${b.task_id}` : `it is updating its notes after the briefing on ${b.task_id}`;
  const x = one<{ id: number; item: string }>(db, "SELECT id, item FROM advisor_consults WHERE advisor = ? AND status = 'waiting' ORDER BY id LIMIT 1", p.id);
  if (x) return `it is answering your question C${x.id} on ${x.item}`;
  const k = one<{ id: number; question_id: number }>(db, "SELECT id, question_id FROM advisor_checks WHERE advisor = ? AND status = 'waiting' ORDER BY id LIMIT 1", p.id);
  if (k) return `it is checking your PR body for Q${k.question_id} (K${k.id})`;
  if (waitOf(db, p.id)) return 'its launch waits for memory';
  const held = typedHold(db, p);
  if (held) return `you typed into it at ${held.at}; release it to hand it back: callboard release ${p.id}`;
  // A refusal has no row of its own behind it: the session it is for keeps its slot until it has read it.
  if (one(db, "SELECT 1 FROM handoffs WHERE to_participant = ? AND kind = 'advisor-memory-refused' AND status IN ('pending', 'sending')", p.id)) {
    return 'it has a refused change to your notes to read';
  }
  return null;
}

/** The live session of the client's that serves this task (or, with no task, this item), if any. */
function serving(c: Ctx, client: string, task: string | null, item: string): ParticipantRow | undefined {
  for (const p of advisorsOf(c.db, client)) {
    const st = slotState(c, p);
    if (!st.ours || !st.live) continue;
    if (task ? st.s!.task_id === task : st.s!.task_id === null && st.s!.item === item) return p;
  }
  return undefined;
}

/**
 * A slot that can start a fresh session now: one with no session first, then
 * the one whose idle session started longest ago. Null when every slot up to
 * advisor.max-sessions is busy, with each one's reason.
 */
function freeSlot(c: Ctx, client: string): { slot: number } | { busy: string[] } {
  const max = maxSessions(c.db, client);
  const idle: { slot: number; at: string }[] = [];
  const busy: string[] = [];
  for (let k = 1; k <= max; k++) {
    const p = q.participant(c.db, advisorIds(client, k).participant);
    if (!p) return { slot: k };
    const st = slotState(c, p);
    if (!st.live) return { slot: k };
    const why = busyReason(c, p) ?? (deliverable(c, p).ok ? null : deliverable(c, p).why);
    if (why) busy.push(`${p.agent_name}: ${why}`);
    else idle.push({ slot: k, at: st.s?.assigned_at ?? '' });
  }
  idle.sort((a, b) => (a.at < b.at ? -1 : 1));
  return idle.length ? { slot: idle[0]!.slot } : { busy };
}

/** Whether the advisor answers about this task's items, or (with no task) the client's. */
function onFor(db: DB, client: string, task: TaskRow | undefined): boolean {
  return task ? advisorOn(db, task) : valueOf(prefsFor(db, { client }), 'advisor') !== 'off';
}

function noteWait(c: Ctx, u: Unit, why: string): void {
  const table = u.kind === 'briefing' ? 'briefings' : u.kind === 'consult' ? 'advisor_consults' : 'advisor_checks';
  const row = u.kind === 'briefing' ? u.b : u.kind === 'consult' ? u.x : u.k;
  if (row.reason !== why) run(c.db, `UPDATE ${table} SET reason = ? WHERE id = ?`, why, row.id);
}

function failUnit(c: Ctx, u: Unit, why: string): void {
  if (u.kind === 'briefing') return setBriefing(c.db, u.b, 'failed', why);
  if (u.kind === 'consult') return failConsult(c.db, u.x, why);
  failCheck(c.db, u.k, why);
}

function failConsult(db: DB, x: ConsultRow, why: string): void {
  run(db, "UPDATE advisor_consults SET status = 'failed', reason = ? WHERE id = ?", why, x.id);
  logEvent(db, 'advisor-consult-failed', `C${x.id} on ${x.item}: ${why}`, { task: x.task_id });
  cancelOwn(db, `consult:C${x.id}`, why);
}

function failCheck(db: DB, k: CheckRow, why: string): void {
  run(db, "UPDATE advisor_checks SET status = 'failed', reason = ?, done_at = ? WHERE id = ?", why, now(), k.id);
  logEvent(db, 'advisor-check-failed', `K${k.id} on Q${k.question_id}: ${why}`, { task: k.task_id });
  cancelOwn(db, `check:K${k.id}`, why);
}

/** Cancels the handoff that would give a question or check to an advisor, wherever it waits. */
function cancelOwn(db: DB, key: string, why: string): void {
  for (const h of all<HandoffRow>(db, "SELECT * FROM handoffs WHERE (trigger_key = ?1 OR trigger_key LIKE ?1 || '#%') AND status IN ('pending', 'uncertain')", key)) {
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: ${why}`, h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled: ${why}`, { task: h.task_id });
  }
}

/** Gives one unit to the session serving its task or idea, or to a free slot in a fresh session; otherwise notes what it waits for. */
function place(c: Ctx, client: string, u: Unit): void {
  const db = c.db;
  const task = u.task ? q.task(db, u.task) : undefined;
  if (u.task && (!task || task.closed_at)) return failUnit(c, u, 'the task closed');
  if (!onFor(db, client, task)) {
    if (u.kind === 'briefing') return setBriefing(db, u.b, 'off', 'the advisor was turned off for this work');
    return failUnit(c, u, 'the advisor was turned off for this work');
  }
  const target = serving(c, client, u.task, u.item);
  if (target) {
    if (u.kind !== 'briefing') return assign(c, u, target);
    // A new briefing on a task a session serves replaces that session once it is free: one session per task, so one checkout.
    const why = busyReason(c, target) ?? (deliverable(c, target).ok ? null : deliverable(c, target).why);
    if (why) return noteWait(c, u, `waiting for ${target.agent_name}, which serves ${u.task}, to be free: ${why}`);
    return startFresh(c, client, slotOf(client, target), u, task);
  }
  const free = freeSlot(c, client);
  if ('busy' in free) return noteWait(c, u, `${POOL_FULL}: all ${free.busy.length} are busy (${free.busy.join('; ')})`);
  startFresh(c, client, free.slot, u, task);
}

/** The commit a fresh session reads for a unit: the briefing's, the checked body's, the latest briefing's, the latest convergence, or the branch's head. */
function caseCommit(c: Ctx, task: TaskRow, u: Unit): { commit: string; round: number; unstarted?: boolean } {
  if (u.kind === 'briefing') return { commit: u.b.commit_sha, round: u.b.round };
  if (u.kind === 'check') {
    const qn = one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ?', u.k.question_id);
    if (qn?.commit_sha) return { commit: qn.commit_sha, round: briefingAt(c.db, task.id, qn.commit_sha)?.round ?? 0 };
  }
  const b = one<BriefingRow>(c.db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' AND deleted_at IS NULL ORDER BY round DESC LIMIT 1", task.id);
  if (b) return { commit: b.commit_sha, round: b.round };
  let rounds: ReturnType<typeof readThread> = [];
  try {
    rounds = readThread(task.repo, task.branch);
  } catch {
    /* no thread: a solo task, or one not started */
  }
  const conv = latestConverged(rounds);
  if (conv) return { commit: conv.commit, round: conv.n };
  try {
    return { commit: git(task.repo, ['rev-parse', '--verify', `${task.branch}^{commit}`]).trim(), round: 0 };
  } catch {
    // A task not started yet has no branch (task add only reserves its name): the advisor reads the base, the code the task will change.
    return { commit: git(task.repo, ['rev-parse', '--verify', `${task.base || 'HEAD'}^{commit}`]).trim(), round: 0, unstarted: true };
  }
}

function briefingAt(db: DB, taskId: string, commit: string): BriefingRow | undefined {
  return one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? AND commit_sha = ? ORDER BY round DESC LIMIT 1', taskId, commit);
}

/** Starts a fresh session in a slot for a unit: its case written and checked out, the slot's old session ended. */
function startFresh(c: Ctx, client: string, slot: number, u: Unit, task: TaskRow | undefined): void {
  const db = c.db;
  let p: ParticipantRow;
  try {
    p = ensureAdvisor(db, client, slot);
  } catch (e) {
    return failUnit(c, u, `the advisor cannot start: ${(e as Error).message}`);
  }
  let made: { caseDir: string | null; checkout: string | null; commit: string | null; round: number } = { caseDir: null, checkout: null, commit: null, round: 0 };
  if (task) {
    try {
      const at = caseCommit(c, task, u);
      made = { ...prepareCase(db, task, at.commit, at.round, !!at.unstarted), commit: at.commit, round: at.round };
    } catch (e) {
      return failUnit(c, u, `Callboard could not prepare its case: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const latest = q.latestLaunch(db, p.id);
  if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, `replaced by a fresh session for ${u.kind === 'briefing' ? `the briefing on ${u.task}` : u.item}`);
  dropStaleRefusals(db, p);
  dropWait(db, p.id);
  const dir = made.checkout ?? advisorHome(client);
  mkdirSync(dir, { recursive: true });
  const at = now();
  tx(db, () => {
    run(db, `INSERT INTO advisor_sessions (participant, client, task_id, item, case_dir, checkout, commit_sha, round, assigned_at, launch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
             ON CONFLICT(participant) DO UPDATE SET client = excluded.client, task_id = excluded.task_id, item = excluded.item, case_dir = excluded.case_dir,
             checkout = excluded.checkout, commit_sha = excluded.commit_sha, round = excluded.round, assigned_at = excluded.assigned_at, launch_id = NULL`,
      p.id, client, task?.id ?? null, u.item, made.caseDir, made.checkout, made.commit, made.round, at);
    // Planned again: a launch that waits for memory is started by the watcher, which starts only planned, failed, or offline roles.
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", dir, p.id);
    if (u.kind === 'briefing') setBriefing(db, u.b, 'briefing', null, { advisor: p.id, case_dir: made.caseDir, checkout: made.checkout, started_at: at, launch_id: null });
  });
  const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'watcher', by: { by: 'callboard' } });
  if (r.outcome.startsWith('started')) {
    run(db, 'UPDATE advisor_sessions SET launch_id = ? WHERE participant = ?', r.launch, p.id);
  }
  if (u.kind === 'briefing') {
    afterLaunch(c, briefingOf(db, u.b.task_id, u.b.round)!, r);
    return;
  }
  if (!r.outcome.startsWith('started') && !r.outcome.startsWith('waiting:')) return failUnit(c, u, `the advisor's launch was ${r.outcome}`);
  c.out(`${u.item}: an advisor session (${p.id}) starts for it (${r.outcome})`);
  assign(c, u, q.participant(db, p.id)!);
}

function afterLaunch(c: Ctx, b: BriefingRow, r: StartResult): void {
  if (r.outcome.startsWith('started')) {
    run(c.db, 'UPDATE briefings SET launch_id = ? WHERE id = ?', r.launch, b.id);
    c.out(`${b.task_id}: the advisor is briefing round ${b.round} (${r.outcome})`);
    return;
  }
  if (r.outcome.startsWith('waiting:')) {
    run(c.db, 'UPDATE briefings SET reason = ? WHERE id = ?', `its session ${r.outcome}`, b.id);
    return;
  }
  setBriefing(c.db, b, 'failed', `the advisor's launch was ${r.outcome}`);
}

/** Gives a question or a check to a slot's session: recorded on it, and a handoff that types it in when the session is free. */
function assign(c: Ctx, u: Unit, p: ParticipantRow): void {
  const db = c.db;
  if (u.kind === 'briefing') return;
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const slotTask = q.task(db, p.task_id)!;
  const task = u.task ? q.task(db, u.task) : undefined;
  const author = task ? authorOf(db, task.id) : undefined;
  const client = advisorClient(db, p)!;
  const dir = s?.case_dir ?? advisorHome(client);
  mkdirSync(dir, { recursive: true });
  // In a lane, advisor item is refused: the item goes in a file beside the answer, where the lane binds the session's case or directory.
  // A copy as of now; a question typed into a session after the item changed reads it as it was, like the case.
  let itemFile: string | null = null;
  if (laneOn(db, client)) {
    const [ref, name] = u.kind === 'consult' ? [u.x.item, `item-C${u.x.id}.md`] : [`pr-body:Q${u.k.question_id}`, `item-K${u.k.id}.md`];
    try {
      itemFile = join(dir, name);
      writeFileSync(itemFile, `${itemText(db, ref)}\n`);
    } catch (e) {
      return failUnit(c, u, `Callboard could not write ${ref} for the advisor's lane: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  if (u.kind === 'consult') {
    run(db, 'UPDATE advisor_consults SET advisor = ?, launch_id = ?, reason = NULL WHERE id = ?', p.id, s?.launch_id ?? null, u.x.id);
    const item = parseItem(u.x.item)!;
    createHandoff(db, slotTask, assignmentKey(db, `consult:C${u.x.id}`), 'advisor-consult', p, 0, (id) => consultPrompt({
      id, cid: u.x.id, item, task: u.task, question: u.x.question ?? '', answerFile: join(dir, `answer-C${u.x.id}.md`), canAsk: author ? task!.id : null, itemFile,
    }));
    logEvent(db, 'advisor-consult', `C${u.x.id} on ${u.x.item} given to ${p.agent_name}`, { task: u.task, participant: p.id });
    return;
  }
  run(db, 'UPDATE advisor_checks SET advisor = ?, launch_id = ?, reason = NULL WHERE id = ?', p.id, s?.launch_id ?? null, u.k.id);
  createHandoff(db, slotTask, assignmentKey(db, `check:K${u.k.id}`), 'advisor-check', p, 0, (id) => checkPrompt({
    id, kid: u.k.id, question: u.k.question_id, task: u.k.task_id, author: author?.agent_name ?? 'the author', findingsFile: join(dir, `check-K${u.k.id}.md`), canAsk: !!author, itemFile,
  }));
  logEvent(db, 'advisor-check', `K${u.k.id} on Q${u.k.question_id} given to ${p.agent_name}`, { task: u.task, participant: p.id });
}

/**
 * The handoff key of one assignment of a question or check: consult:C<n>
 * the first time, consult:C<n>#2 when it is given again (its session was
 * freed or restarted), and so on, so each assignment is typed into the
 * session that got it, even in the same slot as before.
 */
function assignmentKey(db: DB, key: string): string {
  const n = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM handoffs WHERE trigger_key = ?1 OR trigger_key LIKE ?1 || '#%'", key)!.n;
  return n ? `${key}#${n + 1}` : key;
}

/** The session that worked on a task and can answer the advisor: its author, or a solo task's worker. */
export function authorOf(db: DB, taskId: string): ParticipantRow | undefined {
  const parts = q.participantsOf(db, taskId);
  return parts.find((x) => x.role === 'author') ?? parts.find((x) => x.role === 'worker');
}

/**
 * A question or check given to a session fails when that session is gone
 * before it answered: the developer asks again, and a fresh one starts.
 */
function settleConversations(c: Ctx, client: string): void {
  const db = c.db;
  const units = [
    ...all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL", client).map((x) => ({ kind: 'consult' as const, row: x })),
    ...all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL", client).map((k) => ({ kind: 'check' as const, row: k })),
  ];
  for (const u of units) {
    const p = q.participant(db, u.row.advisor!);
    const st = p ? slotState(c, p) : undefined;
    const gone = !p || !st!.ours || !st!.live || (u.row.launch_id !== null && st!.launch !== undefined && st!.launch.id !== u.row.launch_id);
    if (gone) {
      const why = `the advisor's session ended before it ${u.kind === 'consult' ? 'answered; ask again' : 'finished the check; approve again, or approve anyway'}`;
      if (u.kind === 'consult') failConsult(db, u.row, why);
      else failCheck(db, u.row, why);
      continue;
    }
    if (u.row.launch_id === null && st!.s?.launch_id) run(db, `UPDATE ${u.kind === 'consult' ? 'advisor_consults' : 'advisor_checks'} SET launch_id = ? WHERE id = ?`, st!.s.launch_id, u.row.id);
  }
}

/** Types the questions and checks given to the client's sessions into them, each when its session is free; and records their receipts. */
function deliverOwn(c: Ctx, client: string): void {
  const db = c.db;
  for (const p of advisorsOf(db, client)) {
    const task = q.task(db, p.task_id);
    if (!task) continue;
    dropStaleRefusals(db, p);
    settleHandoffs(c, task);
    for (const h of all<HandoffRow>(db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'pending' ORDER BY id", task.id)) sendHandoff(c, task, h);
  }
}

/**
 * A memory refusal is for the session that made the change, named in its
 * key (#L<launch>). Once that session has ended, or a fresh one holds the
 * slot, it is cancelled, never typed into a session that made no change;
 * the change is lost as one never ingested would be.
 */
export function dropStaleRefusals(db: DB, p: ParticipantRow): void {
  const latest = q.latestLaunch(db, p.id);
  for (const h of all<HandoffRow>(db, "SELECT * FROM handoffs WHERE to_participant = ? AND kind = 'advisor-memory-refused' AND status = 'pending'", p.id)) {
    const forLaunch = Number(/#L(\d+)$/.exec(h.trigger_key)?.[1]);
    if (latest && latest.id === forLaunch && LIVE.includes(latest.status)) continue;
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: the session L${forLaunch || '?'} it was for has ended`, h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled; the advisor session it was for has ended`, { task: h.task_id, participant: p.id });
  }
}

/** Ends an advisor's current session at once: it is idle (or the developer said restart), so nothing is lost. */
function endAdvisorSession(c: Ctx, p: ParticipantRow, launch: LaunchRow, why: string): void {
  const info = launch.adapter_ref ? c.adapter.inspect(launch.adapter_ref) : null;
  if (info && info.launchId === launch.id) c.adapter.kill(launch.adapter_ref);
  tx(c.db, () => {
    run(c.db, "UPDATE launches SET status = 'ended', cause = ?, resolved_at = ? WHERE id = ?", why, now(), launch.id);
    run(c.db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ?", now(), p.id);
    logEvent(c.db, 'session-ended', `L${launch.id} advisor ${p.harness} ${launch.adapter_ref}: ${why}`, { task: p.task_id, participant: p.id });
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

/** Where the advisor reads a task's change: a detached worktree of the commit it reads. */
export function checkoutPath(task: TaskRow): string {
  return join(repoRoot(task.repo), '.callboard-worktrees', `${task.branch.replaceAll('/', '-')}-advisor`);
}

export function caseDirOf(taskId: string): string {
  return join(callboardHome(), 'cases', taskId);
}

/**
 * Writes the case an advisor session reads for one task, and checks out the
 * commit it reads: case.md (the task, its brief, the developer's questions
 * and answers, the journal entries the branch changes), diff.patch (the
 * change since the branch left its base), and thread.md (every round up to
 * that commit's, or every round when none converged at it).
 */
function prepareCase(db: DB, task: TaskRow, commit: string, round: number, unstarted = false): { caseDir: string; checkout: string } {
  const root = repoRoot(task.repo);
  const checkout = checkoutPath(task);
  if (existsSync(checkout)) {
    const top = git(checkout, ['rev-parse', '--show-toplevel']).trim();
    if (realpathSync(top) !== realpathSync(checkout) || repoRoot(checkout) !== root) throw new Error(`${checkout} exists and is not this repository's worktree`);
    git(checkout, ['checkout', '-q', '--detach', '--force', commit]);
  } else {
    ensureExclude(root);
    git(task.repo, ['worktree', 'add', '-q', '--detach', checkout, commit]);
  }
  const dir = caseDirOf(task.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const fork = forkPoint(task.repo, task.base, commit) ?? task.base;
  writeFileSync(join(dir, 'diff.patch'), git(task.repo, ['diff', fork, commit]));
  let rounds: ReturnType<typeof readThread> = [];
  try {
    rounds = readThread(task.repo, task.branch).filter((r) => !round || r.n <= round);
  } catch {
    /* no thread */
  }
  writeFileSync(join(dir, 'thread.md'), rounds.length ? rounds.map((r) =>
    `# Round ${r.n}: ${r.agent} (${r.role})${r.verdict ? `, verdict ${r.verdict}` : ''}${r.repliesTo ? `, replying to round ${r.repliesTo}` : ''}\n` +
    `commit ${r.commit}, written ${r.written}\n\n${r.body.trim()}\n`).join('\n') : 'No review thread: this task was not reviewed through the bridge, or has not been yet.\n');
  const journal = git(task.repo, ['diff', '--name-only', '--diff-filter=AMR', fork, commit, '--', 'docs/journal'])
    .split('\n').filter((f) => f.endsWith('.md') && !f.endsWith('/README.md'));
  const ini = q.initiative(db, task.initiative_id)!;
  const qs = all<{ id: number; text: string; status: string; answer: string | null; kind: string | null }>(db,
    'SELECT id, text, status, answer, kind FROM questions WHERE task_id = ? ORDER BY id', task.id);
  const reports = all<{ id: number; outcome: string; text: string }>(db, 'SELECT id, outcome, text FROM reports WHERE task_id = ? ORDER BY id', task.id);
  const lines = [
    `# Task ${task.id}: ${task.title || task.branch}`,
    '',
    `Initiative ${ini.name}${ini.goal ? `: ${ini.goal}` : ''}`,
    unstarted
      ? `Branch ${task.branch} does not exist yet: the task has not started, so nothing has changed. The checkout is its base, ${task.base || 'HEAD'}, at commit ${commit}: the code the task will change.`
      : `Branch ${task.branch}, base ${task.base}. ${round ? `Converged at round ${round}, commit ${commit}.` : `At commit ${commit}: no review converged at it.`}`,
    `The change is checked out at ${checkout}.`,
    '',
    '## The brief',
    '',
    task.brief.trim() || '(no brief)',
    '',
    "## The developer's questions and answers on this task",
    '',
    ...(qs.length
      ? qs.map((x) => `Q${x.id}${x.kind ? ` (${x.kind})` : ''}: ${x.text}\nAnswer: ${x.status === 'answered' ? (x.answer ?? '(answered in the terminal)') : '(not answered yet)'}\n`)
      : ['None: the developer was not asked anything on this task.', '']),
    ...(reports.length ? ['## Reports', '', ...reports.flatMap((r) => [`R${r.id} (${r.outcome}):`, r.text.trim(), ''])] : []),
    '## What the developer already knows',
    '',
    ...knowsLines(knowsOf(db, task, round)).map((l) => `- ${l}`),
    '',
    ...(isDocsTask(db, task)
      ? ['## Readers and checks (a docs task)', '', 'What Callboard holds about it, as callboard docs show tells the developer (so "you" there is the developer): its readers, the repositories it describes and their pinned revisions, its checks and the developer\'s decisions on them, the skills each role used, and the developer\'s reads. The reader trials are in the editor\'s rounds, in thread.md.', '', '```', ...docsShow(db, task, true), '```', '']
      : []),
    '## Journal entries the branch changes',
    '',
    ...(journal.length ? journal.map((f) => `- ${join(checkout, f)}`) : ['None.']),
    '',
  ];
  writeFileSync(join(dir, 'case.md'), lines.join('\n'));
  return { caseDir: dir, checkout };
}

function caseCtx(db: DB, task: TaskRow, commit: string, round: number, caseDir: string, checkout: string): CaseBase {
  const ini = q.initiative(db, task.initiative_id)!;
  const parts = q.participantsOf(db, task.id);
  let r: ReturnType<typeof readThread>[number] | undefined;
  try {
    r = readThread(task.repo, task.branch).find((x) => x.n === round);
  } catch {
    r = undefined;
  }
  return {
    taskId: task.id, title: task.title, initiative: ini.name, goal: ini.goal, branch: task.branch, base: task.base,
    round, commit, author: authorOf(db, task.id)?.agent_name ?? 'the author',
    reviewer: r?.agent ?? parts.find((x) => x.role === 'reviewer')?.agent_name ?? 'the reviewer',
    checkout, caseDir,
  };
}

/**
 * The advisor's first prompt, for launchParticipant: its notes, and the
 * briefing it starts for, or the item whose questions it answers.
 */
export function advisorLaunchText(db: DB, p: ParticipantRow): string {
  const client = advisorClient(db, p)!;
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  const task = b ? q.task(db, b.task_id) : undefined;
  let k: CaseCtx | null = null;
  let conversation: { item: string; caseOf: CaseBase | null } | null = null;
  if (b && task && b.case_dir && b.checkout) {
    k = {
      ...caseCtx(db, task, b.commit_sha, b.round, b.case_dir, b.checkout), draft: draftPath(b.case_dir), forDocs: forDocsPath(b.case_dir),
      kind: briefingKind(db, task), depth: depthDefault(db, task).depth,
    };
  } else {
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
    const st = s?.task_id ? q.task(db, s.task_id) : undefined;
    if (s && s.item !== 'none') {
      conversation = { item: s.item, caseOf: st && s.case_dir && s.checkout && s.commit_sha ? caseCtx(db, st, s.commit_sha, s.round ?? 0, s.case_dir, s.checkout) : null };
    }
  }
  mkdirSync(advisorHome(client), { recursive: true });
  return advisorBriefing({ client, agentName: p.agent_name, worktree: p.worktree, memory: notesOf(db, client), case: k, conversation, lane: laneOn(db, client) });
}

/**
 * Where the advisor drafts a briefing: in its case, which its launch may
 * write (advisorDirs) and close removes, so the draft goes with the
 * briefing.
 */
export function draftPath(caseDir: string): string {
  return join(caseDir, 'briefing.md');
}

/** Where the advisor writes its "for the docs" note, beside the draft. */
export function forDocsPath(caseDir: string): string {
  return join(caseDir, 'for-docs.md');
}

/** The directories outside its checkout an advisor's launch reads and writes: the case of the task it starts for, where it drafts. */
export function advisorDirs(db: DB, p: ParticipantRow): string[] {
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  if (b?.case_dir) return [b.case_dir];
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  return s?.case_dir ? [s.case_dir] : [];
}

/** The working directory a launch of the advisor trusts as its repository root. */
export function advisorRoot(p: ParticipantRow): string {
  try {
    return repoRoot(p.worktree);
  } catch {
    return p.worktree;
  }
}

// ---------------------------------------------------------------- handoffs

/** The handoff kinds between the advisor and an author, and to the advisor for the developer, which no turn of the review supersedes. */
export const ADVISOR_KINDS = new Set(['advisor-question', 'advisor-answer', 'advisor-consult', 'advisor-check', 'advisor-memory-refused']);

type QuestionState = AdvisorQuestionRow & { bstatus: string | null; cstatus: string | null; kstatus: string | null; holder: string | null };

/** Whether the advisor still waits for an answer to its question: its briefing, the developer's question, or the check is in progress. */
/** Whether the session that asked still waits for the answer: its work is in progress, and still its (not freed for other work, src/advisor.ts freeAdvisor). */
const stillWanted = (x: { asked_by: string; bstatus: string | null; cstatus: string | null; kstatus: string | null; holder: string | null }) =>
  (x.bstatus === 'briefing' || x.cstatus === 'waiting' || x.kstatus === 'waiting') && x.holder === x.asked_by;

const askedFor = (x: AdvisorQuestionRow): AskedFor =>
  x.consult_id ? { consult: x.consult_id } : x.check_id ? { check: x.check_id } : { section: (x.section ?? 'open') as SectionKey };

const QUESTION_STATE = `SELECT a.*, b.status AS bstatus, x.status AS cstatus, k.status AS kstatus, COALESCE(b.advisor, x.advisor, k.advisor) AS holder FROM advisor_questions a
  LEFT JOIN briefings b ON b.id = a.briefing_id LEFT JOIN advisor_consults x ON x.id = a.consult_id LEFT JOIN advisor_checks k ON k.id = a.check_id`;

/**
 * Each question the advisor asked goes to the task's author (a solo task's
 * worker), and each answer back to the advisor that asked, as handoffs of
 * the task, delivered like any other. Once the advisor no longer waits for
 * them (the briefing, the developer's question, or the check is over), those
 * still pending are cancelled.
 */
export function ensureAdvisorHandoffs(c: Ctx, task: TaskRow, rounds: number): void {
  const db = c.db;
  const author = authorOf(db, task.id);
  for (const x of all<QuestionState>(db, `${QUESTION_STATE} WHERE a.task_id = ? ORDER BY a.id`, task.id)) {
    if (!stillWanted(x)) continue;
    const advisor = q.participant(db, x.asked_by);
    if (author && !x.answered_at) {
      createHandoff(db, task, `advisor-question:A${x.id}`, 'advisor-question', author, rounds,
        (id) => advisorQuestionPrompt({ id, qid: x.id, taskId: task.id, advisor: advisor?.agent_name ?? 'the advisor', for: askedFor(x), question: x.text }));
    }
    if (advisor && x.answered_at && x.answer !== null) {
      createHandoff(db, task, `advisor-answer:A${x.id}`, 'advisor-answer', advisor, rounds,
        (id) => advisorAnswerPrompt({
          id, qid: x.id, taskId: task.id, author: x.answered_by === 'developer' ? 'The developer' : author?.agent_name ?? 'the author', question: x.text, answer: x.answer!, for: askedFor(x),
        }));
    }
  }
  const stale = all<HandoffRow>(db, `SELECT h.* FROM handoffs h WHERE h.task_id = ? AND h.status = 'pending' AND h.kind IN ('advisor-question', 'advisor-answer')`, task.id)
    .filter((h) => {
      const qid = Number(/:A(\d+)$/.exec(h.trigger_key)?.[1]);
      const x = one<QuestionState>(db, `${QUESTION_STATE} WHERE a.id = ?`, qid);
      return !x || !stillWanted(x) || (h.kind === 'advisor-question' && !!x.answered_at);
    });
  for (const h of stale) {
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", 'superseded: the advisor no longer waits for it', h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled; the advisor no longer waits for it`, { task: task.id });
  }
}

function createHandoff(db: DB, task: TaskRow, key: string, kind: string, to: ParticipantRow, rounds: number, compose: (id: number) => string): void {
  if (one(db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key)) return;
  tx(db, () => {
    const r = run(db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, '', 'pending', ?)`, task.id, key, kind, to.id, task.branch, rounds, now());
    run(db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', compose(r.lastId), r.lastId);
    logEvent(db, 'handoff-created', `H${r.lastId} ${kind} to ${to.agent_name} (${key})`, { task: task.id, participant: to.id });
  });
}

// ---------------------------------------------------------------- signals

/** The briefing the advisor is writing for this task, or an error saying why it sends nothing for it. */
function inProgressFor(db: DB, p: ParticipantRow | undefined, taskId: string, what: string): { b: BriefingRow; client: string } {
  const client = advisorClient(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a client's advisor; ${p ? p.id : 'this session'} is not one`);
  if (clientOfTask(db, taskId) !== client) throw new Error(`${what} for ${taskId}: the advisor for ${client} briefs only its own client's tasks`);
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'briefing' ORDER BY id DESC LIMIT 1", taskId);
  if (!b || b.advisor !== p.id) throw new Error(`${what} for ${taskId}: no briefing on it is in progress`);
  return { b, client };
}

/** The developer's question or the check an advisor asks the author for: waiting, given to this advisor, and about this task. */
function conversationFor(db: DB, p: ParticipantRow | undefined, taskId: string, ref: { consult?: string; check?: string }, what: string): { consult: number | null; check: number | null } {
  const client = advisorClient(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a client's advisor; ${p ? p.id : 'this session'} is not one`);
  if (clientOfTask(db, taskId) !== client) throw new Error(`${what} for ${taskId}: the advisor for ${client} answers only about its own client's tasks`);
  const consult = ref.consult ? Number(/^C?(\d+)$/i.exec(ref.consult)?.[1]) || -1 : null;
  const check = ref.check ? Number(/^K?(\d+)$/i.exec(ref.check)?.[1]) || -1 : null;
  const row = consult !== null
    ? one<{ id: number; status: string; advisor: string | null; task_id: string | null }>(db, 'SELECT id, status, advisor, task_id FROM advisor_consults WHERE id = ?', consult)
    : one<{ id: number; status: string; advisor: string | null; task_id: string | null }>(db, 'SELECT id, status, advisor, task_id FROM advisor_checks WHERE id = ?', check!);
  const name = consult !== null ? `C${consult}` : `K${check}`;
  if (!row || row.status !== 'waiting' || row.advisor !== p.id) throw new Error(`${what}: ${name} is not waiting for you`);
  if (row.task_id !== taskId) throw new Error(`${what}: ${name} is not about task ${taskId}`);
  return { consult, check };
}

export function ingestAdvisorAsk(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const text = String(d['text'] ?? '').trim();
  if (!text || text.length > QUESTION_LIMIT) throw new Error(`advisor ask: the question is empty or longer than ${QUESTION_LIMIT} characters`);
  if (d['consult'] || d['check']) {
    const conv = conversationFor(c.db, p, taskId, { consult: d['consult'] ? String(d['consult']) : undefined, check: d['check'] ? String(d['check']) : undefined }, 'advisor ask');
    if (!authorOf(c.db, taskId)) throw new Error(`advisor ask: ${taskId} has nobody who worked on it to ask`);
    const r = run(c.db, 'INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at, consult_id, check_id) VALUES (NULL, ?, NULL, ?, ?, ?, ?, ?)',
      taskId, text, p!.id, String(d['at'] ?? now()), conv.consult, conv.check);
    logEvent(c.db, 'advisor-asked', `A${r.lastId} for ${conv.consult ? `the developer's question C${conv.consult}` : `the check K${conv.check}`}`, { task: taskId, participant: p!.id });
    return;
  }
  const { b } = inProgressFor(c.db, p, taskId, 'advisor ask');
  const section = String(d['section'] ?? '');
  const kind = briefingKind(c.db, q.task(c.db, taskId)!);
  if (!sectionOf(section, kind)) throw new Error(`advisor ask: --section is one of ${sectionsFor(kind).map((s) => s.key).join(', ')}, not "${section}"`);
  if (!q.participantsOf(c.db, taskId).some((x) => x.role === 'author')) throw new Error(`advisor ask: ${taskId} has no author to ask`);
  const r = run(c.db, 'INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (?, ?, ?, ?, ?, ?)',
    b.id, taskId, section, text, p!.id, String(d['at'] ?? now()));
  logEvent(c.db, 'advisor-asked', `A${r.lastId} for the briefing's ${section} section`, { task: taskId, participant: p!.id });
}

export function ingestAdvisorAnswer(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const pid = d['participant'] ? String(d['participant']) : null;
  const p = pid ? q.participant(c.db, pid) : undefined;
  if (pid && (!p || p.task_id !== taskId || (p.role !== 'author' && p.role !== 'worker'))) throw new Error(`advisor answer for ${taskId}: only its author answers the advisor's questions`);
  const qid = Number(/^A?(\d+)$/.exec(String(d['question'] ?? ''))?.[1]);
  const x = one<AdvisorQuestionRow>(c.db, 'SELECT * FROM advisor_questions WHERE id = ? AND task_id = ?', qid || -1, taskId);
  if (!x) throw new Error(`advisor answer: ${taskId} has no advisor question ${String(d['question'] ?? '')}`);
  if (x.answered_at) throw new Error(`advisor answer: A${x.id} was answered at ${x.answered_at}`);
  const text = String(d['text'] ?? '').trim();
  if (!text || text.length > ANSWER_LIMIT) throw new Error(`advisor answer: the answer is empty or longer than ${ANSWER_LIMIT / 1024} KiB`);
  run(c.db, 'UPDATE advisor_questions SET answer = ?, answered_by = ?, answered_at = ? WHERE id = ?', text, p ? p.id : 'developer', String(d['at'] ?? now()), x.id);
  logEvent(c.db, 'advisor-answered', `A${x.id} answered by ${p ? p.agent_name : 'the developer'}`, { task: taskId, participant: p?.id ?? null });
}

/** The advisor's answer to the developer's question. */
export function ingestReply(c: Ctx, d: Record<string, unknown>): void {
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  if (!p || !advisorClient(c.db, p)) throw new Error("advisor reply comes only from a client's advisor");
  const id = Number(/^C?(\d+)$/i.exec(String(d['consult'] ?? ''))?.[1]) || -1;
  const x = one<ConsultRow>(c.db, 'SELECT * FROM advisor_consults WHERE id = ?', id);
  if (!x || x.status !== 'waiting' || x.advisor !== p.id) throw new Error(`advisor reply: C${id} is not waiting for your answer`);
  const text = String(d['text'] ?? '').trim();
  if (!text || Buffer.byteLength(text) > ANSWER_LIMIT) throw new Error(`advisor reply: the answer is empty or larger than ${ANSWER_LIMIT / 1024} KiB`);
  run(c.db, "UPDATE advisor_consults SET status = 'answered', answer = ?, answered_at = ?, reason = NULL WHERE id = ?", text, String(d['at'] ?? now()), x.id);
  logEvent(c.db, 'advisor-replied', `C${x.id} on ${x.item} answered by ${p.agent_name}`, { task: x.task_id, participant: p.id });
  c.out(`${x.item}: the advisor answered your question C${x.id}`);
}

/**
 * The advisor's check of the developer's edited body. With nothing found,
 * the developer's approval goes to the author at once, as they sent it;
 * with findings, the question stays open for them.
 */
export function ingestChecked(c: Ctx, d: Record<string, unknown>): void {
  const db = c.db;
  const p = q.participant(db, String(d['participant'] ?? ''));
  if (!p || !advisorClient(db, p)) throw new Error("advisor checked comes only from a client's advisor");
  const id = Number(/^K?(\d+)$/i.exec(String(d['check'] ?? ''))?.[1]) || -1;
  const k = one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', id);
  if (!k || k.status !== 'waiting' || k.advisor !== p.id) throw new Error(`advisor checked: K${id} is not waiting for you`);
  const at = String(d['at'] ?? now());
  if (d['none'] === true) {
    run(db, "UPDATE advisor_checks SET status = 'clean', count = 0, done_at = ?, reason = NULL WHERE id = ?", at, k.id);
    logEvent(db, 'advisor-checked', `K${k.id} on Q${k.question_id}: nothing found`, { task: k.task_id, participant: p.id });
    const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', k.question_id);
    const version = one<{ text: string }>(db, 'SELECT text FROM documents WHERE question_id = ? AND version = ?', k.question_id, k.version);
    if (qn && qn.status === 'open' && version) {
      answerWithDocument(db, qn, { approve: true, comment: k.comment, body: version.text }, `after the advisor's check K${k.id} found nothing`);
      run(db, "UPDATE advisor_checks SET decision = 'sent', decided_at = ? WHERE id = ?", now(), k.id);
      c.out(`Q${k.question_id}: the advisor's check found nothing; your approval goes to the author`);
    }
    return;
  }
  const text = String(d['text'] ?? '').trim();
  const parsed = parseFindings(text);
  if (parsed.problems.length || Buffer.byteLength(text) > ANSWER_LIMIT) {
    throw new Error(`advisor checked: ${parsed.problems[0] ?? `the findings are larger than ${ANSWER_LIMIT / 1024} KiB`}`);
  }
  run(db, "UPDATE advisor_checks SET status = 'findings', findings = ?, count = ?, done_at = ?, reason = NULL WHERE id = ?", text, parsed.findings.length, at, k.id);
  logEvent(db, 'advisor-checked', `K${k.id} on Q${k.question_id}: ${plural(parsed.findings.length, 'finding')}`, { task: k.task_id, participant: p.id });
  c.out(`Q${k.question_id}: the advisor's check found ${plural(parsed.findings.length, 'thing')} to look at before your approval goes`);
}

export function ingestBriefing(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const { b } = inProgressFor(c.db, p, taskId, 'briefing submit');
  const text = String(d['text'] ?? '').trim();
  if (!text || Buffer.byteLength(text) > BRIEFING_LIMIT) throw new Error(`briefing submit: the briefing is empty or larger than ${BRIEFING_LIMIT / 1024} KiB`);
  const kind = briefingKind(c.db, q.task(c.db, taskId)!);
  const missing = missingSections(text, kind);
  if (missing.length) throw new Error(`briefing submit: the briefing has no ## heading for ${missing.join(', ')}`);
  const depth = String(d['depth'] ?? '');
  if (!isDepth(depth)) throw new Error(`briefing submit: --depth is short, normal, or deep, not "${depth}"`);
  const docs = forDocsOf(d);
  const launch = q.latestLaunch(c.db, p!.id);
  setBriefing(c.db, b, 'written', null, {
    text, depth, docs_note: docs.note, docs_none: docs.none, written_at: String(d['at'] ?? now()), launch_id: launch?.id ?? b.launch_id,
  });
  c.out(`${taskId}: the advisor wrote its briefing (callboard briefing show ${taskId})`);
}

/** The "for the docs" half of briefing submit: a note to propose at close, or why there is none. Exactly one. */
export function forDocsOf(d: Record<string, unknown>): { note: string | null; none: string | null } {
  const note = typeof d['docs'] === 'string' ? d['docs'].trim() : '';
  const none = typeof d['no_docs'] === 'string' ? d['no_docs'].replace(/\s+/g, ' ').trim() : '';
  if (!!note === !!none) throw new Error('briefing submit: hand over what is worth keeping for the docs with --docs <file>, or say why nothing is with --no-docs "<why>"; one of them');
  if (none) {
    if (none.length > 500) throw new Error('briefing submit: --no-docs says why in one line of at most 500 characters');
    return { note: null, none };
  }
  if (Buffer.byteLength(note) > DOCS_NOTE_LIMIT) throw new Error(`briefing submit: the note for the docs is larger than ${DOCS_NOTE_LIMIT / 1024} KiB; it is a brief, not the docs`);
  const parsed = parseDocsNote(note);
  if (parsed.problems.length) throw new Error(`briefing submit: the note for the docs: ${parsed.problems.join('; ')}`);
  return { note, none: null };
}

/**
 * Another advisor session's change to a note since this session started:
 * the session decided on what it read then, so its change is refused, and
 * the reason says what the note says now. Null when there is none.
 */
/**
 * Another session's change to a note since this session started, which a
 * change from this session would overwrite unread. over is the change the
 * session says it read (the number a refusal names): only changes after it,
 * or after the session's own latest change to the note, conflict, so a
 * session that read the note again may change it, and a change that came
 * in between is still refused.
 */
export function memoryConflict(db: DB, p: ParticipantRow, noteId: number, over: number | null = null): string | null {
  const launch = q.latestLaunch(db, p.id);
  const since = launch?.started_at ?? launch?.requested_at;
  if (!launch || !since) return null;
  // What this session has seen of the note: the change it says it read, or its own latest change to it, which it made knowing the note.
  const own = one<{ id: number | null }>(db, 'SELECT MAX(id) AS id FROM advisor_memory_log WHERE note_id = ? AND launch_id = ?', noteId, launch.id)?.id ?? 0;
  const other = one<{ id: number; prompted_by: string; at: string; launch_id: number | null; after: string | null }>(db,
    'SELECT id, prompted_by, at, launch_id, after FROM advisor_memory_log WHERE note_id = ? AND at >= ? AND (launch_id IS NULL OR launch_id != ?) AND id > ? ORDER BY id DESC LIMIT 1',
    noteId, since, launch.id, Math.max(over ?? 0, own));
  if (!other) return null;
  return `N${noteId} was changed by another advisor session at ${other.at} (change ${other.id}, because: ${other.prompted_by}), after ${over ? `change ${over}, which you read` : 'yours started'}; it now reads: ${(other.after ?? '(removed)').replace(/\.$/, '')}. ` +
    // In a lane, advisor memory is refused; the note's text above is what the session decides on.
    `${laneOn(db, advisorClient(db, p) ?? '') ? 'Decide again on what it now reads' : 'Read your notes again (callboard advisor memory) and decide again'}; to make your change over it, run the same command with --over ${other.id}`;
}

/** What an advisor session's memory change is logged with: the item its session serves, and the briefing it wrote. */
function workOf(db: DB, p: ParticipantRow, launchId: number | null): { item: string | null; briefing: number | null } {
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const b = launchId ? one<{ id: number }>(db, 'SELECT id FROM briefings WHERE launch_id = ? ORDER BY id DESC LIMIT 1', launchId) : undefined;
  return { item: s && s.item !== 'none' && (s.launch_id === null || s.launch_id === launchId) ? s.item : null, briefing: b?.id ?? null };
}

export function ingestMemory(c: Ctx, d: Record<string, unknown>): void {
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const client = advisorClient(c.db, p);
  if (!p || !client) throw new Error("advisor remember and forget come only from a client's advisor");
  const action = String(d['action'] ?? '');
  const because = String(d['because'] ?? '').trim();
  if (!because) throw new Error('advisor memory: --because says what prompted the change');
  const taskId = d['task'] ? String(d['task']) : null;
  if (taskId && clientOfTask(c.db, taskId) !== client) throw new Error(`advisor memory: ${taskId} is not a task of client ${client}`);
  const at = String(d['at'] ?? now());
  const latest = q.latestLaunch(c.db, p.id);
  const launch = latest?.id ?? null;
  const replaces = d['replaces'] ? Number(/^N?(\d+)$/.exec(String(d['replaces']))?.[1]) : null;
  const old = replaces ? one<NoteRow>(c.db, 'SELECT * FROM advisor_notes WHERE id = ? AND client = ? AND removed_at IS NULL', replaces, client) : undefined;
  if (replaces && !old) throw new Error(`advisor memory: client ${client} has no note N${String(d['replaces']).replace(/^N/, '')}`);
  // Sessions share the memory: a change to a note another one changed since this one started is refused, never applied over it.
  const over = d['over'] === null || d['over'] === undefined ? null : Number(d['over']);
  const conflict = old ? memoryConflict(c.db, p, old.id, Number.isInteger(over) ? over : null) : null;
  if (conflict) {
    // Outside a lane the command refused it already, so the session heard; a laned session's command could not check, so it hears it here.
    if (!laneOn(c.db, client)) throw new Error(`advisor memory: ${conflict}`);
    // Made by a session the slot's latest launch replaced: nobody is left to hear it (dropStaleRefusals).
    if (!latest || !LIVE.includes(latest.status) || (latest.requested_at && latest.requested_at > at)) {
      logEvent(c.db, 'advisor-memory-refused', `${p.agent_name}'s change to N${old!.id} refused (another session changed it), and the session that made it has ended`, { task: taskId, participant: p.id });
      return;
    }
    const slotTask = q.task(c.db, p.task_id)!;
    createHandoff(c.db, slotTask, `advisor-memory-refused:N${old!.id}@${String(d['at'] ?? '')}#L${launch ?? 0}`, 'advisor-memory-refused', p, 0, (id) => memoryRefusedPrompt({ id, refusal: conflict }));
    logEvent(c.db, 'advisor-memory-refused', `${p.agent_name}'s change to N${old!.id} refused: another session changed it; the refusal goes back to the session`, { task: taskId, participant: p.id });
    return;
  }
  const work = workOf(c.db, p, launch);
  const log = (noteId: number, act: string, before: string | null, after: string | null) =>
    run(c.db, 'INSERT INTO advisor_memory_log (client, note_id, action, before, after, prompted_by, task_id, launch_id, at, item, briefing_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      client, noteId, act, before, after, because, taskId, launch, at, work.item, work.briefing);
  const show = (n: { kind: string; topic: string; text: string }) => `${n.kind} [${n.topic}] ${n.text}`;
  if (action === 'forget') {
    if (!old) throw new Error('advisor forget names the note to remove');
    tx(c.db, () => {
      run(c.db, 'UPDATE advisor_notes SET removed_at = ?, updated_at = ? WHERE id = ?', at, at, old.id);
      log(old.id, 'remove', show(old), null);
    });
    logEvent(c.db, 'advisor-memory', `N${old.id} removed: ${because}`, { task: taskId, participant: p.id });
    return;
  }
  if (action !== 'remember') throw new Error(`unknown advisor memory action "${action}"`);
  const kind = String(d['note_kind'] ?? '');
  if (!isMemoryKind(kind)) throw new Error(`advisor remember: --kind is one of ${MEMORY_KINDS.join(', ')}, not "${kind}"`);
  const topic = String(d['topic'] ?? '').trim();
  const text = String(d['text'] ?? '').trim();
  if (!topic || topic.length > TOPIC_LIMIT || topic.includes('\n')) throw new Error(`advisor remember: --topic is one line of at most ${TOPIC_LIMIT} characters`);
  if (!text || text.length > NOTE_LIMIT) throw new Error(`advisor remember: a note is at most ${NOTE_LIMIT} characters: one distilled fact, not a change's details`);
  const after = show({ kind, topic, text });
  if (old) {
    tx(c.db, () => {
      run(c.db, 'UPDATE advisor_notes SET kind = ?, topic = ?, text = ?, updated_at = ? WHERE id = ?', kind, topic, text, at, old.id);
      log(old.id, 'change', show(old), after);
    });
    logEvent(c.db, 'advisor-memory', `N${old.id} changed: ${because}`, { task: taskId, participant: p.id });
    return;
  }
  tx(c.db, () => {
    const r = run(c.db, 'INSERT INTO advisor_notes (client, kind, topic, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', client, kind, topic, text, at, at);
    log(r.lastId, 'add', null, after);
  });
  logEvent(c.db, 'advisor-memory', `note added (${kind} [${topic}]): ${because}`, { task: taskId, participant: p.id });
}

/** Whether a participant may send this advisor signal at all: the CLI's first check, which ingest repeats. */
export function advisorSignalProblem(db: DB, participant: string | undefined, taskId: string | null): string | null {
  if (!participant) return null;
  const p = q.participant(db, participant);
  const client = advisorClient(db, p);
  if (!client) return "only a client's advisor sends this; it is not yours to run";
  if (taskId && clientOfTask(db, taskId) !== client) return `you advise client ${client}; ${taskId} is not one of its tasks`;
  return null;
}

// ---------------------------------------------------------------- memory

export function notesOf(db: DB, client: string): Note[] {
  return all<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client)
    .map((n) => ({ id: n.id, kind: n.kind as MemoryKind, topic: n.topic, text: n.text }));
}

interface LogRow {
  id: number; note_id: number; action: string; before: string | null; after: string | null; prompted_by: string;
  task_id: string | null; at: string; item: string | null; briefing_id: number | null;
}

/** What the session that made a change was doing, in words: the briefing it wrote, or the item it answered about. */
function duringText(r: LogRow): string | null {
  if (r.briefing_id) return `writing briefing B${r.briefing_id}${r.task_id ? ` on ${r.task_id}` : ''}`;
  if (!r.item) return null;
  const item = parseItem(r.item);
  return r.item.startsWith('briefing:') ? `the briefing on ${r.item.slice('briefing:'.length)}` : `answering your questions about ${item ? itemWords(item) : r.item}`;
}

export function memoryText(db: DB, client: string, log: boolean): string {
  const out = [`What the advisor for ${client} remembers (it changes this itself; tell it what is wrong by talking to it):`, '', renderMemory(notesOf(db, client))];
  if (log) {
    const rows = all<LogRow>(db, 'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id', client);
    out.push('', `Changes (${rows.length}):`);
    for (const r of rows) {
      out.push(`${r.at.slice(0, 16).replace('T', ' ')}  N${r.note_id} ${r.action}${r.task_id ? ` (${r.task_id})` : ''}: ${r.after ?? r.before}`);
      if (r.action === 'change') out.push(`    was: ${r.before}`);
      out.push(`    because: ${r.prompted_by}`);
      const during = duringText(r);
      if (during) out.push(`    during: ${during}`);
    }
    if (!rows.length) out.push('None yet.');
  }
  return out.join('\n');
}

/** The memory and its log, for the console's memory view: newest change first. */
export function memoryView(db: DB, client: string): {
  client: string; notes: { id: number; kind: MemoryKind; heading: string; topic: string; text: string; updated: string }[];
  log: { id: number; note: number; action: string; before: string | null; after: string | null; because: string; task: string | null; during: string | null; at: string }[];
} {
  const notes = all<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client);
  return {
    client,
    notes: MEMORY_KINDS.flatMap((k) => notes.filter((n) => n.kind === k).map((n) => ({ id: n.id, kind: k, heading: MEMORY_KIND_HEADING[k], topic: n.topic, text: n.text, updated: n.updated_at }))),
    log: all<LogRow>(db, 'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id DESC', client).map((r) => ({
      id: r.id, note: r.note_id, action: r.action, before: r.before, after: r.after, because: r.prompted_by, task: r.task_id, during: duringText(r), at: r.at,
    })),
  };
}

// ---------------------------------------------------------------- views and the developer's commands

/** How a briefing stands, in one line, for status and attention. */
export function briefingLine(db: DB, b: BriefingRow): string {
  const n = questionsOf(db, b.id).length;
  const asked = n ? `; it asked the author ${plural(n, 'question')}` : '';
  switch (b.status) {
    case 'written': return `briefing ready${asked}${b.read_at ? `; you read it ${ago(b.read_at)}` : ''}: callboard briefing show ${b.task_id}`;
    case 'briefing': return `the advisor is writing your briefing (since ${ago(b.started_at)}${asked})${b.reason ? `; ${b.reason}` : ''}. To go on without it: callboard briefing skip ${b.task_id}`;
    case 'queued': return `your briefing is due${b.reason ? `, and waits for ${b.reason.replace(/^waiting for /, '')}` : '; the advisor starts it next'}. To go on without it: callboard briefing skip ${b.task_id}`;
    case 'off': return 'no briefing: the advisor is off for this work';
    default: return `no briefing: ${b.reason ?? 'it failed'}`;
  }
}

/** The briefing as the developer reads it. Each read is counted, and the first recorded. */
export function showBriefing(db: DB, taskId: string, opts: { developer: boolean; id?: number }): string {
  const task = q.task(db, taskId);
  if (!task) throw new Error(`no task ${taskId}`);
  // The console names the briefing it shows: a newer one may have come since its board was read.
  const b = opts.id === undefined ? latestBriefing(db, taskId) : one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ? AND task_id = ?', opts.id, taskId);
  if (!b && opts.id !== undefined) throw new Error(`${taskId} has no briefing B${opts.id}`);
  if (!b) throw new Error(`${taskId} has no briefing: the advisor briefs a pair task once its review converges`);
  if (b.deleted_at) throw new Error(`${taskId}'s briefing was deleted when the task closed`);
  if (b.status !== 'written' || !b.text) return `${taskId}: ${briefingLine(db, b)}`;
  if (opts.developer) {
    const at = now();
    run(db, 'UPDATE briefings SET reads = reads + 1, read_at = COALESCE(read_at, ?), last_read_at = ? WHERE id = ?', at, at, b.id);
    if (!b.read_at) logEvent(db, 'briefing-read', `briefing B${b.id} read by the developer`, { task: taskId });
  }
  const qs = questionsOf(db, b.id);
  const p = b.advisor ? q.participant(db, b.advisor) : undefined;
  const bySection = bySectionOf(qs.map((x) => x.section), briefingKind(db, task));
  return [
    `Briefing on ${taskLabel(task)}${titleBeyond(task) ? ` ("${titleBeyond(task)}")` : ''}, round ${b.round} (commit ${b.commit_sha.slice(0, 10)}), written ${ago(b.written_at)} by ${p?.agent_name ?? 'the advisor'}.`,
    ...(b.depth ? [`Depth: ${depthLine(db, task, b.depth)}. For more: callboard advisor consult briefing:${taskId} "<question>"`] : []),
    `It asked the author ${plural(qs.length, 'question')}${bySection.length ? ` (${bySection.map(([t, n]) => `${t}: ${n}`).join('; ')})` : ''}.`,
    ...(b.docs_note || b.docs_none ? [forDocsLine(b)] : []),
    '',
    b.text,
  ].join('\n');
}

/** The briefing's depth, against the developer's default: "short (your default is normal), chosen by the advisor from what you already know of this change". */
export function depthLine(db: DB, task: TaskRow, depth: Depth): string {
  const d = depthDefault(db, task);
  return `${depth}${depth === d.depth ? ', your default,' : ` (your default is ${d.depth}),`} chosen by the advisor from what you already know of this change`;
}

/** What becomes of the briefing's "for the docs" note when the task closes, in one line. */
export function forDocsLine(b: BriefingRow): string {
  if (b.docs_idea) return `For the docs: proposed as idea ${ideaId(b.docs_idea)} when the task closed.`;
  if (b.docs_dropped) return `For the docs: not proposed; ${b.docs_dropped}.`;
  if (b.docs_note) return `For the docs: when the task closes, the advisor's note is proposed to you as an idea labeled ${DOCS_LABEL}: "${parseDocsNote(b.docs_note).title}".`;
  return `For the docs: nothing; ${b.docs_none}.`;
}

/** The developer goes on without the briefing: the PR-body prompt says so and goes out. */
export function skipBriefing(db: DB, taskId: string): string {
  const b = latestBriefing(db, taskId);
  if (!b || !['queued', 'briefing'].includes(b.status)) throw new Error(`${taskId} has no briefing waiting to be written`);
  setBriefing(db, b, 'failed', 'the developer went on without it');
  return `${taskId}: the PR-body prompt goes out without a briefing on the next pass`;
}

export function statusLines(c: Ctx, client: string): string[] {
  const db = c.db;
  const s = advisorSettings(db, client);
  const off = valueOf(prefsFor(db, { client }), 'advisor') === 'off';
  const max = maxSessions(db, client);
  const out = [`Advisor for client ${client}: ${s.harness}-advisor on ${s.harness}${s.model ? ` (model ${s.model})` : ''}, up to ${plural(max, 'session')} at once` +
    `${off ? '; turned off for this client (callboard pref set --client ' + client + ' advisor on)' : ''}`];
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) out.push(`  cannot start: ${prof.problem}`);
  const slots = advisorsOf(db, client);
  if (!slots.length) out.push(`  sessions: none yet; one starts when a briefing is due or you ask the advisor something, or with callboard advisor restart --client ${client}`);
  for (const p of slots) {
    const launch = q.latestLaunch(db, p.id);
    if (!launch || !LIVE.includes(launch.status)) {
      out.push(`  ${p.agent_name}: no session${launch ? ` (last: L${launch.id} ${launch.status}${launch.cause ? `, ${launch.cause}` : ''})` : ''}`);
      continue;
    }
    const st = slotState(c, p);
    const what = st.ours && st.s ? (st.s.item === 'none' ? 'started with its notes only' : `started for ${st.s.item.startsWith('briefing:') ? `the briefing on ${st.s.task_id}` : st.s.item}`) : 'started between briefings';
    const busy = busyReason(c, p);
    out.push(`  ${p.agent_name} (${p.id}): L${launch.id} ${launch.status}, ${p.state} (${launch.adapter_ref}); ${what}${busy ? `; ${busy}` : ''}; attach: ${c.adapter.attachCommand(launch.adapter_ref)}`);
  }
  const notes = notesOf(db, client).length;
  const changes = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_memory_log WHERE client = ?', client)!.n;
  out.push(`  memory: ${plural(notes, 'note')}, ${plural(changes, 'change')}, shared by every session (callboard advisor memory --client ${client} [--log])`);
  const open = all<BriefingRow>(db, `SELECT b.* FROM briefings b JOIN tasks t ON t.id = b.task_id WHERE b.client = ? AND t.closed_at IS NULL
    AND b.id = (SELECT MAX(id) FROM briefings WHERE task_id = b.task_id) ORDER BY b.id`, client);
  out.push(open.length ? '  briefings on open tasks:' : '  briefings on open tasks: none');
  for (const b of open) out.push(`    ${b.task_id} round ${b.round}: ${briefingLine(db, b)}`);
  const waiting = all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' ORDER BY id", client);
  for (const x of waiting) out.push(`  your question C${x.id} on ${x.item}: ${x.advisor ? `with ${q.participant(db, x.advisor)?.agent_name ?? x.advisor}` : x.reason ?? 'waiting for a session'}`);
  const ev = briefingEvidence(db, client);
  const consults = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_consults WHERE client = ?', client)!.n;
  if (ev.rows.length || consults) {
    out.push(`  so far: ${summaryOf(ev)}; ${plural(consults, 'question')} from you in all. Each briefing: callboard advisor briefings --client ${client}`);
  }
  return out;
}

/** One written briefing, as evidence for whether briefing every convergence is worth it. */
export interface BriefingEvidence {
  id: number;
  task: string;
  round: number;
  written: string;
  depth: Depth | null;
  /** How many times the developer read it. */
  reads: number;
  /** The developer's questions to the advisor about it, while it was the task's latest. */
  questioned: number;
  /** The advisor's questions to the author it took to write. */
  asked: number;
  /** I<n> when close proposed its note for the docs; 'dropped' when close did not; 'none' when it had nothing; 'open' while the task is open with a note; '' with neither. */
  docs: string;
}

/**
 * The client's written briefings, oldest first, with how often the
 * developer read and questioned each and how many questions to the author
 * each took; and how many convergences were not briefed, by why.
 */
export function briefingEvidence(db: DB, client: string): { rows: BriefingEvidence[]; notWritten: { why: string; n: number }[] } {
  const written = all<BriefingRow>(db, 'SELECT * FROM briefings WHERE client = ? AND written_at IS NOT NULL ORDER BY written_at, id', client);
  const rows = written.map((b): BriefingEvidence => {
    // A question about briefing:<task> is about the latest briefing on the task when it was asked.
    const next = written.find((x) => x.task_id === b.task_id && x.round > b.round)?.written_at ?? null;
    const questioned = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_consults WHERE item = ? AND asked_at >= ? AND (? IS NULL OR asked_at < ?)',
      `briefing:${b.task_id}`, b.written_at, next, next)!.n;
    return {
      id: b.id, task: b.task_id, round: b.round, written: b.written_at!, depth: b.depth, reads: b.reads, questioned, asked: questionsOf(db, b.id).length,
      docs: b.docs_idea ? ideaId(b.docs_idea) : b.docs_dropped ? 'dropped' : b.docs_none ? 'none' : b.docs_note ? 'open' : '',
    };
  });
  const notWritten = all<{ why: string; n: number }>(db, `SELECT CASE WHEN status = 'off' THEN 'the advisor was off'
      WHEN reason = 'the developer went on without it' THEN 'you went on without it' WHEN status = 'failed' THEN 'it failed' ELSE 'still coming' END AS why,
    COUNT(*) AS n FROM briefings WHERE client = ? AND written_at IS NULL GROUP BY why ORDER BY n DESC, why`, client);
  return { rows, notWritten };
}

/** The evidence in one sentence. */
function summaryOf(ev: ReturnType<typeof briefingEvidence>): string {
  const r = ev.rows;
  const read = r.filter((x) => x.reads).length;
  const questioned = r.filter((x) => x.questioned).length;
  const sum = (f: (x: BriefingEvidence) => number) => r.reduce((a, x) => a + f(x), 0);
  return [
    `${plural(r.length, 'briefing')} written${ev.notWritten.length ? ` (${ev.notWritten.map((x) => `${x.n} not: ${x.why}`).join('; ')})` : ''}`,
    `you read ${read} of them${read ? `, ${plural(sum((x) => x.reads), 'time')} in all` : ''}`,
    `questioned ${questioned}${questioned ? `, with ${plural(sum((x) => x.questioned), 'question')}` : ''}`,
    `they took ${plural(sum((x) => x.asked), 'question')} to authors`,
  ].join('; ');
}

/** callboard advisor briefings: the evidence per client, each briefing a row. */
export function evidenceText(db: DB, client: string): string {
  const ev = briefingEvidence(db, client);
  const out = [`Briefings for client ${client}: how often you read and questioned each, and how many questions to the author each took.`];
  if (!ev.rows.length && !ev.notWritten.length) return `${out[0]}\nNone yet: the advisor briefs you on each converged pair task.`;
  out.push(`${summaryOf(ev)}.`, '');
  const head = ['Task', 'Round', 'Written', 'Depth', 'Reads', 'Your questions', 'To authors', 'For the docs'];
  const cells = ev.rows.map((x) => [x.task, String(x.round), localTime(x.written), x.depth ?? '-', String(x.reads), String(x.questioned), String(x.asked),
    x.docs === 'open' ? 'at close' : x.docs || '-']);
  const width = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
  for (const row of [head, ...cells]) out.push(row.map((c, i) => c.padEnd(width[i]!)).join('  ').trimEnd());
  out.push('', `If briefings prove unneeded, turn them off for a client or an initiative: callboard pref set [--client ${client} | --initiative <id>] advisor off`);
  return out.join('\n');
}

/**
 * Ends every session of the client's advisors. Each briefing in progress
 * starts again in a fresh session in its slot; your questions and checks
 * that were with a session go back to wait for one; with no work at all,
 * the first slot starts with its notes only.
 */
/**
 * Every slot of a client is busy and work waits for one: the waiting work,
 * oldest first, why (the busy sessions, as the last pass found them), and
 * the sessions the developer may free. Null otherwise.
 */
export function advisorsFull(db: DB, client: string): { waiting: string[]; why: string; since: string; sessions: string[]; max: number } | null {
  const units = waitingUnits(db, client).filter((u) => (unitRow(u).reason ?? '').startsWith(POOL_FULL));
  if (!units.length) return null;
  const sessions = advisorsOf(db, client).filter((p) => {
    const l = q.latestLaunch(db, p.id);
    return !!l && LIVE.includes(l.status);
  }).map((p) => p.id);
  return { waiting: units.map(unitWords), why: unitRow(units[0]!).reason!.slice(POOL_FULL.length + 2), since: units[0]!.at, sessions, max: maxSessions(db, client) };
}

/**
 * callboard advisor free <session>, by its participant ID (the agent
 * names repeat across clients): the developer ends one busy advisor
 * session so that the work waiting for one starts in its slot now. What the
 * session was doing goes back to wait, for the next session that is free:
 * a briefing it was writing starts again, and your question or check goes
 * to a fresh session. A briefing it had written keeps; only its notes from
 * it may be missing.
 */
export function freeAdvisor(c: Ctx, ref: string): string {
  const db = c.db;
  const p = q.participant(db, ref);
  const client = p ? advisorClient(db, p) : null;
  if (!p || p.role !== 'advisor' || !client) throw new Error(`no advisor session ${ref}: callboard advisor status lists them`);
  const latest = q.latestLaunch(db, p.id);
  if (!latest || !LIVE.includes(latest.status)) throw new Error(`${p.agent_name} is not running; nothing to free`);
  const was: string[] = [];
  const skip = new Set<string>();
  tx(db, () => {
    for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing'", p.id)) {
      run(db, "UPDATE briefings SET status = 'queued', reason = ?, advisor = NULL, launch_id = NULL, started_at = NULL, case_dir = NULL, checkout = NULL WHERE id = ?",
        'you freed its advisor session for other work; it starts again in the next free one', b.id);
      logEvent(db, 'briefing-requeued', `briefing B${b.id}: its advisor session was freed by the developer`, { task: b.task_id });
      skip.add(`B${b.id}`);
      was.push(`writing your briefing on ${b.task_id}, which starts again in the next free session`);
    }
    for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'written' AND done_at IS NULL AND deleted_at IS NULL", p.id)) {
      run(db, 'UPDATE briefings SET done_at = ? WHERE id = ?', now(), b.id);
      was.push(`updating its notes after your briefing on ${b.task_id}, which it may not have finished; the briefing keeps`);
    }
    for (const [t, k] of [['advisor_consults', 'C'], ['advisor_checks', 'K']] as const) {
      for (const r of all<{ id: number }>(db, `SELECT id FROM ${t} WHERE advisor = ? AND status = 'waiting'`, p.id)) {
        cancelOwn(db, `${t === 'advisor_consults' ? 'consult' : 'check'}:${k}${r.id}`, 'the developer freed its advisor session');
        run(db, `UPDATE ${t} SET advisor = NULL, launch_id = NULL, reason = ? WHERE id = ?`, 'you freed its advisor session for other work; it goes to the next free one', r.id);
        skip.add(`${k}${r.id}`);
        was.push(k === 'C' ? `answering your question C${r.id}, which goes to the next free session` : `checking your PR body (K${r.id}), which goes to the next free session`);
      }
    }
  });
  endAdvisorSession(c, p, latest, 'freed by the developer for other work');
  dropWait(db, p.id);
  const before = new Set(waitingUnits(db, client).map(unitKey));
  driveAdvisor(c, client, skip);
  const placed = [...before].filter((k) => !skip.has(k) && !waitingUnits(db, client).some((u) => unitKey(u) === k));
  return [
    `${p.agent_name}'s session ended${was.length ? `; it was ${was.join('; and ')}` : ''}.`,
    placed.length ? `Started in the freed slot: ${placed.join(', ')}.` : 'Nothing else was waiting for a session.',
  ].join('\n');
}

export function restartAdvisor(c: Ctx, client: string): string {
  const db = c.db;
  const first = ensureAdvisor(db, client, 1);
  const slots = advisorsOf(db, client);
  for (const p of slots) {
    const latest = q.latestLaunch(db, p.id);
    if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, 'restarted by the developer');
    dropWait(db, p.id);
  }
  for (const t of ['advisor_consults', 'advisor_checks']) {
    for (const r of all<{ id: number }>(db, `SELECT id FROM ${t} WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL`, client)) {
      cancelOwn(db, t === 'advisor_consults' ? `consult:C${r.id}` : `check:K${r.id}`, 'the developer restarted the advisor');
      run(db, `UPDATE ${t} SET advisor = NULL, launch_id = NULL WHERE id = ?`, r.id);
    }
  }
  const lines: string[] = [];
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id", client)) {
    const p = b.advisor ? q.participant(db, b.advisor) : undefined;
    if (!p) continue;
    const dir = b.checkout && existsSync(b.checkout) ? b.checkout : advisorHome(client);
    mkdirSync(dir, { recursive: true });
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", dir, p.id);
    run(db, 'UPDATE briefings SET started_at = ?, launch_id = NULL WHERE id = ?', now(), b.id);
    run(db, 'UPDATE advisor_sessions SET assigned_at = ?, launch_id = NULL WHERE participant = ?', now(), p.id);
    const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'start' });
    afterLaunch(c, briefingOf(db, b.task_id, b.round)!, r);
    lines.push(`${p.id}: ${r.outcome} (for the briefing on ${b.task_id})`);
  }
  const queued = one<{ n: number }>(db, "SELECT (SELECT COUNT(*) FROM advisor_consults WHERE client = ?1 AND status = 'waiting') + (SELECT COUNT(*) FROM advisor_checks WHERE client = ?1 AND status = 'waiting') AS n", client)!.n;
  if (queued) lines.push(`${queued} of your questions and checks wait for a fresh session; the watcher starts them on its next pass`);
  if (!lines.length) {
    const home = advisorHome(client);
    mkdirSync(home, { recursive: true });
    run(db, `INSERT INTO advisor_sessions (participant, client, task_id, item, case_dir, checkout, commit_sha, round, assigned_at, launch_id) VALUES (?, ?, NULL, 'none', NULL, NULL, NULL, 0, ?, NULL)
             ON CONFLICT(participant) DO UPDATE SET task_id = NULL, item = 'none', case_dir = NULL, checkout = NULL, commit_sha = NULL, round = 0, assigned_at = excluded.assigned_at, launch_id = NULL`,
      first.id, client, now());
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", home, first.id);
    const r = launchParticipant(db, c.adapter, q.participant(db, first.id)!, { via: 'start' });
    if (r.outcome.startsWith('started')) run(db, 'UPDATE advisor_sessions SET launch_id = ? WHERE participant = ?', r.launch, first.id);
    lines.push(`${first.id}: ${r.outcome} (with its notes only; no briefing is in progress)`);
  }
  return lines.join('\n');
}

/**
 * At close: the task's briefings and your questions about its items are
 * deleted (their rows stay, without text); a check still waiting fails; an
 * advisor session serving the task ends; and its checkout and case go.
 */
export function briefingsOnClose(c: Ctx, task: TaskRow): string[] {
  const db = c.db;
  const lines: string[] = [];
  const rows = all<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY id', task.id);
  // Before the briefing goes, what is worth keeping goes to the docs, as the developer's idea to take or leave.
  lines.push(...proposeForDocs(db, task));
  // The note goes with the briefing: what it said is the idea's brief now, or was dropped for the reason kept.
  const deleted = run(db, 'UPDATE briefings SET text = NULL, docs_note = NULL, deleted_at = ? WHERE task_id = ? AND deleted_at IS NULL', now(), task.id).changes;
  for (const b of rows.filter((x) => x.status === 'queued' || x.status === 'briefing')) setBriefing(db, b, 'failed', 'the task closed');
  if (deleted) {
    logEvent(db, 'briefing-deleted', `${plural(deleted, 'briefing')} deleted at close`, { task: task.id });
    lines.push(`briefing: deleted (${plural(deleted, 'briefing')})`);
  }
  for (const x of all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE task_id = ? AND status = 'waiting'", task.id)) failConsult(db, x, 'the task closed');
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND status = 'waiting'", task.id)) failCheck(db, k, 'the task closed');
  const asked = run(db, 'UPDATE advisor_consults SET question = NULL, answer = NULL, deleted_at = ? WHERE task_id = ? AND deleted_at IS NULL', now(), task.id).changes;
  if (asked) lines.push(`questions to the advisor: deleted (${plural(asked, 'question')})`);
  const client = rows[0]?.client ?? clientOfTask(db, task.id);
  const checkout = rows.map((b) => b.checkout).find((x): x is string => !!x)
    ?? one<{ checkout: string | null }>(db, 'SELECT checkout FROM advisor_sessions WHERE task_id = ? AND checkout IS NOT NULL LIMIT 1', task.id)?.checkout ?? null;
  let inCheckout = false;
  for (const p of client ? advisorsOf(db, client) : []) {
    const launch = q.latestLaunch(db, p.id);
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
    const here = s?.task_id === task.id || (!!checkout && resolve(p.worktree) === resolve(checkout));
    if (!here) continue;
    if (launch && LIVE.includes(launch.status)) {
      endAdvisorSession(c, p, launch, `its task ${task.id} closed`);
      lines.push(`${p.id}: session ended; it served ${task.id}. A fresh one starts for the next briefing or question`);
    }
    dropWait(db, p.id);
    run(db, 'UPDATE participants SET worktree = ? WHERE id = ?', advisorHome(client!), p.id);
    run(db, 'DELETE FROM advisor_sessions WHERE participant = ?', p.id);
    inCheckout ||= LIVE.includes(q.latestLaunch(db, p.id)?.status ?? '');
  }
  if (checkout && existsSync(checkout) && !inCheckout) {
    try {
      git(repoRoot(task.repo), ['worktree', 'remove', '--force', checkout]);
      lines.push(`worktree ${checkout}: removed (the advisor's read-only checkout)`);
    } catch (e) {
      lines.push(`worktree ${checkout}: kept; git worktree remove failed: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  rmSync(caseDirOf(task.id), { recursive: true, force: true });
  return lines;
}

/**
 * At close, before the briefings are deleted: each one's note for the docs
 * becomes an idea proposed to the developer, in the task's client and
 * initiative, labeled docs, whose brief starts a docs task when queued. A
 * later briefing on the task covers what changed since the one before it,
 * so an earlier note is proposed too. A line per written briefing says what
 * became of its note; none when no briefing was written.
 *
 * Each note is claimed inside the write transaction, so two closes that
 * overlap propose it once.
 */
function proposeForDocs(db: DB, task: TaskRow): string[] {
  const abandoned = q.task(db, task.id)?.outcome === 'abandoned';
  const proposed: { briefing: number; idea: number }[] = [];
  const lines = tx(db, () => {
    const rows = all<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' AND deleted_at IS NULL ORDER BY round, id", task.id);
    const tag = (b: BriefingRow) => `for the docs${rows.length > 1 ? ` (round ${b.round})` : ''}: `;
    const drop = (b: BriefingRow, why: string) => {
      run(db, 'UPDATE briefings SET docs_dropped = ? WHERE id = ?', why, b.id);
      return `${tag(b)}nothing proposed; ${why}`;
    };
    return rows.map((b) => {
      if (b.docs_idea) return `${tag(b)}proposed as ${ideaId(b.docs_idea)} by an earlier close`;
      if (b.docs_dropped) return `${tag(b)}nothing proposed; ${b.docs_dropped}`;
      if (b.docs_none) return `${tag(b)}nothing proposed; the advisor found nothing in its briefing worth documenting (${b.docs_none})`;
      if (!b.docs_note) return `${tag(b)}nothing proposed; the advisor handed over no note with its briefing`;
      if (abandoned) return drop(b, 'the task was abandoned, so the change the note describes did not land');
      const note = parseDocsNote(b.docs_note);
      if (note.problems.length) return drop(b, `the advisor's note cannot be read as an idea: ${note.problems.join('; ')}`);
      const by = (b.advisor ? q.participant(db, b.advisor)?.agent_name : undefined) ?? 'the advisor';
      const n = insertProposal(db, b.client, {
        title: note.title, initiative: task.initiative_id, brief: note.brief, source: `proposed by ${by} (advisor, from its briefing on ${task.id}, round ${b.round})`,
      }, by, [DOCS_LABEL]);
      run(db, 'UPDATE briefings SET docs_idea = ? WHERE id = ?', n, b.id);
      proposed.push({ briefing: b.id, idea: n });
      return `${tag(b)}the advisor proposed ${ideaId(n)} "${note.title}", labeled ${DOCS_LABEL}; accept, drop, or queue it (queued, it is a docs task): callboard idea show ${ideaId(n)}`;
    });
  });
  for (const x of proposed) logEvent(db, 'briefing-docs', `briefing B${x.briefing}: its note for the docs proposed as ${ideaId(x.idea)}`, { task: task.id });
  return lines;
}

// ---------------------------------------------------------------- the developer's questions and the check

/** What an item is: its client, its task, and the text the developer reads. Throws, saying why, when there is no such item. */
export function itemOf(db: DB, ref: string): { item: Item; client: string; task: TaskRow | null; title: string; text: string; extra: string[] } {
  const item = parseItem(ref);
  if (!item) throw new Error(`"${ref}" names nothing to ask about: briefing:<task>, brief:<task>, report:R<n>, pr-body:Q<n>, or idea:I<n>`);
  const taskItem = (id: string) => {
    const t = q.task(db, id);
    if (!t || one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM initiatives WHERE id = ?', t.initiative_id)?.lifecycle === ADVISOR_LIFECYCLE) throw new Error(`no task ${id}`);
    return t;
  };
  switch (item.kind) {
    case 'briefing': {
      const t = taskItem(item.id);
      const b = latestBriefing(db, t.id);
      if (!b || b.status !== 'written' || !b.text) throw new Error(`${t.id} has no briefing to read${b ? `: ${briefingLine(db, b)}` : ''}`);
      return { item, client: b.client, task: t, title: `Briefing on ${t.id}, round ${b.round} (commit ${b.commit_sha.slice(0, 10)})`, text: b.text, extra: [] };
    }
    case 'brief': {
      const t = taskItem(item.id);
      return { item, client: clientOfTask(db, t.id)!, task: t, title: `The brief of ${t.id} "${t.title || t.branch}"`, text: t.brief.trim() || '(no brief)', extra: [] };
    }
    case 'report': {
      const r = one<{ id: number; task_id: string; text: string; outcome: string; at: string }>(db, 'SELECT * FROM reports WHERE id = ?', Number(item.id.slice(1)));
      if (!r) throw new Error(`no report ${item.id}`);
      const t = taskItem(r.task_id);
      return { item, client: clientOfTask(db, t.id)!, task: t, title: `Report ${item.id} on ${t.id} (${r.outcome}), ${r.at}`, text: r.text, extra: [] };
    }
    case 'pr-body': {
      const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', Number(item.id.slice(1)));
      if (!qn || qn.kind !== 'pr-body') throw new Error(`no PR-body question ${item.id}`);
      const t = taskItem(qn.task_id);
      const versions = q.documents(db, qn.id);
      const latest = versions.at(-1);
      if (!latest) throw new Error(`${item.id} carries no body`);
      const extra = versions.length > 1 ? ['', `The author's draft it started from (v1, ${versions[0]!.path}):`, '', versions[0]!.text] : [];
      return {
        item, client: clientOfTask(db, t.id)!, task: t,
        title: `The PR body of ${t.id} for ${item.id}: ${latest.by === 'developer' ? "the developer's" : "the author's"} version v${latest.version} (${latest.path})`,
        text: latest.text, extra,
      };
    }
    case 'idea': {
      const x = one<{ id: number; client: string; title: string; brief: string | null; brief_path: string | null; status: string }>(db, 'SELECT * FROM ideas WHERE id = ?', Number(item.id.slice(1)));
      if (!x) throw new Error(`no idea ${item.id}`);
      return { item, client: x.client, task: null, title: `Idea ${item.id} (${x.status}): ${x.title}`, text: x.brief?.trim() || (x.brief_path ? `Its brief is the document ${x.brief_path}.` : '(no brief)'), extra: [] };
    }
  }
}

/** What callboard advisor item prints: the item, where its material is, and the questions asked about it so far. */
export function itemText(db: DB, ref: string): string {
  const it = itemOf(db, ref);
  const out = [it.title, ''];
  if (it.task) {
    const t = it.task;
    out.push(`Task ${t.id} "${t.title || t.branch}": repository ${t.repo}, branch ${t.branch}, base ${t.base}.`);
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE task_id = ? AND case_dir IS NOT NULL ORDER BY assigned_at DESC LIMIT 1', t.id);
    if (s?.case_dir && existsSync(s.case_dir)) out.push(`Its case: ${s.case_dir} (case.md, diff.patch, thread.md); checkout ${s.checkout} at ${s.commit_sha?.slice(0, 10)}.`);
    out.push('');
  }
  out.push(it.text, ...it.extra);
  const xs = all<ConsultRow>(db, 'SELECT * FROM advisor_consults WHERE item = ? AND deleted_at IS NULL ORDER BY id', itemKey(it.item));
  if (xs.length) {
    out.push('', `The developer's questions about it so far (${xs.length}):`);
    for (const x of xs) out.push(`C${x.id}: ${x.question}`, x.status === 'answered' ? `Answer: ${x.answer}` : `(${x.status}${x.reason ? `: ${x.reason}` : ''})`, '');
  }
  return out.join('\n').trimEnd();
}

/**
 * The developer asks the advisor about an item. Recorded at once; the
 * watcher gives it to the advisor session serving the item's task (or the
 * idea), or starts a fresh one in a free slot.
 */
export function consult(db: DB, ref: string, question: string): string {
  const it = itemOf(db, ref);
  if (it.task?.closed_at) throw new Error(`${it.task.id} is closed: its items are gone with it`);
  if (!onFor(db, it.client, it.task ?? undefined)) throw new Error(`the advisor is off for this work (callboard pref set advisor on${it.task ? ` --initiative ${it.task.initiative_id}` : ` --client ${it.client}`})`);
  const text = question.trim();
  if (!text) throw new Error('write the question');
  if (text.length > CONSULT_LIMIT) throw new Error(`the question is longer than ${CONSULT_LIMIT} characters`);
  const key = itemKey(it.item);
  const r = run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES (?, ?, ?, ?, ?, 'waiting')", it.client, key, it.task?.id ?? null, text, now());
  logEvent(db, 'advisor-consult', `C${r.lastId} asked about ${key}`, { task: it.task?.id ?? null });
  return `C${r.lastId} asked about ${key}. Callboard gives it to the advisor session for it, or starts one; the answer shows in the console and in: callboard advisor consults ${key}`;
}

export function consultsOf(db: DB, item: string): ConsultRow[] {
  return all<ConsultRow>(db, 'SELECT * FROM advisor_consults WHERE item = ? AND deleted_at IS NULL ORDER BY id', item);
}

/** Your questions about an item and the advisor's answers, in the terminal. */
export function consultsText(db: DB, ref: string): string {
  const it = itemOf(db, ref);
  const xs = consultsOf(db, itemKey(it.item));
  if (!xs.length) return `No questions to the advisor about ${itemKey(it.item)} yet. Ask: callboard advisor consult ${itemKey(it.item)} "<question>"`;
  return xs.map((x) => {
    const asked = all<{ id: number }>(db, 'SELECT id FROM advisor_questions WHERE consult_id = ?', x.id).length;
    const head = `C${x.id}, asked ${ago(x.asked_at)}${asked ? `; the advisor asked the author ${plural(asked, 'question')}` : ''}:\n> ${x.question!.split('\n').join('\n> ')}`;
    return x.status === 'answered' ? `${head}\n\n${x.answer}` : `${head}\n\n(${x.status === 'failed' ? `no answer: ${x.reason}` : `waiting${x.reason ? `: ${x.reason}` : x.advisor ? ` for ${q.participant(db, x.advisor)?.agent_name ?? 'the advisor'}` : ''}`})`;
  }).join('\n\n');
}

/**
 * Which advisor has taken in a task, for the dialogs that open from its
 * attention items: the session serving it now, else the one that wrote (or
 * is writing) its briefing, else the one that last answered you or checked
 * a body on it. Null when no advisor has taken it in: no briefing written
 * or in progress, and no question or check of yours on it that a session
 * took.
 */
export interface AdvisorHold {
  /** The session's Callboard name. */
  advisor: string;
  /** Whether that session runs and still serves this task: your question goes to it. */
  live: boolean;
  /** What it has read of the task, one line each. */
  read: string[];
  /** The item a question asked from an attention dialog is about: the briefing once written, else the brief. */
  item: string;
}

export function advisorHold(db: DB, taskId: string): AdvisorHold | null {
  const b = latestBriefing(db, taskId);
  const briefed = b && !b.deleted_at && (b.status === 'written' || b.status === 'briefing') && b.advisor ? b : undefined;
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE task_id = ? ORDER BY assigned_at DESC LIMIT 1', taskId);
  const latest = s ? q.latestLaunch(db, s.participant) : undefined;
  const live = !!s && !!latest && LIVE.includes(latest.status) && s.launch_id === latest.id;
  const consults = all<ConsultRow>(db, 'SELECT * FROM advisor_consults WHERE task_id = ? AND deleted_at IS NULL AND advisor IS NOT NULL ORDER BY id', taskId);
  const checks = all<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE task_id = ? AND advisor IS NOT NULL ORDER BY id', taskId);
  const lastTalk = [...consults.map((x) => ({ at: x.asked_at, advisor: x.advisor! })), ...checks.map((k) => ({ at: k.requested_at, advisor: k.advisor! }))]
    .sort((x, y) => (x.at < y.at ? -1 : 1)).pop();
  const holder = live ? s!.participant : briefed?.advisor ?? lastTalk?.advisor;
  if (!holder) return null;
  const p = q.participant(db, holder);
  const read: string[] = [];
  if (briefed) {
    read.push(briefed.status === 'written'
      ? `your briefing B${briefed.id} on round ${briefed.round}, which it wrote${briefed.advisor === holder ? '' : ` (${q.participant(db, briefed.advisor!)?.agent_name ?? 'another session'} wrote it)`}`
      : `the change at round ${briefed.round}, for your briefing B${briefed.id}, which it is writing`);
  }
  const at = live && s!.commit_sha ? { commit: s!.commit_sha, round: s!.round ?? 0 } : briefed ? { commit: briefed.commit_sha, round: briefed.round } : null;
  if (at) {
    read.push(`the case at ${at.round ? `round ${at.round}, ` : ''}commit ${at.commit.slice(0, 10)}: the brief, the diff, the review thread, your questions and answers on the task, and its reports`);
  }
  const answered = consults.filter((x) => x.status === 'answered').length;
  if (consults.length) read.push(`your ${plural(consults.length, 'question')} to it on this task (${consults.map((x) => `C${x.id}`).join(', ')}), ${answered === consults.length ? 'all answered' : `${answered} answered`}`);
  if (checks.length) read.push(`your edited PR ${checks.length === 1 ? 'body' : 'bodies'}, which it checked (${checks.map((k) => `K${k.id}`).join(', ')})`);
  read.push("its notes on you and the project, which every advisor session reads");
  return {
    advisor: p?.agent_name ?? holder, live, read,
    item: briefed?.status === 'written' ? `briefing:${taskId}` : `brief:${taskId}`,
  };
}

/** The latest check of a PR-body question's body. */
export function checkOf(db: DB, questionId: number): CheckRow | undefined {
  return one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE question_id = ? ORDER BY id DESC LIMIT 1', questionId);
}

/** Whether an approval with this edited body is checked first: a PR body, on work the advisor is on for. */
export function checksBody(db: DB, qn: QuestionRow): boolean {
  if (qn.kind !== 'pr-body') return false;
  const task = q.task(db, qn.task_id);
  return !!task && !task.closed_at && advisorOn(db, task);
}

/**
 * The developer approved an edited body: it is saved, and the advisor checks
 * it before the approval goes. A check still waiting, or one whose findings
 * the developer answers with a new body, is replaced (recorded as revised).
 * Run in the transaction that saves the body.
 */
export function requestCheck(db: DB, qn: QuestionRow, version: number, comment: string): CheckRow {
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND decision IS NULL AND status != 'replaced'", qn.id)) {
    if (k.status === 'waiting') {
      run(db, "UPDATE advisor_checks SET status = 'replaced', reason = 'you approved a newer body' WHERE id = ?", k.id);
      cancelOwn(db, `check:K${k.id}`, 'the developer approved a newer body');
    }
    run(db, "UPDATE advisor_checks SET decision = 'revised', decided_at = ? WHERE id = ?", now(), k.id);
  }
  const r = run(db, "INSERT INTO advisor_checks (client, question_id, task_id, version, comment, status, requested_at) VALUES (?, ?, ?, ?, ?, 'waiting', ?)",
    clientOfTask(db, qn.task_id), qn.id, qn.task_id, version, comment, now());
  logEvent(db, 'advisor-check', `K${r.lastId}: the advisor checks your body v${version} for Q${qn.id} before the approval goes`, { task: qn.task_id });
  return one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', r.lastId)!;
}

/**
 * The developer answered while a check was undecided: approved without
 * waiting for it or despite it (anyway), or answered with something else,
 * a comment or another body (revised). Recorded on that check.
 */
export function approvedAnyway(db: DB, qn: QuestionRow, how: 'anyway' | 'revised'): CheckRow | undefined {
  const k = one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND decision IS NULL AND status != 'replaced' ORDER BY id DESC LIMIT 1", qn.id);
  if (!k) return undefined;
  if (k.status === 'waiting') {
    run(db, "UPDATE advisor_checks SET status = 'replaced', reason = ? WHERE id = ?", how === 'anyway' ? 'you approved without waiting for it' : 'you answered without it', k.id);
    cancelOwn(db, `check:K${k.id}`, 'the developer answered without waiting for it');
  }
  run(db, 'UPDATE advisor_checks SET decision = ?, decided_at = ? WHERE id = ?', how, now(), k.id);
  logEvent(db, how === 'anyway' ? 'advisor-check-overridden' : 'advisor-check-revised',
    `K${k.id} (${k.status === 'findings' ? plural(k.count ?? 0, 'finding') : k.status}): ${how === 'anyway' ? `you approved Q${qn.id} anyway` : `you answered Q${qn.id} otherwise`}`, { task: qn.task_id });
  return k;
}

/** The latest check, in the terminal. */
export function checkText(db: DB, questionId: number): string {
  const k = checkOf(db, questionId);
  if (!k) return `Q${questionId}: the advisor has not checked a body for it. It checks a body you edit when you approve it.`;
  const head = `K${k.id}: the advisor's check of your body v${k.version} for Q${questionId}, asked ${ago(k.requested_at)}`;
  const decided = k.decision === 'anyway' ? `\nYou approved it anyway ${ago(k.decided_at)}.` : k.decision === 'revised' ? `\nYou approved a newer body since.` : k.decision === 'sent' ? '\nYour approval went to the author.' : '';
  switch (k.status) {
    case 'waiting': return `${head}: in progress${k.reason ? ` (${k.reason})` : ''}. To approve without it: callboard answer Q${questionId} --approve --body <file> --anyway`;
    case 'clean': return `${head}: nothing found.${decided}`;
    case 'findings': return `${head}: ${plural(k.count ?? 0, 'finding')}.\n\n${k.findings}${decided || `\n\nFix the body and approve again, or approve anyway: callboard answer Q${questionId} --approve --body <file> --anyway`}`;
    case 'failed': return `${head}: it could not be done: ${k.reason}.${decided || ` Approve again, or approve anyway: callboard answer Q${questionId} --approve --body <file> --anyway`}`;
    default: return `${head}: replaced (${k.reason}).`;
  }
}

/** Advisor work that has waited longer than FLAG_AFTER_MS, for attention: what it is and what it waits for. */
/** Each piece of advisor work that has waited too long, with the session it waits on (null: none has taken it up yet). */
export function overdueWork(db: DB, nowMs: number): { key: string; task: string | null; client: string; participant: string | null; text: string; at: string }[] {
  const old = (at: string | null) => !!at && nowMs - Date.parse(at) > FLAG_AFTER_MS;
  const out: { key: string; task: string | null; client: string; participant: string | null; text: string; at: string }[] = [];
  for (const b of all<BriefingRow>(db, `SELECT b.* FROM briefings b JOIN tasks t ON t.id = b.task_id WHERE t.closed_at IS NULL AND b.status IN ('queued', 'briefing') ORDER BY b.id`)) {
    if (!old(b.created_at) || (b.status === 'queued' && b.reason?.startsWith(POOL_FULL))) continue;
    const waitsOn = one<{ id: number; asked_at: string }>(db, 'SELECT id, asked_at FROM advisor_questions WHERE briefing_id = ? AND answered_at IS NULL ORDER BY id LIMIT 1', b.id);
    const author = authorOf(db, b.task_id);
    const why = b.status === 'queued' ? (b.reason ?? 'waiting for an advisor session')
      : waitsOn ? `it waits for ${author?.agent_name ?? 'the author'}'s answer to A${waitsOn.id}, asked ${ago(waitsOn.asked_at)}${author ? authorState(db, author) : ''}`
        : b.reason ?? 'the advisor is still writing it';
    // Waiting on the author's answer: the author's session, where a typed hold would be released; else the advisor writing it.
    out.push({ key: `B${b.id}`, task: b.task_id, client: b.client, participant: waitsOn && author ? author.id : b.advisor, at: b.created_at, text: `your briefing on round ${b.round} has waited ${ago(b.created_at).replace(/ ago$/, '')}: ${why}. To go on without it: callboard briefing skip ${b.task_id}` });
  }
  for (const x of all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE status = 'waiting' ORDER BY id")) {
    if (!old(x.asked_at) || x.reason?.startsWith(POOL_FULL)) continue;
    // Given to a session: what its handoff waits on, when it waits (a typed hold, a busy session).
    const held = x.advisor ? one<{ hold_reason: string | null; status: string }>(db, "SELECT hold_reason, status FROM handoffs WHERE trigger_key = ?1 OR trigger_key LIKE ?1 || '#%' ORDER BY id DESC LIMIT 1", `consult:C${x.id}`) : undefined;
    const why = x.reason ?? (!x.advisor ? 'waiting for an advisor session'
      : held?.status === 'pending' && held.hold_reason ? `it is not given to ${q.participant(db, x.advisor)?.agent_name ?? 'the advisor'} yet: ${held.hold_reason.replace(/^waiting: /, '')}`
        : `${q.participant(db, x.advisor)?.agent_name ?? 'the advisor'} has not answered`);
    out.push({ key: `C${x.id}`, task: x.task_id, client: x.client, participant: x.advisor, at: x.asked_at, text: `your question C${x.id} on ${x.item} has waited ${ago(x.asked_at).replace(/ ago$/, '')}: ${why}` });
  }
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE status = 'waiting' ORDER BY id")) {
    if (!old(k.requested_at) || k.reason?.startsWith(POOL_FULL)) continue;
    out.push({ key: `K${k.id}`, task: k.task_id, client: k.client, participant: k.advisor, at: k.requested_at, text: `the advisor's check K${k.id} of your PR body for Q${k.question_id} has waited ${ago(k.requested_at).replace(/ ago$/, '')}: ${k.reason ?? 'the advisor has not finished it'}. To approve without it: callboard answer Q${k.question_id} --approve --body <file> --anyway` });
  }
  return out;
}

/** Why an author's answer may be slow: held, working, or not running. */
function authorState(db: DB, p: ParticipantRow): string {
  const held = typedHold(db, p);
  if (held) return `; you typed into ${p.agent_name} at ${held.at}, so Callboard holds the question until you release it: callboard release ${p.id}`;
  if (p.status !== 'running') return `; ${p.agent_name} is ${p.status}`;
  return p.state === 'working' ? `; ${p.agent_name} is working` : '';
}
