// The console's view model: functions from Callboard's state to view data,
// with no HTML in them. The web console (console.ts) renders this data as a
// page, and a terminal board can render the same data as text.
//
// Every line that status or attention also prints comes from their code in
// view.ts (stage, waitingFor, sessionLine, attention, idleTurns) and the
// engine (taskSnapshot, describePrediction), so the views cannot disagree.
// Building a board reads the database, the review threads, git, and tmux; it
// never writes.
import { execFileSync } from './spawn.ts';
import { existsSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { type Ctx, describePrediction, receiptOverdue, taskSnapshot, typedHold } from './engine.ts';
import { type HandoffRow, type InitiativeRow, type ParticipantRow, type QuestionRow, type ReportRow, type TaskRow, all, one, q, submissionRefs } from './store.ts';
import { docsStatusLines, labelOf } from './docs.ts';
import { type AttentionSection, attentionSection, itemRef, type ActionStep, actionSteps } from './core/attention.ts';
import { unlessStuck } from './adapters/tmux.ts';
import { type AttentionItem, type WaitingTurn, ago, attention, clock, draftComing, reportState, delegateLines, idleAfterMinutes, quietTurns, waitingAfterMinutes, openHandoffs, sessionLine, stage, takeRef, waitingFor, lineStage } from './view.ts';
import { parkLine, parkNotes } from './park.ts';
import { remoteOf, scopeOf } from './derive.ts';
import { publishedOf, worktreeVerdict } from './close.ts';
import { holderText, resourceSummary, stuckAction, stuckHolder, viewOf, waitingStage, watchCommand, watcherHealth, watcherLine } from './gate.ts';
import { bridgeVersion, OBSERVER, threadPass } from './core/thread.ts';
import { isNotStarted, settleCarries, type Prediction } from './core/predict.ts';
import { lineReader } from './mergeline.ts';
import type { LineStand } from './core/mergeline.ts';
import { nextInQueue, notStartedLines, queueLine, queueOf, standOf, type QueueStand } from './queue.ts';
import { prRef, prSummary } from './prwatch.ts';
import { questionPr } from './publishing/publish.ts';
import { delegatedSummary, holdCausedBy, isHeld, isYours, notesOf, yoursLabel } from './delegate.ts';
import { type StandingPane, questionFiles, standingPanes } from './standing.ts';
import { handoffCommand } from './core/standing.ts';
import { nowIso, nowMs } from './clock.ts';
import { workspaceColors } from './colors.ts';
import { type Procs, backgroundText, idleBackground, lazyProcs } from './background.ts';
import { type AgentsView, agentsView } from './agents.ts';
import { type TestQueueView, testQueueView } from './testqueue.ts';
import { describeTemplate, listTemplates, shapeOf, SHAPE_ROLES, roleLabel } from './launch.ts';
import { defaultBranch, startedReason } from './tasks.ts';
import { type IdeaView, ideaViews } from './ideas.ts';
import { inputForIdea, writerView } from './writer.ts';
import { scheduleView, schedulesOf, type ScheduleView } from './schedule.ts';
import { parseIdeaId } from './core/ideas.ts';
import { type AdvisorHold, type CheckRow, type ConsultRow, advisorHold, advisorLine, approvalPassed, briefingLine, briefingsOf, forDocsLine, heldApproval, taskLook, unreadBeside, latestBriefing, questionsOf } from './advisor.ts';
import { offeredBriefing, offeredText, publicText, saysNothing } from './publishing/briefingpost.ts';
import { stackNote } from './overview.ts';
import { findingsText, pointsStand, pointViews, textLeft, textOpen } from './points.ts';
import { bySectionOf, parseFindings, shownText } from './core/advisor.ts';
import { taskName } from './core/names.ts';
import { digestView, type DigestView } from './digest.ts';
import { ageLine } from './documents.ts';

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
  /** Open task IDs in the order they are shown: work under way, then the queue; a stack's top first. */
  tasks: string[];
  /** The same tasks as status draws them: each stack, or task that stands alone, top first. */
  groups: string[][];
  /** What status prints after "Queue": how many places, and the next to start; null when nothing is queued. */
  queue: string | null;
  /** What its open tasks are doing: how many of each (countWord), in COUNT_WORDS' order, none of them zero. They add up to tasks. */
  counts: [string, number][];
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
 * waiting: the turn holder is idle, waiting on work it started that still
 * makes progress (a test run in the queue, a build).
 * converged and finished: the agents are done. no-go: a solo task's worker
 * could not do the chore. planned: roles planned, no session started yet.
 * queued: no roles planned and nothing happened yet. error: the thread
 * cannot be read.
 */
export type TaskState = 'live' | 'you' | 'idle' | 'waiting' | 'converged' | 'finished' | 'no-go' | 'planned' | 'queued' | 'parked' | 'error';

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
  /** The delegate whose typing caused that hold; null when it is the developer's, or there is none. */
  typedBy: string | null;
  /** The console command that releases a typed hold, when one is in force. */
  release: string | null;
}

export interface ThreadRow {
  /** S<n> submission, H<n> handoff, r<n> round, Q<n> question, R<n> report, a delegate's note or action. */
  label: string;
  text: string;
  tone: Tone;
  at: string | null;
  /** A round's text, shown on request. */
  body?: string;
  /** A report, which the console opens in its report dialog. */
  report?: ReportView;
  /** A question's status (open, answered, withdrawn, waiting): the answer dialog reads it when its reply was lost. */
  status?: string;
  /** An answered question's answer as recorded, which the dialog compares with what it sent: the recorded one may be another. */
  answer?: string;
}

/** A solo task's report as the console's report dialog shows it. */
export interface ReportView {
  id: number;
  task: string;
  /** The task's title, or its branch when it has none. */
  title: string;
  /** The task's name, shown beside its ID (taskName). */
  name: string;
  /** How to reach the worker's session in a terminal (attachOf). */
  attach: AttachView;
  /** The worker's agent name. */
  worker: string;
  outcome: 'done' | 'no-go';
  at: string;
  /** When it was reported, as the CLI prints it. */
  when: string;
  /** Where it stands, as report show prints it: not acknowledged yet, acknowledged (when, by what), or superseded. */
  state: string;
  acked: boolean;
  superseded: boolean;
  /** The report's Markdown, cut at REPORT_LIMIT characters. */
  text: string;
  /** How many characters were cut; 0 when it is whole. */
  cut: number;
}

export interface TaskView {
  id: string;
  initiative: string;
  /** The title, or the branch when the task has none. */
  title: string;
  /** The title as set, '' for none: what "edit title" starts from. */
  ownTitle: string;
  /** The name shown beside the ID: its own, else the title's first words, else the branch (taskName). */
  name: string;
  /** The name as set, '' for none: what "edit name" starts from. */
  ownName: string;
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
  /** What it does, in the word its workstream's title line counts it under (countWord). */
  word: string;
  /** Its place in the queue, its stack, and what else it depends on, as status prints them. */
  queue: QueueStand;
  sessions: SessionView[];
  thread: ThreadRow[];
  /** A docs task's lines as status prints them (readers, tracked repositories or what it was checked against, skills), as [key, text]. */
  docs: [string, string][];
  /** The read-only command that prints the whole review thread. */
  peek: string;
  /** The task's PR on one line, as status prints it ("PR #98 merged"), and its URL; with none, that a draft opens at convergence (its URL '', and no ref), or null. ref is its number for a heading (prRef). */
  pr: { summary: string; url: string; ref: string | null } | null;
  /** The advisor's briefing on the task's latest convergence, once one is due; null before. */
  briefing: BriefingView | null;
  /** How its PR stands in the merge line, once the developer approved its text; null before, and for a PR in no line. */
  merge: { text: string; kind: LineStand['kind']; place: number } | null;
  /** Its place in its stack, in one line, and the overview's version; null for a task in none. */
  stack: { id: string; place: string; version: number | null; changed: boolean } | null;
  /** Which advisor has taken in the task, what it read, and the item to ask it about; null when none has (the dialogs then say nothing of it). */
  advisor: AdvisorHold | null;
  /** While the task is being parked or is parked: status's Parked line, and each session's handoff note. */
  parked: { line: string; notes: { who: string; at: string; text: string }[] } | null;
  error: string | null;
}

/** The advisor's briefing as the console's briefing pane and the approval dialog show it. */
export interface BriefingView {
  id: number;
  round: number;
  commit: string;
  status: 'queued' | 'briefing' | 'written' | 'failed' | 'off' | 'skipped';
  /** Where it stands, as status and attention say it. */
  line: string;
  /** The Markdown, once written; null before, and after the task closed. */
  text: string | null;
  /** How many questions the advisor asked the author for it, in all and by section title. */
  questions: number;
  bySection: [string, number][];
  /** When it was written, as an age; '' before. */
  written: string;
  read: boolean;
  advisor: string | null;
  /** Written with nothing to add: the approval says so in its line, and shows no box. */
  nothing: boolean;
  /** The Markdown without the points the author settled, which show last; null when nothing else is in it. */
  left: string | null;
  /** How everything the advisor holds against the change and its texts stands: how much is open, in words for the top, and the count over what is settled; null when it holds nothing. */
  stand: { open: number; top: string; settled: string } | null;
  /** Whether an approval of the PR's text may name it now, to go on the PR as a comment. */
  offered: boolean;
  /** The comment that naming it posts, when it is not the briefing as shown: points the author fixed are left out of it, or settled ones out of what is shown; null when it is. */
  comment: string | null;
  /** What became of each point the author was asked to answer before the developer; on: what one still open was made on, where another text replaced that. */
  points: { name: string; text: string; words: string; standing: 'fixed' | 'kept' | 'open'; on: string | null }[];
  /** What its look at the PR's text found, beside it: K<n>, the Markdown of those that are not among the points, whether the developer read them, and whether it was the check of the author's fixes; null with none. */
  look: { id: number; question: number; findings: string; read: boolean; second: boolean } | null;
  /** Whether the developer may ask for one now: none came, or a later round converged since. */
  askable: boolean;
  /** Earlier briefings and findings that wait for the developer's read: each one's ref (B<n>, K<n>), a title, and its Markdown. */
  unread: { ref: string; title: string; text: string }[];
  /** What becomes of its note for the docs when the task closes; null before it is written. */
  forDocs: string | null;
}

/** One question the developer asked the advisor about an item, and its answer. */
export interface ConsultView {
  id: number;
  question: string;
  status: 'waiting' | 'answered' | 'failed';
  answer: string | null;
  /** What it waits for, or why it failed. */
  reason: string | null;
  asked: string;
  answered: string;
  /** The advisor session it went to. */
  advisor: string | null;
  /** How many questions the advisor asked the author while answering it. */
  askedAuthor: number;
}

/** The advisor's check of a PR body the developer edited and approved: a look at the author's text, for which nothing waits, is none of these. */
export interface CheckView {
  id: number;
  status: CheckRow['status'];
  reason: string | null;
  /** The findings' Markdown, and each finding's kind and text. */
  findings: string | null;
  items: { kind: string; text: string }[];
  version: number;
  decision: CheckRow['decision'];
  /** Why the approval does not go by itself whatever the check finds: it was for an older revision, or Callboard did not keep which; null when it goes. */
  passed: 'older' | 'unknown' | null;
  asked: string;
}

/** What the console does for an item: a command it puts on the command line, or a shell command to run elsewhere. */
export interface ConsoleAct {
  command: string | null;
  run: string | null;
}

/** A [decision] item's question, which the console answers in its dialog. */
export interface QuestionView {
  id: number;
  /** plain; pr-body: a PR body to approve, carried as doc, with its title; no-pr: Callboard's question on a branch with no commits. */
  kind: string;
  /** For a pr-body question, the PR's title the developer approves with the body. */
  title: string | null;
  /** The question as the asker wrote it. */
  text: string;
  /** What it rests on, when the asker gave that apart. */
  context: string | null;
  /** The participant that asked, when it is a session Callboard knows; its session is where the answer goes. */
  asker: string | null;
  /** Who asked, by name: the session's agent, or what an asker Callboard does not know called itself; null when nobody is recorded. */
  agent: string | null;
  /** The asker is no session Callboard launched, so it cannot type the answer there: the developer replies where it runs. */
  outside: boolean;
  /** The copy of the document the developer reviews: Callboard's, fixed when the question was raised. */
  doc: { path: string; source: string | null; text: string } | null;
  /** For a pr-body question whose text was written for an earlier commit: which, the one it would now describe, and what differs (ageLine). Also an approval of yours that did not go (heldApproval). */
  written?: string | null;
  /** For a pr-body question, the commit it is for, which the form's approval names (answer --commit). */
  commit?: string | null;
  /** An approval of yours that did not go (heldApproval): the edited body, the comment, and the choice the form starts from. */
  again?: { body: string | null; comment: string; ready: boolean | null } | null;
  /** For a pr-body question, where the task's PR stands, and whether the approval marks it ready or keeps it a draft, with the default; no choice when it is ready already. */
  pr: ReturnType<typeof questionPr>;
  /** For a pr-body question, where the advisor stands on the change (advisorLine); null when it has not been asked. */
  advisor?: string | null;
  /** How to reach the asker's session in a terminal (attachOf). */
  attach: AttachView;
  /** The delegate that asked a question naming no task (callboard ask --as A); null for a task's question. */
  delegate: string | null;
  /** Where that delegate reads the answer: its handoff command, with its workspace. */
  handoff: string | null;
  /** The files a delegate's question carries: Callboard's copy of each, as it was when asked. */
  files: { source: string; path: string; text: string }[];
}

/**
 * The session an attention dialog is about, for the developer to reach in a
 * terminal when an answer in the dialog is not enough: the exact attach
 * command while the session lives; otherwise, instead of a dead command,
 * what happened to it and what to do.
 */
export interface AttachView {
  /** "tmux attach -t '=…'", or null when there is no live session to attach to. */
  command: string | null;
  /** Whose session it is, with the command, or why there is none: "the session has ended (ended); to start it again: callboard retry …". */
  note: string;
}

/** Statuses in which a launched session's tmux session should exist; the runtime is asked before a command is offered. */
const LIVE = ['launching', 'running', 'unconfirmed', 'ambiguous'];

/**
 * The attach line for a participant's session. The command is offered only
 * when tmux has the session, its harness is alive, and it carries the
 * participant's latest launch: the stored status lags the runtime until the
 * watcher's next pass, and a reused name can belong to another launch.
 */
export function attachOf(c: Ctx, participantId: string | null, who: string): AttachView {
  const p = participantId ? q.participant(c.db, participantId) : undefined;
  if (!p) return { command: null, note: `Callboard does not know ${who}'s session, so there is no command to attach to it` };
  const name = `${who} ${p.agent_name}`;
  if (p.status === 'external') return { command: null, note: `${name} is an external session: Callboard did not launch it, so switch to it where it runs` };
  const t = q.task(c.db, p.task_id);
  const nothing = `so there is nothing to attach to`;
  if (t?.closed_at && !(p.adapter_ref && LIVE.includes(p.status))) return { command: null, note: `${name}'s session has ended (${p.status}), ${nothing}; ${t.id} is closed (${t.outcome})` };
  if (p.adapter_ref && LIVE.includes(p.status)) {
    const ref = p.adapter_ref;
    const info = unlessStuck(() => c.adapter.status(ref), 'stuck' as const);
    if (info === 'stuck') return { command: null, note: `tmux is not answering, so Callboard cannot tell whether ${name}'s session still runs. To try it: ${c.adapter.attachCommand(ref)}` };
    const launch = q.latestLaunch(c.db, p.id);
    // Gone or exited since the watcher's last pass: the watcher records it as failed on its next one, and retry starts it again then.
    const after = t?.closed_at ? `${t.id} is closed (${t.outcome})` : `once Callboard records that on its next pass: callboard retry ${p.id}`;
    if (!info) return { command: null, note: `${name}'s session is gone (tmux has no session ${p.adapter_ref}), ${nothing}; ${after}` };
    if (!info.alive) return { command: null, note: `${name}'s harness exited${info.exitStatus === null ? '' : ` with status ${info.exitStatus}`}, ${nothing}; ${after}` };
    if (!launch || info.launchId !== launch.id) {
      return { command: null, note: `tmux session ${p.adapter_ref} now carries ${info.launchId === null ? 'no Callboard launch' : `launch L${info.launchId}`}, not ${name}'s${launch ? ` L${launch.id}` : ''}, so attaching would reach another session` };
    }
    return { command: c.adapter.attachCommand(p.adapter_ref), note: `${name}'s session` };
  }
  if (p.status === 'planned') return { command: null, note: `${name}'s session has not started, ${nothing} yet; to start it: callboard start ${p.task_id}` };
  const what = p.status === 'failed' ? 'failed to start' : `has ended (${p.status})`;
  return { command: null, note: `${name}'s session ${what}, ${nothing}; to start it again: callboard retry ${p.id}` };
}

export interface AttentionView extends AttentionItem {
  /** The workspace it is in, for the dialogs opened from it; null for an item of none, such as a machine-wide warning. */
  workspace: string | null;
  ago: string;
  /** An idle turn (idleTurns), not an item of attention's own: listed under what looks wrong, after its items. */
  idle: boolean;
  /** The heading the attention view lists it under (src/core/attention.ts). */
  section: AttentionSection;
  act: ConsoleAct;
  /** Its action, a step at a time: the console shows one to a line. */
  steps: ActionStep[];
  /** The item's own number, shown in its heading beside the task's ID (itemRef); null when its command needs none. */
  ref: string | null;
  question: QuestionView | null;
  /** For a [finished] or [no-go] item, the report it is news of. */
  report: ReportView | null;
  /** For a [digest] item, the digest, which the console opens in its digest dialog. */
  digest: DigestView | null;
  /** The session the item is about, for every dialog opened from it (itemAttach); null for an item of no task. */
  attach: AttachView | null;
  /** "delegated to claude-lead", with how long it has gone quiet once stale, or "you took it back from claude-lead"; null otherwise. */
  delegatedLabel: string | null;
  /** For an item a delegate holds: the delegate's latest status notes on its task, newest first. */
  notes: { text: string; ago: string }[];
  /** For an item a delegate holds: what callboard delegated take (the console's :take) is given to take it back. */
  takeRef: string | null;
}

/** A session waiting on work it started (WaitingTurn), as the console shows it. */
export interface WaitingView extends WaitingTurn {
  /** How long it has been idle on its turn: "42m ago". */
  ago: string;
  section: 'waiting';
  /** To look at the session: attach to it, or read its screen without taking over; null when it has no tmux session. */
  attach: string | null;
  read: string | null;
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
  name: string;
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

/** A workspace and the profile each harness launches under, as workspace set bound them. */
export interface WorkspaceView {
  name: string;
  /** The color the page shows it in (workspace.color, or the one picked for it), which the page's style sheet gives its value. */
  color: string;
  profiles: { harness: string; profile: string }[];
}

export interface Board {
  at: string;
  client: string | null;
  idleAfter: number;
  /** Minutes a session may wait on work that still makes progress before it is an idle turn anyway (waiting-after). */
  waitingAfter: number;
  streams: StreamView[];
  tasks: TaskView[];
  attention: AttentionView[];
  repos: RepoView[];
  /** attention: the items that are the developer's; delegated: those a delegate holds, not counted as the developer's. */
  counts: { decisions: number; attention: number; delegated: number; nearStale: number; idle: number; waiting: number; typed: number; live: number; proposed: number };
  /** The one line attention keeps for the items delegates hold ("4 delegated to claude-lead"), or null when they hold none. */
  delegatedSummary: string | null;
  /** Sessions idle on their turn that wait on work they started, still making progress: attention shows them dimmed, last, and the delegated view those of delegated tasks. */
  waiting: WaitingView[];
  /** Each delegate of the workspaces in view, with its standing instructions in force: the delegated view's panes beside its items. */
  standing: StandingPane[];
  /** The status bar's machine line, and the watcher's state when it has stopped. */
  health: { resources: { text: string; tone: Tone }; watcher: string | null };
  /** What the new-task form offers: every template, and the workspaces in view with their profile bindings. */
  templates: TemplateView[];
  clients: WorkspaceView[];
  /** The agents view: each session Callboard launched, with its use, and each profile's quota. */
  agents: AgentsView;
  /** The test queue (callboard tests), in the agents view: for a workspace's console, its tasks' runs, and the rest as counts. */
  tests: TestQueueView;
  /** The ideas view: every idea of the workspaces in view, in the list's order, without brief text (GET /api/idea has it), with the writer's input for it, if it took one. */
  ideas: (IdeaView & { writer: ReturnType<typeof inputForIdea> })[];
  /** Each workspace's writer in view, set up or on: its session, its queue, what it decided, and what it tracks (the agents and ideas views). */
  writers: NonNullable<ReturnType<typeof writerView>>[];
  /** Each schedule of the workspaces in view, not removed: its cadence, last run, next run, and state (the ideas view). */
  schedules: ScheduleView[];
  /** Every task of the workspaces in view, open or closed, by ID: the name shown beside it, for the rows that name a task by ID alone (agents, usage). */
  names: Record<string, string>;
  /**
   * The advisor beside what you read: your questions about each item (by
   * kind:id, such as briefing:demo.1 or idea:I3) with its answers, and the
   * latest check of each PR-body question's edited body (by Q<n>).
   */
  advice: { consults: Record<string, ConsultView[]>; checks: Record<string, CheckView> };
}

export interface BoardOpts {
  /** Only this workspace's initiatives, as --workspace narrows status and attention. */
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
    waiting: p ? waitingFor(c, part, p, pending, questions) : '',
    ref: external ? null : part.adapter_ref,
    attach: !external && part.adapter_ref ? c.adapter.attachCommand(part.adapter_ref) : null,
    external,
    canType: !external && !!part.adapter_ref && part.status === 'running',
    typed: held,
    typedBy: held ? holdCausedBy(c.db, part) : null,
    release: held ? `release ${part.id}` : null,
  };
}

const BODY_LIMIT = 16 * 1024;
const clip = (s: string) => (s.length > BODY_LIMIT ? `${s.slice(0, BODY_LIMIT)}\n[… ${s.length - BODY_LIMIT} more characters]` : s);

/** How much of a report the board carries; report show prints all of it. */
const REPORT_LIMIT = 64 * 1024;

export function reportView(c: Ctx, t: TaskRow, r: ReportRow): ReportView {
  const by = q.participant(c.db, r.by_participant);
  return {
    id: r.id, task: t.id, title: t.title || t.branch, name: taskName(t), attach: attachOf(c, r.by_participant, labelOf(c.db, t, by?.role ?? 'worker')), worker: by?.agent_name ?? r.by_participant, outcome: r.outcome,
    at: r.at, when: clock(r.at), state: reportState(r), acked: !!r.acked_at, superseded: !!r.superseded_at,
    text: r.text.slice(0, REPORT_LIMIT), cut: Math.max(0, r.text.length - REPORT_LIMIT),
  };
}

/** The report a [finished] or [no-go] item is news of: its key ends in R<id>. */
function itemReport(c: Ctx, i: AttentionItem): ReportView | null {
  const m = i.kind === 'finished' || i.kind === 'no-go' ? /:R(\d+)$/.exec(i.key) : null;
  const r = m ? q.report(c.db, Number(m[1])) : undefined;
  const t = r ? q.task(c.db, r.task_id) : undefined;
  return r && t ? reportView(c, t, r) : null;
}

/** Submissions, handoffs, rounds, questions, and reports of a task, in the order they happened. */
function threadRows(c: Ctx, t: TaskRow, rounds: ReturnType<typeof taskSnapshot>['rounds']): ThreadRow[] {
  const rows: ThreadRow[] = [];
  const over = new Map([...settleCarries(rounds, submissionRefs(c.db, t.id)).carried.values()].flat().map((s) => [s.id, s]));
  for (const s of all<{ id: number; revision: string; commit_sha: string; inputs_json: string; note: string; created_at: string; warning: string | null; plan: number }>(c.db,
    'SELECT id, revision, commit_sha, inputs_json, note, created_at, warning, plan FROM submissions WHERE task_id = ? ORDER BY id', t.id)) {
    const carried = over.get(s.id)?.carry;
    if (carried) {
      const did = carried.kind === 'notes' ? "took the editor's notes" : carried.kind === 'rebase' ? 'was rebased, its own changes the same' : 'closed the journal';
      rows.push({ label: `S${s.id}`, text: `${did} at ${s.commit_sha.slice(0, 10)}; checked by Callboard, round ${carried.round}'s convergence carries over`, tone: 'go', at: s.created_at });
      continue;
    }
    const n = (JSON.parse(s.inputs_json) as string[]).length;
    const text = `submitted ${s.plan ? 'a plan at ' : ''}${s.commit_sha.slice(0, 10)}, ${n} input${n === 1 ? '' : 's'}${s.note ? `: ${s.note}` : ''}${s.warning ? `; warning: ${s.warning}` : ''}`;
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
  for (const x of all<{ id: number; text: string; context: string | null; status: string; answer: string | null; answered_via: string | null; created_at: string }>(c.db,
    'SELECT id, text, context, status, answer, answered_via, created_at FROM questions WHERE task_id = ? ORDER BY id', t.id)) {
    rows.push({ label: `Q${x.id}`, text: `${x.text} (${x.status === 'open' ? 'open' : `${x.status}${x.answered_via ? ` via ${x.answered_via}` : ''}`})`, tone: x.status === 'open' ? 'hold' : 'dim', at: x.created_at, status: x.status, ...(x.context ? { body: clip(x.context) } : {}), ...(x.status === 'answered' && x.answer !== null ? { answer: x.answer } : {}) });
  }
  for (const r of all<ReportRow>(c.db, 'SELECT * FROM reports WHERE task_id = ? ORDER BY id', t.id)) {
    const state = r.superseded_at ? 'superseded' : r.acked_at ? 'acknowledged' : 'not acknowledged';
    const nogo = r.outcome === 'no-go';
    const tone: Tone = r.superseded_at ? 'dim' : nogo ? 'bad' : 'go';
    rows.push({ label: `R${r.id}`, text: `${nogo ? 'no-go report' : 'report'} from the worker (${state})`, tone, at: r.at, report: reportView(c, t, r) });
  }
  for (const n of notesOf(c.db, t.id)) rows.push({ label: 'note', text: `${n.agent}: ${n.text}`, tone: 'dim', at: n.at });
  for (const e of all<{ at: string; detail: string }>(c.db, "SELECT at, detail FROM events WHERE task_id = ? AND kind = 'delegated' ORDER BY id", t.id)) {
    rows.push({ label: 'delegate', text: e.detail, tone: 'dim', at: e.at });
  }
  // Stable: rows with no time keep their place after the ones before them.
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (a.r.at ?? '').localeCompare(b.r.at ?? '') || a.i - b.i).map((x) => x.r);
}

function taskState(p: Prediction | null, error: boolean, items: AttentionView[], waiting = false): TaskState {
  if (error || !p) return 'error';
  const end = ended(p);
  if (end) return end;
  // [ready] is the attention view's to show; the task itself stays dimmed until it starts.
  if (p.next === 'waiting-on-yao' || items.some((i) => !i.idle && isYours(i) && !news(i.kind) && i.kind !== 'ready')) return 'you';
  if (isNotStarted(p)) return p.next;
  if (items.some((i) => i.idle)) return 'idle';
  if (waiting) return 'waiting';
  return 'live';
}

function prOf(c: Ctx, t: TaskRow): TaskView['pr'] {
  const pr = q.pr(c.db, t.id);
  if (pr) return { summary: prSummary(c.db, pr)!, ...prRef(pr)! };
  const coming = draftComing(c.db, t);
  return coming === null ? null : { summary: coming, url: '', ref: null };
}

/** What an initiative's title line counts its open tasks as, in the order it lists them. */
const COUNT_WORDS = ['running', 'queued', 'planned', 'ready', 'held', 'parked', 'converged', 'to merge', 'finished', 'no-go', 'unreadable'];

/**
 * The word an open task counts under. notStarted is notStartedLines' word:
 * queued and planned while it waits for another task, ready once it waits for
 * none, held while the developer holds it back; parked, converged, finished,
 * and no-go as its state says; and running for every other task that has
 * started, whoever has the turn, the developer included.
 */
function countWord(state: TaskState, notStarted: string | undefined): string {
  if (state === 'parked') return 'parked';
  if (notStarted) return notStarted;
  if (state === 'error') return 'unreadable';
  return COUNT_WORDS.includes(state) ? state : 'running';
}

function countsOf(tasks: TaskView[]): StreamView['counts'] {
  const words = tasks.map((t) => t.word);
  return COUNT_WORDS.map((w): [string, number] => [w, words.filter((x) => x === w).length]).filter(([, n]) => n > 0);
}

/** A task's view, without its place in the queue, which the whole queue decides. */
function taskView(c: Ctx, t: TaskRow, repoKey: string, items: AttentionView[], client: string | undefined, procs: () => Procs, waiting: WaitingTurn[], lineOf: (task: string) => LineStand | null): Omit<TaskView, 'queue'> {
  const parts = q.participantsOf(c.db, t.id);
  const questions = q.openQuestions(c.db, t.id);
  const pending = openHandoffs(c.db, t.id);
  const base = {
    id: t.id, initiative: t.initiative_id, title: t.title || t.branch, ownTitle: t.title, name: taskName(t), ownName: t.name, brief: startedReason(c.db, t.id) ? null : t.brief,
    repo: t.repo, repoKey, branch: t.branch, base: t.base,
    template: templateOf(t, parts), derivedFrom: t.derived_from, delegates: delegateLines(c.db, t.id),
    peek: `git -C ${t.repo} review-feedback --as ${OBSERVER} --branch ${t.branch} --all --peek`,
    pr: prOf(c, t),
    briefing: briefingView(c, t.id, null),
    stack: stackNote(c.db, t.id),
    advisor: advisorHold(c.db, t.id),
    parked: parkedView(c, t),
    merge: null as TaskView['merge'],
  };
  let snap: ReturnType<typeof taskSnapshot>;
  try {
    snap = taskSnapshot(c, t);
  } catch (e) {
    const error = `cannot read thread: ${(e as Error).message.split('\n')[0]}`;
    return {
      ...base, bridge: 0, stage: error, next: error, start: null, who: 'nobody', state: 'error', word: 'unreadable', error,
      sessions: parts.map((p) => sessionView(c, p, null, questions, pending, procs)), thread: [], docs: [],
    };
  }
  const mine = items.filter((i) => i.task === t.id);
  const waits = notStartedLines(c.db, t.id, snap.prediction, client);
  const held = waitingStage(c.db, t);
  const line = lineOf(t.id);
  const shown = {
    stage: waits?.stage ?? held ?? lineStage(line, stage(snap.rounds, snap.prediction, snap.solo)),
    merge: line && { text: line.text, kind: line.kind, place: line.place },
    start: waits?.start ?? null,
    state: base.parked && !ended(snap.prediction) ? 'parked' as const : taskState(snap.prediction, false, mine, !!held || waiting.some((w) => w.task === t.id)),
  };
  return {
    ...base, ...shown,
    word: line && shown.state === 'converged' ? 'to merge' : countWord(shown.state, waits?.word),
    briefing: briefingView(c, t.id, snap.converged?.round.n ?? null),
    bridge: snap.bridge,
    next: describePrediction(snap.prediction),
    who: whoNext(snap.prediction),
    sessions: snap.parts.map((p) => sessionView(c, p, snap.prediction, questions, pending, procs)),
    thread: threadRows(c, t, snap.rounds),
    docs: docsStatusLines(c.db, t, snap.rounds, snap.prediction.next === 'converged' ? snap.prediction.round.n : null).map((l) => {
      const m = /^\s*(Checked against|\S+)\s+(.*)$/.exec(l);
      return [m?.[1]?.toLowerCase() ?? '', m?.[2] ?? l.trim()] as [string, string];
    }),
    error: null,
  };
}

function parkedView(c: Ctx, t: TaskRow): TaskView['parked'] {
  const line = parkLine(c, t, clock);
  return line ? { line, notes: parkNotes(c.db, t).map(({ p, note }) => ({ who: p.agent_name, at: note.at, text: note.text })) } : null;
}

/** The task's briefing. round: the latest converged round, as briefing ask takes it; null for none, or a thread that cannot be read. */
function briefingView(c: Ctx, taskId: string, round: number | null): BriefingView | null {
  const b = latestBriefing(c.db, taskId);
  if (!b) return null;
  const qs = questionsOf(c.db, b.id);
  const advisor = b.advisor ? q.participant(c.db, b.advisor) : undefined;
  const look = taskLook(c.db, taskId);
  const offered = offeredBriefing(c.db, taskId)?.id === b.id;
  const text = b.status === 'written' && !b.deleted_at ? b.text : null;
  const left = text === null ? null : textOpen(c.db, b);
  const findings = findingsText(c.db, look);
  const unread = unreadBeside(c.db, taskId, [`B${b.id}`, look ? `K${look.id}` : '']);
  return {
    id: b.id, round: b.round, commit: b.commit_sha, status: b.status, line: briefingLine(c.db, b),
    text: text === null ? null : shownText(text, b.depth, taskId),
    left: left === null ? null : shownText(left, b.depth, taskId), stand: pointsStand(c.db, taskId, briefingsOf(c.db, unread)),
    questions: qs.length,
    bySection: bySectionOf(qs.map((a) => a.section)),
    written: b.written_at ? ago(b.written_at) : '', read: !!b.read_at, advisor: advisor?.agent_name ?? null,
    nothing: b.status === 'written' && saysNothing(b), offered,
    comment: offered && b.text && (publicText(textLeft(c.db, b)) !== b.text.trim() || left !== text) ? offeredText(c.db, b) : null, points: pointViews(c.db, taskId),
    look: look && findings ? { id: look.id, question: look.question_id, findings, read: !!look.read_at, second: !!look.second } : null,
    askable: round !== null && (b.round < round || ['failed', 'off', 'skipped'].includes(b.status)),
    unread,
    forDocs: b.status === 'written' && (b.docs_note || b.docs_none) ? forDocsLine(b) : null,
  };
}

/** Your questions to the advisor and its checks, for the items of the workspaces in view. */
function adviceView(c: Ctx, client: string | undefined): Board['advice'] {
  const consults: Record<string, ConsultView[]> = {};
  for (const x of all<ConsultRow>(c.db, 'SELECT * FROM advisor_consults WHERE deleted_at IS NULL ORDER BY id')) {
    if (client && x.client !== client) continue;
    const askedAuthor = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM advisor_questions WHERE consult_id = ?', x.id)!.n;
    (consults[x.item] ??= []).push({
      id: x.id, question: x.question ?? '', status: x.status, answer: x.answer, reason: x.reason, asked: ago(x.asked_at), answered: x.answered_at ? ago(x.answered_at) : '',
      advisor: x.advisor ? q.participant(c.db, x.advisor)?.agent_name ?? null : null, askedAuthor,
    });
  }
  const checks: Record<string, CheckView> = {};
  for (const k of all<CheckRow>(c.db, `SELECT k.* FROM advisor_checks k JOIN questions x ON x.id = k.question_id
    WHERE x.status = 'open' AND k.id = (SELECT MAX(id) FROM advisor_checks WHERE question_id = k.question_id AND purpose = 'edit')`)) {
    if (client && k.client !== client) continue;
    checks[`Q${k.question_id}`] = {
      id: k.id, status: k.status, reason: k.reason, findings: k.findings, items: k.findings ? parseFindings(k.findings).findings : [],
      version: k.version, decision: k.decision, passed: approvalPassed(c.db, k, one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ?', k.question_id)!), asked: ago(k.requested_at),
    };
  }
  return { consults, checks };
}

// ---------------------------------------------------------------- attention

/**
 * What the console does when the developer acts on an attention item: put a
 * Callboard command on the command line for a developer action it runs, or
 * show the shell command for anything it does not run (attaching, relaying,
 * accepting a derived task).
 */
export function consoleAct(i: AttentionItem, closed = false): ConsoleAct {
  const k = i.key.split(':');
  switch (i.kind) {
    case 'decision':
      return { command: `answer ${k[1]} `, run: null };
    case 'typed':
      return { command: `release ${k[1]}`, run: null };
    case 'message':
      return { command: `message deliver ${k[1]}`, run: null };
    // What the advisor said after your approval: its pane, while the task is on the board; a closed task's is read in the terminal.
    case 'advisor':
      return closed ? { command: null, run: i.action } : { command: `briefing ${i.task}`, run: null };
    case 'converged':
    case 'finished':
    case 'no-go':
      return { command: `ack ${i.task}`, run: null };
    case 'round-changed':
      return { command: `ack ${i.task}`, run: null };
    case 'parked':
      return i.key.startsWith('parking:') ? { command: `park ${i.task} --now`, run: null } : { command: `resume ${i.task}`, run: null };
    case 'session-ended':
      return { command: `resume ${i.task}`, run: null };
    case 'close-left':
    case 'merged':
      return { command: `close ${i.task}`, run: null };
    case 'hold-no-verdict':
      return { command: `verdict ${i.task} ${k[2]} `, run: null };
    case 'hold-round-cap':
      return { command: `cap ${i.task} `, run: null };
    case 'advisor-full': {
      // One busy session to free: named; several: you name it.
      const one = /^callboard advisor free ([\w.-]+)(;|$)/.exec(i.action);
      return { command: `advisor free ${one ? one[1] : ''}`, run: null };
    }
    case 'behavior-change':
    case 'skills':
      return { command: `verdict ${i.task} ${i.kind} `, run: null };
    default: {
      // A launch short of memory: start it now. One on the session limit: close what is done, the first command it offers.
      const now = i.kind.startsWith('waiting: ') ? /callboard (start \S+(?: --role \w+)? --force)/.exec(i.action)?.[1] ?? /callboard (close [^;]+)/.exec(i.action)?.[1] : undefined;
      return now ? { command: now, run: null } : { command: null, run: i.action };
    }
  }
}

function questionView(c: Ctx, i: AttentionItem): QuestionView | null {
  const m = i.kind === 'decision' ? /^decision:Q(\d+)$/.exec(i.key) : null;
  const qn = m ? one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ?', Number(m[1])) : undefined;
  if (!qn) return null;
  const doc = qn.kind === 'pr-body' ? q.documents(c.db, qn.id)[0] : undefined;
  // A delegate's question that names no task: no session of Callboard's asked it, so there is none to attach to.
  if (qn.task_id === null) {
    const agent = qn.raised_by ?? 'the delegate';
    return {
      id: qn.id, kind: qn.kind ?? 'plain', title: qn.title, text: qn.text, context: qn.context, asker: null, agent: qn.raised_by, outside: false, doc: null, pr: null, delegate: qn.raised_by,
      handoff: qn.raised_by ? handoffCommand(qn.raised_by, qn.client ?? '') : null,
      files: questionFiles(c.db, qn.id).map((f) => ({ source: f.source, path: f.path, text: f.text })),
      attach: { command: null, note: `${agent} is a delegate of workspace ${qn.client}, not a session Callboard launched, so there is nothing to attach to: answer here, or reply in ${agent}'s conversation and record your reply, so that a fresh session of it sees it (callboard answered Q${qn.id} --note "<what you replied>")` },
    };
  }
  const held = doc ? heldApproval(c.db, qn.id) : null;
  const asker = qn.raised_by ? q.participant(c.db, qn.raised_by) : undefined;
  return {
    id: qn.id, kind: qn.kind ?? 'plain', title: qn.title, text: qn.text, context: qn.context, asker: asker?.id ?? null, agent: asker?.agent_name ?? qn.raised_by, outside: !asker || asker.status === 'external',
    doc: doc ? { path: doc.path, source: doc.source, text: doc.text } : null, pr: questionPr(c.db, qn), written: doc ? [ageLine(c.db, q.task(c.db, qn.task_id)!, qn), held && `${held.text} To approve that text now: ${held.command}`].filter(Boolean).join(' ') || null : null, commit: doc ? qn.commit_sha : null, again: held && { body: held.body?.text ?? null, comment: held.comment, ready: held.ready }, advisor: doc ? advisorLine(c.db, qn.task_id, qn.id, 'console') : null, delegate: null, handoff: null, files: [],
    attach: attachOf(c, asker?.id ?? null, asker ? labelOf(c.db, q.task(c.db, asker.task_id)!, asker.role) : 'the asker'),
  };
}

/** How many of a delegate's notes on a task the delegated tab carries. */
const NOTES_SHOWN = 3;

/**
 * The participant an attention item is about: the one its producer named
 * (null when no session has taken the work up yet); else, for an item about
 * the task as a whole (converged, ready, a PR), the session that acts on it
 * next, its author or worker; undefined when the task has no session at all.
 */
export function itemParticipant(c: Ctx, i: AttentionItem): string | null | undefined {
  if (i.participant !== undefined) return i.participant;
  if (i.task === '-') return undefined;
  const parts = q.participantsOf(c.db, i.task);
  return (parts.find((p) => p.role === 'author') ?? parts.find((p) => p.role === 'worker') ?? parts[0])?.id;
}

/**
 * The attach line of the session an item is about: a question's asker, a
 * report's worker, else itemParticipant's; when there is none, why. null
 * only for an item of no task and no session.
 */
function itemAttach(c: Ctx, i: AttentionItem, question: QuestionView | null, report: ReportView | null, seen: Map<string, AttachView>): AttachView | null {
  if (question) return question.attach;
  if (report) return report.attach;
  const pid = itemParticipant(c, i);
  if (pid === null) return { command: null, note: 'No session has taken this up yet, so there is nothing to attach to' };
  if (pid === undefined) {
    return i.task === '-' ? null : { command: null, note: `${i.task} has no session yet, so there is nothing to attach to; to give it one: callboard plan ${i.task}, then callboard start ${i.task}` };
  }
  let a = seen.get(pid);
  if (!a) {
    const p = q.participant(c.db, pid);
    const t = p ? q.task(c.db, p.task_id) : undefined;
    a = attachOf(c, pid, p && t ? labelOf(c.db, t, p.role) : 'the session');
    seen.set(pid, a);
  }
  return a;
}

function attentionViews(c: Ctx, client: string | undefined, procs: () => Procs, idle: AttentionItem[]): AttentionView[] {
  const listed = attention(c, client);
  const held = listed.filter(isHeld);
  const seen = new Map<string, AttachView>();
  const taskClient = new Map<string, string | null>();
  const workspaceOf = (i: AttentionItem, digest: DigestView | null): string | null => {
    if (digest) return digest.client;
    if (i.task === '-') {
      const m = /^decision:Q(\d+)$/.exec(i.key);
      return (m ? one<{ client: string | null }>(c.db, 'SELECT client FROM questions WHERE id = ?', Number(m[1]))?.client : null) ?? client ?? null;
    }
    if (!taskClient.has(i.task)) taskClient.set(i.task, one<{ client: string }>(c.db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', i.task)?.client ?? null);
    return taskClient.get(i.task)!;
  };
  const view = (i: AttentionItem, idle: boolean): AttentionView => {
    const digest = i.kind === 'digest' ? digestView(c.db, Number(i.key.slice('digest:D'.length))) : null;
    const question = questionView(c, i);
    const report = itemReport(c, i);
    return {
      ...i, workspace: workspaceOf(i, digest), ago: i.at ? ago(i.at) : '', idle, section: i.section ?? attentionSection(i.kind), act: consoleAct(i, i.kind === 'advisor' && !!q.task(c.db, i.task)?.closed_at), steps: actionSteps(i.action), ref: itemRef(i), question, report,
      digest,
      attach: itemAttach(c, i, question, report, seen), delegatedLabel: yoursLabel(i),
      notes: isHeld(i) && i.task !== '-'
        ? notesOf(c.db, i.task).filter((n) => n.agent === i.delegated!.agent).slice(-NOTES_SHOWN).reverse().map((n) => ({ text: n.text, ago: ago(n.at) }))
        : [],
      takeRef: isHeld(i) ? takeRef(i, held) : null,
    };
  };
  return [...listed.map((i) => view(i, false)), ...idle.map((i) => view(i, true))];
}

function waitingViews(c: Ctx, waiting: WaitingTurn[]): WaitingView[] {
  return waiting.map((w) => {
    const ref = q.participant(c.db, w.participant)?.adapter_ref ?? null;
    return { ...w, ago: ago(w.since), section: 'waiting', attach: ref ? c.adapter.attachCommand(ref) : null, read: ref ? c.adapter.readCommand(ref) : null };
  });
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
  // Each participant's worktree resolved once, not once for every worktree listed.
  const partPaths = parts.map((p) => real(p.worktree));
  for (const w of worktreeEntries(root)) {
    const path = real(w.path);
    if (!path.startsWith(prefix) && !w.path.startsWith(`${dir}/`)) continue;
    // An open task's session first, then the most recent one.
    const owners = parts.filter((_, i) => partPaths[i] === path);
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
        v = worktreeVerdict(task, p, publishedOf(c.db, task));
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

/** How long a repository's pull request list is reused before gh is asked again. */
export const PR_TTL_MS = 60_000;

/** One section's cached gh searches, as the console keeps them. */
export interface PrEntry { at: number; rows: Record<string, unknown>[] | null; more: string[]; error: string | null; busy: boolean }

/**
 * Where pull requests are read from: the console's cache, and a way to ask
 * for a section to be fetched. On the console's main thread the fetch runs
 * gh; in its board worker (src/consoleworker.ts) the cache is a copy and the
 * fetch is a request the main thread carries out after the build.
 */
export interface PrSource {
  ghMissing: boolean;
  entry(remote: string, section: keyof RepoPrs): PrEntry | undefined;
  fetch(remote: string, repo: string, section: keyof RepoPrs): void;
}

const EMPTY_PRS: Record<keyof RepoPrs, string> = { yours: 'no open PRs of yours', review: 'no open PRs for you to review' };

function prSection(src: PrSource, remote: string, repo: string, section: keyof RepoPrs, tasks: { id: string; branch: string }[], leaveOut: Set<number>): PrSection {
  const e = src.entry(remote, section);
  if (!e || (!e.busy && nowMs() - e.at > PR_TTL_MS)) src.fetch(remote, repo, section);
  if (!e || (e.rows === null && e.error === null)) return { status: 'loading', note: 'asking gh', prs: [] };
  if (e.error) return { status: 'error', note: `gh pr list failed: ${e.error}`, prs: [] };
  const rows = e.rows!.filter((r) => !leaveOut.has(Number(r['number'])));
  const ago = `from gh ${Math.round((nowMs() - e.at) / 1000)}s ago`;
  return { status: 'ok', note: rows.length ? ago : `${EMPTY_PRS[section]} (${ago})`, prs: prViews(rows, tasks), ...(e.more.length ? { more: e.more } : {}) };
}

/**
 * A repository's pull requests, only yours and those you review, each
 * section cached by itself: on a busy repository everyone else's would bury
 * them, and the fetch would be spent on them.
 */
export function readPrs(src: PrSource, remote: string | null, tasks: { id: string; branch: string }[]): RepoPrs {
  if (!remote) return bothPrs({ status: 'unavailable', note: 'origin is missing or not a URL Callboard reads, so no pull requests to show', prs: [] });
  const repo = githubRepo(remote);
  if (!repo) return bothPrs({ status: 'unavailable', note: `${remote} is not a GitHub remote, so no pull requests to show`, prs: [] });
  if (src.ghMissing) return bothPrs({ status: 'unavailable', note: 'gh is not installed, so pull requests are not shown', prs: [] });
  const yours = prSection(src, remote, repo, 'yours', tasks, new Set());
  // The searches leave your own out; this keeps one there even if GitHub did not.
  const own = new Set(yours.status === 'ok' ? (src.entry(remote, 'yours')?.rows ?? []).map((r) => Number(r['number'])) : []);
  return { yours, review: prSection(src, remote, repo, 'review', tasks, own) };
}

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
        tasks: mine.map((t) => ({ id: t.id, initiative: t.initiative, title: t.title, name: t.name, branch: t.branch, state: t.state, next: t.next, template: t.template })),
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
      tasks: mine.map((t) => ({ id: t.id, initiative: t.initiative, title: t.title, name: t.name, branch: t.branch, state: t.state, next: t.next, template: t.template })),
      worktrees, sessions, primary: primaryView(path),
      prs: prs ? prs(remote, mine) : NO_PRS,
      defaultBranch: defaultBranch(path),
      quiet: !mine.length && !sessions.length,
    });
  }
  return out;
}

// ---------------------------------------------------------------- board

/** Everything the console shows, narrowed to one workspace when asked. */
export function buildBoard(c: Ctx, o: BoardOpts = {}): Board {
  // Every view in the build reads each thread at most once.
  return threadPass(() => build(c, o));
}

function build(c: Ctx, o: BoardOpts): Board {
  const inis = all<InitiativeRow>(c.db, "SELECT * FROM initiatives WHERE lifecycle = 'active' ORDER BY created_at")
    .filter((i) => !o.client || i.client === o.client);
  // One look at the sessions' process trees serves the whole board: the session lines and the agents view.
  const procs = lazyProcs(c);
  const quiet = quietTurns(c, o.client, procs);
  const items = attentionViews(c, o.client, procs, quiet.idle);
  const waiting = waitingViews(c, quiet.waiting);
  const openTasks = inis.flatMap((i) => q.tasksOf(c.db, i.id).filter((t) => !t.closed_at));
  // Repo keys need every repo's name first; tasks carry the key they open by.
  const lineOf = lineReader(c, o.client);
  const bare = openTasks.map((t) => taskView(c, t, '', items, o.client, procs, quiet.waiting, lineOf));
  const byId = new Map(bare.map((t) => [t.id, t]));
  const queues = new Map(inis.map((i) => {
    const iq = queueOf(c, i.id);
    // Each task's word says already whether it is ready, so git is not asked again.
    return [i.id, { iq, next: nextInQueue(c.db, iq, (id) => byId.get(id)!.word === 'ready') }];
  }));
  const draft = bare.map((t) => {
    const { iq, next } = queues.get(t.initiative)!;
    return { ...t, queue: standOf(c.db, iq, t.id, next, o.client) };
  });
  const repos = repoViews(c, inis, draft, o.client, o.prs);
  const tasks = draft.map((t) => ({ ...t, repoKey: repos.find((r) => r.path === t.repo)?.key ?? basename(t.repo) }));
  const sessions = tasks.flatMap((t) => t.sessions);
  const colors = workspaceColors(c.db);
  // Not in attention: ideas are a list to choose from, not something waiting on the developer.
  const ideas = ideaViews(c.db, { client: o.client, all: true }).map((i) => ({ ...i, brief: null, writer: inputForIdea(c.db, parseIdeaId(i.id) ?? 0) }));
  return {
    at: nowIso(),
    client: o.client ?? null,
    idleAfter: idleAfterMinutes(c.db),
    waitingAfter: waitingAfterMinutes(c.db),
    streams: inis.map((i) => {
      const all = q.tasksOf(c.db, i.id);
      const { iq, next } = queues.get(i.id)!;
      const groups = iq.groups.map((g) => [...g.tasks].reverse());
      const open = groups.flat();
      const ids = new Set(all.map((t) => t.id));
      const last = [i.created_at, ...all.flatMap((t) => [t.created_at, t.closed_at ?? ''])].reduce((a, b) => (b > a ? b : a), '');
      return {
        id: i.id, name: i.name, client: i.client, goal: i.goal, progress: i.progress, delivery: i.delivery === 1, scope: scopeOf(c.db, i.id),
        tasks: open, groups, queue: queueLine(c.db, iq, next), counts: countsOf(tasks.filter((t) => t.initiative === i.id)), closed: all.length - open.length, last, lastAgo: last ? ago(last) : '',
        quiet: !open.length && !items.some((x) => ids.has(x.task)),
      };
    }),
    tasks,
    attention: items,
    repos,
    counts: {
      decisions: items.filter((i) => i.kind === 'decision').length,
      attention: items.filter((i) => !i.idle && isYours(i)).length,
      // A delegated task's session waiting on its own work is the delegate's to follow: counted here, not as waiting.
      delegated: items.filter((i) => !isYours(i)).length + waiting.filter((w) => w.delegates.length).length,
      nearStale: items.filter((i) => isHeld(i) && i.delegated!.near).length,
      idle: items.filter((i) => i.idle).length,
      waiting: waiting.filter((w) => !w.delegates.length).length,
      typed: sessions.filter((s) => s.typed).length,
      live: sessions.filter((s) => s.status === 'running').length,
      // Proposed ideas: :ideas says how many there are, and how to accept or drop one.
      proposed: ideas.filter((i) => i.status === 'proposed').length,
    },
    delegatedSummary: delegatedSummary(items.filter((i) => !i.idle), waiting),
    waiting,
    standing: standingPanes(c.db, o.client),
    templates: listTemplates(c.db).map((x) => ({
      name: x.name, shape: shapeOf(x.template), roles: describeTemplate(x.template),
      labels: SHAPE_ROLES[shapeOf(x.template)].map((r) => roleLabel(x.template, r)), docs: !!x.template.docs,
    })),
    clients: all<{ name: string; claude_profile: string | null; codex_profile: string | null; fake_profile: string | null }>(c.db, 'SELECT * FROM clients ORDER BY name')
      .filter((x) => !o.client || x.name === o.client)
      .map((x) => ({
        name: x.name,
        color: colors.get(x.name)!,
        profiles: ([['claude', x.claude_profile], ['codex', x.codex_profile], ['fake', x.fake_profile]] as const)
          .filter(([, p]) => p).map(([harness, profile]) => ({ harness, profile: profile! })),
      })),
    agents: agentsView(c, { client: o.client, all: true }, procs),
    tests: testQueueView(c.db, { client: o.client ?? null, coarse: true }),
    ideas,
    writers: all<{ name: string }>(c.db, 'SELECT name FROM clients ORDER BY name').filter((x) => !o.client || x.name === o.client)
      .map((x) => writerView(c, x.name)).filter((w): w is NonNullable<typeof w> => !!w),
    schedules: schedulesOf(c.db, o.client).map((s) => scheduleView(c.db, s)),
    names: Object.fromEntries(all<TaskRow & { client: string }>(c.db, 'SELECT t.*, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id')
      .filter((t) => !o.client || t.client === o.client).map((t) => [t.id, taskName(t)])),
    advice: adviceView(c, o.client),
    health: (() => {
      const h = watcherHealth(c.db, viewOf(c.db, o.client).client);
      const stuck = stuckHolder(c.db);
      // A stuck holder of the tick lock stops the passes whether or not a watcher runs.
      const howLong = stuck && ago(new Date(stuck.stuckSince).toISOString()).replace(/ ago$/, '');
      const watcher = stuck ? `no pass runs: ${holderText(stuck)} ${stuck.what === null ? `holds the tick lock, and no pass has run for ${howLong}` : `has held the tick lock for ${howLong}`}; ${stuckAction(stuck)}`
        : h.stale && h.watcher ? watcherLine(h, viewOf(c.db, o.client))
        : h.stale ? `watcher stopped ${h.lastPass ? ago(h.lastPass) : '(never ran)'}: ${watchCommand(h)}` : null;
      return { resources: resourceSummary(c, o.client), watcher };
    })(),
  };
}
