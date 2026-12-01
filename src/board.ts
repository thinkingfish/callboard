// The console's view model: functions from Callboard's state to view data,
// with no HTML in them. The web console (console.ts) renders this data as a
// page, and a terminal board can render the same data as text.
//
// Every line that status or attention also prints comes from their code in
// view.ts (stage, waitingFor, sessionLine, attention, idleTurns) and the
// engine (taskSnapshot, describePrediction), so the views cannot disagree.
// Building a board reads the database, the review threads, git, and tmux; it
// never writes.
import { execFileSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type Ctx, describePrediction, receiptOverdue, taskSnapshot, typedHold } from './engine.ts';
import { type HandoffRow, type InitiativeRow, type ParticipantRow, type PredictionRow, type QuestionRow, type TaskRow, all, one, q } from './store.ts';
import { docsStatusLines, labelOf } from './docs.ts';
import { type AttentionItem, ago, attention, delegateLines, idleAfterMinutes, idleTurns, openHandoffs, sessionLine, stage, takeRef, waitingFor } from './view.ts';
import { remoteOf, scopeOf } from './derive.ts';
import { worktreeVerdict } from './close.ts';
import { resourceSummary, viewOf, watchCommand, watcherHealth } from './gate.ts';
import { bridgeVersion, OBSERVER } from './core/thread.ts';
import { isNotStarted, type Prediction } from './core/predict.ts';
import { notStartedLines } from './queue.ts';
import { prSummary } from './prwatch.ts';
import { delegatedSummary, isHeld, isYours, notesOf, yoursLabel } from './delegate.ts';
import { nowIso } from './clock.ts';
import { type Procs, backgroundText, idleBackground, lazyProcs } from './background.ts';
import { type AgentsView, agentsView } from './agents.ts';
import { describeTemplate, listTemplates, shapeOf, SHAPE_ROLES, roleLabel } from './launch.ts';
import { defaultBranch, startedReason } from './tasks.ts';
import { carriedTurns, evidenceFor, observedEvents } from './review.ts';
import { REASON_HELP, WRONG_REASONS, predictedText } from './core/shadow.ts';
import { type IdeaView, ideaViews } from './ideas.ts';

/** How a renderer colours a piece of text: go, hold (needs a look), bad, dim, or plain. */
export type Tone = 'go' | 'hold' | 'bad' | 'dim' | '';

export interface StreamView {
  id: string;
  name: string;
  client: string;
  goal: string;
  progress: string;
  delivery: boolean;
  scope: string[];
  /** Open task IDs, oldest first. */
  tasks: string[];
  /** How many of its tasks are closed. */
  closed: number;
  /** Its last activity: the latest time it or one of its tasks was created, or a task closed. */
  last: string;
  /** last, as status prints an age: "3h ago". */
  lastAgo: string;
  /** No open task and no attention item: the workstreams view folds it. */
  quiet: boolean;
}

/**
 * live: an agent has the turn. you: something on this task needs the
 * developer (an attention item). idle: the turn holder has gone quiet.
 * converged and finished: the agents are done. no-go: a solo task's worker
 * could not do the chore. planned: roles planned, no session started yet.
 * queued: no roles planned and nothing happened yet. error: the thread
 * cannot be read.
 */
export type TaskState = 'live' | 'you' | 'idle' | 'converged' | 'finished' | 'no-go' | 'planned' | 'queued' | 'error';

export interface SessionView {
  /** Participant ID, e.g. callboard.3.author. */
  id: string;
  task: string;
  role: string;
  /** The role as the developer sees it: the template's label (editor for the docs template's reviewer), else the role. */
  label: string;
  agent: string;
  harness: string;
  model: string;
  profile: string;
  status: string;
  state: string;
  /** Status's line for this session. */
  line: string;
  /** While it is idle: the background work it waits on, in words ("waiting on background work: npm run check, 3m 10s"); else null. */
  background: string | null;
  /** Status's second line: what it is doing or waiting for. */
  waiting: string;
  ref: string | null;
  attach: string | null;
  external: boolean;
  /** Whether the developer can type into it from the console: a running session Callboard launched. */
  canType: boolean;
  typed: { at: string; event: string } | null;
  /** The console command that releases a typed hold, when one is in force. */
  release: string | null;
}

export interface ThreadRow {
  /** S<n> submission, H<n> handoff, r<n> round, Q<n> question, R<n> report, a delegate's note or action. */
  label: string;
  text: string;
  tone: Tone;
  at: string | null;
  /** A round's or report's text, shown on request. */
  body?: string;
}

export interface TaskView {
  id: string;
  initiative: string;
  /** The title, or the branch when the task has none. */
  title: string;
  /** The title as set, '' for none: what "edit title" starts from. */
  ownTitle: string;
  /** The brief, while it can still change (no session has started); null after. */
  brief: string | null;
  repo: string;
  repoKey: string;
  branch: string;
  base: string;
  template: string;
  bridge: number;
  derivedFrom: string | null;
  stage: string;
  /** describePrediction, as status prints after "Next". */
  next: string;
  /** For a queued or planned task, how it starts, as status prints after "Start"; null once it has started. */
  start: string | null;
  /** Each delegate covering the task with its latest status, and the latest delegated action, as status prints them. */
  delegates: string[];
  /** Who moves next: author, reviewer, worker, you, converged, finished, no-go, or nobody. */
  who: string;
  state: TaskState;
  sessions: SessionView[];
  thread: ThreadRow[];
  /** A docs task's lines as status prints them (readers, tracked repositories or what it was checked against, skills), as [key, text]. */
  docs: [string, string][];
  /** The read-only command that prints the whole review thread. */
  peek: string;
  /** The task's PR on one line, as status prints it ("PR #98 merged"), and its URL; null without one. */
  pr: { summary: string; url: string } | null;
  error: string | null;
}

/** What the console does for an item: a command it puts on the command line, or a shell command to run elsewhere. */
export interface ConsoleAct {
  command: string | null;
  run: string | null;
}

/** A [decision] item's question, which the console answers in its dialog. */
export interface QuestionView {
  id: number;
  /** plain, or pr-body: a PR body to approve, carried as doc. */
  kind: string;
  /** The question as the asker wrote it. */
  text: string;
  /** The participant that asked, when it is a session Callboard knows; its session is where the answer goes. */
  asker: string | null;
  /** The copy of the document the developer reviews: Callboard's, fixed when the question was raised. */
  doc: { path: string; source: string | null; text: string } | null;
}

export interface AttentionView extends AttentionItem {
  ago: string;
  /** Listed under idle turns rather than as an item. */
  idle: boolean;
  act: ConsoleAct;
  question: QuestionView | null;
  /** "delegated to claude-lead", with how long it has gone quiet once stale, or "you took it back from claude-lead"; null otherwise. */
  delegatedLabel: string | null;
  /** For an item a delegate holds: the delegate's latest status notes on its task, newest first. */
  notes: { text: string; ago: string }[];
  /** For an item a delegate holds: what callboard delegated take (the console's :take) is given to take it back. */
  takeRef: string | null;
}

export interface WorktreeView {
  path: string;
  name: string;
  /** Branch name, or "detached at <sha>". */
  head: string;
  /** in-use: an open task's session works here. left-over: its task closed or its session ended. unrecorded: no session Callboard knows of. */
  kind: 'in-use' | 'left-over' | 'unrecorded';
  participant: string | null;
  task: string | null;
  /** callboard: Callboard made it for the session. before: it existed when the session launched. unknown: not recorded. */
  created: 'callboard' | 'before' | 'unknown' | null;
  why: string;
  tone: Tone;
}

export interface RepoSession {
  participant: string;
  task: string;
  role: string;
  agent: string;
  harness: string;
  status: string;
  state: string;
  ref: string | null;
  attach: string | null;
  /** The task is closed: a session its close left running. */
  closed: boolean;
}

export interface PrimaryView {
  branch: string | null;
  dirty: number;
  /** The first few uncommitted or untracked paths. */
  paths: string[];
  warning: string | null;
  error: string | null;
}

export type CiState = 'passing' | 'failing' | 'pending' | 'none';

export interface PrView {
  number: number;
  title: string;
  branch: string;
  draft: boolean;
  ci: CiState;
  url: string;
  task: string | null;
}

export interface PrSection {
  /** ok: listed. loading: being fetched. unavailable: no gh, or no GitHub remote. error: gh failed. */
  status: 'ok' | 'loading' | 'unavailable' | 'error';
  note: string;
  prs: PrView[];
  /** GitHub has more than the PR_LIMIT shown: the searches on GitHub that list them all. */
  more?: string[];
}

/** A repository's open pull requests as the console shows them: the developer's own, and those they review. No others are fetched. */
export interface RepoPrs {
  yours: PrSection;
  review: PrSection;
}

export interface RepoTask {
  id: string;
  initiative: string;
  title: string;
  branch: string;
  state: TaskState;
  next: string;
  template: string;
}

export interface RepoView {
  /** Name to open it by: the directory name, or the path when two repos share one. */
  key: string;
  path: string;
  name: string;
  remote: string | null;
  initiatives: string[];
  bridge: number;
  tasks: RepoTask[];
  worktrees: WorktreeView[];
  sessions: RepoSession[];
  primary: PrimaryView;
  prs: RepoPrs;
  /** The branch a new task starts from unless the developer names another. */
  defaultBranch: string;
  /** No open task and no running session: the repositories view folds it. */
  quiet: boolean;
}

/** A template as the new-task form offers it. */
export interface TemplateView {
  name: string;
  shape: 'pair' | 'solo';
  /** Its roles as template list prints them: "author claude, reviewer codex". */
  roles: string;
  /** The roles a plan names, by their labels: ["author", "reviewer"], or ["author", "editor"] for docs. */
  labels: string[];
  docs: boolean;
}

/** A client and the profile each harness launches under, as client set bound them. */
export interface ClientView {
  name: string;
  profiles: { harness: string; profile: string }[];
}

/** A task's shadow predictions, as the shadow view lists it: one pane per task with predictions to judge. */
export interface ShadowTaskView {
  task: string;
  title: string;
  initiative: string;
  /** Whether its workstream has delivery on; a task in shadow mode is listed first. */
  delivery: boolean;
  closed: boolean;
  /** Unmarked predictions whose next step has happened, so they can be judged. */
  toJudge: number;
  right: number;
  wrong: number;
  /** The current prediction, unmarked, which waits until its step happens. */
  waiting: number;
  /**
   * Unmarked predictions made while delivery was on whose step has happened:
   * left out of toJudge unless the view includes them. With delivery on, a
   * wrong prediction shows up as a hold or a stalled turn, so judging it is
   * optional.
   */
  hidden: number;
}

/** One prediction in a task's timeline, with the evidence for judging it. */
export interface ShadowItemView {
  id: number;
  at: string;
  rounds: number;
  /** author, reviewer, worker, waiting-on-yao, converged, or finished. */
  next: string;
  /** The party with its role and profile, or the pause and its reason. */
  predicted: string;
  /** Whether its next step has happened; the current prediction waits. */
  judgeable: boolean;
  happened: { label: string; text: string; at: string; after: string } | null;
  /** The handoff Callboard sent, or the prompt you relayed, after it. */
  carried: string | null;
  suggestion: { mark: 'right' | 'wrong'; reason: string | null; text: string } | null;
  /** Why there is no suggestion. */
  none: string | null;
  mark: string | null;
  markReason: string | null;
  markNote: string | null;
  markedAt: string | null;
  /** Made while delivery was on. */
  delivery: boolean;
}

export interface ShadowDetail {
  task: ShadowTaskView;
  items: ShadowItemView[];
  /** The reasons a wrong mark can give, in the order the developer picks them by number. */
  reasons: { name: string; help: string }[];
}

export interface Board {
  at: string;
  client: string | null;
  idleAfter: number;
  streams: StreamView[];
  tasks: TaskView[];
  attention: AttentionView[];
  repos: RepoView[];
  /** Tasks with predictions to judge that were made while delivery was off: shadow mode first, then oldest task first. */
  shadow: ShadowTaskView[];
  /** The same with the predictions made while delivery was on, for the shadow view's toggle. */
  shadowAll: ShadowTaskView[];
  /**
   * attention: the items that are the developer's; delegated: those a delegate holds, not counted as the developer's.
   * shadow: predictions to judge made while delivery was off; shadowHidden: those made while it was on.
   */
  counts: { decisions: number; attention: number; delegated: number; nearStale: number; idle: number; typed: number; live: number; shadow: number; shadowHidden: number; proposed: number };
  /** The one line attention keeps for the items delegates hold ("4 delegated to claude-lead"), or null when they hold none. */
  delegatedSummary: string | null;
  /** The status bar's machine line, and the watcher's state when it has stopped. */
  health: { resources: { text: string; tone: Tone }; watcher: string | null };
  /** What the new-task form offers: every template, and the clients in view with their profile bindings. */
  templates: TemplateView[];
  clients: ClientView[];
  /** The agents view: each session Callboard launched, with its use, and each profile's quota. */
  agents: AgentsView;
  /** The ideas view: every idea of the clients in view, in the list's order, without brief text (GET /api/idea has it). */
  ideas: IdeaView[];
}

export interface BoardOpts {
  /** Only this client's initiatives, as --client narrows status and attention. */
  client?: string;
  /** A repository's open pull requests (yours, and those you review), by its normalized remote, matched to its tasks by branch; the console fetches them with gh. */
  prs?: (remote: string | null, tasks: { id: string; branch: string }[]) => RepoPrs;
}

// ---------------------------------------------------------------- tasks

const news = (kind: string) => kind === 'converged' || kind === 'finished' || kind === 'no-go';

/** The template a task was last planned from, as status shows it, or its shape. */
export function templateOf(t: TaskRow, parts: ParticipantRow[]): string {
  if (t.template) return t.template;
  if (parts.some((p) => p.role === 'worker')) return 'solo';
  return parts.length ? 'pair' : 'unplanned';
}

/** How a task ended, when it has: a solo task's finished prediction splits by the report's outcome. */
function ended(p: Prediction): 'converged' | 'finished' | 'no-go' | null {
  if (p.next === 'converged') return 'converged';
  if (p.next === 'finished') return p.report.outcome === 'no-go' ? 'no-go' : 'finished';
  return null;
}

function whoNext(p: Prediction): string {
  if (p.next === 'waiting-on-yao') return 'you';
  return ended(p) ?? p.next;
}

function sessionView(c: Ctx, part: ParticipantRow, p: Prediction | null, questions: ReturnType<typeof q.openQuestions>, pending: ReturnType<typeof openHandoffs>, procs: () => Procs): SessionView {
  const external = part.status === 'external';
  const held = typedHold(c.db, part);
  const bg = idleBackground(procs, part);
  return {
    id: part.id, task: part.task_id, role: part.role, label: labelOf(c.db, q.task(c.db, part.task_id)!, part.role), agent: part.agent_name, harness: part.harness, model: part.model, profile: part.profile,
    status: part.status, state: part.state,
    line: sessionLine(c.db, part, bg),
    background: bg ? backgroundText(bg) : null,
    waiting: p ? waitingFor(c.db, part, p, pending, questions) : '',
    ref: external ? null : part.adapter_ref,
    attach: !external && part.adapter_ref ? c.adapter.attachCommand(part.adapter_ref) : null,
    external,
    canType: !external && !!part.adapter_ref && part.status === 'running',
    typed: held,
    release: held ? `release ${part.id}` : null,
  };
}

const BODY_LIMIT = 16 * 1024;
const clip = (s: string) => (s.length > BODY_LIMIT ? `${s.slice(0, BODY_LIMIT)}\n[… ${s.length - BODY_LIMIT} more characters]` : s);

/** Submissions, handoffs, rounds, questions, and reports of a task, in the order they happened. */
function threadRows(c: Ctx, t: TaskRow, rounds: ReturnType<typeof taskSnapshot>['rounds']): ThreadRow[] {
  const rows: ThreadRow[] = [];
  for (const s of all<{ id: number; revision: string; commit_sha: string; inputs_json: string; note: string; created_at: string; warning: string | null }>(c.db,
    'SELECT id, revision, commit_sha, inputs_json, note, created_at, warning FROM submissions WHERE task_id = ? ORDER BY id', t.id)) {
    const n = (JSON.parse(s.inputs_json) as string[]).length;
    const text = `submitted ${s.commit_sha.slice(0, 10)}, ${n} input${n === 1 ? '' : 's'}${s.note ? `: ${s.note}` : ''}${s.warning ? `; warning: ${s.warning}` : ''}`;
    rows.push({ label: `S${s.id}`, text, tone: s.warning ? 'hold' : 'dim', at: s.created_at });
  }
  for (const h of all<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE task_id = ? ORDER BY id', t.id)) {
    const to = q.participant(c.db, h.to_participant);
    const overdue = receiptOverdue(c.db, h);
    const tone: Tone = overdue ? 'hold' : h.status === 'sent' ? 'go' : h.status === 'cancelled' ? 'dim' : h.status === 'uncertain' ? 'bad' : 'hold';
    const when = h.sent_at ? `, sent ${ago(h.sent_at)}${overdue ? ', no sign yet that it arrived' : ''}` : h.hold_reason && h.status !== 'sent' ? `: ${h.hold_reason}` : '';
    rows.push({ label: `H${h.id}`, text: `${h.kind} → ${to?.agent_name ?? h.to_participant}, ${h.status}${when}`, tone, at: h.created_at });
  }
  for (const r of rounds) {
    const seen = one<{ seen_at: string }>(c.db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', t.id, r.n)?.seen_at ?? null;
    const tone: Tone = r.role === 'author' ? 'dim' : r.verdict === 'converged' ? 'go' : r.verdict === 'findings' ? 'hold' : 'bad';
    const verdict = r.role === 'reviewer' ? ` · ${r.verdict ?? 'no verdict'}` : '';
    rows.push({ label: `r${r.n}`, text: `${r.agent} · ${r.role}${verdict} · ${r.commit.slice(0, 10)}`, tone, at: seen ?? (r.written || null), body: clip(r.body) });
  }
  for (const x of all<{ id: number; text: string; status: string; answered_via: string | null; created_at: string }>(c.db,
    'SELECT id, text, status, answered_via, created_at FROM questions WHERE task_id = ? ORDER BY id', t.id)) {
    rows.push({ label: `Q${x.id}`, text: `${x.text} (${x.status === 'open' ? 'open' : `${x.status}${x.answered_via ? ` via ${x.answered_via}` : ''}`})`, tone: x.status === 'open' ? 'hold' : 'dim', at: x.created_at });
  }
  for (const r of all<{ id: number; text: string; at: string; acked_at: string | null; superseded_at: string | null; outcome: string }>(c.db,
    'SELECT id, text, at, acked_at, superseded_at, outcome FROM reports WHERE task_id = ? ORDER BY id', t.id)) {
    const state = r.superseded_at ? 'superseded' : r.acked_at ? 'acknowledged' : 'not acknowledged';
    const nogo = r.outcome === 'no-go';
    const tone: Tone = r.superseded_at ? 'dim' : nogo ? 'bad' : 'go';
    rows.push({ label: `R${r.id}`, text: `${nogo ? 'no-go report' : 'report'} from the worker (${state})`, tone, at: r.at, body: clip(r.text) });
  }
  for (const n of notesOf(c.db, t.id)) rows.push({ label: 'note', text: `${n.agent}: ${n.text}`, tone: 'dim', at: n.at });
  for (const e of all<{ at: string; detail: string }>(c.db, "SELECT at, detail FROM events WHERE task_id = ? AND kind = 'delegated' ORDER BY id", t.id)) {
    rows.push({ label: 'delegate', text: e.detail, tone: 'dim', at: e.at });
  }
  // Stable: rows with no time keep their place after the ones before them.
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.at ?? '').localeCompare(b.r.at ?? '') || a.i - b.i).map((x) => x.r);
}

function taskState(p: Prediction | null, error: boolean, items: AttentionView[]): TaskState {
  if (error || !p) return 'error';
  const end = ended(p);
  if (end) return end;
  // [ready] is the attention view's to show; the task itself stays dimmed until it starts.
  if (p.next === 'waiting-on-yao' || items.some((i) => !i.idle && isYours(i) && !news(i.kind) && i.kind !== 'ready')) return 'you';
  if (isNotStarted(p)) return p.next;
  if (items.some((i) => i.idle)) return 'idle';
  return 'live';
}

function prOf(c: Ctx, taskId: string): TaskView['pr'] {
  const pr = q.pr(c.db, taskId);
  return pr ? { summary: prSummary(pr)!, url: pr.url } : null;
}

function taskView(c: Ctx, t: TaskRow, repoKey: string, items: AttentionView[], client: string | undefined, procs: () => Procs): TaskView {
  const parts = q.participantsOf(c.db, t.id);
  const questions = q.openQuestions(c.db, t.id);
  const pending = openHandoffs(c.db, t.id);
  const base = {
    id: t.id, initiative: t.initiative_id, title: t.title || t.branch, ownTitle: t.title, brief: startedReason(c.db, t.id) ? null : t.brief,
    repo: t.repo, repoKey, branch: t.branch, base: t.base,
    template: templateOf(t, parts), derivedFrom: t.derived_from, delegates: delegateLines(c.db, t.id),
    peek: `git -C ${t.repo} review-feedback --as ${OBSERVER} --branch ${t.branch} --all --peek`,
    pr: prOf(c, t.id),
  };
  let snap: ReturnType<typeof taskSnapshot>;
  try {
    snap = taskSnapshot(c, t);
  } catch (e) {
    const error = `cannot read thread: ${(e as Error).message.split('\n')[0]}`;
    return {
      ...base, bridge: 0, stage: error, next: error, start: null, who: 'nobody', state: 'error', error,
      sessions: parts.map((p) => sessionView(c, p, null, questions, pending, procs)), thread: [], docs: [],
    };
  }
  const mine = items.filter((i) => i.task === t.id);
  const waits = notStartedLines(c.db, t.id, snap.prediction, client);
  return {
    ...base,
    bridge: snap.bridge,
    stage: waits?.stage ?? stage(snap.rounds, snap.prediction, snap.solo),
    next: describePrediction(snap.prediction),
    start: waits?.start ?? null,
    who: whoNext(snap.prediction),
    state: taskState(snap.prediction, false, mine),
    sessions: snap.parts.map((p) => sessionView(c, p, snap.prediction, questions, pending, procs)),
    thread: threadRows(c, t, snap.rounds),
    docs: docsStatusLines(c.db, t, snap.rounds, snap.prediction.next === 'converged' ? snap.prediction.round.n : null).map((l) => {
      const m = /^\s*(Checked against|\S+)\s+(.*)$/.exec(l);
      return [m?.[1]?.toLowerCase() ?? '', m?.[2] ?? l.trim()] as [string, string];
    }),
    error: null,
  };
}

// ---------------------------------------------------------------- attention

/**
 * What the console does when the developer acts on an attention item: put a
 * Callboard command on the command line for a developer action it runs, or
 * show the shell command for anything it does not run (attaching, relaying,
 * accepting a derived task).
 */
export function consoleAct(i: AttentionItem): ConsoleAct {
  const k = i.key.split(':');
  switch (i.kind) {
    case 'decision':
      return { command: `answer ${k[1]} `, run: null };
    case 'typed':
      return { command: `release ${k[1]}`, run: null };
    case 'converged':
    case 'finished':
    case 'no-go':
      return { command: `ack ${i.task}`, run: null };
    case 'round-changed':
      return { command: `ack ${i.task}`, run: null };
    case 'close-left':
    case 'merged':
      return { command: `close ${i.task}`, run: null };
    case 'waiting: memory':
      // waiting:<task>.<role>:<since>
      return { command: `start ${i.task} --role ${k[1]!.slice(i.task.length + 1)} --force`, run: null };
    case 'hold-no-verdict':
      return { command: `verdict ${i.task} ${k[2]} `, run: null };
    case 'hold-round-cap':
      return { command: `cap ${i.task} `, run: null };
    case 'text-only':
    case 'skills':
      return { command: `verdict ${i.task} ${i.kind} `, run: null };
    default:
      return { command: null, run: i.action };
  }
}

function questionView(c: Ctx, i: AttentionItem): QuestionView | null {
  const m = i.kind === 'decision' ? /^decision:Q(\d+)$/.exec(i.key) : null;
  const qn = m ? one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ?', Number(m[1])) : undefined;
  if (!qn) return null;
  const doc = qn.kind ? q.documents(c.db, qn.id)[0] : undefined;
  const asker = qn.raised_by ? q.participant(c.db, qn.raised_by) : undefined;
  return {
    id: qn.id, kind: qn.kind ?? 'plain', text: qn.text, asker: asker?.id ?? null,
    doc: doc ? { path: doc.path, source: doc.source, text: doc.text } : null,
  };
}

/** How many of a delegate's notes on a task the delegated tab carries. */
const NOTES_SHOWN = 3;

function attentionViews(c: Ctx, client: string | undefined, procs: () => Procs): AttentionView[] {
  const listed = attention(c, client);
  const held = listed.filter(isHeld);
  const view = (i: AttentionItem, idle: boolean): AttentionView => ({
    ...i, ago: i.at ? ago(i.at) : '', idle, act: consoleAct(i), question: questionView(c, i), delegatedLabel: yoursLabel(i),
    notes: isHeld(i) && i.task !== '-'
      ? notesOf(c.db, i.task).filter((n) => n.agent === i.delegated!.agent).slice(-NOTES_SHOWN).reverse().map((n) => ({ text: n.text, ago: ago(n.at) }))
      : [],
    takeRef: isHeld(i) ? takeRef(i, held) : null,
  });
  return [...listed.map((i) => view(i, false)), ...idleTurns(c, client, procs).map((i) => view(i, true))];
}

// ---------------------------------------------------------------- repositories

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
};

/** The repo's normalized remote on GitHub as owner/name, or null. */
export function githubRepo(remote: string | null): string | null {
  const m = remote ? /^github\.com\/([^/]+\/[^/]+)$/.exec(remote) : null;
  return m ? m[1]! : null;
}

/** One state for a pull request's checks, from gh's statusCheckRollup. */
export function ciState(rollup: unknown): CiState {
  if (!Array.isArray(rollup) || rollup.length === 0) return 'none';
  let pending = false;
  for (const x of rollup as Record<string, unknown>[]) {
    const conclusion = String(x['conclusion'] ?? '').toUpperCase();
    const state = String(x['state'] ?? '').toUpperCase();
    const status = String(x['status'] ?? '').toUpperCase();
    if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE'].includes(conclusion) || ['FAILURE', 'ERROR'].includes(state)) return 'failing';
    if ((x['__typename'] === 'CheckRun' || status) && status !== 'COMPLETED') pending = true;
    if (['PENDING', 'EXPECTED'].includes(state)) pending = true;
  }
  return pending ? 'pending' : 'passing';
}

/** gh pr list --json output, matched to tasks by branch. */
export function parsePrs(json: string, tasks: { id: string; branch: string }[]): PrView[] {
  return prViews(JSON.parse(json) as Record<string, unknown>[], tasks);
}

/** Rows of gh pr list --json, matched to tasks by branch. */
export function prViews(rows: Record<string, unknown>[], tasks: { id: string; branch: string }[]): PrView[] {
  return rows.map((r) => {
    const branch = String(r['headRefName'] ?? '');
    return {
      number: Number(r['number']), title: String(r['title'] ?? ''), branch, draft: r['isDraft'] === true,
      ci: ciState(r['statusCheckRollup']), url: String(r['url'] ?? ''), task: tasks.find((t) => t.branch === branch)?.id ?? null,
    };
  });
}

interface WorktreeEntry {
  path: string;
  head: string;
  prunable: boolean;
}

function worktreeEntries(root: string): WorktreeEntry[] {
  const out: WorktreeEntry[] = [];
  let cur: WorktreeEntry | null = null;
  for (const line of git(root, ['worktree', 'list', '--porcelain']).split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice(9), head: '', prunable: false };
      out.push(cur);
    } else if (cur && line.startsWith('HEAD ')) cur.head = `detached at ${line.slice(5, 15)}`;
    else if (cur && line.startsWith('branch ')) cur.head = line.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && line.startsWith('prunable')) cur.prunable = true;
  }
  return out;
}

type RepoPart = ParticipantRow & { closed_at: string | null; client: string };

/**
 * The worktrees under <repo>/.callboard-worktrees/: whose they are, whether
 * Callboard made them, and for one left over after a close, why it is still
 * there (the close's own verdict, as it would judge the worktree now).
 */
function worktreeViews(c: Ctx, root: string, parts: RepoPart[], client: string | undefined): WorktreeView[] {
  const dir = join(root, '.callboard-worktrees');
  if (!existsSync(dir)) return [];
  const prefix = `${real(dir)}/`;
  const out: WorktreeView[] = [];
  for (const w of worktreeEntries(root)) {
    const path = real(w.path);
    if (!path.startsWith(prefix) && !w.path.startsWith(`${dir}/`)) continue;
    // An open task's session first, then the most recent one.
    const owners = parts.filter((p) => real(p.worktree) === path);
    const p = owners.find((x) => !x.closed_at && x.status !== 'ended') ?? owners.at(-1) ?? null;
    if (client && p && p.client !== client) continue;
    const created = !p ? null : p.worktree_created === 1 ? 'callboard' : p.worktree_created === 0 ? 'before' : 'unknown';
    const base = { path: w.path, name: basename(w.path), head: w.head || '(unknown head)', participant: p?.id ?? null, task: p?.task_id ?? null, created } as const;
    // A docs task session's read-only worktree of a tracked repository.
    const tw = !p ? all<{ path: string; participant_id: string; rev: string; created: number }>(c.db, 'SELECT path, participant_id, rev, created FROM tracked_worktrees')
      .find((x) => existsSync(x.path) ? real(x.path) === path : x.path === w.path) : undefined;
    const tp = tw ? one<ParticipantRow & { closed_at: string | null; client: string }>(c.db,
      'SELECT p.*, t.closed_at, i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE p.id = ?', tw.participant_id) : undefined;
    if (tw && tp) {
      if (client && tp.client !== client) continue;
      const live = !tp.closed_at && tp.status !== 'ended';
      out.push({
        ...base, participant: tp.id, task: tp.task_id, created: tw.created ? 'callboard' : 'before',
        kind: live ? 'in-use' : 'left-over',
        why: live ? `read-only copy at ${tw.rev.slice(0, 7)} for the ${tp.role} of ${tp.task_id}` : `read-only copy for ${tp.task_id}, kept because it changed or Callboard did not create it; callboard close ${tp.task_id} says why`,
        tone: live ? 'go' : 'hold',
      });
      continue;
    }
    if (client && !p) continue;
    if (w.prunable) {
      out.push({ ...base, kind: p && !p.closed_at && p.status !== 'ended' ? 'in-use' : 'left-over', why: 'its directory is gone; git worktree prune clears the entry', tone: 'dim' });
    } else if (!p) {
      out.push({ ...base, kind: 'unrecorded', why: 'no session Callboard knows of works here: made by hand or by another tool', tone: 'dim' });
    } else if (!p.closed_at && p.status !== 'ended') {
      out.push({ ...base, kind: 'in-use', why: `${p.role} of ${p.task_id} (${p.status}${p.status === 'running' ? `/${p.state}` : ''})`, tone: 'go' });
    } else {
      const task = q.task(c.db, p.task_id)!;
      let v: { remove: boolean; why: string };
      try {
        v = worktreeVerdict(task, p);
      } catch (e) {
        v = { remove: false, why: `could not check it: ${(e as Error).message.split('\n')[0]}` };
      }
      const closed = task.closed_at ? `${p.task_id} closed ${ago(task.closed_at)}` : `${p.id}'s session ended`;
      out.push({
        ...base, kind: 'left-over',
        why: v.remove ? `${closed}; close would remove it now (${v.why}): callboard close ${p.task_id}` : `${closed}; kept: ${v.why}`,
        tone: 'hold',
      });
    }
  }
  return out;
}

function primaryView(root: string): PrimaryView {
  try {
    const branch = git(root, ['branch', '--show-current']).trim() || null;
    const lines = git(root, ['status', '--porcelain', '--untracked-files=normal']).split('\n').filter((l) => l.trim());
    return {
      branch, dirty: lines.length, paths: lines.slice(0, 8).map((l) => l.slice(3)),
      warning: lines.length ? `the primary checkout has ${lines.length} uncommitted or untracked path${lines.length === 1 ? '' : 's'}: it is the developer's, and agents must not touch it` : null,
      error: null,
    };
  } catch (e) {
    return { branch: null, dirty: 0, paths: [], warning: null, error: (e as Error).message.split('\n')[0] ?? 'git failed' };
  }
}

/** How many pull requests each section of a repository shows. */
export const PR_LIMIT = 50;

/**
 * The searches behind each section, as gh pr list arguments and as the same
 * search on GitHub. To review: a review is requested from you, or you have
 * reviewed; your own are left out, since they are under Yours.
 */
export const PR_SEARCHES: Record<keyof RepoPrs, { args: string[]; query: string }[]> = {
  yours: [{ args: ['--author', '@me'], query: 'author:@me' }],
  review: [
    { args: ['--search', 'review-requested:@me -author:@me'], query: 'review-requested:@me -author:@me' },
    { args: ['--search', 'reviewed-by:@me -author:@me'], query: 'reviewed-by:@me -author:@me' },
  ],
};

/** The open pull requests of owner/name that a search finds, on GitHub. */
export function prSearchUrl(repo: string, query: string): string {
  return `https://github.com/${repo}/pulls?q=${encodeURIComponent(`is:pr is:open ${query}`)}`;
}

/**
 * One section's rows from its searches' answers, each asked for PR_LIMIT + 1
 * rows so a cut shows: each pull request once, newest first, at most
 * PR_LIMIT, and the searches that list what is not shown: each one GitHub
 * cut, and each one that found a pull request left out of the PR_LIMIT.
 */
export function mergePrSearches(repo: string, found: { query: string; rows: Record<string, unknown>[] }[], leaveOut: Set<number> = new Set()): { rows: Record<string, unknown>[]; more: string[] } {
  const byNumber = new Map<number, Record<string, unknown>>();
  for (const f of found) for (const r of f.rows) if (!leaveOut.has(Number(r['number']))) byNumber.set(Number(r['number']), r);
  const rows = [...byNumber.values()].sort((a, b) => Number(b['number']) - Number(a['number']));
  const dropped = new Set(rows.slice(PR_LIMIT).map((r) => Number(r['number'])));
  const more = found.filter((f) => f.rows.length > PR_LIMIT || f.rows.some((r) => dropped.has(Number(r['number']))));
  return { rows: rows.slice(0, PR_LIMIT), more: more.map((f) => prSearchUrl(repo, f.query)) };
}

/** One state for both sections: no GitHub remote, no gh, no repository. */
export const bothPrs = (s: PrSection): RepoPrs => ({ yours: s, review: s });
const NO_PRS = bothPrs({ status: 'unavailable', note: 'pull requests are not fetched here', prs: [] });

function repoViews(c: Ctx, inis: InitiativeRow[], tasks: TaskView[], client: string | undefined, prs: BoardOpts['prs']): RepoView[] {
  const ids = inis.map((i) => i.id);
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(', ');
  const paths = new Set([
    ...all<{ path: string }>(c.db, `SELECT path FROM repos WHERE initiative_id IN (${marks})`, ...ids).map((r) => r.path),
    ...tasks.map((t) => t.repo),
  ]);
  const sorted = [...paths].sort();
  const names = sorted.map((p) => basename(p));
  const out: RepoView[] = [];
  for (const path of sorted) {
    const name = basename(path);
    const key = names.filter((n) => n === name).length > 1 ? path : name;
    const parts = all<RepoPart>(c.db,
      'SELECT p.*, t.closed_at, i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE t.repo = ? ORDER BY p.rowid',
      path).filter((p) => !client || p.client === client);
    const mine = tasks.filter((t) => t.repo === path);
    const initiatives = [...new Set([
      ...all<{ initiative_id: string }>(c.db, `SELECT initiative_id FROM repos WHERE path = ? AND initiative_id IN (${marks})`, path, ...ids).map((r) => r.initiative_id),
      ...mine.map((t) => t.initiative),
    ])].sort();
    if (!existsSync(path)) {
      out.push({
        key, path, name, remote: null, initiatives, bridge: 0, worktrees: [], sessions: [],
        tasks: mine.map((t) => ({ id: t.id, initiative: t.initiative, title: t.title, branch: t.branch, state: t.state, next: t.next, template: t.template })),
        primary: { branch: null, dirty: 0, paths: [], warning: null, error: 'the repository is not there' },
        prs: bothPrs({ status: 'unavailable', note: 'the repository is not there', prs: [] }),
        defaultBranch: 'main', quiet: !mine.length,
      });
      continue;
    }
    const remote = remoteOf(path);
    const sessions: RepoSession[] = parts
      .filter((p) => p.status !== 'external' && p.adapter_ref && ['launching', 'running', 'unconfirmed', 'ambiguous'].includes(p.status))
      .map((p) => ({
        participant: p.id, task: p.task_id, role: p.role, agent: p.agent_name, harness: p.harness, status: p.status, state: p.state,
        ref: p.adapter_ref, attach: p.adapter_ref ? c.adapter.attachCommand(p.adapter_ref) : null, closed: !!p.closed_at,
      }));
    let worktrees: WorktreeView[];
    try {
      worktrees = worktreeViews(c, path, parts, client);
    } catch {
      worktrees = [];
    }
    out.push({
      key, path, name, remote, initiatives, bridge: bridgeVersion(path),
      tasks: mine.map((t) => ({ id: t.id, initiative: t.initiative, title: t.title, branch: t.branch, state: t.state, next: t.next, template: t.template })),
      worktrees, sessions, primary: primaryView(path),
      prs: prs ? prs(remote, mine) : NO_PRS,
      defaultBranch: defaultBranch(path),
      quiet: !mine.length && !sessions.length,
    });
  }
  return out;
}

// ---------------------------------------------------------------- shadow

/** A prediction can be judged once a later one replaced it, or when it ended the exchange. */
const JUDGEABLE = "(p.next IN ('converged', 'finished') OR EXISTS (SELECT 1 FROM predictions l WHERE l.task_id = p.task_id AND l.id > p.id))";

interface ShadowCounts { task_id: string; title: string; branch: string; initiative_id: string; delivery: number; closed_at: string | null; to_judge: number; right: number; wrong: number; waiting: number; hidden: number }

/**
 * A task's counts. Without every, only predictions made while delivery was off
 * count as to judge or waiting; the others are counted as hidden. Marks count
 * whenever the prediction was made.
 */
function shadowSql(every: boolean): string {
  const shown = every ? '1' : 'p.delivery IS NOT 1';
  return `SELECT p.task_id, t.title, t.branch, t.initiative_id, i.delivery, t.closed_at,
    SUM(p.mark IS NULL AND ${JUDGEABLE} AND ${shown}) AS to_judge, SUM(p.mark = 'right') AS right, SUM(p.mark = 'wrong') AS wrong,
    SUM(p.mark IS NULL AND NOT ${JUDGEABLE} AND ${shown}) AS waiting,
    SUM(p.mark IS NULL AND ${JUDGEABLE} AND NOT (${shown})) AS hidden
  FROM predictions p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id`;
}

function shadowTask(r: ShadowCounts): ShadowTaskView {
  return {
    task: r.task_id, title: r.title || r.branch, initiative: r.initiative_id, delivery: r.delivery === 1, closed: !!r.closed_at,
    toJudge: Number(r.to_judge), right: Number(r.right), wrong: Number(r.wrong), waiting: Number(r.waiting), hidden: Number(r.hidden),
  };
}

/**
 * Every task with predictions in active workstreams (one client's, when asked), with its counts: shadow mode
 * first, then oldest task first. Only predictions made while delivery was off count as to judge, unless every.
 */
export function shadowTasks(c: Ctx, client?: string, every = false): ShadowTaskView[] {
  return all<ShadowCounts>(c.db, `${shadowSql(every)} WHERE i.lifecycle = 'active'${client ? ' AND i.client = ?' : ''}
    GROUP BY p.task_id ORDER BY i.delivery, t.created_at, t.id`, ...(client ? [client] : []))
    .map(shadowTask);
}

/**
 * One task's predictions in order, each with what happened next and a suggestion; null for a task with none.
 * Only those made while delivery was off, unless every; task.hidden counts the ones left out still to judge.
 */
export function shadowDetail(c: Ctx, taskId: string, every = false): ShadowDetail | null {
  const counts = one<ShadowCounts>(c.db, `${shadowSql(every)} WHERE p.task_id = ? GROUP BY p.task_id`, taskId);
  if (!counts) return null;
  const events = observedEvents(c.db, taskId);
  const carried = carriedTurns(c.db, taskId);
  const items = all<PredictionRow>(c.db, `SELECT * FROM predictions WHERE task_id = ?${every ? '' : ' AND delivery IS NOT 1'} ORDER BY id`, taskId).map((p): ShadowItemView => {
    const ev = evidenceFor(c.db, p, events, carried);
    return {
      id: p.id, at: p.at, rounds: p.rounds, next: p.next, predicted: predictedText(p), judgeable: ev.judgeable,
      happened: ev.next ? { label: ev.next.label, text: ev.next.text, at: ev.next.at, after: ev.after ?? '' } : null,
      carried: ev.carried?.text ?? null,
      suggestion: ev.suggestion, none: ev.none,
      mark: p.mark, markReason: p.mark_reason, markNote: p.mark_note, markedAt: p.marked_at,
      delivery: p.delivery === 1,
    };
  });
  return { task: shadowTask(counts), items, reasons: WRONG_REASONS.map((r) => ({ name: r, help: REASON_HELP[r] })) };
}

// ---------------------------------------------------------------- board

/** Everything the console shows, narrowed to one client when asked. */
export function buildBoard(c: Ctx, o: BoardOpts = {}): Board {
  const inis = all<InitiativeRow>(c.db, "SELECT * FROM initiatives WHERE lifecycle = 'active' ORDER BY created_at")
    .filter((i) => !o.client || i.client === o.client);
  // One look at the sessions' process trees serves the whole board: the session lines and the agents view.
  const procs = lazyProcs(() => c.adapter.sessions());
  const items = attentionViews(c, o.client, procs);
  const openTasks = inis.flatMap((i) => q.tasksOf(c.db, i.id).filter((t) => !t.closed_at));
  // Repo keys need every repo's name first; tasks carry the key they open by.
  const draft = openTasks.map((t) => taskView(c, t, '', items, o.client, procs));
  const repos = repoViews(c, inis, draft, o.client, o.prs);
  const tasks = draft.map((t) => ({ ...t, repoKey: repos.find((r) => r.path === t.repo)?.key ?? basename(t.repo) }));
  const sessions = tasks.flatMap((t) => t.sessions);
  // Every task with predictions, split by the toggle: the default view lists tasks with any to judge from shadow mode.
  const shadowEvery = shadowTasks(c, o.client, true);
  const shadowScoped = shadowTasks(c, o.client);
  const shadow = shadowScoped.filter((t) => t.toJudge > 0);
  // Not in attention: ideas are a list to choose from, not something waiting on the developer.
  const ideas = ideaViews(c.db, { client: o.client, all: true }).map((i) => ({ ...i, brief: null }));
  return {
    at: nowIso(),
    client: o.client ?? null,
    idleAfter: idleAfterMinutes(c.db),
    streams: inis.map((i) => {
      const all = q.tasksOf(c.db, i.id);
      const open = all.filter((t) => !t.closed_at).map((t) => t.id);
      const ids = new Set(all.map((t) => t.id));
      const last = [i.created_at, ...all.flatMap((t) => [t.created_at, t.closed_at ?? ''])].reduce((a, b) => (b > a ? b : a), '');
      return {
        id: i.id, name: i.name, client: i.client, goal: i.goal, progress: i.progress, delivery: i.delivery === 1, scope: scopeOf(c.db, i.id),
        tasks: open, closed: all.length - open.length, last, lastAgo: last ? ago(last) : '',
        quiet: !open.length && !items.some((x) => ids.has(x.task)),
      };
    }),
    tasks,
    attention: items,
    repos,
    shadow,
    shadowAll: shadowEvery.filter((t) => t.toJudge > 0),
    counts: {
      decisions: items.filter((i) => i.kind === 'decision').length,
      attention: items.filter((i) => !i.idle && isYours(i)).length,
      delegated: items.filter((i) => !isYours(i)).length,
      nearStale: items.filter((i) => isHeld(i) && i.delegated!.near).length,
      idle: items.filter((i) => i.idle).length,
      typed: sessions.filter((s) => s.typed).length,
      live: sessions.filter((s) => s.status === 'running').length,
      shadow: shadow.reduce((n, t) => n + t.toJudge, 0),
      shadowHidden: shadowScoped.reduce((n, t) => n + t.hidden, 0),
      proposed: ideas.filter((i) => i.status === 'proposed').length,
    },
    delegatedSummary: delegatedSummary(items.filter((i) => !i.idle)),
    templates: listTemplates(c.db).map((x) => ({
      name: x.name, shape: shapeOf(x.template), roles: describeTemplate(x.template),
      labels: SHAPE_ROLES[shapeOf(x.template)].map((r) => roleLabel(x.template, r)), docs: !!x.template.docs,
    })),
    clients: all<{ name: string; claude_profile: string | null; codex_profile: string | null; fake_profile: string | null }>(c.db, 'SELECT * FROM clients ORDER BY name')
      .filter((x) => !o.client || x.name === o.client)
      .map((x) => ({
        name: x.name,
        profiles: ([['claude', x.claude_profile], ['codex', x.codex_profile], ['fake', x.fake_profile]] as const)
          .filter(([, p]) => p).map(([harness, profile]) => ({ harness, profile: profile! })),
      })),
    agents: agentsView(c, { client: o.client, all: true }, procs),
    ideas,
    health: (() => {
      const h = watcherHealth(c.db, viewOf(c.db, o.client).client);
      return { resources: resourceSummary(c, o.client), watcher: h.stale ? `watcher stopped ${h.lastPass ? ago(h.lastPass) : '(never ran)'}: ${watchCommand(h)}` : null };
    })(),
  };
}
