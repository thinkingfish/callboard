// A run a test drives itself, event by event, for the named scenarios of
// closing and reopening (test/sim-close.test.ts): every invariant is checked
// after each event, as in any run, and the test looks at Callboard's state
// between them.
import type { TestContext } from 'node:test';
import { onPausePoint } from '../../src/faults.ts';
import { attention, attentionText, type AttentionItem } from '../../src/view.ts';
import { one } from '../../src/store.ts';
import type { ClosingConfig } from './closing.ts';
import type { DevAct } from './developer.ts';
import { type HarnessKind, type Role, WELL_BEHAVED } from './harness.ts';
import { checkInvariants, type Violation } from './invariants.ts';
import { describeEv, type Entry, type Ev, finish, type RunConfig, setUp, SimFailure, World } from './scheduler.ts';
import type { SilenceConfig } from './silence.ts';
import { enterWorld, makePaths, removePaths, SimClock } from './world.ts';

const QUIET: ClosingConfig = { reopens: 9, dev: { abandon: 1, park: 1, ack: 1, byHand: 1 }, ignoreExit: 0, ownTurn: 1, litter: 0, stray: 0, gap: 0, passes: 9 };

/** tmux and GitHub that fail only where the test says so. */
const STILL: SilenceConfig = { tmux: 0, tmuxKinds: [], github: 0, githubKinds: [], end: 1 };

/** What happens at the points Callboard waits at: at each point named, once; or as a function of the point. */
export type At = Record<string, Ev[]> | ((point: string) => Ev[]);

export class Drive {
  readonly w: World;
  private readonly log: Entry[] = [];
  private readonly cfg: RunConfig;

  constructor(t: TestContext, o: { prFlow?: boolean; privateName?: string; findingsRounds?: number; advice?: RunConfig['advice']; closing?: Partial<ClosingConfig>; harness?: HarnessKind; silence?: boolean; drafts?: boolean; progress?: RunConfig['progress'] } = {}) {
    const mis = { ...WELL_BEHAVED };
    this.cfg = {
      seed: 5, author: { harness: o.harness ?? 'claude', mis }, reviewer: { harness: o.harness ?? 'claude', mis }, findingsRounds: o.findingsRounds ?? 0, concurrency: 0,
      prFlow: o.prFlow ?? false, privateName: o.privateName ?? null, dev: { type: 1, draft: 0 }, maxEvents: 0, fairEvents: 0, closing: { ...QUIET, ...o.closing }, ...(o.advice ? { advice: o.advice } : {}), ...(o.silence ? { silence: STILL } : {}), ...(o.drafts ? { drafts: true } : {}), ...(o.progress ? { progress: o.progress } : {}),
    };
    const paths = makePaths();
    const clock = new SimClock();
    const leave = enterWorld(paths, clock);
    t.after(() => {
      onPausePoint(null);
      this.w?.close();
      leave();
      removePaths(paths);
    });
    this.w = new World(this.cfg, paths, clock);
    setUp(this.w);
    // What happens inside an event is the test's to say; without it, a session that took /exit exits.
    this.w.script = () => this.exits();
  }

  /** One event, which must be possible now; `at` says what happens while Callboard waits inside it. */
  do(e: Ev, at: At = {}): void {
    if (!this.w.enabled(e)) throw new Error(`"${describeEv(e)}" cannot happen now`);
    const left = new Map(typeof at === 'function' ? [] : Object.entries(at));
    this.w.script = typeof at === 'function' ? at : (point) => {
      const evs = left.get(point) ?? this.exits();
      left.delete(point);
      return evs;
    };
    this.w.setAt(this.log.length);
    const entry: Entry = { e };
    this.log.push(entry);
    this.w.top(entry, false);
    if (left.size) throw new Error(`"${describeEv(e)}" never reached ${[...left.keys()].join(', ')}`);
    // The prediction is read from git each time, and the scenarios with silence are about other rules.
    this.judge(checkInvariants(this.w, !this.w.silence));
  }

  /** Each session that took an /exit, exiting. */
  exits(): Ev[] {
    return (['author', 'reviewer'] as const).filter((who) => this.w.actorOf(who)?.queue[0]?.a === 'exit').map((who) => ({ k: 'actor', who }));
  }

  private judge(vs: Violation[]): void {
    if (vs.length) throw new SimFailure(vs[0]!, this.cfg.seed, this.log, this.w.notes);
  }

  tick(at?: At): void {
    this.do({ k: 'tick' }, at);
  }

  dev(a: DevAct, at?: At): void {
    this.do({ k: 'dev', a }, at);
  }

  /** The session goes on until it has nothing to do. */
  finishTurn(who: Role): void {
    for (let i = 0; i < 40 && this.w.actorOf(who)?.ready; i++) this.do({ k: 'actor', who });
  }

  /** The run goes on fairly until something is so. */
  until(what: string, f: () => boolean, max = 80): void {
    for (let i = 0; i < max; i++) {
      if (f()) return;
      this.do(this.w.fairNext(i));
    }
    throw new Error(`${what} never happened\n${this.said().join('\n')}`);
  }

  /** The end of a run: past park-timeout, two passes, and nothing left over. */
  end(): void {
    this.w.script = () => this.exits();
    this.judge(finish(this.w));
  }

  /** The run comes to rest with its task open, as runSim ends one, and the rule for a task that stops is judged. Returns what it says of the task, empty once it closed. */
  rest(): string {
    this.w.script = () => this.exits();
    this.w.setFair(true);
    const r = this.w.progress.rest();
    this.judge(r.found);
    return r.told;
  }

  said(): string[] {
    return [...this.w.notes].sort(([a], [b]) => a - b).flatMap(([, ls]) => ls);
  }

  task(): { closed_at: string | null; parked_at: string | null; park_requested_at: string | null } {
    return one(this.w.db, 'SELECT * FROM tasks WHERE id = ?', this.w.taskId)!;
  }

  status(who: Role): { status: string; state: string } {
    return one(this.w.db, 'SELECT status, state FROM participants WHERE id = ?', `${this.w.taskId}.${who}`)!;
  }

  /** What attention lists for the task. */
  items(): AttentionItem[] {
    return this.w.still(() => attention(this.w.silence?.look ?? this.w.ctx, 'acme')).filter((i) => i.task === this.w.taskId);
  }

  text(): string {
    return this.w.still(() => attentionText(this.w.silence?.look ?? this.w.ctx, 'acme')).replace(/\n\s+/g, ' ');
  }

  events(kind: string): number {
    return one<{ n: number }>(this.w.db, 'SELECT COUNT(*) AS n FROM events WHERE task_id = ? AND kind = ?', this.w.taskId, kind)!.n;
  }

  /** The task's log, as the developer reads it. */
  history(): string {
    return this.w.dev(['log', this.w.taskId]).out;
  }

  /** The names of the task's sessions tmux still holds, dead panes included. */
  sessions(): string[] {
    return this.w.closing!.sessions().map((x) => x.who);
  }
}
