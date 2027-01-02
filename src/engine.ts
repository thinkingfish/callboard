// One reconciliation pass: ingest signals and hook events, reconcile launches
// and interrupted deliveries, read every task's thread, predict whose turn it
// is, and (only for initiatives with delivery on) deliver handoffs.
import { pauseStart } from './startagain.ts';
import { advisorAtLimit, noteStarted } from './advisordown.ts';
import { goOnPass, goOnStands } from './turnerrors.ts';
import { execFileSync } from './spawn.ts';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { inside } from './paths.ts';
import { type DB, getSetting, logEvent, now, setSetting, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { copiesPass } from './copies.ts';
import { readSpool, removeSpool } from './spool.ts';
import {
  type ParticipantRow, type TaskRow, type HandoffRow, type LaunchRow, type QuestionRow, type PrRow,
  all, one, q, run, submissionRefs, withVerdicts,
} from './store.ts';
import { bridgeVersion, lastRoundNumber, readPosition, readThread, threadPass, threadSignature, threadSlug, type Round } from './core/thread.ts';
import { isNotStarted, isReportOutcome, isTurn, lateNotes, planVerdicts, predict, REPORT_OUTCOMES, predictionKey, settleCarries, signatureProblem, tipOf, findingRounds, type Assigned, type Convergence, type Prediction, type SubmissionRef, type Turn } from './core/predict.ts';
import * as P from './core/prompts.ts';
import { prefsUpdate, renderPrefs } from './core/prefs.ts';
import { ciDecides, draftAtConvergence, prefsForTask, roundCapFor, type RoundCap } from './prefs.ts';
import { agyStartupError, agyTranscript, agyTurns, carriesMarker, codexThread, combineJudgements, confirmStartup, extractNonces, findAgyTranscript, findCodexRollout, judgePrompts, judgeThread, peerRecords, rolloutSource, takenAt, type RolloutSource, unjudgedFrom, type HarnessName, type HookEvidence, type Judgement, type PeerRecord, type ThreadCursor, type ThreadMessage } from './adapters/harness.ts';
import { NOT_ANSWERING, TOO_NARROW, TmuxTimeout, type TmuxAdapter, unlessStuck } from './adapters/tmux.ts';
import { crashPoint } from './faults.ts';
import { proposeDerivation } from './derive.ts';
import { fetchBase, launcherRuns, startWaiting } from './launch.ts';
import { baseTip, commitAt, tryMerge } from './conflicts.ts';
import type { Clash } from './core/conflicts.ts';
import { recordPass, recordTmux, releaseScratch, sweep, trackMemory } from './gate.ts';
import { ageWords, outdated, storeVersion, type TextAge, textAge } from './documents.ts';
import { askAsDelegate } from './standing.ts';
import { claimOf, endClaims, releaseCommand } from './delegate.ts';
import { IDEA_NOTE_LIMIT, proposeIdea } from './ideas.ts';
import { DOC_LIMIT, QUESTION_KINDS, closesWithNoPr, isQuestionKind } from './core/document.ts';
import { latestConverged } from './core/codediff.ts';
import { checkScope, docsBlocks, docsCtx, openChecks, recordChecked, recordObservedSkill, templateOfTask } from './docs.ts';
import { docsReturnText } from './core/docs.ts';
import { blocks, checkCommit, githubHead, githubSlug, hitsOf, rewriteFrom, Unscanned } from './privacy.ts';
import { atBottom, baseOf, belowBranch, cutOf, measuredFrom, measuredRef, mergedAway, moveOf, noteInBase, noteStacks, owedRebase, restand, scopedFrom, settleMove, stackRange } from './stackwork.ts';
import { placesOf, redact } from './core/privacy.ts';
import { dropOthersDrafts, linearHistory, othersDraft, parsePrUrl, samePr, unapproved, watchPrs } from './prwatch.ts';
import { hasCommits, isAncestor, journalState, keepsJournal, prBodyPath, rangeDiff } from './followup.ts';
import { remoteOf } from './derive.ts';
import { checkCarry, type Offered } from './carry.ts';
import { readNotes } from './core/carry.ts';
import { everPushed, lapsedApprovals, logOnce, mayDraft, newerRevision, publishPass, settlePublishes, unreadHeld, type PublishInput } from './publishing/publish.ts';
import { pausedRead } from './outage.ts';
import { postBriefings, settlePosts } from './publishing/briefingpost.ts';
import { GithubPending, githubBudget, githubStep, writeOf, letPending } from './github.ts';
import { readVisibilities } from './policy.ts';
import { recordFolders } from './repository.ts';
import { progress } from './ticklock.ts';
import { settleDigests } from './digest.ts';
import { checkCommandAt, taskCheckCommand } from './check.ts';
import { standingWords } from './core/check.ts';
import { noteTrouble } from './stacktrouble.ts';
import { needView, quickAfter, scopeDeclAt, standingWith } from './scope.ts';
import { ciHold, ciPassFor, delivers, failedChecks, noteCiTasks } from './cigate.ts';
import { watchRuns } from './cirun.ts';
import { retestPass } from './retest.ts';
import { collectUsage, sessionFiles } from './agents.ts';
import { sessionLogsStep } from './sessionlogs.ts';
import { trackBackground } from './background.ts';
import { ingestWriterClose, ingestWriterMemory, ingestWriterTask, launchOf, noteWriterQuestion, writers } from './writer.ts';
import { DEFERRED, PARK_NOTE, deferring, parkPass } from './park.ts';
import { ingestMessage, messageTarget, sendMessageHandoffs, settleMessages } from './message.ts';
import { wordOf, conflictWith, dismissedUpTo, laneKey, originOf, REACHABLE, recordRejection, sessionLaneKey, signalDone, SignalRefused, signalWaits, workspaceOfTask } from './rejected.ts';
import { finishRename, RENAME_ACTION, renameLeftText, workspacesByLaneDir } from './renamemoves.ts';
import { runOfTask, scheduledCtx, schedulePass } from './schedule.ts';
import { closeAnswered, closeMerged, exitTyped, finishLeftCloses } from './close.ts';
import { adviceOpens, adviceTakenBack, adviceWait, heldByAdvice, ingestSettle, inheritAdvice, offer, unsentFindings } from './points.ts';
import {
  ADVISOR_KINDS, advise, briefingDue, briefingOf, ensureAdvisorHandoffs, ingestAdvisorAnswer, ingestAdvisorAsk, ingestBriefing, ingestBriefingDocs, ingestChecked, ingestDecline, ingestMemory, ingestPropose, ingestReply, ingestStack, approvalUnderWay,
} from './advisor.ts';

export interface Ctx {
  db: DB;
  adapter: TmuxAdapter;
  out: (line: string) => void;
  /** In a pass: whether tmux has stopped answering in it, after which it types nothing, though tmux may answer again. */
  stuck?: () => boolean;
  /** A command a session Callboard launched runs: its views leave out what a session may not learn (rejectionsToSee). */
  session?: boolean;
}

const sec = (iso: string | null) => (iso ? (nowMs() - Date.parse(iso)) / 1000 : Infinity);

export function launchTimeout(db: DB): number {
  return Number(getSetting(db, 'launch_timeout_s', '60'));
}

/**
 * How long a sent handoff may go without evidence that it arrived before the
 * developer is told. It decides only when to tell: evidence that comes
 * later still counts, and clears what was said.
 */
export function receiptTimeout(db: DB): number {
  return Number(getSetting(db, 'receipt_timeout_s', '60'));
}

// ---------------------------------------------------------------- spool

export function ingestSpool(c: Ctx): void {
  const lanes = workspacesByLaneDir(c.db);
  // The sessions one of whose signals waits for GitHub: their later ones wait behind it.
  const behind = new Set<string>();
  for (const { name, data, lane } of readSpool()) {
    const from = lane === undefined ? undefined : lanes.get(lane) ?? null;
    const kind = wordOf(data, 'kind');
    const session = sessionOf(kind, data);
    try {
      if (lane !== undefined) ownWorkspaceOnly(c, lanes.get(lane), lane, kind, data);
      if (OWN_TASK_SIGNALS.includes(kind)) ownTaskOnly(c, kind, data);
      if (session && behind.has(session)) continue;
      ingestSignal(c, name, kind, data, lane === undefined ? undefined : lanes.get(lane), lane !== undefined);
    } catch (e) {
      const late = e instanceof GithubPending ? signalWaits(c.db, name, data, originOf(c.db, data, from), e.message) : null;
      if (e instanceof GithubPending && !late) {
        if (session) behind.add(session);
        continue;
      }
      reject(c, name, late ?? (e as Error), data, from);
    }
    signalDone(c.db, name);
    removeSpool(name);
  }
}

/**
 * Who a signal is from, for the order of one session's: null for what asks
 * for nothing. A hook reports the session's own state, which every view and
 * delivery needs as it is, so it is taken in at once.
 */
function sessionOf(kind: string, d: Record<string, unknown>): string | null {
  if (kind === 'hook' || kind === 'notify-failed') return null;
  const [participant, launch, as] = ['participant', 'launch', 'as'].map((k) => wordOf(d, k));
  return participant || (launch ? `L${launch}` : as ? `${as} on ${wordOf(d, 'task')}` : null);
}

/**
 * Does what one signal says. It may throw GithubPending, and then runs again
 * in a later pass: a kind that reads from GitHub or origin does so before it
 * writes anything, in one step (ingestWriterTask), or catches that itself
 * (ingestSubmit; a launch waits for its fetch by itself, launchParticipant).
 * client: the workspace whose lane sent it, if one did (laned).
 */
function ingestSignal(c: Ctx, name: string, kind: string, data: Record<string, unknown>, client: string | undefined, laned: boolean): void {
  if (kind === 'refused') ingestRefused(c, data);
  else if (kind === 'hook') ingestHook(c, name, data);
  else if (kind === 'submit') ingestSubmit(c, name, data);
  else if (kind === 'ask') ingestAsk(c, name, data);
  else if (kind === 'ask-withdraw') ingestWithdraw(c, data);
  else if (kind === 'message') ingestMessageSignal(c, name, data);
  else if (kind === 'derive') ingestDerive(c, data, client);
  else if (kind === 'done') ingestDone(c, data);
  else if (kind === 'handoff-note') ingestNote(c, data);
  else if (kind === 'pr') ingestPr(c, data);
  else if (kind === 'idea') ingestIdea(c, data);
  else if (kind === 'notify-failed' && !laned) ingestNotifyFailed(c, data);
  else if (kind === 'advisor-ask') ingestAdvisorAsk(c, data);
  else if (kind === 'advisor-answer') ingestAdvisorAnswer(c, data);
  else if (kind === 'advisor-settle') ingestSettle(c, data);
  else if (kind === 'briefing') ingestBriefing(c, data);
  else if (kind === 'briefing-docs') ingestBriefingDocs(c, data);
  else if (kind === 'advisor-memory') ingestMemory(c, data, name);
  else if (kind === 'advisor-propose') ingestPropose(c, data, name);
  else if (kind === 'advisor-decline') ingestDecline(c, data, name);
  else if (kind === 'advisor-reply') ingestReply(c, data);
  else if (kind === 'advisor-checked') ingestChecked(c, data);
  else if (kind === 'stack-overview') ingestStack(c, data);
  else if (kind === 'writer-task') ingestWriterTask(c, data);
  else if (kind === 'writer-close') ingestWriterClose(c, data);
  else if (kind === 'writer-memory') ingestWriterMemory(c, data);
  else throw new Error(`unknown signal kind "${kind}"`);
}

/** A push that failed, from its background runner, which could not record it itself (src/notify.ts). */
function ingestNotifyFailed(c: Ctx, d: Record<string, unknown>): void {
  const task = typeof d['task'] === 'string' && q.task(c.db, d['task']) ? d['task'] : null;
  const exit = d['exit'] === undefined ? '' : ` (exit status ${String(d['exit'])}), so whether the push arrived is not known`;
  const unrecorded = d['unrecorded'] === undefined ? '' : `; the runner could not record it then: ${String(d['unrecorded'])}`;
  logEvent(c.db, 'notify-failed', `${String(d['key'] ?? '')}: ${String(d['why'] ?? '')}${exit} (at ${String(d['at'] ?? '?')}${unrecorded})`, { task });
}

/** Signals that name a task: a session sends them only for its own. */
const OWN_TASK_SIGNALS = ['submit', 'ask', 'ask-withdraw', 'done', 'derive', 'idea', 'advisor-answer', 'advisor-settle', 'handoff-note', 'message', 'pr'];

/**
 * The second check of a session's lane (the CLI makes the first): a signal
 * from a session names that session's own task. Throws, so the signal is
 * rejected, when it names another.
 */
function ownTaskOnly(c: Ctx, kind: string, d: Record<string, unknown>): void {
  const pid = d['participant'];
  const p = typeof pid === 'string' && pid ? q.participant(c.db, pid) : undefined;
  // An unknown participant is the kind's own check to report.
  if (p && p.task_id !== String(d['task'] ?? '')) {
    const named = String(d['task'] ?? '');
    const why = notOwnTask(kind, named, p);
    // The sender named that task itself: said back to it, it tells nothing.
    throw new SignalRefused(why, why);
  }
}

const notOwnTask = (kind: string, task: string, p: ParticipantRow): string => `${kind} for ${task} came from ${p.id}, a session of task ${p.task_id}; a session sends signals only for its own task`;

/**
 * A signal from a lane's spool directory names only that lane's workspace: its
 * task, its participant, and the launch a hook reports. A session in a lane
 * can write nowhere else in the spool, so the directory says which workspace
 * sent it, whatever the entry claims. Throws, so the signal is rejected.
 */
function ownWorkspaceOnly(c: Ctx, client: string | undefined, dir: string, kind: string, d: Record<string, unknown>): void {
  if (client === undefined) throw new Error(`a ${kind} signal in spool directory ${dir}, which belongs to no workspace`);
  // A task or session of another workspace and one that does not exist are refused here, together: the workspace
  // reads the same of both (SignalRefused), so a session does not learn what another holds. The developer reads which.
  const refused = (what: string, told: string, exists: boolean) => !exists ? new SignalRefused(told, told)
    : new SignalRefused(`a ${kind} signal from workspace ${client}'s lane names ${what}, which is not workspace ${client}'s; a lane sends signals only for its own workspace`, told);
  const from = originOf(c.db, d, client).participant;
  const task = d['task'];
  // A delegate's question that names no task is the developer's shell's alone (askAsDelegateCli): a lane names none.
  if (kind === 'ask' && (typeof task !== 'string' || !task)) {
    throw new Error(`an ask that names no task came from workspace ${client}'s lane; only the developer's shell asks a question that names no task`);
  }
  if (typeof task === 'string' && task) {
    const owner = workspaceOfTask(c.db, task);
    if (owner !== client) {
      const told = from && OWN_TASK_SIGNALS.includes(kind) ? notOwnTask(kind, task, from) : `a ${kind} signal names unknown task "${task}"`;
      throw refused(`task ${task}`, told, owner !== undefined);
    }
  }
  // A message's target, too, is a participant the lane must not reach.
  for (const key of ['participant', 'to']) {
    const pid = d[key];
    if (typeof pid !== 'string' || !pid) continue;
    const p = q.participant(c.db, pid);
    if (!p || workspaceOfTask(c.db, p.task_id) !== client) {
      const none = key === 'to' && from ? messageTarget(c.db, from.task_id, pid) : null;
      throw refused(`participant ${pid}`, none && 'refuse' in none ? none.refuse : `unknown participant ${pid}`, !!p);
    }
  }
  for (const key of ['launch', 'session_launch']) {
    const id = Number(d[key]);
    if (!d[key] || !Number.isInteger(id)) continue;
    const l = one<{ task_id: string }>(c.db, 'SELECT p.task_id FROM launches l JOIN participants p ON p.id = l.participant_id WHERE l.id = ?', id);
    if (l && workspaceOfTask(c.db, l.task_id) !== client) throw refused(`launch L${id}`, `unknown launch L${id}`, true);
  }
}

/** Whether a refused read named another workspace, or an initiative, a task, or a session of one: each name as what its argument stands for (namesIn in src/cli/access.ts). One query, however many it named. */
function namesOutside(db: DB, p: ParticipantRow, names: unknown): boolean {
  if (!Array.isArray(names)) return false;
  return one(db, `WITH named AS (SELECT value ->> '$.kind' AS kind, value ->> '$.name' AS name FROM json_each(?1) WHERE type = 'object')
    SELECT 1 FROM clients c JOIN named n ON n.name = c.name WHERE n.kind = 'workspace' AND c.name IS NOT ?2
    UNION ALL SELECT 1 FROM named n JOIN initiatives i ON i.id = n.name WHERE n.kind = 'id' AND i.client IS NOT ?2
    UNION ALL SELECT 1 FROM named n JOIN tasks t ON t.id = n.name JOIN initiatives i ON i.id = t.initiative_id WHERE n.kind = 'id' AND i.client IS NOT ?2
    UNION ALL SELECT 1 FROM named n JOIN participants x ON x.id = n.name JOIN tasks t ON t.id = x.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE n.kind = 'id' AND i.client IS NOT ?2
    LIMIT 1`, JSON.stringify(names), workspaceOfTask(db, p.task_id) ?? null) !== undefined;
}

/** Refusals from one session before the developer is told. */
export const LANE_REFUSALS_TO_ATTEND = 2;

/**
 * A command the CLI refused to a session Callboard launched: it is logged,
 * and once one session has been refused repeatedly, the developer is told.
 * A refused read changed nothing and showed nothing, so it is logged under a
 * kind of its own and does not count, but for one that names another
 * workspace's work, a boundary the developer set, and for any from a session
 * Callboard does not know.
 * Whether a name is another workspace's is not the session's to learn, so the
 * item is kept twice: the developer's counts those reads, and the one a
 * session's own views show (sessionLaneKey) is made as if none had been.
 * The item reuses a rejected signal keyed on the session, so dismissing it
 * (callboard signal dismiss) works as for any other; refusals after that
 * raise it again.
 */
function ingestRefused(c: Ctx, d: Record<string, unknown>): void {
  const pid = String(d['participant'] ?? '');
  const p = pid ? q.participant(c.db, pid) : undefined;
  const command = String(d['command'] ?? '');
  const who = p ? `${p.agent_name} (${p.role} on ${p.task_id})` : `a session claiming to be participant ${pid || '(none)'}`;
  const kind = !p || d['lane'] !== 'read' ? 'lane-refused' : namesOutside(c.db, p, d['names']) ? 'read-outside' : 'read-refused';
  logEvent(c.db, kind, `${who} ran callboard ${command}; refused: ${String(d['reason'] ?? '')}`, { task: p?.task_id ?? null, participant: pid || null });
  if (kind === 'read-refused') return;
  const o = originOf(c.db, d, undefined);
  const raise = (key: string, kinds: string[]) => {
    const prev = one<{ at: string; dismissed: number }>(c.db, 'SELECT at, dismissed FROM rejected_signals WHERE spool_name = ?', key);
    // After a dismissal, only refusals since it count again: kept apart, as the row says it only until the item is raised anew.
    const boundary = dismissedUpTo(key);
    if (prev?.dismissed) setSetting(c.db, boundary, prev.at);
    const since = getSetting(c.db, boundary, '');
    const recent = all<{ detail: string }>(c.db, `SELECT detail FROM events WHERE kind IN (${kinds.map((k) => `'${k}'`).join(', ')}) AND participant_id = ? AND at > ? ORDER BY id`, pid, since);
    // A participant Callboard does not know is told at once.
    if (p && recent.length < LANE_REFUSALS_TO_ATTEND) return;
    const commands = [...new Set(recent.map((e) => /ran callboard (.*?); refused/.exec(e.detail)?.[1] ?? '?'))];
    const reason = `${who} was refused ${recent.length === 1 ? 'a command' : `${recent.length} commands`} that a session cannot run: ${commands.map((x) => `callboard ${x}`).join(', ')}. `
      + 'A session reads only its own workspace\'s work and sends signals only for its own task. Look at what it is trying to do; if it needs one of these, answer it or run the command yourself.';
    run(c.db, `INSERT INTO rejected_signals (at, spool_name, reason, payload, client, task_id, participant_id) VALUES (?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(spool_name) DO UPDATE SET at = excluded.at, reason = excluded.reason, payload = excluded.payload, dismissed = 0,
                 client = excluded.client, task_id = excluded.task_id, participant_id = excluded.participant_id`,
      now(), key, reason, JSON.stringify(d), o.client, o.task, o.participant?.id ?? null);
  };
  raise(laneKey(pid), ['lane-refused', 'read-outside']);
  if (p && kind === 'lane-refused') raise(sessionLaneKey(pid), ['lane-refused']);
}

/** lane: the workspace whose lane sent it, null for a lane directory of none, undefined for the spool itself. */
function reject(c: Ctx, name: string, error: Error, data: Record<string, unknown>, lane: string | null | undefined): void {
  recordRejection(c.db, name, error, data, originOf(c.db, data, lane));
  c.out(`rejected signal ${name}: ${error.message}`);
}

function ingestHook(c: Ctx, name: string, d: Record<string, unknown>): void {
  // A hook reports the session it runs in; the CLI refuses one naming another launch, and so does ingest.
  if (d['session_launch'] && d['launch'] && String(d['session_launch']) !== String(d['launch'])) {
    throw new Error(`hook event for launch L${String(d['launch'])} came from the session of launch L${String(d['session_launch'])}`);
  }
  const launchId = d['launch'] ? Number(d['launch']) : null;
  const launch = launchId ? one<LaunchRow>(c.db, 'SELECT * FROM launches WHERE id = ?', launchId) : undefined;
  const at = String(d['at'] ?? now());
  const event = String(d['event'] ?? '');
  const session = (d['session_id'] as string) ?? null;
  let nonces = Array.isArray(d['nonces']) ? (d['nonces'] as string[]) : [];
  // The hook judges each prompt; a spool entry from before it did falls back to the nonces.
  let typed = typeof d['typed'] === 'boolean' ? d['typed'] : nonces.length === 0;
  let internal = d['internal'] === true;
  // A Codex turn's messages: only those past what was judged of the thread are the turn's.
  const thread = Array.isArray(d['messages']) && launch && session ? turnPrompts(c, launch, session, d['messages'] as ThreadMessage[]) : null;
  if (thread) ({ nonces, typed, internal } = thread.turn);
  // A message from another Claude session, which nobody typed: only the transcript's own record of it says so.
  const peerHash = launch && event === 'UserPromptSubmit' && typeof d['peer'] === 'string' ? d['peer'] : null;
  const peer = peerHash ? peerMessage(c, launch!, d['transcript_path'], peerHash, at) : null;
  if (peer) typed = false;
  // When each was typed, where the harness's own record says: both harnesses can report a prompt long after.
  const times = !typed ? [] : (thread ? codexTypedTimes(c, launch!, session!, d['messages'] as ThreadMessage[], thread.from, at) : Array.isArray(d['typed_times']) ? d['typed_times'] as unknown[] : [])
    .map((x) => (typeof x === 'string' && Number.isFinite(Date.parse(x)) && x <= at && !timeReported(c, launchId, name, x) ? x : at));
  // Before the launch's thread is known: whose thread reported this turn end, as its rollout says (ownThread).
  const source = launch && !launch.harness_session && event === 'agent-turn-complete' && session ? threadSource(c, launch, session) : null;
  // The event, the thread's cursor, and the hold commit together: a cursor
  // moved past a typed message whose hold was lost would never hold again.
  // A crash leaves the spool entry to replay whole.
  const r = tx(c.db, () => {
    const r = run(
      c.db,
      'INSERT OR IGNORE INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      name, at, launchId, launch?.participant_id ?? null, String(d['harness'] ?? ''), event, session,
      // internal: some prompt was the harness's own, such as Claude Code's
      // <task-notification>; it never holds (see judgePrompts). typed: some
      // prompt carried no tag, so the developer typed it; who spoke last
      // (src/speakers.ts) reads it.
      JSON.stringify({ transcript_path: d['transcript_path'] ?? null, notification_type: d['notification_type'] ?? null, nonces, internal, ...(typeof d['draft'] === 'string' ? { draft: d['draft'] } : {}), typed: isPromptEvent(String(d['harness'] ?? ''), event) && typed, ...(times.some((x) => x !== at) ? { typed_times: times } : {}), ...(source ? { source } : {}),
        // Its record not there yet: peersAgain looks again.
        ...(peer ? { peer: peer.id } : peerHash ? { peer_hash: peerHash } : {}) }),
    );
    if (r.changes && thread) {
      run(c.db, `INSERT INTO prompt_cursors (launch_id, session_id, judged, head) VALUES (?, ?, ?, ?)
                 ON CONFLICT(launch_id, session_id) DO UPDATE SET judged = excluded.judged, head = excluded.head`,
        launch!.id, session, thread.cursor.judged, thread.cursor.head);
    }
    if (r.changes && thread?.rejudged) {
      const p = q.participant(c.db, launch!.participant_id);
      logEvent(c.db, 'prompts-rejudged', `${p?.agent_name ?? launch!.participant_id} (launch L${launch!.id}): Codex reported ${thread.rejudged.now} input messages for thread ${session}, `
        + `${thread.rejudged.now < thread.rejudged.was ? 'fewer than' : 'not beginning with'} the ${thread.rejudged.was} already judged (a resumed or compacted thread); all of them were judged again`,
        { task: p?.task_id ?? null, participant: launch!.participant_id });
    }
    if (r.changes && peer) logPeer(c, launch!, peer, at);
    // A known subagent's prompt never holds; an unknown thread's holds until confirmation decides (otherThreadHold).
    if (r.changes && launch && typed && source !== 'subagent') noteTypedPrompt(c, name, at, launch, event, session, times.length ? times : [at]);
    return r;
  });
  // A skill the session invoked: the proof a docs task's skills check reads.
  if (r.changes && launch && typeof d['skill'] === 'string' && d['skill']) recordObservedSkill(c.db, launch.participant_id, launch.id, d['skill'], name, at);
}

/** How long Callboard looks for the record of a message that looks like another Claude session's (observed: under a second). */
const PEER_RECORD_MS = 5 * 60_000;

/**
 * Claude Code's record of the message a session's prompt hook reported, in
 * the session's transcript inside its profile, or null: a record of this very
 * prompt, taken when the hook ran (peerRecords), that no other prompt of the
 * launch has used. So one record vouches for one prompt, and an old one that
 * nothing used vouches for none. A person's own record of the same text at
 * that time leaves it in doubt, and it holds.
 */
function peerMessage(c: Ctx, launch: LaunchRow, transcript: unknown, hash: string, at: string): PeerRecord | null {
  const p = q.participant(c.db, launch.participant_id);
  if (p?.harness !== 'claude' || typeof transcript !== 'string' || !inside(transcript, resolve(p.profile))) return null;
  const near = peerRecords(transcript, hash, Date.parse(at));
  if (near.some((x) => x.id === null)) return null;
  return near.find((x) => !one(c.db, "SELECT 1 FROM hook_events WHERE launch_id = ? AND json_extract(payload, '$.peer') = ?", launch.id, x.id!)) ?? null;
}

function logPeer(c: Ctx, launch: LaunchRow, peer: PeerRecord, at: string): void {
  const p = q.participant(c.db, launch.participant_id)!;
  const from = peer.name.replace(/\p{C}+/gu, ' ').trim().slice(0, 80);
  logEvent(c.db, 'peer-message', `${p.agent_name} got a message from another Claude session${from ? `, "${from}"` : ''}, at ${at}; delivery is not held`, { task: p.task_id, participant: p.id });
}

/**
 * Looks again for the record of each recent prompt that looks like another
 * Claude session's message and had none when it was reported: a session that
 * takes one in mid-turn writes it just after its hook runs. Once found, the
 * prompt is nobody's typing, and the hold is rebuilt from what else was
 * typed since the last release, so the developer's own stands.
 */
function peersAgain(c: Ctx): void {
  const since = new Date(nowMs() - PEER_RECORD_MS).toISOString();
  for (const launch of all<LaunchRow>(c.db, "SELECT l.* FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.harness = 'claude' AND l.id = (SELECT MAX(id) FROM launches WHERE participant_id = p.id)")) {
    for (const e of all<{ spool_name: string; at: string; path: string | null; hash: string }>(c.db,
      `SELECT spool_name, at, json_extract(payload, '$.transcript_path') AS path, json_extract(payload, '$.peer_hash') AS hash FROM hook_events
       WHERE launch_id = ? AND at > ? AND event = 'UserPromptSubmit' AND json_extract(payload, '$.peer_hash') IS NOT NULL ORDER BY at, spool_name`, launch.id, since)) {
      const peer = peerMessage(c, launch, e.path, e.hash, e.at);
      if (!peer) continue;
      tx(c.db, () => {
        run(c.db, "UPDATE hook_events SET payload = json_remove(json_set(payload, '$.peer', ?, '$.typed', json('false')), '$.peer_hash', '$.typed_times', '$.hold_from', '$.after_exit') WHERE spool_name = ?", peer.id!, e.spool_name);
        logPeer(c, launch, peer, e.at);
        const p = q.participant(c.db, launch.participant_id)!;
        rebuildHold(c, launch, p,
          "event = 'said' OR (event = 'UserPromptSubmit' AND json_extract(payload, '$.typed') = 1 AND (session_id IS NULL OR session_id = COALESCE(?, session_id)))",
          [p.harness_session as string], 'the prompt that caused it was a message from another Claude session');
      });
    }
  }
}

/**
 * Whether an earlier event of the launch already gave this time for a typed
 * prompt. The time names one entry of the harness's log, so a second prompt
 * with the same text is another one, whose own time is not known: its
 * report's stands, and it holds unless a delegate announced it.
 */
function timeReported(c: Ctx, launchId: number | null, name: string, time: string): boolean {
  return !!one(c.db, "SELECT 1 FROM hook_events e, json_each(e.payload, '$.typed_times') t WHERE e.launch_id = ? AND e.spool_name <> ? AND t.value = ?", launchId, name, time);
}

/** When the session took each typed message of a Codex thread from `from` on, by its rollout: null for one it does not show. */
function codexTypedTimes(c: Ctx, launch: LaunchRow, session: string, messages: ThreadMessage[], from: number, at: string): (string | null)[] {
  const p = q.participant(c.db, launch.participant_id);
  const rollout = p ? findCodexRollout(resolve(p.profile), session) : null;
  const taken = rollout && inside(rollout, resolve(p!.profile)) ? takenAt(rollout, messages, Date.parse(at)) : [];
  return messages.flatMap((m, i) => (i >= from && m.typed ? [taken[i] ?? null] : []));
}

/**
 * Whose a Codex thread is, by its rollout inside the session's profile: the
 * session's, a subagent's, or unknown (no rollout there, or one that cannot
 * yet say, such as the title generation's, which writes none).
 */
function threadSource(c: Ctx, launch: LaunchRow, session: string): RolloutSource | null {
  const p = q.participant(c.db, launch.participant_id);
  if (!p || p.harness !== 'codex') return null;
  const profile = resolve(p.profile);
  const rollout = findCodexRollout(profile, session);
  return rollout && inside(rollout, profile) ? rolloutSource(rollout) : 'unknown';
}

/**
 * Before a Codex launch is confirmed, its turn ends whose thread is not yet
 * known are classified again: a subagent's rollout may have been written
 * whole since. An event stored before ingest classified threads has no
 * source and is classified the same way, keeping the subagent flag an
 * earlier revision stored. A hold a newly known subagent's prompt caused
 * is rebuilt from the prompts that may still hold.
 */
function classifyAgain(c: Ctx, launch: LaunchRow): void {
  if (launch.harness_session) return;
  // The rollouts are read first; the classifications and the hold they change are then written together, so an
  // interrupted pass leaves both as they were and the next pass does it all again.
  const decided: { spool: string; source: RolloutSource }[] = [];
  for (const r of all<{ spool_name: string; session_id: string; flag: number | null }>(c.db,
    `SELECT spool_name, session_id, json_extract(payload, '$.subagent') AS flag FROM hook_events
     WHERE launch_id = ? AND event = 'agent-turn-complete' AND session_id IS NOT NULL
       AND COALESCE(json_extract(payload, '$.source'), 'unknown') = 'unknown'`, launch.id)) {
    const now = r.flag === 1 ? 'subagent' : threadSource(c, launch, r.session_id);
    if (now && now !== 'unknown') decided.push({ spool: r.spool_name, source: now });
  }
  if (!decided.length) return;
  tx(c.db, () => {
    for (const d of decided) run(c.db, "UPDATE hook_events SET payload = json_set(payload, '$.source', ?) WHERE spool_name = ?", d.source, d.spool);
    const p = decided.some((d) => d.source === 'subagent') ? q.participant(c.db, launch.participant_id) : undefined;
    if (p) {
      rebuildHold(c, launch, p,
        "event = 'said' OR (event = 'agent-turn-complete' AND json_extract(payload, '$.typed') = 1 AND COALESCE(json_extract(payload, '$.source'), 'unknown') <> 'subagent')",
        [], 'the prompts that caused it were a subagent\'s');
    }
  });
}

/**
 * A Codex turn's own prompts among the thread's input messages, which
 * Codex reports whole at every turn's end: those past what Callboard has
 * judged of this launch's thread, or all of them when the thread no longer
 * begins with those (rejudged). The cursor to keep once the event is stored.
 */
function turnPrompts(c: Ctx, launch: LaunchRow, session: string, messages: ThreadMessage[]): { turn: Judgement; from: number; cursor: ThreadCursor; rejudged: { was: number; now: number } | null } {
  const cursor = one<ThreadCursor>(c.db, 'SELECT judged, head FROM prompt_cursors WHERE launch_id = ? AND session_id = ?', launch.id, session);
  const { from, rejudged } = unjudgedFrom(cursor, messages.map((m) => m.chain));
  return {
    turn: combineJudgements(messages.slice(from)),
    from,
    cursor: { judged: messages.length, head: messages.at(-1)?.chain ?? '' },
    rejudged: rejudged ? { was: cursor!.judged, now: messages.length } : null,
  };
}

/**
 * The hook event that carries a prompt's text: Claude's UserPromptSubmit
 * (also the fake harness's) and Codex notify's agent-turn-complete, whose
 * input-messages are the turn's prompts.
 */
function isPromptEvent(harness: string, event: string): boolean {
  return harness === 'codex' ? event === 'agent-turn-complete' : event === 'UserPromptSubmit';
}

/**
 * Every prompt Callboard sends carries a nonce. A hook event reporting a
 * prompt without one (any one of a Codex turn's input messages) that is not
 * one the harness submitted by itself (isHarnessInternal) means someone
 * typed into the session, so hold delivery to it until the developer
 * releases it. This runs while the spool is ingested, before any delivery in
 * the same pass: Codex reports the prompt only when the turn ends, which is
 * also when the session turns idle. `at` is when it was reported, `times`
 * when each typed prompt in the report was typed: what a delegate announced,
 * typed, and released before now does not hold (claimOf), nor does what was
 * typed before the developer's own release.
 */
function noteTypedPrompt(c: Pick<Ctx, 'db' | 'out'>, name: string, at: string, launch: LaunchRow, event: string, session: string | null, times: string[]): void {
  const p = q.participant(c.db, launch.participant_id);
  if (!p || !isPromptEvent(p.harness, event)) return;
  // On a closed task, a prompt after a close typed /exit may be that /exit, and Callboard types nothing more. Before
  // that, the watcher still has to end the session (finishLeftCloses), and not while someone uses it.
  // Marked, since a reopen makes it a session Callboard types into again (holdReopened).
  if (q.task(c.db, p.task_id)?.closed_at && exitTyped(c.db, p, launch.id)) {
    run(c.db, "UPDATE hook_events SET payload = json_set(payload, '$.after_exit', json('true')) WHERE spool_name = ?", name);
    return;
  }
  // A hold belongs to the session that was typed into, not an older launch of the role.
  if (q.latestLaunch(c.db, p.id)?.id !== launch.id) return;
  // Another thread of the same harness, such as Codex's title generation or a subagent the session spawned.
  // Until the launch is confirmed its thread is not known, so any thread's typed prompt holds; confirm drops
  // a hold that came from another thread (otherThreadHold).
  if (p.harness_session && session && session !== p.harness_session) return;
  // Reported before the session was released, or older than the hold in force.
  if (p.released_at && at <= p.released_at) return;
  if (p.typed_at && p.typed_at >= at) return;
  const typed = times.map((t) => ({ at: t, claim: claimOf(c.db, p, t) }));
  const holding = typed.filter((x) => !x.claim?.released && !(p.dev_released_at && x.at <= p.dev_released_at));
  if (!holding.length) {
    const by = typed[0]!.claim?.agent;
    run(c.db, "UPDATE hook_events SET payload = json_set(payload, '$.released', 1) WHERE spool_name = ?", name);
    logEvent(c.db, 'typed-released', `${p.agent_name} was typed into at ${times[0]} (${event}) ${by ? `by ${by}, who had already released it` : 'before the developer released it'}; delivery is not held`, { task: p.task_id, participant: p.id });
    return;
  }
  // One report can carry a delegate's prompt and the developer's: the hold is then the developer's.
  const from = (holding.find((x) => !x.claim) ?? holding[0]!).at;
  if (from !== at) run(c.db, "UPDATE hook_events SET payload = json_set(payload, '$.hold_from', ?) WHERE spool_name = ?", from, name);
  // typed_at follows the latest report; hold_since keeps when the typing that began the hold was done, which tells whose it is.
  const since = typedHold(c.db, p) ? (p.hold_since ?? p.typed_at) : from;
  run(c.db, 'UPDATE participants SET typed_at = ?, typed_hook = ?, hold_since = ? WHERE id = ?', at, name, since, p.id);
  const release = releaseCommand(c.db, q.participant(c.db, p.id)!);
  logEvent(c.db, 'typed', `${p.agent_name} was typed into at ${at} (${event}); delivery held until: ${release}`, { task: p.task_id, participant: p.id });
  c.out(`${p.id} was typed into; delivery held until ${release}`);
}

/**
 * As its task reopens: a prompt typed into the session after a close typed
 * /exit there held nothing while the task was closed (noteTypedPrompt), and
 * is judged now as any other. One may be that /exit itself, which a harness
 * could report as a prompt: it holds too, since nothing tells them apart,
 * and the developer releases it.
 */
export function holdReopened(db: DB, p: ParticipantRow): void {
  const launch = q.latestLaunch(db, p.id);
  if (!launch) return;
  for (const e of all<{ spool_name: string; at: string; event: string; session_id: string | null; times: string | null }>(db,
    "SELECT spool_name, at, event, session_id, json_extract(payload, '$.typed_times') AS times FROM hook_events WHERE launch_id = ? AND json_extract(payload, '$.after_exit') = 1 ORDER BY at, spool_name", launch.id)) {
    run(db, "UPDATE hook_events SET payload = json_remove(payload, '$.after_exit') WHERE spool_name = ?", e.spool_name);
    noteTypedPrompt({ db, out: () => {} }, e.spool_name, e.at, launch, e.event, e.session_id, e.times ? JSON.parse(e.times) as string[] : [e.at]);
  }
}

/** The hold on a participant someone typed into, if one is in force for its current session. */
export function typedHold(db: DB, p: ParticipantRow): { at: string; event: string } | null {
  if (!p.typed_at || !p.typed_hook) return null;
  const ev = one<{ event: string; launch_id: number | null }>(db, 'SELECT event, launch_id FROM hook_events WHERE spool_name = ?', p.typed_hook);
  const launch = q.latestLaunch(db, p.id);
  if (!ev || !launch || ev.launch_id !== launch.id) return null;
  return { at: p.typed_at, event: ev.event };
}

/**
 * Clears a typed hold. Prompts reported before now, even ones not yet
 * ingested, no longer hold, nor does what was typed before now, however late
 * it is reported: anyone's when the developer releases, and only what
 * `agent` announced when that delegate does, so its release never covers the
 * developer's typing.
 */
export function releaseHold(db: DB, p: ParticipantRow, by = 'by the developer', agent?: string): { at: string; event: string } | null {
  const was = typedHold(db, p);
  const at = now();
  run(db, 'UPDATE participants SET typed_at = NULL, typed_hook = NULL, hold_since = NULL, released_at = ?, dev_released_at = COALESCE(?, dev_released_at) WHERE id = ?', at, agent ? null : at, p.id);
  endClaims(db, p.id, at, agent);
  logEvent(db, 'released', was ? `${p.agent_name} released ${by} (typed into at ${was.at})` : `${p.agent_name} released ${by} (no hold was in force)`, { task: p.task_id, participant: p.id });
  return was;
}

function resolveParticipant(c: Ctx, task: TaskRow, d: Record<string, unknown>): ParticipantRow | null {
  const pid = d['participant'] as string | undefined;
  if (pid) {
    const p = q.participant(c.db, pid);
    if (!p) throw new Error(`unknown participant ${pid}`);
    return p;
  }
  const as = d['as'] as string | undefined;
  if (as) {
    const p = one<ParticipantRow>(
      c.db,
      'SELECT p.* FROM participants p JOIN tasks t ON t.id = p.task_id WHERE t.initiative_id = ? AND p.agent_name = ? ORDER BY p.task_id = ? DESC LIMIT 1',
      task.initiative_id, as, task.id,
    );
    if (!p) throw new Error(`no participant named ${as} in initiative ${task.initiative_id}`);
    return p;
  }
  return null;
}

/** A closed task takes no signals: nothing would act on them until it reopens. */
function refuseClosed(task: TaskRow, what: string): void {
  if (task.closed_at) throw new Error(`${what} for ${task.id}, which is closed (${task.outcome}); callboard reopen ${task.id} first`);
}

/** A task planned from a solo template: it has a worker, no review, and no thread. */
export function isSolo(db: DB, taskId: string): boolean {
  return !!one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'worker'", taskId);
}

/** A pair task: one with an author (and a reviewer), whose branch Callboard pushes once its PR body is approved. */
export function hasAuthor(db: DB, taskId: string): boolean {
  return !!one(db, "SELECT 1 FROM participants WHERE task_id = ? AND role = 'author'", taskId);
}

/** The setting that names a submitted commit whose private-name check still waits for GitHub, or for git to read it. */
const CHECK_OWED = 'private-check-owed:';

/** Makes the private-name check a submission could not wait for. */
function checkOwed(c: Ctx, task: TaskRow): void {
  const commit = getSetting(c.db, `${CHECK_OWED}${task.id}`, '');
  if (!commit) return;
  whenAnswered(() => {
    checkCommit(c.db, task, commit);
    run(c.db, 'DELETE FROM settings WHERE key = ?', `${CHECK_OWED}${task.id}`);
  });
}

/** Runs a step that may need GitHub; false when GitHub has not answered yet, or git could not read what the private-name check needs, so a later pass runs it again. */
function whenAnswered(fn: () => void): boolean {
  try {
    fn();
    return true;
  } catch (e) {
    if (e instanceof GithubPending || e instanceof Unscanned) return false;
    throw e;
  }
}

function ingestSubmit(c: Ctx, name: string, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`submit names unknown task "${d['task']}"`);
  refuseClosed(task, 'submit');
  if (isSolo(c.db, task.id)) throw new Error(`submit for ${task.id}, which is a solo task: nobody reviews it; its worker signals callboard done`);
  const by = resolveParticipant(c, task, d);
  if (by && (by.task_id !== task.id || by.role !== 'author')) {
    throw new Error(`submit for ${task.id} came from ${by.id}, which is not that task's author`);
  }
  const revision = String(d['revision'] ?? '');
  const { commit, warning } = checkSubmittedCommit(c.db, task, d);
  const owes = d['plan'] === true ? null : owedRebase(c.db, task, commit);
  if (owes) throw new Error(`submit for ${task.id}: ${commit.slice(0, 7)} has to be rebased first. ${owes.why}\n${P.rebaseSteps(task.id, owes)}`);
  const inputs = (d['inputs'] as string[] | undefined) ?? [];
  const base = typeof d['cwd'] === 'string' ? (d['cwd'] as string) : task.repo;
  // An input inside the author's checkout is pinned to the submitted commit,
  // so the reviewer reads what was submitted, not a later edit.
  let top = '';
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: base, encoding: 'utf8' }).trim();
  } catch {
    top = '';
  }
  const resolved: string[] = [];
  const missing: string[] = [];
  for (const i of inputs) {
    const abs = resolve(base, i);
    if (top && abs.startsWith(top + '/')) {
      const rel = abs.slice(top.length + 1);
      try {
        execFileSync('git', ['cat-file', '-e', `${commit}:${rel}`], { cwd: task.repo, stdio: 'ignore' });
        resolved.push(`${rel} at ${commit.slice(0, 12)} (git show ${commit.slice(0, 12)}:${rel})`);
      } catch {
        missing.push(`${rel} (not in commit ${commit.slice(0, 12)})`);
      }
    } else if (existsSync(abs)) {
      resolved.push(abs);
    } else {
      missing.push(abs);
    }
  }
  if (missing.length) throw new Error(`submit inputs not found: ${missing.join(', ')}`);
  const thread = bridgeVersion(task.repo) > 0 ? readThread(task.repo, task.branch) : [];
  const atIngest = thread.length;
  const rounds = roundsAtSubmit(task, d, atIngest);
  // Where the convergence stood before this submission, for the check below. An unreadable thread has none.
  let on: Convergence | null = null;
  try {
    on = taskSnapshot(c, task).converged;
  } catch { /* the submission is then an ordinary one */ }
  const plan = d['plan'] === true;
  const rebaseOf = d['rebase_of'] == null ? null : String(d['rebase_of']);
  if (rebaseOf !== null && (!/^[0-9a-f]{40,64}$/.test(rebaseOf) || gitOut(task.repo, ['cat-file', '-e', `${rebaseOf}^{commit}`]) === null)) {
    throw new Error(`submit for ${task.id}: --rebase-of ${rebaseOf.slice(0, 12)} is not a commit in ${task.repo}`);
  }
  const r = run(
    c.db,
    'INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, note, rounds_before, by_participant, created_at, warning, rebase_of, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    // When the author sent it, not when this pass read it: a receipt compares it with a handoff's send.
    task.id, revision, commit, JSON.stringify(resolved), String(d['note'] ?? ''), rounds, by?.id ?? (d['as'] as string) ?? null, String(d['at'] ?? now()), warning, rebaseOf, plan ? 1 : 0,
  );
  // The rounds signed after it, by number: a round abandoned under its claim leaves a gap in the numbers, not in the count.
  const signed = thread.slice(rounds).map((r) => r.n);
  const later = signed.length ? `; submitted before round${signed.length > 1 ? `s ${signed.join(', ')}` : ` ${signed[0]}`}, signed before this pass read it` : '';
  const checked = standingWords(standingWith(task.repo, commit, needView(task.repo, commit, scopedFrom(c.db, task, commit), baseOf(c.db, task).want, false, ciPassFor(c.db, task))));
  logEvent(c.db, 'submission', `S${r.lastId}: ${revision} (${commit.slice(0, 10)}) with ${resolved.length} input(s)${plan ? ', as a plan' : ''}${rebaseOf ? `, rebasing ${rebaseOf.slice(0, 10)}` : ''}${later}; ${checked}${warning ? `; ${warning}` : ''}`, { task: task.id, participant: by?.id });
  // Recorded first: a crash before the check's result leaves an ordinary submission, which is reviewed.
  if (on) carryOver(c, task, r.lastId, on, { commit, plan, rebaseOf, note: String(d['note'] ?? '') });
  // A private name in what this revision would publish is raised now; the push it would lead to is held at convergence.
  try {
    checkCommit(c.db, task, commit);
  } catch (e) {
    // GitHub has not said yet whether the repository is public, or git could not read the commits: a later pass checks it (checkOwed).
    if (e instanceof GithubPending || e instanceof Unscanned) setSetting(c.db, `${CHECK_OWED}${task.id}`, commit);
    else logEvent(c.db, 'error', `private-name check of ${commit.slice(0, 10)}: ${(e as Error).message}`, { task: task.id });
  }
  c.out(`submission S${r.lastId} recorded for ${task.id}${warning ? ` (${warning})` : ''}`);
  // The tracked worktrees are read-only: a session that changed one is listed as [docs-scope].
  const scope = checkScope(c.db, task, `S${r.lastId}`);
  if (scope && !scope.ok) c.out(`S${r.lastId}: a tracked worktree was changed; listed as [docs-scope]`);
}

/** Checks whether a submission after a convergence keeps it (src/carry.ts), and records what the check found. */
function carryOver(c: Ctx, task: TaskRow, id: number, on: Convergence, offered: Offered): void {
  const r = checkCarry(c.db, task, on, offered);
  if (r.carry) {
    const files = r.files.join(', ');
    tx(c.db, () => {
      run(c.db, 'UPDATE submissions SET carry = ?, carry_round = ?, carry_from = ?, carry_note = ? WHERE id = ?', r.carry, r.round, r.from, files, id);
      logEvent(c.db, 'convergence-carried', `S${id}: round ${r.round}'s convergence carries over from ${r.from.slice(0, 10)} to ${offered.commit.slice(0, 10)}, checked by Callboard, not by a reviewer: ${files}`, { task: task.id });
    });
    c.out(`S${id} keeps round ${r.round}'s convergence`);
  } else if (r.tell) {
    run(c.db, 'UPDATE submissions SET carry_note = ? WHERE id = ?', r.why, id);
    logEvent(c.db, 'convergence-not-carried', `S${id} goes to review: ${r.why}`, { task: task.id });
  }
}

/**
 * How many rounds preceded a submission: the count `callboard submit` read
 * from the bridge when the author ran it, not the thread's length when this
 * pass reads the signal. A round signed in between came after the
 * submission. A signal that carries no count (sent by an older callboard, or
 * from a checkout whose bridge could not list) is placed at this pass, as
 * before; a count above the thread's length now is held to it.
 */
function roundsAtSubmit(task: TaskRow, d: Record<string, unknown>, atIngest: number): number {
  const counts = d['thread_rounds'];
  if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) return atIngest;
  // The bridge lists only threads that hold a round: none listed, none before.
  // Own keys only: a branch may be named constructor or __proto__.
  const slug = threadSlug(task.branch);
  const n = Object.hasOwn(counts, slug) ? (counts as Record<string, unknown>)[slug] : 0;
  // Null: the thread could not be read when the submission was sent, so where it falls in the thread is not known.
  if (n === null) throw new Error(`submit for ${task.id}: the review thread on ${task.branch} could not be read when it was sent, so Callboard cannot tell which rounds came before it; submit it again`);
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) {
    throw new Error(`submit for ${task.id} counts ${JSON.stringify(n)} rounds before it on ${task.branch}; submit it again`);
  }
  return Math.min(n, atIngest);
}

function gitOut(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/**
 * The commit a submission names, as its sender resolved it in its own
 * checkout. Refuses a sender outside the task's repository and a commit that
 * holds none of the branch's changes; returns a warning for a commit that is
 * not on the task's branch, which a submission may name on purpose.
 */
function checkSubmittedCommit(db: DB, task: TaskRow, d: Record<string, unknown>): { commit: string; warning: string | null } {
  const revision = String(d['revision'] ?? '');
  const commit = typeof d['commit'] === 'string' ? d['commit'] : '';
  const from = typeof d['git_common_dir'] === 'string' ? d['git_common_dir'] : '';
  if (!/^[0-9a-f]{40,64}$/.test(commit) || !from) {
    throw new Error(`submit for ${task.id} names "${revision}" without the commit it resolved to (sent by an older callboard?); submit it again`);
  }
  const mine = gitOut(task.repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  let same = false;
  try {
    same = !!mine && realpathSync(mine) === realpathSync(from);
  } catch {
    same = false;
  }
  if (!same) {
    throw new Error(`submit for ${task.id} came from ${String(d['cwd'] ?? 'an unknown directory')}, which is not a checkout of ${task.repo}; run it from your worktree of that repository`);
  }
  if (gitOut(task.repo, ['cat-file', '-e', `${commit}^{commit}`]) === null) {
    throw new Error(`submit for ${task.id}: commit ${commit.slice(0, 10)} ("${revision}") is not in ${task.repo}`);
  }
  const short = (sha: string) => sha.slice(0, 7);
  const ancestor = (a: string, b: string) => gitOut(task.repo, ['merge-base', '--is-ancestor', a, b]) !== null;
  const tip = gitOut(task.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${task.branch}^{commit}`]);
  // The base the branch forked from: origin's, where it started there (baseRefFor), whatever the local base did since; a stacked task's cut.
  const baseRef = measuredRef(db, task, tip ?? commit);
  const base = gitOut(task.repo, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]);
  if (base && ancestor(commit, base)) {
    // A commit already in the base holds none of the branch's changes, unless
    // the branch has none of its own: it is merged, or nothing is committed yet.
    if (tip && !ancestor(tip, base)) {
      const fork = gitOut(task.repo, ['merge-base', base, tip]);
      const what = commit === fork ? `is the base of ${task.branch}` : `is on ${baseRef} and holds none of ${task.branch}'s changes`;
      throw new Error(`submit for ${task.id}: ${short(commit)}${commit.startsWith(revision) ? '' : ` ("${revision}")`} ${what}; did you mean the branch tip ${short(tip)}?`);
    }
  }
  if (!tip) return { commit, warning: `${short(commit)} was submitted, but branch ${task.branch} does not exist in ${task.repo}` };
  if (base && ancestor(commit, base)) return { commit, warning: `${short(commit)} is already on ${baseRef}; ${task.branch} has no commits beyond ${baseRef}` };
  if (!ancestor(commit, tip)) return { commit, warning: `${short(commit)} is not on ${task.branch} (tip ${short(tip)})` };
  return { commit, warning: null };
}

/** A derive; `lane` is the workspace whose lane sent it, if one did. */
function ingestDerive(c: Ctx, d: Record<string, unknown>, lane?: string): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`derive names unknown task "${d['task']}"`);
  refuseClosed(task, 'derive');
  const dv = proposeDerivation(c, task, resolveParticipant(c, task, d), d, { lane });
  c.out(`D${dv.id} ${dv.status}${dv.reason ? `: ${dv.reason}` : ` as ${dv.task_id}`}`);
}

/** A solo task's worker reports that the chore is done. */
function ingestDone(c: Ctx, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`done names unknown task "${d['task']}"`);
  refuseClosed(task, 'done');
  const by = resolveParticipant(c, task, d);
  if (!by) throw new Error(`done for ${task.id} must come from that task's worker (pass --as <name>)`);
  if (by.task_id !== task.id || by.role !== 'worker') throw new Error(`done for ${task.id} came from ${by.id}, which is not that task's worker`);
  // A signal written before outcomes existed has none, and means done.
  const outcome = d['outcome'] == null ? 'done' : String(d['outcome']);
  if (!isReportOutcome(outcome)) throw new Error(`done for ${task.id} has outcome "${outcome}"; it must be ${REPORT_OUTCOMES.join(' or ')}`);
  const text = String(d['text'] ?? '');
  if (!text.trim()) throw new Error(`done for ${task.id} has an empty report`);
  const size = Buffer.byteLength(text);
  if (size > P.REPORT_LIMIT) throw new Error(`done for ${task.id} has a report of ${size} bytes; the limit is ${P.REPORT_LIMIT}`);
  const r = run(c.db, 'INSERT INTO reports (task_id, by_participant, text, at, outcome) VALUES (?, ?, ?, ?, ?)', task.id, by.id, text, String(d['at'] ?? now()), outcome);
  logEvent(c.db, 'done', `R${r.lastId}: ${by.agent_name} signalled done, outcome ${outcome} (${size} bytes): ${reportSummary(text, 120)}`, { task: task.id, participant: by.id });
  c.out(`report R${r.lastId} (${outcome}) recorded for ${task.id}`);
}

/**
 * callboard handoff-note: a session's note for the session that resumes its
 * part (callboard park asks for one). Kept with the launch that wrote it.
 */
function ingestNote(c: Ctx, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`handoff-note names unknown task "${d['task']}"`);
  const by = resolveParticipant(c, task, d);
  if (!by || by.task_id !== task.id) throw new Error(`a handoff note for ${task.id} must come from one of that task's sessions`);
  // The note belongs to the session that wrote it, which a relaunch since may have replaced.
  const named = Number(d['launch'] ?? NaN);
  const own = Number.isInteger(named) ? one<LaunchRow>(c.db, 'SELECT * FROM launches WHERE id = ? AND participant_id = ?', named, by.id) : undefined;
  const launch = own ?? q.latestLaunch(c.db, by.id);
  // The session a park asked for its note may deliver it after the task closed: kept, not refused. One started since was not asked.
  if (!launch || !one(c.db, 'SELECT 1 FROM handoffs WHERE to_participant = ? AND kind = ? AND launch_id = ?', by.id, PARK_NOTE, launch.id)) refuseClosed(task, 'handoff-note');
  const text = String(d['text'] ?? '');
  if (!text.trim()) throw new Error(`handoff-note for ${task.id} is empty`);
  const size = Buffer.byteLength(text);
  if (size > P.NOTE_LIMIT) throw new Error(`handoff-note for ${task.id} is ${size} bytes; the limit is ${P.NOTE_LIMIT}`);
  const r = run(c.db, 'INSERT INTO handoff_notes (task_id, participant_id, launch_id, text, at) VALUES (?, ?, ?, ?, ?)', task.id, by.id, launch?.id ?? null, text, String(d['at'] ?? now()));
  logEvent(c.db, 'handoff-note', `N${r.lastId}: ${by.agent_name} wrote a handoff note (${size} bytes)${launch ? ` in L${launch.id}` : ''}`, { task: task.id, participant: by.id });
  c.out(`handoff note N${r.lastId} recorded for ${by.id}`);
}

/** callboard pr: the task's pull request, which the watcher polls from now on. */
function ingestPr(c: Ctx, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`pr names unknown task "${d['task']}"`);
  refuseClosed(task, 'pr');
  // A scheduled run's worker records the PR its routine opened; any other solo worker opens none.
  const solo = isSolo(c.db, task.id);
  if (solo && !runOfTask(c.db, task.id)) throw new Error(`pr for ${task.id}, which is a solo task: its worker never opens a pull request`);
  const by = resolveParticipant(c, task, d);
  const role = solo ? 'worker' : 'author';
  if (by && (by.task_id !== task.id || by.role !== role)) throw new Error(`pr for ${task.id} came from ${by.id}, which is not that task's ${role}`);
  const url = String(d['url'] ?? '').trim();
  const pr = parsePrUrl(url);
  if (!pr) throw new Error(`pr for ${task.id}: "${url}" is not a GitHub pull request URL (https://github.com/<owner>/<repo>/pull/<number>)`);
  const slug = githubSlug(remoteOf(task.repo));
  if (slug && slug !== pr.repo) throw new Error(`pr for ${task.id}: ${url} is in ${pr.repo}, but the task's repository is ${slug}`);
  const had = q.pr(c.db, task.id);
  // The same PR, however its URL is spelled, stays as it was recorded.
  if (had && samePr(had.url, url)) return;
  const at = String(d['at'] ?? now());
  const other = othersDraft(c.db, task.id, pr, at);
  if (other) throw conflictWith(c.db, workspaceOfTask(c.db, task.id), other.task, `pr for ${task.id}: ${other.why}, so ${task.id} cannot record it as its own`);
  tx(c.db, () => {
    run(c.db, 'DELETE FROM prs WHERE task_id = ?', task.id);
    // A PR opened by hand carries the latest body the developer approved, if any: an edit on GitHub is compared with it.
    const approved = one<{ id: number }>(c.db, "SELECT MAX(id) AS id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", task.id)?.id ?? null;
    // A draft of Callboard's own, recorded again after another PR, is still its own; with no approved text on it, it carries none.
    const draft = one<{ body_question: number | null; approved_at: string | null }>(c.db, 'SELECT body_question, approved_at FROM draft_prs WHERE repo = ? AND number = ? AND own = 1 AND task_id = ?', pr.repo, pr.number, task.id);
    run(c.db, 'INSERT INTO prs (task_id, url, repo, number, recorded_at, recorded_by, body_question) VALUES (?, ?, ?, ?, ?, ?, ?)',
      task.id, url, pr.repo, pr.number, at, draft ? 'callboard' : by?.id ?? (d['as'] as string | undefined) ?? null, draft && !draft.approved_at ? draft.body_question : approved);
    logEvent(c.db, 'pr', `PR #${pr.number} recorded${had ? ` (replacing #${had.number})` : ''}: ${url}; Callboard watches it`, { task: task.id, participant: by?.id });
  });
  c.out(`PR #${pr.number} recorded for ${task.id}`);
}

/**
 * callboard idea propose: an agent's idea for later work, proposed in the
 * workspace of its own task. The developer accepts or drops it.
 */
function ingestIdea(c: Ctx, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`idea names unknown task "${d['task']}"`);
  refuseClosed(task, 'idea');
  const by = resolveParticipant(c, task, d);
  if (!by) throw new Error(`idea for ${task.id} must come from a session of that task (pass --as <name>); the developer adds ideas with callboard idea add`);
  if (by.task_id !== task.id) throw new Error(`idea for ${task.id} came from ${by.id}, which is not a participant in that task`);
  const title = String(d['title'] ?? '').trim();
  if (!title) throw new Error(`idea for ${task.id} has no title`);
  const note = typeof d['note'] === 'string' ? d['note'] : null;
  if (note && Buffer.byteLength(note) > IDEA_NOTE_LIMIT) throw new Error(`idea for ${task.id} has a note of ${Buffer.byteLength(note)} bytes; the limit is ${IDEA_NOTE_LIMIT}`);
  const n = proposeIdea(c.db, by, title, note);
  c.out(`idea I${n} proposed by ${by.agent_name} on ${task.id}`);
}

/**
 * A report's first line, for attention and the log. The worker's briefing
 * asks for a first line that states the result.
 */
export function reportSummary(text: string, max = 200): string {
  const first = text.split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find((l) => l) ?? '';
  const line = first.replace(/\s+/g, ' ');
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function ingestMessageSignal(c: Ctx, name: string, d: Record<string, unknown>): void {
  const id = ingestMessage(c, d, name);
  c.out(`message X${id} opened on ${String(d['task'])}, for the developer to deliver or decline`);
}

/** What a question rests on, as ask --context or --context-file gave it; null when it gave none. */
function askedContext(d: Record<string, unknown>): string | null {
  const x = d['context'];
  if (typeof x !== 'string' || !x.trim()) return null;
  if (Buffer.byteLength(x) > DOC_LIMIT) throw new Error(`a question's context is larger than ${DOC_LIMIT} bytes`);
  return x.trim();
}

function ingestAsk(c: Ctx, name: string, d: Record<string, unknown>): void {
  // A delegate's question that names no task: its workspace instead (callboard ask --as A).
  if (d['task'] == null && typeof d['workspace'] === 'string') {
    const files = Array.isArray(d['files']) ? (d['files'] as { path?: unknown; text?: unknown }[]) : [];
    if (files.some((f) => typeof f.path !== 'string' || typeof f.text !== 'string')) throw new Error('a question\'s file needs its path and text');
    if (files.some((f) => Buffer.byteLength(f.text as string) > DOC_LIMIT)) throw new Error(`a question's file is larger than ${DOC_LIMIT} bytes`);
    const id = askAsDelegate(c.db, d['workspace'], String(d['as'] ?? ''), String(d['text'] ?? ''), files as { path: string; text: string }[], String(d['at'] ?? now()), askedContext(d));
    c.out(`question Q${id} opened in workspace ${d['workspace']}`);
    return;
  }
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`question names unknown task "${d['task']}"`);
  refuseClosed(task, 'question');
  const text = String(d['text'] ?? '').trim();
  if (!text) throw new Error('question text is empty');
  const context = askedContext(d);
  const by = resolveParticipant(c, task, d);
  if (by && by.task_id !== task.id) {
    throw new Error(`question for ${task.id} came from ${by.id}, which is not a participant in that task`);
  }
  // A question that carries a document: its kind, and the file's text as the asker's ask read it.
  // The spool's own kind is "ask", so the question's travels as question_kind.
  const kind = d['question_kind'] === undefined || d['question_kind'] === null ? null : String(d['question_kind']);
  if (kind !== null && !isQuestionKind(kind)) throw new Error(`question kind "${kind}" is not one of ${QUESTION_KINDS.join(', ')}`);
  const doc = d['doc'] as { path?: unknown; text?: unknown } | undefined;
  if (kind && (typeof doc?.text !== 'string' || typeof doc.path !== 'string')) throw new Error(`a ${kind} question needs the file's text`);
  if (doc && typeof doc.text === 'string' && Buffer.byteLength(doc.text) > DOC_LIMIT) throw new Error(`the ${kind} file is larger than ${DOC_LIMIT} bytes`);
  // A PR body's title, which the developer approves with it.
  const title = kind === 'pr-body' && typeof d['title'] === 'string' && d['title'].trim() ? d['title'].replace(/\s+/g, ' ').trim() : null;
  // The commit a PR body describes: the converged commit of the latest submission. While a revision is under review, the question waits.
  const asked = kind === 'pr-body' ? askedCommit(c, task) : null;
  // One of a converged change waits for this pass to say whether the advisor holds it (settleQuestions).
  const advised = asked?.state === 'open' && asked.ci === true && q.initiative(c.db, task.initiative_id)?.lifecycle === 'active';
  const status = asked?.state === 'empty' ? 'withdrawn' : asked?.state === 'waiting' || advised ? 'waiting' : 'open';
  const r = tx(c.db, () => {
    // A newer PR body replaces one the developer has not answered.
    const replaced = kind === 'pr-body'
      ? all<{ id: number }>(c.db, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status IN ('open', 'waiting')", task.id)
      : [];
    const r = run(
      c.db,
      'INSERT INTO questions (task_id, raised_by, text, status, created_at, kind, commit_sha, text_commit, title, context) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      task.id, by?.id ?? (d['as'] as string) ?? null, text, status, String(d['at'] ?? now()), kind, asked?.commit ?? null, asked?.written ?? null, title, context,
    );
    for (const x of replaced) {
      inheritAdvice(c.db, x.id, r.lastId);
      run(c.db, "UPDATE questions SET status = 'withdrawn' WHERE id = ?", x.id);
      logEvent(c.db, 'question-withdrawn', `Q${x.id} withdrawn: Q${r.lastId} replaces its PR body`, { task: task.id, participant: by?.id });
    }
    if (kind) storeVersion(c.db, r.lastId, 'agent', doc!.text as string, doc!.path as string);
    if (by?.role === 'writer') noteWriterQuestion(c.db, by, r.lastId, launchOf(d));
    logEvent(c.db, 'question', `Q${r.lastId} raised by ${by?.agent_name ?? d['as'] ?? 'unknown'}${kind ? ` (${kind}, ${doc!.path})` : ''}: ${text}`, { task: task.id, participant: by?.id });
    if (status === 'waiting' && !advised) logEvent(c.db, 'question-waiting', `Q${r.lastId} waits: ${asked?.ci ? CI_WAIT(asked.commit!) : "the latest revision's review has not converged; it is raised to you once it does"}`, { task: task.id, participant: by?.id });
    if (status === 'withdrawn') logEvent(c.db, 'question-withdrawn', `Q${r.lastId} withdrawn: ${EMPTY_BODY(task)}`, { task: task.id, participant: by?.id });
    return r;
  });
  c.out(`question Q${r.lastId} ${advised ? 'taken in' : status === 'waiting' ? `waits for ${asked?.ci ? 'CI' : 'convergence'}` : status === 'withdrawn' ? 'withdrawn (no commits)' : 'opened'} on ${task.id}`);
}

/**
 * A session's own question, taken back once events settled it (callboard ask
 * --withdraw): the task goes on, and the item leaves attention. The reason is
 * in the task's log, and answering it says it too. Only a plain question that
 * is still open: a newer PR body replaces an older one, and Callboard's own
 * no-pr decision is not the session's.
 */
function ingestWithdraw(c: Ctx, d: Record<string, unknown>): void {
  const task = q.task(c.db, String(d['task'] ?? ''));
  if (!task) throw new Error(`the withdrawal names unknown task "${String(d['task'])}"`);
  refuseClosed(task, 'withdrawal');
  const by = resolveParticipant(c, task, d);
  if (!by) throw new Error(`a withdrawal for ${task.id} must come from the session that asked (pass --as <name>)`);
  if (by.task_id !== task.id) throw new Error(`withdrawal for ${task.id} came from ${by.id}, which is not a participant in that task`);
  const note = String(d['note'] ?? '').replace(/\s+/g, ' ').trim();
  if (!note) throw new Error('a withdrawal needs its reason (--note)');
  const open = q.openQuestions(c.db, task.id).filter((x) => x.raised_by === by.id && x.kind === null);
  const names = open.map((x) => `Q${x.id}`).join(', ');
  let id = d['question'] == null ? null : Number(d['question']);
  if (id === null) {
    if (!open.length) throw new Error(`${by.agent_name} has no open question on ${task.id} to withdraw`);
    if (open.length > 1) throw new Error(`${by.agent_name} has several open questions: ${names}. Name the one to withdraw: callboard ask --task ${task.id} --withdraw ${`Q${open[0]!.id}`} --note "<why>"`);
    id = open[0]!.id;
  }
  const qn = one<QuestionRow>(c.db, 'SELECT * FROM questions WHERE id = ? AND task_id = ?', id, task.id);
  if (!qn || qn.raised_by !== by.id || qn.kind === 'no-pr') throw new Error(`Q${id} is not ${by.agent_name}'s question on ${task.id}`);
  if (qn.kind === 'pr-body') throw new Error(`Q${id} asks for approval of a PR body: ask again with the new text, which replaces it`);
  if (qn.status === 'withdrawn') return;
  if (!run(c.db, "UPDATE questions SET status = 'withdrawn' WHERE id = ? AND status = 'open'", id).changes) throw new Error(`Q${id} is answered already: the answer arrives in the session`);
  logEvent(c.db, 'question-withdrawn', `Q${id} withdrawn: ${by.agent_name} took it back: ${note.replace(/\.$/, '')}`, { task: task.id, participant: by.id });
  c.out(`question Q${id} withdrawn on ${task.id} by ${by.agent_name}`);
}

type BodySnap = { parts: ParticipantRow[]; converged: Convergence | null };

/**
 * Where a PR-body question stands, from the task's review:
 * - open: the latest submission's review converged on a commit beyond the
 *   base, or the task has no review (no author and reviewer), so nothing
 *   is ever published for it and there is no review to hold;
 * - waiting: a pair task whose latest review has not converged, before the
 *   first submission too, so it never holds that review and is never
 *   approved before one converges;
 *   Or CI has not passed on the converged commit yet, where it runs the
 *   full check (ciHold);
 * - empty: the review converged on a branch with no commits beyond its
 *   base, which gets no PR (the no-pr decision instead): the question is
 *   withdrawn.
 */
function bodyState(c: Ctx, task: TaskRow, snap: BodySnap): 'open' | 'waiting' | 'empty' {
  if (snap.converged) return !hasCommits(task.repo, measuredFrom(c.db, task, snap.converged.commit), snap.converged.commit) ? 'empty' : ciHold(c.db, task, snap.converged)?.beforeBody ? 'waiting' : 'open';
  return reviewed(snap.parts) ? 'waiting' : 'open';
}

/** A task with a review: an author and a reviewer. */
const reviewed = (parts: ParticipantRow[]) => parts.some((p) => p.role === 'author') && parts.some((p) => p.role === 'reviewer');

const EMPTY_BODY = (task: TaskRow) => `${task.branch} has no commits beyond ${task.base}, so there is no PR to open; you decide its close instead`;

/**
 * The commit a PR-body question is asked for: the converged commit when the
 * latest submission's review has converged, else the task's latest converged
 * commit, else none; and where the question stands (bodyState). A thread that
 * cannot be read records none; a pair task's question then waits, for the
 * pass that reads the thread to raise it, and another's is open. written:
 * the commit its text is for, the one under review where one is.
 */
function askedCommit(c: Ctx, task: TaskRow): { commit: string | null; written?: string | null; state: 'open' | 'waiting' | 'empty'; ci?: boolean } {
  try {
    const snap = taskSnapshot(c, task);
    const commit = snap.converged?.commit ?? latestConverged(snap.rounds)?.commit ?? null;
    return { commit, written: snap.converged ? commit : snap.submissions.at(-1)?.commit ?? commit, state: bodyState(c, task, snap), ci: snap.converged !== null };
  } catch {
    return { commit: null, state: reviewed(q.participantsOf(c.db, task.id)) ? 'waiting' : 'open' };
  }
}

/** What a PR-body question whose review converged waits for, where CI runs the full check. */
const CI_WAIT = (commit: string) => `CI has not passed on ${commit.slice(0, 10)}, the converged commit; it is raised to you once it does`;

/** Why a waiting PR-body question is not before the developer yet, and when it comes back. */
export function bodyWait(c: Ctx, task: TaskRow, qn: QuestionRow): string {
  const { converged } = taskSnapshot(c, task);
  const age = converged && !ciHold(c.db, task, converged) ? textToRenew(c, task, qn, converged) : null;
  if (age) {
    return `its text was written for commit ${age.written.slice(0, 10)}, ${ageWords(age)}. Callboard asked its author to bring it up to date with ${age.now.slice(0, 10)}, and the new text comes to you as a question of its own`;
  }
  if (heldByAdvice(qn)) return adviceWait(c.db, qn);
  return converged && ciHold(c.db, task, converged)
    ? `CI has not passed on ${converged.commit.slice(0, 10)}, the converged commit, so its PR body is not before you yet. It comes back once CI passes, or once a full check of that commit is recorded here`
    : `the review of ${task.id}'s latest revision has not converged, so its PR body is not before you yet. It comes back once that review converges`;
}

/**
 * A waiting PR body whose change moved on since its text was written, which
 * its author brings up to date before the developer reads it: they ask again,
 * with the new text or the same one, and that question replaces this one.
 * Null when the change is as it was, and when nobody would prompt the author
 * (delivery is off, the task is parked, or the text is not the author's), or
 * once the developer approved an edited text that the advisor still checks:
 * the developer then has it as it is, and is told its age (ageLine).
 */
function textToRenew(c: Ctx, task: TaskRow, qn: QuestionRow, converged: Convergence): TextAge | null {
  if (qn.status !== 'waiting' || !delivers(c.db, task) || deferring(task)) return null;
  if (!qn.raised_by || q.participant(c.db, qn.raised_by)?.role !== 'author' || !seenFresh(c.db, task, converged.round.n)) return null;
  if (approvalUnderWay(c.db, qn.id)) return null;
  const age = textAge(c.db, task, qn, converged.commit);
  return outdated(age) ? age : null;
}

/** Makes a waiting PR body's question one for the converged commit. For another than it was last raised for, that is news, so it is pushed again (src/notify.ts). */
function asksFor(c: Ctx, qn: QuestionRow, commit: string): void {
  if (qn.commit_sha === commit) return;
  run(c.db, 'DELETE FROM notified WHERE key = ?', `decision:Q${qn.id}`);
  const written = qn.text_commit ?? qn.commit_sha;
  run(c.db, 'UPDATE questions SET text_commit = ?, commit_sha = ? WHERE id = ?', written, commit, qn.id);
  Object.assign(qn, { text_commit: written, commit_sha: commit });
}

/** Whether Callboard sends the author what follows a converged round: one it saw before it sent these was followed up by hand. */
function seenFresh(db: DB, task: TaskRow, round: number): boolean {
  const seen = one<{ seen_at: string }>(db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', task.id, round)?.seen_at;
  return !!seen && seen >= followUpsSince(db);
}

/**
 * An approval is for the revision the developer saw: one that a newer
 * revision overtook before it took effect counts no more, and a question of
 * its own asks them again, with their text and what they chose (heldApproval).
 * None does where a later PR body was asked for since.
 */
function lapseApprovals(c: Ctx, task: TaskRow): void {
  const { db } = c;
  for (const qn of lapsedApprovals(db, task.id)) {
    tx(db, () => {
      const later = one<{ id: number }>(db, "SELECT id FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status != 'withdrawn' AND id > ? ORDER BY id DESC LIMIT 1", task.id, qn.id);
      run(db, "UPDATE questions SET status = 'withdrawn', lapsed_doc = approved_doc, approved_doc = NULL WHERE id = ?", qn.id);
      const why = `you approved it for ${qn.commit_sha!.slice(0, 10)}, and its author submitted a newer revision, ${newerRevision(db, task.id, qn.commit_sha)!.slice(0, 10)}, before that took effect`;
      const answer = one<{ id: number; to_participant: string }>(db, "SELECT id, to_participant FROM handoffs WHERE task_id = ? AND trigger_key = ? AND status = 'pending'", task.id, `answer:Q${qn.id}`);
      if (answer) {
        run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: ${why}`, answer.id);
        logEvent(db, 'handoff-cancelled', `H${answer.id} answer: ${why}`, { task: task.id, participant: answer.to_participant });
      }
      if (later) return logEvent(db, 'question-withdrawn', `Q${qn.id} withdrawn: ${why}; Q${later.id} came after it`, { task: task.id });
      const r = run(db, "INSERT INTO questions (task_id, raised_by, text, status, created_at, kind, commit_sha, text_commit, title, context, again_for) VALUES (?, ?, ?, 'waiting', ?, 'pr-body', ?, ?, ?, ?, ?)",
        task.id, qn.raised_by, qn.text, now(), qn.commit_sha, qn.text_commit, qn.title, qn.context, qn.id);
      const [asked, ...versions] = q.documents(db, qn.id);
      const mine = versions.find((v) => v.id === qn.approved_doc);
      for (const v of mine ? [asked!, mine] : [asked!]) storeVersion(db, r.lastId, v.by as 'agent' | 'developer', v.text, v.source);
      logEvent(db, 'question-withdrawn', `Q${qn.id} withdrawn: ${why}; Q${r.lastId} asks you again once the review converges`, { task: task.id });
      c.out(`your approval of Q${qn.id} on ${task.id} was for an older revision: Q${r.lastId} asks again`);
    });
  }
}

/**
 * Keeps each unanswered PR-body question where bodyState puts it: one that
 * waits is raised when the review converges, for its commit, unless its author has to renew its text first (textToRenew); one still
 * unanswered goes back to waiting when a newer revision is submitted, so it
 * never holds that review. What neither a review nor CI holds may
 * wait for the advisor (adviceOpens). At a convergence with no commits beyond the
 * base, or once the PR merged with no approved text, it is withdrawn. A no-pr decision that no longer fits the task (a
 * newer submission, a later convergence, commits, or a PR) is withdrawn too.
 */
function settleQuestions(c: Ctx, task: TaskRow, snap: TaskSnapshot): void {
  lapseApprovals(c, task);
  const state = bodyState(c, task, snap);
  const converged = snap.converged;
  // Whether the advisor reads this convergence is known before its question asks.
  if (state === 'open' && converged) whenAnswered(() => readDue(c, task, snap));
  const pr = q.pr(c.db, task.id);
  const merged = pr?.state === 'MERGED' && unapproved(c.db, pr) ? pr : null;
  for (const qn of all<QuestionRow>(c.db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status IN ('open', 'waiting') ORDER BY id", task.id)) {
    const before = qn.advice;
    if (merged) {
      run(c.db, "UPDATE questions SET status = 'withdrawn' WHERE id = ?", qn.id);
      logEvent(c.db, 'question-withdrawn', `Q${qn.id} withdrawn: PR #${merged.number} merged before you approved its title and body`, { task: task.id });
      c.out(`question Q${qn.id} withdrawn on ${task.id}`);
    } else if (state === 'empty') {
      run(c.db, "UPDATE questions SET status = 'withdrawn' WHERE id = ?", qn.id);
      logEvent(c.db, 'question-withdrawn', `Q${qn.id} withdrawn: ${EMPTY_BODY(task)}`, { task: task.id });
      c.out(`question Q${qn.id} withdrawn on ${task.id}`);
    } else if (state === 'open' && qn.status === 'waiting') {
      // A text the change moved past goes back first: the advisor reads the one that replaces it.
      if (converged && textToRenew(c, task, qn, converged)) {
        adviceTakenBack(c.db, qn);
        continue;
      }
      if (converged) asksFor(c, qn, converged.commit);
      if (converged && !adviceOpens(c, task, qn)) {
        const wait = `Q${qn.id} waits for the ${qn.advice === 'author' ? "author's answers to the advisor's points" : 'advisor'}`;
        if (qn.advice !== before) {
          logEvent(c.db, 'question-waiting', wait, { task: task.id });
          c.out(`question ${wait}`);
        }
        continue;
      }
      run(c.db, "UPDATE questions SET status = 'open' WHERE id = ? AND status = 'waiting'", qn.id);
      logEvent(c.db, 'question-raised', converged
        ? `Q${qn.id} raised: the review converged at round ${converged.round.n} (commit ${converged.commit.slice(0, 10)})${ciDecides(c.db, task) ? ', and nothing waits on CI' : ''}`
        : `Q${qn.id} raised: the task has no review to wait for`, { task: task.id });
      c.out(`question Q${qn.id} raised on ${task.id}`);
      offer(c.db, qn);
    } else if (state === 'waiting' && qn.status === 'waiting') {
      adviceTakenBack(c.db, qn);
    } else if (state === 'waiting' && qn.status === 'open') {
      adviceTakenBack(c.db, qn);
      run(c.db, "UPDATE questions SET status = 'waiting' WHERE id = ? AND status = 'open'", qn.id);
      logEvent(c.db, 'question-waiting', `Q${qn.id} waits: ${converged ? CI_WAIT(converged.commit) : 'a newer revision is under review; it is raised to you again once that review converges'}`, { task: task.id });
      c.out(`question Q${qn.id} waits on ${task.id}`);
    } else if (state === 'open' && converged && qn.commit_sha && qn.commit_sha !== converged.commit) {
      // Callboard accepted a commit itself, with no review for the question to wait for: a stacked task's clean rebase, or an editor's notes taken.
      // One that waits keeps the commit you were last shown it for: back for another, it is news.
      const renew = textToRenew(c, task, { ...qn, status: 'waiting' }, converged);
      if (!renew) {
        run(c.db, "UPDATE questions SET text_commit = COALESCE(text_commit, commit_sha), commit_sha = ? WHERE id = ? AND status = 'open'", converged.commit, qn.id);
        offer(c.db, { ...qn, commit_sha: converged.commit });
        continue;
      }
      adviceTakenBack(c.db, qn);
      run(c.db, "UPDATE questions SET status = 'waiting' WHERE id = ? AND status = 'open'", qn.id);
      logEvent(c.db, 'question-waiting', `Q${qn.id} waits: its text was written for commit ${renew.written.slice(0, 10)}, ${ageWords(renew)}; its author is asked to bring it up to date`, { task: task.id });
    } else if (qn.status === 'open') offer(c.db, qn);
  }
  for (const qn of all<QuestionRow>(c.db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'no-pr' AND status = 'open'", task.id)) {
    const why = noPrStale(c.db, task, qn, converged);
    if (!why) continue;
    run(c.db, "UPDATE questions SET status = 'withdrawn' WHERE id = ?", qn.id);
    logEvent(c.db, 'question-withdrawn', `Q${qn.id} withdrawn: ${why}`, { task: task.id });
    c.out(`question Q${qn.id} withdrawn on ${task.id}`);
  }
}

/**
 * Why a no-pr decision no longer fits its task, or null while it does: it
 * stands for one converged review round of a branch with no commits beyond
 * its base and no PR.
 */
export function noPrStale(db: DB, task: TaskRow, qn: QuestionRow, converged: Convergence | null): string | null {
  if (q.pr(db, task.id)) return `${task.id} has a PR now`;
  if (!converged) return `a newer revision of ${task.branch} is under review`;
  if (qn.round !== null && converged.round.n !== qn.round) return `the review converged again since, at round ${converged.round.n}`;
  if (hasCommits(task.repo, measuredFrom(db, task, converged.commit), converged.commit)) return `${task.branch} has commits beyond ${task.base} now`;
  return null;
}

// ---------------------------------------------------------------- launches

function hookEvidence(db: DB, launchId: number): HookEvidence[] {
  return all<{ event: string; session_id: string | null; payload: string }>(
    db, 'SELECT event, session_id, payload FROM hook_events WHERE launch_id = ? ORDER BY at, spool_name', launchId,
  ).map((r) => {
    const p = JSON.parse(r.payload) as { transcript_path?: string | null; nonces?: string[] };
    return { event: r.event, sessionId: r.session_id, transcriptPath: p.transcript_path ?? null, nonces: p.nonces ?? [] };
  });
}

/**
 * The rollout in a launch's Codex profile, started since the launch, that
 * carries its nonce: Codex writes the first prompt there as it takes it. A
 * subagent the session spawned may carry the nonce too, and is left out; one
 * that cannot yet say whose it is comes back as unknown.
 */
function codexRolloutOf(p: ParticipantRow, launch: LaunchRow): { file: string; sessionId: string; source: RolloutSource; nonce: string } | null {
  const profile = resolve(p.profile);
  const nonce = `[callboard launch L${launch.id}]`;
  const root = join(profile, 'sessions');
  const t0 = Date.parse(launch.requested_at) - 60_000;
  const days = new Set<string>();
  for (const t of [t0, nowMs()]) {
    const d = new Date(t);
    days.add(join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')));
  }
  for (const day of days) {
    if (!existsSync(day)) continue;
    for (const f of readdirSync(day)) {
      const m = /-([0-9a-f-]{36})\.jsonl$/.exec(f);
      if (!m) continue;
      const file = join(day, f);
      // Only inside the profile, as the filesystem resolves it.
      if (!inside(file, profile)) continue;
      const source = rolloutSource(file);
      if (source === 'subagent') continue;
      if (readFileSync(file, 'utf8').includes(nonce)) return { file, sessionId: m[1]!, source, nonce };
    }
  }
  return null;
}

/**
 * Whether a launch's session took its first prompt, so that it may have acted
 * on it: a hook event besides its session's start and end, or, for Codex,
 * which reports nothing before its first turn ends or asks for approval, a
 * rollout with the prompt in it. One that cannot yet say whose it is counts:
 * a caller that starts the work again must not do so on a doubt.
 */
export function tookPrompt(db: DB, launch: LaunchRow): boolean {
  if (one(db, "SELECT 1 FROM hook_events WHERE launch_id = ? AND event NOT IN ('SessionStart', 'SessionEnd')", launch.id)) return true;
  const p = q.participant(db, launch.participant_id);
  return p?.harness === 'codex' && !!codexRolloutOf(p, launch);
}

/** Look for the session's own record under the profile when hooks are missing. */
function scanForSession(p: ParticipantRow, launch: LaunchRow): { sessionId: string; how: string } | null {
  const profile = resolve(p.profile);
  if (p.harness === 'codex') {
    const r = codexRolloutOf(p, launch);
    // A rollout that cannot yet say whose it is holds the scan until it can.
    return r && r.source === 'session' ? { sessionId: r.sessionId, how: `found rollout ${r.file} carrying ${r.nonce}` } : null;
  }
  if (p.harness === 'agy') {
    // agy names its session itself, so only its first prompt says which launch a transcript is of.
    const found = findAgyTranscript(profile, launch.id, Date.parse(launch.requested_at) - 60_000);
    return found && { sessionId: found.conversation, how: `found transcript ${found.path} carrying [callboard launch L${launch.id}]` };
  }
  if (!launch.harness_session) return null;
  const projects = join(profile, 'projects');
  if (!existsSync(projects)) return null;
  for (const dir of readdirSync(projects)) {
    const f = join(projects, dir, `${launch.harness_session}.jsonl`);
    if (existsSync(f)) return { sessionId: launch.harness_session, how: `found transcript ${f}` };
  }
  return null;
}

function confirm(c: Ctx, launch: LaunchRow, p: ParticipantRow, sessionId: string, how: string, tag: string | null): void {
  tx(c.db, () => {
    run(c.db, "UPDATE launches SET status = 'confirmed', harness_session = ?, cause = NULL, resolved_at = ? WHERE id = ?", sessionId, now(), launch.id);
    run(
      c.db,
      "UPDATE participants SET status = 'running', verified = 1, harness_session = ?, adapter_ref = ?, adapter_tag = COALESCE(?, adapter_tag), last_seen_at = ? WHERE id = ?",
      sessionId, launch.adapter_ref, tag, now(), p.id,
    );
    logEvent(c.db, 'launch-confirmed', `L${launch.id} ${p.role} ${p.harness} session ${sessionId}: ${how}`, { task: p.task_id, participant: p.id });
    otherThreadHold(c, launch, p, sessionId);
    if (p.role === 'advisor') noteStarted(c.db, p);
  });
  c.out(`launch L${launch.id} confirmed (${p.id})`);
}

/**
 * A hold rebuilt from the events of this launch that may hold (eligible, a
 * condition on hook_events) since the last release: it began at the first
 * of them (hold_since, which tells whose typing caused it) and its latest is
 * the last; with none, it is dropped. Nothing changes without a hold.
 */
function rebuildHold(c: Ctx, launch: LaunchRow, p: ParticipantRow, eligible: string, args: string[], why: string): void {
  if (!typedHold(c.db, p)) return;
  const since = p.released_at ?? '';
  const own = all<{ spool_name: string; at: string; hold_from: string }>(c.db,
    `SELECT spool_name, at, COALESCE(json_extract(payload, '$.hold_from'), at) AS hold_from FROM hook_events
     WHERE launch_id = ? AND at > ? AND json_extract(payload, '$.released') IS NULL AND (${eligible}) ORDER BY at, spool_name`, launch.id, since, ...args);
  if (own.length) {
    run(c.db, 'UPDATE participants SET typed_at = ?, typed_hook = ?, hold_since = ? WHERE id = ?', own.at(-1)!.at, own.at(-1)!.spool_name, own[0]!.hold_from, p.id);
    return;
  }
  run(c.db, 'UPDATE participants SET typed_at = NULL, typed_hook = NULL, hold_since = NULL WHERE id = ?', p.id);
  logEvent(c.db, 'released', `${p.agent_name}'s hold dropped: ${why}`, { task: p.task_id, participant: p.id });
}

/**
 * A hold taken before the launch's thread was known counts every thread's
 * typed prompt that is not a known subagent's. At confirmation, when
 * another thread's typed prompt is among them, the hold is rebuilt from the
 * session's own: its thread's typed prompts and delegates' messages.
 */
function otherThreadHold(c: Ctx, launch: LaunchRow, p: ParticipantRow, sessionId: string): void {
  if (p.harness !== 'codex' || !typedHold(c.db, p)) return;
  const other = one(c.db,
    `SELECT 1 FROM hook_events WHERE launch_id = ? AND event = 'agent-turn-complete' AND session_id IS NOT NULL AND session_id <> ?
       AND json_extract(payload, '$.typed') = 1 AND at > ?`, launch.id, sessionId, p.released_at ?? '');
  if (!other) return;
  rebuildHold(c, launch, p,
    "event = 'said' OR (event = 'agent-turn-complete' AND json_extract(payload, '$.typed') = 1 AND (session_id IS NULL OR session_id = ?))",
    [sessionId], `the prompts that caused it were another thread's, not the session's ${sessionId}`);
}

function setLaunch(c: Ctx, launch: LaunchRow, p: ParticipantRow, status: string, cause: string, participantStatus: string): void {
  if (launch.status === status && launch.cause === cause) return;
  tx(c.db, () => {
    run(c.db, 'UPDATE launches SET status = ?, cause = ? WHERE id = ?', status, cause, launch.id);
    run(c.db, 'UPDATE participants SET status = ?, verified = 0 WHERE id = ?', participantStatus, p.id);
    logEvent(c.db, `launch-${status}`, `L${launch.id} ${p.role} ${p.harness}: ${cause}`, { task: p.task_id, participant: p.id });
    if (status === 'failed') pauseStart(c.db, launch.id);
  });
  c.out(`launch L${launch.id} ${status}: ${cause}`);
}

/** How the cause of a launch whose harness never took its first turn starts: the advisor starts such a session again (src/advisor.ts). */
export const NOT_STARTED = 'it did not start: ';

/** How long an advisor's launch may go with no sign that it runs (no hook, and no record of its session) before a pass gives it up. */
export const GIVE_UP_AFTER_MS = 10 * 60_000;

/** Ends the session of a launch that did not start, which is still open, and then fails the launch: with no answer from tmux nothing is recorded, so its work goes to no other session yet. */
function failUnstarted(c: Ctx, launch: LaunchRow, p: ParticipantRow, why: string): void {
  if (c.adapter.inspect(launch.adapter_ref)?.launchId === launch.id) c.adapter.kill(launch.adapter_ref);
  setLaunch(c, launch, p, 'failed', `${NOT_STARTED}${why}`, 'failed');
}

function lastLines(screen: string, n = 6): string {
  return screen.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim() && !/^Pane is dead/.test(l)).slice(-n).join(' | ');
}

export function reconcileLaunches(c: Ctx): void {
  const open = all<LaunchRow>(c.db, "SELECT * FROM launches WHERE status IN ('requested', 'started', 'unconfirmed', 'ambiguous') ORDER BY id");
  const timeout = launchTimeout(c.db);
  for (const launch of open) {
    // callboard start takes no tick lock: while it still asks tmux for the session, the launch is its to record.
    if (launch.status === 'requested' && launcherRuns(launch)) continue;
    const p = q.participant(c.db, launch.participant_id)!;
    const info = c.adapter.inspect(launch.adapter_ref);

    if (launch.status === 'requested') {
      // Callboard stopped between asking the adapter and recording the result.
      if (!info) {
        setLaunch(c, launch, p, 'failed', 'launch was interrupted before a session started; no session exists', 'failed');
        continue;
      }
      if (info.launchId !== launch.id) {
        setLaunch(c, launch, p, 'ambiguous', `a session named ${launch.adapter_ref} exists but carries launch ${info.launchId ?? 'none'}`, 'ambiguous');
        continue;
      }
      tx(c.db, () => {
        run(c.db, "UPDATE launches SET status = 'started', started_at = ? WHERE id = ?", now(), launch.id);
        run(c.db, 'UPDATE participants SET adapter_ref = ?, adapter_tag = ? WHERE id = ?', launch.adapter_ref, info.tag, p.id);
        logEvent(c.db, 'launch-reconciled', `L${launch.id}: interrupted launch matched surviving session ${launch.adapter_ref}`, { task: p.task_id, participant: p.id });
      });
      c.out(`launch L${launch.id} reconciled with surviving session ${launch.adapter_ref}`);
      launch.status = 'started';
    }

    if (!info) {
      setLaunch(c, launch, p, 'failed', 'session is gone', 'failed');
      continue;
    }
    if (!info.alive) {
      setLaunch(c, launch, p, 'failed', `harness exited with status ${info.exitStatus ?? '?'}: ${lastLines(info.screen)}`, 'failed');
      continue;
    }
    if (info.launchId !== launch.id) {
      setLaunch(c, launch, p, 'ambiguous', `session ${launch.adapter_ref} now carries launch ${info.launchId ?? 'none'}`, 'ambiguous');
      continue;
    }

    if (p.harness === 'codex') classifyAgain(c, launch);
    const ev = hookEvidence(c.db, launch.id);
    const sessions = new Set(ev.filter((e) => e.event === 'SessionStart' && e.sessionId).map((e) => e.sessionId));
    if (sessions.size > 1) {
      setLaunch(c, launch, p, 'ambiguous', `launch reported ${sessions.size} different sessions: ${[...sessions].join(', ')}`, 'ambiguous');
      continue;
    }
    const confirmed = confirmStartup(p.harness as HarnessName, p.profile, launch.id, launch.harness_session, ev);
    if (confirmed && 'mismatch' in confirmed) {
      setLaunch(c, launch, p, 'ambiguous', confirmed.mismatch, 'ambiguous');
      continue;
    }
    if (confirmed) {
      confirm(c, launch, p, confirmed.sessionId, confirmed.how, info.tag);
      continue;
    }
    const age = sec(launch.started_at ?? launch.requested_at);
    // agy shows an error it could not start with and stays open. A session with a transcript did start: it may only quote one.
    const error = p.harness === 'agy' ? agyStartupError(info.screen) : null;
    if (error && !scanForSession(p, launch)) {
      failUnstarted(c, launch, p, error);
      continue;
    }
    if (launch.status === 'unconfirmed') {
      // Startup acknowledgment is overdue; reconcile with the harness's own records.
      const found = scanForSession(p, launch);
      if (found) confirm(c, launch, p, found.sessionId, `${found.how} (startup acknowledgment was missing)`, info.tag);
      // Given up only here, right after looking: time alone, as after a paused watcher, says nothing of a session that runs.
      else if (p.role === 'advisor' && age * 1000 > GIVE_UP_AFTER_MS) failUnstarted(c, launch, p, `no sign that it runs ${Math.round(age / 60)}m after it was launched`);
      continue;
    }
    if (age > timeout) {
      const screen = c.adapter.screenLooksIdle(info);
      const why = screen.idle ? 'no startup confirmation' : `no startup confirmation; ${screen.why}`;
      setLaunch(c, launch, p, 'unconfirmed', `${why} after ${Math.round(age)}s (limit ${timeout}s)`, 'unconfirmed');
    }
  }
}

// ---------------------------------------------------------------- participant state

const CLAUDE_STATE: Record<string, string> = {
  SessionStart: 'idle',
  UserPromptSubmit: 'working',
  PreToolUse: 'working',
  PostToolUse: 'working',
  PermissionRequest: 'permission',
  Stop: 'idle',
  SessionEnd: 'exited',
  delivered: 'working',
};

/**
 * The state one hook event puts a session in, or undefined when it says
 * nothing about it. delivered (a handoff) and said (callboard say) are
 * Callboard's own records of typing a prompt in; turn-failed its record of
 * a turn that ended on an error, which no hook says.
 */
export const TURN_FAILED = 'turn-failed';
export function stateOfEvent(harness: string, event: string, payload: string): string | undefined {
  if (event === 'delivered' || event === 'said') return 'working';
  // Callboard's record of a turn that ended on an error, for which Codex runs no notify and Claude Code no Stop hook (src/agents.ts).
  if (event === TURN_FAILED) return 'idle';
  if (harness === 'codex') return event === 'agent-turn-complete' ? 'idle' : event === 'approval-requested' ? 'permission' : undefined;
  if (event === 'Notification') {
    const t = (JSON.parse(payload) as { notification_type?: string }).notification_type;
    return t === 'permission_prompt' ? 'permission' : t === 'idle_prompt' ? 'idle' : undefined;
  }
  return CLAUDE_STATE[event];
}

/**
 * Codex runs its notify program at the end of every thread's turn: a
 * subagent the session spawned (Codex 0.172), or its title generation,
 * reports agent-turn-complete with a thread-id of its own. Only the session's
 * own thread's turn ends are its turns. A condition on hook_events, with its
 * arguments, that keeps only those. Once the launch is confirmed, its thread
 * is known. Before that, a turn end counts only when ingest, or a pass
 * since (classifyAgain), found its thread's rollout to be a session's: the
 * one thread of the launch with one. A subagent's says so, the title
 * generation writes none, and a rollout that cannot yet say leaves the turn
 * end out until it can, as does an event stored before ingest classified
 * threads, until a pass classifies it.
 */
export function ownThread(launch: Pick<LaunchRow, 'id' | 'harness_session'>): { sql: string; args: (string | null)[] } {
  return { sql: ownThreadOf('hook_events', '?'), args: [launch.harness_session, launch.harness_session] };
}

/**
 * ownThread's condition for a query over several launches: h names the
 * hook_events table (or its alias), and session the SQL for the event's
 * launch's harness_session, such as l.harness_session.
 */
export function ownThreadOf(h: string, session: string): string {
  // Null-safe throughout: a NULL here would drop the event from every reader.
  return `NOT COALESCE(${h}.event = 'agent-turn-complete' AND ${h}.session_id IS NOT NULL AND CASE WHEN ${session} IS NOT NULL THEN ${h}.session_id <> ${session}
      ELSE COALESCE(json_extract(${h}.payload, '$.source'), 'unknown') <> 'session' END, 0)`;
}

export function eventState(db: DB, p: ParticipantRow): { state: string; at: string | null } {
  const launch = q.latestLaunch(db, p.id);
  if (!launch) return { state: 'unknown', at: null };
  const own = ownThread(launch);
  const rows = all<{ event: string; at: string; payload: string }>(
    db, `SELECT event, at, payload FROM hook_events WHERE launch_id = ? AND ${own.sql} ORDER BY at, spool_name`, launch.id, ...own.args,
  );
  let state = 'unknown';
  let at: string | null = null;
  for (const r of rows) {
    const s = stateOfEvent(p.harness, r.event, r.payload);
    if (s) {
      state = s;
      at = r.at;
    }
  }
  return { state, at };
}

/**
 * agy runs no hook in a session whose first message went out before its
 * experiments came (1.6.4; docs/agent-harnesses.md), for as long as the
 * session lasts. Such a launch is confirmed from its transcript, and its
 * prompts and turn ends are read from there too, stored as its hooks would
 * have reported them, each once.
 */
function readUnhookedAgy(c: Ctx): void {
  const rows = all<LaunchRow & { profile: string }>(c.db,
    `SELECT l.*, p.profile FROM launches l JOIN participants p ON p.id = l.participant_id
     WHERE p.harness = 'agy' AND p.status = 'running' AND l.status = 'confirmed' AND l.harness_session IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM hook_events h WHERE h.launch_id = l.id AND h.harness = 'agy' AND h.spool_name NOT LIKE 'transcript-%')`);
  for (const l of rows) {
    const path = agyTranscript(l.profile, l.harness_session!);
    let turns: ReturnType<typeof agyTurns>;
    try {
      turns = agyTurns(readFileSync(path, 'utf8'));
    } catch {
      continue; // gone
    }
    for (const t of turns) {
      // The steps of one read share a time; the padded step keeps their order.
      const name = `transcript-L${l.id}-${String(t.step).padStart(6, '0')}`;
      if (one(c.db, 'SELECT 1 FROM hook_events WHERE spool_name = ?', name)) continue;
      ingestHook(c, name, {
        harness: 'agy', launch: l.id, event: t.event, session_id: l.harness_session, transcript_path: path, at: now(),
        nonces: t.nonces, typed: t.typed, internal: t.internal,
      });
    }
  }
}

/** How long after a Codex turn ended its notify may still come (observed: under a second). */
const NOTIFY_LATE_MS = 60_000;

/**
 * Codex runs its notify with every user message of the thread in one
 * argument, and Linux starts no program with one of 128 KiB or more: once a
 * thread's messages pass that, no turn end of it is reported, and the session
 * would read as at work for good (I541). Nor is an interrupted turn's. The
 * rollout has both (Usage.turnEnd): a turn end it gives, with no notify a
 * minute later and still the last of the rollout, is stored as the notify
 * would have reported it.
 */
function readUnnotifiedCodex(c: Ctx): void {
  const rows = all<LaunchRow & { path: string; ended: string }>(c.db,
    `SELECT l.*, u.path, json_extract(u.state, '$.turnEnd') AS ended FROM launches l JOIN participants p ON p.id = l.participant_id JOIN session_usage u ON u.launch_id = l.id
     WHERE p.harness = 'codex' AND p.status = 'running' AND l.status = 'confirmed' AND l.harness_session IS NOT NULL AND json_extract(u.state, '$.turnEnd') <= ?
       AND NOT EXISTS (SELECT 1 FROM hook_events h WHERE h.launch_id = l.id AND h.event = 'agent-turn-complete' AND h.session_id = l.harness_session AND h.at >= json_extract(u.state, '$.turnEnd'))`,
    new Date(nowMs() - NOTIFY_LATE_MS).toISOString());
  for (const l of rows) {
    const session = l.harness_session!;
    // Usage is read every half minute: the rollout as it is now may have a newer turn, which the developer typed, or be out of reach. A later pass decides then.
    const thread = codexThread(l.path, session);
    if (thread?.ended !== l.ended) continue;
    const { said } = thread;
    const messages = judgeThread(said.map((m) => m.text));
    const cursor = one<ThreadCursor>(c.db, 'SELECT judged, head FROM prompt_cursors WHERE launch_id = ? AND session_id = ?', l.id, session);
    // A compacted thread is reported shorter than the rollout has it: then only what came since the last turn end reported is new.
    const last = one<{ at: string | null }>(c.db, "SELECT MAX(at) AS at FROM hook_events WHERE launch_id = ? AND event = 'agent-turn-complete' AND session_id = ?", l.id, session)?.at ?? '';
    const turn = unjudgedFrom(cursor, messages.map((m) => m.chain)).rejudged
      ? judgePrompts(said.filter((m) => m.at > last).map((m) => m.text))
      : { messages };
    ingestHook(c, `rollout-L${l.id}-${l.ended}`, { harness: 'codex', launch: l.id, event: 'agent-turn-complete', session_id: session, at: l.ended, ...turn });
    const p = q.participant(c.db, l.participant_id)!;
    logEvent(c.db, 'turn-end-read', `${p.agent_name} (launch L${l.id}) ended its turn at ${l.ended}, by its rollout: Codex reported no turn end`, { task: p.task_id, participant: p.id });
  }
}

/**
 * When the last turn of a Codex session ended, by its rollout as it is now,
 * if no turn end since is stored: the developer may have typed it, and
 * interrupted it, which Codex does not report. A rollout that cannot be read
 * takes back no turn end usage read there before. It lasts until the notify
 * comes, readUnnotifiedCodex takes the turn, a minute after it ended, or the
 * developer releases the session, which covers what they typed before.
 */
function unjudgedTurnEnd(db: DB, p: ParticipantRow, launch: LaunchRow): string | null {
  const session = launch.harness_session!;
  // Usage is read at a pass's end: a session confirmed in this one has no row yet, and its rollout is looked up.
  const file = sessionFiles(db, launch, p)[0];
  const thread = file ? codexThread(file.path, session) : null;
  const ended = thread ? thread.ended
    : one<{ ended: string | null }>(db, "SELECT json_extract(state, '$.turnEnd') AS ended FROM session_usage WHERE launch_id = ?", launch.id)?.ended;
  if (!ended || (p.dev_released_at && ended <= p.dev_released_at)) return null;
  return one(db, "SELECT 1 FROM hook_events WHERE launch_id = ? AND event = 'agent-turn-complete' AND session_id = ? AND at >= ?", launch.id, session, ended) ? null : ended;
}

export function refreshParticipants(c: Ctx): void {
  readUnhookedAgy(c);
  readUnnotifiedCodex(c);
  const parts = all<ParticipantRow>(c.db, "SELECT * FROM participants WHERE status IN ('running', 'offline')");
  for (const p of parts) {
    const info = p.adapter_ref ? c.adapter.inspect(p.adapter_ref) : null;
    let state: string;
    let status = p.status;
    if (!info || info.tag !== p.adapter_tag) {
      state = 'exited';
      status = 'offline';
    } else if (!info.alive) {
      state = 'exited';
      status = 'offline';
    } else {
      // One started before places were kept, or whose start tmux did not answer.
      if (info.place) run(c.db, 'UPDATE launches SET place = ? WHERE id = ? AND place IS NULL', info.place, info.launchId);
      const ev = eventState(c.db, p);
      const screen = c.adapter.screenLooksIdle(info);
      state = ev.state;
      if (!screen.idle && /dialog|permission/.test(screen.why)) state = 'permission';
      else if (!screen.idle && /working/.test(screen.why)) state = 'working';
      else if (screen.why === TOO_NARROW && state === 'idle') state = 'unknown'; // A turn Callboard did not start may run (busyUnaccounted).
      status = 'running';
    }
    if (state !== p.state || status !== p.status) {
      run(c.db, 'UPDATE participants SET state = ?, status = ?, state_at = ?, last_seen_at = CASE WHEN ? = \'exited\' THEN last_seen_at ELSE ? END WHERE id = ?',
        state, status, now(), state, now(), p.id);
      if (status !== p.status) logEvent(c.db, `participant-${status}`, `${p.id} is ${status}`, { task: p.task_id, participant: p.id });
    } else if (status === 'running') {
      run(c.db, 'UPDATE participants SET last_seen_at = ? WHERE id = ?', now(), p.id);
    }
  }
}

/**
 * Every check that must pass before Callboard types into a session. The
 * last one reads the screen twice, the session's settle time apart, so it
 * sleeps; `settle: false` leaves it out, for a view or a pass that only
 * says whether a session looks ready (a session idle by its hooks, in the
 * launch it records): typing still makes the full check.
 */
export function deliverable(c: Ctx, p: ParticipantRow, o: { settle?: boolean } = {}): { ok: boolean; why: string } {
  if (p.status === 'external') return { ok: false, why: `${p.agent_name} was not launched by Callboard; relay by hand` };
  if (p.status !== 'running') return { ok: false, why: `${p.agent_name} is ${p.status}` };
  if (!p.verified || !p.harness_session) return { ok: false, why: `${p.agent_name} is not verified` };
  const launch = q.latestLaunch(c.db, p.id);
  if (!launch || launch.status !== 'confirmed' || launch.adapter_ref !== p.adapter_ref) return { ok: false, why: `${p.agent_name} has no confirmed launch` };
  const held = typedHold(c.db, p);
  if (held) return { ok: false, why: `${p.agent_name} was typed into at ${held.at} (${held.event}); Callboard will not type into it until: ${releaseCommand(c.db, p)}` };
  const ev = eventState(c.db, p);
  if (ev.state !== 'idle') return { ok: false, why: `${p.agent_name} is ${ev.state === 'unknown' ? 'in an unknown state' : ev.state}` };
  if (c.stuck?.()) return { ok: false, why: NOT_ANSWERING };
  if (o.settle === false) {
    const info = unlessStuck(() => c.adapter.status(p.adapter_ref!), 'stuck' as const);
    if (info === 'stuck') return { ok: false, why: NOT_ANSWERING };
    if (!info || info.tag !== p.adapter_tag) return { ok: false, why: `${p.agent_name}'s session ${p.adapter_ref} was replaced or is gone` };
    if (info.launchId !== launch.id) return { ok: false, why: `${p.adapter_ref} carries a different launch` };
    return { ok: true, why: 'idle by its hooks' };
  }
  const settled = unlessStuck(() => c.adapter.settledIdle(p.adapter_ref!), null);
  if (!settled) return { ok: false, why: NOT_ANSWERING };
  if (!settled.info || settled.info.tag !== p.adapter_tag) return { ok: false, why: `${p.agent_name}'s session ${p.adapter_ref} was replaced or is gone` };
  if (settled.info.launchId !== launch.id) return { ok: false, why: `${p.adapter_ref} carries a different launch` };
  if (!settled.idle) return { ok: false, why: `${p.agent_name}: ${settled.why}` };
  // Last, so that it reads the rollout as late as it can.
  const ended = p.harness === 'codex' && launch.harness_session ? unjudgedTurnEnd(c.db, p, launch) : null;
  if (ended) return { ok: false, why: `${p.agent_name} had a turn that ended at ${ended}, which Codex did not report; Callboard types nothing there until it has read who typed it, about a minute after it ended, or until: ${releaseCommand(c.db, p)}` };
  return { ok: true, why: 'idle at input' };
}

// ---------------------------------------------------------------- tasks

function assigned(p: ParticipantRow | undefined, parts: ParticipantRow[]): Assigned | null {
  if (!p) return null;
  const shared = parts.some((o) => o.id !== p.id && o.agent_name === p.agent_name);
  return { participantId: p.id, agentName: p.agent_name, profile: p.profile, harness: p.harness, ...(shared ? { shared } : {}) };
}

/** The task whose branch a stacked task builds on, for its sessions' prompts. */
function belowCtx(db: DB, t: TaskRow): P.TaskCtx['below'] {
  const on = belowBranch(db, t);
  const cut = on && cutOf(db, t, t.branch);
  return on && cut ? { task: on.id, title: on.title, branch: on.branch, cut } : null;
}

export function taskCtx(db: DB, t: TaskRow): P.TaskCtx {
  const ini = q.initiative(db, t.initiative_id)!;
  return { taskId: t.id, title: t.title, initiative: ini.name, goal: ini.goal, branch: t.branch, base: t.base, baseRef: measuredRef(db, t, t.branch), below: belowCtx(db, t), brief: t.brief, prefs: prefsForTask(db, t), docs: docsCtx(db, t), journal: keepsJournal(t.repo, t.base, t.branch), pair: hasAuthor(db, t.id), check: taskCheckCommand(t.repo, t.branch, t.base), ci: hasAuthor(db, t.id) && ciDecides(db, t) ? { quick: scopeDeclAt(t.repo, t.base) !== null } : null, scheduled: scheduledCtx(db, t.id), bridge: bridgeVersion(t.repo) };
}

/**
 * The Developer preferences section a session last received from Callboard:
 * in its briefing, or appended to a later handoff sent to that same launch.
 * Null when it received none (an external session, or one launched before
 * preferences existed). A handoff counts for the launch it was sent to, not
 * by timestamp: a send recovered after a crash is stamped sent at recovery,
 * which can be after a relaunch. Among one launch's handoffs the last send
 * attempt wins; a resend restamps sending_at.
 */
export function prefsReceived(db: DB, p: ParticipantRow): string | null {
  const launch = q.latestLaunch(db, p.id);
  if (!launch) return null;
  const h = one<{ prefs: string }>(db,
    "SELECT prefs FROM handoffs WHERE to_participant = ? AND launch_id = ? AND status = 'sent' AND prefs IS NOT NULL ORDER BY sending_at DESC, id DESC LIMIT 1",
    p.id, launch.id);
  return h ? h.prefs : launch.prefs;
}

/** The Developer preferences section a task's sessions get, in their briefing or appended to a handoff. */
export function prefsSection(db: DB, task: TaskRow): string {
  return renderPrefs(prefsForTask(db, task), {
    journal: keepsJournal(task.repo, task.base, task.branch), pair: hasAuthor(db, task.id), branch: task.branch, scheduled: !!runOfTask(db, task.id),
  });
}

/** The section to append to a prompt for this session now, or null when it already has the current one. */
function prefsDue(db: DB, task: TaskRow, p: ParticipantRow): string | null {
  const section = prefsSection(db, task);
  return prefsReceived(db, p) === section ? null : section;
}

/** The exact text a handoff carried (or will carry): its prompt and any preferences appended when sent. */
export function handoffText(h: { prompt: string; prefs: string | null }): string {
  return h.prefs === null ? h.prompt : `${h.prompt}\n\n${prefsUpdate(h.prefs)}`;
}

export function partCtx(p: ParticipantRow): P.PartCtx {
  return { role: p.role, agentName: p.agent_name, worktree: p.worktree, context: JSON.parse(p.context_json) as string[] };
}

/** Records each round once, with whether a draft PR may open on it: a setting turned on, or no longer overridden, later publishes nothing that had converged. */
function recordRounds(c: Ctx, task: TaskRow, rounds: Round[]): void {
  for (const r of rounds) {
    const prev = one<{ hash: string }>(c.db, 'SELECT hash FROM rounds WHERE task_id = ? AND n = ?', task.id, r.n);
    if (!prev) {
      run(c.db, 'INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, written, seen_at, draft_ok) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        task.id, r.n, r.agent, r.role, r.verdict, r.commit, r.hash, r.written, now(), draftAtConvergence(c.db, task, { fresh: true }) ? 1 : 0);
      logEvent(c.db, 'round', `round ${r.n} by ${r.agent} as ${r.role}${r.verdict ? ` (verdict ${r.verdict})` : ''} at ${r.commit.slice(0, 10)}`, { task: task.id });
    } else if (prev.hash !== r.hash) {
      logEvent(c.db, 'round-changed', `round ${r.n} content changed after Callboard first read it`, { task: task.id });
      run(c.db, 'UPDATE rounds SET hash = ? WHERE task_id = ? AND n = ?', r.hash, task.id, r.n);
    }
  }
}

/**
 * Whether any session has started for the task: one of its participants is
 * past planned, a launch was ever requested for one (a reopened task's roles
 * are planned again, but it has started before), or one's launch waits for
 * memory (the developer started it; the gate holds it, so it is not queued).
 */
export function hasStarted(db: DB, parts: ParticipantRow[]): boolean {
  return parts.some((p) => p.status !== 'planned' || !!q.latestLaunch(db, p.id)
    || !!one(db, 'SELECT 1 AS x FROM launch_waits WHERE participant_id = ?', p.id));
}

/**
 * The questions that hold a task: a PR body to approve, or the decision on a
 * branch with no commits, is about publishing, not the review, so it never
 * holds a review (a PR body is raised only once the latest submission's
 * review has converged, and waits while a newer one is under review).
 */
export function holdingQuestions(db: DB, taskId: string): { id: number; text: string }[] {
  return q.openQuestions(db, taskId).filter((x) => x.kind !== 'pr-body' && x.kind !== 'no-pr').map((x) => ({ id: x.id, text: x.text }));
}

/**
 * cap: the reviewer-round cap in effect, and where it came from; null for a solo task, which has no review.
 * converged: the converged round of the latest submission, whatever question is open; null while a review is under way, and once one converged on a plan.
 */
export interface TaskSnapshot { rounds: Round[]; prediction: Prediction; bridge: number; parts: ParticipantRow[]; /** The submissions a reviewer has to see (settleCarries): the ones that carried a convergence over are in converged.carried. */ submissions: SubmissionRef[]; solo: boolean; cap: RoundCap | null; converged: Convergence | null }

/** Each connection's last snapshot of each task, with the key it was taken at. */
const snapshots = new WeakMap<DB, Map<string, { key: string; value: TaskSnapshot }>>();

/**
 * Everything a task's snapshot depends on, as one string, or null when the
 * thread cannot be trusted unchanged (threadSignature: outside a pass, a
 * file too fresh, or a format read through the bridge's command).
 * The database: data_version moves when another connection commits,
 * total_changes when this one writes. The task's row as the caller passed
 * it. The thread: where its store is, the bridge format, each round file's
 * stamp and each claim, or, for a thread trusted only for the current
 * pass, that pass. The snapshot reads nothing else; prediction does not
 * read the clock.
 */
function snapshotKey(db: DB, task: TaskRow): string | null {
  // A solo task has no review thread, and its snapshot reads no bridge (takeSnapshot): its key reads none either.
  const solo = !!one(db, "SELECT 1 AS x FROM participants WHERE task_id = ? AND role = 'worker'", task.id);
  const thread = solo ? 'solo' : threadSignature(task.repo, task.branch);
  if (thread === null) return null;
  const dv = one<{ data_version: number }>(db, 'PRAGMA data_version')!.data_version;
  const tc = one<{ n: number }>(db, 'SELECT total_changes() AS n')!.n;
  return `${dv} ${tc}\n${JSON.stringify(task)}\n${thread}`;
}

/** A copy a caller may change without changing what another caller gets. */
function copySnapshot(s: TaskSnapshot): TaskSnapshot {
  return {
    ...s,
    rounds: s.rounds.map((r) => ({ ...r })),
    prediction: structuredClone(s.prediction),
    parts: s.parts.map((p) => ({ ...p })),
    submissions: s.submissions.map((x) => ({ ...x })),
    cap: s.cap && { ...s.cap },
    converged: structuredClone(s.converged),
  };
}

/**
 * The task's rounds, participants, submissions, and predicted turn. A board
 * build or a watcher pass asks for one task's snapshot from several places;
 * while nothing it depends on has changed (snapshotKey), the last one is
 * returned again, so a build reads each thread at most once, and not at all
 * when no round file changed since the last.
 */
export function taskSnapshot(c: Ctx, task: TaskRow): TaskSnapshot {
  let memo = snapshots.get(c.db);
  if (!memo) snapshots.set(c.db, (memo = new Map()));
  const key = snapshotKey(c.db, task);
  const kept = memo.get(task.id);
  if (key !== null && kept?.key === key) return copySnapshot(kept.value);
  const value = takeSnapshot(c, task);
  // Taking it can write (a docs check stores its result): keep it only if nothing moved meanwhile, so the next ask takes it again.
  if (key !== null && snapshotKey(c.db, task) === key) memo.set(task.id, { key, value: copySnapshot(value) });
  else memo.delete(task.id);
  return value;
}

/** Whether the reviewer was sent a submission's note, as one on its commit, before then, or it has none. Inputs alone are files of a commit the reviewer read anyway: they ask for no second verdict. */
function toldBefore(c: Ctx, task: TaskRow, s: SubmissionRef, before: string | undefined): boolean {
  const [sub] = submittedOf(c, [s]);
  return !sub!.note || q.sentPrompts(c.db, task.id, before).some((prompt) => P.carriesSubmission(prompt, { ...sub!, inputs: [] }));
}

function takeSnapshot(c: Ctx, task: TaskRow): TaskSnapshot {
  const parts = q.participantsOf(c.db, task.id);
  const started = hasStarted(c.db, parts);
  const solo = parts.some((p) => p.role === 'worker');
  if (solo) {
    // No review, so no bridge or thread is read.
    const report = q.currentReport(c.db, task.id);
    const prediction = predict({
      solo, worker: assigned(parts.find((p) => p.role === 'worker'), parts), report: report ? { id: report.id, at: report.at, outcome: report.outcome } : null,
      rounds: [], author: null, reviewer: null, submission: null,
      openQuestions: holdingQuestions(c.db, task.id), started,
    });
    return { rounds: [], prediction, bridge: 0, parts, submissions: [], solo, cap: null, converged: null };
  }
  const bridge = bridgeVersion(task.repo);
  const rounds = bridge > 0 ? withVerdicts(c.db, task.id, readThread(task.repo, task.branch)) : [];
  const submitted = submissionRefs(c.db, task.id);
  const seen = new Map(all<{ n: number; seen_at: string }>(c.db, 'SELECT n, seen_at FROM rounds WHERE task_id = ?', task.id).map((r) => [r.n, r.seen_at]));
  // An implementation the reviewer had not been told of when it converged on the plan counts as submitted after that round.
  const seenRounds = rounds.map((r) => ({ ...r, seenAt: seen.get(r.n) }));
  const sent = q.sentRequests(c.db, task.id);
  const later = (after: Map<number, number>) => {
    for (const s of submitted) if (after.has(s.id)) s.roundsBefore = after.get(s.id)! + 1;
  };
  later(planVerdicts(seenRounds, submitted, sent));
  // So does one whose note the reviewer had not been sent when it converged on its commit.
  later(lateNotes(seenRounds, submitted, sent, (s, before) => toldBefore(c, task, s, before)));
  const submissions = settleCarries(rounds, submitted).ordinary;
  // Only a template that carries docs checks or skills can hold a convergence.
  const tpl = templateOfTask(c.db, task);
  const docs = tpl?.docs || tpl?.skills ? docsBlocks(c.db, task, rounds, submissions) : [];
  const cap = roundCapFor(c.db, task);
  const input = {
    rounds,
    docs,
    author: assigned(parts.find((p) => p.role === 'author'), parts),
    reviewer: assigned(parts.find((p) => p.role === 'reviewer'), parts),
    submission: submitted.at(-1) ?? null,
    submissions: submitted,
    openQuestions: holdingQuestions(c.db, task.id),
    cap: cap.cap,
    started,
  };
  const prediction = predict(input);
  // An open question holds the turn, not the review's outcome.
  const review = prediction.next === 'waiting-on-yao' && prediction.why === 'question' ? predict({ ...input, openQuestions: [] }) : prediction;
  return { rounds, prediction, bridge, parts, submissions, solo, cap, converged: review.next === 'converged' ? { round: review.round, commit: review.commit, carried: review.carried } : null };
}

/** delivery: the initiative's delivery in this pass, stored with the prediction. */
function recordPrediction(c: Ctx, task: TaskRow, p: Prediction, rounds: number, delivery: boolean): void {
  // A task that has not started has no turn to predict.
  if (isNotStarted(p)) return;
  const key = predictionKey(p);
  const last = q.lastPrediction(c.db, task.id);
  if (last && last.key === key) return;
  const target = isTurn(p) ? p.target : null;
  const r = run(c.db, 'INSERT INTO predictions (task_id, at, rounds, next, agent, profile, reason, key, delivery) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    task.id, now(), rounds, p.next, target?.agentName ?? null, target?.profile ?? null, p.reason, key, delivery ? 1 : 0);
  c.out(`P${r.lastId} ${task.id}: ${describePrediction(p)}`);
}

/** A time from which something of a task waits, or its latest resume when that is later: nobody could work on it while it was parked. */
export function sinceResume(task: Pick<TaskRow, 'resumed_at'> | undefined, at: string): string {
  return task?.resumed_at && task.resumed_at > at ? task.resumed_at : at;
}

/**
 * When the turn a prediction says is open began: when a pass first saw it.
 * Null while no pass has: the thread, or an answer, moved the turn since the
 * last one, whose recorded time is the turn's before it. A task parked with
 * its turn open starts afresh when it is resumed: the turn counts from then.
 */
export function turnBegan(db: DB, taskId: string, p: Prediction): string | null {
  const last = q.lastPrediction(db, taskId);
  return last && last.key === predictionKey(p) ? sinceResume(q.task(db, taskId), last.at) : null;
}

export function describePrediction(p: Prediction): string {
  if (isTurn(p)) {
    // The agent name alone: it says the harness and role by convention. The role only tells apart two sessions of one name.
    const who = !p.target ? p.next : p.target.shared ? `${p.target.agentName} (${p.next})` : p.target.agentName;
    return p.trigger ? `${who}'s turn: ${p.reason}` : `${who} is working: ${p.reason}`;
  }
  if (p.next === 'converged') return `nobody, the review has converged: ${p.reason}`;
  if (p.next === 'finished') return `nobody, the solo task is finished: ${p.reason}`;
  if (p.next === 'queued') return 'nobody yet: the task is queued, with no roles planned';
  if (p.next === 'planned') return 'nobody yet: the task is planned, not started';
  return `nobody, waiting on the developer (${p.why}): ${p.reason}`;
}

/** The base a task's branch merges into: its open PR's as polled, which a retarget may have moved off the task's; else the task's. */
const mergeBase = (task: TaskRow, pr: PrRow | undefined): string => (pr && pr.state !== 'CLOSED' && pr.base_ref) || task.base;

/**
 * How a task's branch conflicts with its base, as last fetched; null when it
 * does not, or git cannot tell. The branch's tip is read, not the commit
 * reviewed: the author may have merged the base in since. readLinear asks
 * GitHub for the base's rules, unless the poll that saw the conflict did;
 * without it they are left unread.
 */
function clashOf(c: Ctx, task: TaskRow, commit: string, readLinear = false): Clash | null {
  const pr = q.pr(c.db, task.id);
  if (pr?.state === 'MERGED' || !atBottom(c.db, task.id)) return null;
  const base = mergeBase(task, pr);
  const tip = baseTip(task.repo, base);
  if (!tip) return null;
  const m = tryMerge(task.repo, commitAt(task.repo, `refs/heads/${task.branch}`) ?? commit, tip.commit);
  if (m.kind !== 'conflict') return null;
  const slug = pr?.repo ?? githubSlug(remoteOf(task.repo));
  const linear = pr?.mergeable === 'CONFLICTING' ? pr.linear_history : !readLinear ? undefined : slug ? linearHistory(slug, base) : null;
  return { base, from: tip.name, files: m.files, linear };
}

/**
 * Runs read once the base is fetched, for a prompt that names the files that
 * conflict with it. A fetch that fails leaves the base as last fetched. While
 * origin has not answered, this throws GithubPending, and a later pass asks
 * again: the prompt waits for it at most READ_LIMIT_MS.
 */
function onFreshBase<T>(task: TaskRow, base: string, key: string, read: () => T): T {
  return githubStep(`conflict:${task.id}:${key}`, { what: `fetching ${base} for ${task.id}`, task: task.id }, () => {
    fetchBase(task.repo, base);
    return read();
  });
}

/** How the branch conflicts with its base, fetched, and what the base's rules ask, for a findings prompt; undefined for any other turn. */
function freshClash(c: Ctx, task: TaskRow, p: Turn): Clash | null | undefined {
  if (p.kind !== 'findings') return undefined;
  return onFreshBase(task, mergeBase(task, q.pr(c.db, task.id)), p.trigger!, () => clashOf(c, task, p.round!.commit, true));
}

/** clash: how the branch conflicts with its base, for findings; left out, it is read with what was last fetched. */
function composePrompt(c: Ctx, task: TaskRow, p: Turn, target: ParticipantRow, id: number, rounds: Round[], clash?: Clash | null): string {
  const t = taskCtx(c.db, task);
  const pc = partCtx(target);
  if (p.kind === 'findings') {
    return P.findingsPrompt(t, pc, { id, round: p.round!.n, commit: p.round!.commit, reviewer: p.round!.agent, clash: clash === undefined ? clashOf(c, task, p.round!.commit) : clash, rebase: owedRebase(c.db, task, commitAt(task.repo, `refs/heads/${task.branch}`) ?? p.round!.commit) });
  }
  if (p.kind === 'implement') {
    return P.implementPrompt(t, { id, round: p.round!.n, commit: p.round!.commit, reviewer: p.round!.agent });
  }
  if (p.kind === 'docs-return') {
    const blocks = p.docs ?? [];
    const kind = blocks.some((b) => b.kind === 'behavior-change') ? 'behavior-change' : 'skills';
    const detail = blocks.map((b) => b.detail).join('\n');
    const note = blocks.map((b) => b.note).filter(Boolean).join('; ') || null;
    return `${P.handoffNonce(id)}\n${docsReturnText({ kind, detail, note }, target.role, { taskId: task.id, branch: task.branch }, target.agent_name)}`;
  }
  const latest = q.latestSubmission(c.db, task.id);
  // The latest submission says what is under review: an answer to findings on a plan is still the plan.
  const plan = latest?.plan === 1;
  const covers = submittedOf(c, p.covers ?? []);
  const { implementsPlan } = p;
  const under = handoffCommit(p)!;
  const rebases = rebasesOf(c, task, p, under, rounds);
  if (p.kind === 'catch-up') {
    const tip = tipOf(p.round!);
    const at = atCommit(c, t, task, tip);
    return P.catchUpPrompt(at, pc, { id, rebases, round: p.round!.n, reviewed: p.reviewed!, tip, named: p.round!.tip !== undefined, check: standingWith(task.repo, tip, at.need ?? null), plan, covers, implementsPlan });
  }
  // The reviewer converged on this very commit, and what it was not sent then is all that is new.
  const over = p.round || implementsPlan ? undefined : rounds.at(-1);
  const converged = over?.role === 'reviewer' && over.verdict === 'converged' && over.commit === under ? over.n : null;
  if (p.kind === 'first-review' && p.submission) {
    const [sub] = submittedOf(c, [p.submission]);
    const earlier = submittedOf(c, (p.covers ?? []).filter((s) => s.id !== p.submission!.id));
    const at = atCommit(c, t, task, p.submission!.commit);
    return P.firstReviewPrompt(at, pc, {
      id, revision: p.submission!.revision, commit: p.submission!.commit, inputs: sub!.inputs, note: sub!.note, earlier, implementsPlan, rebases, converged, plan, round: p.round?.n ?? null,
      check: standingWith(task.repo, p.submission!.commit, at.need ?? null),
    });
  }
  const prior = rounds.filter((r) => r.agent === target.agent_name && r.role === 'reviewer').map((r) => r.n);
  // An explicit submission names the revision to review; it wins over the round's branch tip.
  const commit = under;
  const at = atCommit(c, t, task, commit);
  return P.reReviewPrompt(at, pc, {
    id, round: p.round?.n ?? null, repliesTo: p.round?.repliesTo ?? null, commit, priorRounds: prior,
    author: p.round?.agent ?? q.participantsOf(c.db, task.id).find((x) => x.role === 'author')?.agent_name ?? 'the author', covers, implementsPlan, rebases, converged, plan, check: standingWith(task.repo, commit, at.need ?? null),
  });
}

/** Submissions as a review request carries them. */
function submittedOf(c: Ctx, subs: readonly SubmissionRef[]): P.Submitted[] {
  return subs.map((s) => {
    const row = one<{ inputs_json: string; note: string }>(c.db, 'SELECT inputs_json, note FROM submissions WHERE id = ?', s.id)!;
    return { commit: s.commit, note: row.note, inputs: JSON.parse(row.inputs_json) as string[], plan: s.plan };
  });
}

/**
 * The task's context for a prompt about one commit: the check command is the
 * one that commit declares, which may differ from the branch tip's (a
 * submission may name an earlier commit), and the need is its change's,
 * against its merge base with the task's base.
 */
function atCommit(c: Ctx, t: P.TaskCtx, task: TaskRow, commit: string): P.TaskCtx {
  return { ...t, check: checkCommandAt(task.repo, commit), need: needView(task.repo, commit, scopedFrom(c.db, task, commit), baseOf(c.db, task).want, false, ciPassFor(c.db, task)), baseRef: measuredRef(c.db, task, commit) };
}

/** Whether a review request says all a covered submission adds: its note, its inputs, and its rebase. */
function carried(c: Ctx, prompt: string, s: SubmissionRef): boolean {
  if (!P.carriesSubmission(prompt, submittedOf(c, [s])[0]!)) return false;
  const old = rebasedOld(c, s);
  return !old || P.carriesRebase(prompt, old);
}

const rebasedOld = (c: Ctx, s: SubmissionRef): string | null =>
  one<{ rebase_of: string | null }>(c.db, 'SELECT rebase_of FROM submissions WHERE id = ?', s.id)?.rebase_of ?? null;

/**
 * The rebases a request covers, and how the reviewer compares each: those its
 * submissions name (--rebase-of), or else one seen from the commit under
 * review not descending from the commit last reviewed, however its review
 * starts.
 */
function rebasesOf(c: Ctx, task: TaskRow, p: Turn, commit: string, rounds: Round[]): P.RebaseOf[] {
  const stacked = moveOf(c.db, task.id) !== undefined;
  const range = (old: string, to: string) => (stacked ? stackRange(c.db, task, old, to) : rangeDiff(task.repo, task.base, old, to));
  const under = p.submission;
  const named = [...(p.covers ?? []).filter((s) => s.id !== under?.id), ...(under ? [under] : [])].flatMap((s) => {
    const old = rebasedOld(c, s);
    return old ? [{ old, stacked, range: range(old, s.commit), ...(s.commit === commit ? {} : { at: s.commit }) }] : [];
  });
  if (named.length) return named;
  const reviewed = p.kind === 'catch-up' ? p.reviewed! : rounds.filter((r) => r.role === 'reviewer').at(-1)?.commit;
  if (!reviewed || gitOut(task.repo, ['cat-file', '-e', `${reviewed}^{commit}`]) === null || isAncestor(task.repo, reviewed, commit)) return [];
  return [{ old: reviewed, stacked, seen: true, range: range(reviewed, commit) }];
}

const NEEDS_SUBMISSION = 'the first review needs an explicit author submission (callboard submit)';

/** The trigger of the prompt that tells an author to submit the commit of their round. */
const submitKey = (round: number) => `submit:${round}`;

/**
 * For a first review held for want of a submission: the command its author
 * is to run, and whether the author sees to it: told, or to be told, and not
 * idle since. Otherwise the developer has to. Null for any other handoff.
 */
export function submissionOwed(db: DB, h: HandoffRow): { command: string; author: ParticipantRow | undefined; seenTo: boolean } | null {
  if (h.status !== 'pending' || h.hold_reason !== NEEDS_SUBMISSION || h.round === null) return null;
  const author = one<ParticipantRow>(db, "SELECT * FROM participants WHERE task_id = ? AND role = 'author'", h.task_id);
  const told = one<HandoffRow>(db, 'SELECT * FROM handoffs WHERE task_id = ? AND trigger_key = ?', h.task_id, submitKey(h.round));
  const seenTo = !!author && !!told && REACHABLE.includes(author.status) && (told.status === 'sent' ? author.state !== 'idle' : told.status !== 'cancelled');
  return { command: `callboard submit --task ${h.task_id} --revision ${h.commit_sha}`, author, seenTo };
}

/** Why a close cancelled a handoff that was still pending, so never sent; one it cancelled otherwise may have arrived (recordClose in src/close.ts). */
export const CLOSED_UNSENT = 'task closed before it was sent';

/**
 * A handoff deliverPending cancelled because the prediction moved away from
 * its trigger, or a close of the task since reopened. Only a pending handoff
 * is cancelled for these reasons, so it was never sent.
 */
function superseded(h: HandoffRow): boolean {
  return h.status === 'cancelled' && (!!h.hold_reason?.startsWith('superseded:') || h.hold_reason === CLOSED_UNSENT);
}

/**
 * Puts a superseded handoff back to pending when its trigger is current
 * again: the developer lowered the cap and raised it again, changed a
 * verdict and changed it back, or reopened the task. It was never sent, so it is still delivered
 * at most once. Its prompt is composed anew, under its own id.
 */
function revive(c: Ctx, task: TaskRow, h: HandoffRow, hold: string | null, commit: string | null, prompt: string): void {
  run(c.db, "UPDATE handoffs SET status = 'pending', hold_reason = ?, commit_sha = ?, prompt = ? WHERE id = ?", hold, commit, prompt, h.id);
  logEvent(c.db, 'handoff-revived', `H${h.id} is pending again: ${h.trigger_key} is current again`, { task: task.id, participant: h.to_participant });
}

/** The commit a handoff asks its recipient to act on: a catch-up's tip, whatever submission goes with it; the submission's; else the round's. */
function handoffCommit(p: Turn): string | null {
  if (p.kind === 'catch-up') return tipOf(p.round!);
  return p.submission?.commit ?? p.round?.commit ?? null;
}

/** Makes a turn's handoff that was never sent anew, as of the rounds there are: what it asks, and the round after which an answer counts. */
function remake(c: Ctx, task: TaskRow, p: Turn, h: HandoffRow, rounds: Round[], clash?: Clash | null): void {
  run(c.db, 'UPDATE handoffs SET kind = ?, round = ?, base_round = ?, round_hash = ?, commit_sha = ?, prompt = ? WHERE id = ?',
    p.kind!, p.round?.n ?? null, lastRoundNumber(rounds), p.round?.hash ?? null, handoffCommit(p), composePrompt(c, task, p, q.participant(c.db, h.to_participant)!, h.id, rounds, clash), h.id);
}

/** Makes the turn's handoff. Findings wait for the base to be fetched, since their prompt names what conflicts with it: until then this throws GithubPending. */
function ensureHandoff(c: Ctx, task: TaskRow, p: Prediction, rounds: Round[]): void {
  if (!isTurn(p)) return;
  if (!p.trigger || !p.target) return;
  const existing = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, p.trigger);
  // Before any row is written: a fetch that is not answered yet leaves nothing half made.
  const clash = !existing || superseded(existing) ? freshClash(c, task, p) : undefined;
  if (existing) {
    if (superseded(existing)) {
      // Rounds may have been signed since it was queued: a verdict the developer gave later, on the plan's round.
      remake(c, task, p, existing, rounds, clash);
      const made = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE id = ?', existing.id)!;
      revive(c, task, existing, p.kind === 'first-review' && !p.submission ? NEEDS_SUBMISSION : null, made.commit_sha, made.prompt);
      return;
    }
    // The submission it was held for has arrived: carry its commit and inputs.
    if (existing.status === 'pending' && existing.hold_reason === NEEDS_SUBMISSION && p.submission) {
      const target = q.participant(c.db, existing.to_participant)!;
      run(c.db, 'UPDATE handoffs SET commit_sha = ?, hold_reason = NULL, prompt = ? WHERE id = ?',
        p.submission.commit, composePrompt(c, task, p, target, existing.id, rounds), existing.id);
      logEvent(c.db, 'handoff-updated', `H${existing.id} now carries submission S${p.submission.id}`, { task: task.id, participant: target.id });
      return;
    }
    // A round signed since it was queued did not answer a request not sent yet: a plan's verdict, while its
    // implementation's request waits (planVerdicts). It is made anew as of now, so that what answers it is
    // counted from the rounds there are, and its text says what the turn is now.
    if (existing.status === 'pending' && lastRoundNumber(rounds) > existing.base_round) {
      remake(c, task, p, existing, rounds);
      logEvent(c.db, 'handoff-updated', `H${existing.id} made anew after round ${lastRoundNumber(rounds)}, signed before it was sent`, { task: task.id, participant: existing.to_participant });
      return;
    }
    // A submission of the commit already waiting for review makes no request of its own, unless it turns the plan
    // into its implementation (predict): the request not sent yet carries what it adds.
    const added = existing.status === 'pending' ? (p.covers ?? []).filter((s) => !carried(c, existing.prompt, s)) : [];
    if (added.length) {
      const target = q.participant(c.db, existing.to_participant)!;
      run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', composePrompt(c, task, p, target, existing.id, rounds), existing.id);
      logEvent(c.db, 'handoff-updated', `H${existing.id} now carries submission${added.length > 1 ? 's' : ''} ${added.map((s) => `S${s.id}`).join(', ')}`, { task: task.id, participant: target.id });
    }
    return;
  }
  const target = q.participant(c.db, p.target.participantId)!;
  let hold: string | null = null;
  if (p.kind === 'first-review' && !p.submission) hold = NEEDS_SUBMISSION;
  tx(c.db, () => {
    const r = run(c.db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, commit_sha, round_hash, prompt, status, hold_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'pending', ?, ?)`,
      task.id, p.trigger!, p.kind!, target.id, task.branch, p.round?.n ?? null, lastRoundNumber(rounds),
      handoffCommit(p), p.round?.hash ?? null, hold, now());
    run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', composePrompt(c, task, p, target, r.lastId, rounds, clash), r.lastId);
    logEvent(c.db, 'handoff-created', `H${r.lastId} ${p.kind} to ${target.agent_name} (${p.trigger})`, { task: task.id, participant: target.id });
  });
}

export function ensureAnswerHandoffs(c: Ctx, task: TaskRow, rounds: Round[]): void {
  const answered = all<{ id: number; raised_by: string | null; text: string; answer: string; kind: string | null; approved_doc: number | null }>(c.db,
    "SELECT id, raised_by, text, answer, kind, approved_doc FROM questions WHERE task_id = ? AND status = 'answered' AND answered_via = 'callboard'", task.id);
  for (const qn of answered) {
    // "close it" is Callboard's to carry out (closeAnswered), never the author's work.
    const key = `answer:Q${qn.id}`;
    if (qn.kind === 'no-pr' && closesWithNoPr(qn.answer)) {
      // One an older Callboard queued is cancelled before deliverPending can send it.
      const old = one<{ id: number; to_participant: string }>(c.db, "SELECT id, to_participant FROM handoffs WHERE task_id = ? AND trigger_key = ? AND status IN ('pending', 'uncertain')", task.id, key);
      if (old) {
        const why = 'superseded: "close it" is Callboard\'s to carry out, not work for the author';
        run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", why, old.id);
        logEvent(c.db, 'handoff-cancelled', `H${old.id} answer: ${why}`, { task: task.id, participant: old.to_participant });
      }
      continue;
    }
    if (one(c.db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key)) continue;
    const target = qn.raised_by ? q.participant(c.db, qn.raised_by) : undefined;
    if (!target) continue; // External asker: the developer replies in that terminal.
    if (target.task_id !== task.id) continue; // Never route an answer outside the asker's task and workspace.
    tx(c.db, () => {
      const r = run(c.db,
        `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
         VALUES (?, ?, 'answer', ?, ?, NULL, ?, '', 'pending', ?)`, task.id, key, target.id, task.branch, lastRoundNumber(rounds), now());
      run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?',
        P.answerPrompt(taskCtx(c.db, task), {
          id: r.lastId, qid: qn.id, question: qn.text, answer: qn.answer, kind: qn.kind,
          body: qn.kind === 'pr-body' ? ((qn.approved_doc ? one<{ path: string }>(c.db, 'SELECT path FROM documents WHERE id = ?', qn.approved_doc)?.path : null) ?? q.documents(c.db, qn.id).at(-1)?.path ?? null) : null,
          approved: qn.approved_doc !== null, findings: qn.kind === 'pr-body' ? unsentFindings(c.db, task.id) : [], pr: prRef(c.db, q.pr(c.db, task.id), qn.id),
        }), r.lastId);
      logEvent(c.db, 'handoff-created', `H${r.lastId} answer to Q${qn.id} for ${target.agent_name}`, { task: task.id, participant: target.id });
    });
  }
}

/** The task's PR as the answer to question `qid` names it, while it is open; opened when Callboard opened it with that question's body. */
function prRef(db: DB, pr: PrRow | undefined, qid: number): { number: number; url: string; opened: boolean; drafted: boolean } | undefined {
  if (!pr || pr.state === 'MERGED' || pr.state === 'CLOSED') return undefined;
  const opened = !!one(db, "SELECT 1 FROM publishes WHERE task_id = ? AND step = 'open' AND status = 'done' AND question_id = ?", pr.task_id, qid);
  // Opened as a draft before any approval: this approval may be the one its journal close waits for.
  const drafted = !!one(db, 'SELECT 1 FROM draft_prs WHERE repo = ? AND number = ?', pr.repo, pr.number);
  return { number: pr.number, url: pr.url, opened, drafted };
}

// ---------------------------------------------------------------- after convergence

/**
 * Prompts to the author after its review converged, and when its PR changes.
 * They go through the handoff path, so each carries a nonce and creates no
 * typed hold, and each trigger key is used once. Superseded when the task
 * moves on (deliverPending cancels a follow-up whose key is not current).
 */
const FOLLOW_UPS = new Set(['submit', 'journal', 'pr-body', 'push', 'private', 'rebase', 'restack', 'checks', 'pr-merged']);

/** In the key of the prompt that has an author renew a PR body's text: the question it is for. */
const renewKey = (question: number) => `text:Q${question}`;

/** The question whose text a follow-up has its author renew, or null for any other. */
export const renewedQuestion = (key: string): number | null => Number(/^converged:\d+:text:Q(\d+):/.exec(key)?.[1] ?? 0) || null;

function createFollowUp(c: Ctx, task: TaskRow, ctx: () => P.TaskCtx, key: string, kind: string, to: ParticipantRow, lastRound: number, commit: string | null, compose: (t: P.TaskCtx, id: number) => string): void {
  const existing = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key);
  if (existing) {
    if (superseded(existing)) revive(c, task, existing, null, commit, compose(ctx(), existing.id));
    return;
  }
  // Read before the transaction: it asks git about ten questions, and nothing else could write the database meanwhile.
  const t = ctx();
  tx(c.db, () => {
    // round stays NULL: an author's read position says nothing about whether a follow-up arrived.
    const r = run(c.db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, commit_sha, prompt, status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, '', 'pending', ?)`, task.id, key, kind, to.id, task.branch, lastRound, commit, now());
    run(c.db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', compose(t, r.lastId), r.lastId);
    logEvent(c.db, 'handoff-created', `H${r.lastId} ${kind} to ${to.agent_name} (${key})`, { task: task.id, participant: to.id });
  });
}

/** Convergences Callboard saw before it sent follow-ups are left alone: their authors were nudged by hand. */
function followUpsSince(db: DB): string {
  return getSetting(db, 'followups_since', '');
}

/**
 * Decides what the author is told next and creates that handoff; returns the
 * trigger keys of the follow-ups that are current. A merged PR ends the work.
 * At a convergence the stage follows where the task stands: a private name
 * holds every push; with no PR yet, the PR body is drafted and the developer
 * asked to approve it (Callboard then pushes and opens the PR: publish.ts);
 * with a PR open, Callboard pushes the converged commit, and a journal entry
 * that is not closed with the PR's number is closed, in a commit Callboard
 * checks itself (src/carry.ts). With a PR open and the
 * converged commit on it, failing checks and a conflict with the base each
 * prompt once per head.
 */
function ensureFollowUps(c: Ctx, task: TaskRow, snap: ReturnType<typeof taskSnapshot>): Set<string> {
  const current = new Set<string>();
  const author = snap.parts.find((x) => x.role === 'author');
  if (!author || snap.solo) return current;
  // What a prompt says of the task, read from git: only when one is written, as nearly every pass writes none.
  let made: P.TaskCtx | null = null;
  const ctx = () => (made ??= taskCtx(c.db, task));
  // The highest round number signed, each follow-up's base_round.
  const n = lastRoundNumber(snap.rounds);
  const pr = q.pr(c.db, task.id);
  if (mergedAway(c.db, task, pr)) return current; // The developer decides; [stack] tells them.
  if (pr?.state === 'MERGED') {
    const key = `pr-merged:${pr.number}`;
    current.add(key);
    createFollowUp(c, task, ctx, key, 'pr-merged', author, n, pr.merge_commit, (t, id) => P.prMergedPrompt(t, { id, number: pr.number, url: pr.url, sha: pr.merge_commit }));
    return current;
  }
  if (pr?.state === 'CLOSED') return current; // The developer decides; [pr-closed] tells them.
  const p = snap.prediction;
  // The first review waits for a submission of the round's commit, which is the author's to make.
  if (p.next === 'reviewer' && p.kind === 'first-review' && !p.submission && p.round) {
    const { n: signed, commit } = p.round;
    const key = submitKey(signed);
    current.add(key);
    createFollowUp(c, task, ctx, key, 'submit', author, n, commit, (t, id) => P.submitPrompt(t, { id, round: signed, commit, submitted: snap.submissions.at(-1)?.commit ?? null }));
    return current;
  }
  if (p.next !== 'converged') return current;
  const round = p.round;
  // A convergence seen before Callboard sent these was followed up by hand; its PR's events still are Callboard's.
  const fresh = seenFresh(c.db, task, round.n);
  // The commit the convergence stands on now: the round's, or one Callboard checked itself since (src/carry.ts).
  const commit = p.commit;
  const base = { id: 0, round: round.n, commit, reviewer: round.agent };

  const check = checkCommit(c.db, task, commit);
  if (blocks(check)) {
    if (!fresh) return current;
    // A carried commit brings a message and an author of its own: a name there is told even where the round's was before.
    const key = `converged:${round.n}:private${p.carried.length ? `:${commit.slice(0, 10)}` : ''}`;
    current.add(key);
    const { from, notOwn } = rewriteFrom(c.db, task, commit, check!.remote);
    createFollowUp(c, task, ctx, key, 'private', author, n, commit, (t, id) => P.convergedPrompt(t, {
      ...base, id, stage: 'private', fork: from ?? undefined, notOwn: notOwn ?? undefined, places: placesOf(hitsOf(check!)), remote: check!.remote ? redact(check!.remote, hitsOf(check!).map((h) => h.name)) : undefined,
      publicity: check!.visibility === 'public' ? 'public' : 'possibly public',
    }));
    return current;
  }

  // What it stands on changed: the rebase comes before everything that follows on this commit, and in place of merging the base in.
  const rebase = owedRebase(c.db, task, commit);
  if (rebase) {
    const k = `restack:${rebase.move}:${commit.slice(0, 10)}`;
    current.add(k);
    createFollowUp(c, task, ctx, k, 'restack', author, n, commit, (t, id) => P.restackPrompt(t, { id, rebase, pr: pr && { number: pr.number, url: pr.url } }));
    return current;
  }

  const key = `converged:${round.n}`;
  if (fresh) current.add(key);
  // A draft whose text the developer has not approved: its body is still to be asked for, and what follows an approval waits.
  const placeholder = !!pr && unapproved(c.db, pr);
  // A text that waits, written before the change moved on: its author brings it up to date, and asks again, whether or not an earlier one was approved.
  if (bodyState(c, task, snap) === 'open') {
    for (const qn of all<QuestionRow>(c.db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'waiting' ORDER BY id", task.id)) {
      const age = textToRenew(c, task, qn, p);
      if (!age) continue;
      const k = `${key}:${renewKey(qn.id)}:${commit.slice(0, 10)}`;
      current.add(k);
      createFollowUp(c, task, ctx, k, 'pr-body', author, n, commit, (t, id) => P.convergedPrompt(t, {
        ...base, id, stage: 'pr-body', journal: journalState(task.repo, measuredFrom(c.db, task, commit), commit).kind, bodyFile: prBodyPath(author.worktree, task.branch),
        pr: pr && { number: pr.number, url: pr.url, ready: pr.draft === 0, approved: !placeholder }, drafting: !pr && mayDraft(c.db, task, round.n),
        renew: { question: qn.id, words: `was written for commit ${age.written.slice(0, 10)}, ${ageWords(age)}`, copy: q.documents(c.db, qn.id).at(-1)?.path ?? null },
        findings: unsentFindings(c.db, task.id),
      }));
    }
  }
  if (pr) {
    // The journal entry is closed once the PR is open with its approved text, so that its close names the PR and merges with the change.
    const journal = fresh && !placeholder ? journalState(task.repo, measuredFrom(c.db, task, commit), commit, pr.number) : null;
    if (journal?.kind === 'open') {
      const k = `${key}:journal:${pr.number}`;
      current.add(k);
      createFollowUp(c, task, ctx, k, 'journal', author, n, commit, (t, id) => P.convergedPrompt(t, { ...base, id, stage: 'journal', entries: journal.entries, quick: ciDecides(c.db, task) ? t.ci?.quick : quickAfter(task.repo, commit, measuredFrom(c.db, task, commit), journal.entries), pr: { number: pr.number, url: pr.url } }));
    }
    if (pr.state === 'OPEN' && pr.head_oid === commit) {
      const failed = failedChecks(c.db, task, pr);
      if (failed) {
        current.add(failed.key);
        createFollowUp(c, task, ctx, failed.key, 'checks', author, n, pr.head_oid, (t, id) => P.checksPrompt(t, { id, number: pr.number, url: pr.url, repo: pr.repo, head: pr.head_oid!, failing: failed.failing, base: failed.base }));
      }
      // Only the bottom of a stack hears of its base: the others get it through the branch below.
      if (pr.mergeable === 'CONFLICTING' && atBottom(c.db, task.id)) {
        // The PR's base as polled: it may have been retargeted from the task's. A retarget is told again, at the same head.
        const base = mergeBase(task, pr);
        const k = `rebase:${pr.head_oid}${base === task.base ? '' : `:${base}`}`;
        current.add(k);
        // Which files: read once, for the prompt that is made now. None when git finds no conflict or cannot tell, since GitHub says there is one.
        const told = one<HandoffRow>(c.db, 'SELECT * FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, k);
        const files = told && !superseded(told) ? [] : onFreshBase(task, base, k, () => {
          const tip = baseTip(task.repo, base);
          // The prompt names origin's branch: a local one, where origin's was never fetched, may differ.
          const m = tip && tip.name !== base ? tryMerge(task.repo, pr.head_oid!, tip.commit) : null;
          return m?.kind === 'conflict' ? m.files : [];
        });
        // Kind rebase, as before merging the base in became the fix: the key and the kind stay, so a conflict already told is not told again.
        createFollowUp(c, task, ctx, k, 'rebase', author, n, pr.head_oid, (t, id) => P.conflictPrompt(t, { id, number: pr.number, url: pr.url, old: pr.head_oid!, linear: pr.linear_history, base, files }));
      }
    }
    if (!placeholder || pr.state === 'MERGED') return current;
  }
  if (!fresh) return current;
  // Nothing beyond the base: no PR body, one decision instead (close with no PR, or send it back), with a briefing beside it.
  if (!hasCommits(task.repo, measuredFrom(c.db, task, commit), commit)) {
    briefingDue(c, task, round, readAt(snap, round, commit));
    if (!pr) raiseNoPr(c, task, author, round, commit);
    return current;
  }
  // Where CI runs the full check, the briefing and the body wait for its pass; attention's [ci] item says when that wait needs the developer.
  if (ciHold(c.db, task, p)?.beforeBody) return current;
  // A body the developer approved: Callboard opens the PR, nothing is left to draft, and no briefing starts by itself.
  if (one(c.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", task.id)) return current;
  // The advisor reads the change while the author writes; the question for the text waits for both (src/points.ts).
  briefingDue(c, task, round, readAt(snap, round, commit));
  // A body before the developer, or waiting to be: nothing to draft.
  if (one(c.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status IN ('open', 'waiting')", task.id)) return current;
  const journal = journalState(task.repo, measuredFrom(c.db, task, commit), commit);
  const reading = briefingOf(c.db, task.id, round.n);
  createFollowUp(c, task, ctx, key, 'pr-body', author, n, commit, (t, id) => P.convergedPrompt(t, {
    ...base, id, stage: 'pr-body', journal: journal.kind, bodyFile: prBodyPath(author.worktree, task.branch), advisor: !!reading && ['queued', 'briefing'].includes(reading.status),
    pr: pr && { number: pr.number, url: pr.url, ready: pr.draft === 0 }, drafting: !pr && mayDraft(c.db, task, round.n),
    notes: !!t.docs?.textOnly && !p.carried.length && readNotes(round.body).length > 0, findings: unsentFindings(c.db, task.id),
  }));
  return current;
}

/** What of a convergence says whether the advisor reads the change (src/route.ts). */
const readAt = (snap: TaskSnapshot, round: Round, commit: string) => ({ commit, findings: findingRounds(snap.rounds, snap.submissions), round: round.body });

/**
 * Records whether the advisor reads the converged change, for a question asked
 * before a pass followed the convergence up. By the same rules as there
 * (ensureFollowUps): with delivery on, no private name in the commit, no
 * rebase owed, and no text approved yet.
 */
function readDue(c: Ctx, task: TaskRow, snap: TaskSnapshot): void {
  const { round, commit } = snap.converged!;
  if (briefingOf(c.db, task.id, round.n) || !q.initiative(c.db, task.initiative_id)?.delivery) return;
  if (!one(c.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'waiting'", task.id)) return;
  const seen = one<{ seen_at: string }>(c.db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', task.id, round.n)?.seen_at;
  if (!seen || seen < followUpsSince(c.db) || blocks(checkCommit(c.db, task, commit)) || owedRebase(c.db, task, commit)) return;
  if (one(c.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", task.id)) return;
  briefingDue(c, task, round, readAt(snap, round, commit));
}

/** After the advisors' step: a question whose read ended in it is before the developer in the same pass. */
function openAdvised(c: Ctx): void {
  for (const { id } of all<{ id: string }>(c.db, `SELECT DISTINCT t.id FROM questions x JOIN tasks t ON t.id = x.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE x.kind = 'pr-body' AND x.status = 'waiting' AND x.advice IN ('advisor', 'check') AND t.closed_at IS NULL AND i.lifecycle = 'active' ORDER BY t.created_at`)) {
    const task = q.task(c.db, id)!;
    settleQuestions(c, task, taskSnapshot(c, task));
  }
}

/**
 * The developer's decision on a converged branch with no commits beyond its
 * base, asked once per converged commit, on the author's behalf so that a
 * send-back reaches it. It is a plain question to them: 'close it' closes the
 * task (callboard answer does); anything else goes to the author.
 */
function raiseNoPr(c: Ctx, task: TaskRow, author: ParticipantRow, round: Round, commit: string): void {
  // One decision per converged round: a revision sent back and reviewed again at the same commit gets a fresh one.
  if (one(c.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'no-pr' AND round = ?", task.id, round.n)) return;
  const text = P.noPrQuestion(taskCtx(c.db, task), commit);
  const id = tx(c.db, () => {
    const r = run(c.db, "INSERT INTO questions (task_id, raised_by, text, status, created_at, kind, commit_sha, round) VALUES (?, ?, ?, 'open', ?, 'no-pr', ?, ?)",
      task.id, author.id, text, now(), commit, round.n);
    logEvent(c.db, 'question', `Q${r.lastId} raised by Callboard (no-pr): ${text}`, { task: task.id });
    return r.lastId;
  });
  c.out(`question Q${id} (no PR) opened on ${task.id}`);
}

/**
 * Evidence that a handoff reached its recipient, strongest first, or null.
 * Every kind is an event, and none is judged by how long ago the prompt was
 * typed: under load the recipient can answer before its prompt hook is
 * read, so an answer is evidence on its own.
 */
export function deliveryEvidence(c: Ctx, h: HandoffRow, target: ParticipantRow, rounds: Round[]): string | null {
  // A message between tasks, its outcome, or a refused signal's notice asks for no answer: the recipient's next round, read, or signal may be
  // its own work, so only the message's own marker says it arrived.
  if (!P.ASIDE_KINDS.has(h.kind)) {
    const inferred = answeredEvidence(c, h, target, rounds);
    if (inferred) return inferred;
  }
  const nonce = P.handoffNonce(h.id);
  // The session it was typed into; a handoff from before that was recorded, the latest.
  const launchId = h.launch_id ?? q.latestLaunch(c.db, target.id)?.id;
  if (launchId) {
    const ev = all<{ payload: string; event: string }>(c.db, 'SELECT payload, event FROM hook_events WHERE launch_id = ?', launchId);
    if (ev.some((e) => e.event !== 'delivered' && ((JSON.parse(e.payload) as { nonces?: string[] }).nonces ?? []).includes(nonce))) {
      return `received: the harness reported a prompt carrying ${nonce}`;
    }
  }
  const transcript = transcriptFor(target);
  // Another session's message can quote the marker; that is no receipt.
  if (transcript && carriesMarker(readFileSync(transcript, 'utf8'), nonce)) return `received: ${nonce} is in ${transcript}`;
  return null;
}

/** Whether the recipient's read position passed the handoff's round. Not when it signed that round itself, as with a catch-up: it was past it before the prompt was typed. */
function readPast(task: TaskRow, h: HandoffRow, target: ParticipantRow, rounds: Round[]): boolean {
  return h.round !== null && !rounds.some((r) => r.n === h.round && r.agent === target.agent_name)
    && readPosition(task.repo, task.branch, target.agent_name, rounds) >= h.round;
}

/** Evidence that a handoff's recipient answered it: a round signed after it, a read position past its round, or a signal since it was typed. */
function answeredEvidence(c: Ctx, h: HandoffRow, target: ParticipantRow, rounds: Round[]): string | null {
  const acted = rounds.find((r) => r.agent === target.agent_name && r.n > h.base_round);
  if (acted) return `acted on: ${target.agent_name} signed round ${acted.n}`;
  const task = q.task(c.db, h.task_id)!;
  if (readPast(task, h, target, rounds)) {
    return `read: ${target.agent_name}'s read position passed round ${h.round}`;
  }
  const signal = signalSince(c.db, target, h.sending_at);
  return signal ? `answered: ${target.agent_name} sent ${signal}` : null;
}

/**
 * A signal the recipient sent after Callboard began typing the handoff: a
 * submission, a question, a report, or a PR. The recipient was idle when the
 * handoff was typed, so whatever it sends after that answers a prompt. Each
 * is compared by the time its sender wrote it, not when a pass read it.
 */
export function signalSince(db: DB, target: ParticipantRow, since: string | null, o: { notes?: boolean; questions?: boolean; carried?: boolean } = {}): string | null {
  if (!since) return null;
  // carried: a fix the author promised counts once a question carries it: until then the commit or the text is still owed.
  const owed = o.carried ? ' AND NOT EXISTS (SELECT 1 FROM advisor_points y WHERE y.task_id = advisor_points.task_id AND y.kept = 0 AND y.fixed_at IS NULL)' : '';
  // questions: false leaves out a plain question to the developer: it pauses a prompt, it does not finish it. A PR body to approve still counts.
  const asked = o.questions === false ? ' AND kind IS NOT NULL' : '';
  // A handoff note answers park's request for one; it says where the session stopped, not that it finished an earlier prompt.
  const notes = o.notes === false ? '' : "UNION ALL SELECT 'handoff note N' || id, at FROM handoff_notes WHERE participant_id = ?1 AND at >= ?2";
  const found = one<{ what: string }>(db, `
    SELECT 'submission S' || id AS what, created_at AS at FROM submissions WHERE by_participant = ?1 AND created_at >= ?2
    UNION ALL SELECT 'question Q' || id, created_at FROM questions WHERE raised_by = ?1 AND created_at >= ?2 AND (kind IS NULL OR kind != 'no-pr')${asked}
    UNION ALL SELECT 'report R' || id, at FROM reports WHERE by_participant = ?1 AND at >= ?2
    UNION ALL SELECT 'PR #' || number, recorded_at FROM prs WHERE recorded_by = ?1 AND recorded_at >= ?2
    UNION ALL SELECT 'derivation D' || id, at FROM derivations WHERE by_participant = ?1 AND at >= ?2
    UNION ALL SELECT 'advisor question A' || id, asked_at FROM advisor_questions WHERE asked_by = ?1 AND asked_at >= ?2
    UNION ALL SELECT 'answer to A' || id, answered_at FROM advisor_questions WHERE answered_by = ?1 AND answered_at >= ?2
    UNION ALL SELECT 'answers to the advisor''s points', answered_at FROM advisor_points WHERE answered_by = ?1 AND answered_at >= ?2${owed}
    UNION ALL SELECT 'briefing B' || b.id, b.written_at FROM briefings b JOIN launches l ON l.id = b.launch_id WHERE l.participant_id = ?1 AND b.written_at >= ?2
    UNION ALL SELECT 'answer to C' || id, answered_at FROM advisor_consults WHERE advisor = ?1 AND answered_at >= ?2
    UNION ALL SELECT 'check K' || id, done_at FROM advisor_checks WHERE advisor = ?1 AND done_at >= ?2 AND status IN ('clean', 'findings')
    ${notes}
    ORDER BY at LIMIT 1`, target.id, since);
  return found?.what ?? null;
}

function transcriptFor(p: ParticipantRow): string | null {
  if (!p.harness_session) return null;
  const profile = resolve(p.profile);
  if (p.harness === 'codex') return findCodexRollout(profile, p.harness_session);
  const projects = join(profile, 'projects');
  if (!existsSync(projects)) return null;
  for (const d of readdirSync(projects)) {
    const f = join(projects, d, `${p.harness_session}.jsonl`);
    if (existsSync(f)) return f;
  }
  return null;
}

/**
 * A handoff left in 'sending' means Callboard stopped mid-delivery: it may
 * or may not have been typed. With evidence it was received, it is sent;
 * without, it is uncertain, which the developer resolves. Never resent
 * without the developer, since that could deliver it twice.
 */
function reconcileSending(c: Ctx, task: TaskRow, rounds: Round[]): void {
  for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'sending'", task.id)) {
    const target = q.participant(c.db, h.to_participant)!;
    const ev = deliveryEvidence(c, h, target, rounds);
    if (ev) {
      run(c.db, "UPDATE handoffs SET status = 'sent', sent_at = COALESCE(sent_at, ?), hold_reason = NULL, received_at = ?, receipt = ? WHERE id = ?", now(), now(), ev, h.id);
      logEvent(c.db, 'handoff-reconciled', `H${h.id} delivery confirmed after interruption (${ev})`, { task: task.id, participant: target.id });
      c.out(`H${h.id} reconciled as delivered: ${ev}`);
    } else {
      run(c.db, "UPDATE handoffs SET status = 'uncertain', hold_reason = ? WHERE id = ?",
        'Callboard stopped while sending; no evidence the prompt arrived. Resolve with: callboard handoff resolve H' + h.id + ' --delivered|--resend', h.id);
      logEvent(c.db, 'handoff-uncertain', `H${h.id} delivery uncertain after interruption`, { task: task.id, participant: target.id });
      c.out(`H${h.id} delivery uncertain; shown in attention`);
    }
  }
}

/** Handoffs that may still be confirmed: sent with no receipt yet, or uncertain. Sends from before receipts were recorded are left alone. */
function awaitingReceipt(db: DB, taskId: string): HandoffRow[] {
  return all<HandoffRow>(db,
    "SELECT * FROM handoffs WHERE task_id = ? AND received_at IS NULL AND (status = 'uncertain' OR (status = 'sent' AND sending_at >= ?)) ORDER BY id",
    taskId, getSetting(db, 'receipts_since', ''));
}

/**
 * Records the receipt of each handoff that has evidence now, however late it
 * came. An uncertain handoff with evidence was delivered after all: it is
 * sent, and no longer needs the developer.
 */
function confirmReceipts(c: Ctx, task: TaskRow, rounds: Round[]): void {
  for (const h of awaitingReceipt(c.db, task.id)) {
    const target = q.participant(c.db, h.to_participant)!;
    const ev = deliveryEvidence(c, h, target, rounds);
    if (!ev) continue;
    if (h.status === 'uncertain') {
      run(c.db, "UPDATE handoffs SET status = 'sent', sent_at = COALESCE(sent_at, sending_at, ?), hold_reason = NULL, received_at = ?, receipt = ? WHERE id = ?", now(), now(), ev, h.id);
      logEvent(c.db, 'handoff-reconciled', `H${h.id} was delivered after all (${ev}); it no longer needs you`, { task: task.id, participant: target.id });
      c.out(`H${h.id} reconciled as delivered: ${ev}`);
    } else {
      run(c.db, 'UPDATE handoffs SET received_at = ?, receipt = ? WHERE id = ?', now(), ev, h.id);
      logEvent(c.db, 'handoff-received', `H${h.id} received (${ev})`, { task: task.id, participant: target.id });
    }
  }
}

/**
 * A sent handoff with no evidence of arrival for longer than the receipt
 * timeout, which attention and status report. The time decides only when to
 * say so; the handoff stays sent, and evidence that arrives later clears it.
 */
export function receiptOverdue(db: DB, h: HandoffRow): boolean {
  if (h.status !== 'sent' || h.received_at || !h.sending_at) return false;
  if (h.sending_at < getSetting(db, 'receipts_since', '')) return false;
  return sec(h.sending_at) > receiptTimeout(db);
}

function trackProgress(c: Ctx, task: TaskRow, rounds: Round[]): void {
  for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'sent' AND acted_at IS NULL", task.id)) {
    const target = q.participant(c.db, h.to_participant)!;
    if (h.kind === 'answer' || h.kind === PARK_NOTE || FOLLOW_UPS.has(h.kind) || ADVISOR_KINDS.has(h.kind) || P.ASIDE_KINDS.has(h.kind)) continue;
    const acted = rounds.find((r) => r.agent === target.agent_name && r.n > h.base_round);
    if (acted) {
      run(c.db, 'UPDATE handoffs SET acted_at = ?, read_at = COALESCE(read_at, ?) WHERE id = ?', now(), now(), h.id);
      logEvent(c.db, 'handoff-acted', `H${h.id} acted on: ${target.agent_name} signed round ${acted.n}`, { task: task.id, participant: target.id });
      continue;
    }
    if (!h.read_at && readPast(task, h, target, rounds)) {
      run(c.db, 'UPDATE handoffs SET read_at = ? WHERE id = ?', now(), h.id);
      logEvent(c.db, 'handoff-read', `H${h.id} read: ${target.agent_name} passed round ${h.round}`, { task: task.id, participant: target.id });
    }
  }
}

export function setHold(c: Ctx, h: HandoffRow, why: string | null): void {
  if (h.hold_reason === why) return;
  // Only a pending handoff's reason: one cancelled meanwhile keeps the reason it was cancelled for.
  if (!run(c.db, "UPDATE handoffs SET hold_reason = ? WHERE id = ? AND status = 'pending'", why, h.id).changes) return;
  if (why) logEvent(c.db, 'handoff-held', `H${h.id} held: ${why}`, { task: h.task_id, participant: h.to_participant });
}

function deliverPending(c: Ctx, task: TaskRow, p: Prediction, followUps: Set<string> | null): void {
  // Answers first: a prompt that waited on a session's question is made in the pass that takes in the answer, before the answer's handoff is.
  const pending = all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'pending' ORDER BY kind = 'answer' DESC, id", task.id);
  const openQ = q.openQuestions(c.db, task.id);
  // A task being parked or parked: what its sessions would get waits for the resume. The park's own requests are its pass's to send.
  const parked = deferring(task);
  // Each session's answer that did not go in this pass: every other prompt for that session waits behind it.
  // So does one whose send was interrupted (reconcileSending), until evidence or the developer settles it: it may never have arrived.
  const unsent = new Map<string, HandoffRow>();
  for (const a of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND kind = 'answer' AND status IN ('sending', 'uncertain') ORDER BY id", task.id)) {
    if (!unsent.has(a.to_participant)) unsent.set(a.to_participant, a);
  }
  for (const h of pending) {
    // A park's own requests are its pass's to send; a message's, sendMessageHandoffs'.
    if (h.kind === PARK_NOTE || P.MESSAGE_KINDS.has(h.kind)) continue;
    if (!followUps && FOLLOW_UPS.has(h.kind)) continue;
    // A pending review handoff that the thread has moved past is obsolete.
    const current = isTurn(p) ? p.trigger : null;
    // The advisor's questions and answers are not turns of the review: ensureAdvisorHandoffs cancels them. Nor is a refused signal's notice.
    if (ADVISOR_KINDS.has(h.kind) || h.kind === P.SIGNAL_REJECTED || h.kind === P.STACK_NOTE || h.kind === P.GO_ON ? false : FOLLOW_UPS.has(h.kind) ? !followUps!.has(h.trigger_key) : h.kind !== 'answer' && h.trigger_key !== current) {
      if (openQ.length > 0 && p.next === 'waiting-on-yao' && p.why === 'question') {
        setHold(c, h, `paused: question Q${openQ[0]!.id} is waiting on the developer`);
        continue;
      }
      run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", `superseded: ${describePrediction(p)}`, h.id);
      logEvent(c.db, 'handoff-cancelled', `H${h.id} cancelled; the thread moved on`, { task: task.id });
      continue;
    }
    if (h.hold_reason && h.hold_reason.startsWith('the first review needs')) continue;
    // Only its own sessions' prompts wait: an answer to the workspace's advisor, whose session runs on, goes now.
    if (parked && q.participant(c.db, h.to_participant)?.task_id === task.id) {
      setHold(c, h, DEFERRED);
      continue;
    }
    const answer = unsent.get(h.to_participant);
    if (answer && h.kind !== 'answer') {
      setHold(c, h, `waiting: the answer to ${answer.trigger_key.slice('answer:'.length)} (H${answer.id}) goes first`);
      continue;
    }
    if (!sendHandoff(c, task, h) && h.kind === 'answer' && !unsent.has(h.to_participant)) unsent.set(h.to_participant, h);
  }
}

/**
 * Types one pending handoff into its recipient's session when every check
 * passes, and records it as sent; otherwise records why it waits. Returns
 * whether it was sent.
 */
export function sendHandoff(c: Ctx, task: TaskRow, h: HandoffRow): boolean {
  const target = q.participant(c.db, h.to_participant)!;
  const d = deliverable(c, target);
  if (!d.ok) {
    setHold(c, h, `waiting: ${d.why}`);
    return false;
  }
  const spent = advisorAtLimit(c.db, target);
  if (spent) {
    setHold(c, h, `waiting: ${spent}`);
    return false;
  }
  // It may have waited days, and the session gone on since: goOnPass cancels it.
  if (h.kind === P.GO_ON && !goOnStands(c, h)) return false;
  // A preference set since the session last heard from Callboard reaches it here, and only here.
  // deliverable() checked that the latest launch is the confirmed one we type into.
  // The advisor and the writer work for the developer across the workspace's tasks: no task's preferences reach them.
  const prefs = target.role === 'advisor' || target.role === 'writer' ? null : prefsDue(c.db, task, target);
  const into = q.latestLaunch(c.db, target.id)!;
  const sendingAt = now();
  // The claim: only a handoff still pending is sent. One cancelled since it was read (a park called off) stays cancelled.
  if (!run(c.db, "UPDATE handoffs SET status = 'sending', sending_at = ?, prefs = ?, launch_id = ? WHERE id = ? AND status = 'pending'", sendingAt, prefs, into.id, h.id).changes) return false;
  crashPoint('before-send', target.role);
  const res = c.adapter.deliver(target.adapter_ref!, handoffText({ prompt: h.prompt, prefs }));
  const sentAt = now();
  crashPoint('after-send', target.role);
  if (res.unsure) {
    // It may have been typed, or be typed yet: as after a crash while sending, evidence settles it, or the developer does. Never sent again by itself.
    run(c.db, "UPDATE handoffs SET status = 'uncertain', hold_reason = ? WHERE id = ?",
      `tmux stopped answering while Callboard typed it, so it may or may not have arrived. Resolve with: callboard handoff resolve H${h.id} --delivered|--resend`, h.id);
    logEvent(c.db, 'handoff-uncertain', `H${h.id} delivery uncertain: ${res.detail}`, { task: task.id, participant: target.id });
    c.out(`H${h.id} delivery uncertain; shown in attention`);
    return false;
  }
  if (!res.accepted) {
    // Nothing was typed: no launch has it.
    run(c.db, "UPDATE handoffs SET status = 'pending', hold_reason = ?, sending_at = NULL, launch_id = NULL WHERE id = ?", `adapter refused: ${res.detail}`, h.id);
    return false;
  }
  // Whether the prompt arrived is not judged here, from the screen a moment
  // later: a busy machine can leave a submitted prompt on screen for
  // seconds. Each pass looks for evidence instead (confirmReceipts), and
  // attention says when none has come within the receipt timeout.
  tx(c.db, () => {
    run(c.db, "UPDATE handoffs SET status = 'sent', sent_at = ?, hold_reason = NULL WHERE id = ?", sentAt, h.id);
    // Stamped when typing began: everything the session does about this
    // prompt (its prompt hook, its Stop) comes after that, however long
    // this process took to get here.
    run(c.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'callboard', 'delivered', NULL, ?)",
      `delivered-H${h.id}`, sendingAt, into.id, target.id, JSON.stringify({ nonces: [P.handoffNonce(h.id)] }));
    run(c.db, "UPDATE participants SET state = 'working', state_at = ? WHERE id = ?", sentAt, target.id);
    logEvent(c.db, 'handoff-sent', `H${h.id} ${h.kind} sent to ${target.agent_name} via ${target.adapter_ref}`, { task: task.id, participant: target.id });
  });
  c.out(`H${h.id} sent to ${target.agent_name}`);
  return true;
}

/** Receipts for a task that has no review thread (an advisor's own): interrupted sends resolved, and evidence of arrival recorded. */
export function settleHandoffs(c: Ctx, task: TaskRow): void {
  reconcileSending(c, task, []);
  confirmReceipts(c, task, []);
}

/** Records what a stacked task is to stand on now, and that GitHub shows it once it does. */
function restack(c: Ctx, task: TaskRow, x: PublishInput): void {
  const converged = x.converged?.commit ?? null;
  const fetched = (waits: string) => {
    const failed = fetchBase(task.repo, task.base);
    if (failed) logOnce(c.db, 'stack-waits', `${waits}${failed}`, task.id);
    return !failed;
  };
  noteInBase(c.db, task, () => fetched(`its work is not known to be in ${task.base} yet`));
  if (!moveOf(c.db, task.id)) return;
  noteTrouble(c.db, task);
  restand(c.db, task, () => fetched(`${task.id} is not moved onto ${task.base} yet`));
  const slug = githubSlug(remoteOf(task.repo));
  if (converged) settleMove(c.db, task, converged, () => {
    // Nothing there is older where nothing went: work that stays here waits for no answer from GitHub.
    if (!slug || !everPushed(c.db, task)) return null;
    // One read that failed is enough: the publish that waits on it says when GitHub is asked again.
    if (writeOf(c.db, task.id) || unreadHeld(c.db, task, x)) return undefined;
    return pausedRead(c.db, `head_read:${task.id}`, () => githubHead(slug, task.branch, task.repo), letPending);
  });
}

export function processTask(c: Ctx, task: TaskRow, delivery: boolean): void {
  const snap = taskSnapshot(c, task);
  recordRounds(c, task, snap.rounds);
  const publishing: PublishInput = { converged: snap.converged, delivery, parked: deferring(task) };
  if (!snap.solo) {
    settleQuestions(c, task, snap);
    // The developer's approval of a PR body is what publishes, with delivery on or off and whatever its sessions are doing.
    // Before an approval, the setting publishes a converged round as a draft, but only as part of automatic delivery, and not for a parked task.
    // Neither waits for GitHub beyond the pass's budget, and what follows waits for neither.
    checkOwed(c, task);
    // What a task of a stack is to stand on, before anything of it goes to GitHub, and then whether GitHub shows it.
    whenAnswered(() => githubStep(`stack:${task.id}`, { what: `reading what ${task.id} builds on`, task: task.id }, () => restack(c, task, publishing)));
    whenAnswered(() => githubStep(`publish:${task.id}`, { what: `publishing ${task.id}`, task: task.id }, () => publishPass(c, task, publishing)));
    // The advisor's briefing goes on the PR Callboard opened, as a comment.
    whenAnswered(() => githubStep(`post:${task.id}`, { what: `posting the briefing of ${task.id}`, task: task.id }, () => postBriefings(c, task)));
  }
  // Nothing of a solo task goes to GitHub by Callboard, but others may wait for its work to reach the base.
  if (snap.solo) whenAnswered(() => githubStep(`stack:${task.id}`, { what: `reading whether the work of ${task.id} is in its base`, task: task.id }, () => restack(c, task, publishing)));
  // A docs task's checks run here, in the pass, so the views find them cached.
  if (templateOfTask(c.db, task)) openChecks(c.db, task, snap.rounds);
  if (snap.prediction.next === 'converged') recordChecked(c.db, task, snap.prediction.round.n);
  reconcileSending(c, task, snap.rounds);
  confirmReceipts(c, task, snap.rounds);
  trackProgress(c, task, snap.rounds);
  recordPrediction(c, task, snap.prediction, snap.rounds.length, delivery);
  // A message the developer delivered, and its outcome, go with delivery off too: delivering is their explicit step.
  if (!delivery) {
    sendMessageHandoffs(c, task);
    return;
  }
  whenAnswered(() => ensureHandoff(c, task, snap.prediction, snap.rounds));
  // Null while GitHub has not answered: the follow-ups made before stay as they are.
  let followUps: Set<string> | null = null;
  whenAnswered(() => {
    followUps = ensureFollowUps(c, task, snap);
  });
  ensureAnswerHandoffs(c, task, snap.rounds);
  ensureAdvisorHandoffs(c, task, lastRoundNumber(snap.rounds));
  deliverPending(c, task, snap.prediction, followUps);
  // After the answers: one made in this pass goes before a message to the same session.
  sendMessageHandoffs(c, task);
}

/** One watcher pass: each thread is read at most once in it (threadPass), however many steps ask for it. */
export function tick(c: Ctx): void {
  // First a rename a crash cut short: until its folders have moved, the pass would look for them where they are not.
  const left = finishRename(c.db);
  if (left) c.out(`${renameLeftText(left)}; ${RENAME_ACTION}`);
  githubBudget(c.db, () => threadPass(() => pass(c)));
}

/**
 * The pass. It asks tmux once before any step that needs a session. When
 * tmux does not answer then, or stops answering later, the pass takes no
 * session for gone: it leaves out what is left that starts, ends, or judges
 * one, does the rest, and records since when (recordTmux), which attention
 * lists as [tmux]. Some steps handle a timeout themselves, so the adapter's
 * count of them tells the pass too. Nor does it type anything after that,
 * though tmux may answer again (deliverable, through Ctx.stuck): what it
 * knows of the sessions is from before, and the next pass looks afresh.
 */
function pass(ctx: Ctx): void {
  const c: Ctx = { ...ctx, stuck: () => (check(), stuck) };
  const timeouts = c.adapter.timeouts;
  let stuck = false;
  const check = () => {
    if (stuck || c.adapter.timeouts === timeouts) return;
    stuck = true;
    recordTmux(c, false);
  };
  /** Runs a step that needs tmux, unless tmux has stopped answering. */
  const withTmux = (step: () => void) => {
    check();
    if (stuck) return;
    try {
      step();
    } catch (e) {
      if (!(e instanceof TmuxTimeout)) throw e;
      stuck = true;
      recordTmux(c, false);
    }
  };
  progress('taking in what sessions reported');
  ingestSpool(c);
  peersAgain(c);
  progress('looking at the sessions');
  withTmux(() => void c.adapter.sessions());
  withTmux(() => reconcileLaunches(c));
  withTmux(() => refreshParticipants(c));
  try {
    // First what an earlier pass asked of GitHub, for closed tasks too: a PR it opened is recorded before it is polled.
    settlePublishes(c);
    settlePosts(c);
    dropOthersDrafts(c);
    watchPrs(c);
    // On what the polls saw, before the requests are sent.
    retestPass(c);
    // After the polls, which say whether a request is still about the PR as it is.
    watchRuns(c);
  } catch (e) {
    logEvent(c.db, 'error', `pull requests: ${(e as Error).message}`);
    c.out(`error watching pull requests: ${(e as Error).message}`);
  }
  try {
    // Before the tasks: what applies in a folder follows its address.
    recordFolders(c.db);
    readVisibilities(c.db);
    noteCiTasks(c.db);
    noteStacks(c.db);
  } catch (e) {
    logEvent(c.db, 'error', `repositories: ${(e as Error).message}`);
    c.out(`error reading repositories: ${(e as Error).message}`);
  }
  for (const ini of all<{ id: string; delivery: number }>(c.db, "SELECT id, delivery FROM initiatives WHERE lifecycle = 'active' ORDER BY created_at")) {
    for (const task of q.tasksOf(c.db, ini.id)) {
      if (task.closed_at) continue; // callboard close: no predictions, handoffs, or derive proposals.
      progress('working on a task', task.id);
      try {
        // Parking first: a park that ends the sessions now, or a task found lost, defers this pass's handoffs.
        // Park is the developer's explicit step, as close is, so it types its requests and /exit with delivery off too.
        withTmux(() => parkPass(c, task));
        processTask(c, q.task(c.db, task.id)!, ini.delivery === 1);
      } catch (e) {
        logEvent(c.db, 'error', (e as Error).message, { task: task.id });
        c.out(`error on ${task.id}: ${(e as Error).message}`);
      }
    }
  }
  // Messages on their way: delivered once their handoffs went (a receipt this pass confirmed counts), not delivered
  // when their targets' tasks closed; each sender is told, by a handoff the next pass sends.
  settleMessages(c);
  // Answered closes: a task the developer answered "close it" about closes once
  // nothing blocks it. Merged tasks: one whose PR merged closes once nothing waits on it. Left
  // closes: a close that left sessions running finishes once they have exited.
  // Schedules: a due time queues its run's task, and an auto-merge run's PR
  // merges once it may. Memory: a launch that waits starts once memory is available; a laned
  // session's scratch goes once it has ended; the sweep lists what Callboard
  // does not track; usage reads what sessions appended
  // to their transcripts, for the agents view; copies keeps the stripped sources lanes see up to date and removes old ones; session logs deletes, once a
  // day, the logs of sessions whose task closed sessions.keep-days ago,
  // each read to its end first; background work reads the CPU
  // time of idle sessions' commands, so a view can tell one that makes
  // progress from one that has stopped. None stops the pass.
  // Those marked tmux start, end, or judge sessions, so they wait for a tmux that answers.
  for (const [what, needs, step] of [['answered closes', 'tmux', () => closeAnswered(c)], ['merged tasks', 'tmux', () => closeMerged(c)], ['left closes', 'tmux', () => finishLeftCloses(c)], ['schedules', 'tmux', () => schedulePass(c)], ['advisor', 'tmux', () => advise(c)], ['questions the advisor held', '', () => openAdvised(c)], ['writer', 'tmux', () => writers(c)], ['digest', '', () => settleDigests(c)], ['waiting launches', 'tmux', () => startWaiting(c)], ['memory', '', () => trackMemory(c.db)], ['lane scratch', 'tmux', () => releaseScratch(c)], ['sweep', 'tmux', () => sweep(c)], ['copies', '', () => copiesPass(nowMs())], ['usage', '', () => collectUsage(c)], ['turns that ended on an error', 'tmux', () => goOnPass(c)], ['session logs', 'tmux', () => sessionLogsStep(c)], ['background work', 'tmux', () => trackBackground(c)]] as const) {
    progress(`doing its housekeeping (${what})`);
    try {
      if (needs) withTmux(step);
      else step();
    } catch (e) {
      logEvent(c.db, 'error', `${what}: ${(e as Error).message}`);
      c.out(`error in ${what}: ${(e as Error).message}`);
    }
  }
  check();
  if (!stuck) recordTmux(c, true);
  recordPass(c.db);
}

export { signatureProblem };

/**
 * The prompt Callboard would send for the task's current turn. fresh: for
 * callboard relay show, which gives it to the developer to paste: read as a
 * delivery reads it, with the base fetched and waited for.
 */
export function wouldSend(c: Ctx, task: TaskRow, o: { fresh?: boolean } = {}): { to: ParticipantRow; text: string; trigger: string } | null {
  const snap = taskSnapshot(c, task);
  const p = snap.prediction;
  if (!isTurn(p) || !p.trigger || !p.target) return null;
  const to = q.participant(c.db, p.target.participantId)!;
  const prompt = composePrompt(c, task, p, to, 0, snap.rounds, o.fresh ? freshClash(c, task, p) : undefined).replace(P.handoffNonce(0), '[callboard shadow relay]');
  const text = handoffText({ prompt, prefs: prefsDue(c.db, task, to) });
  return { to, text, trigger: p.trigger };
}
