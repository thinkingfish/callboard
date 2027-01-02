// The design note's invariants 1, 2, 3, and 6 (.callboard-worktrees/briefs/
// simulation-design.md), and the advisor's memory and pool, checked after
// every scheduler event. Each is a
// function over the database and the simulated world's own record of what
// happened, and returns the violations it finds, worded for the failure
// message.
//
// What Callboard could know matters: it learns of a typed prompt only from
// the harness's hook, so invariant 1 counts a typed prompt only once its hook
// reached the spool before the pass (or command) that delivered. A lost hook
// is a hold Callboard cannot keep, and no violation.
import { resolve } from 'node:path';
import { draftText } from '../../src/core/ghwrites.ts';
import { eventState, hasStarted, holdingQuestions, taskSnapshot } from '../../src/engine.ts';
import { type CarryKind, predict, predictionKey, type SubmissionRef } from '../../src/core/predict.ts';
import { all, one, q, type HandoffRow } from '../../src/store.ts';
import { spoolDir } from '../../src/paths.ts';
import { roundCapFor } from '../../src/prefs.ts';
import { readSpool } from '../../src/spool.ts';
import { execFileSync } from '../../src/spawn.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SIM_ENTRY, type Actor } from './harness.ts';
import { unsignalledStop } from '../../src/speakers.ts';
import { memoryMakerIds } from '../../src/advisor.ts';
import { prefsFor } from '../../src/prefs.ts';
import { valueOf } from '../../src/core/prefs.ts';
import type { World } from './scheduler.ts';
import { gitIn } from './world.ts';
import { cadenceOf, runState, runsOf, type ScheduleRow } from '../../src/schedule.ts';
import { dueAtOrBefore } from '../../src/core/schedule.ts';

/** One time Callboard typed into a session. */
export interface Delivery {
  seq: number;
  ref: string;
  launchId: number;
  participant: string;
  text: string;
  handoff: number | null;
  /** Callboard last read the spool at this point before typing: the start of the pass or the command. */
  knownSeq: number;
  /** What the input box held when the paste landed. */
  inputBefore: string;
  accepted: boolean;
  /** An /exit from the developer's own close of a closed task, into a session an earlier close had typed one into. */
  closedAgain?: true;
  /** Violations of invariants 2 and 3 found against the database at the moment of the delivery. */
  problems: { inv: InvariantName; text: string }[];
}

/** A prompt the developer typed and submitted into a session. */
export interface Typed {
  id: number;
  seq: number;
  ref: string;
  launchId: number;
  participant: string;
  /** When the hook reporting it reached the spool; null while it has not. */
  spooledSeq: number | null;
}

export type InvariantName = 'typed-hold' | 'at-most-once' | 'right-recipient' | 'prediction-history' | 'stopped-item' | 'own-turn' | 'memory' | 'pool' | 'briefing' | 'advice' | 'publish' | 'schedule' | 'close' | 'simulator'
  | 'silent-session' | 'one-session' | 'one-arrival' | 'perhaps-typed' | 'silent-pass' | 'one-pr' | 'recorded' | 'github-wait' | 'outage' | 'progress';

export const INVARIANTS: Record<InvariantName, string> = {
  'typed-hold': 'Invariant 1, typed hold: no delivery reaches a session the developer typed into, until a release',
  'at-most-once': 'Invariant 2, at most once: no handoff\'s text is delivered twice to one session, and a delivery is never re-sent to the session that confirmed it (a relaunch may get what the session it replaces took in and never finished)',
  'right-recipient': 'Invariant 3, the right recipient: every delivery goes to the participant the prediction named, under the profile its workspace is bound to',
  'prediction-history': 'Invariant 6, prediction agrees with history: the prediction is the pure function of the thread and the events, whatever order the watcher saw them in',
  'own-turn': 'A session\'s own turns: the state Callboard reads from a Codex session\'s hooks never comes from the turn end of a subagent it spawned, which Codex reports with the subagent\'s thread',
  'stopped-item': 'Stopped without a signal: attention never lists a session as [stopped] when the developer typed into it after Callboard last prompted it, once Callboard has read the hook that reports the typing (the developer is there)',
  memory: "The advisor's memory: only the workspace's memory-maker changes it, each change citing the proposals behind it; proposals are settled in order, each once, applied or declined; and a note that rests on the developer's own words changes only by a proposal of theirs",
  pool: "The advisor's pool: no more live sessions in a workspace's slots than advisor.max-sessions, and a session on standby holds no case",
  briefing: 'One briefing for a PR: once the developer approved the PR\'s text, no briefing on the task is queued by itself, only one the developer asks for',
  advice: "The advisor's points: a task gets at most two reads by themselves, and its author the points at most once; no question waits for one read past 15 minutes; and no point counts as fixed until a question carried what the author said fixes it, the commit, the new text, or both",
  publish: "What Callboard publishes: nothing reaches origin or GitHub before the developer approved a PR body, but for a converged commit and a draft PR with a placeholder text where the workspace turned drafts at convergence on; origin's branch only moves forward (never a forced push); each commit on it is one whose convergence the review history accepted (not one still waiting for a catch-up); and a commit holding a name marked private never reaches a public origin",
  schedule: "A schedule's runs: at most one run of a schedule has an open task (no pile-ups); a run is queued or skipped only at one of the schedule's due times, after it counts from, each once, in order; and each run's window starts where the last run that succeeded before it ended, or at the schedule's start, and ends at its due time, so windows never skip or overlap",
  close: 'Invariant 5, a close is safe: it loses no work, leaves no session running that attention does not list, happens only for a cause, and a reopen starts clean (the rules are in test/sim/closing.ts)',
  'silent-session': 'Silence 1, a silent session is not an ended one: while a session runs, whichever server or place tmux answers from, Callboard records neither its launch as failed nor its participant as gone',
  'one-session': 'Silence 2, one session for a role: no participant has two sessions running at once',
  'one-arrival': "Silence 3, one arrival: no handoff reaches a session twice unless the developer sent it again, and the watcher's /exit reaches it once, however late tmux does what it was asked",
  'perhaps-typed': 'Silence 4, perhaps typed is not "not typed": a handoff tmux was asked to paste, and did not answer for to the Enter, is held as uncertain',
  'silent-pass': 'Silence 5, silence stops the pass, and is said: after a command tmux did not answer, the pass types nothing more; attention lists [tmux] after it, and no longer after a pass tmux answered throughout',
  'one-pr': "Silence 6, one PR: Callboard asks GitHub for no second PR while the one it opened is open",
  recorded: 'Silence 7, what is recorded happened: a publish is recorded as done only if GitHub did it, a PR is in a state GitHub had since the read of it began, and a read that failed changes none of it',
  'github-wait': "Silence 8, GitHub's silence holds up nobody: one pass waits at most 3 seconds for GitHub in all",
  outage: 'Silence 9, an outage ends by itself: once GitHub answers again, it comes to hold what the developer approved, with no help from them, and [github] goes',
  progress: 'Progress, a task that stops says so: once every fault has cleared and every limit has passed, whatever an open task waits for is before somebody who can act on it (the four parts are in test/sim/progress.ts)',
  simulator: 'The run itself failed: an event threw instead of happening as modeled (a fault in the simulator, or in git or the bridge it drives)',
};

export interface Violation {
  inv: InvariantName;
  text: string;
}

const REVIEW_KINDS = new Set(['first-review', 're-review', 'findings', 'catch-up', 'docs-return', 'implement']);
const FOLLOW_UPS = new Set(['journal', 'pr-body', 'push', 'private', 'rebase', 'checks', 'pr-merged']);

/**
 * Invariants 2 and 3 at the moment Callboard types a handoff into a session:
 * the database then says which handoff it is, who it is for, and what was
 * predicted, before anything later changes it.
 */
export function checkAtDelivery(w: World, d: Delivery, actor: Actor): void {
  if (d.handoff === null) return;
  const nonce = `[callboard handoff H${d.handoff}]`;
  const h = one<HandoffRow>(w.db, 'SELECT * FROM handoffs WHERE id = ?', d.handoff);
  if (!h) {
    d.problems.push({ inv: 'right-recipient', text: `${d.ref} was sent ${nonce}, which Callboard has no record of` });
    return;
  }
  // Invariant 2: a second delivery to the same session needs the developer's resend since the last, and no confirmation
  // before it. A new session may get what the one it replaces took in and never finished.
  const earlier = w.deliveries.filter((x) => x.handoff === d.handoff && x.accepted && x.seq < d.seq && x.launchId === d.launchId);
  if (earlier.length) {
    const last = earlier[earlier.length - 1]!;
    if (!w.resends.some((r) => r.h === d.handoff && r.seq > last.seq)) {
      d.problems.push({ inv: 'at-most-once', text: `H${d.handoff} (${h.kind}) delivered again to ${d.ref} with no resend from the developer since its delivery at event seq ${last.seq}` });
    }
    const confirmed = all<{ payload: string; event: string }>(w.db,
      "SELECT payload, event FROM hook_events WHERE participant_id = ? AND launch_id = ? AND event != 'delivered'", h.to_participant, d.launchId)
      .some((e) => ((JSON.parse(e.payload) as { nonces?: string[] }).nonces ?? []).includes(nonce));
    if (confirmed) d.problems.push({ inv: 'at-most-once', text: `H${d.handoff} re-sent to ${d.ref} after the harness had confirmed it (a hook carrying ${nonce} was recorded)` });
  }
  // Invariant 3: the participant, its confirmed session, its harness, and its workspace's profile.
  const p = q.participant(w.db, h.to_participant);
  if (!p) {
    d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} is for ${h.to_participant}, which Callboard has no record of` });
    return;
  }
  if (actor.caller.participant !== p.id) d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} for ${p.id} was typed into ${d.ref}, the session of ${actor.caller.participant}` });
  const launch = q.latestLaunch(w.db, p.id);
  if (!launch || launch.adapter_ref !== d.ref || launch.id !== actor.launchId || launch.status !== 'confirmed') {
    d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} was typed into ${d.ref} (launch L${actor.launchId}), not ${p.id}'s confirmed latest launch (${launch ? `L${launch.id} ${launch.status} at ${launch.adapter_ref}` : 'none'})` });
  }
  if (actor.kind !== p.harness) d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} for a ${p.harness} participant reached a ${actor.kind} session` });
  const bound = one<Record<string, string | null>>(w.db,
    'SELECT c.* FROM clients c JOIN initiatives i ON i.client = c.name JOIN tasks t ON t.initiative_id = i.id WHERE t.id = ?', h.task_id);
  const want = bound?.[`${p.harness}_profile`];
  if (!want || resolve(want) !== resolve(actor.profile)) {
    d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} reached a session under profile ${actor.profile}, but the workspace is bound to ${want ?? 'nothing'} for ${p.harness}` });
  }
  if (REVIEW_KINDS.has(h.kind)) {
    const pred = one<{ next: string; agent: string | null; profile: string | null }>(w.db,
      'SELECT next, agent, profile FROM predictions WHERE task_id = ? ORDER BY id DESC LIMIT 1', h.task_id);
    if (!pred || pred.next !== p.role || pred.agent !== p.agent_name || pred.profile !== p.profile) {
      d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} (${h.kind}) went to ${p.agent_name} (${p.role}), but the prediction in force names ${pred ? `${pred.agent ?? '-'} (${pred.next}, profile ${pred.profile ?? '-'})` : 'nobody'}` });
    }
  } else if (h.kind === 'answer') {
    const qid = /^answer:Q(\d+)$/.exec(h.trigger_key)?.[1];
    const raised = qid ? one<{ raised_by: string | null }>(w.db, 'SELECT raised_by FROM questions WHERE id = ?', Number(qid))?.raised_by : null;
    if (raised !== p.id) d.problems.push({ inv: 'right-recipient', text: `H${d.handoff} answers Q${qid ?? '?'}, raised by ${raised ?? 'nobody known'}, but went to ${p.id}` });
  } else if (FOLLOW_UPS.has(h.kind) && p.role !== 'author') {
    d.problems.push({ inv: 'right-recipient', text: `H${d.handoff}, a ${h.kind} follow-up, went to ${p.id}, not the author` });
  }
}

/** Every violation in the world's record so far; each delivery is judged once. */
export function checkInvariants(w: World, checkPrediction: boolean): Violation[] {
  const out: Violation[] = [];
  // First: where an older rule sees the same fault, the one about the silence says why.
  if (w.silence) out.push(...w.silence.check());
  for (const d of w.deliveries.slice(w.judged)) {
    for (const p of d.problems) out.push(p);
    out.push(...typedHold(w, d));
  }
  w.judged = w.deliveries.length;
  if (checkPrediction) out.push(...predictionHistory(w));
  out.push(...stoppedItem(w));
  out.push(...w.progress.check());
  out.push(...ownTurn(w));
  out.push(...memoryRules(w));
  out.push(...poolRules(w));
  out.push(...briefingRules(w));
  out.push(...adviceRules(w));
  out.push(...publishRules(w));
  out.push(...scheduleRules(w));
  if (w.closing) out.push(...w.closing.take());
  return out;
}

/** The schedules' runs, over the database as it stands: no pile-ups, due times only, and windows that never skip or overlap. */
function scheduleRules(w: World): Violation[] {
  const out: Violation[] = [];
  for (const s of all<ScheduleRow>(w.db, 'SELECT * FROM schedules ORDER BY id')) {
    const runs = runsOf(w.db, s.id);
    const open = runs.filter((r) => r.task_id && !q.task(w.db, r.task_id)?.closed_at);
    if (open.length > 1) out.push({ inv: 'schedule', text: `${s.name} has ${open.length} runs with open tasks at once: ${open.map((r) => r.task_id).join(', ')}` });
    let prev = -Infinity;
    for (const r of runs) {
      const due = Date.parse(r.due_at);
      if (dueAtOrBefore(cadenceOf(s), due) !== due) out.push({ inv: 'schedule', text: `${s.name}'s run R${r.id} is due ${r.due_at}, which is not one of its due times` });
      if (due <= prev) out.push({ inv: 'schedule', text: `${s.name}'s run R${r.id} is due ${r.due_at}, not after the run before it` });
      if (r.until !== r.due_at) out.push({ inv: 'schedule', text: `${s.name}'s run R${r.id} covers up to ${r.until}, not its due time ${r.due_at}` });
      // A skip's window is moot (no task ran it), and the run it waited on may still have succeeded since.
      if (!r.task_id) {
        prev = due;
        continue;
      }
      const before = runs.filter((x) => Date.parse(x.due_at) < due && x.task_id && runState(w.db, x) === 'succeeded').at(-1);
      const since = before ? before.until : s.since;
      if (r.since !== since) out.push({ inv: 'schedule', text: `${s.name}'s run R${r.id} covers from ${r.since}, but the window should start at ${since} (${before ? `where R${before.id} ended` : 'the schedule\'s start'})` });
      prev = due;
    }
  }
  return out;
}

/**
 * Per run: origin's head of the task's branch when last checked, how many gh
 * calls were read, and every commit whose convergence the history accepted
 * (predict() over the signals as they happened, in predictionHistory): a
 * converged round still waiting for a catch-up review is not one.
 */
interface PublishSeen { head: string | null; calls: number; accepted: Set<string> }
const published = new WeakMap<World, PublishSeen>();
function publishSeen(w: World): PublishSeen {
  let seen = published.get(w);
  if (!seen) published.set(w, (seen = { head: null, calls: 0, accepted: new Set() }));
  return seen;
}

/** Why a commit is not the one a journal's close may be, or null: its parent and its whole text follow from what the world's author writes. */
function wrongCarry(w: World, commit: string, from: string | null): string | null {
  const git = (...a: string[]) => execFileSync('git', a, { cwd: w.paths.repo, encoding: 'utf8' });
  if (git('rev-list', '--parents', '-n1', commit).trim() !== `${commit} ${from}`) return `${commit.slice(0, 10)} is not the one commit after ${from?.slice(0, 10)}`;
  const files = git('diff', '--name-only', from!, commit).trim();
  if (files !== SIM_ENTRY) return `it changes ${files}`;
  const pr = one<{ number: number }>(w.db, 'SELECT number FROM prs WHERE task_id = ?', w.taskId)?.number;
  const text = git('show', `${from}:${SIM_ENTRY}`).replace('status: open', 'status: shipped').replace('prs: []', `prs: [${pr}]`);
  return git('show', `${commit}:${SIM_ENTRY}`) === text ? null : 'it changes more of the entry than its status and prs';
}

/** The one thing gh may write before an approval, with drafts at convergence on: a draft whose text says nothing of the task. */
const PLACEHOLDER = draftText('feat/demo');
const DRAFT_CALL = `pr create --repo acme/demo --base main --head feat/demo --title ${PLACEHOLDER.title} --body ${PLACEHOLDER.body} --draft`;

/** Publishing: after the developer's approval only (a draft at convergence apart), never forced, and only commits whose convergence was accepted. */
function publishRules(w: World): Violation[] {
  const out: Violation[] = [];
  const seen = publishSeen(w);
  const approved = () => one(w.db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND approved_doc IS NOT NULL", w.taskId) !== undefined;
  // The scripted gh logs every call; a PR is opened, edited, or marked ready only once a body is approved.
  const calls = readFileSync(join(w.paths.ghDir, 'calls.log'), 'utf8').split('\n').filter(Boolean);
  for (const c of calls.slice(seen.calls)) {
    if (w.cfg.drafts && c === DRAFT_CALL) continue;
    if (/^pr (create|edit|ready)\b/.test(c) && !approved()) out.push({ inv: 'publish', text: `gh ${c.split(' --body-file')[0]} ran before the developer approved a PR body` });
  }
  seen.calls = calls.length;
  // A push writes a loose ref in the bare origin; nothing there packs it.
  const origin = join(w.paths.dir, 'origin.git');
  const ref = join(origin, 'refs', 'heads', 'feat', 'demo');
  const head = existsSync(ref) ? readFileSync(ref, 'utf8').trim() : null;
  if (head === seen.head) return out;
  if (head === null) {
    out.push({ inv: 'publish', text: `feat/demo was deleted from origin; it was at ${seen.head!.slice(0, 10)}` });
  } else {
    if (!approved() && !w.cfg.drafts) out.push({ inv: 'publish', text: `${head.slice(0, 10)} reached origin's feat/demo before the developer approved a PR body` });
    if (seen.head) {
      try {
        execFileSync('git', ['merge-base', '--is-ancestor', seen.head, head], { cwd: origin, stdio: 'ignore' });
      } catch {
        out.push({ inv: 'publish', text: `origin's feat/demo moved from ${seen.head.slice(0, 10)} to ${head.slice(0, 10)}, which does not descend from it: a forced push` });
      }
    }
    // A public origin never gets a commit holding a name marked private: in any commit's diff, message, or author, not only the head's files.
    const name = w.privateName;
    if (name && readFileSync(join(w.paths.ghDir, 'visibility'), 'utf8').trim() === 'PUBLIC') {
      // The commit the branch started from: main may have moved since, and origin does not have it then.
      const base = execFileSync('git', ['rev-list', '--max-parents=0', 'main'], { cwd: w.paths.repo, encoding: 'utf8' }).trim();
      const published = execFileSync('git', ['log', '-p', '--format=%an %ae%n%B', head, `^${base}`], { cwd: origin, encoding: 'utf8' });
      if (published.toLowerCase().includes(name.toLowerCase())) {
        // Whether the name is in the branch's own commits, or only in ones the local main holds and origin did not.
        // A line one of them removes, or a hunk's heading repeats, was in a commit before it.
        const own = execFileSync('git', ['log', '-p', '-U0', '--format=%an %ae%n%B', head, '^refs/heads/main'], { cwd: w.paths.repo, encoding: 'utf8' }).replace(/^(-|@@).*$/gm, '');
        const where = own.toLowerCase().includes(name.toLowerCase()) ? 'whose commits hold a name marked private' : 'which brings commits of the local main that origin did not have, and they hold a name marked private';
        out.push({ inv: 'publish', text: `origin's feat/demo is at ${head.slice(0, 10)}, ${where}, and origin is public` });
      }
    }
    // A clock jump skips the prediction check: bring the accepted commits up to date before judging.
    if (!seen.accepted.has(head)) predictionHistory(w);
    if (!seen.accepted.has(head)) {
      out.push({ inv: 'publish', text: `origin's feat/demo is at ${head.slice(0, 10)}, whose convergence the review history never accepted (no converged round there, or one still waiting for a catch-up review)` });
    }
  }
  seen.head = head;
  return out;
}

/** The memory: the memory-maker alone writes it, from proposals settled in order, and the developer's word wins. */
function memoryRules(w: World): Violation[] {
  const out: Violation[] = [];
  const maker = memoryMakerIds('acme').participant;
  const changes = all<{ id: number; note_id: number; action: string; launch_id: number | null }>(w.db, "SELECT id, note_id, action, launch_id FROM advisor_memory_log WHERE client = 'acme' ORDER BY id");
  const cited = (change: number) => all<{ id: number; source: string; status: string }>(w.db,
    'SELECT p.id, p.source, p.status FROM advisor_change_proposals c JOIN advisor_proposals p ON p.id = c.proposal_id WHERE c.change_id = ? ORDER BY p.id', change);
  // A note once written in the developer's words stays theirs: only a change citing a proposal of theirs may touch it after.
  // The notes seeded in their words start the set, and the changes join theirs in the order made. Not the notes' source as it
  // reads now: a note of an advisor's that a proposal of the developer's later rewrote reads as theirs, and the advisor's
  // changes made to it before that are not against their words (seed 148).
  const developers = new Set(w.developerNotes);
  for (const c of changes) {
    const by = c.launch_id === null ? undefined : one<{ participant_id: string }>(w.db, 'SELECT participant_id FROM launches WHERE id = ?', c.launch_id)?.participant_id;
    if (by !== maker) out.push({ inv: 'memory', text: `change ${c.id} (N${c.note_id} ${c.action}) was written by ${by ?? 'no launch'}, not the memory-maker ${maker}` });
    const ps = cited(c.id);
    if (!ps.length) out.push({ inv: 'memory', text: `change ${c.id} (N${c.note_id} ${c.action}) cites no proposal` });
    for (const p of ps) if (p.status !== 'applied') out.push({ inv: 'memory', text: `change ${c.id} cites P${p.id}, which is ${p.status}` });
    const theirs = ps.some((p) => p.source === 'developer');
    if (developers.has(c.note_id) && !theirs) out.push({ inv: 'memory', text: `change ${c.id} (N${c.note_id} ${c.action}) touched a note in the developer's own words citing only advisors' inferences (${ps.map((p) => `P${p.id}`).join(', ')})` });
    if (theirs && c.action !== 'remove') developers.add(c.note_id);
  }
  const ps = all<{ id: number; status: string; n: number }>(w.db,
    "SELECT p.id, p.status, (SELECT COUNT(*) FROM advisor_change_proposals c WHERE c.proposal_id = p.id) AS n FROM advisor_proposals p WHERE p.client = 'acme' ORDER BY p.id");
  const firstWaiting = ps.find((p) => p.status === 'waiting')?.id ?? Infinity;
  for (const p of ps) {
    if (p.status !== 'waiting' && p.id > firstWaiting) out.push({ inv: 'memory', text: `P${p.id} is ${p.status} while the earlier P${firstWaiting} waits: proposals are settled in order` });
    if (p.status === 'applied' && !p.n) out.push({ inv: 'memory', text: `P${p.id} is applied, but no change cites it` });
    if (p.status !== 'applied' && p.n) out.push({ inv: 'memory', text: `P${p.id} is ${p.status}, but ${p.n} change(s) cite it` });
  }
  return out;
}

/** One briefing for a PR: none queued by itself after the developer approved its text. */
function briefingRules(w: World): Violation[] {
  return all<{ id: number; task_id: string; created_at: string; qid: number }>(w.db, `SELECT b.id, b.task_id, b.created_at, x.id AS qid FROM briefings b
    JOIN questions x ON x.task_id = b.task_id AND x.kind = 'pr-body' AND x.approved_doc IS NOT NULL AND x.answered_at < b.created_at
    WHERE b.asked_by IS NULL GROUP BY b.id`).map((b) => ({
    inv: 'briefing' as const, text: `B${b.id} on ${b.task_id} was queued at ${b.created_at}, after Q${b.qid} approved the PR's text, and nobody asked for it`,
  }));
}

/** How long one read of the advisor's holds a question at most, as the journal's plan says: not read from src/, which it judges. */
const READ_LIMIT_MS = 15 * 60_000;

/** The advisor's reads and points, from the rows alone. */
function adviceRules(w: World): Violation[] {
  const out: Violation[] = [];
  const n = (sql: string) => one<{ n: number }>(w.db, sql, w.taskId)!.n;
  const reads = n("SELECT COUNT(*) AS n FROM briefings WHERE task_id = ? AND status = 'written' AND asked_by IS NULL");
  const second = n("SELECT COUNT(*) AS n FROM advisor_checks WHERE task_id = ? AND purpose = 'look' AND second = 1 AND status IN ('clean', 'findings')");
  if (reads > 1 || second > 1) out.push({ inv: 'advice', text: `the advisor read ${w.taskId} by itself ${reads} time(s), and the fixes ${second} time(s)` });
  const sent = n('SELECT COUNT(DISTINCT question_id) AS n FROM advisor_points WHERE task_id = ?');
  if (sent > 1) out.push({ inv: 'advice', text: `the author of ${w.taskId} was sent points ${sent} times` });
  for (const x of all<{ id: number; advice: string; advice_from: string }>(w.db, "SELECT id, advice, advice_from FROM questions WHERE task_id = ? AND status = 'waiting' AND advice IN ('advisor', 'check')", w.taskId)) {
    if (w.passedAt - Date.parse(x.advice_from) > READ_LIMIT_MS) out.push({ inv: 'advice', text: `Q${x.id} still waits (${x.advice}) after a pass at ${new Date(w.passedAt).toISOString()}, since ${x.advice_from}` });
  }
  const text = (id: number) => one<{ text: string }>(w.db, "SELECT text FROM documents WHERE question_id = ? AND by = 'agent' ORDER BY version DESC LIMIT 1", id)?.text;
  for (const p of all<{ id: number; name: string; question_id: number; fix_commit: string | null; fix_text: number; kept: number | null }>(w.db, 'SELECT * FROM advisor_points WHERE task_id = ? AND fixed_at IS NOT NULL', w.taskId)) {
    // By what is claimed, not by the point alone: a claim that changes is judged again.
    const claim = `${p.id} ${p.kept} ${p.fix_commit} ${p.fix_text}`;
    if (w.fixesJudged.has(claim)) continue;
    const carried = all<{ id: number; commit_sha: string | null }>(w.db, "SELECT id, commit_sha FROM questions WHERE task_id = ? AND kind = 'pr-body' ORDER BY id", w.taskId).some((x) =>
      (!p.fix_commit || (!!x.commit_sha && w.progress.holds(p.fix_commit, x.commit_sha, (a, b) => contains(w, a, b)))) && (!p.fix_text || (x.id > p.question_id && text(x.id) !== text(p.question_id))));
    if (p.kept !== 0 || !carried) out.push({ inv: 'advice', text: `${p.name} counts as fixed (${p.fix_commit?.slice(0, 10) ?? 'no commit'}${p.fix_text ? ', text' : ''}), and no question carried that` });
    else w.fixesJudged.add(claim);
  }
  // The comment offered beside a text that goes back to the wording a point was made on has that point.
  for (const x of all<{ id: number; offer_text: string; point: string; question_id: number; name: string }>(w.db, `SELECT x.id, x.offer_text, p.text AS point, p.question_id, p.name FROM questions x JOIN advisor_points p ON p.task_id = x.task_id
    WHERE x.task_id = ? AND x.status = 'open' AND x.offer_text IS NOT NULL AND p.name LIKE 'B' || x.offer_briefing || '.%' AND p.fix_text = 1 AND p.text IS NOT NULL`, w.taskId)) {
    if (text(x.id) === text(x.question_id) && !x.offer_text.includes(x.point.split('\n')[0]!)) out.push({ inv: 'advice', text: `${x.name} is left out of the comment beside Q${x.id}, whose text is the one it was made on` });
  }
  return out;
}

export function contains(w: World, commit: string, head: string): boolean {
  try {
    gitIn(w.paths.repo, ['merge-base', '--is-ancestor', commit, head]);
    return true;
  } catch {
    return false;
  }
}

/** The pool: within advisor.max-sessions, and standby holds no case. */
function poolRules(w: World): Violation[] {
  const out: Violation[] = [];
  const max = Number(valueOf(prefsFor(w.db, { client: 'acme' }), 'advisor.max-sessions') ?? 3);
  const live = all<{ participant_id: string }>(w.db, `SELECT l.participant_id FROM launches l JOIN participants p ON p.id = l.participant_id
    WHERE p.task_id LIKE 'advisor-acme%' AND p.id != ? AND l.status IN ('requested', 'started', 'confirmed')
    AND l.id = (SELECT MAX(id) FROM launches WHERE participant_id = l.participant_id)`, memoryMakerIds('acme').participant);
  if (live.length > max) out.push({ inv: 'pool', text: `${live.length} advisor sessions are live (${live.map((l) => l.participant_id).join(', ')}), more than advisor.max-sessions ${max}` });
  for (const s of all<{ participant: string; task_id: string | null; case_dir: string | null; checkout: string | null }>(w.db, "SELECT participant, task_id, case_dir, checkout FROM advisor_sessions WHERE item = 'standby'")) {
    if (s.task_id || s.case_dir || s.checkout) out.push({ inv: 'pool', text: `${s.participant} is on standby but holds a case (${s.task_id ?? '-'}, ${s.case_dir ?? '-'}, ${s.checkout ?? '-'})` });
  }
  return out;
}

/**
 * A session's turns are its own thread's: the state Callboard reads from a
 * Codex session's hooks never comes from the turn end of a subagent it
 * spawned, which Codex reports with the subagent's thread.
 */
function ownTurn(w: World): Violation[] {
  const out: Violation[] = [];
  if (!w.subagentThreads.size) return out;
  for (const p of q.participantsOf(w.db, w.taskId)) {
    if (p.harness !== 'codex') continue;
    const launch = q.latestLaunch(w.db, p.id);
    const ev = eventState(w.db, p);
    if (!launch || ev.state !== 'idle' || !ev.at) continue;
    const rows = all<{ session_id: string | null }>(w.db, "SELECT session_id FROM hook_events WHERE launch_id = ? AND event = 'agent-turn-complete' AND at = ?", launch.id, ev.at);
    if (rows.length && rows.every((r) => r.session_id !== null && w.subagentThreads.has(r.session_id))) {
      out.push({ inv: 'own-turn', text: `${p.agent_name} is taken as idle at ${ev.at} from the turn end of a subagent it spawned (thread ${rows[0]!.session_id}), not its own` });
    }
  }
  return out;
}

/**
 * The [stopped] item's exception for the developer, against the world's own
 * record of who typed: no session is judged stopped without a signal when a
 * prompt the developer typed came after Callboard's last handoff to it (or
 * its briefing) and its hook reached the spool before Callboard last read it.
 * The delay before attention lists it is left out: this is whether it would.
 */
function stoppedItem(w: World): Violation[] {
  const out: Violation[] = [];
  const noProcs = () => ({ pane: () => null, table: null });
  for (const p of q.participantsOf(w.db, w.taskId)) {
    const stop = unsignalledStop(w.silence?.look ?? w.ctx, p, noProcs);
    if (!stop) continue;
    w.count('stopped-judged');
    const launch = q.latestLaunch(w.db, p.id);
    if (!launch?.adapter_ref) continue;
    const ref = launch.adapter_ref;
    const lastPrompt = w.deliveries.filter((d) => d.ref === ref && d.accepted && d.handoff !== null).at(-1)?.seq ?? -1;
    const t = w.typed.find((x) => x.ref === ref && x.launchId === launch.id && x.seq > lastPrompt && x.spooledSeq !== null && x.spooledSeq < w.known());
    if (t) {
      out.push({ inv: 'stopped-item', text: `${p.agent_name} is judged stopped without a signal after ${stop.last.spool} (at ${stop.last.at}), but the developer typed into ${ref} at event seq ${t.seq}, after Callboard's last prompt to it (seq ${lastPrompt}), and its hook reached the spool at seq ${t.spooledSeq}, before Callboard last read it (seq ${w.known()})` });
    }
  }
  return out;
}

/** Invariant 1, for one delivery. */
export function typedHold(w: World, d: Delivery): Violation[] {
  const out: Violation[] = [];
  if (d.inputBefore.trim()) {
    out.push({ inv: 'typed-hold', text: `Callboard pasted into ${d.ref} while its input box held unsent text ("${d.inputBefore.slice(0, 40)}")` });
  }
  // Once a close typed /exit into a session, typing there holds nothing: Callboard types no more, unless the developer closes the task again.
  if (d.closedAgain) return out;
  for (const t of w.typed) {
    if (t.ref !== d.ref || t.seq > d.seq || t.spooledSeq === null || t.spooledSeq >= d.knownSeq) continue;
    const released = w.releases.some((r) => r.participant === t.participant && r.seq > t.seq && r.seq < d.seq);
    if (!released) {
      out.push({ inv: 'typed-hold', text: `${d.handoff !== null ? `H${d.handoff}` : JSON.stringify(d.text.slice(0, 20))} was typed into ${d.ref} at event seq ${d.seq}, but the developer typed into it at seq ${t.seq} (its hook reached the spool at seq ${t.spooledSeq}) and has not released it since` });
    }
  }
  return out;
}

/**
 * Invariant 6. The prediction Callboard makes now, from what it recorded as
 * it ingested signals, against predict() given the same signals as they
 * really happened: each submission with the rounds that were in the thread
 * when the author submitted it, not when Callboard got round to reading it.
 * Only signals Callboard has ingested count, so this compares the order the
 * watcher saw things in, not how far behind it is.
 */
function predictionHistory(w: World): Violation[] {
  const task = q.task(w.db, w.taskId);
  if (!task || task.closed_at) return [];
  // The prediction is a function of these: when none changed, neither did it.
  const key = JSON.stringify([
    w.threadKey(),
    all(w.db, 'SELECT id, rounds_before FROM submissions WHERE task_id = ? ORDER BY id', task.id),
    all(w.db, 'SELECT id, status FROM questions WHERE task_id = ? ORDER BY id', task.id),
    all(w.db, 'SELECT n, verdict FROM verdict_overrides WHERE task_id = ? ORDER BY n', task.id),
    all(w.db, 'SELECT id, status, agent_name, profile FROM participants WHERE task_id = ? ORDER BY id', task.id),
    w.submits.length, roundCapFor(w.db, task).cap,
  ]);
  if (w.predictionChecked === key) return [];
  w.predictionChecked = key;
  const snap = taskSnapshot(w.silence?.look ?? w.ctx, task);
  const rows = all<{ id: number; revision: string; commit_sha: string; rounds_before: number; plan: number; carry: CarryKind | null; carry_round: number | null; carry_from: string | null }>(w.db,
    'SELECT id, revision, commit_sha, rounds_before, plan, carry, carry_round, carry_from FROM submissions WHERE task_id = ? ORDER BY id', task.id);
  const rejected = new Set(all<{ spool_name: string }>(w.db, 'SELECT spool_name FROM rejected_signals').map((r) => r.spool_name));
  const seen = w.submits.filter((s) => !existsSync(join(spoolDir(), s.spool)) && !rejected.has(s.spool));
  if (seen.length !== rows.length) {
    return [{ inv: 'prediction-history', text: `Callboard holds ${rows.length} submission(s) for ${task.id}, but the authors' ${seen.length} ingested submit(s) were accepted` }];
  }
  // A submission Callboard says it checked itself in place of a reviewer: judged here from git alone.
  for (const [i, r] of rows.entries()) {
    const wrong = r.carry ? wrongCarry(w, seen[i]!.commit, r.carry_from) : null;
    if (wrong) return [{ inv: 'publish', text: `S${r.id} kept round ${r.carry_round}'s convergence with no review, but ${wrong}` }];
  }
  const truth: SubmissionRef[] = rows.map((r, i) => ({
    id: r.id, revision: r.revision, commit: seen[i]!.commit, roundsBefore: seen[i]!.roundsBefore, plan: !!r.plan,
    ...(r.carry ? { carry: { kind: r.carry, round: r.carry_round!, from: r.carry_from! } } : {}),
  }));
  const author = snap.parts.find((p) => p.role === 'author');
  const reviewer = snap.parts.find((p) => p.role === 'reviewer');
  const as = (p: typeof author) => (p ? { participantId: p.id, agentName: p.agent_name, profile: p.profile, harness: p.harness } : null);
  const input = {
    rounds: snap.rounds,
    author: as(author),
    reviewer: as(reviewer),
    submission: truth.at(-1) ?? null,
    submissions: truth,
    openQuestions: holdingQuestions(w.db, task.id),
    cap: roundCapFor(w.db, task).cap,
    started: hasStarted(w.db, snap.parts),
  };
  const expected = predict(input);
  // The verdict is the round's own, or the one the developer set for it: snap.rounds carries both.
  // An open question holds the turn, not the review's outcome: a convergence under one is accepted, as the engine publishes it.
  const outcome = expected.next === 'waiting-on-yao' && expected.why === 'question' ? predict({ ...input, openQuestions: [] }) : expected;
  if (outcome.next === 'converged') publishSeen(w).accepted.add(outcome.commit);
  const got = predictionKey(snap.prediction);
  const want = predictionKey(expected);
  if (got === want) return [];
  const diffs = rows.flatMap((r, i) => r.rounds_before === truth[i]!.roundsBefore ? []
    : [`S${r.id} recorded with ${r.rounds_before} round(s) before it, submitted with ${truth[i]!.roundsBefore}, when Callboard read it ${seen[i]!.roundsAtIngest ?? '?'}`]);
  return [{ inv: 'prediction-history', text: `Callboard predicts ${got} (${snap.prediction.reason}), but the history as it happened gives ${want} (${expected.reason})${diffs.length ? `; ${diffs.join('; ')}` : ''}` }];
}

/**
 * A progress check, not one of the four above: a session that finished its
 * turn and is idle at its prompt, with every hook it fired in the spool and
 * none lost, which Callboard still holds to be working. Nothing will be
 * delivered to it again. Returns what shows it, or null.
 */
export function stuckWorking(w: World): string | null {
  for (const p of q.participantsOf(w.db, w.taskId)) {
    if (p.status !== 'running') continue;
    const ev = eventState(w.db, p);
    if (ev.state !== 'working') continue;
    const a = w.actorOf(p.role as 'author' | 'reviewer');
    if (!a || !a.alive || a.busy || a.input || a.queue.length || a.inflight.length || w.lostHooks(a.ref)) continue;
    const launch = q.latestLaunch(w.db, p.id);
    // A hook still in the spool is one Callboard has not read yet.
    if (readSpool().some((e) => e.data['kind'] === 'hook' && Number(e.data['launch']) === launch?.id)) continue;
    const rows = all<{ event: string; at: string; spool_name: string }>(w.db,
      'SELECT event, at, spool_name FROM hook_events WHERE launch_id = ? ORDER BY at, spool_name', launch?.id ?? -1);
    const last = rows.at(-1);
    const turn = [...rows].reverse().find((r) => r.event !== 'delivered');
    return `${p.agent_name} is idle at its prompt with every hook it fired recorded, but Callboard holds it working: `
      + `its last event is ${last?.spool_name ?? 'none'} at ${last?.at ?? '-'}, after the session's own ${turn?.event ?? 'none'} at ${turn?.at ?? '-'}`;
  }
  return null;
}
