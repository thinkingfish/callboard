// The status overview and the attention list.
import { parseSwitches, switchesText } from './core/switches.ts';
import { laneStatusLine } from './lanes.ts';
import { type DB, now } from './db.ts';
import { nowIso, nowMs } from './clock.ts';
import {
  type DerivationRow, type HandoffRow, type InitiativeRow, type LaunchRow, type ParticipantRow, type PrRow, type PublishRow, type QuestionRow, type ReportRow, type TaskRow,
  all, one, q, requesterOf, requesterText,
} from './store.ts';
import { basename } from 'node:path';
import { checkProfile } from './launch.ts';
import { ownerOf, scopeOf } from './derive.ts';
import { hasAuthor, deliverable, describePrediction, holdingQuestions, receiptOverdue, receiptTimeout, reportSummary, sinceResume, submissionOwed, taskSnapshot, turnBegan, typedHold, type Ctx, type TaskSnapshot } from './engine.ts';
import { composerDraft, unlessStuck } from './adapters/tmux.ts';
import { handoffNonce, SIGNAL_REJECTED } from './core/prompts.ts';
import { answeredClose, closeInProgress, endsByItself, leftoverSessions, mergedCloseWaits } from './close.ts';
import { exchangeRounds, isNotStarted, isTurn, unconvergedReviewerRounds, carriedWords, type Convergence, type Prediction, type SubmissionRef } from './core/predict.ts';
import { chainForTask, ciChoice, ciDecides, draftAtConvergence, heldText, maxRoundsCommand, roundCapSource, rowsFor, type RoundCap } from './prefs.ts';
import { nextInQueue, notStartedLines, queueLine, queueOf, readyInOrder, readyItem, standOf } from './queue.ts';
import { type Round, readPosition } from './core/thread.ts';
import { MOST_STARTS } from './startagain.ts';
import { pausing, waitOf, forceCommand, heldLaunch, resourceItems, startsOnce, stuckAction, stuckHolder, stuckLine, tmuxStuckSince, viewOf, waitingStage, waitText, watcherAdvice, watcherHealth, watcherLine } from './gate.ts';
import { mergeCheck } from './scope.ts';
import { baseOf, belowBranch, goingInto, mergedAway, moveOf, stackHold } from './stackwork.ts';
import { ownFilesChanged } from './carry.ts';
import { fileNames } from './core/conflicts.ts';
import { stackItems } from './stacktrouble.ts';
import { otherPrConflicts } from './conflicts.ts';
import { checkedAgainst, decisionOf, docsStatusLines, isDocsTask, labelOf, openChecks, readersOf, trackedOf } from './docs.ts';
import { short } from './core/docs.ts';
import { localTime } from './ideas.ts';
import { goesOnAt, type TurnError } from './turnerrors.ts';
import { type Background, type Procs, backgroundText, idleAfterMinutes, idleBackground, lazyProcs, waitingAfterMinutes } from './background.ts';
import { blockingCheck, hitsOf, privateNamesFor, shownNames, unscanned } from './privacy.ts';
import { inIdentity, placesOf, placesSummary, redact } from './core/privacy.ts';
import { unsureWrite } from './github.ts';
import { ciPassFor, ciTrouble, unreadCi } from './cigate.ts';
import { inRefusedItem, refusedItem, retestLine } from './retest.ts';
import { askedFor } from './cirun.ts';
import { ciJobs, ciPassed, parsePrUrl, prHold, prRef, prSummary, type PrRef, readyCommand, readyWanted, unapproved, unreadSinceClose } from './prwatch.ts';
import { unreachable } from './core/ghwrites.ts';
import { unpostedBriefing, unreached, unsent } from './outage.ts';
import { approvedBody, bodyDrift, checksWord, forCommit, openedBeside, overCommit, publishProblem, type PublishInput } from './publishing/publish.ts';
import { diffSummary } from './core/document.ts';
import { createHash } from 'node:crypto';
import { deniedIn, deniedText } from './denials.ts';
import { describePrompt, leftUndone, stoppedAfterMinutes, unsignalledStop } from './speakers.ts';
import { launchWaitItems } from './launchwaits.ts';
import { type Delegated, delegatedSummary, delegatesOf, holdCausedBy, isHeld, isYours, releaseCommand, lastDelegatedAction, latestNote, markDelegated, staleAfterMinutes, yoursLabel } from './delegate.ts';
import { advisorStopped, advisorLine, advisorsFull, briefingLine, briefingOf, heldApproval, overdueWork, proposalsHeld, unreadAdvice } from './advisor.ts';
import { offeredBriefing } from './publishing/briefingpost.ts';
import { stackLine } from './overview.ts';
import { adviceWait, heldByAdvice } from './points.ts';
import { writerItems } from './writer.ts';
import { messageItems } from './message.ts';
import { REACHABLE, rejectionsToSee } from './rejected.ts';
import { digestItems } from './digest.ts';
import { openDelegateQuestions, questionFiles } from './standing.ts';
import { priceItems } from './usage.ts';
import { policyItems } from './policy.ts';
import { scheduleItems, taskScheduleLines } from './schedule.ts';
import { MAX_ADVISOR_SESSIONS, resolvePrefs } from './core/prefs.ts';
import { placeOf } from './repository.ts';
import { DEFERRED, deferring, PARK_NOTE, isLost, parkLine, parkNotes, parkState, parkedItem, sessionEndedItem } from './park.ts';
import { numbersText, taskName, titleBeyond } from './core/names.ts';
import { ATTENTION_SECTIONS, attentionSection, bySection, itemRef, type AttentionSection, stepsText, type Asked, askedItem, itemTextLines } from './core/attention.ts';
import { ageLine } from './documents.ts';

export function ago(iso: string | null): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((nowMs() - Date.parse(iso)) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/**
 * A recorded time for "already happened" messages: the local clock time
 * today, or the local date and time on another day.
 */
export function clock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const today = new Date(nowMs());
  const sameDay = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  return sameDay ? hm : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
}

/** The stage line of status: where a task's exchange stands. */
export function stage(rounds: Round[], p: Prediction, solo: boolean): string {
  if (solo) return p.next === 'finished' ? `solo: ${p.report.outcome === 'no-go' ? 'no-go' : 'finished'}, report R${p.report.id} ${ago(p.report.at)}` : 'solo: no review; the worker reports when it is done';
  const reviewerRounds = rounds.filter((r) => r.role === 'reviewer').length;
  if (p.next === 'converged') return `review converged at round ${p.round.n} (commit ${p.round.commit.slice(0, 10)})${carriedWords(p)}`;
  if (p.next === 'author' && p.kind === 'implement') return `plan converged at round ${p.round!.n} (commit ${p.round!.commit.slice(0, 10)}); implementation`;
  if (rounds.length === 0) return p.next === 'reviewer' ? 'submitted; awaiting first review' : 'implementation';
  return `agent review: ${rounds.length} round(s), ${reviewerRounds} by the reviewer`;
}

/** What one participant is doing or waiting for, in words. */
export function waitingFor(c: Ctx, part: ParticipantRow, p: Prediction, pending: HandoffRow[], questions: QuestionRow[]): string {
  const db = c.db;
  const task = q.task(db, part.task_id);
  const park = task ? parkState(task) : null;
  if (park?.kind === 'parked' && ['launching', 'running', 'unconfirmed', 'ambiguous'].includes(part.status)) {
    const held = typedHold(db, part);
    return held ? 'parked, but you typed into it: Callboard ends this session once you release it' : 'parked: Callboard is ending this session';
  }
  if (park?.kind === 'parked') {
    const deferred = pending.filter((h) => h.to_participant === part.id && h.hold_reason === DEFERRED);
    return `session ended (parked)${deferred.length ? `; ${deferred.map((h) => `H${h.id} (${h.kind})`).join(', ')} waits for the resume` : ''}`;
  }
  if (part.status === 'offline' && isLost(db, part)) return `its session ended unexpectedly at ${part.state_at ? clock(part.state_at) : '?'}; to start it again: callboard resume ${part.task_id}`;
  const mine = pending.find((h) => h.to_participant === part.id && h.kind !== PARK_NOTE);
  const asked = questions.find((x) => x.raised_by === part.id);
  if (park?.kind === 'parking') {
    const ask = pending.find((h) => h.to_participant === part.id && h.kind === PARK_NOTE);
    if (ask) return `asked for its handoff note (H${ask.id}): ${ask.hold_reason ?? 'ready to send'}`;
  }
  if (asked) return `waiting on the developer: Q${asked.id} "${asked.text}"`;
  const again = part.status === 'running' && part.state === 'idle' ? goesOnAt(c, part) : null;
  if (again && !mine) return `its turn ended on ${again.e.of === 'limit' ? 'a usage limit' : 'an error'} ("${again.e.error}"); Callboard asks it to go on at ${clock(again.at)}`;
  if (mine && mine.status === 'uncertain') return `handoff H${mine.id} delivery uncertain; needs the developer`;
  if (mine) return `handoff H${mine.id} (${mine.kind}) pending: ${mine.hold_reason ?? 'ready to send'}`;
  const sent = one<HandoffRow>(db, "SELECT * FROM handoffs WHERE to_participant = ? AND status = 'sent' ORDER BY id DESC LIMIT 1", part.id);
  if (p.next === 'converged') return 'review converged';
  if (p.next === 'finished') {
    const how = p.report.outcome === 'no-go' ? 'no-go: could not do the chore' : 'finished: signalled done';
    return `${how}, report R${p.report.id} (callboard report show ${part.task_id})`;
  }
  if (p.next === 'waiting-on-yao') return `held: ${p.reason}`;
  const w = heldLaunch(db, part.id);
  if (w) return `waiting to start: ${waitText([w])}`;
  if (isNotStarted(p)) return 'planned, not started';
  if (part.role === 'worker') return 'working on the chore';
  if (p.next === part.role) {
    if (sent && !sent.acted_at && receiptOverdue(db, sent)) return `H${sent.id} (${sent.kind}) was typed in ${ago(sent.sending_at)}, with no sign yet that it arrived; see callboard attention`;
    if (sent && !sent.acted_at) return `working on H${sent.id} (${sent.kind}${sent.read_at ? ', round read' : ''})`;
    if (p.kind === 'docs-return') return 'fixing what you sent back';
    if (p.kind === 'implement') return 'implementing the reviewed plan';
    return part.role === 'author' ? 'working on the next revision' : 'its turn to review';
  }
  const other = task ? labelOf(db, task, part.role === 'reviewer' ? 'author' : 'reviewer') : part.role === 'reviewer' ? 'author' : 'reviewer';
  return part.role === 'reviewer'
    ? (p.next === 'author' && (!p.trigger || p.kind === 'implement') ? `waiting for the ${other} to submit` : `waiting for the ${other}'s reply`)
    : `waiting for the ${other}`;
}

/** A note's first line, cut short, for status. */
function noteGist(text: string): string {
  const first = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';
  return first.length > 100 ? `${first.slice(0, 99)}…` : first;
}

/**
 * " · L<id> <status> (<cause>), started by <who>" for a participant's latest
 * launch, or ''. A launch from before Callboard recorded who asked for it
 * leaves that out.
 */
export function launchLine(db: DB, part: ParticipantRow): string {
  const l = q.latestLaunch(db, part.id);
  if (!l) return '';
  const by = requesterOf(l);
  return ` · L${l.id} ${l.status}${l.cause ? ` (${l.cause})` : ''}${by ? `, started by ${requesterText(by)}` : ''}`;
}

/** Handoffs of a task that are not settled yet: pending, being sent, or uncertain. */
export function openHandoffs(db: DB, taskId: string): HandoffRow[] {
  return all<HandoffRow>(db, "SELECT * FROM handoffs WHERE task_id = ? AND status IN ('pending', 'sending', 'uncertain')", taskId);
}

/**
 * What status says about an open task's session: who, its harness, how it
 * was last seen, its launch, and any typed hold. The profile is left out:
 * plan shows the account a launch binds to, and a profile problem is its own
 * warning. An idle session with background work running says so (bg).
 */
export function sessionLine(db: DB, part: ParticipantRow, bg: Background | null = null): string {
  const state = bg ? `${part.state} · ${backgroundText(bg)}` : part.state;
  const seen = part.status === 'external' ? 'external session' : `${part.status}/${state}, seen ${ago(part.last_seen_at)}`;
  const held = typedHold(db, part);
  const typed = held ? ` · ${holdWords(db, held, part)}, held until: ${releaseCommand(db, part)}` : '';
  const h = heldLaunch(db, part.id);
  const waiting = !h ? ''
    : pausing(h.w) ? ` · starts again by itself at ${clock(h.w.not_before!)} (try ${h.w.failures + 1} of ${MOST_STARTS}), or now with: callboard retry ${part.id}`
    : parkState(h.task) ? ` · waiting to start since ${clock(h.w.since)}; the task is parked, so it starts once it is resumed (callboard resume ${h.task.id}) and there is room`
      : ` · waiting to start since ${clock(h.w.since)}: ${waitText([h])}; starts by itself once ${startsOnce(h)}${h.until ? '' : `, or now with: ${forceCommand(part)}`}`;
  return `${part.agent_name} · ${part.harness}${part.model ? ` ${part.model}` : ''} · ${seen}${launchLine(db, part)}${typed}${waiting}`;
}

/**
 * callboard status: every active initiative and its open tasks, with
 * opts.all the closed ones and other initiatives too. With opts.task, that
 * one task, open or closed, under its initiative's name: the initiative's
 * goal and progress are left out, since they can name other tasks.
 */
export function statusText(c: Ctx, opts: { all?: boolean; client?: string; task?: TaskRow } = {}): string {
  const only = opts.task;
  if (only) opts = { ...opts, client: q.initiative(c.db, only.initiative_id)!.client };
  const out: string[] = [];
  const procs = lazyProcs(c);
  const waiting = waitingTurns(c, opts.client, procs);
  const inis = only ? [q.initiative(c.db, only.initiative_id)!] : all<InitiativeRow>(c.db, `SELECT * FROM initiatives ${opts.all ? "WHERE lifecycle NOT IN ('advisor', 'writer')" : "WHERE lifecycle = 'active'"} ORDER BY created_at`)
    .filter((i) => !opts.client || i.client === opts.client);
  const v = viewOf(c.db, opts.client);
  const health = watcherHealth(c.db, v.client);
  const stuck = stuckHolder(c.db);
  if (stuck) out.push(`! ${stuckLine(stuck, v.client === null)}\n  To ${stuckAction(stuck)}\n`);
  else if (health.stale) out.push(`! ${watcherLine(health, v)}\n  ${watcherAdvice(health)}\n`);
  if (inis.length === 0) out.push('No initiatives tracked.');
  const laned = new Set<string>();
  const initiativeLines = (ini: InitiativeRow) => {
    const lines = ini.goal ? [`  Goal      ${ini.goal}`] : [];
    // One line per workspace, under its first initiative: whether its sessions run in a namespaced lane.
    if (!laned.has(ini.client)) {
      laned.add(ini.client);
      lines.push(`  Lane      ${laneStatusLine(c.db, ini.client)}`);
    }
    if (ini.progress) lines.push(`  Progress  ${ini.progress} (noted ${ago(ini.progress_at)})`);
    const scope = scopeOf(c.db, ini.id);
    if (scope.length) lines.push(`  Scope     ${scope.join(', ')} (derived tasks start without asking)`);
    return lines;
  };
  for (const ini of inis) {
    out.push(`■ ${ini.name} [${ini.id}]  workspace ${ini.client} · ${ini.delivery ? 'delivery ON' : 'shadow (predict only)'}${ini.lifecycle !== 'active' ? ` · ${ini.lifecycle}` : ''}`);
    if (!only) out.push(...initiativeLines(ini));
    const iq = queueOf(c, ini.id);
    const next = nextInQueue(c.db, iq);
    const line = only ? null : queueLine(c.db, iq, next);
    if (line) out.push(`  Queue     ${line}`);
    // Open tasks as the queue has them, a stack's top first; then the closed ones, which are hidden unless --all.
    const order = iq.groups.flatMap((g) => [...g.tasks].reverse());
    const listed = only ? [only] : [...order.map((id) => q.task(c.db, id)!), ...q.tasksOf(c.db, ini.id).filter((t) => t.closed_at)];
    for (const t of listed) {
      const from0 = out.length;
      taskLines(t);
      const g = only ? undefined : iq.groups.find((x) => x.tasks.length > 1 && x.tasks.includes(t.id));
      // The line that joins a stack's tasks, down the left of their lines.
      if (g) {
        const at = g.tasks.indexOf(t.id);
        const lines = out.splice(from0).join('\n').split('\n');
        const mark = at === g.tasks.length - 1 ? '┌' : at === 0 ? '└' : '├';
        out.push(...lines.map((l, i) => `  ${i === 0 ? mark : at === 0 ? ' ' : '│'} ${l.slice(2)}`));
      }
    }
    out.push('');
    function taskLines(t: TaskRow): void {
      if (t.closed_at) {
        // Hidden unless --all or named, where it shows how it ended.
        if (!opts.all && !only) return;
        out.push(`  ▸ ${numbersText(t.id, prRef(q.pr(c.db, t.id))?.ref)}  ${taskName(t)}  (${basename(t.repo)}, branch ${t.branch}${t.template ? `, template ${t.template}` : ''})`);
        if (titleBeyond(t)) out.push(`    Title   ${titleBeyond(t)}`);
        if (switchesText(parseSwitches(t))) out.push(`    Off     ${switchesText(parseSwitches(t))} (this task's sessions only)`);
        out.push(`    Closed  ${t.outcome} ${ago(t.closed_at)} (${t.closed_at})${t.close_reason ? `: ${t.close_reason}` : ''}${closeInProgress(c.db, t) ? '; its sessions are being ended' : ''}`);
        if (trackedOf(c.db, t.id).some((x) => x.pinned)) out.push(`    Checked against ${checkedAgainst(c.db, t, one<{ r: number | null }>(c.db, 'SELECT MAX(round) AS r FROM docs_checked WHERE task_id = ?', t.id)?.r ?? null)}`);
        const last = lastDelegatedAction(c.db, t.id);
        if (last) out.push(`    Last    ${last.detail}, ${ago(last.at)}`);
        for (const part of q.participantsOf(c.db, t.id)) {
          const seen = part.status === 'external' ? 'external session, yours to close' : `${part.status}${part.status === 'ended' ? '' : `/${part.state}`}`;
          out.push(`    ${labelOf(c.db, t, part.role).padEnd(8)} ${part.agent_name} · ${part.harness} · ${seen}${launchLine(c.db, part)}`);
        }
        return;
      }
      let snap;
      try {
        snap = taskSnapshot(c, t);
      } catch (e) {
        out.push(`  ▸ ${numbersText(t.id, prRef(q.pr(c.db, t.id))?.ref)}  ${taskName(t)}: cannot read thread: ${(e as Error).message.split('\n')[0]}`);
        return;
      }
      const pending = openHandoffs(c.db, t.id);
      const questions = q.openQuestions(c.db, t.id);
      const from = t.derived_from ? `, derived from ${t.derived_from}` : '';
      // A template without a reviewer reads no bridge, so none is shown.
      const shape = `${t.template ? `, template ${t.template}` : snap.solo ? ', solo' : ''}${snap.solo ? '' : snap.bridge ? `, bridge v${snap.bridge}` : ', no bridge'}`;
      const pr = q.pr(c.db, t.id);
      out.push(`  ▸ ${numbersText(t.id, prRef(pr)?.ref)}  ${taskName(t)}  (${basename(t.repo)}, branch ${t.branch}${shape}${from})`);
      if (titleBeyond(t)) out.push(`    Title   ${titleBeyond(t)}`);
      // What an A/B arm runs without: the skills and plugins its sessions start with turned off.
      const off = switchesText(parseSwitches(t));
      if (off) out.push(`    Off     ${off} (this task's sessions only)`);
      const waits = notStartedLines(c.db, t.id, snap.prediction, opts.client);
      out.push(`    Stage   ${waits?.stage ?? waitingStage(c.db, t) ?? stage(snap.rounds, snap.prediction, snap.solo)}`);
      out.push(`    Next    ${describePrediction(snap.prediction)}`);
      if (snap.cap) out.push(`    Cap     ${unconvergedReviewerRounds(snap.rounds, snap.submissions)} of ${snap.cap.cap} reviewer rounds without convergence; the cap is ${roundCapSource(snap.cap)}`);
      if (waits) out.push(`    Start   ${waits.start}`);
      const stand = standOf(c.db, iq, t.id, next, opts.client);
      if (stand.place) out.push(`    Queue   ${stand.place}`);
      const on = belowBranch(c.db, t);
      const stack = [only && stand.stack, on && `builds on ${on.id}'s branch, ${on.branch}`].filter(Boolean).join('; ');
      if (stack) out.push(`    Stack   ${stack}`);
      if (stand.needs) out.push(`    Needs   ${stand.needs}`);
      const coming = pr ? null : draftComing(c.db, t);
      // What the lead's check before merging can reuse: the recorded check of the head a merge would take.
      const open = pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED' ? { number: pr.number, repo: pr.repo, head: pr.head_oid, base: pr.base_oid, baseRef: pr.base_ref, polledAt: pr.polled_at, ci: ciJobs(pr), passed: ciPassFor(c.db, t) ?? ciPassed(pr), asked: askedFor(c.db, pr), retest: snap.solo ? null : retestLine(c, t, pr) } : null;
      // A solo task has none, but where someone asked CI for a run on it.
      const checked = (snap.solo && !open?.asked.any) || pr?.state === 'MERGED' || pr?.state === 'CLOSED' ? null : mergeCheck(t.repo, t.branch, t.base, open, ciChoice(c.db, t));
      // Its reads may be older than the poll interval while GitHub is slow.
      const later = open && pr!.poll_started_at ? `; GitHub has not answered the ${pr!.polled_at ? 'newer ' : ''}read begun at ${pr!.poll_started_at} yet` : '';
      // Said once: beside the check it dates, or, where there is none (a solo task), beside the PR's own state.
      if (pr) out.push(`    PR      ${prSummary(c.db, pr)} (${pr.url})${checked ? '' : later}`);
      else if (coming) out.push(`    PR      ${coming}`);
      const below = open && stackHold(c.db, t);
      const hold = [below, open && prHold(c.db, pr!)].filter(Boolean).join('; and ');
      // Only the lead is told of a conflict with another open PR: neither author has anything to fix until one of them merges.
      const beside = open && !snap.solo ? otherPrConflicts(c.db, t, pr!) : null;
      // GitHub closes a PR whose base branch is deleted by a push or by gh pr merge --delete-branch, and does not reopen it without that branch.
      const above = open ? goingInto(c.db, t) : [];
      const keep = above.length ? `When it merges, keep ${t.branch} on GitHub until Callboard has moved ${above.map((x) => `PR #${x.number}`).join(' and ')} off it: deleting it can close ${above.length > 1 ? 'those PRs' : 'that PR'}.` : null;
      if (checked || hold || beside || keep) out.push(`    Check   ${[hold && `Not to merge yet: ${hold}.`, checked && `${checked}${later}${later && (beside || keep) ? '.' : ''}`, beside, keep].filter(Boolean).join(' ')}`);
      const parked = parkLine(c, t, clock);
      if (parked) {
        out.push(`    Parked  ${parked}`);
        const notes = parkNotes(c.db, t);
        for (const { p: np, note } of notes) out.push(`            note from ${sessionName(c.db, np)}, ${clock(note.at)}: ${noteGist(note.text)}`);
        if (notes.length) out.push(`            the notes in full: callboard park show ${t.id}`);
      }
      if (snap.parts.length === 0) {
        if (!waits) out.push('    (no participants assigned)');
      } else {
        for (const role of snap.solo ? (['worker'] as const) : (['author', 'reviewer'] as const)) {
          if (!snap.parts.some((p) => p.role === role)) out.push(`    ${labelOf(c.db, t, role).padEnd(8)} (none: callboard plan ${t.id} --role ${role}, or callboard assign)`);
        }
      }
      out.push(...docsStatusLines(c.db, t, snap.rounds, snap.prediction.next === 'converged' ? snap.prediction.round.n : null));
      for (const part of snap.parts) {
        out.push(`    ${labelOf(c.db, t, part.role).padEnd(8)} ${sessionLine(c.db, part, idleBackground(procs, part))}`);
        out.push(`             ${waitingFor(c, part, snap.prediction, pending, questions)}`);
      }
      for (const w of waiting.filter((x) => x.task === t.id)) {
        out.push(`    Waiting ${w.who}, idle on its turn since ${clock(w.since)}, is ${w.text}. Not an idle turn while that work makes progress, for up to ${waitingAfterMinutes(c.db)} min (waiting-after).`);
      }
      for (const l of taskScheduleLines(c, t)) out.push(`    Schedule ${l}`);
      for (const qn of questions) out.push(`    ? Q${qn.id} open ${ago(qn.created_at)}: ${qn.text}`);
      for (const l of delegateLines(c.db, t.id)) out.push(`    ${l}`);
    }
  }
  return out.join('\n');
}

/**
 * What status says about a task's delegates: each agent holding a
 * delegation that covers it and that has posted a status, with the latest
 * one, and the latest action a delegate took on the task.
 */
export function delegateLines(db: DB, taskId: string): string[] {
  const out: string[] = [];
  // Only a delegate that has posted a status: a delegation over a whole initiative would otherwise add a line to every task.
  for (const d of delegatesOf(db, taskId)) {
    const n = latestNote(db, taskId, d.agent);
    if (n) out.push(`Delegate ${d.agent} (${d.kinds.join(', ')}): "${n.text}", ${ago(n.at)}`);
  }
  const last = lastDelegatedAction(db, taskId);
  if (last) out.push(`Last    ${last.detail}, ${ago(last.at)}`);
  return out;
}

/**
 * A handoff typed into a session with no sign, past the receipt timeout, that
 * the session received it. It clears by itself when evidence comes; until
 * then the developer looks at the session and says what happened.
 */
function unconfirmedItem(c: Ctx, t: { id: string; ini_name: string }, h: HandoffRow, to: ParticipantRow): AttentionItem {
  const info = to.adapter_ref ? unlessStuck(() => c.adapter.inspect(to.adapter_ref!), null) : null;
  const name = sessionName(c.db, to);
  const where = to.adapter_ref ? c.adapter.attachCommand(to.adapter_ref) : `${name}'s session`;
  // A hint only: a busy screen can show a submitted prompt where a draft would be.
  const draft = info ? composerDraft(info.rawScreen) : null;
  const sitting = draft?.includes(handoffNonce(h.id).slice(0, 20)) ? ' Its text appears to be in the input box, not submitted.' : '';
  return {
    key: `handoff-unconfirmed:H${h.id}`, kind: 'handoff-unconfirmed', initiative: t.ini_name, task: t.id, at: h.sending_at, participant: to.id,
    text: `Callboard typed H${h.id} (${h.kind}) into ${name}'s session ${ago(h.sending_at)}, and after ${receiptTimeout(c.db)}s nothing shows it arrived: no prompt hook carried its marker, and ${name} has not answered.${sitting} If it arrives, this clears by itself.`,
    action: `look in ${where}: if the prompt sits in the input box, press Enter there; if it was received, callboard handoff resolve H${h.id} --delivered; if it was lost, callboard handoff resolve H${h.id} --resend`,
  };
}

/**
 * What a [hold-round-cap] item asks the developer to do: raise this task's
 * cap, or the default where this task's value came from. A task with its
 * own cap keeps it whatever the default becomes.
 */
export function roundCapAction(task: string, rc: RoundCap): string {
  const own = `callboard cap ${task} <reviewer rounds>`;
  const pref = maxRoundsCommand(rc);
  if (rc.from === 'task') return `decide: raise this task's cap with ${own}, or leave the exchange stopped. The default, ${pref.command}, does not reach a task with its own cap`;
  return `decide: raise this task's cap with ${own}, or the default for ${pref.reaches} with ${pref.command}, or leave the exchange stopped`;
}

export interface AttentionItem {
  /** Identity across passes: an item with the same key is the same item. */
  key: string;
  kind: string;
  initiative: string;
  task: string;
  text: string;
  /** A question's text in its parts, which show as paragraphs, the question apart from the rest. */
  asks?: Asked;
  /** The text for a push, when text carries more than a one-line summary should (a question's own words). */
  brief?: string;
  action: string;
  at: string | null;
  /** Not pushed when it appears: the developer's own action raised it (a [ready] task that waits for nothing). Pushed if a delegate holding it goes stale. */
  noPush?: boolean;
  /** Shown only in the developer's unscoped view, never pushed: the private names behind a [private-name] item. */
  secret?: string;
  /**
   * What the item waits on when its next step is no delegate's, in words
   * ("a resume (callboard resume demo.2)", "your merge of PR #7"): a
   * delegated item that waits never goes stale. A change that needs the
   * delegate raises an item without it.
   */
  waitsOn?: string;
  /** When the item last stopped waiting on the developer (a question answered): delegate-stale counts from it, as from a note. */
  waitEnded?: string;
  /** The finished tasks the delegate that started this waiting task may close to free room (src/launchwaits.ts). */
  delegateCloses?: string[];
  /** Set when a delegation covers the item: it is the delegate's, not the developer's, until it goes stale. */
  delegated?: Delegated;
  /** Set when the developer took the item back from its delegate: theirs until the delegate posts again. */
  takenBack?: { agent: string; at: string };
  /** The task's name as it is shown beside its ID (taskName); unset for an item of no task. */
  name?: string;
  /** The task's PR, for the heading; null when it has none, unset for an item of no task. */
  pr?: PrRef | null;
  /**
   * The session the item is about, when its producer knows it: the one to
   * attach to from a dialog opened on the item. null: work no session has
   * taken up yet. Unset: the task as a whole, whose author or worker acts on it.
   */
  participant?: string | null;
  /** The command that reads the session's last reply without taking it over: a [stopped] item's. */
  read?: string;
  /** What it asks of the developer, the heading attention lists it under (attentionSection). */
  section?: AttentionSection;
}

/** Each item with its task's name and PR, read once per task. */
export function withNames<T extends AttentionItem>(db: DB, items: T[]): T[] {
  const names = new Map<string, string>();
  const prs = new Map<string, PrRef | null>();
  for (const i of items) {
    if (i.task === '-') continue;
    if (!prs.has(i.task)) prs.set(i.task, prRef(q.pr(db, i.task)));
    i.pr = prs.get(i.task)!;
    if (i.name !== undefined) continue;
    if (!names.has(i.task)) {
      const t = q.task(db, i.task);
      names.set(i.task, t ? taskName(t) : '');
    }
    const n = names.get(i.task)!;
    if (n) i.name = n;
  }
  return items;
}

/** "callboard.229 · Q306 · #198 draft · lanes": what an item's heading in attention names, its task, its own number, and the task's PR; "-" for none of them. */
export function itemHead(i: AttentionItem): string {
  const numbers = numbersText(i.task, itemRef(i), i.pr?.ref);
  if (!i.name) return numbers || '-';
  return numbers === i.task ? itemTask(i) : `${numbers} · ${i.name}`;
}

/** "callboard.48 lanes": an item's task with its name, as a push shows it; "-" for an item of no task. */
export function itemTask(i: AttentionItem): string {
  return i.name ? `${i.task} ${i.name}` : i.task;
}

/**
 * The task's latest change to a round already read, unless the developer
 * acknowledged it (callboard ack). Only the latest is listed: a later change
 * is a new event, listed again even when an earlier one was acknowledged.
 */
export function pendingRoundChange(db: DB, taskId: string): { id: number; at: string; detail: string } | null {
  const e = one<{ id: number; at: string; detail: string }>(db, "SELECT id, at, detail FROM events WHERE task_id = ? AND kind = 'round-changed' ORDER BY id DESC LIMIT 1", taskId);
  if (!e || one(db, 'SELECT 1 FROM round_change_acks WHERE event_id = ?', e.id)) return null;
  return e;
}

/** When the developer acknowledged relaying the prompt for this trigger, if ever. */
export function relayedAt(c: Ctx, taskId: string, trigger: string | null): string | null {
  if (!trigger) return null;
  return one<{ at: string }>(c.db, 'SELECT at FROM relays WHERE task_id = ? AND trigger_key = ?', taskId, trigger)?.at ?? null;
}

/**
 * In shadow mode, whether the developer still has to relay the current turn's
 * prompt. It is done once the developer acknowledges that turn's trigger
 * (callboard relay done), or once the recipient has read the round that
 * gave it the turn. The live turn is computed from the thread, so an
 * acknowledgement of an earlier turn never covers a newer one.
 */
export function relayDue(c: Ctx, t: TaskRow & { delivery: number }, p: Prediction, rounds: Round[]): boolean {
  if (t.delivery) return false;
  if (!isTurn(p) || !p.trigger || !p.target) return false;
  if (relayedAt(c, t.id, p.trigger)) return false;
  if (p.round && p.trigger === `round:${p.round.n}`) {
    try {
      if (readPosition(t.repo, t.branch, p.target.agentName, rounds) >= p.round.n) return false;
    } catch {
      /* no bridge evidence: still due */
    }
  }
  return true;
}

/** The developer's acknowledgment of a task's converged round, if any (callboard ack). */
export function ackedAt(db: DB, taskId: string, round: number): string | null {
  return one<{ at: string }>(db, 'SELECT at FROM acks WHERE task_id = ? AND round = ?', taskId, round)?.at ?? null;
}

/** How and when a converged round was acknowledged: by callboard ack or by callboard close. */
export function ackOf(db: DB, taskId: string, round: number): { at: string; via: string | null } | null {
  return one<{ at: string; via: string | null }>(db, 'SELECT at, via FROM acks WHERE task_id = ? AND round = ?', taskId, round) ?? null;
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export interface TaskFilter {
  client?: string;
  initiative?: string;
}

/**
 * How an open task has ended its agents' part: a reviewed task's review
 * converged, or a solo task's worker signalled done. Either one is news for
 * the developer until acknowledged (callboard ack, or close), and close ends
 * the task.
 */
export type Ending = ({ kind: 'converged' } & Convergence) | { kind: 'finished'; report: ReportRow };

export function endingOf(db: DB, p: Prediction): Ending | null {
  if (p.next === 'converged') return { kind: 'converged', round: p.round, commit: p.commit, carried: p.carried };
  if (p.next === 'finished') {
    const report = q.report(db, p.report.id);
    return report ? { kind: 'finished', report } : null;
  }
  return null;
}

/**
 * How a task ended its agents' part when only an open question keeps
 * endingOf from saying so, with the questions the developer has not
 * answered: its latest review converged, or its worker reported, and a
 * session has asked something since. Null for any other task.
 */
export function endingBehindQuestion(db: DB, taskId: string, snap: Pick<TaskSnapshot, 'prediction' | 'converged'>): { end: Ending; questions: QuestionRow[] } | null {
  const p = snap.prediction;
  if (p.next !== 'waiting-on-yao' || p.why !== 'question') return null;
  const report = snap.converged ? undefined : q.currentReport(db, taskId);
  const end: Ending | null = snap.converged ? { kind: 'converged', ...snap.converged } : report ? { kind: 'finished', report } : null;
  if (!end) return null;
  const holding = new Set(holdingQuestions(db, taskId).map((x) => x.id));
  return { end, questions: q.openQuestions(db, taskId).filter((x) => holding.has(x.id)) };
}

/** A question as a blocked close names it: its ID, who asked, and its first line, cut short. */
export function questionRef(db: DB, qn: QuestionRow): string {
  const who = (qn.raised_by && q.participant(db, qn.raised_by)?.agent_name) || qn.raised_by || 'unknown';
  const line = qn.text.trim().split('\n')[0]!;
  return `Q${qn.id} from ${who} ("${line.length > 120 ? `${line.slice(0, 120)}…` : line}")`;
}

export const answerCommand = (qn: QuestionRow): string => `callboard answer Q${qn.id} "<answer>"`;

/**
 * Why a task whose agents' part has ended cannot be acknowledged or closed
 * while a question of its sessions is open, and who clears it: the
 * developer, whom `reader` addresses as "you" or names. Null when no
 * question stands between the task and its ending.
 */
export function blockedByQuestion(db: DB, taskId: string, snap: Pick<TaskSnapshot, 'prediction' | 'converged'>, reader: 'developer' | 'delegate' = 'developer'): string | null {
  const b = endingBehindQuestion(db, taskId, snap);
  if (!b) return null;
  const one = b.questions.length === 1;
  return `${taskId} ${endingText(b.end)}, but its open question${one ? '' : 's'} ${b.questions.map((x) => questionRef(db, x)).join(' and ')} ${one ? 'blocks' : 'block'} it until ` +
    `${reader === 'developer' ? 'you answer' : 'the developer answers'}: ${b.questions.map(answerCommand).join('; ')}`;
}

/** One line on how a task ended: "converged at round 3 (commit abc)", "finished (report R1)", or "no-go (report R1)". */
export function endingText(e: Ending): string {
  if (e.kind === 'converged') return `converged at round ${e.round.n} (commit ${e.commit.slice(0, 10)})`;
  return `${e.report.outcome === 'no-go' ? 'no-go' : 'finished'} (report R${e.report.id})`;
}

/** When and how the developer acknowledged the ending, if they have. */
export function endingAck(db: DB, taskId: string, e: Ending): { at: string; via: string | null } | null {
  if (e.kind === 'converged') return ackOf(db, taskId, e.round.n);
  return e.report.acked_at ? { at: e.report.acked_at, via: e.report.acked_via } : null;
}

/**
 * Open tasks in active initiatives whose current prediction is converged or
 * finished, with how they ended, narrowed as the views narrow. A task whose
 * thread cannot be read is left out. These are the tasks ack --all and close
 * --all consider; ack --all also leaves out those already acknowledged.
 */
export function endedTasks(c: Ctx, f: TaskFilter): { task: TaskRow; end: Ending }[] {
  const tasks = all<TaskRow & { client: string }>(c.db,
    "SELECT t.*, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.lifecycle = 'active' AND t.closed_at IS NULL ORDER BY t.created_at, t.id")
    .filter((t) => (!f.client || t.client === f.client) && (!f.initiative || t.initiative_id === f.initiative));
  const out: { task: TaskRow; end: Ending }[] = [];
  for (const task of tasks) {
    let p: Prediction;
    try {
      p = taskSnapshot(c, task).prediction;
    } catch {
      continue;
    }
    const end = endingOf(c.db, p);
    if (end) out.push({ task, end });
  }
  return out;
}

/**
 * News that a task converged, until the developer acknowledges that round:
 * who converged, where, how long the exchange took, and what the developer
 * put into it. The exchange is the rounds since the last convergence the task
 * reopened from, and the developer's input is counted over the same span.
 * Converged is not done: the developer still reads it, opens a PR, merges,
 * and closes the task.
 */
function convergedItem(c: Ctx, t: TaskRow & { ini_name: string; delivery: number }, on: Convergence, rounds: Round[], submissions: SubmissionRef[]): AttentionItem | null {
  const { round } = on;
  if (ackedAt(c.db, t.id, round.n)) return null;
  const exchange = exchangeRounds(rounds, submissions, round);
  const reviewerRounds = exchange.filter((r) => r.role === 'reviewer').length;
  const first = exchange[0]!;
  const prev = rounds[rounds.indexOf(first) - 1];
  // Questions and relays are timed by Callboard's clock: the exchange began when Callboard saw the round it reopened from.
  const since = prev ? one<{ seen_at: string }>(c.db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', t.id, prev.n)?.seen_at ?? prev.written : '';
  const questions = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM questions WHERE task_id = ? AND created_at > ?', t.id, since)!.n;
  const relays = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM relays WHERE task_id = ? AND at > ?', t.id, since)!.n;
  const verdicts = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM verdict_overrides WHERE task_id = ? AND n >= ? AND n <= ?', t.id, first.n, round.n)!.n;
  const input = [questions && plural(questions, 'question'), verdicts && plural(verdicts, 'verdict'), relays && plural(relays, 'relay')].filter(Boolean);
  const yours = input.length ? `your input: ${input.join(', ')}` : t.delivery ? 'no input from you' : 'no recorded input from you, though delivery is off, so you relayed its prompts';
  // When Callboard first saw the convergence. A read before the watcher's pass records the round sees it now:
  // a delegate's window on it, and its age, start at the convergence, never at some older time.
  const seen = one<{ seen_at: string }>(c.db, 'SELECT seen_at FROM rounds WHERE task_id = ? AND n = ?', t.id, round.n)?.seen_at ?? nowIso();
  // A docs task: what its docs were checked against, and the question only the developer can answer.
  const against = trackedOf(c.db, t.id).some((x) => x.pinned) ? ` Checked against ${checkedAgainst(c.db, t, round.n)}.` : '';
  // A docs task: whether it helped its readers is yours to record, when you like; nothing waits on it.
  const docs = isDocsTask(c.db, t);
  const readers = docs ? readersOf(c.db, t.id) : [];
  const ask = docs ? ` Whether it helped ${readers.length === 1 ? 'its reader' : 'its readers'} (${readers.join('; ')}) is yours to record, if you like, here or from the day's digest: callboard docs helped ${t.id} yes|partly|no.` : '';
  // The advisor's briefing on this convergence, once one is due: nothing waits on reading it here.
  const b = briefingOf(c.db, t.id, round.n);
  const briefed = b ? ` ${briefingLine(c.db, b)[0]!.toUpperCase()}${briefingLine(c.db, b).slice(1)}.` : '';
  // A question that waits for the advisor or for the author's answers to it: why, and how to have it now.
  const held = one<QuestionRow>(c.db, "SELECT * FROM questions WHERE task_id = ? AND kind = 'pr-body' AND status = 'waiting' ORDER BY id DESC LIMIT 1", t.id);
  const asks = held && heldByAdvice(held) ? ` The question to you about the PR's text waits: ${adviceWait(c.db, held)}.` : '';
  const pr = q.pr(c.db, t.id);
  const waits = pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED' ? stackHold(c.db, t) : null;
  return {
    key: `converged:${t.id}:${round.n}`, kind: 'converged', initiative: t.ini_name, task: t.id, at: seen, ...developerWait(c.db, t.id, on.commit, seen),
    text: `Task ${t.id} "${t.title || t.branch}" converged: ${round.agent} converged at round ${round.n} (commit ${round.commit.slice(0, 10)}) after ${plural(reviewerRounds, 'reviewer round')}${carriedWords(on)}; ${yours}.${waits ? ` PR #${pr!.number} ${waits.replace(/^it /, '')}.` : ''}${textStands(c.db, t, on.commit)}${against}${ask}${briefed}${asks}`,
    action: `callboard ack ${t.id}`,
  };
}

/**
 * How to reopen a closed PR. One that went into the branch below may have been
 * closed by GitHub when that branch was deleted: it reopens only with the
 * branch back, and takes another base only once it is open.
 */
function reopening(db: DB, t: TaskRow, pr: PrRow): string {
  const { want } = baseOf(db, t);
  const below = pr.base_ref && pr.base_ref !== want ? one<{ head: string | null }>(db, 'SELECT p.head_oid AS head FROM tasks b JOIN prs p ON p.task_id = b.id WHERE b.repo = ? AND b.branch = ? AND b.id IN (SELECT on_task FROM stack_moves WHERE task_id = ?)', t.repo, pr.base_ref, t.id) : undefined;
  if (!below?.head) return 'reopen it on GitHub';
  return `if GitHub closed it because ${pr.base_ref} was deleted, bring it back with: git -C ${t.repo} push origin ${below.head}:refs/heads/${pr.base_ref} && gh pr reopen ${pr.url} && gh pr edit ${pr.url} --base ${want}; ${pr.base_ref} can then be deleted. Or reopen it on GitHub`;
}

/** For a task in a stack, whose branch is rebased: the files whose own change is not what it was when the developer approved the PR's text. */
function textStands(db: DB, t: TaskRow, commit: string): string {
  const approved = moveOf(db, t.id) ? approvedBody(db, t.id) : undefined;
  if (!approved?.qn.commit_sha || approved.qn.commit_sha === commit) return '';
  const files = ownFilesChanged(db, t, approved.qn.commit_sha, commit);
  return files?.length ? ` The title and body you approved in Q${approved.qn.id} still stand; its own change differs since then in ${fileNames(files)}.` : '';
}

/**
 * What a converged task waits on when its next step is the developer's: an
 * answer to an open question (most often the author's PR body to approve),
 * or else its PR's merge (mergeWait). When the next step is the
 * delegate's, the latest answer since the convergence, if any, is when its
 * wait ended.
 */
function developerWait(db: DB, taskId: string, commit: string, seen: string): { waitsOn?: string; waitEnded?: string } {
  const open = q.openQuestions(db, taskId);
  if (open.length) {
    return { waitsOn: open.map((x) => (x.kind === 'pr-body' ? `your approval of the PR body (Q${x.id})` : `your answer to Q${x.id}`)).join(' and ') };
  }
  const merge = mergeWait(db, taskId, commit);
  if (merge) return { waitsOn: merge };
  return answeredSince(db, taskId, seen);
}

/** The developer's latest answer on a task since a time, as when its wait on them ended. */
function answeredSince(db: DB, taskId: string, since: string): { waitEnded?: string } {
  const answered = one<{ at: string | null }>(db, 'SELECT MAX(answered_at) AS at FROM questions WHERE task_id = ? AND answered_at > ?', taskId, since)?.at;
  return answered ? { waitEnded: answered } : {};
}

/**
 * What a converged task waits on when only the developer's merge is left:
 * its PR is open at the converged commit, nothing conflicts, no check
 * fails, and no review came since the developer last looked. Undefined
 * otherwise: a push still to come, a failure, or a review is the
 * delegate's to follow up. So is a PR whose title and body are not
 * approved: the approval is what it waits on (developerWait).
 */
export function mergeWait(db: DB, taskId: string, commit: string): string | undefined {
  const pr = q.pr(db, taskId);
  if (!pr || pr.state !== 'OPEN' || pr.head_oid !== commit) return undefined;
  if (pr.mergeable === 'CONFLICTING' || pr.checks === 'failing' || pr.error) return undefined;
  if (pr.review_at && pr.review_at > (pr.seen_at ?? '')) return undefined;
  if (unapproved(db, pr) || stackHold(db, q.task(db, taskId)!)) return undefined;
  if (pr.draft) return `PR #${pr.number}, a draft, to be marked ready (${readyWanted(db, taskId) ? 'by Callboard, as you asked' : readyCommand(db, pr)}), then your merge of it`;
  return pr.checks === 'pending' ? `its checks, then your merge of PR #${pr.number}` : `your merge of PR #${pr.number}`;
}

/** What the PR line of a task with no PR says while Callboard is to open a draft at its convergence, or null. */
export function draftComing(db: DB, t: TaskRow): string | null {
  if (!hasAuthor(db, t.id) || t.closed_at || deferring(t) || q.initiative(db, t.initiative_id)?.delivery !== 1 || approvedBody(db, t.id)) return null;
  const on = draftAtConvergence(db, t);
  if (!on) {
    // Its layers would open one, but for the folder's changed origin.
    const { client } = chainForTask(db, t);
    const { held } = placeOf(db, client!, t.repo);
    return held && resolvePrefs(rowsFor(db, chainForTask(db, t))).some((e) => e.key === 'pr.draft-at-convergence' && e.value === 'on') ? `none yet, and no draft at convergence: ${heldText(client!, t.repo, held)}` : null;
  }
  // Converged before it was on: that round opens none, and a later one does.
  const last = one<{ verdict: string | null; draft_ok: number | null }>(db, 'SELECT verdict, draft_ok FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', t.id);
  if (last?.verdict === 'converged' && !last.draft_ok) return null;
  return `none yet: Callboard opens a draft once the review converges (pr.draft-at-convergence, ${on.from})`;
}

/** Who acknowledged a report or a convergence, from how it was recorded. */
export const ackVia = (via: string | null): string => (via === 'close' ? 'by callboard close' : via === 'ack' ? 'by callboard ack' : 'by you');

/** Where a report stands: superseded, acknowledged (when, and by what), or not acknowledged yet. */
export function reportState(r: ReportRow): string {
  return r.superseded_at ? `superseded when the task reopened at ${clock(r.superseded_at)}`
    : r.acked_at ? `acknowledged at ${clock(r.acked_at)} ${ackVia(r.acked_via)}` : 'not acknowledged yet';
}

/**
 * Why an ack or close bound to report R<n> (--report, as the console's
 * report dialog sends it) must not act: R<n> is not the task's report, a
 * later report came, or the task reopened since. Null when R<n> is still
 * the report the task ended with.
 */
export function staleReport(db: DB, task: string, n: number): string | null {
  const latest = one<ReportRow>(db, 'SELECT * FROM reports WHERE task_id = ? ORDER BY id DESC LIMIT 1', task);
  if (!latest || !one(db, 'SELECT 1 FROM reports WHERE task_id = ? AND id = ?', task, n)) return `${task} has no report R${n}`;
  if (latest.id !== n) return `report R${n} is not ${task}'s latest: R${latest.id} came after it; read R${latest.id} first (callboard report show ${task})`;
  if (latest.superseded_at) return `report R${n} was superseded when ${task} reopened at ${clock(latest.superseded_at)}; its worker is working again`;
  return null;
}

/**
 * News that a solo task's worker signalled done, until the developer
 * acknowledges that report: [finished] for the outcome done, [no-go] when
 * the worker could not do the chore. The text ends with the report's first
 * line.
 */
function finishedItem(c: Ctx, t: TaskRow & { ini_name: string }, report: ReportRow): AttentionItem | null {
  if (report.acked_at) return null;
  const by = q.participant(c.db, report.by_participant);
  const questions = one<{ n: number }>(c.db, 'SELECT COUNT(*) AS n FROM questions WHERE task_id = ? AND created_at <= ?', t.id, report.at)!.n;
  const after = questions ? ` after ${plural(questions, 'question')} to you` : '';
  const who = by?.agent_name ?? 'the worker';
  const kind = report.outcome === 'no-go' ? 'no-go' : 'finished';
  const head = kind === 'no-go'
    ? `Task ${t.id} "${t.title || t.branch}" is a no-go: ${who} could not do the chore${after}. Report R${report.id}`
    : `Task ${t.id} "${t.title || t.branch}" finished: ${who} signalled done${after}. Report R${report.id}`;
  return {
    key: `${kind}:${t.id}:R${report.id}`, kind, initiative: t.ini_name, task: t.id, at: report.at,
    text: `${head}: ${reportSummary(report.text)}`,
    action: `read it in the console, where a on this [${kind}] item opens it with Acknowledge and Close the task; or in a terminal: callboard report show ${t.id}, then callboard ack ${t.id} or callboard close ${t.id}`,
  };
}

/**
 * The task's PR and private names, for the developer: a merged PR to close,
 * a PR closed without merging, review activity from a human, a gh that
 * fails, and a private name that holds back the push. The names appear only
 * in the unscoped view, in the item's secret.
 */
/** Changed lines of an edited PR body that attention shows; the rest are counted. */
const DRIFT_LINES = 12;

/** What the task's converged commit waits on CI for that needs the developer (ciTrouble); a parked task publishes nothing, and an unreadable thread is told elsewhere. */
const ciItem = (c: Ctx, t: TaskRow) => ofCi(c, t, ciTrouble);

/** What of() says of the task's converged commit, where CI runs its full check; else null. */
function ofCi<T>(c: Ctx, t: TaskRow, of: (db: DB, t: TaskRow, on: Convergence) => T | null): T | null {
  if (deferring(t) || !ciDecides(c.db, t)) return null;
  try {
    const { converged } = taskSnapshot(c, t);
    return converged && of(c.db, t, converged);
  } catch {
    return null;
  }
}

/** What a pass brings to the task's publishing (processTask); null when its thread cannot be read, which status tells. */
function publishInput(c: Ctx, t: TaskRow): PublishInput | null {
  try {
    return { converged: taskSnapshot(c, t).converged, delivery: q.initiative(c.db, t.initiative_id)?.delivery === 1, parked: deferring(t) };
  } catch {
    return null;
  }
}

/** What a failed publish was to do, in words that follow "could not". */
function publishWhat(db: DB, t: TaskRow, failed: PublishRow): string {
  switch (failed.step) {
    case 'push': return `push ${failed.commit_sha!.slice(0, 10)}, the converged commit, to ${t.branch} on origin`;
    case 'draft': return `open a draft PR for ${t.branch}`;
    case 'retarget': return `set the branch PR #${q.pr(db, t.id)!.number} merges into`;
    case 'ready': return `mark PR #${q.pr(db, t.id)!.number} ready for review`;
    case 'open': return `open the PR for ${t.branch} with the body you approved in Q${failed.question_id}`;
    default: return `set the body you approved in Q${failed.question_id} on the PR`;
  }
}

/**
 * The one item for a GitHub that cannot be reached, whatever waits for it in
 * these tasks: approved publishes and reads of PRs, each tried again by
 * itself (src/outage.ts). Null when nothing does.
 */
function outageItem(c: Ctx, tasks: TaskRow[]): AttentionItem | null {
  const publishing: string[] = [];
  const waits: { what: string; since: string; next: string | null; error: string }[] = [];
  for (const t of tasks) {
    const pr = q.pr(c.db, t.id);
    const on = pr ? `${t.id}, PR #${pr.number}` : t.id;
    const failed = publishProblem(c.db, t, () => publishInput(c, t));
    const lost = unreached(failed);
    // Nothing is posted on a PR that closed, until it is reopened.
    const post = pr?.state === 'CLOSED' ? undefined : unpostedBriefing(c.db, t.id);
    if (post) waits.push({ what: `${on}: post briefing B${post.id} on it`, since: post.since, next: post.next, error: post.error });
    if ((failed && lost) || post) publishing.push(t.id);
    if (failed && lost) {
      waits.push({ what: `${on}: ${publishWhat(c.db, t, failed)}`, since: lost.since, next: failed.retry_at, error: failed.error! });
    } else if (pr?.error && unreachable(pr.error)) {
      const held = ofCi(c, t, unreadCi);
      waits.push({ what: `${on}: read it${held ? ` (${held})` : ''}`, since: pr.error_at!, next: pr.due_at, error: pr.error });
    }
  }
  // A closed task's own PR waits for nothing, but those on its branch go on only once its merge is known.
  const above = new Map<string, string[]>();
  for (const t of tasks) {
    const on = q.pr(c.db, t.id)?.state === 'MERGED' ? undefined : belowBranch(c.db, t)?.id;
    if (on) above.set(on, [...(above.get(on) ?? []), t.id]);
  }
  for (const [on, ids] of above) {
    const pr = unreadSinceClose(c.db, on);
    if (pr?.error) waits.push({ what: `${ids.join(' and ')}: read whether PR #${pr.number} of ${on}, which closed, merged`, since: pr.error_at!, next: pr.due_at, error: pr.error });
  }
  if (!waits.length) return null;
  const since = waits.map((w) => w.since).sort()[0]!;
  // One due already goes on the next pass.
  const next = waits.map((w) => w.next ?? '').sort()[0]!;
  return {
    key: `github:${since}`, kind: 'github', initiative: '-', task: '-', at: since,
    text: `Callboard cannot reach GitHub since ${clock(since)}: ${waits[0]!.error}. It keeps trying by itself, less often each time (${next > now() ? `next after ${clock(next)}` : 'next on its next pass'}); what you approved stands. ` +
      `Waiting: ${waits.map((w) => w.what).join('; ')}.`,
    // Reads are tried by the watcher alone: pr retry is for a publish.
    action: `nothing, once the network is back; to see whether gh reaches GitHub: gh api user${publishing.length ? `; to publish on the next pass: ${publishing.map((id) => `callboard pr retry ${id}`).join('; ')}` : ''}`,
  };
}

function prItems(c: Ctx, t: TaskRow & { ini_name: string }, unscoped: boolean): AttentionItem[] {
  const items: AttentionItem[] = [];
  const base = { initiative: t.ini_name, task: t.id };
  const unread = unscanned(c.db, t.id);
  if (unread) {
    items.push({
      ...base, key: `private-name:${t.id}:${unread.commit}:unread`, kind: 'private-name', at: unread.at,
      text: `Commit ${unread.commit.slice(0, 10)} of ${t.id} could not be checked for private names, so Callboard does not push it: ${unread.why}.`,
      action: `nothing, if it clears by itself: Callboard tries again on each pass. If it stays, look at the repository: git -C ${t.repo} fsck`,
    });
  }
  const check = blockingCheck(c.db, t.id);
  if (check) {
    const hits = hitsOf(check);
    const names = [...new Set(hits.map((h) => h.name))];
    const where = check.visibility === 'public' ? `${check.remote} is public` : `Callboard cannot tell whether ${check.remote ?? 'its origin'} is public (${check.why})`;
    items.push({
      ...base, key: `private-name:${t.id}:${check.commit_sha}`, kind: 'private-name', at: check.checked_at,
      // The places are redacted already; the branch and remote may hold that name, or another on the list.
      text: redact(`Commit ${check.commit_sha.slice(0, 10)} of ${t.branch} holds a name you marked private, in ${placesSummary(hits)}; ${where}. Its author is told not to push it when the review converges.`, privateNamesFor(c.db, t)),
      action: inIdentity(placesOf(hits))
        ? `if it is fine to publish, as your own name or address may be: callboard private-name dismiss ${t.id} (a later commit made with it is held again). If not: the author or committer is the git identity the commit was made with ` +
          `(git config user.name, user.email in the task's repository): set the one to publish with, and tell the author to make those commits again with it. The author removes the name from any other place`
        : `nothing, if it should be removed: the author removes it. If it is fine to publish: callboard private-name dismiss ${t.id}`,
      ...(unscoped ? { secret: `Names found: ${names.join(', ')}` } : {}),
    });
  }
  const polled = q.pr(c.db, t.id);
  const ci = ciItem(c, t);
  // A refusal is told once: by the repository's item where that names this PR, else by the PR's own.
  if (ci && !(ci.refused && polled && inRefusedItem(c, t, polled))) items.push({ ...base, kind: 'ci', key: ci.key, at: ci.at, text: ci.text, action: ci.action });
  const refused = polled && refusedItem(c, t, polled);
  if (refused) items.push({ ...base, kind: 'ci', ...refused });
  const unsure = unsureWrite(c.db, t.id);
  if (unsure) {
    items.push({
      ...base, key: `publish:${t.id}:G${unsure.r.id}`, kind: 'publish', at: unsure.r.started_at,
      text: `Callboard cannot tell whether ${unsure.r.what}, begun ${ago(unsure.r.started_at)}, still runs ${unsure.where} ${unsure.number}, so it stops nothing and publishes nothing else for ${t.id} meanwhile.`,
      action: `see what runs there: ps -o pid,lstart,command -g ${unsure.number}; once none of the processes it lists is Callboard's git, gh, or ghwrite.ts: callboard pr retry ${t.id}`,
    });
  }
  const failed = publishProblem(c.db, t, () => publishInput(c, t));
  const beside = failed && openedBeside(failed);
  if (failed && beside) {
    const n = parsePrUrl(beside)!.number;
    items.push({
      ...base, key: `publish:${t.id}:P${failed.id}`, kind: 'publish', at: failed.at, text: `${failed.error}.`,
      action: `close #${n} if it is not wanted: gh pr close ${beside}; or follow it instead: callboard pr --task ${t.id} --url ${beside}. To clear this: callboard pr retry ${t.id}`,
    });
  } else if (failed && !unreached(failed)) { // else in the outage's item (outageItem)
    const what = publishWhat(c.db, t, failed);
    const over = overCommit(failed);
    items.push({
      ...base, key: `publish:${t.id}:P${failed.id}`, kind: 'publish', at: failed.at,
      text: `Callboard could not ${what}: ${failed.error}. It tries again only when you ask; nothing was forced.`,
      action: over ? `see what it holds: git -C ${t.repo} fetch origin ${t.branch}, then git -C ${t.repo} log ${failed.commit_sha!.slice(0, 10)}..${over.slice(0, 10)}; if it may be replaced: callboard pr retry ${t.id} --over ${over.slice(0, 10)}`
        : unsent(failed) ? `see whether gh is logged in and reaches GitHub: gh auth status (gh auth login logs it in); once it does: callboard pr retry ${t.id}`
        : failed.step === 'draft' ? `${failed.command ? `if it is the task's PR, record it: ${failed.command}; or ` : ''}fix the cause, then: callboard pr retry ${t.id}, or turn drafts off: callboard pref set --repo ${t.repo} pr.draft-at-convergence off`
        : failed.command ? `run it by hand: ${failed.command}; or fix the cause, then: callboard pr retry ${t.id}` : `fix the cause, then: callboard pr retry ${t.id}`,
    });
  }
  const pr = q.pr(c.db, t.id);
  if (!pr) return items;
  const shown = shownNames(c.db, t, pr.url);
  if (shown) {
    const names = [...new Set(shown.hits.map((h) => h.name))];
    const comment = shown.hits.some((h) => h.place.startsWith('the comment'));
    const text = shown.hits.some((h) => !h.place.startsWith('the comment'));
    const edit = [...(text ? [`edit its title or body, from the task's repository: gh pr edit ${pr.number} --title "<title>" --body-file <file>, then callboard pr keep ${t.id} if [pr-body-edited] asks`] : []), ...(comment ? [`edit the comment on PR #${pr.number}`] : [])];
    items.push({
      ...base, key: `private-name:${t.id}:shown:${shown.at}`, kind: 'private-name', at: shown.at,
      text: redact(`PR #${pr.number} (${pr.url}) shows a name you marked private, in ${placesSummary(shown.hits)}; ${shown.public ? `${pr.repo} is public` : `Callboard cannot tell whether ${pr.repo} is public`}. Callboard changes nothing there by itself.`, privateNamesFor(c.db, t)),
      action: `${edit.join('; ')}. GitHub keeps the earlier text in the edit history, where you can delete it. ` +
        `${pr.state === 'MERGED' ? 'Callboard no longer reads a merged PR, so once that is done, or if the name may stay' : 'The item goes once Callboard reads the PR again. If the name may stay'}: callboard private-name dismiss ${t.id} --pr`,
      ...(unscoped ? { secret: `Names found: ${names.join(', ')}` } : {}),
    });
  }
  const drift = bodyDrift(c.db, pr);
  if (drift) {
    const body = drift.diff.filter((l) => l.op !== ' ');
    const changed = [...(drift.title ? [{ op: '-', text: drift.title.approved }, { op: '+', text: drift.title.github }] : []), ...body];
    const what = drift.title ? (body.length ? 'a title and body' : 'a title') : 'a body';
    // Indented as attention indents an item's text.
    const shown = changed.slice(0, DRIFT_LINES).map((l) => `     ${l.op} ${l.text}`).join('\n');
    items.push({
      ...base, key: `pr-body-edited:${t.id}:${pr.number}:${createHash('sha256').update(drift.title ? JSON.stringify([drift.title.github, drift.github]) : drift.github).digest('hex').slice(0, 12)}`, kind: 'pr-body-edited', at: pr.polled_at,
      text: `PR #${pr.number} (${pr.url}) has ${what} that differ${drift.title && body.length ? '' : 's'} from the one you approved in Q${drift.qn.id}: someone edited it on GitHub. ` +
        `${body.length ? `${diffSummary(drift.approved, drift.github)} ` : ''}(- yours, + GitHub's):\n${shown}${changed.length > DRIFT_LINES ? `\n     … ${changed.length - DRIFT_LINES} more changed lines` : ''}`,
      action: `put yours back: callboard pr restore ${t.id}; or keep GitHub's as the approved ${drift.title ? (body.length ? 'title and body' : 'title') : 'body'}: callboard pr keep ${t.id}`,
    });
  }
  const seen = pr.seen_at ?? '';
  if (mergedAway(c.db, t, pr)) {
    // [stack] says so.
  } else if (pr.state === 'MERGED') {
    // What the watcher's close still waits on, each named once and only while it does.
    const waits = mergedCloseWaits(c, t);
    const close = `callboard close ${t.id}`;
    let closing = '';
    let action = `${close}: it ends the sessions and removes the worktrees`;
    if (waits && 'off' in waits) {
      closing = ` ${waits.off}.`;
      if (waits.questions.length) {
        closing += ` It is refused until ${waits.questions.map((w) => w.what).join(' and ')}.`;
        action = `${waits.questions.map((w) => w.command).join('; ')}; then: ${close}`;
      }
    }
    else if (waits?.length) {
      closing = ` Callboard closes ${t.id} once nothing waits on its close: it waits on ${waits.map((w) => (w.command ? `${w.what} (${w.command})` : w.what)).join('; ')}.`;
      const next = waits.find((w) => w.command)?.command;
      // A close is refused while a question is open, so it is offered only when none is.
      action = next ? `${next}; Callboard then closes it${waits.some((w) => w.question) ? '' : `, or close it now: ${close}`}` : `nothing: Callboard closes it once that ends (${close} says what closing it now would take)`;
    } else if (waits) closing = ' Nothing waits on its close: Callboard closes it on its next pass.';
    items.push({
      ...base, key: `merged:${t.id}:${pr.number}`, kind: 'merged', at: pr.state_at, ...answeredSince(c.db, t.id, pr.state_at ?? ''),
      text: `PR #${pr.number} (${pr.url}) merged${pr.merge_commit ? ` as ${pr.merge_commit.slice(0, 10)}` : ''}${unapproved(c.db, pr) ? ', before you approved its title and body' : ''}. Its author was told the work is done.${closing}`,
      action,
    });
  } else if (pr.state === 'CLOSED' && (pr.state_at ?? '') > seen) {
    items.push({
      ...base, key: `pr-closed:${t.id}:${pr.number}:${pr.state_at}`, kind: 'pr-closed', at: pr.state_at,
      text: `PR #${pr.number} (${pr.url}) was closed without merging. Its author has not been told.`,
      action: `decide: ${reopening(c.db, t, pr)}, or end the task with callboard close ${t.id} (or --abandon --reason TEXT); then callboard pr seen ${t.id}`,
    });
  } else if (pr.state === 'OPEN' && pr.review_at && pr.review_at > seen) {
    const what = pr.review_decision === 'CHANGES_REQUESTED' ? 'changes are requested' : 'a person reviewed or commented';
    items.push({
      ...base, key: `pr-review:${t.id}:${pr.review_at}`, kind: 'pr-review', at: pr.review_at,
      text: `PR #${pr.number}: ${what} (${pr.url}). The comments are not forwarded to the author.`,
      action: `read them on GitHub and decide what the author does; then callboard pr seen ${t.id}`,
    });
  }
  if (pr.error && !unreachable(pr.error)) {
    items.push({
      ...base, key: `pr-watch:${t.id}:${pr.error_at}`, kind: 'pr-watch', at: pr.error_at,
      text: `Callboard cannot read PR #${pr.number} (${pr.url}): ${pr.error}. It keeps trying, less often (next after ${clock(pr.due_at ?? '')}).`,
      action: `check that gh works and is logged in: gh pr view ${pr.url}`,
    });
  }
  return items;
}

/**
 * Whose typing holds a session, in words: "claude-lead's message M3 (callboard
 * say) at <time>", or "typed into at <time> (<event>)", with "by
 * claude-lead" when the delegate announced it (callboard typing).
 */
export function holdWords(db: DB, held: { at: string; event: string }, part: ParticipantRow): string {
  if (held.event === 'said') {
    const m = /^said-M(\d+)$/.exec(part.typed_hook ?? '');
    const s = m ? one<{ agent: string }>(db, 'SELECT agent FROM says WHERE id = ?', Number(m[1])) : undefined;
    if (s) return `${s.agent} said message M${m![1]} into it with callboard say at ${held.at}`;
  }
  const by = holdCausedBy(db, part);
  return `typed into at ${held.at} (${held.event})${by ? ` by ${by}` : ''}`;
}

/**
 * A session as the attention items name it: its agent name, which says the
 * harness and the role by convention, with the role added only when another
 * session of its task has the same name.
 */
export function sessionName(db: DB, part: ParticipantRow): string {
  const shared = q.participantsOf(db, part.task_id).some((o) => o.id !== part.id && o.agent_name === part.agent_name);
  return shared ? `${part.agent_name} (${labelOf(db, q.task(db, part.task_id)!, part.role)})` : part.agent_name;
}

/**
 * A launched session that stopped on its turn without a signal, after a
 * prompt from Callboard or a delegate: it may have asked something in its
 * chat, which nothing reads. Listed once it has sat stopped-after minutes.
 * Its own-holds delegate's, which can answer it with callboard say, or the
 * developer's when there is none (stoppedCover in src/delegate.ts).
 */
export function stoppedItem(c: Ctx, t: TaskRow & { ini_name: string }, part: ParticipantRow, procs: () => Procs): AttentionItem | null {
  const stop = unsignalledStop(c, part, procs);
  // Without tmux, what a session waits on in the background cannot be seen, so none is called stopped.
  if (!stop || procsUnknown(c, procs) || nowMs() - Date.parse(stop.at) < stoppedAfterMinutes(c.db) * 60_000) return null;
  // Callboard asks it to go on by itself. A usage limit is said meanwhile: it may take days.
  if (stop.error && stop.error.of !== 'limit' && goesOnAt(c, part)) return null;
  const who = sessionName(c.db, part);
  const last = describePrompt(c.db, stop.last.speaker);
  const owed = describePrompt(c.db, stop.owed.speaker);
  const read = c.adapter.readCommand(part.adapter_ref!);
  const launch = q.latestLaunch(c.db, part.id);
  const denied = launch ? deniedIn(c.db, launch.id) : null;
  return {
    key: `stopped:${part.id}:${stop.last.spool}`, kind: 'stopped', initiative: t.ini_name, task: t.id, at: stop.at, participant: part.id,
    // A delegate's message can be its work while another session has the task's turn.
    text: (stop.message
      ? `${who}'s turn on ${owed} broke off at ${clock(stop.at)}, with no submission, round, question, or report since. `
      : `${who} stopped on its turn at ${clock(stop.at)} after ${last}, with no submission, round, question, or report since ${last === owed ? 'it' : owed}. `) +
      (stop.error
        ? errorText(c, part, stop.error)
        : `${denied ? `${deniedText(denied)} ` : ''}It may have asked something in its session: Callboard reads no chat replies, so a question there reaches nobody.`) +
      (stop.draft ? ` It wrote a draft in its harness's plan folder, which nobody is told of: ${stop.draft}.` : ''),
    read,
    // A delegate's hold with no developer's typing: Callboard, and any other delegate, types nothing there until the release.
    action: `read its last reply without taking over: ${read}; to answer, type in ${c.adapter.attachCommand(part.adapter_ref!)}. ` +
      `The item clears when it sends a signal or you type into it${typedHold(c.db, part) ? `. To let Callboard type there again: callboard release ${part.id}` : ''}`,
  };
}

/** What [stopped] says of a session whose turn ended on an error. */
function errorText(c: Ctx, part: ParticipantRow, e: TurnError): string {
  const again = goesOnAt(c, part);
  const why = e.of === 'limit' ? 'Its account is at a usage limit' : `Its turn ended on an error from its provider${e.n > 1 ? `, ${e.n} times in a row` : ''}`;
  return `${why}, so it did not finish what was asked: "${e.error}"${/[.!?…]$/.test(e.error) ? '' : '.'} ` +
    (again ? `Callboard asks it to go on once the limit resets, at ${localTime(again.at)}.` : 'Typing into the session has it try again.');
}

/** Whether tmux does not answer, so a session's background work is unknown. Asks procs only once the caller has. */
function procsUnknown(c: Ctx, procs: () => Procs): boolean {
  return tmuxStuckSince(c.db) !== null || !!procs().unanswered;
}

/**
 * A "close it" Callboard could not act on yet: what the task is still open
 * for, in the developer's terms. Null while there is nothing for them to do:
 * the close is under way, or waits only on sessions finishing a turn.
 */
function closeWaitsItem(c: Ctx, t: TaskRow & { ini_name: string }, a: NonNullable<ReturnType<typeof answeredClose>>): AttentionItem | null {
  if (closeInProgress(c.db, t)) return null;
  const base = { key: `close-waits:Q${a.qn.id}`, kind: 'close-waits', initiative: t.ini_name, task: t.id, at: a.qn.answered_at } as const;
  const said = `You answered Q${a.qn.id} "${a.qn.answer}", but`;
  if ('overtaken' in a) {
    return {
      ...base, text: `${said} ${a.overtaken}, so Callboard did not close ${t.id}.`,
      action: a.review
        ? `nothing, to let that review go on: what comes next is put to you once it converges; or close it now: callboard close ${t.id} --abandon --reason "<text>"`
        : `look at them: git -C ${t.repo} log ${t.base}..${t.branch}; to have them reviewed, tell the author to submit; or close it all the same: callboard close ${t.id}`,
    };
  }
  if (a.soon) return null;
  // Every session is ready by its hooks and the close still waits: what its screen shows is why.
  const waits = a.waits.length ? a.waits : a.ready.flatMap((p) => {
    const info = unlessStuck(() => c.adapter.inspect(p.adapter_ref!), null);
    const s = info ? c.adapter.screenLooksIdle(info) : null;
    return s && !s.idle ? [{ what: `${sessionName(c.db, p)} to be ready for /exit: ${s.why}`, command: null }] : [];
  });
  const commands = waits.map((w) => w.command).filter((x): x is string => !!x);
  return {
    ...base,
    text: `${said} ${t.id} is still open: it waits on ${waits.map((w) => w.what).join('; ') || "the watcher's next pass"}. Callboard closes it once that ends.`,
    action: commands.length ? commands.join('; ') : `nothing, to let it finish; or end its sessions now, whatever they are doing: callboard close ${t.id} --force`,
  };
}

export function attention(c: Ctx, client?: string): AttentionItem[] {
  const items: AttentionItem[] = [];
  const procs = lazyProcs(c);
  const tasks = all<TaskRow & { lifecycle: string; ini_name: string; client: string; delivery: number }>(c.db,
    "SELECT t.*, i.lifecycle, i.name AS ini_name, i.client, i.delivery FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.lifecycle = 'active' AND t.closed_at IS NULL")
    .filter((t) => !client || t.client === client);
  for (const t of tasks) {
    // A task being parked or parked: at most one line (none for one parked on purpose with nothing new), and only what needs the developer whatever its sessions do.
    const park = parkState(t);
    const parkedLine = park ? parkedItem(c, t, clock) : null;
    if (parkedLine) items.push(parkedLine);
    for (const d of all<DerivationRow>(c.db, "SELECT * FROM derivations WHERE source_task = ? AND status = 'proposed'", t.id)) {
      const by = d.by_participant ? q.participant(c.db, d.by_participant) : undefined;
      const widen = d.remote ? `; to also let the next one start by itself, add --add-scope owner (${ownerOf(d.remote)}) or --add-scope repo (${d.remote})` : '';
      items.push({
        key: `derive:D${d.id}`, kind: 'derive', initiative: t.ini_name, task: t.id, at: d.at, participant: by?.id,
        text: `D${d.id}: ${by?.agent_name ?? 'the author'} hands work off to branch ${d.branch} in ${d.remote ?? d.repo}. Waiting because ${d.reason}.`,
        action: `callboard derive accept D${d.id}${widen}; or callboard derive reject D${d.id}`,
      });
    }
    for (const qn of q.openQuestions(c.db, t.id)) {
      const asker = qn.raised_by ? q.participant(c.db, qn.raised_by) : undefined;
      const where = asker?.adapter_ref ? `, or reply in ${c.adapter.attachCommand(asker.adapter_ref)} then: callboard answered Q${qn.id}` : `, or reply in the asker's terminal then: callboard answered Q${qn.id} --note "<what you replied>"`;
      const from = qn.kind === 'no-pr'
        ? `Q${qn.id} from Callboard, on task ${t.id} "${t.title || t.branch}"`
        : `Q${qn.id} from ${asker ? sessionName(c.db, asker) : `${qn.raised_by ?? 'unknown'} (external)`}, blocking task ${t.id} "${t.title || t.branch}"`;
      // A PR body to approve: the copy the developer reviews is Callboard's, not the asker's file.
      const doc = qn.kind === 'pr-body' ? q.documents(c.db, qn.id)[0] : undefined;
      // A text written for an earlier commit says so.
      const held = doc ? heldApproval(c.db, qn.id) : null;
      const written = doc ? [ageLine(c.db, t, qn), held?.text].filter(Boolean).join(' ') : '';
      // Where the advisor stands on it, and what of it the approval may put on the PR.
      const says = doc || qn.kind === 'no-pr' ? advisorLine(c.db, t.id, doc ? qn.id : null) : null;
      const b = doc ? offeredBriefing(c.db, t.id) : null;
      const posts = (says ? ` ${says}` : '') + (b ? ` Approving with --briefing B${b.id} also posts that briefing as a comment on the PR, where anyone who can read the repository sees it; without it, it stays here.` : '');
      const open = doc ? q.pr(c.db, t.id) : undefined;
      const draft = open && open.state !== 'MERGED' && open.state !== 'CLOSED' && unapproved(c.db, open)
        ? ` PR #${open.number} is open ${open.draft === 0 ? 'with a title and body you have not approved' : 'as a draft with placeholder text'} (${checksWord(c.db, open)}): ${open.url}.${open.draft === 0 ? '' : ' Approving marks it ready for review, unless you add --draft.'}` : '';
      items.push({
        key: `decision:Q${qn.id}`, kind: 'decision', initiative: t.ini_name, task: t.id, at: qn.created_at,
        ...askedItem(from, qn, [doc ? `The body to approve: ${doc.path}${qn.title ? `; the PR's title: "${qn.title}"` : ''}.` : '', written, `${draft}${posts}`.trim(), (doc && stackLine(c.db, t.id, `callboard stack show ${t.id}`)) || '']), brief: `${from}; the question is in callboard attention`,
        action: doc
          ? `${held ? `approve ${held.body ? 'your edited text' : 'it again'}: ${held.command}; or ` : ''}read the body in callboard console and press a, or: callboard answer Q${qn.id} --approve${b ? ` --briefing B${b.id}` : ''}${forCommit(qn)} [--body <your edited copy>]; or callboard answer Q${qn.id} --comment "<what to change>"${where}`
          : qn.kind === 'no-pr'
            ? `close it with no PR: callboard answer Q${qn.id} "close it"; or send it back: callboard answer Q${qn.id} "<what you expected>"`
            : `callboard answer Q${qn.id} "<answer>"${where}`,
      });
    }
    // A message to another task's session waits for the developer to deliver or decline it.
    items.push(...messageItems(c, t));
    // A submission that is not on the task's branch is accepted (it may be on
    // purpose) and listed while it is the one under review.
    const sub = q.latestSubmission(c.db, t.id);
    if (sub?.warning) {
      items.push({
        key: `submission-warning:S${sub.id}`, kind: 'submission-warning', initiative: t.ini_name, task: t.id, at: sub.created_at,
        text: `S${sub.id} (${sub.revision}, commit ${sub.commit_sha.slice(0, 10)}): ${sub.warning}.`,
        action: `check that this is the commit to review; the item clears when ${t.id}'s author submits again`,
      });
    }
    // A review on the PR of a parked task is said on its parked line, which has the resume.
    items.push(...prItems(c, t, !client && !process.env['CALLBOARD_PARTICIPANT']).filter((i) => !(park?.kind === 'parked' && i.kind === 'pr-review')));
    // Sessions that ended while others of the task run on: one line for the task, not one per prompt that waits for them.
    const ended = park ? null : sessionEndedItem(c, t, clock);
    if (ended) items.push(ended);
    for (const part of park?.kind === 'parked' ? [] : q.participantsOf(c.db, t.id)) {
      const l = q.latestLaunch(c.db, part.id);
      const who = sessionName(c.db, part);
      if (['planned', 'failed'].includes(part.status)) {
        const chk = checkProfile(c.db, part);
        if (!chk.ok) {
          items.push({ key: `profile:${part.id}:${chk.problem}`, kind: 'profile', initiative: t.ini_name, task: t.id, at: null, participant: part.id, text: `${who} cannot launch: ${chk.problem}. No other profile will be used.`, action: `fix the workspace binding: callboard workspace set <workspace> --${part.harness} <dir>, then callboard plan ${t.id} and callboard start ${t.id}` });
        }
      }
      if (!l) continue;
      // Not while Callboard starts it again by itself: status says when.
      if (l.status === 'failed' && part.status === 'failed' && !waitOf(c.db, part.id)?.failures) {
        items.push({ key: `launch-failed:L${l.id}`, kind: 'launch-failed', initiative: t.ini_name, task: t.id, at: l.requested_at, participant: part.id, text: `${who} launch L${l.id} failed${l.start_failures ? `, as the ${l.start_failures} before it did, which Callboard tried again by itself` : ''}: ${l.cause ?? 'unknown cause'}`, action: `callboard retry ${part.id}` });
      } else if (l.status === 'unconfirmed') {
        items.push({ key: `launch-unconfirmed:L${l.id}`, kind: 'launch-unconfirmed', initiative: t.ini_name, task: t.id, at: l.requested_at, participant: part.id, text: `${who} launch L${l.id} unconfirmed: ${l.cause}`, action: `inspect: ${c.adapter.attachCommand(l.adapter_ref)}; Callboard keeps reconciling. To give up: callboard launch abandon L${l.id}, then callboard retry ${part.id}` });
      } else if (l.status === 'ambiguous') {
        items.push({ key: `launch-ambiguous:L${l.id}`, kind: 'launch-ambiguous', initiative: t.ini_name, task: t.id, at: l.requested_at, participant: part.id, text: `${who} launch L${l.id} ambiguous: ${l.cause}. Work for this role is held.`, action: `inspect: ${c.adapter.attachCommand(l.adapter_ref)}; then callboard launch abandon L${l.id} and callboard retry ${part.id}` });
      }
      const held = typedHold(c.db, part);
      // While parking, a typed hold is said on the [parked] line, which waits for its release.
      if (held && t.delivery && !park) {
        // Shown only with delivery on: in shadow mode nothing is held back.
        const waiting = one<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE to_participant = ? AND status = 'pending' ORDER BY id LIMIT 1", part.id);
        const where = part.adapter_ref ? c.adapter.attachCommand(part.adapter_ref) : 'the session';
        items.push({
          key: `typed:${part.id}:${part.typed_hook}`, kind: 'typed', initiative: t.ini_name, task: t.id, at: held.at, participant: part.id,
          text: `${who} was ${holdWords(c.db, held, part)}, so Callboard will not type into it${waiting ? `; H${waiting.id} ${waiting.kind} waits` : ''}.`,
          action: `finish in ${where}, then: callboard release ${part.id}`,
        });
      }
      const stopped = park ? null : stoppedItem(c, t, part, procs);
      if (stopped) items.push(stopped);
      if (part.status === 'running' && part.state === 'permission') {
        items.push({ key: `permission:${part.id}:${part.state_at}`, kind: 'permission', initiative: t.ini_name, task: t.id, at: part.state_at, participant: part.id, text: `${who} is showing a permission prompt or dialog. Callboard will not answer it.`, action: `answer it in ${c.adapter.attachCommand(part.adapter_ref!)}` });
      }
    }
    // A parked task's handoffs wait for the resume, and a park's own note requests end with it; neither is shown.
    for (const h of park ? [] : all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND (status IN ('uncertain', 'pending') OR (status = 'sent' AND received_at IS NULL))", t.id)) {
      const to = q.participant(c.db, h.to_participant)!;
      // A prompt for a session that ended waits for it to start again: the [session-ended] line says so once.
      if (h.status === 'pending' && isLost(c.db, to)) continue;
      // One that would tell of a refused signal, to a session that is over: [signal-rejected] tells you instead.
      if (h.status === 'pending' && h.kind === SIGNAL_REJECTED && !REACHABLE.includes(to.status)) continue;
      if (h.status === 'sent') {
        if (receiptOverdue(c.db, h)) items.push(unconfirmedItem(c, t, h, to));
      } else if (h.status === 'uncertain') {
        items.push({ key: `handoff-uncertain:H${h.id}`, kind: 'handoff-uncertain', initiative: t.ini_name, task: t.id, at: h.sending_at, participant: to.id, text: `H${h.id} ${h.kind} to ${sessionName(c.db, to)}: ${h.hold_reason}`, action: `callboard handoff show H${h.id}; then callboard handoff resolve H${h.id} --delivered or --resend` });
      } else if (h.hold_reason && !/^waiting: (tmux is not answering$|.* is (working|idle|launching)|the answer to Q\d+( \(H\d+\))? goes first)/.test(h.hold_reason) && !h.hold_reason.startsWith('paused:') && !typedHold(c.db, to)) {
        // One for a session whose own launch waits goes once that starts: the launch's item says so when that needs someone (src/launchwaits.ts).
        if (heldLaunch(c.db, to.id) && /^waiting: .* is (planned|failed|offline)$/.test(h.hold_reason)) continue;
        const owed = submissionOwed(c.db, h);
        if (owed?.seenTo) continue;
        // A typed hold is listed once, as the [typed] item above. A prompt behind an answer is not listed: the answer's own item says what holds both.
        items.push({ key: `handoff-blocked:H${h.id}`, kind: 'handoff-blocked', initiative: t.ini_name, task: t.id, at: sinceResume(t, h.created_at), participant: to.id, text: `H${h.id} ${h.kind} to ${sessionName(c.db, to)} held: ${h.hold_reason}`,
          action: owed ? `have ${owed.author ? sessionName(c.db, owed.author) : 'the author'} run, in its worktree: ${owed.command}` : `callboard handoff show H${h.id}` });
      }
    }
    try {
      const snap = taskSnapshot(c, t);
      const p = snap.prediction;
      if (!park && isTurn(p) && p.target && relayDue(c, t, p, snap.rounds)) {
        const part = q.participant(c.db, p.target.participantId);
        const name = p.target.shared ? `${p.target.agentName} (${labelOf(c.db, t, p.next)})` : p.target.agentName;
        const where = part?.adapter_ref ? c.adapter.attachCommand(part.adapter_ref) : `${name}'s session`;
        const evidence = p.round && p.trigger === `round:${p.round.n}` ? ` It clears by itself once ${name} reads round ${p.round.n}.` : '';
        items.push({
          key: `relay:${t.id}:${p.trigger}`, kind: 'relay', initiative: t.ini_name, task: t.id, at: q.lastPrediction(c.db, t.id)?.at ?? null, participant: p.target.participantId,
          text: `${name}'s turn: ${p.reason}. Delivery is off, so the prompt waits for you.${evidence}`,
          action: `callboard relay show ${t.id}, paste it into ${where}, then: callboard relay done ${t.id} ${p.trigger}`,
        });
      }
      items.push(...docsItems(c, t, snap.rounds, p));
      // A docs check that holds convergence is listed as its own [behavior-change] or [skills] item.
      if (p.next === 'waiting-on-yao' && p.why !== 'question' && p.why !== 'docs-check') {
        const action = p.why === 'no-verdict' ? `read the round, then: callboard verdict ${t.id} ${p.round?.n} converged|findings` :
          p.why === 'round-cap' && snap.cap ? roundCapAction(t.id, snap.cap) :
          p.why === 'missing-role' ? `fill the role: callboard plan ${t.id} --role <role> then callboard start ${t.id} --role <role>, or callboard assign ${t.id} --role <role> ... for a session started elsewhere` :
          `inspect the thread: git -C ${t.repo} review-feedback --as callboard-observer --branch ${t.branch} --all --peek`;
        const text = p.why === 'round-cap' && snap.cap ? `${p.reason}. The cap of ${snap.cap.cap} is ${roundCapSource(snap.cap)}.` : p.reason;
        items.push({ key: `hold-${p.why}:${t.id}:${p.round?.n ?? 0}`, kind: `hold-${p.why}`, initiative: t.ini_name, task: t.id, at: null, text, action });
      }
      const ready = readyItem(c.db, t, p, client);
      if (ready) items.push(ready);
      // The developer has said to close it: what it waits on, in place of the news that it converged.
      const answered = answeredClose(c, t, snap);
      const waiting = answered ? closeWaitsItem(c, t, answered) : null;
      if (waiting) items.push(waiting);
      if (p.next === 'converged' && !answered) {
        const item = convergedItem(c, t, p, snap.rounds, snap.submissions);
        if (item) items.push(item);
      }
      if (p.next === 'finished') {
        const report = q.report(c.db, p.report.id);
        const item = report ? finishedItem(c, t, report) : null;
        if (item) items.push(item);
      }
    } catch {
      /* status shows thread errors */
    }
    const changed = pendingRoundChange(c.db, t.id);
    if (changed) {
      items.push({
        key: `round-changed:E${changed.id}`, kind: 'round-changed', initiative: t.ini_name, task: t.id, at: changed.at,
        text: `${changed.detail[0]!.toUpperCase()}${changed.detail.slice(1)}: what the next agent reads may differ from what you or Callboard saw.`,
        action: `read the round: git -C ${t.repo} review-feedback --as callboard-observer --branch ${t.branch} --all --peek; then callboard ack ${t.id}`,
      });
    }
  }
  items.push(...stackItems(c.db, client));
  const outage = outageItem(c, tasks);
  if (outage) items.push(outage);
  // A closed task is hidden, except for a session its close left running, in any initiative.
  const leftover = leftoverSessions(c);
  for (const x of leftover) {
    if (endsByItself(c.db, x)) continue; // The watcher ends it once its turn is over.
    const { task: t, p: part, launch: l, exited, pending } = x;
    const ini = q.initiative(c.db, t.initiative_id)!;
    if (client && ini.client !== client) continue;
    const left = () => one<{ detail: string }>(c.db, "SELECT detail FROM events WHERE participant_id = ? AND kind = 'session-left' ORDER BY id DESC LIMIT 1", part.id)?.detail ?? 'not ended by callboard close';
    // One the watcher still ends: what it waits on now, not what the close met.
    const ready = pending ? deliverable(c, part, { settle: false }) : null;
    const info = ready?.ok ? unlessStuck(() => c.adapter.inspect(l.adapter_ref), null) : null;
    const why = !ready ? left() : ready.ok ? (info ? c.adapter.screenLooksIdle(info).why : left()) : ready.why;
    // The watcher finishes the close once none of the task's sessions runs (finishLeftCloses).
    const running = leftover.filter((x) => x.task.id === t.id && !x.exited).map((x) => sessionName(c.db, x.p));
    const ends = !pending ? '' : typedHold(c.db, part) ? ' Callboard ends it once you release it.' : ' Callboard ends it once it is idle.';
    items.push({
      key: `close-left:${part.id}:L${l.id}`, kind: 'close-left', initiative: ini.name, task: t.id, at: t.closed_at, participant: part.id,
      text: exited
        ? `${t.id} is closed; ${sessionName(c.db, part)} has since exited. Callboard finishes the close ${running.length ? `once ${running.join(' and ')} exits too` : 'on its next pass'}: it removes the tmux session, and the worktree when that loses nothing.`
        : `${t.id} is closed, but ${sessionName(c.db, part)} is still running (${why}).${ends}`,
      action: exited ? `nothing; or finish the close now: callboard close ${t.id}` : pending && typedHold(c.db, part) ? `when you are done there: ${releaseCommand(c.db, part)}` : `exit it in ${c.adapter.attachCommand(l.adapter_ref)}; Callboard then finishes the close. Or: callboard close ${t.id} --force`,
    });
  }
  // A task being parked, or parked: nothing of its sessions is left to clean up, and nothing starts before the resume.
  const parkedIds = new Set(tasks.filter((t) => parkState(t)).map((t) => t.id));
  items.push(...resourceItems(c, client).filter((i) => !parkedIds.has(i.task)));
  // What the advisor said that you had not read when you approved the text: until you read it, the task's close included.
  for (const u of unreadAdvice(c.db, client)) {
    items.push({
      key: `advisor:${u.ref}`, kind: 'advisor', initiative: u.initiative, task: u.task, at: u.at,
      text: `${u.text} ${u.approved ? "You approved the PR's text" : 'The task closed'} before you read this.`,
      // A closed task takes no question.
      action: `read it: callboard briefing show ${u.task} ${u.ref}${u.closed ? '' : `; to answer it: callboard advisor consult briefing:${u.task} "<question>"`}`,
    });
  }
  // Advisor work that has waited too long: a briefing, your question to the advisor, or its check of your PR body.
  for (const w of overdueWork(c.db, nowMs()).filter((x) => !client || x.client === client)) {
    const ini = w.task ? one<{ name: string }>(c.db, 'SELECT i.name FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', w.task)?.name : undefined;
    items.push({
      key: `advisor-waiting:${w.key}`, kind: 'advisor-waiting', initiative: ini ?? `Advisor for ${w.client}`, task: w.task ?? '-', at: w.at, participant: w.participant,
      text: `${w.text[0]!.toUpperCase()}${w.text.slice(1)}.`, action: `see what each advisor session is doing: callboard advisor status --workspace ${w.client}`,
    });
  }
  // Proposals for the advisor's memory that its memory-maker, idle or not running, has not taken for hours.
  for (const h of proposalsHeld(c, client)) {
    items.push({
      key: `advisor-waiting:memory:${h.client}`, kind: 'advisor-waiting', initiative: `Advisor for ${h.client}`, task: '-', at: h.at, participant: h.participant,
      text: `${h.text}.`, action: h.action,
    });
  }
  // The writer's questions to you, inputs it could not decide, and one it has worked on too long.
  items.push(...writerItems(c, client));
  // The day's digest, until you read or skip it.
  items.push(...digestItems(c.db, client));
  // A delegate's questions that name no task: its workspace's, answered as a task's question is.
  for (const qn of openDelegateQuestions(c.db, client)) {
    const agent = qn.raised_by ?? 'a delegate';
    const files = questionFiles(c.db, qn.id).map((f) => f.path);
    const from = `Q${qn.id} from ${agent}, delegate in ${qn.client}`;
    items.push({
      key: `decision:Q${qn.id}`, kind: 'decision', initiative: `Delegate ${agent} of ${qn.client}`, task: '-', at: qn.created_at, participant: null,
      ...askedItem(from, qn, files.length ? [`Attached: ${files.join(', ')}.`] : []), brief: `${from}; the question is in callboard attention`,
      action: `callboard answer Q${qn.id} "<answer>", or reply in ${agent}'s conversation, then: callboard answered Q${qn.id} --note "<what you replied>"`,
    });
  }
  // Schedules: a run that could not be queued, due times skipped in a row, an auto-merge run's PR that needs you.
  items.push(...scheduleItems(c, client));
  // Models sessions used that no price covers, until you set one or dismiss it.
  items.push(...priceItems(c.db, client));
  // Policies to look at again: due, or something they rest on clearly changed.
  items.push(...policyItems(c.db, client));
  // No session of a workspace's advisor can work: one item, in place of one for each thing that waits.
  for (const cl of all<{ name: string }>(c.db, 'SELECT name FROM clients ORDER BY name').filter((x) => !client || x.name === client)) {
    const s = advisorStopped(c.db, cl.name);
    if (s) items.push({ key: `advisor-waiting:down:${cl.name}`, kind: 'advisor-waiting', initiative: `Advisor for ${cl.name}`, task: '-', at: s.at, text: s.text, action: s.action });
  }
  // Every advisor session of a workspace is busy and work waits for one: said at once, so you can free one or allow more.
  for (const cl of all<{ name: string }>(c.db, 'SELECT name FROM clients ORDER BY name').filter((x) => !client || x.name === client)) {
    const f = advisorsFull(c.db, cl.name);
    if (!f) continue;
    const free = f.sessions.length === 1 ? `callboard advisor free ${f.sessions[0]}` : `callboard advisor free <session> (${f.sessions.join(', ')})`;
    items.push({
      key: `advisor-full:${cl.name}`, kind: 'advisor-full', initiative: `Advisor for ${cl.name}`, task: '-', at: f.since,
      text: `Every advisor session of ${cl.name} is busy, so ${f.waiting.join(', ')} ${f.waiting.length === 1 ? 'waits' : 'wait'}: ${f.why}. ` +
        `Free one for it, and what it is doing waits for the next free session${f.max < MAX_ADVISOR_SESSIONS ? `; or allow more sessions (now ${f.max})` : ''}.`,
      action: f.max < MAX_ADVISOR_SESSIONS ? `${free}; or: callboard pref set --workspace ${cl.name} advisor.max-sessions ${f.max + 1}` : free,
    });
  }
  // Signals Callboard refused that no session will act on; the rest their senders are told of (src/rejected.ts).
  for (const r of rejectionsToSee(c.db, client, c.session)) {
    items.push({ key: `signal-rejected:${r.id}`, kind: 'signal-rejected', initiative: r.ini_name ?? '-', task: r.task_id ?? '-', at: r.at, text: r.text,
      // Its number would tell a session how many refusals were recorded before it.
      action: c.session ? 'the developer dismisses it: callboard signal dismiss' : `callboard signal dismiss ${r.id}` });
  }
  // Predictable order: decisions, relays, launch problems and typed holds, then
  // the rest, and converged, finished, and no-go tasks last: they are news, not
  // blockers. Oldest first within a kind.
  const news = (k: string) => k === 'converged' || k === 'finished' || k === 'no-go';
  // A stopped watcher, or a tmux that does not answer, comes first: until it runs, nothing else moves.
  // A stopped session may hold a question, so it comes right after the questions asked properly.
  const rank = (k: string) => (k === 'watcher' || k === 'lock' || k === 'tmux' || k === 'github' ? -1 : k === 'decision' ? 0 : k === 'relay' || k === 'stopped' ? 1 : k.startsWith('launch') || k === 'profile' || k === 'typed' || k === 'close-left' || k === 'close-waits' || k.startsWith('waiting') || k === 'memory' || k === 'advisor-waiting' || k === 'advisor-full' ? 2 : k.startsWith('handoff') || k === 'session-ended' ? 3 : news(k) ? 5 : 4);
  markDelegated(c.db, items);
  // Read from the items above, and whose they are: whether the sessions that hold the places wait on the developer.
  const waits = launchWaitItems(c, client, items);
  markDelegated(c.db, waits);
  items.push(...waits);
  // Two or more such tasks of the developer's: one command acknowledges them all.
  const ended = items.filter((i) => news(i.kind) && isYours(i));
  if (ended.length >= 2) {
    const ackAll = `callboard ack --all${client ? ` --workspace ${client}` : ''}`;
    for (const i of ended) i.action = `${i.action}, or all ${ended.length} at once: ${ackAll}`;
  }
  for (const i of items) i.section = attentionSection(i.kind, i.kind === 'decision' && prBodyQuestion(c.db, i.key));
  return withNames(c.db, readyInOrder(c, items.sort((a, b) => rank(a.kind) - rank(b.kind) || (a.at ?? '').localeCompare(b.at ?? ''))));
}

/** Whether a [decision] item, by its key decision:Q<n>, asks the developer to approve a PR body. */
function prBodyQuestion(db: DB, key: string): boolean {
  const m = /^decision:Q(\d+)$/.exec(key);
  return !!m && one<{ kind: string | null }>(db, 'SELECT kind FROM questions WHERE id = ?', Number(m[1]))?.kind === 'pr-body';
}

/**
 * A docs task's failed checks: [docs-scope] when a session changed a
 * tracked worktree, [behavior-change] when a commit changes behavior
 * (more than documentation and comments), [skills] when a round misses a skill its
 * role always uses. The last two hold the editor's convergence.
 */
function docsItems(c: Ctx, t: TaskRow & { ini_name: string }, rounds: Round[], p: Prediction): AttentionItem[] {
  const items: AttentionItem[] = [];
  const atHold = p.next === 'waiting-on-yao' && p.why === 'docs-check';
  const editor = labelOf(c.db, t, 'reviewer');
  for (const ch of openChecks(c.db, t, rounds)) {
    const decided = decisionOf(c.db, t.id, ch.kind, ch.subject);
    if (decided?.decision === 'return') continue; // Back with the session that fixes it: its turn shows in status.
    if (ch.kind === 'scope') {
      items.push({
        key: `docs-scope:${t.id}:${ch.subject}`, kind: 'docs-scope', initiative: t.ini_name, task: t.id, at: ch.at,
        text: `${ch.subject} of ${t.id}: a session changed a tracked repository, which a docs task only reads.\n   ${ch.detail.split('\n').join('\n   ')}`,
        brief: `${ch.subject} of ${t.id}: a session changed a tracked repository`,
        action: `look at the change with git -C <worktree> status and git -C <worktree> log; tell the session in its terminal to move what belongs in the docs to the task branch and leave the tracked worktree as it was. The item clears when the next submission finds every tracked worktree unchanged`,
      });
    } else if (ch.kind === 'behavior-change') {
      items.push({
        key: `behavior-change:${t.id}:${ch.subject}`, kind: 'behavior-change', initiative: t.ini_name, task: t.id, at: ch.at,
        text: `${t.id} changes behavior (code or configuration) in commit ${short(ch.subject)}, which a docs task normally doesn't, so the ${editor} cannot converge past it:\n   ${ch.detail.split('\n').join('\n   ')}`,
        brief: `${t.id} changes behavior (code or configuration) in commit ${short(ch.subject)}`,
        action: atHold
          ? `accept it here with callboard verdict ${t.id} behavior-change accept, or reject it to have the author revert it: callboard verdict ${t.id} behavior-change reject [--note TEXT]`
          : `accept it here with callboard verdict ${t.id} behavior-change accept; or wait until the ${editor} converges, then reject it to have the author revert it: callboard verdict ${t.id} behavior-change reject`,
      });
    } else if (ch.kind === 'skills') {
      items.push({
        key: `skills:${t.id}:${ch.subject}`, kind: 'skills', initiative: t.ini_name, task: t.id, at: ch.at,
        text: `${ch.detail}. A round without an always skill holds the ${editor}'s convergence.`,
        brief: `${t.id}: ${ch.subject.replace(':', ' ')} misses a required skill`,
        action: atHold
          ? `to let it pass: callboard verdict ${t.id} skills accept; to have the session invoke it and answer again: callboard verdict ${t.id} skills return [--note TEXT]`
          : `to let it pass: callboard verdict ${t.id} skills accept; otherwise, once the ${editor} converges, send it back with callboard verdict ${t.id} skills return`,
      });
    }
  }
  return items;
}

export { idleAfterMinutes, waitingAfterMinutes } from './background.ts';

/**
 * A session idle on its turn that waits on work it started, which is still
 * making progress: shown as waiting, not listed among the developer's idle
 * turns, until that work ends or stops making progress, or the session has
 * waited longer than waiting-after.
 */
export interface WaitingTurn {
  key: string;
  initiative: string;
  task: string;
  /** The task's name as it is shown beside its ID. */
  name: string;
  participant: string;
  /** The session's name, as attention names it. */
  who: string;
  /** Since when it has been idle on its turn. */
  since: string;
  /** What it waits on and for how long: "waiting for a test run: 3 runs ahead, 42m 05s so far". */
  text: string;
  /** The agents a delegation of the task names: the task is delegated when there is one. */
  delegates: string[];
}

/**
 * Turns held by someone who has gone quiet: a launched session idle for more
 * than idle-after minutes on its turn, or an external session's turn open
 * that long. A new round or signal ends the turn and drops the item.
 */
export function idleTurns(c: Ctx, client?: string, procs: () => Procs = lazyProcs(c)): AttentionItem[] {
  return quietTurns(c, client, procs).idle;
}

/** The sessions idle on their turn that wait on work they started, still making progress (WaitingTurn). */
export function waitingTurns(c: Ctx, client?: string, procs: () => Procs = lazyProcs(c)): WaitingTurn[] {
  return quietTurns(c, client, procs).waiting;
}

/**
 * A session Callboard takes to be working, as no hook said that its turn
 * ended, though it has shown an idle prompt with no hook for idle-after: its
 * last hook was lost, or came in the wrong order. The hooks stay the
 * evidence, so nothing is typed into it, and the developer is asked to look.
 * Null while it may work: its screen says so, or what it started still moves.
 */
function heldWorking(c: Ctx, part: ParticipantRow, began: string | null, procs: () => Procs): { since: string; action: string } | null {
  if (part.status !== 'running' || part.state !== 'working' || !part.adapter_ref) return null;
  const last = one<{ at: string | null }>(c.db, 'SELECT MAX(at) AS at FROM hook_events WHERE launch_id = ?', q.latestLaunch(c.db, part.id)?.id ?? 0)?.at;
  const since = [last, began].filter((x): x is string => !!x).sort().at(-1);
  const waitedMs = since ? nowMs() - Date.parse(since) : 0;
  if (!since || waitedMs < idleAfterMinutes(c.db) * 60_000) return null;
  // Asked last, and only then: the screen of each working session would cost every view a call to tmux.
  const info = unlessStuck(() => c.adapter.inspect(part.adapter_ref!), null);
  if (!info || info.tag !== part.adapter_tag || !c.adapter.screenLooksIdle(info).idle) return null;
  const bg = idleBackground(procs, { ...part, state: 'idle' });
  if (procsUnknown(c, procs) || (bg && !bg.stale && waitedMs <= waitingAfterMinutes(c.db) * 60_000)) return null;
  return { since, action: `look: ${c.adapter.attachCommand(part.adapter_ref)}; if it is idle, type a word into it, and once it has answered: callboard release ${part.id}` };
}

/** The question to the developer that waits for the author's answers to the advisor's points, if one does. */
const unansweredQuestion = (db: DB, task: string): QuestionRow | undefined =>
  one<QuestionRow>(db, "SELECT * FROM questions WHERE task_id = ? AND status = 'waiting' AND advice = 'author' ORDER BY id DESC LIMIT 1", task);

/**
 * A question to the developer that waits for its author's answers to the
 * advisor's points, while the author idles. Nobody has the turn by then, and
 * [stopped] goes once the developer has typed into the session, so nothing
 * else would say that the question waits for good.
 */
function unansweredPoints(c: Ctx, t: TaskRow & { ini_name: string }, procs: () => Procs): AttentionItem[] {
  const qn = unansweredQuestion(c.db, t.id);
  const part = qn && one<ParticipantRow>(c.db, "SELECT * FROM participants WHERE task_id = ? AND role = 'author'", t.id);
  if (!part?.adapter_ref || part.status !== 'running' || part.state !== 'idle' || !part.state_at || unsignalledStop(c, part, procs)) return [];
  const waitedMs = nowMs() - Date.parse(part.state_at);
  const bg = idleBackground(procs, part);
  if (procsUnknown(c, procs) || waitedMs < idleAfterMinutes(c.db) * 60_000 || (bg && !bg.stale && waitedMs <= waitingAfterMinutes(c.db) * 60_000)) return [];
  // A prompt still to come, such as the points themselves, is what it waits for: its own item says why, if it needs the developer.
  if (one(c.db, "SELECT 1 FROM handoffs WHERE to_participant = ? AND status = 'pending'", part.id)) return [];
  return [{
    key: `idle:${t.id}:${part.id}:Q${qn!.id}`, kind: 'idle', initiative: t.ini_name, task: t.id, participant: part.id, at: part.state_at, section: 'wrong',
    text: `${sessionName(c.db, part)} has been idle since ${part.state_at}, and the question to you about the PR's text, Q${qn!.id}, waits for it: ${adviceWait(c.db, qn!).split(';')[0]}.`,
    action: `take the question as it is: callboard briefing skip ${t.id}; or ask the session to go on: ${c.adapter.attachCommand(part.adapter_ref)}`,
  }];
}

/** The states of a participant with no session. */
const NOT_THERE = new Set(['planned', 'offline', 'failed']);

/** Every launched or external session quiet on its turn: those listed as idle turns, and those waiting on their own work. */
export function quietTurns(c: Ctx, client?: string, procs: () => Procs = lazyProcs(c)): { idle: AttentionItem[]; waiting: WaitingTurn[] } {
  const limitMs = idleAfterMinutes(c.db) * 60_000;
  const waitMin = waitingAfterMinutes(c.db);
  const items: AttentionItem[] = [];
  const waiting: WaitingTurn[] = [];
  const tasks = all<TaskRow & { ini_name: string; client: string; delivery: number }>(c.db,
    "SELECT t.*, i.name AS ini_name, i.client, i.delivery FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.lifecycle = 'active' AND t.closed_at IS NULL")
    .filter((t) => !client || t.client === client);
  for (const t of tasks) {
    if (parkState(t)) continue; // Its sessions are being ended, or have been: the [parked] line says what it waits on.
    let p: Prediction;
    let rounds: Round[];
    try {
      ({ prediction: p, rounds } = taskSnapshot(c, t));
    } catch {
      continue;
    }
    const held = (part: ParticipantRow, began: string | null, waits: string) => {
      const h = heldWorking(c, part, began, procs);
      if (!h) return;
      items.push({
        key: `idle:${t.id}:${part.id}:held:${h.since}`, kind: 'idle', initiative: t.ini_name, task: t.id, participant: part.id, at: h.since, section: 'wrong', action: h.action,
        text: `${sessionName(c.db, part)} looks idle, but no hook has said since ${h.since} that its turn ended, so Callboard takes it to be working and types nothing into it (${waits}).`,
      });
    };
    const turnOf = isTurn(p) ? p.target?.participantId : undefined;
    for (const part of t.delivery ? all<ParticipantRow>(c.db, "SELECT * FROM participants WHERE task_id = ? AND state = 'working' ORDER BY id", t.id) : []) {
      if (part.id === turnOf) continue; // Below.
      const h = one<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE to_participant = ? AND status = 'pending' ORDER BY id LIMIT 1", part.id);
      const qn = part.role === 'author' ? unansweredQuestion(c.db, t.id) : undefined;
      if (h) held(part, null, `H${h.id} waits for it`);
      else if (qn) held(part, null, `the question to you about the PR's text, Q${qn.id}, waits for its answers to the advisor's points`);
      else if (leftUndone(c, part)) held(part, null, 'it has sent nothing since the prompt that asked it to');
    }
    if (!isTurn(p)) items.push(...unansweredPoints(c, t, procs));
    if (!isTurn(p) || !p.target) continue;
    if (relayDue(c, t, p, rounds)) continue; // Listed above as a relay for you, not an idle agent.
    const relayed = relayedAt(c, t.id, p.trigger);
    const part = q.participant(c.db, p.target.participantId);
    if (!part) continue;
    const since = relayed ? sinceResume(t, relayed) : turnBegan(c.db, t.id, p);
    if (!since) continue; // It began since the last pass: whoever holds it has been idle on another's turn, not on this one.
    const who = sessionName(c.db, part);
    if (part.adapter_ref && part.status === 'running') {
      // A launched session: idle per hooks and screen, and quiet since its turn began.
      if (part.state === 'working') held(part, since, p.reason);
      if (part.state !== 'idle' || !part.state_at) continue;
      // Stopped without a signal after Callboard's or a delegate's prompt: listed sooner, as [stopped].
      if (unsignalledStop(c, part, procs)) continue;
      const quiet = [part.state_at, since].sort().at(-1)!;
      // Idle, but waiting on work it started (a check waiting for a test run, a build, a subagent) that still makes
      // progress: waiting, not an idle turn, until it has waited longer than waiting-after.
      const bg = idleBackground(procs, part);
      if (procsUnknown(c, procs)) continue;
      const waitedMs = nowMs() - Date.parse(quiet);
      if (bg && !bg.stale && waitedMs <= waitMin * 60_000) {
        waiting.push({
          key: `waiting:${t.id}:${part.id}`, initiative: t.ini_name, task: t.id, name: taskName(t), participant: part.id, who, since: quiet,
          text: backgroundText(bg), delegates: delegatesOf(c.db, t.id).map((d) => d.agent),
        });
        continue;
      }
      // Work still making progress past waiting-after is listed then, even when idle-after is the longer of the two.
      const live = !!bg && !bg.stale;
      if (!live && waitedMs < limitMs) continue;
      items.push({
        key: `idle:${t.id}:${part.id}:${p.trigger ?? 'working'}`, kind: 'idle', initiative: t.ini_name, task: t.id, participant: part.id, at: quiet, section: 'wrong',
        text: bg && bg.stale
          ? `${who} has been idle on its turn since ${quiet}, ${backgroundText(bg)}. That work may be hung, so it may be stuck (${p.reason}).`
          : bg
            ? `${who} has been idle on its turn since ${quiet}, ${backgroundText(bg)}. That work still makes progress, but the session has waited on it longer than ${waitMin} min, so look whether it should still be waiting (${p.reason}).`
            : `${who} has been idle on its turn since ${quiet} with no new round or signal (${p.reason}).`,
        action: `look: ${c.adapter.attachCommand(part.adapter_ref)}; Callboard does not prompt it again`,
      });
    } else if (p.trigger && part.status !== 'launching') {
      // An external session, which Callboard cannot see, or one that is not running: only how long the turn has been open. One that is
      // launching works soon, or its launch is listed once it takes too long.
      if (nowMs() - Date.parse(since) < limitMs) continue;
      items.push({
        key: `idle:${t.id}:${part.id}:${p.trigger ?? 'working'}`, kind: 'idle', initiative: t.ini_name, task: t.id, participant: part.id, at: since, section: 'wrong',
        text: `${who}'s turn has been open since ${since} with no new round or signal (${p.reason}). ${part.status === 'external' ? 'It is an external session, so Callboard cannot tell whether it is working'
          : NOT_THERE.has(part.status) ? `Its session is ${part.status}, so nothing works on it` : `Its session is ${part.status}, so Callboard cannot tell whether it is working`}.`,
        action: NOT_THERE.has(part.status) ? `see what it waits for: callboard status ${t.id}` : 'check the session yourself',
      });
    }
  }
  return {
    idle: withNames(c.db, items.sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))),
    waiting: waiting.sort((a, b) => a.since.localeCompare(b.since)),
  };
}

/**
 * callboard attention: the developer's items and idle turns, then one line
 * for the sessions waiting on work they started, which callboard status
 * lists, and one for the items delegates hold, which callboard delegated
 * (or attention --delegated) lists in full.
 */
export function attentionText(c: Ctx, client?: string, o: { delegated?: boolean } = {}): string {
  const listed = attention(c, client);
  const procs = lazyProcs(c);
  if (o.delegated) return delegatedText(c, listed, waitingTurns(c, client, procs));
  const items = listed.filter(isYours);
  const { idle, waiting } = quietTurns(c, client, procs);
  const fmt = (i: AttentionItem, label: string) => {
    const d = i.delegated;
    const tag = yoursLabel(i);
    const status = d ? `\n   ${statusOf(d)}` : '';
    return `${label} [${i.kind}] ${i.initiative} · ${itemHead(i)}${i.at ? ` · ${ago(i.at)}` : ''}${tag ? ` · ${tag}` : ''}${status}\n${itemTextLines(i)}${i.secret ? `\n   ${i.secret}` : ''}\n   ${stepsText(i.action)}`;
  };
  // Under a heading per section, numbered across sections; idle turns go under what looks wrong, after its items.
  const shown = bySection([...items, ...idle].map((i) => ({ ...i, section: i.section ?? attentionSection(i.kind) })));
  const out: string[] = [];
  if (!shown.length) out.push('Nothing needs your attention.');
  let n = 0;
  for (const sec of ATTENTION_SECTIONS) {
    const these = shown.filter((i) => i.section === sec.key);
    if (!these.length) continue;
    if (out.length) out.push('');
    out.push(`${sec.heading} (${these.length})`);
    for (const i of these) out.push(fmt(i, `${++n}.`));
    if (these.some((i) => i.kind === 'idle')) out.push(`   Idle turns: no new round or signal for more than ${idleAfterMinutes(c.db)} min (callboard config set idle-after <minutes> changes it).`);
  }
  // Sessions waiting on work they started need nothing from you yet: a delegated task's count with the
  // delegate's items, and the rest are one line; status lists each.
  const mine = waiting.filter((w) => !w.delegates.length);
  if (mine.length) out.push('', `${plural(mine.length, 'session')} ${mine.length === 1 ? 'waits' : 'wait'} on ${mine.length === 1 ? 'its' : 'their'} own work: see callboard status`);
  const summary = delegatedSummary(listed, waiting);
  if (summary) out.push(`\n${summary}: see callboard delegated`);
  return out.join('\n');
}

/** What the waiting section means, and the settings behind it. */
export function waitingHelp(db: DB): string {
  return `Waiting: idle on its turn, but the work it started still makes progress, so it needs nothing from you yet. It is listed as an idle turn once that work ends and the session does not go on, once the work makes no progress for ${idleAfterMinutes(db)} min (idle-after), or once it has waited ${waitingAfterMinutes(db)} min (callboard config set waiting-after <minutes> changes it).`;
}

/** A delegate's latest status on an item, with its age. */
function statusOf(d: Delegated): string {
  const until = d.until ? `, good until ${clock(d.until)}` : '';
  return d.note ? `${d.agent}: "${d.note}" (${ago(d.noteAt)})${until}` : `${d.agent} has posted no status yet`;
}

/**
 * What to pass callboard delegated take for an item: its task when that
 * names only this item, otherwise the item's key.
 */
export function takeRef(i: AttentionItem, held: AttentionItem[]): string {
  return i.task !== '-' && held.filter((x) => x.task === i.task).length === 1 ? i.task : i.key;
}

/** callboard delegated: every item a delegate holds, grouped by delegate, with its status and when it comes back to you. */
export function delegatedText(c: Ctx, listed: AttentionItem[], waiting: WaitingTurn[] = []): string {
  const held = listed.filter(isHeld);
  const limit = staleAfterMinutes(c.db);
  const watched = (agent: string) => waiting.filter((w) => w.delegates.includes(agent));
  const agents = [...new Set([...held.map((i) => i.delegated!.agent), ...waiting.flatMap((w) => w.delegates)])].sort();
  if (!agents.length) return `Nothing is delegated right now. callboard delegate list shows what you have delegated, and to whom.`;
  const out: string[] = [];
  for (const agent of agents) {
    const group = held.filter((i) => i.delegated!.agent === agent);
    if (out.length) out.push('');
    const waits = watched(agent).length;
    out.push(`Delegated to ${agent} (${plural(group.length, 'item')}${waits ? `; ${plural(waits, 'session')} waiting on work ${waits === 1 ? 'it' : 'they'} started` : ''}):`);
    for (const i of group) {
      const d = i.delegated!;
      out.push(`- [${i.kind}] ${i.initiative} · ${itemHead(i)}${i.at ? ` · ${ago(i.at)}` : ''}`);
      out.push(`   ${statusOf(d)}`);
      out.push(d.waits ? `   waits on ${d.waits}, so it stays with ${agent} without a status`
        : `   comes back to you in ${d.leftMin} min unless ${agent} posts a status${d.near ? ' (soon)' : ''}`);
      out.push(itemTextLines(i));
      out.push(`   ${agent} would run: ${d.command}`);
      out.push(`   → to take it back: callboard delegated take ${takeRef(i, held)}`);
    }
    // The delegated tasks' sessions that wait on work they started: nothing to do, but what the delegate follows.
    for (const w of watched(agent)) out.push(`- [waiting] ${w.initiative} · ${w.task}${w.name ? ` ${w.name}` : ''} · ${w.who}, idle on its turn since ${clock(w.since)}\n   ${w.text}`);
  }
  if (held.length) out.push('', `An item comes back to you after ${limit} min with no status from its delegate (callboard config set delegate-stale <minutes>), unless it waits on something else, such as a resume or your merge.`);
  if (waiting.some((w) => w.delegates.length)) out.push('', waitingHelp(c.db));
  return out.join('\n');
}

export function launchRows(db: DB, participantId: string): LaunchRow[] {
  return all<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? ORDER BY id', participantId);
}
