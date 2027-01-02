// The simulated developer. It acts only as the developer can: it types into
// sessions (keystrokes, as a person does), and runs callboard commands from
// its own shell, without a session's identity: answer, release, handoff
// resolve, verdict, retry, resume, close. It merges a PR on the scripted GitHub. What
// it knows is what Callboard shows it (attention reads the same database)
// and what it sees on a session's screen.
import { receiptOverdue, typedHold } from '../../src/engine.ts';
import { all, one, q, type HandoffRow, type ParticipantRow } from '../../src/store.ts';
import { parkRefusal, resumeRefusal } from '../../src/park.ts';
import { hasWork, toStart } from './closing.ts';
import { SIM_ENTRY, type Role } from './harness.ts';
import { SIM_SCHEDULE, type World } from './scheduler.ts';
import { gitEnvAt, gitIn } from './world.ts';

export type DevAct =
  | { act: 'type'; who: Role }
  | { act: 'draft'; who: Role }
  | { act: 'clear'; who: Role }
  | { act: 'release'; who: Role }
  | { act: 'answer'; q: number }
  | { act: 'resolve'; h: number }
  | { act: 'verdict'; n: number }
  | { act: 'retry'; who: Role }
  | { act: 'resume' }
  | { act: 'merge' }
  /** With silence (cfg.silence): callboard pr retry, when attention's [publish] asks for it. */
  | { act: 'pr-retry' }
  /**
   * Has the author revise the draft and submit it again (revise), or ask the
   * developer a question (author-asks): only in a run whose configuration
   * offers them (dev.revise): a scenario's, or one withDrafts made.
   */
  | { act: 'revise' }
  | { act: 'author-asks' }
  /** Asks the advisor about an idea of the workspace's, as from the console: a session on standby takes it, or one starts. */
  | { act: 'consult' }
  /** Takes a PR text's question whose author does not answer the advisor's points: callboard briefing skip. */
  | { act: 'skip-advice' }
  /** With cfg.progress: main moves on; the author is to rebase onto it. At rest too: a look at a session attention names. */
  | { act: 'main-moves' }
  | { act: 'rebase' }
  | { act: 'look'; who: Role }
  | { act: 'close' }
  /** With closing and reopening (cfg.closing). */
  | { act: 'abandon' }
  | { act: 'ack' }
  | { act: 'park'; now: boolean }
  | { act: 'reopen' }
  | { act: 'start' }
  /** Merges the branch into the base in the repository, with no PR. */
  | { act: 'by-hand' }
  /** Ends a session a close left running, in its own pane. */
  | { act: 'exit'; who: Role }
  /** With a schedule (cfg.schedule): the developer closes a run's task, or pauses or resumes the schedule. */
  | { act: 'end-run'; task: string }
  | { act: 'pause-schedule' }
  | { act: 'resume-schedule' };

export function describeDev(a: DevAct): string {
  switch (a.act) {
    case 'answer': return `answer Q${a.q}`;
    case 'resolve': return `resolve H${a.h}`;
    case 'verdict': return `verdict round ${a.n}`;
    case 'merge': return 'merge the PR';
    case 'pr-retry': return 'have the publish tried again';
    case 'revise': return 'have the author revise the draft';
    case 'author-asks': return 'have the author ask a question';
    case 'resume': return 'resume the task';
    case 'consult': return 'ask the advisor about idea I1';
    case 'skip-advice': return "take the question without the author's answers to the advisor";
    case 'main-moves': return 'land other work on main';
    case 'rebase': return 'have the author rebase';
    case 'close': return 'close the task';
    case 'abandon': return 'abandon the task';
    case 'ack': return 'acknowledge the convergence';
    case 'park': return `park the task${a.now ? ' at once' : ''}`;
    case 'reopen': return 'reopen the task';
    case 'start': return 'start the task\'s sessions';
    case 'by-hand': return 'merge the branch by hand';
    case 'end-run': return `close ${a.task}, a run of the schedule`;
    case 'pause-schedule': return 'pause the schedule';
    case 'resume-schedule': return 'resume the schedule';
    default: return `${a.act} ${a.who}`;
  }
}

const ROLES: Role[] = ['author', 'reviewer'];

/** What the developer types to have the author revise its draft (revise: it commits and submits) or ask a question (author-asks: callboard ask). */
export const REVISE = 'Revise the draft and submit it again.';
export const AUTHOR_ASKS = 'Ask me whether the retry budget should change.';

/** How many prompts the developer types into sessions in one run, at most. */
export const TYPED_LIMIT = 3;

/** How many questions the developer asks the advisor in one run, at most. */
export const CONSULT_LIMIT = 2;

/** With a journal, the developer merges once the PR's head closes the entry, as the merge steps say. */
function journalClosed(w: World): boolean {
  if (!w.journal) return true;
  try {
    return /^status: shipped$/m.test(gitIn(w.paths.repo, ['show', `refs/remotes/origin/feat/demo:${SIM_ENTRY}`]));
  } catch {
    return false;
  }
}

/** What needs a look at a session, or typing into it: nothing a tmux that does not answer them allows. */
const AT_SESSION = new Set<DevAct['act']>(['type', 'draft', 'clear', 'exit', 'resolve', 'revise', 'author-asks', 'rebase', 'look']);

/** The developer's possible actions now, each with how likely it is to be taken. */
export function devChoices(w: World, essentialOnly: boolean): { w: number; x: DevAct }[] {
  const now = choicesNow(w, essentialOnly);
  const out = w.progress.told(essentialOnly) ? w.progress.asked(now) : now;
  const s = w.silence;
  if (!s) return out;
  if (!q.task(w.db, w.taskId)?.closed_at && s.asks()) out.push({ w: 1, x: { act: 'pr-retry' } });
  return out.filter((c) => (s.tmux.reachable || !AT_SESSION.has(c.x.act)) && !(s.draining && (c.x.act === 'merge' || c.x.act === 'close')));
}

function choicesNow(w: World, essentialOnly: boolean): { w: number; x: DevAct }[] {
  const out: { w: number; x: DevAct }[] = [];
  // The schedule's runs wait for the developer, who closes them sooner or later; the schedule is paused and resumed now and then.
  if (w.cfg.schedule && !essentialOnly) {
    for (const r of all<{ id: string }>(w.db, "SELECT t.id FROM schedule_runs r JOIN tasks t ON t.id = r.task_id WHERE t.closed_at IS NULL ORDER BY t.id")) out.push({ w: 0.5, x: { act: 'end-run', task: r.id } });
    const paused = one<{ paused_at: string | null }>(w.db, 'SELECT paused_at FROM schedules WHERE removed_at IS NULL')?.paused_at;
    out.push({ w: 0.1, x: { act: paused ? 'resume-schedule' : 'pause-schedule' } });
  }
  const task = q.task(w.db, w.taskId);
  if (!task || (task.closed_at && !w.closing)) return out;
  const cfg = w.cfg.dev;
  for (const who of ROLES) {
    const p = q.participant(w.db, `${w.taskId}.${who}`);
    const actor = w.actorOf(who);
    if (!p) continue;
    if (!essentialOnly && actor?.alive && !actor.dialog) {
      if (w.typedCount < TYPED_LIMIT && cfg.type > 0 && !actor.input) out.push({ w: cfg.type, x: { act: 'type', who } });
      if (cfg.draft > 0 && !actor.input) out.push({ w: cfg.draft, x: { act: 'draft', who } });
    }
    // A draft of the developer's own: cleared again sooner or later.
    const leftover = !!w.closing && !!actor?.input && (!!task.closed_at || actor.input.trim() === '/exit');
    if (actor?.alive && actor.input && !actor.submitting && leftover && !w.drafts.has(actor.ref)) out.push({ w: 1, x: { act: 'clear', who } });
    if (actor?.alive && actor.input && w.drafts.has(actor.ref)) out.push({ w: essentialOnly ? 5 : 1, x: { act: 'clear', who } });
    // A hold is released once the session has finished what the developer asked of it.
    if (typedHold(w.db, p) && actor && !actor.busy && !actor.input) out.push({ w: 2, x: { act: 'release', who } });
    if (!task.closed_at && ['failed', 'offline'].includes(p.status) && !actor?.alive) out.push({ w: 2, x: { act: 'retry', who } });
  }
  if (w.closing) out.push(...closingChoices(w, !!task.closed_at, essentialOnly));
  if (task.closed_at) return out;
  // A task whose sessions ended unexpectedly, as attention shows it: resumed, or a role retried as before.
  if (!resumeRefusal(w.db, task)) out.push({ w: 2, x: { act: 'resume' } });
  for (const qn of all<{ id: number }>(w.db, "SELECT id FROM questions WHERE task_id = ? AND status = 'open' ORDER BY id", w.taskId)) {
    out.push({ w: 2, x: { act: 'answer', q: qn.id } });
  }
  // What attention lists: an uncertain handoff, or one typed with no sign of arrival past the receipt timeout.
  for (const h of all<HandoffRow>(w.db, "SELECT * FROM handoffs WHERE task_id = ? AND status IN ('uncertain', 'sent') ORDER BY id", w.taskId)) {
    if (h.status === 'uncertain' || receiptOverdue(w.db, h)) out.push({ w: 2, x: { act: 'resolve', h: h.id } });
  }
  // What status shows: the prediction Callboard recorded last.
  const shown = one<{ next: string; key: string }>(w.db, 'SELECT next, key FROM predictions WHERE task_id = ? ORDER BY id DESC LIMIT 1', w.taskId);
  const noVerdict = /^yao\|no-verdict\|(\d+)$/.exec(shown?.key ?? '');
  if (noVerdict) out.push({ w: 2, x: { act: 'verdict', n: Number(noVerdict[1]) } });
  // Once the advisor is set up (it briefed), the developer may ask it about an idea.
  if (!essentialOnly && one(w.db, "SELECT 1 FROM briefings WHERE status = 'written'")
    && (one<{ n: number }>(w.db, 'SELECT COUNT(*) AS n FROM advisor_consults')?.n ?? 0) < CONSULT_LIMIT) out.push({ w: 0.5, x: { act: 'consult' } });
  const author = w.actorOf('author');
  if (!essentialOnly && cfg.revise && author?.alive && !author.dialog && !author.input && !author.busy) {
    out.push({ w: cfg.revise, x: { act: 'revise' } }, { w: cfg.revise, x: { act: 'author-asks' } });
  }
  // A question that waits for the author's answers, as the task's item says: sooner or later the developer takes it as it is. Not with cfg.progress, where that would hide a wait that never ends: then only once an item says to.
  if ((essentialOnly || (w.advice && !w.cfg.progress)) && one(w.db, "SELECT 1 FROM questions WHERE task_id = ? AND status = 'waiting' AND advice = 'author'", w.taskId) && !author?.busy) {
    out.push({ w: essentialOnly ? 1 : 0.1, x: { act: 'skip-advice' } });
  }
  if (!essentialOnly) out.push(...w.progress.choices());
  const pr = w.gh.open();
  // Never with a text they did not approve, as the placeholder of a draft: it says not to.
  if (pr && !w.gh.draft() && w.progress.hasText('ever') && one(w.db, 'SELECT 1 FROM prs WHERE task_id = ?', w.taskId) && journalClosed(w)) out.push({ w: 1, x: { act: 'merge' } });
  // Closed once its PR merged, or, without the PR flow, once the review converged.
  const merged = one<{ state: string }>(w.db, 'SELECT state FROM prs WHERE task_id = ?', w.taskId)?.state === 'MERGED';
  if (merged || (!w.cfg.prFlow && shown?.next === 'converged')) out.push({ w: 1, x: { act: 'close' } });
  // With closing: once it converged, whether or not its PR has merged; the watcher closes it after an acknowledgment and the merge.
  if (w.closing && shown?.next === 'converged') {
    if (w.cfg.prFlow && !merged && !essentialOnly) out.push({ w: 0.2, x: { act: 'close' } });
    if (!essentialOnly && !w.closing.isAcked) out.push({ w: w.closing.cfg.dev.ack, x: { act: 'ack' } });
  }
  return out;
}

/** What closing and reopening adds, for a task open or closed. */
function closingChoices(w: World, closed: boolean, essentialOnly: boolean): { w: number; x: DevAct }[] {
  const c = w.closing!;
  const out: { w: number; x: DevAct }[] = [];
  if (closed) {
    // A session that took its /exit and stayed, as attention lists it.
    for (const { who, actor } of c.sessions()) if (actor.alive && !actor.busy && !actor.input && c.exited(actor)) out.push({ w: 0.5, x: { act: 'exit', who } });
    if (essentialOnly) return out;
    if (c.reopens < c.cfg.reopens) out.push({ w: 0.7, x: { act: 'reopen' } });
    if (c.sessions().length) out.push({ w: 0.2, x: { act: 'close' } });
    return out;
  }
  if (toStart(w)) out.push({ w: 3, x: { act: 'start' } });
  if (essentialOnly) return out;
  out.push({ w: c.cfg.dev.abandon, x: { act: 'abandon' } });
  if (!parkRefusal(w.db, q.task(w.db, w.taskId)!)) for (const now of [false, true]) out.push({ w: c.cfg.dev.park * (now ? 0.2 : 1), x: { act: 'park', now } });
  if (c.cfg.dev.byHand && !c.byHand && !w.gh.open() && !c.isMerged && hasWork(w)) out.push({ w: c.cfg.dev.byHand, x: { act: 'by-hand' } });
  return out;
}

/** Whether the action can still be taken now: a replayed log may name one that no longer applies. */
export function devEnabled(w: World, a: DevAct): boolean {
  return devChoices(w, false).some((c) => sameDev(c.x, a)) || devChoices(w, true).some((c) => sameDev(c.x, a));
}

export function sameDev(a: DevAct, b: DevAct): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Takes the action, as the developer would. */
export function devAct(w: World, a: DevAct): void {
  switch (a.act) {
    case 'type': {
      const actor = w.actorOf(a.who)!;
      actor.key('How is it going? Summarize where you are.');
      w.typedCount++;
      actor.key('Enter');
      // An Enter the TUI took as a newline leaves the text there, for the developer to clear.
      if (actor.input) w.drafts.add(actor.ref);
      return;
    }
    case 'draft': {
      const actor = w.actorOf(a.who)!;
      actor.key('note to self: ask about the retry budget');
      w.drafts.add(actor.ref);
      return;
    }
    case 'clear': {
      const actor = w.actorOf(a.who)!;
      actor.clearInput();
      w.drafts.delete(actor.ref);
      return;
    }
    case 'release':
      w.release(`${w.taskId}.${a.who}`);
      return;
    case 'answer': {
      const kind = one<{ kind: string | null }>(w.db, 'SELECT kind FROM questions WHERE id = ?', a.q)?.kind;
      w.dev(kind === 'pr-body' ? ['answer', `Q${a.q}`, '--approve'] : kind === 'no-pr' ? ['answer', `Q${a.q}`, 'close it'] : ['answer', `Q${a.q}`, 'Per operation.']);
      return;
    }
    case 'resolve': {
      // As attention says, the developer looks at the session: a prompt sitting in its input box is
      // submitted by hand; a session that took the prompt was delivered to; anything else is sent again.
      const h = one<HandoffRow>(w.db, 'SELECT * FROM handoffs WHERE id = ?', a.h)!;
      const to = q.participant(w.db, h.to_participant) as ParticipantRow;
      const actor = to.adapter_ref ? w.runtime.actor(to.adapter_ref) : undefined;
      const nonce = `[callboard handoff H${a.h}]`;
      for (let i = 0; i < 3 && actor?.alive && actor.input.includes(nonce); i++) actor.key('Enter');
      if (actor?.alive && actor.input.includes(nonce) && !actor.submitting) {
        // It will not go: cleared, and sent again.
        actor.clearInput();
        w.resend(a.h);
      } else if (w.received(a.h) || actor?.submitting) {
        w.dev(['handoff', 'resolve', `H${a.h}`, '--delivered']);
      } else {
        w.resend(a.h);
      }
      return;
    }
    case 'verdict': {
      const r = w.thread().find((x) => x.n === a.n);
      // The developer reads the round: findings when it lists any.
      w.dev(['verdict', w.taskId, String(a.n), r && /Findings/.test(r.body) ? 'findings' : 'converged']);
      return;
    }
    case 'retry':
      w.dev(['retry', `${w.taskId}.${a.who}`]);
      return;
    case 'resume':
      w.dev(['resume', w.taskId]);
      return;
    case 'pr-retry':
      w.dev(['pr', 'retry', w.taskId]);
      return;
    case 'merge':
      w.gh.merge();
      w.closing?.merge();
      return;
    case 'revise':
    case 'author-asks': {
      const actor = w.actorOf('author')!;
      actor.key(a.act === 'revise' ? REVISE : AUTHOR_ASKS);
      actor.key('Enter');
      if (actor.input) w.drafts.add(actor.ref);
      return;
    }
    case 'skip-advice':
      w.progress.skips();
      w.dev(['briefing', 'skip', w.taskId]);
      return;
    case 'main-moves':
      w.progress.moveMain();
      return;
    case 'rebase':
      w.progress.haveRebased();
      return;
    case 'look':
      w.progress.look(a.who);
      return;
    case 'consult':
      if (!one(w.db, "SELECT 1 FROM ideas WHERE client = 'acme'")) w.dev(['idea', 'add', 'Keep a retry budget per operation', '--workspace', 'acme']);
      w.dev(['advisor', 'consult', 'idea:I1', 'Would this change how retries are counted?']);
      return;
    case 'end-run':
      w.dev(['close', a.task, '--abandon', '--reason', 'read it']);
      return;
    case 'pause-schedule':
    case 'resume-schedule':
      w.dev(['schedule', a.act === 'pause-schedule' ? 'pause' : 'resume', SIM_SCHEDULE]);
      return;
    case 'abandon':
      w.dev(['close', w.taskId, '--abandon', '--reason', 'not now']);
      return;
    case 'ack':
    case 'start':
      w.dev([a.act, w.taskId]);
      return;
    case 'park':
      w.dev(['park', w.taskId, ...(a.now ? ['--now'] : [])]);
      return;
    case 'reopen':
      w.closing!.reopens++;
      w.dev(['reopen', w.taskId]);
      return;
    case 'by-hand':
      w.closing!.byHand = true;
      gitIn(w.paths.repo, ['merge', '--no-ff', '-q', '-m', 'Merge feat/demo by hand', 'feat/demo'], gitEnvAt(w.clock));
      return;
    case 'exit': {
      const actor = w.actorOf(a.who)!;
      actor.ignoreExit = false;
      if (!actor.dialog) actor.key('/exit');
      actor.key('Enter');
      return;
    }
    case 'close': {
      const r = w.dev(['close', w.taskId]);
      if (r.code === 0 || !/is not ready to exit/.test(r.out)) return;
      // Refused because a session is not ready to exit. A session that just finished may not be read
      // as idle until the next pass, so the developer tries again later; only a session still idle at
      // its prompt after refusals with passes between them is closed with --force, as the refusal suggests.
      const idle = (['author', 'reviewer'] as Role[]).every((who) => {
        const a = w.actorOf(who);
        return !a?.alive || (!a.busy && !a.input && !a.dialog);
      });
      const passes = w.passes;
      if (!idle) w.closeRefused = [];
      else if (w.closeRefused.at(-1) !== passes) w.closeRefused.push(passes);
      if (w.closeRefused.length >= 3) {
        w.count('close-forced');
        w.dev(['close', w.taskId, '--force']);
      }
      return;
    }
  }
}
