// A task that stops says so. Every run that ends with its task open is
// brought to rest: every fault has cleared, and the clock has passed each
// limit Callboard sets itself. By then no session works and no time is left
// to run out, so whatever the task still waits for, attention has to name it
// to somebody who can act. The rule has four parts (judge): submissions,
// questions, converged tasks, and waits that name somebody. An item excuses
// only what it is about (excuses): an unrelated one hides nothing.
//
// withProgress(cfg), npm run sim -- --progress, adds what leads there: main
// moves on, the author rebases, and now and then drops a commit as they do;
// more hooks are lost and sessions crash; and once the run goes on fairly,
// the developer does only what an item asks of them.
import { holdingQuestions } from '../../src/engine.ts';
import { parkState } from '../../src/park.ts';
import { approvedBody } from '../../src/publishing/publish.ts';
import { spoolDir } from '../../src/paths.ts';
import { all, one, q, type HandoffRow, type QuestionRow } from '../../src/store.ts';
import { attention, idleTurns, type AttentionItem } from '../../src/view.ts';
import { isTurn } from '../../src/core/predict.ts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DevAct } from './developer.ts';
import { type Role, WELL_BEHAVED } from './harness.ts';
import { checkInvariants, contains, type Violation } from './invariants.ts';
import { Rng } from './rng.ts';
import type { RunConfig, World } from './scheduler.ts';
import { gitEnvAt, gitIn } from './world.ts';

export interface ProgressConfig {
  /** How often main moves on, and how often the developer has the author rebase onto it: their weights among the run's events. */
  moves: number;
  rebase: number;
  /** Chance that a rebase drops the branch's last commit, and something else takes its place. */
  drop: number;
}

/** Any run, with the PR flow, and with main moving on. Drawn from a stream of its own, and not by configFor, as for withDrafts in scheduler.ts. */
export function withProgress(cfg: RunConfig): RunConfig {
  const r = new Rng(cfg.seed).fork('progress');
  const worse = { hookLoss: r.pick([0, 0, 0.03, 0.06]), crash: r.pick([0, 0, 0.02]) };
  const mis = (x: RunConfig['author']) => ({ ...x, mis: { ...x.mis, hookLoss: Math.max(x.mis.hookLoss, worse.hookLoss), crash: Math.max(x.mis.crash, worse.crash) } });
  return {
    ...cfg, prFlow: true, author: mis(cfg.author), reviewer: mis(cfg.reviewer),
    advice: { fix: 0.8, ignore: 0.1 },
    progress: { moves: 0.3, rebase: r.pick([0.5, 1.5]), drop: r.pick([0, 0.3, 0.6]) },
  };
}

/** How often main moves on in one run, at most. */
const MOVES = 3;
/** What the developer types to have the author rebase; the harness plans it (test/sim/harness.ts). */
export const REBASE = 'Main moved on. Rebase the branch onto it and submit it again.';
/** What they type into a session that attention asks them to look at. */
const LOOK = 'Are you still at work?';

/** What happened to the branch's commits, and how the run comes to its rest. */
export class Progress {
  /** At rest: no more faults, and a developer who goes by attention alone. */
  resting = false;
  /** Each commit a rebase replaced, with the one that took its place; null for one it dropped. */
  readonly replaced = new Map<string, string | null>();
  moved = 0;
  /** Each question a session asked with callboard ask, which said that it was queued. */
  readonly asks: { spool: string; participant: string; text: string }[] = [];
  private looked: string[] = [];
  private found: Violation[] = [];
  private readonly w: World;

  constructor(w: World) {
    this.w = w;
  }

  /** Whether the developer acts on attention alone now. */
  told(fair: boolean): boolean {
    return this.resting || (fair && !!this.w.cfg.progress);
  }

  /** What attention and the idle turns list for the task. */
  items(): AttentionItem[] {
    const c = this.w.silence?.look ?? this.w.ctx;
    return this.w.still(() => [...attention(c, 'acme'), ...idleTurns(c, 'acme')].filter((i) => i.task === this.w.taskId));
  }

  /** The actions an item asks for, of those possible. What the developer began themselves, and what GitHub shows, they know without one. */
  asked(out: { w: number; x: DevAct }[]): { w: number; x: DevAct }[] {
    const { taskId } = this.w;
    const items = this.items();
    const says = (re: RegExp) => items.some((i) => re.test(i.action));
    const kept = out.filter(({ x }) => {
      switch (x.act) {
        case 'answer': return items.some((i) => i.kind === 'decision' && i.key === `decision:Q${x.q}`);
        case 'resolve': return says(new RegExp(`\\bH${x.h}\\b`)) || items.some((i) => new RegExp(`^H${x.h}\\b`).test(i.text));
        case 'verdict': return says(/callboard verdict /);
        case 'retry': return says(new RegExp(`callboard retry ${taskId}\\.${x.who}\\b`));
        case 'resume': return says(new RegExp(`callboard resume ${taskId}\\b`));
        case 'release': return says(new RegExp(`callboard release ${taskId}\\.${x.who}\\b`));
        case 'skip-advice': return says(/callboard briefing skip /);
        default: return true;
      }
    });
    for (const i of items) {
      const who = (['author', 'reviewer'] as const).find((r) => i.participant === `${taskId}.${r}`);
      const a = who && this.w.actorOf(who);
      if (who && LOOKS.has(i.kind) && a?.alive && !a.busy && !a.dialog && !a.input && !this.looked.includes(i.key)) kept.push({ w: 1, x: { act: 'look', who } });
    }
    return kept;
  }

  look(who: Role): void {
    const a = this.w.actorOf(who)!;
    const keys = this.items().filter((i) => LOOKS.has(i.kind) && i.participant === `${this.w.taskId}.${who}`).map((i) => i.key);
    this.type(who, LOOK);
    // Taken as a newline: cleared, and typed again the next time.
    if (a.input && !a.submitting) {
      a.clearInput();
      this.w.drafts.delete(a.ref);
    } else this.looked.push(...keys);
  }

  private type(who: Role, text: string): void {
    const a = this.w.actorOf(who)!;
    a.key(text);
    a.key('Enter');
    if (a.input) this.w.drafts.add(a.ref);
  }

  // ------------------------------------------------------------ main moves on

  /** What the developer may do to main, and to the branch: a rebase only while no commit of it is published, as Callboard never forces a push there. */
  choices(): { w: number; x: DevAct }[] {
    const c = this.w.cfg.progress;
    if (!c || this.resting) return [];
    const a = this.w.actorOf('author');
    const idle = !!a?.alive && !a.busy && !a.dialog && !a.input;
    // Most often between the author's answer to a point and the question that counts its fix.
    const soon = one(this.w.db, 'SELECT 1 FROM advisor_points WHERE task_id = ? AND fix_commit IS NOT NULL AND fixed_at IS NULL', this.w.taskId) ? 8 : 1;
    return [
      // Not once the developer merged the branch by hand: main then holds its draft, which they would publish with it.
      ...(this.moved < MOVES && !this.w.closing?.byHand ? [{ w: c.moves * soon, x: { act: 'main-moves' } as const }] : []),
      ...(idle && !this.w.closing?.byHand && this.behind() && !this.published() ? [{ w: c.rebase * soon, x: { act: 'rebase' } as const }] : []),
    ];
  }

  private git(args: string[]): string {
    return gitIn(this.w.paths.repo, args, gitEnvAt(this.w.clock));
  }

  private published(): boolean {
    return this.git(['for-each-ref', 'refs/remotes/origin/feat/demo']) !== '';
  }

  /** Whether the branch has work of its own, and main some it lacks. */
  private behind(): boolean {
    if (!this.moved || !this.git(['for-each-ref', 'refs/heads/feat/demo'])) return false;
    return this.git(['rev-list', '--left-right', '--count', 'main...feat/demo']).split('\t').every((n) => Number(n) > 0);
  }

  moveMain(): void {
    this.moved++;
    writeFileSync(join(this.w.paths.repo, 'other.md'), `other work ${this.moved}\n`);
    this.git(['add', 'other.md']);
    this.git(['commit', '-qm', `Land other work (${this.moved})`]);
    this.git(['push', '-q', 'origin', 'main']);
  }

  haveRebased(): void {
    this.type('author', REBASE);
  }

  /** The author's rebase, in its worktree: returns the head it replaces. */
  rebase(cwd: string, rng: Rng, text: string): string {
    const git = (...a: string[]) => this.w.git(cwd, a);
    const commits = () => git('rev-list', '--reverse', '--no-merges', 'main..HEAD').split('\n').filter(Boolean);
    const [was, old] = [git('rev-parse', 'HEAD'), commits()];
    // Merged by hand since it was asked: the draft is in main, and there is nothing to rebase.
    if (this.w.closing?.byHand) return was;
    const drop = old.length > 1 && rng.chance(this.w.cfg.progress?.drop ?? 0);
    if (drop) git('reset', '-q', '--hard', 'HEAD~1');
    git('rebase', '-q', 'main');
    const made = commits();
    old.forEach((c, i) => this.replaced.set(c, made[i] ?? null));
    this.w.count(drop ? 'rebase-dropped' : 'rebase');
    if (drop) {
      writeFileSync(join(cwd, 'draft.md'), `${text}after ${this.replaced.size} commits were replaced\n`);
      git('commit', '-qam', 'Write something else');
    }
    return was;
  }

  /** Whether the head has the commit, or what came in its place in a rebase. */
  holds(commit: string, head: string, contains: (commit: string, head: string) => boolean): boolean {
    for (let c: string | null | undefined = commit; c; c = this.replaced.get(c)) if (contains(c, head)) return true;
    return false;
  }

  // ------------------------------------------------------------ what the sessions and GitHub say

  /** After every event. */
  check(): Violation[] {
    return [...this.found.splice(0), ...this.lostAsks()];
  }

  /**
   * The developer takes a question without the author's answers, as they are
   * told that it waits for them: it must. The command ends the wait, so a
   * false one would leave no trace.
   */
  skips(): void {
    for (const x of this.falseWaits()) this.found.push({ inv: 'progress', text: `Progress ${x.part}, ${PARTS[x.part]}: ${x.what}` });
  }

  /** Questions said to wait for the author's answers, when a pass has read everything the author did and nothing is left for them to bring, by git and the texts. */
  falseWaits(): { part: 4; what: string }[] {
    const { w } = this;
    const qn = one<QuestionRow>(w.db, "SELECT * FROM questions WHERE task_id = ? AND status = 'waiting' AND advice = 'author' ORDER BY id DESC LIMIT 1", w.taskId);
    const points = all<{ question_id: number; kept: number | null; fix_commit: string | null; fix_text: number; answered_at: string | null }>(w.db, 'SELECT * FROM advisor_points WHERE task_id = ? AND late = 0', w.taskId);
    if (!qn?.commit_sha || !points.length) return [];
    const last = [qn.created_at, ...points.map((p) => p.answered_at ?? ''), one<{ at: string }>(w.db, 'SELECT MAX(created_at) AS at FROM submissions WHERE task_id = ?', w.taskId)?.at ?? ''].sort().at(-1)!;
    if (Date.parse(last) >= w.passedAt) return [];
    const text = (id: number) => one<{ text: string }>(w.db, "SELECT text FROM documents WHERE question_id = ? AND by = 'agent' ORDER BY version DESC LIMIT 1", id)?.text;
    const has = (fix: string, head: string) => this.holds(fix, head, (a, b) => contains(w, a, b));
    // Still to bring: an answer; a fix that is on the branch and not in the question; or a new text. One that a rebase dropped is neither.
    const owed = points.some((p) => p.kept === null || (p.kept === 0
      && ((!!p.fix_commit && !has(p.fix_commit, qn.commit_sha!) && has(p.fix_commit, 'refs/heads/feat/demo')) || (!!p.fix_text && text(qn.id) === text(p.question_id)))));
    return owed ? [] : [{ part: 4, what: `Q${qn.id} waits for the author to answer the advisor's points, and the author has nothing left to bring` }];
  }

  /** Questions that Callboard took in and neither kept nor refused: nothing would ever say that they wait. */
  private lostAsks(): Violation[] {
    const { db } = this.w;
    const out: Violation[] = [];
    const taken = this.asks.filter((a) => !existsSync(join(spoolDir(), a.spool)) && !one(db, 'SELECT 1 FROM rejected_signals WHERE spool_name = ?', a.spool));
    for (const a of new Map(taken.map((x) => [`${x.participant} ${x.text}`, x])).values()) {
      const asked = taken.filter((x) => x.participant === a.participant && x.text === a.text).length;
      const kept = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM questions WHERE raised_by = ? AND text = ?', a.participant, a.text)!.n;
      if (kept < asked) out.push({ inv: 'progress', text: `Progress 2, ${PARTS[2]}: ${a.participant} asked "${a.text}"${asked > 1 ? ` ${asked} times` : ''}, and Callboard took it in and kept ${kept ? `only ${kept}` : 'no question'}` });
    }
    return out;
  }

  /** Whether the PR on GitHub has the title and body of the approval that stands, or of any there ever was. */
  hasText(which: 'now' | 'ever'): boolean {
    const { db, taskId } = this.w;
    const on = this.w.gh.text();
    const now = approvedBody(db, taskId)?.qn.id;
    const approved = all<{ id: number; title: string | null; text: string }>(db, 'SELECT x.id, x.title, d.text FROM questions x JOIN documents d ON d.id = COALESCE(x.approved_doc, x.lapsed_doc) WHERE x.task_id = ?', taskId);
    return !!on && approved.some((x) => (which === 'ever' || x.id === now) && x.title === on.title && x.text.trimEnd() === on.body.trimEnd());
  }

  // ------------------------------------------------------------ rest

  /**
   * Brings a run whose task is open to rest, outside its event log, since
   * every such run ends so, and judges it: what still waits, and for whom.
   */
  rest(): { found: Violation[]; told: string } {
    const w = this.w;
    const open = () => !q.task(w.db, w.taskId)?.closed_at;
    if (!open()) return { found: [], told: '' };
    this.resting = true;
    for (const a of w.actors) a.mis = WELL_BEHAVED;
    for (let jump = 0, still = 0; jump < 12 && still < 2 && open(); jump++) {
      const before = w.fingerprint();
      w.clock.advance(PAST_EVERY_LIMIT_MS);
      let last = '';
      for (let i = 0, quiet = 0; i < 80 && quiet < 6 && open(); i++) {
        const e = w.fairNext(i);
        w.top({ e }, false);
        const v = checkInvariants(w, e.k === 'tick');
        if (v.length) return { found: v, told: '' };
        const now = w.fingerprint();
        quiet = now === last ? quiet + 1 : 0;
        last = now;
      }
      still = last === before ? still + 1 : 0;
    }
    return open() ? this.judge() : { found: [], told: '' };
  }

  /** What the task waits for, each wait with the items that tell the developer of it. */
  private judge(): { found: Violation[]; told: string } {
    const w = this.w;
    const items = this.items();
    const waits = waitsOf(w);
    const unsaid = waits.filter((x) => !items.some((i) => excuses(w, i, x)));
    const listed = `attention lists ${items.map((i) => `[${i.kind}]${i.participant ? ` ${i.participant}` : ''}`).join(', ') || 'nothing'}`;
    this.skips();
    return { found: [...this.found.splice(0), ...unsaid.map((x) => ({ inv: 'progress' as const, text: `Progress ${x.part}, ${PARTS[x.part]}: ${x.what}, and nothing tells the developer: ${listed}` }))], told: `${waits.map((x) => x.what).join('; ') || 'nothing waits'}; ${listed}` };
  }
}

/** Past idle-after and the longest pause between two tries of a publish, 30 minutes each, the longest limits there are but waiting-after. */
const PAST_EVERY_LIMIT_MS = 31 * 60_000;

const PARTS = {
  1: 'a submission reaches its reviewer',
  2: 'a question is before somebody who can answer it',
  3: "a converged task has its PR ready, or is the developer's",
  4: 'a wait that names somebody is real',
} as const;

/** Something an open task at rest waits for: a session, by its participant; a question of the developer's; the PR; the review's turn, held for the developer; or a park's end. */
export interface Wait { part: keyof typeof PARTS; what: string; on: { session: string } | { question: number } | 'pr' | 'hold' | 'park' }

/** Items that ask the developer to do something about the one session they name. */
const SESSION = new Set(['idle', 'stopped', 'permission', 'typed', 'relay', 'profile', 'handoff-blocked', 'handoff-uncertain', 'handoff-unconfirmed', 'launch-failed', 'launch-unconfirmed', 'launch-ambiguous']);
/** Of those, the ones a word typed into the session may settle. */
const LOOKS = new Set(['idle', 'stopped', 'handoff-blocked']);
/** Items about the PR that wait for the developer. [converged] is one only when it waits for them to approve the text or to mark the draft ready: not when Callboard is to do that, nor when it asks them to merge, which a PR that is not ready must not be. */
const PR = new Set(['publish', 'pr-closed', 'ci', 'private-name', 'pr-body-edited', 'close-waits']);

/** Whether an item tells the developer of a wait: whether it is about that, and asks something of them. */
export function excuses(w: Pick<World, 'taskId' | 'db' | 'actorOf'>, i: AttentionItem, x: Wait): boolean {
  if (x.on === 'park') return i.kind === 'parked' || i.kind === 'parking';
  if (/^nothing\b/.test(i.action)) return false;
  if (x.on === 'hold') return i.kind.startsWith('hold-') || i.kind === 'decision';
  if (x.on === 'pr') {
    if (i.kind === 'decision') return ['pr-body', 'no-pr'].includes(one<{ kind: string | null }>(w.db, 'SELECT kind FROM questions WHERE id = ?', Number(i.key.replace('decision:Q', '')))?.kind ?? '');
    return PR.has(i.kind) || (i.kind === 'converged' && /^your approval of the PR body|to be marked ready \((?!by Callboard)/.test(i.waitsOn ?? ''));
  }
  if ('question' in x.on) return i.key === `decision:Q${x.on.question}`;
  if (i.kind === 'session-ended') return !w.actorOf(x.on.session.split('.').pop() as Role)?.alive;
  return SESSION.has(i.kind) && i.participant === x.on.session;
}

/** What the open task at rest waits for, by the world's own record of what was submitted, signed, sent, and taken. */
function waitsOf(w: World): Wait[] {
  const task = q.task(w.db, w.taskId)!;
  const park = parkState(task);
  // The developer's own command, which they undo when they like. Sessions lost are not.
  if (park?.kind === 'parked' && park.how === 'park') return [];
  if (park) return [{ part: 4, what: park.kind === 'parked' ? 'every session was lost' : 'a park has not ended', on: 'park' }];
  const out: Wait[] = [];
  const author = `${w.taskId}.author`;
  const reviewer = `${w.taskId}.reviewer`;
  const p = w.snapshot()!.prediction;
  const holding = holdingQuestions(w.db, w.taskId).length > 0;

  // 1. By what the author submitted, and the rounds in the thread: not by whose turn Callboard takes it to be.
  const rejected = new Set(all<{ spool_name: string }>(w.db, 'SELECT spool_name FROM rejected_signals').map((r) => r.spool_name));
  const sub = w.submits.filter((s) => !rejected.has(s.spool)).at(-1);
  const carried = sub && one(w.db, 'SELECT 1 FROM submissions WHERE task_id = ? AND commit_sha = ? AND carry IS NOT NULL', w.taskId, sub.commit);
  if (sub && !carried && !w.thread().some((r) => r.role === 'reviewer' && r.n > sub.roundsBefore)) {
    out.push({ part: 1, what: `nobody reviewed ${sub.commit.slice(0, 10)}, the latest submission`, on: holding || p.next === 'waiting-on-yao' ? 'hold' : { session: reviewer } });
  }

  // 2.
  for (const x of all<QuestionRow>(w.db, "SELECT * FROM questions WHERE task_id = ? AND status IN ('open', 'waiting') ORDER BY id", w.taskId)) {
    if (x.status === 'open') out.push({ part: 2, what: `Q${x.id} is open`, on: { question: x.id } });
    else if (x.advice === 'author') out.push({ part: 2, what: `Q${x.id} waits for the author to answer the advisor's points`, on: { session: author } });
    // One that waits for a review goes with that turn, below; at rest the advisor and CI have had their time.
    else if (!isTurn(p)) out.push({ part: 2, what: `Q${x.id} waits${x.advice ? ` (${x.advice})` : ''}, though nobody has the turn`, on: 'pr' });
  }

  // 3. By what GitHub shows.
  if (p.next === 'converged' && !ready(w, p.commit)) {
    const waits = out.length || undelivered(w).some((h) => h.to_participant === author);
    if (!waits) out.push({ part: 3, what: `round ${p.round.n} converged on ${p.commit.slice(0, 10)}, and ${w.gh.open() ? 'its PR is not ready for review on that commit with the text you approved' : 'it has no PR'}`, on: stoppedOn(w, author) ? { session: author } : 'pr' });
  }

  // 4.
  if (isTurn(p) && p.target) {
    const h = one<HandoffRow>(w.db, "SELECT * FROM handoffs WHERE task_id = ? AND to_participant = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1", w.taskId, p.target.participantId);
    out.push({ part: 4, what: `it is ${p.target.participantId}'s turn (${p.reason}); its last prompt${h ? `, H${h.id}, ${w.received(h.id) ? 'reached it' : 'never reached it'}` : ' was its briefing'}`, on: { session: p.target.participantId } });
  } else if (p.next === 'waiting-on-yao') out.push({ part: 4, what: `the review is held: ${p.reason}`, on: 'hold' });
  for (const h of undelivered(w)) out.push({ part: 4, what: `H${h.id} (${h.kind}) is ${h.status}${h.hold_reason ? ` (${h.hold_reason})` : ''}, and never reached ${h.to_participant}`, on: { session: h.to_participant } });
  return out;
}

/** The prompts to the task's two sessions that Callboard has still to send, or believes sent, and that the session it runs now never took. */
function undelivered(w: World): HandoffRow[] {
  return all<HandoffRow>(w.db, "SELECT * FROM handoffs WHERE task_id = ? AND status NOT IN ('cancelled', 'superseded', 'resolved') AND to_participant IN (?, ?) ORDER BY id", w.taskId, `${w.taskId}.author`, `${w.taskId}.reviewer`)
    .filter((h) => h.status === 'pending' || h.status === 'uncertain' || (!w.received(h.id) && h.launch_id === w.actorOf(h.to_participant.split('.').pop() as Role)?.launchId));
}

/** Whether the PR is merged, or open, ready, and at the commit with the text the developer approved: all by what GitHub holds. */
function ready(w: World, commit: string): boolean {
  if (w.gh.mergeUnseen() || one(w.db, "SELECT 1 FROM prs WHERE task_id = ? AND state = 'MERGED'", w.taskId)) return true;
  const head = join(w.paths.dir, 'origin.git', 'refs', 'heads', 'feat', 'demo');
  return !!w.gh.open() && !w.gh.draft() && w.progress.hasText('now') && existsSync(head) && readFileSync(head, 'utf8').trim() === commit;
}

/** Whether the last prompt to a session reached it: what comes next is then its to bring. */
function stoppedOn(w: World, participant: string): boolean {
  const h = one<HandoffRow>(w.db, "SELECT * FROM handoffs WHERE to_participant = ? AND status != 'cancelled' ORDER BY id DESC LIMIT 1", participant);
  return !!h && !['answer', 'pr-merged'].includes(h.kind) && w.received(h.id);
}
