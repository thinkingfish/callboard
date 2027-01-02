// Typed row access over the SQLite store.
import type { StartedSession } from './adapters/types.ts';
import type { DB } from './db.ts';
import type { CarryKind, ReportOutcome, SentRequest, SubmissionRef } from './core/predict.ts';

export interface WorkspaceRow {
  name: string;
  claude_profile: string | null;
  codex_profile: string | null;
  fake_profile: string | null;
  /** The console's color picked for it (src/colors.ts). */
  color: string | null;
}

export interface InitiativeRow {
  id: string;
  name: string;
  client: string;
  goal: string;
  progress: string;
  progress_at: string | null;
  lifecycle: string;
  delivery: number;
  created_at: string;
}

export interface TaskRow {
  id: string;
  initiative_id: string;
  repo: string;
  branch: string;
  base: string;
  title: string;
  /** The few words shown beside the ID, as set (task add --name, task name); '' for none. taskName gives what is shown. */
  name: string;
  origin: string;
  brief: string;
  cap: number | null;
  derived_from: string | null;
  created_at: string;
  closed_at: string | null;
  outcome: 'converged' | 'finished' | 'no-go' | 'abandoned' | null;
  close_reason: string | null;
  close_started_at: string | null;
  close_progress_at: string | null;
  close_finished_at: string | null;
  template: string | null;
  idea: number | null;
  /** When the developer held it back (task add --hold, task hold); null when it is not held. */
  held_at: string | null;
  /** Its place in its initiative's queue; null when nothing there has moved since it was added. */
  queue_place: number | null;
  /** Its PR's place in the merge line, null when nothing there has moved since it joined; and who last moved it: 'developer' or a delegate. */
  merge_place: number | null;
  merge_place_by: string | null;
  /** callboard park: notes asked for at; the sessions ended at (parked_at), by park or because they were lost; resumed at. */
  park_requested_at: string | null;
  parked_at: string | null;
  parked_how: 'park' | 'lost' | null;
  park_reason: string | null;
  park_by: string | null;
  resumed_at: string | null;
  /** The skills and plugins its sessions start with turned off, as JSON lists (parseSwitches in src/core/switches.ts). */
  skills_off: string;
  plugins_off: string;
}

export interface DerivationRow {
  id: number;
  at: string;
  source_task: string;
  by_participant: string | null;
  repo: string;
  remote: string | null;
  branch: string;
  base: string;
  title: string;
  note: string;
  inputs_json: string;
  status: 'proposed' | 'started' | 'rejected';
  reason: string | null;
  task_id: string | null;
  resolved_at: string | null;
}

export interface ParticipantRow {
  id: string;
  task_id: string;
  /** advisor: the workspace's standing advisor (src/advisor.ts); writer: its standing docs writer (src/writer.ts); each in a task of its own. */
  role: 'author' | 'reviewer' | 'worker' | 'advisor' | 'writer';
  harness: 'claude' | 'codex' | 'fake' | 'agy';
  model: string;
  permission_mode: string;
  worktree: string;
  agent_name: string;
  profile: string;
  context_json: string;
  status: string;
  adapter: string;
  adapter_ref: string | null;
  adapter_tag: string | null;
  harness_session: string | null;
  verified: number;
  state: string;
  state_at: string | null;
  last_seen_at: string | null;
  typed_at: string | null;
  typed_hook: string | null;
  released_at: string | null;
  dev_released_at: string | null;
  hold_since: string | null;
  worktree_created: number | null;
  background_live_at: string | null;
}

export interface LaunchRow {
  id: number;
  participant_id: string;
  status: string;
  adapter_ref: string;
  harness_session: string | null;
  cause: string | null;
  prefs: string | null;
  temp_dir: string | null;
  requested_by: 'developer' | 'delegate' | 'callboard' | null;
  requested_agent: string | null;
  /** The process asking for its session (launcherRuns, src/launch.ts); it says something only while the launch is requested. */
  launcher: string | null;
  requested_at: string;
  started_at: string | null;
  resolved_at: string | null;
  /** Where the adapter found its session (SessionInfo.place), opaque to the rest; null until it has. */
  place: string | null;
  /** How many starts in a row failed before it, each followed by Callboard itself. */
  start_failures: number;
}

/**
 * Who asked for a launch: the developer, a delegate under its ready
 * delegation, or Callboard itself (a derived task it starts by itself).
 */
export type Requester = { by: 'developer' } | { by: 'delegate'; agent: string } | { by: 'callboard' };

/** The requester a launch or a waiting launch recorded; null for one launched before Callboard recorded it. */
export function requesterOf(r: { requested_by: string | null; requested_agent: string | null }): Requester | null {
  if (r.requested_by === 'delegate' && r.requested_agent) return { by: 'delegate', agent: r.requested_agent };
  if (r.requested_by === 'developer' || r.requested_by === 'callboard') return { by: r.requested_by };
  return null;
}

/** "the developer", "claude-lead under delegation (ready)", or "Callboard (a derived task, or a briefing)". */
export function requesterText(r: Requester): string {
  return r.by === 'developer' ? 'the developer' : r.by === 'delegate' ? `${r.agent} under delegation (ready)` : 'Callboard (a derived task, or a briefing)';
}

export interface WaitRow {
  participant_id: string;
  since: string;
  via: string;
  reason: string;
  checked_at: string;
  requested_by: 'developer' | 'delegate' | 'callboard' | null;
  requested_agent: string | null;
  /** Since when a shortage has held it; null while none does. */
  short_since: string | null;
  /** When the pause after a failed start is over (src/startagain.ts); null for any other wait. */
  not_before: string | null;
  /** How many starts in a row failed before it. */
  failures: number;
}

export interface FindingRow {
  key: string;
  kind: 'session' | 'temp' | 'tests';
  subject: string;
  size: number | null;
  detail: string;
  /** The workspace it belongs to, when Callboard knows (a session temp directory it recorded); null otherwise. */
  client: string | null;
  found_at: string;
}

export interface HandoffRow {
  id: number;
  task_id: string;
  trigger_key: string;
  kind: string;
  to_participant: string;
  branch: string;
  round: number | null;
  base_round: number;
  commit_sha: string | null;
  round_hash: string | null;
  prompt: string;
  status: string;
  hold_reason: string | null;
  prefs: string | null;
  launch_id: number | null;
  created_at: string;
  sending_at: string | null;
  sent_at: string | null;
  read_at: string | null;
  acted_at: string | null;
  /** When Callboard first had evidence the recipient received it, and that evidence. */
  received_at: string | null;
  receipt: string | null;
}

/**
 * The task of a question that must have one: a pr-body or no-pr question,
 * which only a task's session or Callboard raises. A question a delegate
 * asked without a task never reaches these paths; if one does, it fails here.
 */
export function questionTask(qn: Pick<QuestionRow, 'id' | 'task_id'>): string {
  if (qn.task_id === null) throw new Error(`Q${qn.id} names no task: a delegate asked it in its workspace`);
  return qn.task_id;
}

/**
 * Where a PR text's question stands with the advisor. While it waits:
 * advisor (the first read), author (their answers, or what they said fixes a
 * point), check (the second read). Once it does not: none (nothing to wait
 * for), read (the read ended with no point), late (the read did not end in
 * time), answered (every point kept), checked and unchecked (the fixes),
 * gone (nobody to answer), skipped (the developer called the wait off).
 */
export type Advice = 'advisor' | 'author' | 'check' | 'none' | 'read' | 'late' | 'answered' | 'checked' | 'unchecked' | 'gone' | 'skipped';

export interface QuestionRow {
  id: number;
  /** null for a question a delegate asked without a task (callboard ask --as A): client names its workspace. */
  task_id: string | null;
  /** The workspace of a question that names no task; null for a task's. */
  client: string | null;
  raised_by: string | null;
  /** The question alone, when it was asked with a context; one asked without may carry its context in it. */
  text: string;
  /** What the question rests on, as the asker gave it apart (callboard ask --context); null when it gave none. */
  context: string | null;
  status: string;
  answer: string | null;
  answered_via: string | null;
  created_at: string;
  answered_at: string | null;
  /** null for a plain question; pr-body when it carries a PR body to approve. */
  kind: string | null;
  /** For a pr-body question, the task's converged commit when it was asked; null for one asked before Callboard recorded it. */
  commit_sha: string | null;
  /** For a pr-body question, the commit its text was written for: the one converged, or under review, when it was asked. Null for one asked before it was recorded. */
  text_commit: string | null;
  /** For a pr-body question, the PR's title as the asker gave it. */
  title: string | null;
  /** For an approved pr-body question, the document version the developer approved. */
  approved_doc: number | null;
  /** For an approved pr-body question, whether the approval asked for the PR to be ready (1) or a draft (0); null leaves it as it is. */
  pr_ready: number | null;
  pr_ready_at: string | null;
  /** For an approved pr-body question, the briefing the approval named, which Callboard posts on the PR; null when it named none. */
  briefing_id: number | null;
  /** What the developer wrote with an approval through --approve; null when it came without, or before this was kept. */
  approval_note: string | null;
  /** The document version an approval was for that a newer revision overtook before it took effect (lapseApprovals); approved_doc is null then. */
  lapsed_doc: number | null;
  /** The question whose approval lapsed so, which this one asks again. */
  again_for: number | null;
  /** Where a pr-body question stands with the advisor (src/points.ts); null for one asked before questions waited for it. */
  advice: Advice | null;
  /** Since when it waits for the advisor or for a check of the author's fixes; and when its batch of points closed. */
  advice_from: string | null;
  advice_closed: string | null;
  /** The briefing its approval may name, and that briefing's comment as it was first shown there: what goes on the PR. */
  offer_briefing: number | null;
  offer_text: string | null;
  /** A no-pr decision's converged review round. */
  round: number | null;
}

export interface DocumentRow {
  id: number;
  question_id: number;
  version: number;
  by: 'agent' | 'developer';
  source: string | null;
  path: string;
  text: string;
  created_at: string;
}

export interface SubmissionRow {
  id: number;
  task_id: string;
  revision: string;
  commit_sha: string;
  inputs_json: string;
  note: string;
  rounds_before: number;
  by_participant: string | null;
  created_at: string;
  warning: string | null;
  rebase_of: string | null;
  /** 1 when the author submitted it as a plan (submit --plan). */
  plan: number;
  /** Set when Callboard's own check accepted the commit (src/carry.ts): its kind, the converged round it carries over, and its parent. */
  carry: CarryKind | null;
  carry_round: number | null;
  carry_from: string | null;
  /** What that check saw: the files, or why it refused. */
  carry_note: string | null;
}

export interface ReportRow {
  id: number;
  task_id: string;
  by_participant: string;
  text: string;
  at: string;
  acked_at: string | null;
  acked_via: string | null;
  superseded_at: string | null;
  outcome: ReportOutcome;
}

export interface PrRow {
  task_id: string;
  url: string;
  repo: string;
  number: number;
  recorded_at: string;
  recorded_by: string | null;
  state: string | null;
  state_at: string | null;
  merged_at: string | null;
  merge_commit: string | null;
  head_oid: string | null;
  /** The commit at the tip of the PR's base branch on GitHub when last polled (not gh's baseRefOid, which GitHub does not move); null until a poll reads it, and for a closed PR. */
  base_oid: string | null;
  /** owner/name of the repository the PR's head branch is in, and that branch, as gh last reported them; null until then. */
  head_repo: string | null;
  head_ref: string | null;
  /** The branch the PR merges into, as gh last reported it (baseRefName); null until then. */
  base_ref: string | null;
  mergeable: string | null;
  checks: string | null;
  failing_json: string | null;
  /** [{name, result}] of the checks on head_oid that were cancelled, need action, or ended otherwise without a success. */
  unsettled_json: string | null;
  /** 1 while a check on head_oid that is no job of the CI check runs; null until a poll says. */
  others_pending: number | null;
  /** [CiJob] of head_oid: its Actions jobs, and what each CI check job said it checked (src/core/ci.ts). */
  ci_json: string | null;
  /** CiPass: the last run of the CI check that passed in full on any head of the PR. */
  ci_passed_json: string | null;
  review_decision: string | null;
  review_at: string | null;
  seen_at: string | null;
  fingerprint: string | null;
  pushed_oid: string | null;
  /** When the last poll that was answered began: its data is as old as that, however late the answers came. */
  polled_at: string | null;
  /** When the poll now under way began; null between polls. */
  poll_started_at: string | null;
  due_at: string | null;
  failures: number;
  error: string | null;
  error_at: string | null;
  /** The title and body as the watcher last read them; null before they were read. */
  title: string | null;
  body: string | null;
  /** 1 while the PR is a draft on GitHub, as last polled, or as Callboard opened or marked it since. */
  draft: number;
  /** The approved PR-body question whose body Callboard last set on the PR. */
  body_question: number | null;
  /** Why the repository keeps the base's history linear, as read when the PR began to conflict (linearHistory): its author rebases. Null: the author merges the base in. */
  linear_history: string | null;
}

export interface PublishRow {
  id: number;
  task_id: string;
  step: 'push' | 'draft' | 'open' | 'body' | 'ready' | 'retarget';
  commit_sha: string | null;
  question_id: number | null;
  status: 'done' | 'failed';
  error: string | null;
  command: string | null;
  at: string;
  retry_at: string | null;
  /** A failed open's or edit's: what it read on GitHub before it wrote (WriteRead), for a retry to compare with. */
  before_json: string | null;
  /** A push's: the repository (owner/name) and branch it went to, and 1 when git said that it moved the branch there. */
  repo: string | null;
  ref: string | null;
  confirmed: number;
  /** A failed push's: the commit on GitHub the developer lets Callboard replace. */
  over_sha: string | null;
}

export interface PrivateCheckRow {
  task_id: string;
  commit_sha: string;
  names_key: string;
  remote: string | null;
  visibility: string;
  why: string | null;
  hits_json: string;
  checked_at: string;
  dismissed_at: string | null;
  /** The commit it read from; '' for every commit, null for a check from before this was kept. */
  read_from: string | null;
}

export interface PredictionRow {
  id: number;
  task_id: string;
  at: string;
  rounds: number;
  next: string;
  agent: string | null;
  profile: string | null;
  reason: string;
  key: string;
  mark: string | null;
  mark_reason: string | null;
  mark_note: string | null;
  marked_at: string | null;
  /** The initiative's delivery when it was recorded: 0 = shadow, 1 = on. */
  delivery: number | null;
}

export function all<T>(db: DB, sql: string, ...params: (string | number | null)[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

/** The sessions Callboard started and has not seen end, each where its adapter found it: for the adapter, which looks there before it says one has gone. */
export function sessionsStarted(db: DB): StartedSession[] {
  return all<StartedSession>(db, `SELECT l.adapter_ref AS ref, l.place FROM launches l JOIN participants p ON p.id = l.participant_id
    WHERE l.place IS NOT NULL AND l.status IN ('requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous') AND p.status NOT IN ('offline', 'ended')`);
}

export function one<T>(db: DB, sql: string, ...params: (string | number | null)[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function run(db: DB, sql: string, ...params: (string | number | null)[]): { changes: number; lastId: number } {
  const r = db.prepare(sql).run(...params);
  return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
}

export const q = {
  initiative: (db: DB, id: string) => one<InitiativeRow>(db, 'SELECT * FROM initiatives WHERE id = ?', id),
  task: (db: DB, id: string) => one<TaskRow>(db, 'SELECT * FROM tasks WHERE id = ?', id),
  participant: (db: DB, id: string) => one<ParticipantRow>(db, 'SELECT * FROM participants WHERE id = ?', id),
  participantsOf: (db: DB, taskId: string) =>
    all<ParticipantRow>(db, "SELECT * FROM participants WHERE task_id = ? ORDER BY CASE role WHEN 'author' THEN 0 WHEN 'reviewer' THEN 1 ELSE 2 END", taskId),
  tasksOf: (db: DB, initiativeId: string) => all<TaskRow>(db, 'SELECT * FROM tasks WHERE initiative_id = ? ORDER BY created_at, id', initiativeId),
  latestLaunch: (db: DB, participantId: string) =>
    one<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? ORDER BY id DESC LIMIT 1', participantId),
  client: (db: DB, name: string) => one<WorkspaceRow>(db, 'SELECT * FROM clients WHERE name = ?', name),
  openQuestions: (db: DB, taskId: string) =>
    all<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND status = 'open' ORDER BY id", taskId),
  /** A question's document versions, oldest first; version 1 is the asker's. */
  documents: (db: DB, questionId: number) =>
    all<DocumentRow>(db, 'SELECT * FROM documents WHERE question_id = ? ORDER BY version', questionId),
  latestSubmission: (db: DB, taskId: string) =>
    one<SubmissionRow>(db, 'SELECT * FROM submissions WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId),
  /** The review requests the task's reviewer was sent, oldest first. */
  sentRequests: (db: DB, taskId: string) =>
    all<SentRequest>(db, `SELECT h.trigger_key AS "trigger", h.commit_sha AS "commit", COALESCE(h.sending_at, h.sent_at, h.created_at) AS at
      FROM handoffs h JOIN participants p ON p.id = h.to_participant
      WHERE h.task_id = ? AND p.role = 'reviewer' AND h.kind IN ('first-review', 're-review', 'catch-up') AND h.status IN ('sending', 'sent', 'uncertain') ORDER BY h.id`, taskId),
  /** The text of each review request the task's reviewer was sent, before a time (ISO) where one is given. */
  sentPrompts: (db: DB, taskId: string, before?: string) =>
    all<{ prompt: string }>(db, `SELECT h.prompt FROM handoffs h JOIN participants p ON p.id = h.to_participant
      WHERE h.task_id = ? AND p.role = 'reviewer' AND h.kind IN ('first-review', 're-review', 'catch-up') AND h.status IN ('sending', 'sent', 'uncertain')
        AND COALESCE(h.sending_at, h.sent_at, h.created_at) < ? ORDER BY h.id`, taskId, before ?? '9999').map((h) => h.prompt),
  /** The worker's latest report that no reopen has superseded: a solo task is finished while there is one. */
  currentReport: (db: DB, taskId: string) =>
    one<ReportRow>(db, 'SELECT * FROM reports WHERE task_id = ? AND superseded_at IS NULL ORDER BY id DESC LIMIT 1', taskId),
  report: (db: DB, id: number) => one<ReportRow>(db, 'SELECT * FROM reports WHERE id = ?', id),
  pr: (db: DB, taskId: string) => one<PrRow>(db, 'SELECT * FROM prs WHERE task_id = ?', taskId),
  lastPrediction: (db: DB, taskId: string) =>
    one<PredictionRow>(db, 'SELECT * FROM predictions WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId),
};

/** A task's submissions as the prediction reads them, oldest first. */
export function submissionRefs(db: DB, taskId: string): SubmissionRef[] {
  return all<SubmissionRow>(db, 'SELECT * FROM submissions WHERE task_id = ? ORDER BY id', taskId).map((x) => ({
    id: x.id, revision: x.revision, commit: x.commit_sha, roundsBefore: x.rounds_before, plan: x.plan === 1,
    ...(x.carry && x.carry_round !== null && x.carry_from ? { carry: { kind: x.carry, round: x.carry_round, from: x.carry_from } } : {}),
  }));
}

/** A task's review rounds with the verdicts the developer gave (callboard verdict) put on the reviewer rounds that carry none: what every reading of a verdict takes. */
export function withVerdicts<R extends { n: number; role: string; verdict: string | null }>(db: DB, taskId: string, rounds: R[]): R[] {
  for (const o of all<{ n: number; verdict: string }>(db, 'SELECT n, verdict FROM verdict_overrides WHERE task_id = ?', taskId)) {
    const r = rounds.find((x) => x.n === o.n);
    if (r && r.verdict === null && r.role === 'reviewer') r.verdict = o.verdict as R['verdict'];
  }
  return rounds;
}
