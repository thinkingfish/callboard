// The advisor: the developer's coworker, who reads each converged change
// cold, and says only where it disagrees and the bigger picture, while the
// author writes the PR's text (docs/journal/2026-12-30-short-briefing.md). It
// reads the changes the rules pick (src/route.ts). Once the author asks for the
// text's approval, the advisor looks at that text too; what it holds against
// either goes to the author first, and the question waits a bounded time for it
// (src/points.ts). What the developer has not read when they approve reaches
// them in attention.
// It answers the developer's questions about what they read in the console
// (docs/journal/2026-12-01-advisor-console.md), and at close its note for the
// docs, if it left one, becomes the developer's idea.
//
// A workspace's advisors are a pool of up to advisor.max-sessions sessions.
// Each slot is a participant in a task of its own, in the workspace's advisor
// initiative (lifecycle 'advisor'), so it launches, reports hooks, counts
// usage, and keeps to its workspace's lane like every session, while the views
// of active work leave it out. Each session starts with only the workspace's
// one memory, and serves one briefing or one item's conversation; a later
// question on the same task or idea goes to it while it lives. Up to
// advisor.standby of them wait started and idle, with the memory loaded and
// no case, so work starts at once: it is handed its case as a prompt, and
// another is started to refill standby. Standby sessions are the first ended
// when memory runs short.
//
// The memory is the workspace's, and one session writes it: the workspace's
// memory-maker. Advisors propose changes, each with what prompted it; the
// memory-maker runs while proposals wait, settles them in order (applied by
// a change that cites them, or declined), and ends when none wait.
// docs/journal/2026-12-01-memory-maker.md
import { execFileSync } from './spawn.ts';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { forCommit, newerRevision } from './publishing/publish.ts';
import { type DB, getSetting, logEvent, now, setSetting, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type QuestionRow, type TaskRow, all, one, q, questionTask, run, withVerdicts } from './store.ts';
import { AGY_SURVEY_KEY, NOT_ANSWERING, TmuxTimeout, agyQuotaLimit, agySurvey, unlessStuck } from './adapters/tmux.ts';
import { NOT_STARTED, deliverable, eventState, receiptOverdue, sendHandoff, settleHandoffs, typedHold, type Ctx } from './engine.ts';
import { releaseCommand } from './delegate.ts';
import { launchParticipant, ensureExclude, repoRoot, resolveProfile, type StartResult } from './launch.ts';
import { prefsFor, prefsForTask, shellWord } from './prefs.ts';
import { DEFAULT_ADVISOR_SESSIONS, DEFAULT_ADVISOR_STANDBY, valueOf } from './core/prefs.ts';
import { callboardHome } from './paths.ts';
import { forkPoint } from './privacy.ts';
import { measuredFrom, moveOf } from './stackwork.ts';
import { readThread } from './core/thread.ts';
import { latestConverged } from './core/codediff.ts';
import { dropWait, globalThresholds, heldLaunches, isShort, launchGate, waitOf, waitText } from './gate.ts';
import { deferring } from './park.ts';
import { readMemory } from './resources.ts';
import { ago, plural } from './view.ts';
import { answerWithDocument, QuestionMoved } from './documents.ts';
import { harnessLaned } from './lanes.ts';
import { inWorkspace, renameHolds } from './renamemoves.ts';
import { docsShow, isDocsTask, readersOf } from './docs.ts';
import { developerTypedLast } from './speakers.ts';
import { dismissTold, dropStaleNotices, laneKey, noticeWaits } from './rejected.ts';
import { insertProposal, localTime } from './ideas.ts';
import { ideaId } from './core/ideas.ts';
import {
  ANSWER_LIMIT, BRIEFING_LIMIT, CONSULT_LIMIT, DOCS_LABEL, DOCS_NOTE_LIMIT, MEMORY_KIND_HEADING, MEMORY_KINDS, NOTE_LIMIT, QUESTION_LIMIT, TOPIC_LIMIT,
  advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, briefingFacts, briefingProblems, checkPrompt, consultPrompt, firstClaim, overviewPrompt, isMemoryKind, itemKey, itemWords, knowsLines, lookPrompt, secondLookPrompt, memoryMakerStart,
  NOTHING_TO_ADD, bySectionOf, openTasksLines, parseDocsNote, parseFindings, parseItem, proposalLine, proposalsPrompt, readersLines, renderMemory, sectionText, shownText, takePrompt,
  type AskedFor, type BriefingKind, type OpenTask, type CaseBase, type CaseCtx, type Item, type Knows, type MemoryKind, type Note, type ProposalView, type StoredSectionKey,
} from './core/advisor.ts';
import type { HarnessName } from './adapters/harness.ts';
import { taskLabel, titleBeyond } from './core/names.ts';
import { advisorAtLimit, advisorDown, clearDown, downWords, noteLimit } from './advisordown.ts';
import { turnError } from './turnerrors.ts';
import { failedToStart } from './startagain.ts';
import { keptHere, namedBriefing, offeredBriefing, offeredText, postState, publicText, saysNothing } from './publishing/briefingpost.ts';
import { adviceStands, codeChange, dropPointTexts, findingsLeft, findingsText, questionBeside, heldByAdvice, passedLooks, passedText, passedTitle, pointLooks, pointsStand, pointViews, requestLook, secondRead, skipWait, textLeft, textOpen } from './points.ts';
import { type ChangeAt, decideRoute } from './route.ts';
import { SAMPLE_EVERY, SAMPLE_SIZE } from './core/routing.ts';
import { briefOf, flagOf, sampleTally, type SampleResult } from './core/digest.ts';
import { readInDigest } from './digest.ts';
import {
  type OverviewRow, caseTask, dueOverviews, givenOverviews, giveOverview, ingestOverview, noteOverview, overviewItem, overviewLost, overviewOf, stackedWorkspaces, stackLine, stackProblem, syncOverviews, takeBack, takeReading, writeStack,
} from './overview.ts';

/** An advisor initiative's lifecycle: never 'active', so no view of active work lists it. */
export const ADVISOR_LIFECYCLE = 'advisor';

export interface BriefingRow {
  id: number;
  task_id: string;
  round: number;
  commit_sha: string;
  client: string;
  status: 'queued' | 'briefing' | 'written' | 'failed' | 'off' | 'skipped';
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
  /** The depth the advisor chose, for a briefing written while it had one; and how many times the developer read it. */
  depth: string | null;
  reads: number;
  /** The "for the docs" note it handed over, or why it had none; and the idea close proposed from the note. */
  docs_note: string | null;
  docs_none: string | null;
  docs_idea: number | null;
  /** Why close did not propose the note: the task was abandoned, or the note could not be read as an idea. */
  docs_dropped: string | null;
  /** pr: written under the prompt that says Callboard posts it on the task's PR; null: for the developer alone, never posted. */
  audience: 'pr' | null;
  /** The PR comment Callboard posted it as, or the last attempt's failure, how many attempts failed, and when the next may go. */
  posted_at: string | null;
  posted_url: string | null;
  post_error: string | null;
  post_attempts: number;
  post_retry_at: string | null;
  /** The change in brief, in a briefing written while it summed the change up, and what it says to the developer, for the digest: kept past the close. */
  brief: string | null;
  flagged: string | null;
  /** Whether it disagrees and gives a bigger picture (1 or 0), and its words: kept past the close; null for one written while it had other sections. */
  disagrees: number | null;
  bigger: number | null;
  words: number | null;
  /** developer: they asked for it (callboard briefing ask); null: Callboard started it at the convergence. */
  asked_by: 'developer' | null;
  /** Why the change is read or was skipped, by the rules (src/route.ts), and whether it is a skipped one picked to be read anyway. */
  why: string | null;
  sampled: number;
}

export interface AdvisorQuestionRow {
  id: number;
  briefing_id: number | null;
  task_id: string;
  section: StoredSectionKey | null;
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
  /** The approval's choice to mark the PR ready (1) or keep it a draft (0); null for the default. */
  pr_ready: number | null;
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
  /** edit: the developer's edited body, whose approval waits for it; look: the author's text, whose question waits for it a bounded time. */
  purpose: 'edit' | 'look';
  /** edit: the briefing the approval named, which goes with it. */
  briefing_id: number | null;
  /** edit: the commit the question was for when they approved: the revision the approval counts for. Null for one begun before that was kept. */
  commit_sha: string | null;
  /** look: when the developer read its findings. */
  read_at: string | null;
  /** look: 1 when it checks the author's fixes of the advisor's points, and what changed since. */
  second: number;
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
  source: 'advisor' | 'developer';
}

export interface ProposalRow {
  id: number;
  client: string;
  action: 'add' | 'change' | 'remove';
  note_id: number | null;
  seen_change: number | null;
  kind: string | null;
  topic: string | null;
  text: string | null;
  because: string;
  source: 'advisor' | 'developer';
  words: string | null;
  proposed_by: string;
  launch_id: number | null;
  task_id: string | null;
  item: string | null;
  briefing_id: number | null;
  proposed_at: string;
  status: 'waiting' | 'applied' | 'declined';
  taken_by: number | null;
  taken_at: string | null;
  settled_at: string | null;
  settled_by: number | null;
  declined: string | null;
}

/**
 * The workspace's advisor initiative, and one slot's task and participant: the
 * first slot is advisor-<workspace>, the k-th advisor-<workspace>-<k>.
 */
export function advisorIds(client: string, slot = 1): { initiative: string; task: string; participant: string } {
  const id = `advisor-${client}`;
  const task = slot === 1 ? id : `${id}-${slot}`;
  return { initiative: id, task, participant: `${task}.advisor` };
}

/** The workspace's memory-maker: a task of its own in the workspace's advisor initiative. */
export function memoryMakerIds(client: string): { initiative: string; task: string; participant: string } {
  const id = `advisor-${client}`;
  return { initiative: id, task: `${id}-memory`, participant: `${id}-memory.advisor` };
}

/**
 * A seat's participant, only when it is the workspace's own: its task is in the
 * workspace's advisor initiative. The IDs are built from the workspace's name, so
 * another workspace's seat may carry the same one (workspace acme's memory-maker
 * and workspace acme-memory's first slot); that one is never this workspace's.
 */
function seatOf(db: DB, ids: { initiative: string; participant: string }): ParticipantRow | undefined {
  const p = q.participant(db, ids.participant);
  return p?.role === 'advisor' && q.task(db, p.task_id)?.initiative_id === ids.initiative ? p : undefined;
}

/** Whether a seat's task ID is another workspace's, so the seat cannot be this workspace's. */
function seatTaken(db: DB, ids: { initiative: string; task: string }): boolean {
  const t = q.task(db, ids.task);
  return !!t && t.initiative_id !== ids.initiative;
}

/** The workspace's memory-maker, if it was ever set up. */
export function memoryMakerOf(db: DB, client: string): ParticipantRow | undefined {
  return seatOf(db, memoryMakerIds(client));
}

/** Whether a participant is its workspace's memory-maker. */
export function isMemoryMaker(db: DB, p: ParticipantRow | undefined): boolean {
  const client = advisorWorkspace(db, p);
  return !!client && p!.id === memoryMakerIds(client).participant;
}

/** The advisor's own directory: its working directory on standby, for a conversation with no task, and the memory-maker's; and where its cases are. */
export function advisorHome(client: string): string {
  return join(callboardHome(), 'advisors', client);
}

/** The workspace's first advisor slot, if one was ever set up. */
export function advisorOf(db: DB, client: string): ParticipantRow | undefined {
  return seatOf(db, advisorIds(client));
}

/** Every advisor slot of the workspace set up so far, in slot order. */
export function advisorsOf(db: DB, client: string): ParticipantRow[] {
  return all<ParticipantRow>(db, "SELECT p.* FROM participants p JOIN tasks t ON t.id = p.task_id WHERE t.initiative_id = ? AND p.role = 'advisor'", advisorIds(client).initiative)
    .map((p) => ({ p, k: slotOf(client, p) }))
    .filter((x) => x.k > 0)
    .sort((a, b) => a.k - b.k)
    .map((x) => x.p);
}

/** A participant's slot number among its workspace's advisors, or 0. */
function slotOf(client: string, p: ParticipantRow): number {
  for (let k = 1; k <= 64; k++) if (advisorIds(client, k).participant === p.id) return k;
  return 0;
}

/** How many advisor sessions the workspace runs at once: advisor.max-sessions. */
export function maxSessions(db: DB, client: string): number {
  return Number(valueOf(prefsFor(db, { client }), 'advisor.max-sessions') ?? DEFAULT_ADVISOR_SESSIONS) || DEFAULT_ADVISOR_SESSIONS;
}

/** The workspace an advisor participant advises, or null for any other participant. */
export function advisorWorkspace(db: DB, p: ParticipantRow | undefined): string | null {
  if (!p || p.role !== 'advisor') return null;
  const ini = one<{ client: string; lifecycle: string }>(db,
    'SELECT i.client, i.lifecycle FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', p.task_id);
  return ini?.lifecycle === ADVISOR_LIFECYCLE ? ini.client : null;
}

export function workspaceOfTask(db: DB, taskId: string): string | null {
  return one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', taskId)?.client ?? null;
}

/** The harness and model the workspace's advisor runs on: advisor.harness and advisor.model, on the workspace's layer or globally. */
export function advisorSettings(db: DB, client: string): { harness: HarnessName; model: string } {
  const eff = prefsFor(db, { client });
  return { harness: (valueOf(eff, 'advisor.harness') ?? 'codex') as HarnessName, model: valueOf(eff, 'advisor.model') ?? '' };
}

/** Whether the advisor briefs on this task: the advisor preference, by workspace, initiative, or globally. */
export function advisorOn(db: DB, task: TaskRow): boolean {
  return valueOf(prefsForTask(db, task), 'advisor') !== 'off';
}

/** What a task's briefing is about: a docs task's documentation, or a code change. */
export function briefingKind(db: DB, task: TaskRow): BriefingKind {
  return isDocsTask(db, task) ? 'docs' : 'code';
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

/** What the developer already knows of a task, for case.md. */
function knowsOf(db: DB, task: TaskRow, round: number): Knows {
  const qs = one<{ answered: number; open: number }>(db,
    "SELECT COUNT(CASE WHEN status = 'answered' THEN 1 END) AS answered, COUNT(CASE WHEN status = 'open' THEN 1 END) AS open FROM questions WHERE task_id = ?", task.id)!;
  const looked = lastLooked(db, task.id);
  const earlier = all<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND round < ? AND written_at IS NOT NULL ORDER BY round", task.id, round)
    .map((b) => ({ round: b.round, ago: ago(b.written_at), read: !!b.read_at, docs: !!b.docs_note }));
  // Notes still held that a briefing on another task of this repository made or changed.
  const rel = all<{ task_id: string; title: string; note_id: number }>(db, `SELECT DISTINCT l.task_id, t.title, l.note_id FROM advisor_memory_log l
    JOIN advisor_notes n ON n.id = l.note_id JOIN tasks t ON t.id = l.task_id
    WHERE n.client = ? AND n.removed_at IS NULL AND l.briefing_id IS NOT NULL AND l.action != 'remove' AND l.task_id != ? AND t.repo = ?
    ORDER BY l.task_id, l.note_id`, workspaceOfTask(db, task.id), task.id, task.repo);
  const related: Knows['related'] = [];
  for (const r of rel) {
    const at = related.find((x) => x.task === r.task_id) ?? (related.push({ task: r.task_id, title: r.title, notes: [] }), related.at(-1)!);
    at.notes.push(r.note_id);
  }
  return {
    answered: qs.answered, open: qs.open, added: ago(task.created_at),
    lastLooked: looked ? { ago: ago(looked.at), what: looked.what } : null, earlier, related,
  };
}

const LIVE = ['requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous'];

/**
 * Sets up one of the workspace's advisor slots (its initiative, task, and
 * participant) the first time it is needed, and brings its harness, model,
 * and profile up to date while it has no live session. Throws when the
 * workspace cannot run one: no profile bound for its harness.
 */
export function ensureAdvisor(db: DB, client: string, slot = 1): ParticipantRow {
  const ids = advisorIds(client, slot);
  return ensureSeat(db, client, ids, (h) => `${h}-advisor${slot === 1 ? '' : `-${slot}`}`, slot === 1 ? 'advisor' : `advisor-${slot}`,
    `Advisor ${slot === 1 ? '' : `${slot} `}for workspace ${client}`, `workspace ${client} advisor ${slot}`);
}

/** Sets up the workspace's memory-maker, as ensureAdvisor sets up a slot. */
export function ensureMemoryMaker(db: DB, client: string): ParticipantRow {
  return ensureSeat(db, client, memoryMakerIds(client), (h) => `${h}-memory-maker`, 'advisor-memory', `Memory-maker for workspace ${client}`, `workspace ${client} a memory-maker`);
}

function ensureSeat(db: DB, client: string, ids: { initiative: string; task: string; participant: string }, nameOf: (h: string) => string, branch: string, title: string, what: string): ParticipantRow {
  const s = advisorSettings(db, client);
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) throw new Error(prof.problem!);
  const home = advisorHome(client);
  const ini = q.initiative(db, ids.initiative);
  if (ini && ini.lifecycle !== ADVISOR_LIFECYCLE) throw new Error(`initiative ${ids.initiative} exists and is not the advisor's; rename it to give workspace ${client} an advisor`);
  const task = q.task(db, ids.task);
  if (task && task.initiative_id !== ids.initiative) throw new Error(`task ${ids.task} exists and is not an advisor's; rename it to give ${what}`);
  const name = nameOf(s.harness);
  tx(db, () => {
    if (!ini) {
      run(db, 'INSERT INTO initiatives (id, name, client, goal, lifecycle, delivery, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        ids.initiative, `Advisor for ${client}`, client, 'Brief the developer on each converged change', ADVISOR_LIFECYCLE, now());
      logEvent(db, 'advisor', `advisor set up for workspace ${client}`, { task: ids.task });
    }
    if (!task) {
      // Tasks are unique by repository and branch: each seat's branch is its name, never a real one.
      run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, ?, '', ?, ?)",
        ids.task, ids.initiative, home, branch, title, now());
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

/** Whether the workspace's advisor sessions start in a lane: when its lane is on, and always on agy. */
function advisorLaned(db: DB, client: string): boolean {
  return harnessLaned(db, client, advisorSettings(db, client).harness);
}

/** How many of the workspace's slots to keep on standby: advisor.standby, within advisor.max-sessions; none when its sessions start in a lane. */
export function standbyWanted(db: DB, client: string): number {
  // A lane is fixed when its session starts, so a standby session could not write, or even see, the checkout of the work it takes later.
  if (advisorLaned(db, client)) return 0;
  const v = Number(valueOf(prefsFor(db, { client }), 'advisor.standby') ?? DEFAULT_ADVISOR_STANDBY);
  return Math.min(Number.isInteger(v) && v >= 0 ? v : DEFAULT_ADVISOR_STANDBY, maxSessions(db, client));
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
  // A case handed to a standby session for it, not typed in yet, goes with it.
  if (status === 'failed' || status === 'off' || status === 'queued') cancelOwn(db, `case:B${b.id}`, reason ?? status);
}

/**
 * Records, once for each convergence until the first read, whether the
 * advisor reads the change (src/route.ts), and why; the watcher starts what is
 * due. It takes the place of an earlier round's that has not started, whose
 * code has changed since. at: null when the developer asked for it, which no
 * rule turns down.
 */
export function briefingDue(c: Ctx, task: TaskRow, round: { n: number; commit: string }, at: ChangeAt | null): void {
  if (briefingOf(c.db, task.id, round.n)) return;
  // One read of the change starts by itself. A look alone, at the text of a change that was skipped, was that one.
  if (at && one(c.db, `SELECT 1 FROM briefings WHERE task_id = ?1 AND (status = 'briefing' OR written_at IS NOT NULL)
    UNION SELECT 1 FROM advisor_checks WHERE task_id = ?1 AND purpose = 'look' AND status IN ('clean', 'findings')`, task.id)) return;
  const askedBy = at ? null : 'developer';
  const route = at ? decideRoute(c.db, task, at) : { go: 'read' as const, why: 'you asked for it', sampled: false };
  const status = { read: 'queued', skip: 'skipped', off: 'off' }[route.go];
  const reason = route.go === 'read' ? null : route.why;
  for (const b of all<BriefingRow>(c.db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'queued' ORDER BY id", task.id)) setBriefing(c.db, b, 'failed', `round ${round.n}'s briefing replaced it`);
  // The workspace is read by the insert itself: a rename may come before a developer's command writes.
  run(c.db, `INSERT OR IGNORE INTO briefings (task_id, round, commit_sha, client, status, reason, created_at, asked_by, why, sampled)
    SELECT t.id, ?, ?, i.client, ?, ?, ?, ?, ?, ? FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?`,
    round.n, round.commit, status, reason, now(), askedBy, route.why, Number(route.sampled), task.id);
  logEvent(c.db, `briefing-${status}`, `${status === 'queued' ? `briefing ${askedBy ? 'asked for by the developer' : 'due'}` : 'no briefing'} on round ${round.n} (${round.commit.slice(0, 10)}): ${route.why}`, { task: task.id });
}

/**
 * callboard briefing ask: the developer asks for a briefing on the task's
 * latest converged round. Once a PR's text is approved, none starts by
 * itself. A round that has one gets no second: what more they want to know,
 * they ask the advisor.
 */
export function askBriefing(c: Ctx, task: TaskRow, round: { n: number; commit: string } | null): string {
  const db = c.db;
  if (task.closed_at) throw new Error(`${task.id} is closed`);
  if (!round) throw new Error(`${task.id} has no converged review to brief you on. To ask the advisor about it as it stands: callboard advisor consult brief:${task.id} "<question>"`);
  if (!advisorOn(db, task)) throw new Error(`the advisor is off for this work: callboard pref set --initiative ${task.initiative_id} advisor on`);
  const b = briefingOf(db, task.id, round.n);
  if (b?.status === 'written') throw new Error(`round ${round.n} has its briefing: callboard briefing show ${task.id}. To ask for more: callboard advisor consult briefing:${task.id} "<question>"`);
  // They ask for it now: a session is tried now, whatever Callboard was waiting for.
  clearDown(db, workspaceOfTask(db, task.id)!);
  if (b?.status === 'queued' || b?.status === 'briefing') return `${task.id}: the briefing on round ${round.n} is on its way`;
  if (b) {
    // Theirs now, and no longer the sample's, which may have given its place to another.
    run(db, "UPDATE briefings SET status = 'queued', reason = NULL, advisor = NULL, launch_id = NULL, started_at = NULL, asked_by = 'developer', why = 'you asked for it', sampled = 0, created_at = ? WHERE id = ?", now(), b.id);
    logEvent(db, 'briefing-queued', `briefing asked for by the developer on round ${round.n} (${round.commit.slice(0, 10)})`, { task: task.id });
  } else briefingDue(c, task, round, null);
  return `${task.id}: the advisor briefs you on round ${round.n} (commit ${round.commit.slice(0, 10)}); it shows in the console and in: callboard briefing show ${task.id}`;
}

/**
 * Asks for a look at a PR text that is before the developer, beside a briefing
 * they asked for: the session that read the change checks the text it did not
 * see. Once per question; none where the developer's own edit is being
 * checked. The look that a question waits for is asked for as it waits
 * (src/points.ts).
 */
function requestLooks(db: DB, client: string): void {
  for (const qn of all<QuestionRow>(db, `SELECT x.* FROM questions x JOIN tasks t ON t.id = x.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE i.client = ? AND t.closed_at IS NULL AND x.kind = 'pr-body' AND x.status = 'open' AND NOT EXISTS (SELECT 1 FROM advisor_checks k WHERE k.question_id = x.id) ORDER BY x.id`, client)) {
    const b = latestBriefing(db, qn.task_id!);
    if (b?.asked_by === 'developer' && ['queued', 'briefing', 'written'].includes(b.status)) requestLook(db, client, qn, 0);
  }
}

/** Ends a look nobody needs now: the text it was for was revised, or edited, or no briefing came. */
export function dropLook(db: DB, k: CheckRow, why: string): void {
  run(db, "UPDATE advisor_checks SET status = 'replaced', reason = ? WHERE id = ?", why, k.id);
  cancelOwn(db, `check:K${k.id}`, why);
  cancelOwn(db, `case:K${k.id}`, why);
}

/** The looks at this question's text, or the task's, still waited for. */
const waitingLooks = (db: DB, where: 'question_id' | 'task_id' | 'client', id: number | string) =>
  all<CheckRow>(db, `SELECT * FROM advisor_checks WHERE ${where} = ? AND purpose = 'look' AND status = 'waiting' ORDER BY id`, id);

/** The latest look at a PR-body question's text. */
export function lookOf(db: DB, questionId: number): CheckRow | undefined {
  return one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND purpose = 'look' ORDER BY id DESC LIMIT 1", questionId);
}

/** The look that stands beside the task's briefing: at the text asked about last, open or approved. */
export function taskLook(db: DB, taskId: string): CheckRow | undefined {
  const qn = one<{ id: number }>(db, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND (status = 'open' OR approved_doc IS NOT NULL) ORDER BY id DESC LIMIT 1", taskId);
  return qn ? lookOf(db, qn.id) : undefined;
}

/** How long a briefing, a question, or a check may wait before attention flags it to the developer. */
export const FLAG_AFTER_MS = 30 * 60_000;

/**
 * Every workspace with advisor work to start, finish, or deliver, and every
 * workspace whose advisor is set up (its standby and its memory-maker): the
 * watcher moves each one's advisors along. Standby yields first, when memory
 * runs short.
 */
export function advise(c: Ctx): void {
  try {
    shedStandby(c);
  } catch (e) {
    if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
    logEvent(c.db, 'error', `advisor standby: ${(e as Error).message}`);
    c.out(`error in the advisors' standby: ${(e as Error).message}`);
  }
  for (const client of stackedWorkspaces(c.db)) {
    if (renameHolds(c.db, client)) continue;
    try {
      syncOverviews(c, client, (participant, task) => serving(c, client, task, '')?.id === participant);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
      logEvent(c.db, 'error', `the stacks of ${client}: ${(e as Error).message}`);
      c.out(`error in the stacks of ${client}: ${(e as Error).message}`);
    }
  }
  const clients = all<{ client: string }>(c.db, `
    SELECT client FROM briefings WHERE status IN ('queued', 'briefing') OR (status = 'written' AND done_at IS NULL AND deleted_at IS NULL)
    UNION SELECT client FROM advisor_consults WHERE status = 'waiting'
    UNION SELECT client FROM advisor_checks WHERE status = 'waiting'
    UNION SELECT client FROM advisor_proposals WHERE status = 'waiting'
    UNION SELECT client FROM overviews WHERE work IS NOT NULL
    UNION SELECT client FROM initiatives WHERE lifecycle = 'advisor'
    ORDER BY client`);
  forgetRead(c.db);
  for (const { client } of clients) {
    if (renameHolds(c.db, client)) continue; // Its folder has still to move: a session now would make another.
    try {
      driveAdvisor(c, client);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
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

/** Work that needs an advisor session: a briefing due, a question or check not yet given to one, or a stack's overview, which only takes a session nothing else needs. */
type Unit =
  | { kind: 'briefing'; b: BriefingRow; task: string; item: string; at: string }
  | { kind: 'consult'; x: ConsultRow; task: string | null; item: string; at: string }
  | { kind: 'check'; k: CheckRow; task: string; item: string; at: string }
  | { kind: 'overview'; o: OverviewRow; task: string; item: string; at: string };

/** How a unit's reason starts while every slot is busy: attention's [advisor-full] lists those, at once. */
const POOL_FULL = 'waiting for a free advisor session';

const unitKey = (u: Unit) => (u.kind === 'briefing' ? `B${u.b.id}` : u.kind === 'consult' ? `C${u.x.id}` : u.kind === 'check' ? `K${u.k.id}` : `O${u.o.id}`);
const unitRow = (u: Unit) => (u.kind === 'briefing' ? u.b : u.kind === 'consult' ? u.x : u.kind === 'check' ? u.k : u.o);

function unitWords(u: Unit): string {
  if (u.kind === 'briefing') return `your briefing on ${u.task}`;
  if (u.kind === 'consult') return `your question C${u.x.id} on ${u.item}`;
  if (u.kind === 'overview') return `the overview O${u.o.id} of the stack of ${u.task}`;
  return u.k.purpose === 'look' ? `its look K${u.k.id} at the PR's text for Q${u.k.question_id}` : `the check K${u.k.id} of your PR body for Q${u.k.question_id}`;
}

/** Whether the question a look is for waits for a review or CI, whose next commit may change the text. */
const takenBack = (db: DB, k: CheckRow): boolean => {
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', k.question_id);
  return qn?.status === 'waiting' && !heldByAdvice(qn);
};

function waitingUnits(db: DB, client: string): Unit[] {
  const out: Unit[] = [
    ...all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'queued' ORDER BY id", client)
      .map((b): Unit => ({ kind: 'briefing', b, task: b.task_id, item: `briefing:${b.task_id}`, at: b.created_at })),
    ...all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' AND advisor IS NULL ORDER BY id", client)
      .map((x): Unit => ({ kind: 'consult', x, task: x.task_id, item: x.item, at: x.asked_at })),
    ...all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE client = ? AND status = 'waiting' AND advisor IS NULL ORDER BY id", client)
      // A look follows the briefing, which the session writes first, and none is taken of a text that a review or CI holds.
      .filter((k) => k.purpose !== 'look' || ((k.second || ['written', 'skipped'].includes(latestBriefing(db, k.task_id)?.status ?? '')) && !takenBack(db, k)))
      .map((k): Unit => ({ kind: 'check', k, task: k.task_id, item: `pr-body:Q${k.question_id}`, at: k.requested_at })),
  ];
  const overviews = dueOverviews(db, client).flatMap((o): Unit[] => {
    const task = caseTask(db, o);
    return task ? [{ kind: 'overview', o, task: task.id, item: `overview:O${o.id}`, at: o.due_at! }] : [];
  });
  return [...out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)), ...overviews];
}

/** Whether what gives a piece of work to its session is still to be typed there. */
const untyped = (db: DB, key: string): boolean => ['case', key[0] === 'C' ? 'consult' : key[0] === 'O' ? 'overview' : 'check'].some((kind) =>
  !!one(db, "SELECT 1 FROM handoffs WHERE (trigger_key = ?1 OR trigger_key LIKE ?1 || '#%') AND status = 'pending'", `${kind}:${key}`));

/** The work that sessions were given and, at a usage limit, have still to be told of. */
function untoldUnits(db: DB, client: string): Unit[] {
  return ([
    ...all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id", client).map((b): Unit => ({ kind: 'briefing', b, task: b.task_id, item: `briefing:${b.task_id}`, at: b.created_at })),
    ...all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL ORDER BY id", client).map((x): Unit => ({ kind: 'consult', x, task: x.task_id, item: x.item, at: x.asked_at })),
    ...all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL ORDER BY id", client).map((k): Unit => ({ kind: 'check', k, task: k.task_id, item: `pr-body:Q${k.question_id}`, at: k.requested_at })),
    ...givenOverviews(db, 'client', client).map((o): Unit => ({ kind: 'overview', o, task: o.case_task!, item: `overview:O${o.id}`, at: o.given_at! })),
  ] satisfies Unit[]).filter((u) => untyped(db, unitKey(u)));
}

/**
 * Moves one workspace's advisors along. Briefings in progress fail when their
 * session does; a written one holds its session until its turn ends, which
 * is when its proposals are in. Standby beyond what the pool keeps ends.
 * Then each briefing due, question, and check goes, oldest first, to the
 * session serving its task (or idea), else to a standby session, else to a
 * free slot in a fresh session; one that cannot be placed waits without
 * holding up the rest. Then standby is refilled, the
 * memory-maker is started, given proposals, or ended, and what was given to
 * each session is typed into it when it is free.
 */
export function driveAdvisor(c: Ctx, client: string, skip: ReadonlySet<string> = new Set()): void {
  const db = c.db;
  skipSurveys(c, client);
  endAtLimit(c, client);
  dropWaits(c, client);
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id", client)) checkInProgress(c, b);
  // One put back in the queue goes once a newer round's is due, whom skip and the approval show only the latest.
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'queued' ORDER BY id", client)) {
    const last = latestBriefing(db, b.task_id)!;
    if (last.id !== b.id) setBriefing(db, b, 'failed', `round ${last.round}'s briefing replaced it`);
  }
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'written' AND done_at IS NULL AND deleted_at IS NULL ORDER BY id", client)) memoryDone(c, b);
  requestLooks(db, client);
  for (const k of waitingLooks(db, 'client', client)) {
    const b = latestBriefing(db, k.task_id);
    const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', k.question_id);
    if (!k.second && (!b || b.status === 'failed' || b.status === 'off')) dropLook(db, k, `no briefing: ${b?.reason ?? 'it is gone'}`);
    else if (qn && qn.status !== 'open' && qn.status !== 'waiting' && qn.approved_doc === null) dropLook(db, k, 'the text it was for goes back to its author');
  }
  settleConversations(c, client);
  settleOverviews(c, client);
  trimStandby(c, client);
  for (const u of waitingUnits(db, client)) {
    if (skip.has(unitKey(u))) continue;
    try {
      place(c, client, u);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
      failUnit(c, u, `Callboard could not give it to an advisor: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  refillStandby(c, client);
  driveMemory(c, client);
  deliverOwn(c, client);
}

/**
 * Ends each session of the workspace's advisor, and its memory-maker, that
 * found its account at a usage limit, and notes the limit: the work goes back
 * to the queue and waits there, since a reset can be days away and a session
 * holds memory. One the developer typed into stays theirs.
 */
function endAtLimit(c: Ctx, client: string): void {
  const db = c.db;
  const mm = memoryMakerOf(db, client);
  for (const p of [...advisorsOf(db, client), ...(mm ? [mm] : [])]) {
    const launch = q.latestLaunch(db, p.id);
    if (!launch || !LIVE.includes(launch.status) || p.status !== 'running') continue;
    const e = turnError(db, p, launch);
    let says = e?.of === 'limit' ? e.error : null;
    if (!says && p.harness === 'agy') {
      const info = c.stuck?.() ? null : unlessStuck(() => c.adapter.inspect(launch.adapter_ref), null);
      if (info?.alive && info.tag === p.adapter_tag && info.launchId === launch.id) says = agyQuotaLimit(info.screen);
    }
    if (!says) continue;
    // The menu can stay on the screen of a session that is not ended, past the reset too: each session's is noted once.
    const seen = `L${launch.id}: ${says}`;
    if (e?.of === 'limit') noteLimit(db, client, p, says, e.at);
    else if (!one(db, "SELECT 1 FROM events WHERE kind = 'advisor-limit' AND participant_id = ? AND detail = ?", p.id, seen)) {
      tx(db, () => {
        logEvent(db, 'advisor-limit', seen, { task: p.task_id, participant: p.id });
        noteLimit(db, client, p, says, now());
      });
    }
    if (!typedHold(db, p)) endAdvisorSession(c, p, launch, `its account is at a usage limit: ${says}`);
  }
}

/**
 * While none of the workspace's advisor sessions can work, a launch that waits
 * for memory waits no more: memory that frees would start a session that can do
 * nothing. What it was for goes back to the queue, and the memory-maker is
 * launched anew when work goes on.
 */
function dropWaits(c: Ctx, client: string): void {
  const db = c.db;
  const down = advisorDown(db, client);
  if (!down) return;
  const mm = memoryMakerOf(db, client);
  for (const p of [...advisorsOf(db, client), ...(mm ? [mm] : [])]) {
    if (!waitOf(db, p.id)) continue;
    const why = downWords(down);
    tx(db, () => {
      dropWait(db, p.id);
      for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' AND launch_id IS NULL", p.id)) requeue(db, b, why);
      for (const x of all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE advisor = ? AND status = 'waiting' AND launch_id IS NULL", p.id)) handBack(db, 'consult', x.id, why);
      for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE advisor = ? AND status = 'waiting' AND launch_id IS NULL", p.id)) handBack(db, 'check', k.id, why);
      for (const o of givenOverviews(db, 'advisor', p.id)) if (o.launch_id === null) takeBack(db, o, why, true);
      logEvent(db, 'advisor-wait-dropped', `${p.agent_name} no longer waits to start: ${why}`, { task: p.task_id, participant: p.id });
    });
  }
}

/** A question or check given to a session back to wait for one, with what would have typed it there cancelled. */
function handBack(db: DB, kind: 'consult' | 'check', id: number, why: string): void {
  cancelOwn(db, kind === 'consult' ? `consult:C${id}` : `check:K${id}`, why);
  run(db, `UPDATE ${kind === 'consult' ? 'advisor_consults' : 'advisor_checks'} SET advisor = NULL, launch_id = NULL, reason = ? WHERE id = ?`, why, id);
}

/** Why the work of a session goes to another: it failed to start, or Callboard ended it for other work; null for neither. */
function passesOn(db: DB, launch: LaunchRow | undefined): string | null {
  if (failedToStart(db, launch)) return `L${launch!.id} did not start: ${failure(launch!).replace(/^L\d+: /, '')}`;
  return launch?.status === 'ended' ? `L${launch.id} was ended${launch.cause ? `: ${launch.cause}` : ''}` : null;
}

/** A briefing in progress fails when the task closed, its advisor is gone, or its session failed. It goes back to the queue when that did not start, was ended for other work, or exited. */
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
  const on = passesOn(db, launch);
  if (on) return passOn(db, b, on);
  if (['failed', 'superseded'].includes(launch.status)) {
    return setBriefing(db, b, 'failed', `the advisor's session L${launch.id} ${launch.status === 'failed' ? 'failed' : 'was abandoned'}${launch.cause ? `: ${launch.cause}` : ''}`);
  }
  if (launch.status === 'confirmed' && q.latestLaunch(db, p.id)?.id === launch.id && p.status === 'offline') {
    // It goes to a fresh session, as advisor restart would send it, unless sessions keep exiting on it.
    const tries = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM events WHERE kind = 'briefing-requeued' AND task_id = ? AND detail LIKE ?", b.task_id, `briefing B${b.id}: its advisor session exited%`)!.n;
    if (tries >= EXITED_RETRIES) return setBriefing(db, b, 'failed', `the advisor's session L${launch.id} exited before it wrote the briefing, as ${tries} sessions before it did`);
    requeue(db, b, `its advisor session L${launch.id} exited before writing it; it starts again in a fresh session`);
    logEvent(db, 'briefing-requeued', `briefing B${b.id}: its advisor session exited (L${launch.id}); it starts again in a fresh session`, { task: b.task_id });
  }
}

/** A briefing whose session failed to start, or was ended, back to the queue. */
function passOn(db: DB, b: BriefingRow, on: string): void {
  requeue(db, b, `its advisor session ${on}`);
  logEvent(db, 'briefing-requeued', `briefing B${b.id}: its advisor session ${on}; it goes to a fresh one`, { task: b.task_id });
}

/** Why what a launch was for goes to another session, when tmux refused it at once: it is recorded as failed, and the next try is set. */
function refusedStart(db: DB, r: StartResult): string | null {
  return r.outcome.startsWith('failed:') && r.launch ? passesOn(db, one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', r.launch)) : null;
}

/** How many sessions in a row may exit on one briefing before it fails instead of starting again. */
const EXITED_RETRIES = 2;

/** A briefing in progress back to wait for a session, which starts it afresh. */
function requeue(db: DB, b: BriefingRow, why: string): void {
  run(db, "UPDATE briefings SET status = 'queued', reason = ?, advisor = NULL, launch_id = NULL, started_at = NULL, case_dir = NULL, checkout = NULL WHERE id = ?", why, b.id);
  // The case it was handed goes with it: the next session gets one of its own.
  cancelOwn(db, `case:B${b.id}`, why);
}

/**
 * Whether a slot's session has exited by itself (crashed, killed, or ended by
 * hand): its launch was confirmed and the watcher found it gone. Such a
 * session is free, and what it held goes to a fresh one.
 */
function exitedSession(p: ParticipantRow, latest: LaunchRow | undefined): boolean {
  return !!latest && latest.status === 'confirmed' && p.status === 'offline';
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
  const launch = latest && LIVE.includes(latest.status) && !exitedSession(p, latest) ? latest : undefined;
  // A launch that waited for memory is made later, by the watcher: the first one since the row was written is its session.
  if (s && s.launch_id === null && latest && latest.requested_at >= s.assigned_at) {
    // A session's command that reads the advisor's status records nothing.
    if (!c.session) run(db, 'UPDATE advisor_sessions SET launch_id = ? WHERE participant = ?', latest.id, p.id);
    s.launch_id = latest.id;
  }
  const waiting = !!s && s.launch_id === null && !!waitOf(db, p.id);
  const ours = !!s && ((!!launch && s.launch_id === launch.id) || waiting);
  // A session that exited keeps its launch's last status until it is replaced: it is not live, and takes no work.
  const gone = ['offline', 'failed', 'ended'].includes(q.participant(db, p.id)?.status ?? 'ended');
  return { s, launch, ours, live: (!!launch && !gone) || waiting };
}

/** Why a slot's session cannot take other work now, or null when it is free. */
function busyReason(c: Ctx, p: ParticipantRow, besides?: 'an overview'): string | null {
  const db = c.db;
  const b = one<BriefingRow>(db, `SELECT * FROM briefings WHERE advisor = ? AND (status = 'briefing' OR (status = 'written' AND done_at IS NULL AND deleted_at IS NULL)) ORDER BY id LIMIT 1`, p.id);
  if (b) return b.status === 'briefing' ? `it is writing the briefing on ${b.task_id}` : `it is proposing what the briefing on ${b.task_id} taught it`;
  const x = one<{ id: number; item: string }>(db, "SELECT id, item FROM advisor_consults WHERE advisor = ? AND status = 'waiting' ORDER BY id LIMIT 1", p.id);
  if (x) return `it is answering your question C${x.id} on ${x.item}`;
  const k = one<{ id: number; question_id: number; purpose: string }>(db, "SELECT id, question_id, purpose FROM advisor_checks WHERE advisor = ? AND status = 'waiting' ORDER BY id LIMIT 1", p.id);
  if (k?.purpose === 'look') return `it is checking the PR's text for Q${k.question_id} (K${k.id})`;
  if (k) return `it is checking your PR body for Q${k.question_id} (K${k.id})`;
  const o = besides ? undefined : givenOverviews(db, 'advisor', p.id)[0];
  if (o) return `it is working on the overview O${o.id} of the stack of ${o.case_task}`;
  if (noticeWaits(db, p)) return 'it is about to be told of a signal Callboard refused';
  if (waitOf(db, p.id) && !besides) return 'its launch waits for memory';
  const held = typedHold(db, p);
  if (held) return `you typed into it at ${held.at}; release it to hand it back: callboard release ${p.id}`;
  return null;
}

/** Whether a session is busy only with an overview, which gives way to other work: nothing waits for one. */
const givesWay = (c: Ctx, p: ParticipantRow): boolean => givenOverviews(c.db, 'advisor', p.id).length > 0 && busyReason(c, p, 'an overview') === null;

/** Takes the overview a session works on back, for the work that replaces that session. */
function giveWay(c: Ctx, p: ParticipantRow, u: Unit): void {
  for (const o of givenOverviews(c.db, 'advisor', p.id)) takeBack(c.db, o, `${unitWords(u)} needed its session`, true);
}

/** The live session of the workspace's that serves this task (or, with no task, this item), if any. */
function serving(c: Ctx, client: string, task: string | null, item: string): ParticipantRow | undefined {
  for (const p of advisorsOf(c.db, client)) {
    const st = slotState(c, p);
    if (!st.ours || !st.live) continue;
    if (task ? st.s!.task_id === task : st.s!.task_id === null && st.s!.item === item) return p;
  }
  return undefined;
}

/**
 * A slot that can start a fresh session now. One with no session, while the
 * workspace's live sessions, in any slot, are fewer than advisor.max-sessions;
 * else the slot whose idle session started longest ago, those within the
 * maximum first, replaced so the count stays the same. Otherwise none, with
 * each session's reason: the pool is full.
 */
function freeSlot(c: Ctx, client: string): { slot: number } | { busy: string[] } {
  const db = c.db;
  const max = maxSessions(db, client);
  const vacant: number[] = [];
  const busy: string[] = [];
  for (let k = 1; k <= max; k++) {
    if (seatTaken(db, advisorIds(client, k))) {
      busy.push(`slot ${k}: its task ${advisorIds(client, k).task} is another's`);
      continue;
    }
    const p = seatOf(db, advisorIds(client, k));
    if (!p || !slotState(c, p).live) vacant.push(k);
  }
  const idle: { slot: number; at: string }[] = [];
  let live = 0;
  for (const p of advisorsOf(db, client)) {
    const st = slotState(c, p);
    if (!st.live) continue;
    live++;
    const why = busyReason(c, p) ?? (deliverable(c, p).ok ? null : deliverable(c, p).why);
    if (why) busy.push(`${p.agent_name}: ${why}`);
    else idle.push({ slot: slotOf(client, p), at: st.s?.assigned_at ?? '' });
  }
  if (vacant.length && live < max) return { slot: vacant[0]! };
  idle.sort((a, b) => Number(a.slot > max) - Number(b.slot > max) || (a.at < b.at ? -1 : 1));
  return idle.length ? { slot: idle[0]!.slot } : { busy };
}

/** Whether a slot's session is on standby: started with the memory and no case, and given no work yet. */
function onStandby(st: ReturnType<typeof slotState>): boolean {
  return st.ours && st.live && st.s?.item === 'standby';
}

/** What a pool session does now, for a rename that needs it ended: it waits on standby, is busy (why), or is done with what it had. */
export function poolSession(c: Ctx, p: ParticipantRow): { state: 'standby' | 'done' } | { state: 'busy'; why: string } {
  const why = busyReason(c, p);
  if (why) return { state: 'busy', why };
  return { state: onStandby(slotState(c, p)) ? 'standby' : 'done' };
}

/** The workspace's standby sessions that work can take now (not typed into), those ready at their prompt first, then the oldest. */
function standbySessions(c: Ctx, client: string): ParticipantRow[] {
  return advisorsOf(c.db, client)
    .map((p) => ({ p, st: slotState(c, p) }))
    .filter((x) => onStandby(x.st) && !typedHold(c.db, x.p))
    .map((x) => ({ ...x, ready: deliverable(c, x.p).ok }))
    .sort((a, b) => Number(b.ready) - Number(a.ready) || (a.st.s!.assigned_at < b.st.s!.assigned_at ? -1 : 1))
    .map((x) => x.p);
}

/** Every live standby session of every workspace, oldest first: those shed first when memory runs short. One the developer typed into is theirs until released, and is never shed. */
function allStandby(c: Ctx): { p: ParticipantRow; launch: LaunchRow; client: string }[] {
  const out: { p: ParticipantRow; launch: LaunchRow; client: string; at: string }[] = [];
  for (const { client } of all<{ client: string }>(c.db, "SELECT DISTINCT client FROM initiatives WHERE lifecycle = 'advisor' ORDER BY client")) {
    for (const p of advisorsOf(c.db, client)) {
      const st = slotState(c, p);
      if (onStandby(st) && st.launch && !typedHold(c.db, p)) out.push({ p, launch: st.launch, client, at: st.s!.assigned_at });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : 1));
}

/**
 * Gives one unit to a standby session: its case written and checked out,
 * then handed to the session as a prompt, which it reads with the memory it
 * already holds. A question or check follows as its own prompt, after it.
 */
function takeStandby(c: Ctx, client: string, p: ParticipantRow, u: Unit, task: TaskRow | undefined): void {
  const db = c.db;
  let made: { caseDir: string | null; checkout: string | null; commit: string | null; round: number } = { caseDir: null, checkout: null, commit: null, round: 0 };
  if (task) {
    try {
      const at = caseCommit(c, task, u);
      made = { ...prepareCase(db, client, task, at.commit, at.round, !!at.unstarted), commit: at.commit, round: at.round };
    } catch (e) {
      return failUnit(c, u, `Callboard could not prepare its case: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const st = slotState(c, p);
  const launch = st.launch ?? null;
  const since = launch?.started_at ?? launch?.requested_at ?? '';
  const changed = !!one(db, 'SELECT 1 FROM advisor_memory_log WHERE client = ? AND at >= ?', client, since);
  const at = now();
  const slotTask = q.task(db, p.task_id)!;
  const key = unitKey(u);
  const caseOf = task && made.caseDir && made.checkout && made.commit ? caseCtx(db, task, made.commit, made.round, made.caseDir, made.checkout) : null;
  tx(db, () => {
    run(db, `UPDATE advisor_sessions SET task_id = ?, item = ?, case_dir = ?, checkout = ?, commit_sha = ?, round = ?, assigned_at = ? WHERE participant = ?`,
      task?.id ?? null, u.item, made.caseDir, made.checkout, made.commit, made.round, at, p.id);
    // The prompt below tells it Callboard may post the briefing on the PR: only a briefing written under that prompt may be posted.
    if (u.kind === 'briefing') {
      setBriefing(db, u.b, 'briefing', null, {
        advisor: p.id, case_dir: made.caseDir, checkout: made.checkout, started_at: at, launch_id: launch?.id ?? null, ...(caseOf ? { audience: 'pr' as const } : {}),
      });
    }
  });
  createHandoff(db, slotTask, assignmentKey(db, `case:${key}`), 'advisor-case', p, 0, (id) => takePrompt({
    id, client, agentName: p.agent_name, memoryNow: changed ? notesOf(db, client) : null,
    case: u.kind === 'briefing' && caseOf && task
      ? { ...caseOf, draft: draftPath(made.caseDir!), forDocs: forDocsPath(made.caseDir!), kind: briefingKind(db, task) }
      : null,
    conversation: u.kind === 'briefing' ? null : { item: u.item, caseOf },
  }));
  logEvent(db, 'advisor-standby-taken', `${p.agent_name} takes ${key} (${u.item}) from standby`, { task: u.task, participant: p.id });
  c.out(`${u.item}: ${p.agent_name} takes it from standby`);
  if (u.kind !== 'briefing') assign(c, u, q.participant(db, p.id)!);
}

/** When standby was last shed for memory: it is not refilled for a while after, so it does not start and end over and over. */
const STANDBY_SHED_AT = 'advisor_standby_shed_at';
export const STANDBY_PAUSE_MS = 10 * 60_000;

/** Why the machine has no room for a session that only waits: a launch waits for memory, or memory or pressure is past its threshold. A launch that waits only on its workspace's session limit, or has room now, says nothing of memory. Null when it has room. The machine is one, so a launch of any workspace counts, but only one of `client`, whose record and status say this, is named. */
function memoryShort(db: DB, client: string): string | null {
  const w = heldLaunches(db).find((x) => !x.until && isShort(x.gate.reasons));
  if (w) return w.client === client ? `${w.p.id} waits to start: ${waitText([w])}` : 'a launch in another workspace waits for memory';
  const t = globalThresholds(db);
  const mem = readMemory();
  if (mem.available !== null && mem.available < t.minAvailable) return 'memory is below resources.min-available';
  if (mem.pressure !== null && mem.pressure > t.maxPressure) return 'memory pressure is above resources.max-pressure';
  return null;
}

/**
 * Standby yields to work: while a launch waits for memory, or the machine is
 * short of it, one standby session of any workspace is ended each pass, the
 * oldest first.
 */
export function shedStandby(c: Ctx): void {
  const sb = allStandby(c)[0];
  const why = sb && memoryShort(c.db, sb.client);
  if (!why) return;
  endAdvisorSession(c, sb.p, sb.launch, `on standby; ended to free memory (${why})`);
  run(c.db, 'DELETE FROM advisor_sessions WHERE participant = ?', sb.p.id);
  setSetting(c.db, STANDBY_SHED_AT, now());
  logEvent(c.db, 'advisor-standby-shed', `${sb.p.agent_name} of ${sb.client} was on standby; ended to free memory: ${why}`, { task: sb.p.task_id, participant: sb.p.id });
  c.out(`${sb.p.id}: on standby, ended to free memory (${why})`);
}

/** Why standby is not refilled now, or null when it may be. */
function refillBlocked(c: Ctx, client: string): string | null {
  const db = c.db;
  if (valueOf(prefsFor(db, { client }), 'advisor') === 'off') return 'the advisor is off for this workspace';
  if (!q.initiative(db, advisorIds(client).initiative)) return 'the advisor is not set up yet';
  const prof = resolveProfile(db, client, advisorSettings(db, client).harness);
  if (!prof.ok) return prof.problem!;
  const down = advisorDown(db, client);
  if (down) return downWords(down);
  const short = memoryShort(db, client);
  if (short) return short;
  // Work goes first: a waiting launch with room starts later in the pass, and standby starting before it would put it off.
  const next = heldLaunches(db).find((x) => !x.until && x.gate.ok && !deferring(x.task));
  if (next) return `${next.client === client ? next.p.id : 'a launch in another workspace'} is about to start`;
  const shed = getSetting(db, STANDBY_SHED_AT, '');
  if (shed && nowMs() - Date.parse(shed) < STANDBY_PAUSE_MS) return `standby was ended to free memory ${ago(shed)}`;
  // One launch at a time, as the watcher starts waiting ones, so the memory a new session takes shows before the next is judged.
  if (one(db, "SELECT 1 FROM launches WHERE status IN ('requested', 'started')")) return 'another launch is starting';
  return null;
}

/**
 * How many of the workspace's sessions stay on standby: advisor.standby, within
 * what advisor.max-sessions leaves beside the sessions serving work, and none
 * while the advisor is off for the workspace; and those on standby now, oldest
 * first.
 */
function standbyTarget(c: Ctx, client: string): { want: number; on: { p: ParticipantRow; st: ReturnType<typeof slotState> }[] } {
  const db = c.db;
  const live = advisorsOf(db, client).map((p) => ({ p, st: slotState(c, p) })).filter((x) => x.st.live);
  const on = live.filter((x) => onStandby(x.st)).sort((a, b) => (a.st.s!.assigned_at < b.st.s!.assigned_at ? -1 : 1));
  const serving = live.length - on.length;
  const want = valueOf(prefsFor(db, { client }), 'advisor') === 'off' ? 0 : Math.max(0, Math.min(standbyWanted(db, client), maxSessions(db, client) - serving));
  return { want, on };
}

/**
 * Ends the standby sessions beyond the target (advisor.standby or
 * advisor.max-sessions was lowered, or the advisor turned off), the oldest
 * first, before any work is placed, so no work takes a session the pool has
 * no room for. One the developer typed into stays theirs until released.
 */
function trimStandby(c: Ctx, client: string): void {
  const db = c.db;
  const { want, on } = standbyTarget(c, client);
  if (on.length <= want) return;
  const why = advisorLaned(db, client)
    ? `on standby, which a workspace in its lane does not keep: a standby session's lane is fixed when it starts, so it would not hold the checkout of the work it took`
    : `on standby beyond the ${want} the pool keeps (advisor.standby ${standbyWanted(db, client)}, advisor.max-sessions ${maxSessions(db, client)})`;
  for (const x of on.filter((x) => x.st.launch && !typedHold(db, x.p)).slice(0, on.length - want)) {
    endAdvisorSession(c, x.p, x.st.launch!, why);
    run(db, 'DELETE FROM advisor_sessions WHERE participant = ?', x.p.id);
    logEvent(db, 'advisor-standby-retired', `${x.p.agent_name} of ${client} was ${why}; ended`, { task: x.p.task_id, participant: x.p.id });
    c.out(`${x.p.id}: ${why}, ended`);
  }
}

/**
 * Keeps the workspace's standby at its target: starts one session, in a slot
 * with none, each pass while fewer wait, within the machine's launch gate,
 * only for a workspace whose advisor is set up and on.
 */
function refillStandby(c: Ctx, client: string): void {
  const db = c.db;
  const { want, on } = standbyTarget(c, client);
  if (on.length >= want || refillBlocked(c, client)) return;
  for (let k = 1; k <= maxSessions(db, client); k++) {
    if (seatTaken(db, advisorIds(client, k))) continue;
    const p = seatOf(db, advisorIds(client, k));
    if (p && slotState(c, p).live) continue;
    startStandby(c, client, k);
    return;
  }
}

/** Starts a slot's session on standby: its notes loaded, no case. Never waits for memory: standby only starts when there is room. */
function startStandby(c: Ctx, client: string, slot: number, by: 'callboard' | 'developer' = 'callboard'): string {
  const db = c.db;
  const p = ensureAdvisor(db, client, slot);
  const task = q.task(db, p.task_id)!;
  if (!launchGate(db, task).ok) return 'no room on the machine';
  const latest = q.latestLaunch(db, p.id);
  if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, 'replaced by a session on standby');
  dropWait(db, p.id);
  const home = advisorHome(client);
  mkdirSync(home, { recursive: true });
  const at = now();
  tx(db, () => {
    run(db, `INSERT INTO advisor_sessions (participant, client, task_id, item, case_dir, checkout, commit_sha, round, assigned_at, launch_id) VALUES (?, ?, NULL, 'standby', NULL, NULL, NULL, 0, ?, NULL)
             ON CONFLICT(participant) DO UPDATE SET client = excluded.client, task_id = NULL, item = 'standby', case_dir = NULL, checkout = NULL, commit_sha = NULL, round = 0,
             assigned_at = excluded.assigned_at, launch_id = NULL`, p.id, client, at);
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", home, p.id);
  });
  const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, by === 'developer' ? { via: 'start' } : { via: 'watcher', by: { by: 'callboard' } });
  if (r.outcome.startsWith('started')) {
    run(db, 'UPDATE advisor_sessions SET launch_id = ? WHERE participant = ?', r.launch, p.id);
    logEvent(db, 'advisor-standby', `${p.agent_name} starts on standby (L${r.launch})`, { task: p.task_id, participant: p.id });
    c.out(`${p.id}: starts on standby (${r.outcome})`);
  } else {
    // A launch that would wait is not kept: standby never waits for memory.
    dropWait(db, p.id);
    run(db, 'DELETE FROM advisor_sessions WHERE participant = ?', p.id);
  }
  return r.outcome;
}

/** Whether the advisor answers about this task's items, or (with no task) the workspace's. */
function onFor(db: DB, client: string, task: TaskRow | undefined): boolean {
  return task ? advisorOn(db, task) : valueOf(prefsFor(db, { client }), 'advisor') !== 'off';
}

function noteWait(c: Ctx, u: Unit, why: string): void {
  if (u.kind === 'overview') return noteOverview(c.db, u.o, why);
  const table = u.kind === 'briefing' ? 'briefings' : u.kind === 'consult' ? 'advisor_consults' : 'advisor_checks';
  const row = u.kind === 'briefing' ? u.b : u.kind === 'consult' ? u.x : u.k;
  if (row.reason !== why) run(c.db, `UPDATE ${table} SET reason = ? WHERE id = ?`, why, row.id);
}

function failUnit(c: Ctx, u: Unit, why: string): void {
  if (u.kind === 'briefing') return setBriefing(c.db, u.b, 'failed', why);
  if (u.kind === 'consult') return failConsult(c.db, u.x, why);
  if (u.kind === 'overview') return overviewLost(c.db, u.o, why);
  failCheck(c.db, u.k, why);
}

function failConsult(db: DB, x: ConsultRow, why: string): void {
  run(db, "UPDATE advisor_consults SET status = 'failed', reason = ? WHERE id = ?", why, x.id);
  logEvent(db, 'advisor-consult-failed', `C${x.id} on ${x.item}: ${why}`, { task: x.task_id });
  cancelOwn(db, `consult:C${x.id}`, why);
  cancelOwn(db, `case:C${x.id}`, why);
}

function failCheck(db: DB, k: CheckRow, why: string): void {
  run(db, "UPDATE advisor_checks SET status = 'failed', reason = ?, done_at = ? WHERE id = ?", why, now(), k.id);
  logEvent(db, 'advisor-check-failed', `K${k.id} on Q${k.question_id}: ${why}`, { task: k.task_id });
  cancelOwn(db, `check:K${k.id}`, why);
  cancelOwn(db, `case:K${k.id}`, why);
}

/** Cancels the handoff that would give a question or check to an advisor, wherever it waits. */
export function cancelOwn(db: DB, key: string, why: string): void {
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
  const down = advisorDown(db, client);
  // At a limit no session can take it, one that runs or is on standby either.
  if (down?.kind === 'limit') return noteWait(c, u, downWords(down));
  const target = serving(c, client, u.task, u.item);
  // The check of an overview after a briefing is for the session that read the change, and for no other.
  if (u.kind === 'overview' && u.o.why === 'briefing' && target?.id !== latestBriefing(db, u.task)?.advisor) return takeBack(db, u.o, 'the session that read the change is gone', false);
  if (target) {
    const given = u.kind === 'overview' ? [] : givenOverviews(db, 'advisor', target.id);
    if (given.length) {
      // Told of the overview, its session works on it and would take this up only after: a fresh one starts at once.
      // Not told yet, it keeps its case, and the overview goes behind this, whatever else the session has to do first.
      const told = given.some((o) => !untyped(db, `O${o.id}`));
      // While no session starts, the one that works on it is not ended for one that could not.
      const alone = !down && givesWay(c, target);
      // Nor is this put behind the overview there: it stays in line, for that session once it is done, or a fresh one once they start.
      if (down && told && givesWay(c, target)) return noteWait(c, u, downWords(down));
      if (alone || !told) giveWay(c, target, u);
      if (alone && (told || u.kind === 'briefing')) return startFresh(c, client, slotOf(client, target), u, task);
    }
    if (u.kind === 'consult' || (u.kind === 'check' && u.k.second) || (u.kind === 'overview' && u.o.why !== 'briefing')) {
      const why = staleCase(c, target, task) && (writing(db, target) ?? (waitOf(db, target.id) ? null : busyReason(c, target) ?? (deliverable(c, target).ok ? null : deliverable(c, target).why)));
      if (why) return noteWait(c, u, `waiting for ${target.agent_name}, which reads an earlier commit of ${u.task}, to be free to read the latest: ${why}`);
    }
    if (u.kind !== 'briefing') return assign(c, u, target);
    // A new briefing on a task a session serves replaces that session once it is free: one session per task, so one checkout.
    const why = busyReason(c, target) ?? (deliverable(c, target).ok ? null : deliverable(c, target).why);
    if (why) return noteWait(c, u, `waiting for ${target.agent_name}, which serves ${u.task}, to be free: ${why}`);
    if (down) return noteWait(c, u, downWords(down));
    return startFresh(c, client, slotOf(client, target), u, task);
  }
  // In a lane, work with a checkout goes to a fresh session, whose lane binds it; a standby session's lane was fixed before the checkout existed.
  const standby = task && advisorLaned(db, client) ? undefined : standbySessions(c, client)[0];
  if (standby) return takeStandby(c, client, standby, u, task);
  if (down) return noteWait(c, u, downWords(down));
  const free = freeSlot(c, client);
  const yields = 'busy' in free && u.kind !== 'overview' ? advisorsOf(db, client).find((p) => slotState(c, p).live && givesWay(c, p)) : undefined;
  if (yields) {
    giveWay(c, yields, u);
    return startFresh(c, client, slotOf(client, yields), u, task);
  }
  if ('busy' in free) return noteWait(c, u, `${POOL_FULL}: all ${free.busy.length} are busy (${free.busy.join('; ')})`);
  startFresh(c, client, free.slot, u, task);
}

/** The task's latest converged round, by its review thread and the developer's verdicts; null for a task with none. */
function convergedAt(db: DB, task: TaskRow): { commit: string; round: number } | null {
  try {
    const conv = latestConverged(withVerdicts(db, task.id, readThread(task.repo, task.branch)));
    return conv ? { commit: conv.commit, round: conv.n } : null;
  } catch {
    return null; // No thread: a solo task, or one not started.
  }
}

/** The commit a fresh session reads for a unit: the briefing's, the checked text's, the latest convergence, or the branch's head. */
function caseCommit(c: Ctx, task: TaskRow, u: Unit): { commit: string; round: number; unstarted?: boolean } {
  if (u.kind === 'briefing') return { commit: u.b.commit_sha, round: u.b.round };
  if (u.kind === 'check') {
    const qn = one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ?', u.k.question_id);
    const conv = convergedAt(c.db, task);
    if (qn?.commit_sha) return { commit: qn.commit_sha, round: briefingAt(c.db, task.id, qn.commit_sha)?.round ?? (conv?.commit === qn.commit_sha ? conv.round : 0) };
  }
  // Not the commit last briefed: once the PR is open, later rounds converge with no briefing.
  const conv = convergedAt(c.db, task);
  if (conv) return conv;
  try {
    return { commit: git(task.repo, ['rev-parse', '--verify', `${task.branch}^{commit}`]).trim(), round: 0 };
  } catch {
    // A task not started yet has no branch (task add only reserves its name): the advisor reads the base, the code the task will change.
    return { commit: git(task.repo, ['rev-parse', '--verify', `${task.base || 'HEAD'}^{commit}`]).trim(), round: 0, unstarted: true };
  }
}

/** The commit the task's review converged on since the session serving it read its case, or null. */
function staleCase(c: Ctx, p: ParticipantRow, task: TaskRow | undefined): { from: string; to: string; round: number } | null {
  const s = one<SessionRow>(c.db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  if (!s?.commit_sha || !task || s.task_id !== task.id) return null;
  const conv = convergedAt(c.db, task);
  return conv && conv.commit !== s.commit_sha ? { from: s.commit_sha, to: conv.commit, round: conv.round } : null;
}

const writing = (db: DB, p: ParticipantRow): string | null => {
  const b = one<{ task_id: string }>(db, "SELECT task_id FROM briefings WHERE advisor = ? AND status = 'briefing'", p.id);
  return b ? `it is writing the briefing on ${b.task_id}` : null;
};

/**
 * Brings the case and checkout of a session that serves a task to the latest
 * converged commit, before it is given a question about it (place waits
 * until it is free for that). What moved, for the question's prompt; null
 * when nothing did, or the session has yet to start and reads it then.
 */
function refreshCase(c: Ctx, p: ParticipantRow, client: string, task: TaskRow | undefined): { from: string; to: string; round: number } | null {
  const moved = staleCase(c, p, task);
  if (!moved || !task) return null;
  prepareCase(c.db, client, task, moved.to, moved.round);
  run(c.db, 'UPDATE advisor_sessions SET commit_sha = ?, round = ? WHERE participant = ?', moved.to, moved.round, p.id);
  return waitOf(c.db, p.id) ? null : moved;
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
      made = { ...prepareCase(db, client, task, at.commit, at.round, !!at.unstarted), commit: at.commit, round: at.round };
    } catch (e) {
      return failUnit(c, u, `Callboard could not prepare its case: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const latest = q.latestLaunch(db, p.id);
  if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, `replaced by a fresh session for ${u.kind === 'briefing' ? `the briefing on ${u.task}` : u.item}`);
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
  const on = refusedStart(db, r);
  if (on) return noteWait(c, u, `its advisor session ${on}; it goes to a fresh session`);
  if (!r.outcome.startsWith('started') && !r.outcome.startsWith('waiting:')) return failUnit(c, u, `the advisor's launch was ${r.why ?? r.outcome}`);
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
  const on = refusedStart(c.db, r);
  if (on) return passOn(c.db, b, on);
  setBriefing(c.db, b, 'failed', `the advisor's launch was ${r.why ?? r.outcome}`);
}

/** Gives a question or a check to a slot's session: recorded on it, and a handoff that types it in when the session is free. */
function assign(c: Ctx, u: Unit, p: ParticipantRow): void {
  const db = c.db;
  if (u.kind === 'briefing') return;
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const slotTask = q.task(db, p.task_id)!;
  const task = u.task ? q.task(db, u.task) : undefined;
  const author = task ? authorOf(db, task.id) : undefined;
  const client = advisorWorkspace(db, p)!;
  let moved: ReturnType<typeof refreshCase> = null;
  if (u.kind === 'consult' || (u.kind === 'overview' ? u.o.why !== 'briefing' : u.k.second)) {
    try {
      moved = refreshCase(c, p, client, task);
    } catch (e) {
      return failUnit(c, u, `Callboard could not bring its case up to date: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  const dir = s?.case_dir ?? advisorHome(client);
  mkdirSync(dir, { recursive: true });
  if (u.kind === 'overview') return assignOverview(c, u.o, p, { task: u.task, slotTask, dir, launch: s?.launch_id ?? null, moved: !!moved });
  // In a lane, advisor item is refused: the item goes in a file beside the answer, where the lane binds the session's case or directory.
  // A copy as of now; a question typed into a session after the item changed reads it as it was, like the case.
  let itemFile: string | null = null;
  if (harnessLaned(db, client, p.harness)) {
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
      id, cid: u.x.id, item, task: u.task, question: u.x.question ?? '', answerFile: join(dir, `answer-C${u.x.id}.md`), canAsk: author ? task!.id : null, itemFile, moved,
    }));
    logEvent(db, 'advisor-consult', `C${u.x.id} on ${u.x.item} given to ${p.agent_name}`, { task: u.task, participant: p.id });
    return;
  }
  run(db, 'UPDATE advisor_checks SET advisor = ?, launch_id = ?, reason = NULL WHERE id = ?', p.id, s?.launch_id ?? null, u.k.id);
  createHandoff(db, slotTask, assignmentKey(db, `check:K${u.k.id}`), 'advisor-check', p, 0, (id) => {
    const a = { id, kid: u.k.id, question: u.k.question_id, task: u.k.task_id, author: author?.agent_name ?? 'the author', findingsFile: join(dir, `check-K${u.k.id}.md`), itemFile };
    return u.k.second ? secondLookPrompt({ ...a, ...secondRead(db, u.k), moved: !!moved, stack: !!overviewOf(db, u.k.task_id) })
      : u.k.purpose === 'look' ? lookPrompt({ ...a, alone: latestBriefing(db, u.k.task_id)?.status === 'skipped' }) : checkPrompt({ ...a, canAsk: !!author });
  });
  logEvent(db, 'advisor-check', `K${u.k.id} on Q${u.k.question_id} given to ${p.agent_name}`, { task: u.task, participant: p.id });
}

/** Gives a stack's overview to a session: the stack's files written now, which its answer names, and the prompt to work from them. */
function assignOverview(c: Ctx, o: OverviewRow, p: ParticipantRow, a: { task: string; slotTask: TaskRow; dir: string; launch: number | null; moved: boolean; again?: string }): void {
  const db = c.db;
  let r: ReturnType<typeof takeReading>;
  try {
    r = takeReading(db, a.task, a.dir, p.id);
  } catch (e) {
    return overviewLost(db, o, `Callboard could not write the stack for it: ${(e as Error).message.split('\n')[0]}`);
  }
  giveOverview(db, o, a.task, p.id, a.launch);
  createHandoff(db, a.slotTask, assignmentKey(db, `overview:O${o.id}`), 'advisor-overview', p, 0, (id) => overviewPrompt({
    id, oid: o.id, reading: r.reading, version: r.version, task: a.task, dir: a.dir, svg: r.svg, after: o.why === 'briefing', asked: o.why === 'asked', moved: a.moved, again: a.again ?? null,
  }));
}

/** callboard stack submit and stack same, from the session that has the overview. */
export function ingestStack(c: Ctx, d: Record<string, unknown>): void {
  ingestOverview(c, d, (o, participant, why) => {
    const db = c.db;
    const p = q.participant(db, participant)!;
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
    if (!s?.task_id || !s.case_dir) return takeBack(db, o, 'its session has no case any more', true);
    assignOverview(c, o, p, { task: s.task_id, slotTask: q.task(db, p.task_id)!, dir: s.case_dir, launch: s.launch_id, moved: false, again: why });
  });
}

/** An overview its session cannot answer any more goes to another; one it stopped on without an answer is asked for once more. */
function settleOverviews(c: Ctx, client: string): void {
  const db = c.db;
  for (const o of givenOverviews(db, 'client', client)) {
    const p = q.participant(db, o.advisor!);
    const st = p ? slotState(c, p) : undefined;
    // One whose session did not start, or that Callboard ended, waits for another: no session came to nothing on it.
    const on = p && !(o.launch_id === null && waitOf(db, p.id)) ? passesOn(db, o.launch_id === null ? q.latestLaunch(db, p.id) : one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', o.launch_id)) : null;
    if (on) {
      takeBack(db, o, `its advisor session ${on}`, true);
      continue;
    }
    if (!p || !st!.ours || !st!.live || exitedSession(p, q.latestLaunch(db, p.id)) || (o.launch_id !== null && st!.launch !== undefined && st!.launch.id !== o.launch_id)) {
      overviewLost(db, o, 'its session ended before it handed one in');
      continue;
    }
    if (o.launch_id === null && st!.s?.launch_id) run(db, 'UPDATE overviews SET launch_id = ? WHERE id = ?', st!.s.launch_id, o.id);
    if (nowMs() - Date.parse(o.given_at!) < FLAG_AFTER_MS || waitOf(db, p.id) || untyped(db, `O${o.id}`)) continue;
    const ev = eventState(db, p);
    if (ev.state === 'idle' && !!ev.at && ev.at > o.given_at!) overviewLost(db, o, 'its session stopped without handing one in');
  }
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
    // A session that exited by itself hands its question or check on to a fresh session, as advisor restart does.
    // So does one that did not start, or that Callboard ended for other work.
    const own = p && (u.row.launch_id === null ? q.latestLaunch(db, p.id) : one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', u.row.launch_id));
    const why = p && exitedSession(p, q.latestLaunch(db, p.id)) ? 'exited' : u.row.launch_id === null && waitOf(db, p?.id ?? '') ? null : passesOn(db, own);
    if (p && why) {
      const key = u.kind === 'consult' ? `consult:C${u.row.id}` : `check:K${u.row.id}`;
      cancelOwn(db, key, `its advisor session ${why}`);
      run(db, `UPDATE ${u.kind === 'consult' ? 'advisor_consults' : 'advisor_checks'} SET advisor = NULL, launch_id = NULL, reason = ? WHERE id = ?`,
        `its advisor session ${why}; it goes to a fresh session`, u.row.id);
      logEvent(db, `advisor-${u.kind}-requeued`, `${key.split(':')[1]}: its advisor session ${p.agent_name} ${why}; it goes to a fresh session`, { task: u.row.task_id, participant: p.id });
      continue;
    }
    const gone = !p || !st!.ours || !st!.live || (u.row.launch_id !== null && st!.launch !== undefined && st!.launch.id !== u.row.launch_id);
    if (gone) {
      const why = `the advisor's session ended before it ${u.kind === 'consult' ? 'answered; ask again' : u.row.purpose === 'look' ? "finished its look at the PR's text" : 'finished the check; approve again, or approve anyway'}`;
      if (u.kind === 'consult') failConsult(db, u.row, why);
      else failCheck(db, u.row, why);
      continue;
    }
    if (u.row.launch_id === null && st!.s?.launch_id) run(db, `UPDATE ${u.kind === 'consult' ? 'advisor_consults' : 'advisor_checks'} SET launch_id = ? WHERE id = ?`, st!.s.launch_id, u.row.id);
  }
}

/** Types what was given to the workspace's sessions (cases, questions, checks, proposals) into them, each when its session is free; and records their receipts. */
function deliverOwn(c: Ctx, client: string): void {
  const db = c.db;
  const mm = memoryMakerOf(db, client);
  for (const p of [...advisorsOf(db, client), ...(mm ? [mm] : [])]) {
    const task = q.task(db, p.task_id);
    if (!task) continue;
    settleHandoffs(c, task);
    dropStaleNotices(db, p);
    for (const h of all<HandoffRow>(db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'pending' ORDER BY id", task.id)) sendHandoff(c, task, h);
  }
}

/** How long before a survey still on the screen is skipped again. */
const SURVEY_AGAIN_MS = 10 * 60_000;

/**
 * Skips agy's survey where it covers the input box of one of the workspace's
 * sessions, which would otherwise never be typed into again: a launch turns
 * it off (agyLaunch), but not in a session started before that, nor in an
 * agy that shows it all the same. Only the survey exactly as known, in a
 * session whose turn is over and which nobody typed into, and once in ten
 * minutes, so one that stays is not pressed on every pass.
 */
function skipSurveys(c: Ctx, client: string): void {
  const db = c.db;
  const mm = memoryMakerOf(db, client);
  for (const p of [...advisorsOf(db, client), ...(mm ? [mm] : [])]) {
    const launch = p.harness === 'agy' && p.status === 'running' ? q.latestLaunch(db, p.id) : undefined;
    if (launch?.status !== 'confirmed' || launch.adapter_ref !== p.adapter_ref) continue;
    if (eventState(db, p).state !== 'idle' || typedHold(db, p)) continue;
    const last = one<{ at: string | null }>(db, "SELECT MAX(at) AS at FROM events WHERE participant_id = ? AND kind = 'survey-skipped' AND at >= ?", p.id, launch.requested_at)?.at;
    if (last && nowMs() - Date.parse(last) < SURVEY_AGAIN_MS) continue;
    const info = c.adapter.inspect(launch.adapter_ref);
    if (!info?.alive || info.tag !== p.adapter_tag || info.launchId !== launch.id || !agySurvey(info.screen)) continue;
    const r = c.adapter.press(launch.adapter_ref, AGY_SURVEY_KEY);
    logEvent(db, 'survey-skipped', `agy's survey covered ${p.agent_name}'s input box; ${r.accepted ? `pressed ${AGY_SURVEY_KEY} (Skip)` : `pressing ${AGY_SURVEY_KEY} (Skip) failed: ${r.detail}`}`, { task: p.task_id, participant: p.id });
  }
}

/** Ends an advisor's current session at once: it is idle (or the developer said restart), so nothing is lost. */
function endAdvisorSession(c: Ctx, p: ParticipantRow, launch: LaunchRow, why: string): void {
  killAdvisorSession(c, launch);
  tx(c.db, () => recordAdvisorEnd(c.db, p, launch, why));
}

/**
 * The part of an end that needs tmux, and throws when it does not answer. A
 * caller that hands the session's work on does this first, so a session that
 * may still run keeps its work. A kill that lands after all is found by a
 * later pass, which hands the work on as for any session that exited.
 */
function killAdvisorSession(c: Ctx, launch: LaunchRow): void {
  const info = launch.adapter_ref ? c.adapter.inspect(launch.adapter_ref) : null;
  if (info && info.launchId === launch.id) c.adapter.kill(launch.adapter_ref);
}

/** Records the end of a session killAdvisorSession ended; the caller holds the transaction. */
function recordAdvisorEnd(db: DB, p: ParticipantRow, launch: LaunchRow, why: string): void {
  run(db, "UPDATE launches SET status = 'ended', cause = ?, resolved_at = ? WHERE id = ?", why, now(), launch.id);
  run(db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ?", now(), p.id);
  logEvent(db, 'session-ended', `L${launch.id} advisor ${p.harness} ${launch.adapter_ref}: ${why}`, { task: p.task_id, participant: p.id });
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

/** Where the advisor reads a task's change: a detached worktree of the commit it reads. */
export function checkoutPath(task: TaskRow): string {
  return join(repoRoot(task.repo), '.callboard-worktrees', `${task.branch.replaceAll('/', '-')}-advisor`);
}

/**
 * A task's case, in its workspace's advisor home: every advisor session of the
 * workspace may write there (advisorDirs), so a standby session, started before
 * the case existed, drafts its briefing in it too.
 */
export function caseDirOf(client: string, taskId: string): string {
  return join(advisorHome(client), 'cases', taskId);
}

/**
 * Writes the case an advisor session reads for one task, and checks out the
 * commit it reads: case.md (the task, its brief, the developer's questions
 * and answers, the journal entries the branch changes), diff.patch (the
 * change since the branch left its base), and thread.md (every round up to
 * that commit's, or every round when none converged at it).
 */
function prepareCase(db: DB, client: string, task: TaskRow, commit: string, round: number, unstarted = false): { caseDir: string; checkout: string } {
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
  const dir = caseDirOf(client, task.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const fork = forkPoint(task.repo, measuredFrom(db, task, commit), commit) ?? task.base;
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
  const journal = git(task.repo, ['diff', '-z', '--name-only', '--diff-filter=AMR', fork, commit, '--', 'docs/journal'])
    .split('\0').filter((f) => f.endsWith('.md') && !f.endsWith('/README.md'));
  const ini = q.initiative(db, task.initiative_id)!;
  const qs = all<{ id: number; text: string; context: string | null; status: string; answer: string | null; kind: string | null }>(db,
    'SELECT id, text, context, status, answer, kind FROM questions WHERE task_id = ? ORDER BY id', task.id);
  const reports = all<{ id: number; outcome: string; text: string }>(db, 'SELECT id, outcome, text FROM reports WHERE task_id = ? ORDER BY id', task.id);
  const lines = [
    `# Task ${task.id}: ${task.title || task.branch}`,
    '',
    `Initiative ${ini.name}${ini.goal ? `: ${ini.goal}` : ''}`,
    unstarted
      ? `Branch ${task.branch} does not exist yet: the task has not started, so nothing has changed. The checkout is its base, ${task.base || 'HEAD'}, at commit ${commit}: the code the task will change.`
      : `Branch ${task.branch}, base ${task.base}${moveOf(db, task.id) ? `; its own changes, which diff.patch holds, start from ${fork.slice(0, 12)}, on the branch it builds on` : ''}. ${round ? `Converged at round ${round}, commit ${commit}.` : `At commit ${commit}: no review converged at it.`}`,
    `The change is checked out at ${checkout}.`,
    '',
    '## The brief',
    '',
    task.brief.trim() || '(no brief)',
    '',
    "## The developer's questions and answers on this task",
    '',
    ...(qs.length
      ? qs.map((x) => `Q${x.id}${x.kind ? ` (${x.kind})` : ''}: ${x.text}${x.context ? `\nContext: ${x.context}` : ''}\nAnswer: ${x.status === 'answered' ? (x.answer ?? '(answered in the terminal)') : '(not answered yet)'}\n`)
      : ['None: the developer was not asked anything on this task.', '']),
    ...(reports.length ? ['## Reports', '', ...reports.flatMap((r) => [`R${r.id} (${r.outcome}):`, r.text.trim(), ''])] : []),
    ...readersLines(readersOf(db, task.id)),
    '## What the developer already knows',
    '',
    ...knowsLines(knowsOf(db, task, round)).map((l) => `- ${l}`),
    '',
    ...(isDocsTask(db, task)
      ? ['## Readers and checks (a docs task)', '', 'What Callboard holds about it, as callboard docs show tells the developer (so "you" there is the developer): its readers, the repositories it describes and their pinned revisions, its checks and the developer\'s decisions on them, the skills each role used, and the developer\'s reads. The reader trials are in the editor\'s rounds that ran them, in thread.md.', '', '```', ...docsShow(db, task, true), '```', '']
      : []),
    ...openTasksLines(otherOpenTasks(db, client, task)),
    '## Journal entries the branch changes',
    '',
    ...(journal.length ? journal.map((f) => `- ${join(checkout, f)}`) : ['None.']),
    '',
  ];
  const stack = writeStack(db, task.id, dir);
  if (stack) lines.push('## The stack', '', stackLine(db, task.id, 'stack/index.md')!, '', `This task is one of a stack. ${join(dir, 'stack', 'index.md')} has what the stack is for, and each of its tasks: read it whole.`, '');
  writeFileSync(join(dir, 'case.md'), lines.join('\n'));
  return { caseDir: dir, checkout };
}

/** The other open tasks of the task's repository, in its workspace alone, for case.md. */
function otherOpenTasks(db: DB, client: string, task: TaskRow): OpenTask[] {
  return all<{ id: string; title: string; branch: string; parked_at: string | null; pr: number | null; started: number }>(db,
    `SELECT t.id, t.title, t.branch, t.parked_at, (SELECT number FROM prs WHERE task_id = t.id) AS pr,
       EXISTS (SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id = t.id) AS started
     FROM tasks t JOIN initiatives i ON i.id = t.initiative_id
     WHERE i.client = ? AND i.lifecycle NOT IN ('${ADVISOR_LIFECYCLE}', 'writer') AND t.repo = ? AND t.id != ? AND t.closed_at IS NULL ORDER BY t.created_at, t.id`, client, task.repo, task.id)
    .map((t) => ({ id: t.id, title: t.title, branch: t.branch, state: t.pr ? `PR #${t.pr} is open` : t.parked_at ? 'parked' : t.started ? 'in progress' : 'not started' }));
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
    checkout, caseDir, ...(overviewOf(db, task.id) ? { stack: join(caseDir, 'stack') } : {}),
  };
}

/**
 * The advisor's first prompt, for launchParticipant: its notes, and the
 * briefing it starts for, or the item whose questions it answers.
 */
export function advisorLaunchText(db: DB, p: ParticipantRow): string {
  const client = advisorWorkspace(db, p)!;
  mkdirSync(advisorHome(client), { recursive: true });
  if (isMemoryMaker(db, p)) return memoryMakerStart({ client, agentName: p.agent_name, worktree: p.worktree });
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  const task = b ? q.task(db, b.task_id) : undefined;
  let k: CaseCtx | null = null;
  let conversation: { item: string; caseOf: CaseBase | null } | null = null;
  if (b && task && b.case_dir && b.checkout) {
    k = {
      ...caseCtx(db, task, b.commit_sha, b.round, b.case_dir, b.checkout), draft: draftPath(b.case_dir), forDocs: forDocsPath(b.case_dir),
      kind: briefingKind(db, task),
    };
    // This prompt tells the advisor Callboard may post the briefing on the PR: only a briefing written under it may be posted.
    run(db, "UPDATE briefings SET audience = 'pr' WHERE id = ?", b.id);
  } else {
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
    const st = s?.task_id ? q.task(db, s.task_id) : undefined;
    if (s && s.item !== 'standby') {
      conversation = { item: s.item, caseOf: st && s.case_dir && s.checkout && s.commit_sha ? caseCtx(db, st, s.commit_sha, s.round ?? 0, s.case_dir, s.checkout) : null };
    }
  }
  mkdirSync(advisorHome(client), { recursive: true });
  return advisorBriefing({ client, agentName: p.agent_name, worktree: p.worktree, memory: notesOf(db, client), case: k, conversation });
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

/**
 * The directories outside its checkout an advisor's launch reads and writes:
 * its workspace's advisor home, which holds the workspace's cases, where it drafts
 * a briefing and answers; and a case written before cases moved there
 * (legacyCaseDir) that its briefing or session still reads. The
 * memory-maker writes no file.
 */
export function advisorDirs(db: DB, p: ParticipantRow): string[] {
  const client = advisorWorkspace(db, p);
  if (!client || isMemoryMaker(db, p)) return [];
  const home = advisorHome(client);
  mkdirSync(home, { recursive: true });
  const b = one<{ case_dir: string | null }>(db, "SELECT case_dir FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  const s = one<{ case_dir: string | null }>(db, 'SELECT case_dir FROM advisor_sessions WHERE participant = ?', p.id);
  const old = [b?.case_dir, s?.case_dir].filter((d): d is string => !!d && !(resolve(d) + sep).startsWith(resolve(home) + sep));
  return [home, ...new Set(old)];
}

/** Where a task's case was written before cases moved into the workspace's advisor home: closing the task removes it too. */
export function legacyCaseDir(taskId: string): string {
  return join(callboardHome(), 'cases', taskId);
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
export const ADVISOR_KINDS = new Set(['advisor-question', 'advisor-answer', 'advisor-consult', 'advisor-check', 'advisor-case', 'memory-proposals', 'advisor-points', 'advisor-overview']);

type QuestionState = AdvisorQuestionRow & { bstatus: string | null; cstatus: string | null; kstatus: string | null; kpurpose: string | null; holder: string | null };

/** Whether the advisor still waits for an answer to its question: its briefing, the developer's question, or the check is in progress. */
/** Whether the session that asked still waits for the answer: its work is in progress, and still its (not freed for other work, src/advisor.ts freeAdvisor). */
const stillWanted = (x: { asked_by: string; bstatus: string | null; cstatus: string | null; kstatus: string | null; holder: string | null }) =>
  (x.bstatus === 'briefing' || x.cstatus === 'waiting' || x.kstatus === 'waiting') && x.holder === x.asked_by;

const askedFor = (x: QuestionState): AskedFor =>
  x.consult_id ? { consult: x.consult_id } : x.check_id ? { check: x.check_id, look: x.kpurpose === 'look' } : 'briefing';

const QUESTION_STATE = `SELECT a.*, b.status AS bstatus, x.status AS cstatus, k.status AS kstatus, k.purpose AS kpurpose, COALESCE(b.advisor, x.advisor, k.advisor) AS holder FROM advisor_questions a
  LEFT JOIN briefings b ON b.id = a.briefing_id LEFT JOIN advisor_consults x ON x.id = a.consult_id LEFT JOIN advisor_checks k ON k.id = a.check_id`;

/**
 * Each question the advisor asked goes to the task's author (a solo task's
 * worker), and each answer back to the advisor that asked, as handoffs of
 * the task, delivered like any other. Once the advisor no longer waits for
 * them (the briefing, the developer's question, or the check is over), those
 * still pending are cancelled.
 */
export function ensureAdvisorHandoffs(c: Ctx, task: TaskRow, lastRound: number): void {
  const db = c.db;
  const author = authorOf(db, task.id);
  for (const x of all<QuestionState>(db, `${QUESTION_STATE} WHERE a.task_id = ? ORDER BY a.id`, task.id)) {
    if (!stillWanted(x)) continue;
    const advisor = q.participant(db, x.asked_by);
    if (author && !x.answered_at) {
      createHandoff(db, task, `advisor-question:A${x.id}`, 'advisor-question', author, lastRound,
        (id) => advisorQuestionPrompt({ id, qid: x.id, taskId: task.id, advisor: advisor?.agent_name ?? 'the advisor', for: askedFor(x), question: x.text }));
    }
    if (advisor && x.answered_at && x.answer !== null) {
      createHandoff(db, task, `advisor-answer:A${x.id}`, 'advisor-answer', advisor, lastRound,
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

/** The advisor's questions about the task that are unanswered and still waited for, oldest first, whether or not they reached the author. */
export function awaitedQuestions(db: DB, taskId: string): number[] {
  return all<QuestionState>(db, `${QUESTION_STATE} WHERE a.task_id = ? AND a.answered_at IS NULL ORDER BY a.id`, taskId).filter(stillWanted).map((x) => x.id);
}

export function createHandoff(db: DB, task: TaskRow, key: string, kind: string, to: ParticipantRow, lastRound: number, compose: (id: number) => string): void {
  tx(db, () => addHandoff(db, task, key, kind, to, lastRound, compose));
}

/** createHandoff, inside its caller's transaction. */
export function addHandoff(db: DB, task: TaskRow, key: string, kind: string, to: ParticipantRow, lastRound: number, compose: (id: number) => string): void {
  if (one(db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key)) return;
  const r = run(db,
    `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, '', 'pending', ?)`, task.id, key, kind, to.id, task.branch, lastRound, now());
  run(db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', compose(r.lastId), r.lastId);
  logEvent(db, 'handoff-created', `H${r.lastId} ${kind} to ${to.agent_name} (${key})`, { task: task.id, participant: to.id });
}

// ---------------------------------------------------------------- signals

/** The briefing the advisor is writing for this task, or an error saying why it sends nothing for it. */
function inProgressFor(db: DB, p: ParticipantRow | undefined, taskId: string, what: string): { b: BriefingRow; client: string } {
  const client = advisorWorkspace(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a workspace's advisor; ${p ? p.id : 'this session'} is not one`);
  if (workspaceOfTask(db, taskId) !== client) throw new Error(`${what} for ${taskId}: the advisor for ${client} briefs only its own workspace's tasks`);
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'briefing' ORDER BY id DESC LIMIT 1", taskId);
  if (!b || b.advisor !== p.id) throw new Error(`${what} for ${taskId}: no briefing on it is in progress`);
  return { b, client };
}

/** The developer's question or the check an advisor asks the author for: waiting, given to this advisor, and about this task. */
function conversationFor(db: DB, p: ParticipantRow | undefined, taskId: string, ref: { consult?: string; check?: string }, what: string): { consult: number | null; check: number | null } {
  const client = advisorWorkspace(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a workspace's advisor; ${p ? p.id : 'this session'} is not one`);
  if (workspaceOfTask(db, taskId) !== client) throw new Error(`${what} for ${taskId}: the advisor for ${client} answers only about its own workspace's tasks`);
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
  if (!q.participantsOf(c.db, taskId).some((x) => x.role === 'author')) throw new Error(`advisor ask: ${taskId} has no author to ask`);
  const r = run(c.db, 'INSERT INTO advisor_questions (briefing_id, task_id, text, asked_by, asked_at) VALUES (?, ?, ?, ?, ?)',
    b.id, taskId, text, p!.id, String(d['at'] ?? now()));
  logEvent(c.db, 'advisor-asked', `A${r.lastId} for briefing B${b.id}`, { task: taskId, participant: p!.id });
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
  if (!p || !advisorWorkspace(c.db, p)) throw new Error("advisor reply comes only from a workspace's advisor");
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
 * The advisor's check of a PR's text. Of the developer's edit: with nothing
 * found, their approval goes to the author at once, as they sent it; with
 * findings, the question stays open for them. A look at the author's text
 * only records what it found: the approval is the developer's alone.
 */
export function ingestChecked(c: Ctx, d: Record<string, unknown>): void {
  const db = c.db;
  const p = q.participant(db, String(d['participant'] ?? ''));
  if (!p || !advisorWorkspace(db, p)) throw new Error("advisor checked comes only from a workspace's advisor");
  const id = Number(/^K?(\d+)$/i.exec(String(d['check'] ?? ''))?.[1]) || -1;
  const k = one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', id);
  if (!k || k.status !== 'waiting' || k.advisor !== p.id) throw new Error(`advisor checked: K${id} is not waiting for you`);
  const at = String(d['at'] ?? now());
  if (d['none'] === true) {
    run(db, "UPDATE advisor_checks SET status = 'clean', count = 0, done_at = ?, reason = NULL WHERE id = ?", at, k.id);
    logEvent(db, 'advisor-checked', `K${k.id} on Q${k.question_id}: nothing found`, { task: k.task_id, participant: p.id });
    if (k.purpose === 'look') {
      c.out(`Q${k.question_id}: the advisor looked at the text and found nothing`);
      return;
    }
    const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', k.question_id);
    const version = one<{ text: string }>(db, 'SELECT text FROM documents WHERE question_id = ? AND version = ?', k.question_id, k.version);
    const passed = qn && approvalPassed(db, k, qn);
    if (qn && qn.status === 'open' && passed) {
      logEvent(db, 'advisor-check', `K${k.id}: your approval of Q${qn.id} did not go: ${passed === 'older' ? `it was for ${k.commit_sha!.slice(0, 10)}, and ${newerRevision(db, k.task_id, k.commit_sha)!.slice(0, 10)} came since` : 'Callboard did not keep which revision it was for'}`, { task: k.task_id });
      c.out(`Q${k.question_id}: the advisor's check found nothing; your approval ${passed === 'older' ? 'was for an older revision' : 'names no revision'}, so you approve again`);
    } else if (qn && qn.status === 'open' && version) {
      try {
        answerWithDocument(db, qn, { approve: true, comment: k.comment, body: version.text, ready: k.pr_ready === null ? undefined : k.pr_ready === 1, briefing: k.briefing_id }, `after the advisor's check K${k.id} found nothing`);
      } catch (e) {
        // You answered it in the meantime: that stands.
        if (!(e instanceof QuestionMoved)) throw e;
        c.out(`Q${k.question_id}: the advisor's check found nothing; ${e.message}`);
        return;
      }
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
  c.out(`Q${k.question_id}: the advisor found ${plural(parsed.findings.length, 'thing')} in the text to look at${k.purpose === 'look' ? '' : ' before your approval goes'}`);
}

export function ingestBriefing(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const { b } = inProgressFor(c.db, p, taskId, 'briefing submit');
  const nothing = d['nothing'] === true;
  const text = nothing ? NOTHING_TO_ADD : String(d['text'] ?? '').trim();
  if (!text || Buffer.byteLength(text) > BRIEFING_LIMIT) throw new Error(`briefing submit: the briefing is empty or larger than ${BRIEFING_LIMIT / 1024} KiB`);
  const problems = nothing ? [] : briefingProblems(text);
  if (problems.length) throw new Error(`briefing submit: ${problems.join(' ')}`);
  const stack = nothing ? null : stackProblem(c.db, taskId, text);
  if (stack) throw new Error(`briefing submit: ${stack}`);
  const facts = nothing ? { disagrees: false, bigger: false, words: 0 } : briefingFacts(text);
  const launch = q.latestLaunch(c.db, p!.id);
  setBriefing(c.db, b, 'written', null, {
    text, written_at: String(d['at'] ?? now()), launch_id: launch?.id ?? b.launch_id,
    flagged: nothing ? null : flagOf(text), disagrees: Number(facts.disagrees), bigger: Number(facts.bigger), words: facts.words,
  });
  c.out(nothing ? `${taskId}: the advisor has nothing to add` : `${taskId}: the advisor wrote its briefing (callboard briefing show ${taskId})`);
}

/** What is wrong with a note for the docs, in words, or null. */
export function docsNoteProblem(note: string): string | null {
  if (!note.trim()) return 'the note for the docs is empty; with nothing for the docs, hand over none';
  if (Buffer.byteLength(note) > DOCS_NOTE_LIMIT) return `the note for the docs is larger than ${DOCS_NOTE_LIMIT / 1024} KiB; it is a brief, not the docs`;
  const { problems } = parseDocsNote(note);
  return problems.length ? `the note for the docs: ${problems.join('; ')}` : null;
}

/** The advisor's note for the docs, handed over after its briefing: close proposes it to the developer as an idea. A later one replaces it. */
export function ingestBriefingDocs(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const problem = advisorSignalProblem(c.db, p?.id, taskId);
  if (!p || problem) throw new Error(`briefing docs: ${problem ?? "only a workspace's advisor sends this"}`);
  const b = one<BriefingRow>(c.db, "SELECT * FROM briefings WHERE task_id = ? AND advisor = ? AND status = 'written' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1", taskId, p.id);
  if (!b) throw new Error(`briefing docs: you have written no briefing on ${taskId}; submit it first`);
  const note = String(d['text'] ?? '').trim();
  const wrong = docsNoteProblem(note);
  if (wrong) throw new Error(`briefing docs: ${wrong}`);
  run(c.db, 'UPDATE briefings SET docs_note = ? WHERE id = ?', note, b.id);
  logEvent(c.db, 'briefing-docs', `briefing B${b.id}: a note for the docs, proposed when the task closes`, { task: taskId, participant: p.id });
}

/** What an advisor session's proposal is logged with: the item its session serves, and the briefing it wrote. */
function workOf(db: DB, p: ParticipantRow, launchId: number | null): { item: string | null; briefing: number | null } {
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const b = launchId ? one<{ id: number }>(db, 'SELECT id FROM briefings WHERE launch_id = ? ORDER BY id DESC LIMIT 1', launchId) : undefined;
  return { item: s && s.item !== 'standby' && (s.launch_id === null || s.launch_id === launchId) ? s.item : null, briefing: b?.id ?? null };
}

const noteRef = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(/^N?(\d+)$/i.exec(String(v))?.[1]) || -1);
const show = (n: { kind: string; topic: string; text: string }) => `${n.kind} [${n.topic}] ${n.text}`;

/** A note's kind, topic, and text as a signal gives them, checked. */
function noteFields(d: Record<string, unknown>, what: string): { kind: MemoryKind; topic: string; text: string } {
  const kind = String(d['note_kind'] ?? '');
  if (!isMemoryKind(kind)) throw new Error(`${what}: --kind is one of ${MEMORY_KINDS.join(', ')}, not "${kind}"`);
  const topic = String(d['topic'] ?? '').trim();
  const text = String(d['text'] ?? '').trim();
  if (!topic || topic.length > TOPIC_LIMIT || topic.includes('\n')) throw new Error(`${what}: --topic is one line of at most ${TOPIC_LIMIT} characters`);
  if (!text || text.length > NOTE_LIMIT) throw new Error(`${what}: a note is at most ${NOTE_LIMIT} characters: one distilled fact, not a change's details`);
  return { kind, topic, text };
}

/** Whether this memory signal's spool entry was ingested already: a replay after a crash before its removal. */
const ingested = (db: DB, spool: string | undefined): boolean => !!spool && !!one(db, 'SELECT 1 FROM advisor_memory_signals WHERE spool_name = ?', spool);

/** Records a memory signal's spool entry as ingested: inside the transaction that does what it says. */
function markIngested(db: DB, spool: string | undefined): void {
  if (spool) run(db, 'INSERT INTO advisor_memory_signals (spool_name, at) VALUES (?, ?)', spool, now());
}

/**
 * An advisor's proposed change to the memory: a note to add, change, or
 * remove, with what prompted it, and whether the developer said so
 * themselves. Queued for the workspace's memory-maker, which alone writes.
 */
export function ingestPropose(c: Ctx, d: Record<string, unknown>, spool?: string): void {
  const db = c.db;
  if (ingested(db, spool)) return;
  const p = q.participant(db, String(d['participant'] ?? ''));
  const client = advisorWorkspace(db, p);
  if (!p || !client) throw new Error("advisor propose comes only from a workspace's advisor");
  if (isMemoryMaker(db, p)) throw new Error('advisor propose: you are the memory-maker; change the memory with advisor remember or forget, citing the proposals');
  const because = String(d['because'] ?? '').trim();
  if (!because) throw new Error('advisor propose: --because says what prompted it');
  const taskId = d['task'] ? String(d['task']) : null;
  if (taskId && workspaceOfTask(db, taskId) !== client) throw new Error(`advisor propose: ${taskId} is not a task of workspace ${client}`);
  const developer = d['developer'] === null || d['developer'] === undefined ? null : String(d['developer']).trim();
  if (developer !== null && (!developer || developer.length > NOTE_LIMIT)) throw new Error(`advisor propose: --developer quotes what the developer said, in at most ${NOTE_LIMIT} characters`);
  const forget = noteRef(d['forget']);
  const replaces = noteRef(d['replaces']);
  const target = forget ?? replaces;
  const old = target ? one<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE id = ? AND client = ? AND removed_at IS NULL', target, client) : undefined;
  if (target && !old) throw new Error(`advisor propose: workspace ${client} has no note N${String(d['forget'] ?? d['replaces']).replace(/^N/i, '')}`);
  const note = forget ? null : noteFields(d, 'advisor propose');
  const action = forget ? 'remove' : replaces ? 'change' : 'add';
  const launch = q.latestLaunch(db, p.id)?.id ?? null;
  const work = workOf(db, p, launch);
  const seen = old ? one<{ id: number | null }>(db, 'SELECT MAX(id) AS id FROM advisor_memory_log WHERE note_id = ?', old.id)?.id ?? null : null;
  const r = tx(db, () => {
    markIngested(db, spool);
    return run(db, `INSERT INTO advisor_proposals (client, action, note_id, seen_change, kind, topic, text, because, source, words, proposed_by, launch_id, task_id, item, briefing_id, proposed_at, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting')`,
      client, action, old?.id ?? null, seen, note?.kind ?? null, note?.topic ?? null, note?.text ?? null, because, developer !== null ? 'developer' : 'advisor', developer,
      p.id, launch, taskId, work.item, work.briefing, String(d['at'] ?? now()));
  });
  logEvent(db, 'advisor-proposal', `P${r.lastId} from ${p.agent_name}${developer !== null ? " (the developer's words)" : ''}: ${action}${old ? ` N${old.id}` : ''}: ${because}`, { task: taskId, participant: p.id });
}

/** The proposals a memory-maker's change names with --for, checked: each given to this session, and settled in order. */
function citedProposals(db: DB, p: ParticipantRow, client: string, ref: unknown, what: string): ProposalRow[] {
  const ids = String(ref ?? '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => Number(/^P?(\d+)$/i.exec(x)?.[1]) || -1);
  if (!ids.length) throw new Error(`${what}: --for names the proposals it settles, as P<n>[,P<n>...]`);
  const launch = q.latestLaunch(db, p.id)?.id ?? -1;
  const rows: ProposalRow[] = [];
  for (const id of [...new Set(ids)].sort((a, b) => a - b)) {
    const x = one<ProposalRow>(db, 'SELECT * FROM advisor_proposals WHERE id = ? AND client = ?', id, client);
    if (!x) throw new Error(`${what}: workspace ${client} has no proposal P${id}`);
    // A proposal this session applied may be cited again, to split it, until a later one is settled.
    const later = one<{ id: number }>(db, "SELECT id FROM advisor_proposals WHERE client = ? AND status != 'waiting' AND id > ? LIMIT 1", client, x.id);
    const again = x.status === 'applied' && x.settled_by === launch && !later;
    if (x.status !== 'waiting' && !again) throw new Error(`${what}: P${id} is ${x.status} already${x.settled_at ? ` (at ${x.settled_at})` : ''}`);
    if (x.status === 'waiting' && x.taken_by !== launch) throw new Error(`${what}: P${id} was not given to you; settle the proposals Callboard gave you`);
    rows.push(x);
  }
  const first = one<{ id: number }>(db, `SELECT id FROM advisor_proposals WHERE client = ? AND status = 'waiting' AND id < ? AND id NOT IN (${rows.map(() => '?').join(',')}) ORDER BY id LIMIT 1`,
    client, rows.at(-1)!.id, ...rows.map((x) => x.id));
  if (first) throw new Error(`${what}: settle P${first.id} first: proposals are settled in order, or together in one change`);
  return rows;
}

/** The memory-maker's change to a note: added, changed, or removed, settling the proposals it cites. */
/** What prompted a change, when the memory-maker gives no reason of its own: what prompted its proposals. */
const reasonOf = (cited: readonly ProposalRow[]): string => (cited.length === 1 ? cited[0]!.because : cited.map((x) => `P${x.id}: ${x.because}`).join('; '));

export function ingestMemory(c: Ctx, d: Record<string, unknown>, spool?: string): void {
  const db = c.db;
  if (ingested(db, spool)) return;
  const p = q.participant(db, String(d['participant'] ?? ''));
  const client = advisorWorkspace(db, p);
  if (!p || !client) throw new Error("advisor remember and forget come only from a workspace's memory-maker");
  if (!isMemoryMaker(db, p)) throw new Error('advisor remember and forget: only the memory-maker writes the memory; propose the change instead: callboard advisor propose');
  const action = String(d['action'] ?? '');
  if (action !== 'remember' && action !== 'forget') throw new Error(`unknown advisor memory action "${action}"`);
  const what = `advisor ${action}`;
  const cited = citedProposals(db, p, client, d['for'], what);
  const replaces = noteRef(d['replaces']);
  const old = replaces ? one<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE id = ? AND client = ? AND removed_at IS NULL', replaces, client) : undefined;
  if (replaces && !old) throw new Error(`${what}: workspace ${client} has no note N${String(d['replaces']).replace(/^N/i, '')}`);
  if (action === 'forget' && !old) throw new Error('advisor forget names the note to remove');
  const developer = cited.some((x) => x.source === 'developer');
  // The developer's word wins: a note that rests on it changes only with theirs.
  if (old?.source === 'developer' && !developer) {
    throw new Error(`${what}: N${old.id} rests on the developer's own words, and ${cited.map((x) => `P${x.id}`).join(', ')} ${cited.length === 1 ? 'is' : 'are'} an advisor's inference; ` +
      'only a proposal of theirs changes it. Decline the proposal, or add a note beside it');
  }
  const note = action === 'remember' ? noteFields(d, what) : null;
  const because = String(d['because'] ?? '').trim() || reasonOf(cited);
  const at = String(d['at'] ?? now());
  const launch = q.latestLaunch(db, p.id)?.id ?? null;
  const task = cited.find((x) => x.task_id)?.task_id ?? null;
  const source = developer ? 'developer' : 'advisor';
  let noteId = old?.id ?? 0;
  let act = 'add';
  tx(db, () => {
    markIngested(db, spool);
    if (action === 'forget') {
      run(db, 'UPDATE advisor_notes SET removed_at = ?, updated_at = ? WHERE id = ?', at, at, old!.id);
      act = 'remove';
    } else if (old) {
      run(db, 'UPDATE advisor_notes SET kind = ?, topic = ?, text = ?, source = ?, updated_at = ? WHERE id = ?', note!.kind, note!.topic, note!.text, source, at, old.id);
      act = 'change';
    } else {
      noteId = run(db, 'INSERT INTO advisor_notes (client, kind, topic, text, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)', client, note!.kind, note!.topic, note!.text, source, at, at).lastId;
    }
    const change = run(db, 'INSERT INTO advisor_memory_log (client, note_id, action, before, after, prompted_by, task_id, launch_id, at, item, briefing_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)',
      client, noteId, act, old ? show(old) : null, note ? show(note) : null, because, task, launch, at).lastId;
    for (const x of cited) {
      run(db, 'INSERT OR IGNORE INTO advisor_change_proposals (change_id, proposal_id) VALUES (?, ?)', change, x.id);
      if (x.status === 'waiting') run(db, "UPDATE advisor_proposals SET status = 'applied', settled_at = ?, settled_by = ? WHERE id = ?", at, launch, x.id);
    }
  });
  logEvent(db, 'advisor-memory', `N${noteId} ${act === 'add' ? 'added' : act === 'change' ? 'changed' : 'removed'} for ${cited.map((x) => `P${x.id}`).join(', ')}: ${because}`, { task, participant: p.id });
}

/** The memory-maker declines a proposal: it changes nothing, and why is logged. */
export function ingestDecline(c: Ctx, d: Record<string, unknown>, spool?: string): void {
  const db = c.db;
  if (ingested(db, spool)) return;
  const p = q.participant(db, String(d['participant'] ?? ''));
  const client = advisorWorkspace(db, p);
  if (!p || !client || !isMemoryMaker(db, p)) throw new Error("advisor decline comes only from a workspace's memory-maker");
  const because = String(d['because'] ?? '').trim();
  if (!because) throw new Error('advisor decline: --because says why');
  const [x] = citedProposals(db, p, client, d['proposal'], 'advisor decline');
  if (x!.status !== 'waiting') throw new Error(`advisor decline: P${x!.id} is applied already`);
  const at = String(d['at'] ?? now());
  tx(db, () => {
    markIngested(db, spool);
    run(db, "UPDATE advisor_proposals SET status = 'declined', declined = ?, settled_at = ?, settled_by = ? WHERE id = ?", because, at, q.latestLaunch(db, p.id)?.id ?? null, x!.id);
  });
  logEvent(db, 'advisor-memory', `P${x!.id} declined: ${because}`, { task: x!.task_id, participant: p.id });
}

/** Whether the memory-maker has a session, or one is starting. One that exited keeps its launch's last status, so its own is read too. */
const runs = (p: ParticipantRow, launch: LaunchRow | undefined): launch is LaunchRow =>
  !!launch && LIVE.includes(launch.status) && !['offline', 'failed', 'ended'].includes(p.status);

/** The memory-maker's handoff kind: a batch of proposals. */
const MEMORY_KIND = 'memory-proposals';

/** Cancels the memory-maker's batches not typed in yet: a fresh session gets what waits. */
function cancelMemoryHandoffs(db: DB, p: ParticipantRow, why: string): void {
  for (const h of all<HandoffRow>(db, `SELECT * FROM handoffs WHERE task_id = ? AND kind = '${MEMORY_KIND}' AND status IN ('pending', 'uncertain')`, p.task_id)) {
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: ${why}`, h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled: ${why}`, { task: h.task_id });
  }
}

/**
 * A proposal as the memory-maker and the memory log read it. Settled ones
 * read as they were proposed: the note as it is now is said only of one
 * still waiting.
 */
function proposalView(db: DB, x: ProposalRow, takenBy: number | null = null): ProposalView {
  const by = q.participant(db, x.proposed_by)?.agent_name ?? x.proposed_by;
  const n = x.note_id ? one<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE id = ?', x.note_id) : undefined;
  const latest = x.note_id ? one<{ id: number | null }>(db, 'SELECT MAX(id) AS id FROM advisor_memory_log WHERE note_id = ?', x.note_id)?.id ?? null : null;
  return {
    id: x.id, action: x.action, noteId: x.note_id, kind: x.kind, topic: x.topic, text: x.text, because: x.because, source: x.source, words: x.words, by,
    during: duringText({ briefing_id: x.briefing_id, item: x.item, task_id: x.task_id }),
    noteNow: x.status !== 'waiting' ? '' : n && !n.removed_at ? show(n) : null,
    changedSince: x.status === 'waiting' && (latest ?? 0) > (x.seen_change ?? 0),
    again: takenBy !== null && x.taken_by === takenBy,
  };
}

/**
 * Moves the workspace's memory-maker along: started while proposals wait and it
 * runs not; given the waiting proposals, in order, each time its turn is
 * over (those it left unsettled again, with the new); and ended once none
 * wait and its turn is over.
 */
function driveMemory(c: Ctx, client: string): void {
  const db = c.db;
  const waiting = all<ProposalRow>(db, "SELECT * FROM advisor_proposals WHERE client = ? AND status = 'waiting' ORDER BY id", client);
  let p = memoryMakerOf(db, client);
  const latest = p ? q.latestLaunch(db, p.id) : undefined;
  const live = !!p && runs(p, latest);
  const task = p ? q.task(db, p.task_id) : undefined;
  const open = task ? one<{ id: number }>(db, `SELECT id FROM handoffs WHERE task_id = ? AND kind = '${MEMORY_KIND}' AND status IN ('pending', 'sending', 'uncertain')`, task.id) : undefined;
  if (!waiting.length) {
    if (live && !open && deliverable(c, p!).ok) endAdvisorSession(c, p!, latest!, 'no proposals wait');
    if (!live && p) dropWait(db, p.id);
    return;
  }
  if (!live) {
    if (advisorDown(db, client)) return; // It runs on the account the advisor does.
    if (p && waitOf(db, p.id)) return; // Its launch waits for memory; the watcher starts it.
    try {
      p = ensureMemoryMaker(db, client);
    } catch (e) {
      const why = `the memory-maker cannot start: ${(e as Error).message}`;
      if (getSetting(db, `memory_maker_problem:${client}`, '') !== why) {
        setSetting(db, `memory_maker_problem:${client}`, why);
        logEvent(db, 'error', `advisor for ${client}: ${why}`);
      }
      return;
    }
    setSetting(db, `memory_maker_problem:${client}`, '');
    // A session that exited keeps its launch's last status: ended here, or the new launch would be refused as one still live.
    const stale = q.latestLaunch(db, p.id);
    if (stale && LIVE.includes(stale.status)) endAdvisorSession(c, p, stale, 'the session exited with proposals waiting; a fresh one takes them');
    const home = advisorHome(client);
    mkdirSync(home, { recursive: true });
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", home, p.id);
    // What an earlier session was given and did not settle goes to this one, in a batch of its own.
    cancelMemoryHandoffs(db, p, 'a fresh memory-maker session takes the proposals that wait');
    run(db, "UPDATE advisor_proposals SET taken_by = NULL, taken_at = NULL WHERE client = ? AND status = 'waiting'", client);
    const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'watcher', by: { by: 'callboard' } });
    logEvent(db, 'advisor-memory-maker', `${p.agent_name} starts for ${plural(waiting.length, 'proposal')}: ${r.outcome}`, { task: p.task_id, participant: p.id });
    c.out(`${p.id}: starts for ${plural(waiting.length, 'proposal')} (${r.outcome})`);
    return;
  }
  if (open || !deliverable(c, p!).ok || advisorAtLimit(db, p!)) return;
  // Its turn is over: everything waiting goes, in order, those it left unsettled again, with what Callboard refused of it.
  const next = nextBatch(db, client, p!, latest!, waiting);
  if (!next.due) return;
  const at = now();
  run(db, "UPDATE advisor_proposals SET taken_by = ?, taken_at = ? WHERE client = ? AND status = 'waiting' AND (taken_by IS NULL OR taken_by != ?)", latest!.id, at, client, latest!.id);
  const before = new Set(waiting.filter((x) => x.taken_by === latest!.id).map((x) => x.id));
  const batch = all<ProposalRow>(db, "SELECT * FROM advisor_proposals WHERE client = ? AND status = 'waiting' ORDER BY id", client)
    .map((x) => ({ ...proposalView(db, x), again: before.has(x.id) }));
  createHandoff(db, task!, assignmentKey(db, `memory:L${latest!.id}`), MEMORY_KIND, p!, 0,
    (id) => proposalsPrompt({ id, client, memory: notesOf(db, client), batch, refused: next.refused.map((r) => r.reason) }));
  // Told to the memory-maker itself, its refused signals leave the developer's attention.
  for (const r of next.refused) dismissTold(db, r.id);
}

/**
 * Whether the memory-maker, idle at its prompt with proposals waiting, gets
 * them again now: after its first batch, only when it settled something
 * since the last, Callboard refused something it sent (told to it with the
 * batch), or a proposal came that it has not had. A turn that settled
 * nothing is not answered with the same batch at once, which a session that
 * will not settle them would loop on; they wait for the next proposal, or a
 * restart.
 */
function nextBatch(db: DB, client: string, p: ParticipantRow, launch: LaunchRow, waiting: readonly ProposalRow[]): { due: boolean; refused: { id: number; reason: string }[]; since: string | null } {
  const since = one<{ at: string | null }>(db, `SELECT MAX(created_at) AS at FROM handoffs WHERE task_id = ? AND kind = '${MEMORY_KIND}' AND to_participant = ? AND created_at >= ?`,
    p.task_id, p.id, launch.requested_at)?.at ?? null;
  if (!since) return { due: true, refused: [], since };
  const refused = all<{ id: number; reason: string; payload: string }>(db, 'SELECT id, reason, payload FROM rejected_signals WHERE dismissed = 0 AND at >= ? AND spool_name != ? ORDER BY id', since, laneKey(p.id))
    // Of its refused commands, the item its own views show: the developer's can count tries it may not learn the outcome of.
    .filter((r) => (JSON.parse(r.payload) as { participant?: string }).participant === p.id);
  const fresh = waiting.some((x) => x.taken_by !== launch.id);
  const settled = !!one(db, 'SELECT 1 FROM advisor_proposals WHERE client = ? AND settled_by = ? AND settled_at >= ?', client, launch.id, since);
  return { due: fresh || settled || refused.length > 0, refused, since };
}

/** Whether a participant may send this advisor signal at all: the CLI's first check, which ingest repeats. */
export function advisorSignalProblem(db: DB, participant: string | undefined, taskId: string | null): string | null {
  if (!participant) return null;
  const p = q.participant(db, participant);
  const client = advisorWorkspace(db, p);
  if (!client) return "only a workspace's advisor sends this; it is not yours to run";
  if (taskId && workspaceOfTask(db, taskId) !== client) return `you advise workspace ${client}; ${taskId} is not one of its tasks`;
  return null;
}

// ---------------------------------------------------------------- memory

export function notesOf(db: DB, client: string): Note[] {
  return all<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client)
    .map((n) => ({ id: n.id, kind: n.kind as MemoryKind, topic: n.topic, text: n.text, source: n.source }));
}

interface LogRow {
  id: number; note_id: number; action: string; before: string | null; after: string | null; prompted_by: string;
  task_id: string | null; at: string; item: string | null; briefing_id: number | null;
}

/** What the session that made a change or a proposal was doing, in words: the briefing it wrote, or the item it answered about. */
function duringText(r: { briefing_id: number | null; item: string | null; task_id: string | null }): string | null {
  if (r.briefing_id) return `writing briefing B${r.briefing_id}${r.task_id ? ` on ${r.task_id}` : ''}`;
  if (!r.item) return null;
  const item = parseItem(r.item);
  return r.item.startsWith('briefing:') ? `the briefing on ${r.item.slice('briefing:'.length)}` : `answering your questions about ${item ? itemWords(item) : r.item}`;
}

/** The proposals a change settled, oldest first. */
function proposalsOfChange(db: DB, changeId: number): ProposalRow[] {
  return all<ProposalRow>(db, 'SELECT x.* FROM advisor_proposals x JOIN advisor_change_proposals cp ON cp.proposal_id = x.id WHERE cp.change_id = ? ORDER BY x.id', changeId);
}

/** The workspace's proposals in a state, oldest first. */
export function proposalsOf(db: DB, client: string, status: ProposalRow['status']): ProposalRow[] {
  return all<ProposalRow>(db, 'SELECT * FROM advisor_proposals WHERE client = ? AND status = ? ORDER BY id', client, status);
}

export function memoryText(db: DB, client: string, log: boolean): string {
  const out = [`What the advisor for ${client} remembers (its memory-maker writes it from the advisors' proposals; tell an advisor what is wrong, and it proposes the change):`, '', renderMemory(notesOf(db, client))];
  if (log) {
    const rows = all<LogRow>(db, 'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id', client);
    out.push('', `Changes (${rows.length}):`);
    for (const r of rows) {
      out.push(`${r.at.slice(0, 16).replace('T', ' ')}  N${r.note_id} ${r.action}${r.task_id ? ` (${r.task_id})` : ''}: ${r.after ?? r.before}`);
      if (r.action === 'change') out.push(`    was: ${r.before}`);
      const from = proposalsOfChange(db, r.id);
      // The proposals say why; a reason of the memory-maker's own comes first.
      if (!from.length || r.prompted_by !== reasonOf(from)) out.push(`    because: ${r.prompted_by}`);
      for (const x of from) out.push(`    proposal ${proposalLine(proposalView(db, x))}`);
      const during = from.length ? null : duringText(r);
      if (during) out.push(`    during: ${during}`);
    }
    if (!rows.length) out.push('None yet.');
    const declined = proposalsOf(db, client, 'declined');
    if (declined.length) {
      out.push('', `Declined proposals (${declined.length}):`);
      for (const x of declined) out.push(`${(x.settled_at ?? '').slice(0, 16).replace('T', ' ')}  ${proposalLine(proposalView(db, x))}`, `    declined: ${x.declined}`);
    }
    const waiting = proposalsOf(db, client, 'waiting');
    if (waiting.length) {
      out.push('', `Waiting for the memory-maker (${waiting.length}):`);
      for (const x of waiting) out.push(`${x.proposed_at.slice(0, 16).replace('T', ' ')}  ${proposalLine(proposalView(db, x))}`);
    }
  }
  return out.join('\n');
}

/** A proposal as the console's memory view shows it. */
export interface ProposalItem {
  id: number;
  /** The proposal in words, as the log shows it. */
  text: string;
  source: 'advisor' | 'developer';
  status: ProposalRow['status'];
  declined: string | null;
  at: string;
}

const proposalItem = (db: DB, x: ProposalRow): ProposalItem =>
  ({ id: x.id, text: proposalLine(proposalView(db, x)), source: x.source, status: x.status, declined: x.declined, at: x.settled_at ?? x.proposed_at });

/** The memory and its log, for the console's memory view: newest change first, each with its proposals, then the declined and waiting proposals. */
export function memoryView(db: DB, client: string): {
  client: string; notes: { id: number; kind: MemoryKind; heading: string; topic: string; text: string; updated: string; developer: boolean }[];
  log: { id: number; note: number; action: string; before: string | null; after: string | null; because: string; task: string | null; during: string | null; at: string; proposals: ProposalItem[] }[];
  declined: ProposalItem[]; waiting: ProposalItem[];
} {
  const notes = all<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client);
  return {
    client,
    notes: MEMORY_KINDS.flatMap((k) => notes.filter((n) => n.kind === k).map((n) => ({
      id: n.id, kind: k, heading: MEMORY_KIND_HEADING[k], topic: n.topic, text: n.text, updated: n.updated_at, developer: n.source === 'developer',
    }))),
    log: all<LogRow>(db, 'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id DESC', client).map((r) => {
      const from = proposalsOfChange(db, r.id);
      return {
        id: r.id, note: r.note_id, action: r.action, before: r.before, after: r.after, because: r.prompted_by, task: r.task_id,
        during: from.length ? null : duringText(r), at: r.at, proposals: from.map((x) => proposalItem(db, x)),
      };
    }),
    declined: proposalsOf(db, client, 'declined').reverse().map((x) => proposalItem(db, x)),
    waiting: proposalsOf(db, client, 'waiting').map((x) => proposalItem(db, x)),
  };
}

// ---------------------------------------------------------------- views and the developer's commands

/** What a written briefing says, in a few words with its first claim, as the approval and attention give it. */
function saysText(db: DB, b: BriefingRow): string {
  if (saysNothing(b)) return 'the advisor has nothing to add';
  if (b.disagrees === null || !b.text) return 'briefing ready';
  const bigger = b.bigger ? sectionText(b.text, 'bigger') : null;
  // What the author fixed since is no longer held against the change.
  const left = textLeft(db, b) ?? '';
  const disagree = sectionText(left, 'disagree');
  if (b.disagrees && !disagree && !b.bigger) return 'the author fixed what the advisor disagreed with';
  if (!disagree) return `the advisor sees a bigger picture: "${firstClaim(bigger ?? '')}"`;
  return `the advisor disagrees: "${firstClaim(disagree)}"${bigger ? ', and gives the bigger picture' : ''}`;
}

/** Whether the developer chose to have no briefing, by skip or by going on without it. */
const calledOff = (b: BriefingRow) => ['you called it off', 'the developer went on without it'].includes(b.reason ?? '');

/** How a briefing stands, in one line, for status and attention. */
export function briefingLine(db: DB, b: BriefingRow): string {
  const n = questionsOf(db, b.id).length;
  const asked = n ? `; it asked the author ${plural(n, 'question')}` : '';
  const off = `To call it off: callboard briefing skip ${b.task_id}`;
  switch (b.status) {
    case 'written': {
      const on = postState(db, b);
      return `${saysText(db, b)}${asked}${b.read_at ? `; you read it ${ago(b.read_at)}` : ''}${on ? `; ${on}` : ''}: callboard briefing show ${b.task_id}`;
    }
    case 'briefing': return `the advisor is reading the change for you (since ${ago(b.started_at)}${asked})${b.reason ? `; ${b.reason}` : ''}. ${off}`;
    case 'queued': {
      const down = advisorDown(db, b.client);
      if (down) return `no briefing yet: ${downWords(down)}. ${down.until === null ? `To try again: callboard briefing ask ${b.task_id}. ` : ''}${off}`;
      return `your briefing is due${b.reason ? `, and waits for ${b.reason.replace(/^waiting for /, '')}` : '; the advisor starts it next'}. ${off}`;
    }
    case 'off': return 'no briefing: the advisor is off for this work';
    case 'skipped': return `no briefing: ${b.reason}. To have one: callboard briefing ask ${b.task_id}`;
    default: return `no briefing: ${b.reason ?? 'it failed'}`;
  }
}

const capital = (s: string) => `${s[0]!.toUpperCase()}${s.slice(1)}`;
const ended = (s: string) => (/[.!?…]"?$/.test(s) ? s : `${s}.`);

/**
 * Where the advisor stands on a task, beside the approval of its PR's text:
 * the briefing, its look at that text (question; null beside a decision
 * on a task with no PR), and what became of its points. Null when no briefing
 * was ever due.
 */
export function advisorLine(db: DB, taskId: string, question: number | null, where: 'terminal' | 'console' = 'terminal'): string | null {
  const b = latestBriefing(db, taskId);
  if (!b) return null;
  const show = `callboard briefing show ${taskId}`;
  const first = b.status === 'briefing' ? 'The advisor is still reading the change; approving does not wait for it.'
    : b.status === 'queued' ? `The advisor has not read the change yet${b.reason ? ` (${b.reason})` : ''}; approving does not wait for it.${advisorDown(db, b.client)?.until === null ? ` To have it try again: callboard briefing ask ${taskId}.` : ''}`
      : b.status !== 'written' ? `${ended(capital(briefingLine(db, b)))}${b.status === 'failed' && !calledOff(b) ? ` To ask for one: callboard briefing ask ${taskId}.` : ''}`
        : saysNothing(b) ? 'The advisor has nothing to add.'
          : `${ended(capital(saysText(db, b)))}${b.read_at || where === 'console' ? '' : ` Read it: ${show}.`}`;
  const k = question === null ? undefined : lookOf(db, question);
  const qn = question === null ? undefined : one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', question);
  const stands = qn?.advice ? adviceStands(db, qn).map((s) => ` ${s}`).join('') : '';
  const look = !k || k.status === 'replaced' || !['written', 'skipped'].includes(b.status) && k.status === 'waiting' ? ''
    : k.status === 'waiting' ? " It is checking the PR's text."
      : k.status === 'clean' ? " It checked the PR's text and found nothing."
        : k.status === 'findings' ? !openCount(db, k) ? '' : ` It found ${plural(openCount(db, k), 'thing')} in the PR's text to look at${where === 'console' ? '' : `: ${show}`}.`
          : ` It could not check the PR's text: ${k.reason}.`;
  const passed = (qn ? passedLooks(db, qn) : []).map((x) => {
    const p = passedText(db, x, qn)!;
    return ` On ${p.on}, which this one replaced, it also found ${plural(x.count ?? 0, 'thing')}; ${p.since}${where === 'console' ? '' : `: ${show} K${x.id}`}.`;
  }).join('');
  return first + look + stands + passed;
}

/** How many of a look's findings are open: not answered, or said to be fixed by what has not come. */
const openCount = (db: DB, k: CheckRow): number => findingsText(db, k) ? k.count ?? 1 : pointViews(db, k.task_id).filter((v) => v.standing === 'open' && v.name.startsWith(`K${k.id}.`)).length;

/**
 * The task's disagreements the developer has not read, oldest first. A later
 * briefing takes an earlier one's place only when it was written before the
 * PR's text was first approved: from then on attention shows each until it
 * is read, whatever becomes of a later one.
 */
export function unreadDisagreements(db: DB, taskId: string): BriefingRow[] {
  return all<BriefingRow>(db, `SELECT b.* FROM briefings b
    WHERE b.task_id = ?1 AND b.disagrees = 1 AND b.status = 'written' AND b.read_at IS NULL AND b.text IS NOT NULL AND b.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM briefings n WHERE n.task_id = b.task_id AND n.status = 'written' AND (n.round > b.round OR (n.round = b.round AND n.id > b.id))
        AND n.written_at < COALESCE((SELECT MIN(x.answered_at) FROM questions x WHERE x.task_id = b.task_id AND x.kind = 'pr-body' AND x.approved_doc IS NOT NULL), '9999'))
    ORDER BY b.id`, taskId).filter((b) => !!sectionText(textLeft(db, b) ?? '', 'disagree'));
}

/** One disagreement or one look's findings the developer has not read: its ref (B<n>, K<n>), and whether a text was approved, and the task closed, before that. */
export interface UnreadAdvice { ref: string; task: string; initiative: string; at: string | null; text: string; approved: boolean; closed: boolean }

/** What the advisor said that the developer had not read when they approved the PR's text (or when the task closed): one entry per disagreement and per look with findings, each read by its own ref (briefing show <task> <ref>). */
export function unreadAdvice(db: DB, client?: string): UnreadAdvice[] {
  const out: UnreadAdvice[] = [];
  const approved = "EXISTS (SELECT 1 FROM questions x WHERE x.task_id = t.id AND x.kind = 'pr-body' AND x.approved_doc IS NOT NULL)";
  for (const t of all<{ id: string; ini_name: string; closed: number; approved: number }>(db, `SELECT DISTINCT t.id, i.name AS ini_name, t.closed_at IS NOT NULL AS closed, ${approved} AS approved FROM briefings b JOIN tasks t ON t.id = b.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE b.disagrees = 1 AND b.read_at IS NULL AND b.text IS NOT NULL AND (t.closed_at IS NOT NULL OR ${approved}) ORDER BY t.id`)) {
    for (const b of unreadDisagreements(db, t.id)) {
      if (client && b.client !== client) continue;
      out.push({ ref: `B${b.id}`, task: b.task_id, initiative: t.ini_name, at: b.written_at, text: ended(`${capital(saysText(db, b))}, on ${b.task_id} at round ${b.round}`), approved: !!t.approved, closed: !!t.closed });
    }
  }
  for (const k of all<CheckRow & { ini_name: string; closed: number; replaced: number }>(db, `SELECT k.*, i.name AS ini_name, t.closed_at IS NOT NULL AS closed, x.approved_doc IS NULL AS replaced FROM advisor_checks k JOIN questions x ON x.id = k.question_id JOIN tasks t ON t.id = k.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE k.purpose = 'look' AND k.status = 'findings' AND k.read_at IS NULL AND k.findings IS NOT NULL
      AND (x.approved_doc IS NOT NULL OR (EXISTS (SELECT 1 FROM advisor_points p WHERE p.name LIKE 'K' || k.id || '.%') AND ${approved})
        OR EXISTS (SELECT 1 FROM questions y WHERE y.task_id = k.task_id AND y.kind = 'pr-body' AND y.approved_doc IS NOT NULL AND y.advice IS NOT NULL AND y.id > k.question_id)) ORDER BY k.id`)) {
    if (client && k.client !== client) continue;
    const left = findingsLeft(db, k);
    if (!left) continue;
    const more = left.n - 1;
    const passed = k.replaced ? passedText(db, k) : null;
    out.push({ ref: `K${k.id}`, task: k.task_id, initiative: k.ini_name, at: k.done_at, text: `${passed ? `On ${passed.on}, which a later one replaced, the advisor found ${plural(left.n, 'thing')}` : `The advisor found ${plural(left.n, 'thing')} in ${k.second ? `the fixes of ${k.task_id}` : `the text of ${k.task_id}'s PR`}`}: "${left.first}"${more ? `, and ${more} more` : ''}.${passed ? ` ${capital(passed.since)}.` : ''}`, approved: true, closed: !!k.closed });
  }
  return out;
}

/** Whether the advisor's work comes soon: a session has it, or can take it. At a usage limit neither is so, since all share the account. */
function comes(db: DB, client: string, given: boolean): boolean {
  const down = advisorDown(db, client);
  return !down || (given && down.kind !== 'limit');
}

/** Whether a briefing is on its way: due or in progress, and not held while no session of the advisor can work. */
export const adviceComes = (db: DB, b: BriefingRow): boolean => ['queued', 'briefing'].includes(b.status) && comes(db, b.client, b.status === 'briefing');

/** Whether an answer to a look at a PR's text is on its way: it waits, and a session has it or can take it. */
export const lookComes = (db: DB, k: CheckRow | undefined): boolean => k?.status === 'waiting' && comes(db, k.client, k.advisor !== null);

/** What the close of a merged task still gives the advisor time for: a briefing or a look on its way, for 30 minutes from when it was due. Null when there is none. */
export function adviceToCome(db: DB, taskId: string): string | null {
  const young = (at: string) => nowMs() - Date.parse(at) < ADVICE_WAIT_MS;
  const b = latestBriefing(db, taskId);
  if (b && adviceComes(db, b) && young(b.created_at)) return `the advisor's briefing on round ${b.round}, for ${ADVICE_WAIT_MS / 60_000} minutes at most`;
  if (waitingLooks(db, 'task_id', taskId).some((k) => young(k.requested_at) && lookComes(db, k))) return `the advisor's check of the PR's text, for ${ADVICE_WAIT_MS / 60_000} minutes at most`;
  return null;
}
const ADVICE_WAIT_MS = 30 * 60_000;

/** The text of a closed task's briefing, kept because the developer had not read it, goes a day after they did: a pane it is open in still has it. */
function forgetRead(db: DB): void {
  const before = new Date(nowMs() - 24 * 60 * 60_000).toISOString();
  const gone = run(db, `UPDATE briefings SET text = NULL, deleted_at = ? WHERE deleted_at IS NULL AND text IS NOT NULL AND read_at IS NOT NULL AND read_at < ?
    AND task_id IN (SELECT id FROM tasks WHERE closed_at IS NOT NULL)`, now(), before).changes;
  if (gone) dropPointTexts(db);
}

/** Records the developer's read of a briefing, of a look's findings, or of both: only what was before them. */
function recordRead(db: DB, b: BriefingRow | undefined, k: CheckRow | undefined): void {
  const at = now();
  if (b?.status === 'written' && b.text) {
    run(db, 'UPDATE briefings SET reads = reads + 1, read_at = COALESCE(read_at, ?), last_read_at = ? WHERE id = ?', at, at, b.id);
    if (!b.read_at) logEvent(db, 'briefing-read', `briefing B${b.id} read by the developer`, { task: b.task_id });
  }
  if (k?.status === 'findings' && !k.read_at) {
    run(db, 'UPDATE advisor_checks SET read_at = ? WHERE id = ?', at, k.id);
    logEvent(db, 'advisor-look-read', `the findings of K${k.id} read by the developer`, { task: k.task_id });
  }
}

/** callboard briefing read: the console's, which names what it showed: the briefing B<n> (else the latest), and the look K<n> whose findings stood beside it. */
export function readBriefing(db: DB, taskId: string, briefing?: number, look?: number): string {
  if (!q.task(db, taskId)) throw new Error(`no task ${taskId}`);
  const b = briefing === undefined ? (look === undefined ? latestBriefing(db, taskId) : undefined) : one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ? AND task_id = ?', briefing, taskId);
  if (!b && briefing !== undefined) throw new Error(`${taskId} has no briefing B${briefing}`);
  const k = look === undefined ? undefined : one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE id = ? AND task_id = ? AND purpose = 'look'", look, taskId);
  if (!k && look !== undefined) throw new Error(`${taskId} has no look K${look}`);
  if (!b && !k) throw new Error(`${taskId} has no briefing: the advisor briefs a pair task once its review converges`);
  if (b && !k && (b.status !== 'written' || !b.text)) return b.deleted_at ? `${taskId}'s briefing was deleted when the task closed` : `${taskId}: ${briefingLine(db, b)}`;
  recordRead(db, b, k);
  return `${taskId}: your read of the briefing is recorded`;
}

/** An earlier briefing the developer has not read, and each finding on an earlier text that nobody answered, beside what is shown: its ref, a title, and its Markdown. What the author answered is among the points. */
export function unreadBeside(db: DB, taskId: string, shown: readonly string[]): { ref: string; title: string; text: string }[] {
  const qn = questionBeside(db, taskId);
  const refs = new Set([...unreadAdvice(db).filter((u) => u.task === taskId).map((u) => u.ref), ...(qn?.status === 'open' ? passedLooks(db, qn).map((k) => `K${k.id}`) : [])]);
  return [...refs].filter((ref) => !shown.includes(ref)).flatMap((ref) => {
    const id = Number(ref.slice(1));
    if (ref[0] === 'K') {
      const k = one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', id)!;
      const [text, passed] = [findingsText(db, k), passedText(db, k)];
      return text ? { ref, title: passed ? passedTitle(passed, k) : `what it found in the PR's text for Q${k.question_id}, which you have not read (${ref})`, text } : [];
    }
    const b = one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ?', id)!;
    return { ref, title: `an earlier briefing you have not read (${ref}, on round ${b.round})`, text: b.text! };
  });
}

/** The earlier briefings among what unreadBeside gives, which count towards what is open. */
export const briefingsOf = (db: DB, beside: readonly { ref: string }[]): BriefingRow[] =>
  beside.filter((u) => u.ref[0] === 'B').map((u) => one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ?', Number(u.ref.slice(1)))!);

/**
 * The briefing as the developer reads it, and what the advisor's look at the
 * PR's text found, after it: how many of its points are open first, then what
 * is open, and last what the author settled. With ref (B<n> or K<n>), that one alone. Each
 * read is counted, and the first recorded. Another that waits for a read is
 * named, not shown. full: a briefing from when it had a depth, with the
 * addendum a short one left out.
 */
export function showBriefing(db: DB, taskId: string, opts: { developer: boolean; full?: boolean; ref?: string }): string {
  const task = q.task(db, taskId);
  if (!task) throw new Error(`no task ${taskId}`);
  const id = opts.ref ? Number(opts.ref.slice(1)) : 0;
  const lookAlone = opts.ref?.startsWith('K') ? one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE id = ? AND task_id = ? AND purpose = 'look'", id, taskId) : undefined;
  const b = !opts.ref ? latestBriefing(db, taskId) : opts.ref.startsWith('B') ? one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ? AND task_id = ?', id, taskId) : undefined;
  if (opts.ref && !b && !lookAlone) throw new Error(`${taskId} has no ${opts.ref.startsWith('B') ? 'briefing' : 'look'} ${opts.ref}`);
  const k = opts.ref ? lookAlone : taskLook(db, taskId);
  const found = k?.status === 'findings' && k.findings ? k : undefined;
  const beside = unreadBeside(db, taskId, [b ? `B${b.id}` : '', found ? `K${found.id}` : '']);
  const others = beside.map((u) => `Also waiting for you, ${u.title}: callboard briefing show ${taskId} ${u.ref}`);
  const stand = opts.ref ? null : pointsStand(db, taskId, briefingsOf(db, beside));
  const passed = found ? passedText(db, found) : null;
  // By its own name a look shows whole, whatever became of it; beside the points, what is not among them.
  const findings = found && (findingsText(db, found) ?? (opts.ref ? found.findings! : null));
  const look = [
    ...(findings ? ['', passed ? `${capital(passedTitle(passed, found!))}:` : `${found!.second ? 'What its check of the fixes found' : "What it found in the PR's text"} for Q${found!.question_id} (K${found!.id}):`, '', findings] : []),
    ...(opts.ref ? [] : openLines(db, taskId)),
    ...(others.length ? ['', ...others] : []),
    ...(opts.ref ? [] : settledLines(db, taskId, stand?.settled ?? '')),
  ];
  if (lookAlone) {
    if (!found) throw new Error(`the look K${lookAlone.id} found nothing to read`);
    if (opts.developer) recordRead(db, undefined, found);
    return look.slice(1).join('\n');
  }
  if (!b) throw new Error(`${taskId} has no briefing: the advisor briefs a pair task once its review converges. To ask it something now: callboard advisor consult briefing:${taskId} "<question>"`);
  if (b.deleted_at && !look.length) throw new Error(`${taskId}'s briefing was deleted when the task closed`);
  if (opts.developer) {
    recordRead(db, b, found);
    // A finding on a text that another replaced shows here as a point.
    if (!opts.ref) for (const id of pointLooks(db, taskId)) if (id !== found?.id) recordRead(db, undefined, one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', id));
  }
  if (b.deleted_at || b.status !== 'written' || !b.text) return [b.deleted_at ? `${taskId}: its briefing was deleted when the task closed` : `${taskId}: ${briefingLine(db, b)}`, ...(stand ? ['', stand.top] : []), ...look].join('\n');
  const qs = questionsOf(db, b.id);
  const p = b.advisor ? q.participant(db, b.advisor) : undefined;
  const bySection = bySectionOf(qs.map((x) => x.section));
  const left = opts.full || opts.ref ? b.text : textOpen(db, b);
  return [
    `Briefing on ${taskLabel(task)}${titleBeyond(task) ? ` ("${titleBeyond(task)}")` : ''}, round ${b.round} (commit ${b.commit_sha.slice(0, 10)}), written ${ago(b.written_at)} by ${p?.agent_name ?? 'the advisor'}${postState(db, b) ? `; ${postState(db, b)}` : ''}.`,
    ...[stackLine(db, taskId, `callboard stack show ${taskId}`)].filter((x) => x !== null),
    ...(qs.length ? [`It asked the author ${plural(qs.length, 'question')}${bySection.length ? ` (${bySection.map(([t, n]) => `${t}: ${n}`).join('; ')})` : ''}.`] : []),
    ...(b.docs_note || b.docs_none ? [forDocsLine(b)] : []),
    ...(task.closed_at ? [] : [`To ask about it: callboard advisor consult briefing:${taskId} "<question>"`]),
    '',
    ...(stand ? [stand.top, ''] : []),
    opts.full ? b.text : left ? shownText(left, b.depth, taskId) : 'The author settled every point of the briefing: they are below.',
    ...look,
  ].join('\n');
}

/**
 * What else the advisor said on a task, beside the briefing given, for the
 * advisor asked about it: the earlier briefings that say something, and the
 * findings of each look at the PR's text (of one question's, when given).
 * Read or not: the developer reads the advice, then asks about it.
 */
function saidBeside(db: DB, taskId: string, briefing: number | undefined, question?: number): string[] {
  const bs = question === undefined
    ? all<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' AND text IS NOT NULL AND (disagrees = 1 OR bigger = 1) AND id != ? ORDER BY id DESC", taskId, briefing ?? 0) : [];
  const ks = all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND status = 'findings' AND findings IS NOT NULL AND question_id = COALESCE(?, question_id) ORDER BY id DESC", taskId, question ?? null);
  return [
    ...bs.flatMap((b) => ['', `The advisor's earlier briefing B${b.id}, on round ${b.round} (commit ${b.commit_sha.slice(0, 10)}):`, '', b.text!]),
    ...ks.flatMap((k) => ['', `The findings of the advisor's look K${k.id}, on the text of Q${k.question_id}:`, '', k.findings!]),
  ];
}

/** What becomes of the briefing's "for the docs" note when the task closes, in one line. */
export function forDocsLine(b: BriefingRow): string {
  if (b.docs_idea) return `For the docs: proposed as idea ${ideaId(b.docs_idea)} when the task closed.`;
  if (b.docs_dropped) return `For the docs: not proposed; ${b.docs_dropped}.`;
  if (b.docs_note) return `For the docs: when the task closes, the advisor's note is proposed to you as an idea labeled ${DOCS_LABEL}: "${parseDocsNote(b.docs_note).title}".`;
  return `For the docs: nothing; ${b.docs_none}.`;
}

const pointLines = (views: ReturnType<typeof pointViews>): string[] => views.map((v) => `- ${v.name}${v.on ? ` (${v.on})` : ''} ${v.text.replace(/\s*\n\s*/g, ' ')}\n  ${v.words}`);

/** Each point the author was sent or answered that is still open. */
function openLines(db: DB, taskId: string): string[] {
  const open = pointViews(db, taskId).filter((v) => v.standing === 'open');
  return open.length ? ['', 'Still open:', '', ...pointLines(open)] : [];
}

/** Each point the author settled, under the count of all, and the comment their approval would post when it is not the briefing as shown. */
function settledLines(db: DB, taskId: string, count: string): string[] {
  const views = pointViews(db, taskId);
  if (!views.length) return [];
  const settled = views.filter((v) => v.standing !== 'open');
  const b = offeredBriefing(db, taskId);
  const without = !!b?.text && publicText(textLeft(db, b)) !== b.text.trim();
  const text = b?.text && (without || textOpen(db, b) !== b.text) ? offeredText(db, b) : null;
  return [...(settled.length ? ['', `${count}:`, '', ...pointLines(settled)] : []),
    ...(text ? ['', `As --briefing B${b!.id} would post it${without ? ', without the points that are fixed or about the stack' : ''}:`, '', text] : [])];
}

/** callboard briefing skip: the developer calls off a briefing they do not want, its look at the PR's text with it, and a question that waits for either, or for the author's answers, comes to them now. */
export function skipBriefing(db: DB, taskId: string): string {
  const b = latestBriefing(db, taskId);
  const looks = waitingLooks(db, 'task_id', taskId);
  const coming = !!b && ['queued', 'briefing'].includes(b.status);
  const opened = skipWait(db, taskId);
  if (!coming && !looks.length) {
    if (opened) return `${taskId}: ${opened}, with the advisor's points as they stand`;
    throw new Error(`${taskId} has no briefing waiting to be written`);
  }
  if (coming) setBriefing(db, b, 'failed', 'you called it off');
  for (const k of looks) dropLook(db, k, 'the developer called it off');
  return `${taskId}: ${coming ? `the briefing on round ${b.round}` : "the advisor's check of the PR's text"} is called off${opened ? `, and ${opened}` : ''}. To ask for one later: callboard briefing ask ${taskId}`;
}

const proposalsWait = (n: number) => `${plural(n, 'proposal')} ${n === 1 ? 'waits' : 'wait'}`;

/** The memory-maker's last batch in this launch. */
function lastBatch(db: DB, p: ParticipantRow, launch: LaunchRow): HandoffRow | undefined {
  return one<HandoffRow>(db, `SELECT * FROM handoffs WHERE task_id = ? AND kind = '${MEMORY_KIND}' AND to_participant = ? AND created_at >= ? ORDER BY id DESC LIMIT 1`, p.task_id, p.id, launch.requested_at);
}

/**
 * What stands between a batch and the memory-maker's turn on it, and what
 * settles that: null once it was received. While whether it was typed is
 * uncertain, driveMemory makes no other. Proposals may have come since it was
 * made, so what waits now does not say what it holds.
 */
function undelivered(c: Ctx, h: HandoffRow | undefined, p: ParticipantRow): { why: string; action: string } | null {
  if (!h || (h.status === 'sent' && h.received_at) || h.status === 'cancelled') return null;
  const batch = `H${h.id}, the last proposal batch for ${p.agent_name},`;
  const resolve = `callboard handoff resolve H${h.id}`;
  if (h.status === 'uncertain') return { why: `whether ${batch} was typed is not known, and no other batch goes there until you settle that`, action: `callboard handoff show H${h.id}; then ${resolve} --delivered or --resend` };
  if (h.status === 'sent') {
    return { why: `${batch} was typed, with no sign that it arrived`,
      action: `look in its session: ${c.adapter.attachCommand(p.adapter_ref!)}; if the batch sits in the input box, press Enter there; if it arrived, ${resolve} --delivered; if it was lost, ${resolve} --resend` };
  }
  return { why: `${batch} is not typed yet`, action: `callboard handoff show H${h.id}` };
}

/**
 * What keeps a memory-maker that is not idle from its proposals, and what to
 * do: null for one at work, or on a first try to start. Its state alone does
 * not tell. Callboard's own record of typing a batch reads as a turn begun,
 * whether or not the batch arrived, and only a hook since then shows one. A
 * launch not confirmed has no state, and one that fails is replaced at once.
 */
function stalled(c: Ctx, p: ParticipantRow, launch: LaunchRow): { why: string; action: string } | null {
  const db = c.db;
  if (launch.status === 'confirmed') {
    const last = lastBatch(db, p, launch);
    const ev = eventState(db, p);
    return last && receiptOverdue(db, last) && ev.state === 'working' && ev.at! <= last.sending_at! ? undelivered(c, last, p) : null;
  }
  const look = `look in its session: ${c.adapter.attachCommand(launch.adapter_ref)}`;
  if (launch.status === 'ambiguous') {
    return { why: `Callboard cannot tell which session is the memory-maker's (${launch.cause}), and gives it nothing`, action: `${look}; then callboard launch abandon L${launch.id}, and a fresh one starts on the next pass` };
  }
  const before = one<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? AND id < ? ORDER BY id DESC LIMIT 1', p.id, launch.id);
  if (before?.status !== 'failed') return null;
  return { why: `the memory-maker's session does not start (${failure(before)}), and Callboard is trying again with L${launch.id}`, action: look };
}

/**
 * What keeps a memory-maker from its proposals though it is not idle: first a
 * prompt only the developer can answer, at once; then what stalled says; then
 * one turn that has run for hours, whatever it still does. Null for one idle,
 * or at work for less.
 */
function stuck(c: Ctx, client: string, p: ParticipantRow, launch: LaunchRow): { why: string; action: string } | null {
  const attach = c.adapter.attachCommand(launch.adapter_ref);
  if (p.state === 'permission') return { why: `${p.agent_name} is showing a permission prompt or dialog, which Callboard will not answer`, action: `answer it in ${attach}` };
  const stall = stalled(c, p, launch);
  if (stall || launch.status !== 'confirmed' || eventState(c.db, p).state === 'idle') return stall;
  const began = one<{ at: string | null }>(c.db, "SELECT MAX(at) AS at FROM hook_events WHERE launch_id = ? AND event IN ('delivered', 'said', 'UserPromptSubmit')", launch.id)?.at ?? launch.requested_at;
  if (nowMs() - Date.parse(began) <= PROPOSALS_FLAG_MS) return null;
  return { why: `${p.agent_name} has been on one turn for ${ago(began).replace(/ ago$/, '')}, and gets nothing more until it ends`,
    action: `look in its session: ${attach}; if it is stuck, end it, and the advisor pool's sessions with it: callboard advisor restart --workspace ${client}` };
}

/** Why no memory-maker session runs, for attention and status, and when the next try to start one comes; null when nothing went wrong. */
function notRunning(db: DB, client: string, launch: LaunchRow | undefined): string | null {
  const problem = getSetting(db, `memory_maker_problem:${client}`, '');
  if (problem || launch?.status !== 'failed') return problem || null;
  const down = advisorDown(db, client);
  return down ? downWords(down) : `the memory-maker's session did not start (${failure(launch)}); Callboard tries again on its next pass`;
}

/** A failed launch and its cause, in words. */
const failure = (l: LaunchRow) => `L${l.id}: ${(l.cause ?? 'unknown cause').replace(NOT_STARTED, '')}`;

/** How long proposals may wait beside a memory-maker that is not at work on them before the developer is told. */
const PROPOSALS_FLAG_MS = 2 * 60 * 60_000;

/**
 * Each workspace whose proposals have waited for hours while its
 * memory-maker sat idle, did not run, or was on one turn all that time, for
 * attention: why, and what to do; and each whose memory-maker shows a
 * permission prompt, however long they have waited. One at work on a turn for
 * less is left out, and so is a first try to start, and a launch that waits
 * in line, which has an item of its own.
 */
export function proposalsHeld(c: Ctx, client?: string): { client: string; participant: string | null; at: string; text: string; action: string }[] {
  const db = c.db;
  const old = (at: string | null) => !!at && nowMs() - Date.parse(at) > PROPOSALS_FLAG_MS;
  const out: ReturnType<typeof proposalsHeld> = [];
  for (const w of all<{ client: string; n: number; at: string }>(db, "SELECT client, COUNT(*) AS n, MIN(proposed_at) AS at FROM advisor_proposals WHERE status = 'waiting' GROUP BY client ORDER BY client")) {
    // The workspace's one item says so while no session can work (advisorStopped).
    if ((client && w.client !== client) || advisorDown(db, w.client)) continue;
    const p = memoryMakerOf(db, w.client);
    const launch = p ? q.latestLaunch(db, p.id) : undefined;
    const asks = p?.state === 'permission' && runs(p, launch);
    if (!old(w.at) && !asks) continue;
    const restart = `callboard advisor restart --workspace ${w.client}`;
    let why: string;
    let action = `see its session and what holds it: callboard advisor status --workspace ${w.client}`;
    const stall = p && runs(p, launch) ? stuck(c, w.client, p, launch) : null;
    if (stall) {
      ({ why, action } = stall);
    } else if (p && runs(p, launch)) {
      const ev = eventState(db, p);
      if (ev.state !== 'idle' || !old(ev.at)) continue;
      const hooks = deliverable(c, p, { settle: false });
      const info = hooks.ok ? unlessStuck(() => c.adapter.inspect(launch.adapter_ref), null) : null;
      const screen = info ? c.adapter.screenLooksIdle(info) : null;
      const last = lastBatch(db, p, launch);
      const undone = undelivered(c, last, p);
      if (undone && last!.status === 'uncertain') {
        ({ why, action } = undone); // First: a session that can be typed into again would still get nothing.
      } else if (typedHold(db, p)) {
        why = `${p.agent_name} is idle, but was typed into, so Callboard types nothing there until it is released`;
        action = `when you are done there: ${releaseCommand(db, p)}`;
      } else if (!hooks.ok) {
        why = hooks.why;
      } else if (screen && !screen.idle) {
        why = `${p.agent_name} is idle, and Callboard cannot type into it (${screen.why})`;
        action = `clear what is on its screen: ${c.adapter.attachCommand(launch.adapter_ref)}; or start fresh sessions, the whole advisor pool's too: ${restart}`;
      } else {
        const waiting = all<ProposalRow>(db, "SELECT * FROM advisor_proposals WHERE client = ? AND status = 'waiting' ORDER BY id", w.client);
        if (undone) {
          ({ why, action } = undone);
        } else if (nextBatch(db, w.client, p, launch, waiting).due) {
          why = `${p.agent_name} is idle, and Callboard has not given it ${w.n === 1 ? 'it' : 'them'}`;
        } else {
          why = `it ended its turn without settling ${w.n === 1 ? 'it' : 'them'}, and gets ${w.n === 1 ? 'it' : 'them'} again only with the next proposal`;
          action = `see why in its session: ${c.adapter.attachCommand(launch.adapter_ref)}; or start fresh sessions, the whole advisor pool's too: ${restart}`;
        }
      }
    } else {
      if (p && waitOf(db, p.id)) continue;
      why = notRunning(db, w.client, launch) ?? 'the memory-maker is not running';
    }
    out.push({ client: w.client, participant: p?.id ?? null, at: w.at, text: `${plural(w.n, 'proposal')} for the advisor's memory ${w.n === 1 ? 'waits' : 'wait'}, the oldest for ${ago(w.at).replace(/ ago$/, '')}: ${why}`, action });
  }
  return out;
}

/** The memory-maker's line in status, and the proposals waiting for it. */
function memoryMakerLines(c: Ctx, client: string): string[] {
  const db = c.db;
  const waiting = proposalsOf(db, client, 'waiting');
  const p = memoryMakerOf(db, client);
  const launch = p ? q.latestLaunch(db, p.id) : undefined;
  const out: string[] = [];
  if (p && runs(p, launch)) {
    const stall = waiting.length ? stuck(c, client, p, launch) : null;
    const can = waiting.length ? deliverable(c, p) : null;
    const last = lastBatch(db, p, launch);
    const undone = waiting.length ? undelivered(c, last, p) : null;
    const held = can?.ok && !undone && !nextBatch(db, client, p, launch, waiting).due
      ? `; it ended its turn without settling ${waiting.length === 1 ? 'it' : 'them'}, so ${waiting.length === 1 ? 'it goes' : 'they go'} to it again with the next proposal, or to a fresh one: callboard advisor restart --workspace ${client}`
      : '';
    const why = stall ? `${stall.why}: ${stall.action}` : undone && last!.status === 'uncertain' ? `${undone.why}: ${undone.action}` : can && !can.ok && eventState(db, p).state === 'idle' ? can.why : null;
    out.push(`  memory-maker ${p.agent_name} (${p.id}): L${launch.id} ${launch.status}, ${p.state} (${launch.adapter_ref}); ${why ? `${proposalsWait(waiting.length)}: ${why}` : `settling ${plural(waiting.length, 'proposal')}${held}`}; attach: ${c.adapter.attachCommand(launch.adapter_ref)}`);
  } else if (p && waitOf(db, p.id)) {
    out.push(`  memory-maker ${p.agent_name}: its launch waits for memory (${waitOf(db, p.id)!.reason})`);
  } else {
    out.push(`  memory-maker: ${waiting.length ? (notRunning(db, client, launch) ?? 'starts on the next pass') : 'not running; it starts when an advisor proposes a change to the memory'}`);
  }
  if (waiting.length) {
    out.push(`  proposals waiting (${waiting.length}):`);
    for (const x of waiting) out.push(`    ${proposalLine(proposalView(db, x))}`);
  }
  return out;
}

/** What a slot's live session does, in words: on standby, or what it started for or was handed. */
function sessionWork(st: ReturnType<typeof slotState>): string {
  if (!st.ours || !st.s) return 'started between briefings';
  if (st.s.item === 'standby') return 'on standby: its notes loaded, no case; the next briefing or question takes it';
  return `serving ${st.s.item.startsWith('briefing:') ? `the briefing on ${st.s.task_id}` : st.s.item}`;
}

/** How the agents view labels an advisor session: the memory-maker, or a slot on standby or serving. */
export function advisorLabel(db: DB, p: ParticipantRow): string {
  if (isMemoryMaker(db, p)) return 'memory-maker';
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const latest = q.latestLaunch(db, p.id);
  const live = !!latest && LIVE.includes(latest.status) && (s?.launch_id === null || s?.launch_id === latest.id) && !sessionGone(p);
  if (!live || !s) return 'advisor';
  return s.item === 'standby' ? 'advisor · standby' : `advisor · ${s.task_id ?? s.item}`;
}

/**
 * Whether a session exited although its launch keeps its last status until
 * the next one replaces it: its participant is offline, ended, or failed, or
 * its pane exited. Such a slot serves nothing, as advisor status reads it.
 */
const sessionGone = (p: ParticipantRow) => ['offline', 'ended', 'failed'].includes(p.status) || p.state === 'exited';

/** What the agents view opens for an advisor session, as advisor status and advisor memory --log tell it. */
export type AdvisorStanding =
  | { kind: 'advisor'; client: string; task: string | null; item: string; doing: string; since: string; sinceAgo: string }
  | { kind: 'standby'; client: string; since: string; sinceAgo: string; held: string | null }
  | { kind: 'memory-maker'; client: string; waiting: string[]; changes: string[]; notes: number; changeCount: number };

/**
 * An advisor session for the agents view's pane: the memory-maker, with
 * the proposals waiting for it and its last changes; a slot on standby, and
 * since when; or a slot serving a task or item, with what it does there and
 * since when. Null for a slot with no live session, as advisorLabel tells it.
 */
export function advisorStanding(c: Ctx, p: ParticipantRow): AdvisorStanding | null {
  const db = c.db;
  const client = advisorWorkspace(db, p);
  if (!client) return null;
  if (isMemoryMaker(db, p)) {
    const log = all<LogRow>(db, 'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id DESC LIMIT 5', client);
    return {
      kind: 'memory-maker', client,
      waiting: proposalsOf(db, client, 'waiting').map((x) => proposalLine(proposalView(db, x))),
      changes: log.map((r) => `${ago(r.at)}: N${r.note_id} ${r.action === 'add' ? 'added' : r.action === 'change' ? 'changed' : 'removed'}: ${(r.action === 'remove' ? r.before : r.after) ?? ''} Because: ${r.prompted_by}`),
      notes: notesOf(db, client).length,
      changeCount: one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_memory_log WHERE client = ?', client)!.n,
    };
  }
  const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
  const latest = q.latestLaunch(db, p.id);
  if (!s || !latest || !LIVE.includes(latest.status) || (s.launch_id !== null && s.launch_id !== latest.id) || sessionGone(p)) return null;
  if (s.item === 'standby') {
    const held = typedHold(db, p);
    return { kind: 'standby', client, since: s.assigned_at, sinceAgo: ago(s.assigned_at), held: held ? `you typed into it at ${held.at}; release it to put it back on standby: callboard release ${p.id}` : null };
  }
  const work = sessionWork({ s, launch: latest, ours: true, live: true });
  return { kind: 'advisor', client, task: s.task_id, item: s.item, doing: busyReason(c, p) ?? `idle, ${work}: it keeps the case for your questions about it`, since: s.assigned_at, sinceAgo: ago(s.assigned_at) };
}

export function statusLines(c: Ctx, client: string): string[] {
  const db = c.db;
  const s = advisorSettings(db, client);
  const off = valueOf(prefsFor(db, { client }), 'advisor') === 'off';
  const max = maxSessions(db, client);
  const want = standbyWanted(db, client);
  const out = [`Advisor for workspace ${client}: ${s.harness}-advisor on ${s.harness}${s.model ? ` (model ${s.model})` : ''}, up to ${plural(max, 'session')} at once, ` +
    `${want ? `${want} kept on standby` : advisorLaned(db, client) ? 'none kept on standby in its lane, so each briefing or question starts a session' : 'none kept on standby'}` +
    `${off ? '; turned off for this workspace (callboard pref set --workspace ' + client + ' advisor on)' : ''}`];
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) out.push(`  cannot start: ${prof.problem}`);
  const down = advisorDown(db, client);
  if (down) out.push(`  ${downWords(down)}${down.until === null ? `. To try again: callboard advisor restart --workspace ${client}` : ''}`);
  const slots = advisorsOf(db, client);
  const live = slots.map((p) => ({ p, st: slotState(c, p) })).filter((x) => x.st.live && x.st.launch);
  const standby = live.filter((x) => onStandby(x.st)).length;
  out.push(`  pool: ${live.length - standby} serving, ${standby} on standby, of ${max}` +
    (standbyTarget(c, client).want > standby ? `; standby refills ${(() => { const why = refillBlocked(c, client); return why ? `when it may (now: ${why})` : 'on the next pass'; })()}` : ''));
  if (!slots.length) out.push(`  sessions: none yet; one starts when a briefing is due or you ask the advisor something, or with callboard advisor restart --workspace ${client}`);
  for (const p of slots) {
    const launch = q.latestLaunch(db, p.id);
    const st = slotState(c, p);
    if (!launch || !LIVE.includes(launch.status) || !st.live) {
      const last = launch && LIVE.includes(launch.status) ? 'exited' : launch?.status;
      out.push(`  ${p.agent_name}: no session${launch ? ` (last: L${launch.id} ${last}${launch.cause ? `, ${launch.cause}` : ''})` : ''}`);
      continue;
    }
    const busy = onStandby(st) ? (typedHold(db, p) ? 'you typed into it; release it to put it back on standby: callboard release ' + p.id : null) : busyReason(c, p);
    out.push(`  ${p.agent_name} (${p.id}): L${launch.id} ${launch.status}, ${p.state} (${launch.adapter_ref}); ${sessionWork(st)}${busy ? `; ${busy}` : ''}; attach: ${c.adapter.attachCommand(launch.adapter_ref)}`);
  }
  out.push(...memoryMakerLines(c, client));
  const notes = notesOf(db, client).length;
  const changes = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_memory_log WHERE client = ?', client)!.n;
  out.push(`  memory: ${plural(notes, 'note')}, ${plural(changes, 'change')}, read by every session, written by the memory-maker alone (callboard advisor memory --workspace ${client} [--log])`);
  const open = all<BriefingRow>(db, `SELECT b.* FROM briefings b JOIN tasks t ON t.id = b.task_id WHERE b.client = ? AND t.closed_at IS NULL
    AND b.id = (SELECT MAX(id) FROM briefings WHERE task_id = b.task_id) ORDER BY b.id`, client);
  out.push(open.length ? '  briefings on open tasks:' : '  briefings on open tasks: none');
  for (const b of open) out.push(`    ${b.task_id} round ${b.round}: ${briefingLine(db, b)}`);
  const waiting = all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE client = ? AND status = 'waiting' ORDER BY id", client);
  for (const x of waiting) out.push(`  your question C${x.id} on ${x.item}: ${x.advisor ? `with ${q.participant(db, x.advisor)?.agent_name ?? x.advisor}` : x.reason ?? 'waiting for a session'}`);
  const ev = briefingEvidence(db, client);
  const consults = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_consults WHERE client = ?', client)!.n;
  if (ev.rows.length || consults) {
    out.push(`  so far: ${summaryOf(ev)}; ${plural(consults, 'question')} from you in all. Each briefing: callboard advisor briefings --workspace ${client}`);
  }
  return out;
}

/** One written briefing, as evidence for whether briefing every convergence is worth it. */
export interface BriefingEvidence {
  id: number;
  task: string;
  round: number;
  written: string;
  /** Its words, and what it said; null for one written while it had other sections. */
  words: number | null;
  says: 'disagrees' | 'bigger picture' | 'both' | 'nothing' | null;
  /** How many times the developer opened it in Callboard: briefing show, the briefing pane, the PR-body dialog. */
  reads: number;
  /** Whether a digest that carried it in brief was read. */
  digest: boolean;
  /** posted: a comment on the PR Callboard opened, whose reads Callboard cannot see; kept here: on that PR, but never to be posted (briefing show says why); not posted: not yet, or it failed; -: no PR Callboard opened. */
  onPr: 'posted' | 'kept here' | 'not posted' | '-';
  /** The developer's questions to the advisor about it, while it was the task's latest. */
  questioned: number;
  /** The advisor's questions to the author it took to write. */
  asked: number;
  /** Why the change was read, by the rules; '' for one from before them. sampled: they skip it, and it was read as a sample. */
  why: string;
  sampled: boolean;
  /** What the author did with its points, those of the look at the PR's text included. */
  fixed: number;
  kept: number;
  /** I<n> when close proposed its note for the docs; 'dropped' when close did not; 'none' when it had nothing; 'open' while the task is open with a note; '' with neither. */
  docs: string;
}

/**
 * The workspace's written briefings, oldest first, with how often the
 * developer read and questioned each and how many questions to the author
 * each took; and how many convergences were not briefed, by why.
 */
export function briefingEvidence(db: DB, client: string): { rows: BriefingEvidence[]; notWritten: { why: string; n: number }[]; prs: number; onPrs: number } {
  const written = all<BriefingRow>(db, 'SELECT * FROM briefings WHERE client = ? AND written_at IS NOT NULL ORDER BY written_at, id', client);
  const rows = written.map((b): BriefingEvidence => {
    // A question about briefing:<task> is about the latest briefing on the task when it was asked.
    const next = written.find((x) => x.task_id === b.task_id && x.round > b.round)?.written_at ?? null;
    const questioned = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_consults WHERE item = ? AND asked_at >= ? AND (? IS NULL OR asked_at < ?)',
      `briefing:${b.task_id}`, b.written_at, next, next)!.n;
    return {
      id: b.id, task: b.task_id, round: b.round, written: b.written_at!, words: b.words,
      says: b.disagrees === null ? null : b.disagrees ? (b.bigger ? 'both' : 'disagrees') : b.bigger ? 'bigger picture' : 'nothing', reads: b.reads, questioned, asked: questionsOf(db, b.id).length,
      digest: readInDigest(db, b.id),
      onPr: b.posted_url ? 'posted' : q.pr(db, b.task_id)?.recorded_by !== 'callboard' ? '-' : keptHere(db, b) ? 'kept here' : 'not posted',
      why: b.why ?? '', sampled: !!b.sampled, ...answered(db, b.task_id),
      docs: b.docs_idea ? ideaId(b.docs_idea) : b.docs_dropped ? 'dropped' : b.docs_none ? 'none' : b.docs_note ? 'open' : '',
    };
  });
  // Grouped by the first column, not by its name: the table has a why of its own.
  const notWritten = all<{ why: string; n: number }>(db, `SELECT CASE WHEN status = 'off' THEN 'the advisor was off' WHEN status = 'skipped' THEN 'skipped by its rules'
      WHEN reason IN ('the developer went on without it', 'you called it off') THEN 'you called it off'
      WHEN reason LIKE 'round %''s briefing replaced it' THEN 'a later round replaced it' WHEN status = 'failed' THEN 'it failed' ELSE 'still coming' END AS why,
    COUNT(*) AS n FROM briefings WHERE client = ? AND written_at IS NULL GROUP BY 1 ORDER BY n DESC, 1`, client);
  // Briefings written on tasks that have a PR, for each such PR: one, unless a round converged again before the approval or the developer asked for more.
  const withPr = rows.filter((x) => q.pr(db, x.task));
  return { rows, notWritten, prs: new Set(withPr.map((x) => x.task)).size, onPrs: withPr.length };
}

/** How many of the points a task's author was sent they fixed, how many they kept, and how many stand open. */
const answered = (db: DB, taskId: string): { fixed: number; kept: number; open: number } => {
  const views = pointViews(db, taskId);
  return { fixed: views.filter((v) => v.standing === 'fixed').length, kept: views.filter((v) => v.standing === 'kept').length, open: views.filter((v) => v.standing === 'open').length };
};

/** What the read of a change that the rules skip showed: whether they miss something. What its check of the PR's text found is told apart: a text with a figure gets that check without the sample too. */
export function sampleShowed(db: DB, b: BriefingRow): string {
  const own = pointViews(db, b.task_id).filter((v) => v.name.startsWith(`B${b.id}.`));
  const [fixed, kept, open] = (['fixed', 'kept', 'open'] as const).map((x) => own.filter((v) => v.standing === x).length);
  const inText = textFindings(db, b.task_id);
  return [b.disagrees ? 'it disagreed' : 'it had nothing against the change', fixed || kept ? `the author fixed ${fixed} and kept ${kept}` : '', open ? `${open} not answered or not in yet` : '',
    inText ? `its check of the PR's text found ${plural(inText, 'thing')}` : ''].filter(Boolean).join('; ');
}

/** How many things the looks at the task's texts found. */
const textFindings = (db: DB, taskId: string): number =>
  one<{ n: number }>(db, "SELECT COALESCE(SUM(COALESCE(count, 1)), 0) AS n FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND status = 'findings'", taskId)!.n;

/** What a workspace's whole sample showed, once its last read was written by then; null before. Its count takes only what the sampled briefings held against the change. */
export function sampleResult(db: DB, client: string, by: string): SampleResult | null {
  const read = all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND sampled = 1 AND status = 'written' AND julianday(written_at) <= julianday(?) GROUP BY task_id ORDER BY written_at, id LIMIT ?", client, by, SAMPLE_SIZE);
  if (read.length < SAMPLE_SIZE) return null;
  const code = read.map((b) => codeChange(db, b));
  return {
    read: read.length, held: read.filter((b) => b.disagrees).map((b) => ({ task: b.task_id, what: sampleShowed(db, b) })),
    inText: read.filter((b) => !b.disagrees && textFindings(db, b.task_id)).map((b) => b.task_id),
    code: code.filter((x) => x === 'yes').length, open: code.filter((x) => x === 'open').length,
  };
}

/** The evidence in one sentence. */
function summaryOf(ev: ReturnType<typeof briefingEvidence>): string {
  const r = ev.rows;
  const read = r.filter((x) => x.reads).length;
  const questioned = r.filter((x) => x.questioned).length;
  const sum = (f: (x: BriefingEvidence) => number) => r.reduce((a, x) => a + f(x), 0);
  const posted = r.filter((x) => x.onPr === 'posted').length;
  const short = r.filter((x) => x.says);
  const said = (...s: string[]) => short.filter((x) => s.includes(x.says!)).length;
  return [
    `${plural(r.length, 'briefing')} written${ev.notWritten.length ? ` (${ev.notWritten.map((x) => `${x.n} not: ${x.why}`).join('; ')})` : ''}`,
    ...(ev.prs ? [`${(ev.onPrs / ev.prs).toFixed(1)} for each PR`] : []),
    ...(short.length ? [`of ${short.length === r.length ? 'them' : `the ${short.length} short ones`}, ${said('disagrees', 'both')} disagreed, ${said('bigger picture', 'both')} gave a bigger picture, and ${said('nothing')} had nothing to add`] : []),
    `you opened ${read} of them${read ? `, ${plural(sum((x) => x.reads), 'time')} in all` : ''}`,
    `read ${r.filter((x) => x.digest).length} in a digest`,
    `questioned ${questioned}${questioned ? `, with ${plural(sum((x) => x.questioned), 'question')}` : ''}`,
    `they took ${plural(sum((x) => x.asked), 'question')} to authors`,
    ...(sum((x) => x.fixed + x.kept) ? [`of the points the authors answered, ${sum((x) => x.fixed)} fixed, ${sum((x) => x.kept)} kept`] : []),
    `${posted} posted on their PR${posted ? ', where Callboard does not see whether you read it' : ''}`,
  ].join('; ');
}

/** callboard advisor briefings: the evidence per workspace, each briefing a row. */
export function evidenceText(db: DB, client: string): string {
  const ev = briefingEvidence(db, client);
  const out = [`Briefings for workspace ${client}: what each said, how often you read and questioned it, and how many questions to the author it took.`];
  if (!ev.rows.length && !ev.notWritten.length) return `${out[0]}\nNone yet: the advisor reads the converged changes of pair tasks that its rules pick.`;
  out.push(`${summaryOf(ev)}.`, '');
  const head = ['Task', 'Round', 'Written', 'Words', 'Says', 'Opened', 'Digest', 'On PR', 'Your questions', 'To authors', 'For the docs'];
  const cells = ev.rows.map((x) => [x.task, String(x.round), localTime(x.written), x.words === null ? '-' : String(x.words), x.says ?? '-', String(x.reads), x.digest ? 'read' : '-', x.onPr, String(x.questioned), String(x.asked),
    x.docs === 'open' ? 'at close' : x.docs || '-']);
  const width = head.map((h, i) => Math.max(h.length, ...cells.map((c) => c[i]!.length)));
  for (const row of [head, ...cells]) out.push(row.map((c, i) => c.padEnd(width[i]!)).join('  ').trimEnd());
  const read = ev.rows.filter((x) => x.why);
  if (read.length) out.push('', 'Why each was read:', ...read.map((x) => `  ${x.task} round ${x.round}: ${x.why}${x.fixed || x.kept ? `; its points: ${x.fixed} fixed, ${x.kept} kept` : ''}`));
  const skipped = all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'skipped' ORDER BY id", client);
  if (skipped.length) out.push('', 'Skipped:', ...skipped.map((b) => `  ${b.task_id} round ${b.round}: ${b.reason}`));
  const samples = ev.rows.filter((x) => x.sampled).length;
  if (samples) out.push('', `${plural(samples, 'change')} that the rules skip ${samples === 1 ? 'was' : 'were'} read as a sample, one in ${SAMPLE_EVERY}.${samples >= SAMPLE_SIZE ? ' The sample has ended.' : ` It ends at ${SAMPLE_SIZE}.`}`);
  const whole = sampleResult(db, client, now());
  if (whole) out.push(...sampleTally(whole, client, false));
  out.push('', `To have every change read: callboard pref set [--workspace ${client} | --initiative <id>] advisor every`, `If briefings prove unneeded, turn them off for a workspace or an initiative: callboard pref set [--workspace ${client} | --initiative <id>] advisor off`);
  return out.join('\n');
}

/**
 * Every slot of a workspace is busy and work waits for one: the waiting work,
 * oldest first, why (the busy sessions, as the last pass found them), and
 * the sessions the developer may free. Null otherwise.
 */
export function advisorsFull(db: DB, client: string): { waiting: string[]; why: string; since: string; sessions: string[]; max: number } | null {
  if (advisorDown(db, client)) return null; // advisorStopped says why it waits: a free session would not help.
  const units = waitingUnits(db, client).filter((u) => u.kind !== 'overview' && (unitRow(u).reason ?? '').startsWith(POOL_FULL));
  if (!units.length) return null;
  const sessions = advisorsOf(db, client).filter((p) => {
    const l = q.latestLaunch(db, p.id);
    return !!l && LIVE.includes(l.status);
  }).map((p) => p.id);
  return { waiting: units.map(unitWords), why: unitRow(units[0]!).reason!.slice(POOL_FULL.length + 2), since: units[0]!.at, sessions, max: maxSessions(db, client) };
}

/**
 * callboard advisor free <session>, by its participant ID (the agent
 * names repeat across workspaces): the developer ends one busy advisor
 * session so that the work waiting for one starts in its slot now. What the
 * session was doing goes back to wait, for the next session that is free:
 * a briefing it was writing starts again, and your question or check goes
 * to a fresh session. A briefing it had written keeps; only its proposals
 * from it may be missing.
 */
export function freeAdvisor(c: Ctx, ref: string): string {
  const db = c.db;
  const p = q.participant(db, ref);
  const client = p ? advisorWorkspace(db, p) : null;
  if (!p || p.role !== 'advisor' || !client) throw new Error(`no advisor session ${ref}: callboard advisor status lists them`);
  if (isMemoryMaker(db, p)) throw new Error(`${p.agent_name} is the memory-maker, not one of the pool's sessions: it holds no slot, and ends by itself once no proposal waits`);
  const latest = q.latestLaunch(db, p.id);
  if (!latest || !LIVE.includes(latest.status) || !slotState(c, p).live) throw new Error(`${p.agent_name} is not running; nothing to free`);
  if (onStandby(slotState(c, p))) return `${p.agent_name} is on standby, so it is free already: the next briefing or question takes it at once.`;
  killAdvisorSession(c, latest);
  const was: string[] = [];
  const skip = new Set<string>();
  tx(db, () => {
    for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing'", p.id)) {
      requeue(db, b, 'you freed its advisor session for other work; it starts again in the next free one');
      logEvent(db, 'briefing-requeued', `briefing B${b.id}: its advisor session was freed by the developer`, { task: b.task_id });
      skip.add(`B${b.id}`);
      was.push(`writing your briefing on ${b.task_id}, which starts again in the next free session`);
    }
    for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'written' AND done_at IS NULL AND deleted_at IS NULL", p.id)) {
      run(db, 'UPDATE briefings SET done_at = ? WHERE id = ?', now(), b.id);
      was.push(`proposing what your briefing on ${b.task_id} taught it, which it may not have finished; the briefing keeps`);
    }
    for (const [t, k] of [['advisor_consults', 'C'], ['advisor_checks', 'K']] as const) {
      for (const r of all<{ id: number }>(db, `SELECT id FROM ${t} WHERE advisor = ? AND status = 'waiting'`, p.id)) {
        cancelOwn(db, `${t === 'advisor_consults' ? 'consult' : 'check'}:${k}${r.id}`, 'the developer freed its advisor session');
        cancelOwn(db, `case:${k}${r.id}`, 'the developer freed its advisor session');
        run(db, `UPDATE ${t} SET advisor = NULL, launch_id = NULL, reason = ? WHERE id = ?`, 'you freed its advisor session for other work; it goes to the next free one', r.id);
        skip.add(`${k}${r.id}`);
        was.push(k === 'C' ? `answering your question C${r.id}, which goes to the next free session` : `checking your PR body (K${r.id}), which goes to the next free session`);
      }
    }
    for (const o of givenOverviews(db, 'advisor', p.id)) {
      takeBack(db, o, 'you freed its advisor session for other work', true);
      skip.add(`O${o.id}`);
      was.push(`working on the overview O${o.id} of the stack of ${o.case_task}, which a later session takes`);
    }
    recordAdvisorEnd(db, p, latest, 'freed by the developer for other work');
  });
  dropWait(db, p.id);
  const before = new Set(waitingUnits(db, client).map(unitKey));
  driveAdvisor(c, client, skip);
  const placed = [...before].filter((k) => !skip.has(k) && !waitingUnits(db, client).some((u) => unitKey(u) === k));
  return [
    `${p.agent_name}'s session ended${was.length ? `; it was ${was.join('; and ')}` : ''}.`,
    placed.length ? `Started in the freed slot: ${placed.join(', ')}.` : 'Nothing else was waiting for a session.',
  ].join('\n');
}

/**
 * Before a rename, with no advisor session up: a prompt that waits for one
 * is cancelled, and its question or check goes back to wait, so the next pass
 * writes it anew. The prompt names folders that move, among the developer's
 * own words, which a change to its text could reach. A briefing or a case
 * needs no new prompt: a launch still waiting is told of it as it starts
 * (advisorLaunchText), and keeps its place in line. Call it inside the
 * rename's transaction.
 */
export function requeueUnsent(db: DB, client: string): void {
  const why = 'the workspace was renamed before its advisor session had it';
  for (const p of advisorsOf(db, client)) {
    const unsent = all<HandoffRow>(db, "SELECT * FROM handoffs WHERE to_participant = ? AND status = 'pending' AND kind IN ('advisor-case', 'advisor-consult', 'advisor-check', 'advisor-overview')", p.id);
    if (!unsent.length) continue;
    for (const t of ['advisor_consults', 'advisor_checks']) {
      run(db, `UPDATE ${t} SET advisor = NULL, launch_id = NULL, reason = ? WHERE advisor = ? AND status = 'waiting'`, why, p.id);
    }
    for (const o of givenOverviews(db, 'advisor', p.id)) takeBack(db, o, why, true);
    for (const h of unsent) {
      run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: ${why}`, h.id);
      logEvent(db, 'handoff-cancelled', `H${h.id} cancelled: ${why}`, { task: h.task_id });
    }
  }
}

/**
 * Ends every session of the workspace's advisors, and its memory-maker. Each
 * briefing in progress starts again in a fresh session in its slot; your
 * questions and checks that were with a session go back to wait for one;
 * with no work at all, the first slot starts on standby, with its notes
 * only. Proposals the memory-maker had go back to wait for a fresh one.
 */
export function restartAdvisor(c: Ctx, client: string): string {
  const db = c.db;
  const first = ensureAdvisor(db, client, 1);
  clearDown(db, client);
  const slots = advisorsOf(db, client);
  // The memory-maker too: the proposals it was given go to the next one, which starts on the next pass.
  const mm = memoryMakerOf(db, client);
  const live = [...slots, ...(mm ? [mm] : [])].flatMap((p) => {
    const launch = q.latestLaunch(db, p.id);
    return launch && LIVE.includes(launch.status) ? [{ p, launch }] : [];
  });
  // Every session is killed before any end is recorded: a tmux that stops answering part way fails no briefing.
  for (const { launch } of live) killAdvisorSession(c, launch);
  tx(db, () => {
    for (const { p, launch } of live) recordAdvisorEnd(db, p, launch, 'restarted by the developer');
  });
  for (const p of slots) dropWait(db, p.id);
  if (mm) {
    dropWait(db, mm.id);
    cancelMemoryHandoffs(db, mm, 'the developer restarted the advisor');
  }
  run(db, "UPDATE advisor_proposals SET taken_by = NULL, taken_at = NULL WHERE client = ? AND status = 'waiting'", client);
  for (const t of ['advisor_consults', 'advisor_checks']) {
    for (const r of all<{ id: number }>(db, `SELECT id FROM ${t} WHERE client = ? AND status = 'waiting' AND advisor IS NOT NULL`, client)) {
      cancelOwn(db, t === 'advisor_consults' ? `consult:C${r.id}` : `check:K${r.id}`, 'the developer restarted the advisor');
      cancelOwn(db, t === 'advisor_consults' ? `case:C${r.id}` : `case:K${r.id}`, 'the developer restarted the advisor');
      run(db, `UPDATE ${t} SET advisor = NULL, launch_id = NULL WHERE id = ?`, r.id);
    }
  }
  for (const o of givenOverviews(db, 'client', client)) takeBack(db, o, 'the developer restarted the advisor', true);
  const lines: string[] = [];
  for (const b of all<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id", client)) {
    const was = b.advisor ? q.participant(db, b.advisor) : undefined;
    if (!was) continue;
    // The one before it did not start: this one waits for the next try with it.
    const down = advisorDown(db, client);
    if (down) {
      requeue(db, b, downWords(down));
      continue;
    }
    // Its session has ended, so the slot takes the harness, model, and profile the settings name now.
    const p = ensureAdvisor(db, client, slotOf(client, was));
    const dir = b.checkout && existsSync(b.checkout) ? b.checkout : advisorHome(client);
    mkdirSync(dir, { recursive: true });
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", dir, p.id);
    run(db, 'UPDATE briefings SET started_at = ?, launch_id = NULL WHERE id = ?', now(), b.id);
    run(db, 'UPDATE advisor_sessions SET assigned_at = ?, launch_id = NULL WHERE participant = ?', now(), p.id);
    const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'start' });
    afterLaunch(c, briefingOf(db, b.task_id, b.round)!, r);
    lines.push(`${p.id}: ${r.outcome} (for the briefing on ${b.task_id})`);
  }
  const due = all<{ task_id: string }>(db, "SELECT task_id FROM briefings WHERE client = ? AND status = 'queued' ORDER BY id", client).map((b) => b.task_id);
  const down = advisorDown(db, client);
  const wait = (n: number) => `${n === 1 ? 'waits' : 'wait'}: ${downWords(down!)}`;
  if (due.length) lines.push(`${due.length === 1 ? 'the briefing' : 'the briefings'} on ${due.join(', ')} ${down ? wait(due.length) : `${due.length === 1 ? 'starts' : 'start'} in a fresh session on the watcher's next pass`}`);
  const queued = one<{ n: number }>(db, "SELECT (SELECT COUNT(*) FROM advisor_consults WHERE client = ?1 AND status = 'waiting') + (SELECT COUNT(*) FROM advisor_checks WHERE client = ?1 AND status = 'waiting') AS n", client)!.n;
  if (queued) lines.push(`${queued} of your questions and checks ${down ? wait(queued) : 'wait for a fresh session; the watcher starts them on its next pass'}`);
  if (!lines.length && advisorLaned(db, client)) {
    lines.push(`nothing to start: workspace ${client}'s advisor runs in a lane, where no session is kept on standby; the next briefing or question starts one`);
  } else if (!lines.length) {
    const r = startStandby(c, client, 1, 'developer');
    lines.push(`${first.id}: ${r} (on standby, with its notes only; no briefing is in progress)`);
  }
  const want = standbyWanted(db, client);
  if (!down && (want > 1 || (want === 1 && lines.length > 1))) lines.push(`standby (${want}) refills on the watcher's next passes, one session at a time`);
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
  // What the day's digest keeps of each briefing, taken now for one written before Callboard took it when written.
  for (const b of rows.filter((x) => x.text && (x.brief === null || x.flagged === null))) {
    // Without what the author fixed: that is not left for the developer.
    const left = saysNothing(b) ? null : textLeft(db, b);
    run(db, 'UPDATE briefings SET brief = COALESCE(brief, ?), flagged = COALESCE(flagged, ?) WHERE id = ?', b.disagrees === null ? briefOf(b.text!, briefingKind(db, task)) : null, left && flagOf(left), b.id);
  }
  // The note goes with the briefing: what it said is the idea's brief now, or was dropped for the reason kept.
  // A disagreement the developer has not read is the exception: attention still tells them of it. An abandoned change needs no opinion.
  const kept = q.task(db, task.id)?.outcome === 'abandoned' ? [] : unreadDisagreements(db, task.id).map((b) => b.id);
  for (const id of kept) run(db, 'UPDATE briefings SET docs_note = NULL WHERE id = ?', id);
  const deleted = run(db, `UPDATE briefings SET text = NULL, docs_note = NULL, deleted_at = ? WHERE task_id = ? AND deleted_at IS NULL AND id NOT IN (${kept.map(() => '?').join(', ')})`, now(), task.id, ...kept).changes;
  for (const b of rows.filter((x) => x.status === 'queued' || x.status === 'briefing')) {
    setBriefing(db, b, 'failed', 'the task closed');
    lines.push(`briefing on round ${b.round}: called off before it was written; the task closed`);
  }
  if (deleted) {
    logEvent(db, 'briefing-deleted', `${plural(deleted, 'briefing')} deleted at close`, { task: task.id });
    lines.push(`briefing: deleted (${plural(deleted, 'briefing')})`);
  }
  for (const id of kept) lines.push(`briefing B${id}: kept until you read it, as it disagrees: callboard briefing show ${task.id} B${id}`);
  for (const x of all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE task_id = ? AND status = 'waiting'", task.id)) failConsult(db, x, 'the task closed');
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE task_id = ? AND status = 'waiting'", task.id)) {
    failCheck(db, k, 'the task closed');
    if (k.purpose === 'look') lines.push(`the advisor's check of the PR's text (K${k.id}): called off before it was done; the task closed`);
  }
  // The overview goes on with another member's case, while the stack has an open one.
  for (const o of givenOverviews(db, 'case_task', task.id)) takeBack(db, o, `${task.id}, whose case its session read, closed`, true);
  dropPointTexts(db);
  const asked = run(db, 'UPDATE advisor_consults SET question = NULL, answer = NULL, deleted_at = ? WHERE task_id = ? AND deleted_at IS NULL', now(), task.id).changes;
  if (asked) lines.push(`questions to the advisor: deleted (${plural(asked, 'question')})`);
  const client = rows[0]?.client ?? workspaceOfTask(db, task.id);
  const checkout = rows.map((b) => b.checkout).find((x): x is string => !!x)
    ?? one<{ checkout: string | null }>(db, 'SELECT checkout FROM advisor_sessions WHERE task_id = ? AND checkout IS NOT NULL LIMIT 1', task.id)?.checkout ?? null;
  let inCheckout = false;
  for (const p of client ? advisorsOf(db, client) : []) {
    const launch = q.latestLaunch(db, p.id);
    const s = one<SessionRow>(db, 'SELECT * FROM advisor_sessions WHERE participant = ?', p.id);
    const here = s?.task_id === task.id || (!!checkout && resolve(p.worktree) === resolve(checkout));
    if (!here) continue;
    if (launch && LIVE.includes(launch.status)) {
      try {
        endAdvisorSession(c, p, launch, `its task ${task.id} closed`);
      } catch (e) {
        if (!(e instanceof TmuxTimeout)) throw e;
        // The close is recorded, and goes on: the session keeps its slot and its checkout, and is replaced as any idle one is.
        lines.push(`${p.id}: ${NOT_ANSWERING}, so its session is left; the next work that needs its slot replaces it`);
        if (checkout) lines.push(`worktree ${checkout}: kept; that session may still use it`);
        inCheckout = true;
        continue;
      }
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
  if (client) rmSync(caseDirOf(client, task.id), { recursive: true, force: true });
  rmSync(legacyCaseDir(task.id), { recursive: true, force: true });
  return lines;
}

/**
 * At close, before the briefings are deleted: each one's note for the docs
 * becomes an idea proposed to the developer, in the task's workspace and
 * initiative, labeled docs, whose brief starts a docs task when queued. A
 * later briefing on the task covers what changed since the one before it,
 * so an earlier note is proposed too. A line per note says what became of
 * it; a briefing with none gets no line.
 *
 * Each note is claimed inside the write transaction, so two closes that
 * overlap propose it once.
 */
function proposeForDocs(db: DB, task: TaskRow): string[] {
  const abandoned = q.task(db, task.id)?.outcome === 'abandoned';
  const proposed: { briefing: number; idea: number }[] = [];
  const lines = tx(db, () => {
    const rows = all<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' AND deleted_at IS NULL ORDER BY round, id", task.id)
      .filter((b) => b.docs_note || b.docs_none || b.docs_idea || b.docs_dropped);
    const tag = (b: BriefingRow) => `for the docs${rows.length > 1 ? ` (round ${b.round})` : ''}: `;
    const drop = (b: BriefingRow, why: string) => {
      run(db, 'UPDATE briefings SET docs_dropped = ? WHERE id = ?', why, b.id);
      return `${tag(b)}nothing proposed; ${why}`;
    };
    return rows.map((b) => {
      if (b.docs_idea) return `${tag(b)}proposed as ${ideaId(b.docs_idea)} by an earlier close`;
      if (b.docs_dropped) return `${tag(b)}nothing proposed; ${b.docs_dropped}`;
      if (b.docs_none) return `${tag(b)}nothing proposed; the advisor found nothing in its briefing worth documenting (${b.docs_none})`;
      if (abandoned) return drop(b, 'the task was abandoned, so the change the note describes did not land');
      const note = parseDocsNote(b.docs_note!);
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

/** What an item is: its workspace, its task, and the text the developer reads. Throws, saying why, when there is no such item. */
export function itemOf(db: DB, ref: string): { item: Item; client: string; task: TaskRow | null; title: string; text: string; extra: string[] } {
  const item = parseItem(ref);
  if (!item) throw new Error(`"${ref}" names nothing to ask about: briefing:<task>, brief:<task>, report:R<n>, pr-body:Q<n>, overview:O<n>, or idea:I<n>`);
  const taskItem = (id: string) => {
    const t = q.task(db, id);
    if (!t || one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM initiatives WHERE id = ?', t.initiative_id)?.lifecycle === ADVISOR_LIFECYCLE) throw new Error(`no task ${id}`);
    return t;
  };
  switch (item.kind) {
    case 'briefing': {
      const t = taskItem(item.id);
      const b = latestBriefing(db, t.id);
      // What else the advisor said on the task: their question may be about that.
      const others = saidBeside(db, t.id, b?.id);
      // The task can be asked about from the start: the advisor answers from the change itself.
      if (!b || b.status !== 'written' || !b.text) {
        return {
          item, client: workspaceOfTask(db, t.id)!, task: t, title: `Task ${t.id}, on which there is no briefing to read`, extra: [],
          text: `${b ? ended(capital(briefingLine(db, b))) : 'None is due yet.'} A question about it is about the change itself: read the case, or, before there is one, the task's brief and its branch.${others.length ? `\n${others.join('\n')}` : ''}`,
        };
      }
      return { item, client: b.client, task: t, title: `Briefing B${b.id} on ${t.id}, round ${b.round} (commit ${b.commit_sha.slice(0, 10)})`, text: [b.text, ...others].join('\n'), extra: [] };
    }
    case 'brief': {
      const t = taskItem(item.id);
      return { item, client: workspaceOfTask(db, t.id)!, task: t, title: `The brief of ${t.id} "${t.title || t.branch}"`, text: t.brief.trim() || '(no brief)', extra: [] };
    }
    case 'report': {
      const r = one<{ id: number; task_id: string; text: string; outcome: string; at: string }>(db, 'SELECT * FROM reports WHERE id = ?', Number(item.id.slice(1)));
      if (!r) throw new Error(`no report ${item.id}`);
      const t = taskItem(r.task_id);
      return { item, client: workspaceOfTask(db, t.id)!, task: t, title: `Report ${item.id} on ${t.id} (${r.outcome}), ${r.at}`, text: r.text, extra: [] };
    }
    case 'pr-body': {
      const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', Number(item.id.slice(1)));
      if (!qn || qn.kind !== 'pr-body') throw new Error(`no PR-body question ${item.id}`);
      const t = taskItem(questionTask(qn));
      const versions = q.documents(db, qn.id);
      const latest = versions.at(-1);
      if (!latest) throw new Error(`${item.id} carries no body`);
      const extra = [...(versions.length > 1 ? ['', `The author's draft it started from (v1, ${versions[0]!.path}):`, '', versions[0]!.text] : []), ...shownCalls(db, qn.id, t.id), ...saidBeside(db, t.id, undefined, qn.id)];
      return {
        item, client: workspaceOfTask(db, t.id)!, task: t,
        title: `The PR body of ${t.id} for ${item.id}: ${latest.by === 'developer' ? "the developer's" : "the author's"} version v${latest.version} (${latest.path})`,
        text: latest.text, extra,
      };
    }
    case 'overview': {
      const { o, ...it } = overviewItem(db, item.id);
      return { item, client: o.client, ...it, extra: [] };
    }
    case 'idea': {
      const x = one<{ id: number; client: string; title: string; brief: string | null; brief_path: string | null; status: string }>(db, 'SELECT * FROM ideas WHERE id = ?', Number(item.id.slice(1)));
      if (!x) throw new Error(`no idea ${item.id}`);
      return { item, client: x.client, task: null, title: `Idea ${item.id} (${x.status}): ${x.title}`, text: x.brief?.trim() || (x.brief_path ? `Its brief is the document ${x.brief_path}.` : '(no brief)'), extra: [] };
    }
  }
}

/**
 * The briefing the developer saw beside a PR body, for the advisor's check of
 * their edit: the one their approval named, or, with no check waiting, the
 * one an approval would name now. The lane's file and advisor item both read
 * this. The advisor's look at the author's text needs none: it wrote it.
 */
function shownCalls(db: DB, question: number, taskId: string): string[] {
  const k = one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND status = 'waiting' ORDER BY id DESC LIMIT 1", question);
  if (k?.purpose === 'look') return [];
  const b = k ? (k.briefing_id ? one<BriefingRow>(db, 'SELECT * FROM briefings WHERE id = ?', k.briefing_id) : undefined) : offeredBriefing(db, taskId) ?? undefined;
  if (!b?.text) return ['', k ? 'The approval named no briefing.' : 'No briefing is shown beside the body.'];
  return ['', `The briefing B${b.id}, ${k ? 'as the developer saw it when they approved' : 'as the developer sees it beside the body'}:`, '', b.text];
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
  if (!onFor(db, it.client, it.task ?? undefined)) throw new Error(`the advisor is off for this work (callboard pref set advisor on${it.task ? ` --initiative ${it.task.initiative_id}` : ` --workspace ${it.client}`})`);
  const text = question.trim();
  if (!text) throw new Error('write the question');
  if (text.length > CONSULT_LIMIT) throw new Error(`the question is longer than ${CONSULT_LIMIT} characters`);
  const key = itemKey(it.item);
  const r = inWorkspace(db, { client: it.client }, () => {
    const added = run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES (?, ?, ?, ?, ?, 'waiting')", it.client, key, it.task?.id ?? null, text, now());
    logEvent(db, 'advisor-consult', `C${added.lastId} asked about ${key}`, { task: it.task?.id ?? null });
    return added;
  });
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
  const took = all<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE task_id = ? AND advisor IS NOT NULL ORDER BY id', taskId);
  const checks = took.filter((k) => k.purpose === 'edit');
  const looked = took.filter((k) => k.purpose === 'look' && (k.status === 'clean' || k.status === 'findings'));
  const lastTalk = [...consults.map((x) => ({ at: x.asked_at, advisor: x.advisor! })), ...took.map((k) => ({ at: k.requested_at, advisor: k.advisor! }))]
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
  if (looked.length) read.push(`the PR's text, as its author asked you to approve it (${looked.map((k) => `K${k.id}`).join(', ')})`);
  read.push("its notes on you and the project, which every advisor session reads");
  return {
    advisor: p?.agent_name ?? holder, live, read,
    item: briefed?.status === 'written' ? `briefing:${taskId}` : `brief:${taskId}`,
  };
}

/** The latest check of a PR-body question's text: the developer's edit, or the advisor's look at the author's. */
export function checkOf(db: DB, questionId: number): CheckRow | undefined {
  return one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE question_id = ? ORDER BY id DESC LIMIT 1', questionId);
}

/** Whether the text is one the developer approved, so that it is theirs, and what comes of it too: an edited one whose check is not settled, or one they are asked about again (lapseApprovals). */
export function approvalUnderWay(db: DB, questionId: number): boolean {
  return !!one(db, 'SELECT 1 FROM questions WHERE id = ? AND again_for IS NOT NULL', questionId) || !!one(db, "SELECT 1 FROM advisor_checks WHERE question_id = ? AND purpose = 'edit' AND decision IS NULL AND status != 'replaced'", questionId);
}

/** What an approval gave besides the text: to offer it again, in a command and in the console's form. */
interface Given { body: { path: string; text: string } | null; comment: string; ready: boolean | null }

/** An approval that did not go, with what the developer is told of it and the command that gives it again. */
export interface HeldApproval extends Given { text: string; command: string }

/**
 * What the developer is told of an approval of theirs that did not go, and
 * what gives it again as they did: one for an older revision than the
 * question is for now, whether its edited text was still being checked or it
 * had yet to take effect; or one whose text the advisor found nothing in
 * while the question waited. Null otherwise.
 */
export function heldApproval(db: DB, questionId: number): HeldApproval | null {
  const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', questionId);
  if (!qn?.task_id) return null;
  const task = qn.task_id;
  const older = (seen: string | null): string | null => {
    const at = newerRevision(db, task, seen) && (qn.commit_sha !== seen ? qn.commit_sha : newerRevision(db, task, seen));
    return at ? `Your approval was for ${seen!.slice(0, 10)}, an older revision than ${at.slice(0, 10)}, so it does not count for this one: approve again.` : null;
  };
  const k = one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND purpose = 'edit' AND decision IS NULL AND status != 'replaced' ORDER BY id DESC LIMIT 1", questionId);
  if (k) {
    const passed = older(k.commit_sha) ?? (k.status === 'clean' && approvalPassed(db, k, qn) === 'unknown' ? 'Callboard did not keep which revision your approval was for, so it did not go: approve again.' : null);
    if (k.status !== 'clean' && !passed) return null;
    const given = checkedText(db, k);
    const found = k.status === 'clean' ? 'The advisor checked your edited text and found nothing' : '';
    const text = passed ? [passed, found && `${found}.`].filter(Boolean).join(' ') : `${found}, but your approval did not go, since the question waited then.`;
    return given && { ...given, text, command: approveCommand(db, task, questionId, given, k.briefing_id) };
  }
  const was = qn.again_for === null ? undefined : one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', qn.again_for);
  const text = was && older(was.commit_sha);
  if (!text) return null;
  const mine = q.documents(db, questionId).filter((v) => v.by === 'developer').at(-1);
  const given = { body: mine ?? null, comment: was.approval_note ?? '', ready: was.pr_ready === null ? null : was.pr_ready === 1 };
  return { ...given, text, command: approveCommand(db, task, questionId, given, was.briefing_id) };
}

/** What the approval gave whose edited text a check is of. Null when the text is gone. */
function checkedText(db: DB, k: CheckRow): Given | null {
  const body = one<{ path: string; text: string }>(db, 'SELECT path, text FROM documents WHERE question_id = ? AND version = ?', k.question_id, k.version);
  return body ? { body, comment: k.comment, ready: k.pr_ready === null ? null : k.pr_ready === 1 } : null;
}

/** The command that gives an approval again: an edited text without its check, with the comment, the choice, and the briefing named while it may still go on the PR. */
function approveCommand(db: DB, taskId: string, questionId: number, g: Given, briefing: number | null): string {
  let named = '';
  try {
    if (briefing !== null) named = ` --briefing B${namedBriefing(db, taskId, `B${briefing}`)}`;
  } catch { /* A later one took its place, or it was posted: naming it would refuse the approval. */ }
  return `callboard answer Q${questionId} --approve${g.ready === null ? '' : g.ready ? ' --ready' : ' --draft'}${g.body ? ` --body ${shellWord(g.body.path)}` : ''}${named}${g.comment ? ` --comment=${shellWord(g.comment)}` : ''}${forQuestion(db, questionId)}${g.body ? ' --anyway' : ''}`;
}

/** The commit the question is for, as a command that approves it names it. */
const forQuestion = (db: DB, questionId: number): string => forCommit(one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', questionId));

/** Whether an approval a check is of can go no more by itself: it was for an older revision than the question is for, or Callboard did not keep which (a check from before it did). */
export function approvalPassed(db: DB, k: CheckRow, qn: QuestionRow): 'older' | 'unknown' | null {
  if (k.commit_sha === null) return qn.commit_sha === null ? null : 'unknown';
  return newerRevision(db, k.task_id, k.commit_sha) ? 'older' : null;
}

/** The command that approves the edited text a check is of, as the developer did, without the check. Null when the text is gone. */
function withoutCheck(db: DB, k: CheckRow): string | null {
  const given = checkedText(db, k);
  return given && approveCommand(db, k.task_id, k.question_id, given, k.briefing_id);
}

/** Whether an approval with this edited body is checked first: a PR body, on work the advisor is on for. */
export function checksBody(db: DB, qn: QuestionRow): boolean {
  if (qn.kind !== 'pr-body') return false;
  const task = q.task(db, questionTask(qn));
  return !!task && !task.closed_at && advisorOn(db, task);
}

/**
 * The developer approved an edited body: it is saved, and the advisor checks
 * it before the approval goes. A check still waiting, or one whose findings
 * the developer answers with a new body, is replaced (recorded as revised).
 * Run in the transaction that saves the body.
 */
export function requestCheck(db: DB, qn: QuestionRow, version: number, comment: string, ready?: boolean, briefing: number | null = null): CheckRow {
  for (const k of waitingLooks(db, 'question_id', qn.id)) dropLook(db, k, 'the developer edited the text');
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND purpose = 'edit' AND decision IS NULL AND status != 'replaced'", qn.id)) {
    if (k.status === 'waiting') {
      run(db, "UPDATE advisor_checks SET status = 'replaced', reason = 'you approved a newer body' WHERE id = ?", k.id);
      cancelOwn(db, `check:K${k.id}`, 'the developer approved a newer body');
    }
    run(db, "UPDATE advisor_checks SET decision = 'revised', decided_at = ? WHERE id = ?", now(), k.id);
  }
  const r = run(db, "INSERT INTO advisor_checks (client, question_id, task_id, version, comment, pr_ready, briefing_id, commit_sha, status, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?)",
    workspaceOfTask(db, questionTask(qn)), qn.id, qn.task_id, version, comment, ready === undefined ? null : ready ? 1 : 0, briefing, qn.commit_sha, now());
  logEvent(db, 'advisor-check', `K${r.lastId}: the advisor checks your body v${version} for Q${qn.id} before the approval goes`, { task: qn.task_id });
  return one<CheckRow>(db, 'SELECT * FROM advisor_checks WHERE id = ?', r.lastId)!;
}

/**
 * The developer answered while a check was undecided: approved without
 * waiting for it or despite it (anyway), or answered with something else,
 * a comment or another body (revised). Recorded on that check.
 */
export function approvedAnyway(db: DB, qn: QuestionRow, how: 'anyway' | 'revised'): CheckRow | undefined {
  const k = one<CheckRow>(db, "SELECT * FROM advisor_checks WHERE question_id = ? AND purpose = 'edit' AND decision IS NULL AND status != 'replaced' ORDER BY id DESC LIMIT 1", qn.id);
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
  if (k.purpose === 'look') {
    const looked = `K${k.id}: the advisor's look at the text for Q${questionId}, for which nothing waits`;
    return k.status === 'findings' ? `${looked}: ${plural(k.count ?? 0, 'finding')}.\n\n${k.findings}` : k.status === 'clean' ? `${looked}: nothing found.`
      : `${looked}: ${k.status === 'waiting' ? `in progress${k.reason ? ` (${k.reason})` : ''}` : k.status === 'failed' ? 'it could not be done' : 'called off'}${k.status !== 'waiting' && k.reason ? `: ${k.reason}` : ''}.`;
  }
  const head = `K${k.id}: the advisor's check of your body v${k.version} for Q${questionId}, asked ${ago(k.requested_at)}`;
  const decided = k.decision === 'anyway' ? `\nYou approved it anyway ${ago(k.decided_at)}.` : k.decision === 'revised' ? `\nYou approved a newer body since.` : k.decision === 'sent' ? '\nYour approval went to the author.' : '';
  switch (k.status) {
    case 'waiting': return `${head}: in progress${k.reason ? ` (${k.reason})` : ''}. To approve without it: callboard answer Q${questionId} --approve --body <file>${forQuestion(db, questionId)} --anyway`;
    case 'clean': return `${head}: nothing found.${decided}`;
    case 'findings': return `${head}: ${plural(k.count ?? 0, 'finding')}.\n\n${k.findings}${decided || `\n\nFix the body and approve again, or approve anyway: callboard answer Q${questionId} --approve --body <file>${forQuestion(db, questionId)} --anyway`}`;
    case 'failed': return `${head}: it could not be done: ${k.reason}.${decided || ` Approve again, or approve anyway: callboard answer Q${questionId} --approve --body <file>${forQuestion(db, questionId)} --anyway`}`;
    default: return `${head}: replaced (${k.reason}).`;
  }
}

/**
 * The workspace's one item while no session of its advisor can work: at a
 * usage limit, or when they do not start and Callboard no longer tries. Why,
 * what waits, until when, and what to run. No PR waits for it but one whose
 * edited text the developer approved: the item says so, with the way to send
 * that approval without its check. Null otherwise, and while nothing waits.
 */
export function advisorStopped(db: DB, client: string): { text: string; action: string; at: string } | null {
  const down = advisorDown(db, client);
  if (!down || (down.kind === 'start' && down.until !== null)) return null;
  const n = all(db, "SELECT 1 FROM advisor_proposals WHERE client = ? AND status = 'waiting'", client).length;
  const units = [...waitingUnits(db, client), ...(down.kind === 'limit' ? untoldUnits(db, client) : [])];
  const waits = [...units.map(unitWords), ...(n ? [`${plural(n, 'proposal')} for its memory`] : [])];
  if (!waits.length) return null;
  const list = waits.length > 1 ? `${waits.slice(0, -1).join(', ')} and ${waits.at(-1)}` : waits[0]!;
  const wait = waits.length === 1 && n < 2 ? 'waits' : 'wait';
  const edits = units.flatMap((u) => (u.kind === 'check' && u.k.purpose === 'edit' ? [u.k] : []));
  const none = !edits.length ? 'No PR waits for the advisor.'
    : `Your ${edits.length > 1 ? 'approvals' : 'approval'} of ${edits.map((k) => `Q${k.question_id}`).join(', ')} ${edits.length > 1 ? 'wait for those checks' : 'waits for that check'}; no other PR waits for the advisor.`;
  const anyway = edits.map((k) => `; to send your approval of Q${k.question_id} without the check: ${withoutCheck(db, k) ?? `callboard answer Q${k.question_id} --approve --body <file>${forQuestion(db, k.question_id)} --anyway`}`).join('');
  const restart = `callboard advisor restart --workspace ${client}`;
  if (down.kind === 'limit') {
    const limit = `The advisor of ${client} is at a usage limit: "${down.why}".`;
    const other = `to go on before that, on another harness: callboard pref set --workspace ${client} advisor.harness <harness>, then: ${restart}`;
    return down.until
      ? { text: `${limit} It resets at ${localTime(down.until)}. Until then ${list} ${wait}. ${none}`, action: `nothing: Callboard goes on by itself at the reset; ${other}${anyway}`, at: down.at }
      : { text: `${limit} It names no reset time, so ${list} ${wait} until you have it try again. ${none}`, action: `once the limit has reset: ${restart}; ${other}${anyway}`, at: down.at };
  }
  return {
    text: `The advisor of ${client} does not start, ${down.n} times in a row (the last, ${down.why}), so ${list} ${wait}. ${none}`,
    action: `once what stops it is mended: ${restart}${anyway}`,
    at: down.at,
  };
}

/** Each piece of advisor work that has waited too long, with the session it waits on (null: none has taken it up yet). */
export function overdueWork(db: DB, nowMs: number): { key: string; task: string | null; client: string; participant: string | null; text: string; at: string }[] {
  const old = (at: string | null) => !!at && nowMs - Date.parse(at) > FLAG_AFTER_MS;
  const out: { key: string; task: string | null; client: string; participant: string | null; text: string; at: string }[] = [];
  // What waits while no session can work is in the workspace's one item (advisorStopped).
  const waitsWith = (client: string, given: boolean, key: string) => {
    const down = advisorDown(db, client);
    return !!down && (!given || (down.kind === 'limit' && untyped(db, key)));
  };
  for (const b of all<BriefingRow>(db, `SELECT b.* FROM briefings b JOIN tasks t ON t.id = b.task_id WHERE t.closed_at IS NULL AND b.status IN ('queued', 'briefing') ORDER BY b.id`)) {
    if (waitsWith(b.client, b.status === 'briefing', `B${b.id}`)) continue;
    // One in progress is late by its session's start: it may have waited hours for the network before.
    if (!old(b.status === 'briefing' ? b.started_at ?? b.created_at : b.created_at) || (b.status === 'queued' && b.reason?.startsWith(POOL_FULL))) continue;
    const waitsOn = one<{ id: number; asked_at: string }>(db, 'SELECT id, asked_at FROM advisor_questions WHERE briefing_id = ? AND answered_at IS NULL ORDER BY id LIMIT 1', b.id);
    const author = authorOf(db, b.task_id);
    const why = b.status === 'queued' ? (b.reason ?? 'waiting for an advisor session')
      : waitsOn ? `it waits for ${author?.agent_name ?? 'the author'}'s answer to A${waitsOn.id}, asked ${ago(waitsOn.asked_at)}${author ? authorState(db, author) : ''}`
        : b.reason ?? 'the advisor is still writing it';
    // Waiting on the author's answer: the author's session, where a typed hold would be released; else the advisor writing it.
    out.push({ key: `B${b.id}`, task: b.task_id, client: b.client, participant: waitsOn && author ? author.id : b.advisor, at: b.created_at, text: `your briefing on round ${b.round} has waited ${ago(b.created_at).replace(/ ago$/, '')}: ${why}. To call it off: callboard briefing skip ${b.task_id}` });
  }
  for (const x of all<ConsultRow>(db, "SELECT * FROM advisor_consults WHERE status = 'waiting' ORDER BY id")) {
    if (!old(x.asked_at) || x.reason?.startsWith(POOL_FULL) || waitsWith(x.client, !!x.advisor, `C${x.id}`)) continue;
    // Given to a session: what its handoff waits on, when it waits (a typed hold, a busy session).
    const held = x.advisor ? one<{ hold_reason: string | null; status: string }>(db, "SELECT hold_reason, status FROM handoffs WHERE trigger_key = ?1 OR trigger_key LIKE ?1 || '#%' ORDER BY id DESC LIMIT 1", `consult:C${x.id}`) : undefined;
    const why = x.reason ?? (!x.advisor ? 'waiting for an advisor session'
      : held?.status === 'pending' && held.hold_reason ? `it is not given to ${q.participant(db, x.advisor)?.agent_name ?? 'the advisor'} yet: ${held.hold_reason.replace(/^waiting: /, '')}`
        : `${q.participant(db, x.advisor)?.agent_name ?? 'the advisor'} has not answered`);
    out.push({ key: `C${x.id}`, task: x.task_id, client: x.client, participant: x.advisor, at: x.asked_at, text: `your question C${x.id} on ${x.item} has waited ${ago(x.asked_at).replace(/ ago$/, '')}: ${why}` });
  }
  for (const k of all<CheckRow>(db, "SELECT * FROM advisor_checks WHERE status = 'waiting' AND purpose = 'edit' ORDER BY id")) {
    // While Callboard still tries to start a session the workspace has no item: an approval that waits then has its own.
    if (!old(k.requested_at) || k.reason?.startsWith(POOL_FULL) || (waitsWith(k.client, !!k.advisor, `K${k.id}`) && advisorStopped(db, k.client))) continue;
    out.push({ key: `K${k.id}`, task: k.task_id, client: k.client, participant: k.advisor, at: k.requested_at, text: `the advisor's check K${k.id} of your PR body for Q${k.question_id} has waited ${ago(k.requested_at).replace(/ ago$/, '')}: ${k.reason ?? 'the advisor has not finished it'}. To approve without it: ${withoutCheck(db, k) ?? `callboard answer Q${k.question_id} --approve --body <file>${forQuestion(db, k.question_id)} --anyway`}` });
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
