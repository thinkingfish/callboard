// A run a test drives itself, event by event, for the named scenarios of
// closing and reopening (test/sim-close.test.ts) and of several tasks
// (test/sim-many.test.ts): every invariant is checked
// after each event, as in any run, and the test looks at Callboard's state
// between them.
import type { TestContext } from 'node:test';
import { onPausePoint } from '../../src/faults.ts';
import { attention, attentionText, type AttentionItem } from '../../src/view.ts';
import { one } from '../../src/store.ts';
import type { ClosingConfig } from './closing.ts';
import type { DevAct } from './developer.ts';
import { type Role, WELL_BEHAVED } from './harness.ts';
import { checkInvariants } from './invariants.ts';
import { type ManyConfig, manyLayout, manySetUp, NAMES, SHARED } from './many.ts';
import { describeEv, type Entry, type Ev, finish, type RunConfig, SimFailure, World } from './scheduler.ts';
import { setUp } from './setup.ts';
import { enterWorld, makePaths, removePaths, SimClock } from './world.ts';

const QUIET: ClosingConfig = { reopens: 9, dev: { abandon: 1, park: 1, ack: 1, byHand: 1 }, ignoreExit: 0, ownTurn: 1, litter: 0, stray: 0, gap: 0, passes: 9 };

/** What happens at the points Callboard waits at: at each point named, once; or as a function of the point. */
export type At = Record<string, Ev[]> | ((point: string) => Ev[]);

/** Several tasks for a test to drive: each workspace's session limit, and each task's workspace, with what else it has. */
export interface Several {
  limits: (number | null)[];
  /** The repository every workspace shares; left out, each has its own. */
  shared?: boolean;
  tasks: { ws: number; limit?: number; after?: number; cfg?: Partial<RunConfig> }[];
  guess?: ManyConfig['guess'];
}

interface Options { prFlow?: boolean; privateName?: string; findingsRounds?: number; advice?: RunConfig['advice']; closing?: Partial<ClosingConfig>; many?: Several }

/** A quiet run: nothing misbehaves, and nothing happens but what the test says. */
function configOf(o: Options): RunConfig {
  const mis = { ...WELL_BEHAVED };
  const cfg: RunConfig = {
    seed: 5, author: { harness: 'claude', mis }, reviewer: { harness: 'claude', mis }, findingsRounds: o.findingsRounds ?? 0, concurrency: 0,
    prFlow: o.prFlow ?? false, privateName: o.privateName ?? null, dev: { type: 1, draft: 0 }, maxEvents: 0, fairEvents: 0, closing: { ...QUIET, ...o.closing }, ...(o.advice ? { advice: o.advice } : {}),
  };
  if (!o.many) return cfg;
  const { limits, shared, tasks, guess } = o.many;
  return {
    ...cfg,
    many: {
      workspaces: limits.map((limit, i) => ({ name: NAMES[i]!, repo: shared ? SHARED : NAMES[i]!, limit })),
      tasks: tasks.map(({ cfg: own, ...x }) => ({ ...x, cfg: { ...cfg, ...own } })),
      events: { read: 1, try: 1, memory: 1, noStart: 1, force: 1 }, guess: guess ?? null,
    },
  };
}

/** The same configuration, for a run that replays a log written by hand. */
export const severalOf = (many: Several): RunConfig => configOf({ many });

export class Drive {
  readonly w: World;
  private readonly log: Entry[] = [];
  private readonly cfg: RunConfig;

  constructor(t: TestContext, o: Options = {}) {
    this.cfg = configOf(o);
    const paths = makePaths();
    const clock = new SimClock();
    const leave = enterWorld(paths, clock);
    t.after(() => {
      onPausePoint(null);
      this.w?.close();
      leave();
      removePaths(paths);
    });
    this.w = new World(this.cfg, paths, clock, o.many && manyLayout(this.cfg, paths));
    (o.many ? manySetUp : setUp)(this.w);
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
    this.judge();
  }

  /** Each session that took an /exit, exiting. */
  exits(): Ev[] {
    return this.w.tasks.flatMap((t) => (['author', 'reviewer'] as const).filter((who) => t.actorOf(who)?.queue[0]?.a === 'exit').map((who): Ev => ({ k: 'actor', who, ...t.on })));
  }

  private judge(vs = checkInvariants(this.w, true)): void {
    if (vs.length) throw new SimFailure(vs[0]!, this.cfg.seed, this.log, this.w.notes);
  }

  tick(at?: At): void {
    this.do({ k: 'tick' }, at);
  }

  /** on: the task it is about, by its place in the run's list. */
  dev(a: DevAct, at?: At, on = 0): void {
    this.do({ k: 'dev', a, ...(on ? { on } : {}) }, at);
  }

  /** The session goes on until it has nothing to do. */
  finishTurn(who: Role, on = 0): void {
    for (let i = 0; i < 40 && this.w.actorOf(who, on)?.ready; i++) this.do({ k: 'actor', who, ...(on ? { on } : {}) });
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
    return this.w.still(() => attention(this.w.ctx, 'acme')).filter((i) => i.task === this.w.taskId);
  }

  text(): string {
    return this.w.still(() => attentionText(this.w.ctx, 'acme')).replace(/\n\s+/g, ' ');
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
