// The seeded scheduler. It runs a pair task, or several, in a simulated world, picking
// each next event from a seeded pseudo-random stream: a watcher pass (the
// real tick), a session's step, a hook held in flight reaching the spool, a
// developer action, or a clock jump. Passes are whole: the scheduler
// interleaves between them, and inside a pass only where Callboard waits on
// the clock (sleepSync, the adapter's waits) or right after the adapter's
// Enter, where Callboard's process may be descheduled. There a session may
// take steps and held hooks may land, as they would while Callboard waits.
//
// Every run records its event log. Replaying a log runs the same events in
// the same order (an event that no longer applies is skipped), then goes on
// fairly until the task closes or nothing more happens. Invariants are
// checked after every event.
import { existsSync } from 'node:fs';
import { onPausePoint } from '../../src/faults.ts';
import { holderOf, TICK_LOCK } from '../../src/ticklock.ts';
import { spoolDir } from '../../src/paths.ts';
import { join } from 'node:path';
import { type DB } from '../../src/db.ts';
import { tick, type Ctx } from '../../src/engine.ts';
import { all, one, q } from '../../src/store.ts';
import type { LaunchCommand } from '../../src/adapters/types.ts';
import { Actor, type Fact, type HarnessKind, type Misbehavior, type Role, WELL_BEHAVED } from './harness.ts';
import { checkAtDelivery, checkInvariants, type Delivery, INVARIANTS, type InvariantName, stuckWorking, type Typed, type Violation } from './invariants.ts';
import { describeDev, devAct, devChoices, devEnabled, type DevAct } from './developer.ts';
import { Closing, type ClosingConfig } from './closing.ts';
import { describeMany, isMany, Many, type ManyConfig, type ManyEv, againstNobody, manyLayout, manySetUp } from './many.ts';
import { Rng } from './rng.ts';
import { setUp } from './setup.ts';
import { SimRuntime, type RuntimeHost } from './runtime.ts';
import { type Layout, oneTask, SimTask, type SimWorkspace, TaskHost } from './tasks.ts';
import { type CliResult, type Paths, SimClock, enterWorld, gitEnvAt, gitIn, makePaths, openWorldDb, removePaths, runCli, type Caller } from './world.ts';
import { advisorIds, memoryMakerIds } from '../../src/advisor.ts';

export interface RunConfig {
  seed: number;
  author: { harness: HarnessKind; mis: Misbehavior };
  reviewer: { harness: HarnessKind; mis: Misbehavior };
  /** Reviewer rounds with findings before the reviewer converges. */
  findingsRounds: number;
  /** Chance that a point where Callboard waits lets the world act. */
  concurrency: number;
  /** After convergence: PR body, approval, PR, merge, close. Without it the developer closes at convergence. */
  prFlow: boolean;
  /**
   * With prFlow: a name the developer marked private (privacy.names), on a
   * public origin, which the author's first draft holds and then rewrites
   * out when Callboard holds the push. Null: no names, a private origin.
   */
  privateName: string | null;
  /** With prFlow: the workspace has pr.draft-at-convergence on. Never drawn by configFor: withDrafts(cfg) turns it on. */
  drafts?: boolean;
  /**
   * With prFlow: the repository keeps an engineering journal, whose entry the
   * author closes once the PR is open, changing its text too this often. Never
   * drawn by configFor: withJournal(cfg) turns it on.
   */
  journal?: { text: number };
  /**
   * With prFlow: how often the author fixes a point of the advisor's, rather
   * than keep it, and how often it leaves the points unanswered. Never drawn
   * by configFor, whose authors keep every point: withAdvice(cfg) turns it on.
   */
  advice?: { fix: number; ignore: number };
  /** How likely the developer is to type a prompt, or leave a draft, at each event. */
  dev: { type: number; draft: number; revise?: number };
  /** Random events before the run goes on fairly. */
  maxEvents: number;
  /** Fair events after that, at most. */
  fairEvents: number;
  /**
   * A daily schedule beside the pair task, never drawn from a seed: its runs
   * queue at each due time and wait for the developer, who closes them
   * sooner or later, and pauses and resumes it; the clock also jumps half a
   * day at a time, so due times come and go while runs are open.
   */
  schedule?: boolean;
  /**
   * The developer closes, abandons, parks, and reopens the task at any
   * moment, sessions may stay on /exit, and invariant 5 is checked
   * (test/sim/closing.ts). Never drawn by configFor: closingFor(seed) adds it.
   */
  closing?: ClosingConfig;
  /** Several tasks in several workspaces (test/sim/many.ts). Never drawn by configFor: withMany(cfg) adds it. */
  many?: ManyConfig;
}

/** The sim's schedule: daily, ten minutes after the run starts (17:00 UTC). */
export const SIM_SCHEDULE = 'nightly';
const HALF_DAY = 12 * 3600_000;

/** A run's configuration, drawn from its seed: harnesses, misbehavior, and how the developer behaves. */
export function configFor(seed: number): RunConfig {
  const r = new Rng(seed).fork('config');
  const mis = (kind: HarnessKind): Misbehavior => {
    const bad = r.chance(0.7);
    if (!bad) return { ...WELL_BEHAVED };
    return {
      hookDelay: r.pick([0, 0, 0.1, 0.3]),
      replyBeforeHook: kind === 'claude' ? r.pick([0, 0, 0, 0, 0.1]) : 0,
      hookLoss: r.pick([0, 0, 0, 0, 0.02]),
      unsubmitted: r.pick([0, 0, 0.1]),
      slowSubmit: r.pick([0, 0, 0.2]),
      exitDialog: kind === 'claude' && r.chance(0.3),
      crash: r.pick([0, 0, 0, 0, 0.005]),
      ask: r.pick([0, 0.3, 0.6]),
      noVerdict: r.pick([0, 0, 0.2]),
    };
  };
  const ha: HarnessKind = r.pick(['claude', 'codex']);
  const hr: HarnessKind = r.pick(['claude', 'codex']);
  // Drawn apart, so the draws above stay what they were for every seed.
  const sub = new Rng(seed).fork('subagents');
  const withSubagents = (kind: HarnessKind, m: Misbehavior): Misbehavior => (kind === 'codex' ? { ...m, subagentTurnEnd: sub.pick([0, 0, 0.05, 0.2]) } : m);
  const author = { harness: ha, mis: withSubagents(ha, mis(ha)) };
  const reviewer = { harness: hr, mis: withSubagents(hr, mis(hr)) };
  // In the order the draws were always made: findingsRounds, concurrency, prFlow, dev.
  const findingsRounds = r.pick([0, 1, 1, 2]);
  const concurrency = r.pick([0, 0.1, 0.3, 0.6]);
  const prFlow = r.chance(0.5);
  const privacy = new Rng(seed).fork('privacy');
  return {
    seed,
    author,
    reviewer,
    findingsRounds,
    concurrency,
    prFlow,
    privateName: prFlow && privacy.chance(0.5) ? 'Zanzibar' : null,
    dev: { type: r.pick([0, 0, 0.05, 0.15]), draft: r.pick([0, 0, 0.05]) },
    maxEvents: 300,
    fairEvents: 400,
  };
}

/**
 * The run with draft PRs on: the PR flow, and in two runs of three a
 * developer who now and then has the author revise, so commits also reach a
 * draft no approval has. configFor cannot draw this: the setting changes what
 * the run does, so a draw would turn seeds already in use into other runs.
 */
export function withDrafts(cfg: RunConfig): RunConfig {
  const r = new Rng(cfg.seed).fork('drafts');
  return { ...cfg, prFlow: true, drafts: true, dev: { ...cfg.dev, revise: r.pick([0, 0.1, 0.3]) } };
}

/** The run with an engineering journal, whose close changes the entry's text too in one run of two; not drawn by configFor, as for withDrafts. */
export function withJournal(cfg: RunConfig): RunConfig {
  return { ...cfg, prFlow: true, journal: { text: 0.5 } };
}

/** The run whose author fixes, keeps, or ignores the advisor's points, before the developer is asked to approve the PR's text; not drawn by configFor, as for withDrafts. */
export function withAdvice(cfg: RunConfig): RunConfig {
  return { ...cfg, prFlow: true, advice: { fix: 0.6, ignore: 0.2 } };
}

/**
 * One event. `on` is the task it is about, by its place in the run's list, or
 * the workspace for its advisors and memory-maker; left out for the first, so
 * a run of one task logs what it always did.
 */
export type Ev =
  | { k: 'tick' }
  | { k: 'jump'; ms: number }
  | { k: 'actor'; who: Who; on?: number }
  | { k: 'hook'; who: Who; ev: string; on?: number }
  /** An idle session starts a turn of its own, as Claude Code does when a background command of its ends (cfg.closing). */
  | { k: 'own-turn'; who: Role; on?: number }
  | { k: 'dev'; a: DevAct; on?: number }
  | ManyEv;

/** One logged event, with the events that happened while Callboard waited inside it: [pause index, events]. */
export interface Entry {
  e: Ev;
  during?: [number, Ev[]][];
}

export function describeEv(e: Ev): string {
  const on = 'on' in e && e.on ? ` (${'who' in e && !isRole(e.who) ? 'workspace' : 'task'} ${e.on + 1})` : '';
  return whatHappens(e) + on;
}

function whatHappens(e: Ev): string {
  if (isMany(e)) return describeMany(e);
  switch (e.k) {
    case 'tick': return 'watcher pass';
    case 'jump': return `clock +${e.ms / 1000}s`;
    case 'actor': return `${e.who} step`;
    case 'hook': return `${e.who} ${e.ev} hook lands`;
    case 'own-turn': return `${e.who} starts a turn of its own`;
    case 'dev': return `developer: ${describeDev(e.a)}`;
  }
}

export function formatLog(log: Entry[], notes?: Map<number, string[]>): string {
  const lines: string[] = [];
  log.forEach((x, i) => {
    lines.push(`${String(i + 1).padStart(4)}. ${describeEv(x.e)}`);
    for (const [p, evs] of x.during ?? []) for (const e of evs) lines.push(`        (while Callboard waits, pause ${p}) ${describeEv(e)}`);
    for (const n of notes?.get(i) ?? []) lines.push(`        ${n}`);
  });
  return lines.join('\n');
}

export class SimFailure extends Error {
  readonly inv: InvariantName;
  readonly log: Entry[];
  readonly seed: number;
  constructor(v: Violation, seed: number, log: Entry[], notes: Map<number, string[]>) {
    super(`${INVARIANTS[v.inv]}\n  ${v.text}\nseed ${seed}; event log (${log.length} events):\n${formatLog(log, notes)}`);
    this.inv = v.inv;
    this.log = log;
    this.seed = seed;
  }
}

export interface RunResult {
  seed: number;
  cfg: RunConfig;
  log: Entry[];
  failure: SimFailure | null;
  /** closed: the developer closed the task, or every one; converged: one converged and stayed open; stalled: neither, and nothing more happened. */
  outcome: 'closed' | 'converged' | 'stalled';
  why: string;
  ms: number;
  /** What Callboard and the developer's commands printed, by event. */
  notes: Map<number, string[]>;
  /** How many of each kind of event Callboard logged, and of each thing the world did: what the run exercised. */
  kinds: Record<string, number>;
  /** Set when a session idle at its prompt was still held to be working when the run ended (see stuckWorking). */
  stuck: string | null;
  /** With cfg.many: when each event of the log began. */
  times?: number[];
  /** With cfg.many.guess: what the guessing workspace's sessions observed, in order. */
  seen?: string[];
}

/**
 * The sessions that act: the task's author and reviewer; its workspace's
 * advisor pool, whose sessions brief once the task converges (in the slot a
 * briefing started, or one on standby); and the workspace's memory-maker,
 * which writes the advisors' proposals into the memory.
 */
type Seat = 'advisor' | 'advisor-2' | 'advisor-3' | 'memory';
type Who = Role | Seat;
const ROLES: Role[] = ['author', 'reviewer'];
const SEATS: Seat[] = ['advisor', 'advisor-2', 'advisor-3', 'memory'];
const isRole = (who: Who): who is Role => who === 'author' || who === 'reviewer';

export class World implements RuntimeHost {
  readonly cfg: RunConfig;
  readonly paths: Paths;
  readonly clock: SimClock;
  readonly runtime: SimRuntime;
  readonly db: DB;
  readonly ctx: Ctx;
  readonly workspaces: SimWorkspace[];
  readonly tasks: SimTask[] = [];
  readonly many: Many | null;
  /** What happens at each point Callboard waits, when a test drives the run itself (test/sim/drive.ts). */
  script: ((point: string) => Ev[]) | null = null;
  private readonly root: Rng;
  private readonly sched: Rng;
  readonly actors: Actor[] = [];
  // What happened, for the invariants and the developer.
  readonly deliveries: Delivery[] = [];
  readonly typed: Typed[] = [];
  /** Threads of Codex subagents whose turn ends reached the spool: never the session's own. */
  readonly subagentThreads = new Set<string>();
  readonly releases: { participant: string; seq: number }[] = [];
  readonly resends: { h: number; seq: number }[] = [];
  readonly drafts = new Set<string>();
  judged = 0;
  /** Watcher passes so far. */
  passes = 0;
  private n = 0;
  /** Where Callboard last read the spool: the start of the current pass or developer command. */
  private knownSeq = 0;
  /** Where Callboard last read the spool: what it can know of the hooks is what reached the spool before this. */
  known(): number {
    return this.knownSeq;
  }
  // The event being applied, and the pauses inside it.
  private current: Entry | null = null;
  private replayDuring: Map<number, Ev[]> | null = null;
  private pauses = 0;
  private depth = 0;
  private fair = false;
  readonly notes = new Map<number, string[]>();
  /** The advisor's notes seeded in the developer's own words, before any change: the memory invariant starts from these. */
  readonly developerNotes = new Set<number>();
  private at = 0;

  constructor(cfg: RunConfig, paths: Paths, clock: SimClock, layout: Layout = oneTask(cfg, paths)) {
    this.cfg = cfg;
    this.paths = paths;
    this.clock = clock;
    this.root = new Rng(cfg.seed);
    this.sched = this.root.fork('scheduler');
    this.runtime = new SimRuntime(this);
    this.db = openWorldDb();
    this.ctx = { db: this.db, adapter: this.runtime, out: (l) => this.note(`  callboard: ${l}`) };
    this.workspaces = layout.workspaces;
    for (const spec of layout.tasks) {
      const t = new SimTask(this, this.tasks.length, spec);
      this.tasks.push(t);
      t.gh.template();
      if (t.cfg.closing) t.closing = new Closing(t, t.cfg.closing);
    }
    this.many = cfg.many ? new Many(this, cfg.many) : null;
    this.clock.onSleep = () => this.pause('sleep');
    if (this.closings.length) onPausePoint((p) => this.pause(p));
  }

  // ------------------------------------------------------------ the first task, which a run of one is about

  get first(): SimTask { return this.tasks[0]!; }
  get taskId(): string { return this.first.id; }
  get closing(): Closing | null { return this.first.closing; }
  snapshot(): ReturnType<SimTask['snapshot']> { return this.first.snapshot(); }

  get closings(): Closing[] {
    return this.tasks.flatMap((t) => t.closing ?? []);
  }

  /** The task a participant is the author or the reviewer of. */
  taskOf(participant: string): SimTask | undefined {
    return this.tasks.find((t) => ROLES.some((who) => participant === `${t.id}.${who}`));
  }

  /** How many things happened so far: what a reading of the state is kept for. */
  now(): number {
    return this.n;
  }

  seq(): number {
    return ++this.n;
  }

  note(s: string): void {
    const list = this.notes.get(this.at) ?? [];
    list.push(s);
    this.notes.set(this.at, list);
  }

  // ------------------------------------------------------------ hosts

  rng(label: string): Rng {
    return this.root.fork(label);
  }

  spawn(ref: string, launchId: number, cmd: LaunchCommand): Actor {
    const participant = cmd.env['CALLBOARD_PARTICIPANT'] ?? '';
    const role = participant.split('.').pop();
    // An advisor or a memory-maker acts on any task of its workspace, and a schedule's worker on its own: they read nothing of the host's that is a task's.
    const own = this.taskOf(participant);
    const t = own ?? this.tasks.find((x) => participant.startsWith(`advisor-${x.workspace.name}`)) ?? this.first;
    this.many?.starting(participant, cmd.argv.at(-1)!, cmd.cwd);
    const a = new Actor(new TaskHost(t), ref, launchId, cmd, role === 'reviewer' ? t.cfg.reviewer.mis : role === 'advisor' ? WELL_BEHAVED : t.cfg.author.mis);
    if (own?.closing) {
      const c = own.closing.cfg;
      a.closing = { rng: this.rng(`closing-L${launchId}`), litter: c.litter, stray: c.stray };
      a.ignoreExit = a.closing.rng.chance(c.ignoreExit);
      own.closing.wrote(a.cwd);
    }
    this.actors.push(a);
    return a;
  }

  cli(argv: string[], o: { cwd: string; caller: Caller; stdin?: string }): CliResult {
    if (!this.many) return runCli(argv, { ...o, adapter: this.runtime });
    const version = () => one<{ data_version: number }>(this.db, 'PRAGMA data_version')!.data_version;
    const before = version();
    const r = runCli(argv, { ...o, adapter: this.runtime });
    this.many.lanes.ran(o, argv, r, version() !== before);
    return r;
  }

  /** Where a session runs its commands: its worktree, or the folder that held it once it is gone. */
  cwdOf(a: Actor): string {
    return existsSync(a.cwd) ? a.cwd : this.first.repo.path;
  }

  /** Callboard ends a session, by the means named. */
  ending(actor: Actor, how: string): void {
    this.many?.ending(actor, how);
  }

  git(cwd: string, args: string[]): string {
    return gitIn(cwd, args, gitEnvAt(this.clock));
  }

  /** Reads Callboard's state as it is now: no reading of the clock moves the run on, and no wait lets the world act. */
  still<T>(f: () => T): T {
    const { t, onSleep } = this.clock;
    this.clock.onSleep = null;
    try {
      return f();
    } finally {
      this.clock.t = t;
      this.clock.onSleep = onSleep;
    }
  }

  /** Things the world did, counted: hooks lost or held, prompts left in an input box, dialogs, crashes. */
  readonly counts: Record<string, number> = {};

  count(what: string): void {
    this.counts[what] = (this.counts[what] ?? 0) + 1;
  }

  private readonly lost = new Map<string, number>();

  /** How many hooks of the session were lost. */
  lostHooks(ref: string): number {
    return this.lost.get(ref) ?? 0;
  }

  /** What a session did; t is the task its world is of. */
  fact(f: Fact, t: SimTask): void {
    const seq = this.seq();
    if (f.k === 'hook' && f.lost) {
      this.count('hook-lost');
      this.lost.set(f.ref, (this.lost.get(f.ref) ?? 0) + 1);
    }
    if (f.k === 'received' && f.typed) this.count('typed-prompt');
    if (f.k === 'hook') this.note(`  ${f.ref.replace(/^cb[0-9a-f]{4}-demo-1-/, '')}: ${f.event} hook ${f.lost ? 'lost' : 'reached the spool'}`);
    if (f.k === 'received') this.note(`  ${f.ref.replace(/^cb[0-9a-f]{4}-demo-1-/, '')} took a prompt${f.handoff ? ` (H${f.handoff})` : f.typed ? ' typed by the developer' : ''}`);
    if (f.k === 'hook' && !f.lost) {
      for (const id of f.typed) {
        const t = this.typed.find((x) => x.id === id);
        if (t && t.spooledSeq === null) t.spooledSeq = seq;
      }
    }
    if (f.k === 'submit') t.submits.push({ ...f, seq });
    if (f.k === 'hook' && f.thread && !f.lost) this.subagentThreads.add(f.thread);
  }

  newTyped(ref: string, launchId: number, participant: string, _text: string): number {
    const id = this.typed.length + 1;
    this.typed.push({ id, seq: this.seq(), ref, launchId, participant, spooledSeq: null });
    return id;
  }

  delivering(ref: string, actor: Actor, text: string): { done: (accepted: boolean) => void } {
    const handoff = /\[callboard handoff H(\d+)\]/.exec(text);
    const d: Delivery = {
      seq: this.seq(), ref, launchId: actor.launchId, participant: actor.caller.participant, text,
      handoff: handoff ? Number(handoff[1]) : null, knownSeq: this.knownSeq, inputBefore: actor.input, accepted: false, problems: [],
    };
    this.deliveries.push(d);
    checkAtDelivery(this, d, actor);
    for (const c of this.closings) c.delivering(d);
    if (text === '/exit') this.many?.ending(actor, '/exit was typed into');
    else this.many?.delivering(actor, text, d.handoff);
    return { done: (ok) => (d.accepted = ok) };
  }

  /** A point where Callboard waits: the world may act meanwhile. */
  pause(point: string): void {
    // Inside an event that happens while Callboard waits, only a pass waits in its turn: the sessions go on there too.
    if (!this.current || this.depth > (this.passInside ? 1 : 0)) return;
    const idx = this.pauses++;
    const applied: Ev[] = [];
    this.depth++;
    try {
      if (this.script) {
        for (const e of this.script(point)) {
          if (!this.enabled(e)) throw new Error(`the test asked for "${describeEv(e)}" at ${point}, which cannot happen now`);
          this.apply(e);
          applied.push(e);
        }
      } else if (this.replayDuring) {
        for (const e of this.replayDuring.get(idx) ?? []) {
          if (this.enabled(e) && (e.k !== 'tick' || this.mayPass())) {
            this.apply(e);
            applied.push(e);
          }
        }
      } else if (this.fair) {
        const e = this.concurrentChoices()[0]?.x;
        if (e) {
          this.apply(e);
          applied.push(e);
        }
      } else if (this.sched.chance(point === 'close-checked' ? Math.max(this.cfg.concurrency, ...this.closings.map((c) => c.cfg.gap)) : this.cfg.concurrency)) {
        for (let i = this.sched.range(1, 3); i > 0; i--) {
          const choices = this.concurrentChoices();
          if (this.mayPass()) choices.push({ w: 3, x: { k: 'tick' } });
          if (!choices.length) break;
          const e = this.sched.weighted(choices);
          this.apply(e);
          applied.push(e);
        }
      }
    } finally {
      this.depth--;
    }
    if (applied.length) (this.current.during ??= []).push([idx, applied]);
  }

  /** A watcher pass is running inside a close of the developer's. */
  private passInside = false;

  /** Whether a watcher pass can run where Callboard waits: inside a close of the developer's, which waits without the tick lock. */
  private mayPass(): boolean {
    return !this.passInside && this.closings.some((c) => c.mayPass()) && holderOf(TICK_LOCK) === null;
  }

  // ------------------------------------------------------------ the developer's commands

  /** What the developer's last command printed. */
  printed = '';

  /** Runs a command of the developer's, in the repository of the task it is about. */
  dev(argv: string[], t: SimTask = this.first): CliResult {
    this.knownSeq = this.seq();
    const done = t.closing?.command(argv);
    if (this.many) this.many.limits.forced = argv.includes('--force');
    const r = runCli(argv, { cwd: t.repo.path, adapter: this.runtime, db: this.db });
    done?.(r.code);
    if (this.many) this.many.limits.forced = false;
    this.printed = r.out;
    this.note(`  $ callboard ${argv.join(' ')} → ${r.code}${r.code ? `:\n${r.out.trim().split('\n').map((l) => `      ${l}`).join('\n')}` : ''}`);
    return r;
  }

  release(participant: string): void {
    this.releases.push({ participant, seq: this.seq() });
    this.dev(['release', participant]);
  }

  resend(h: number): void {
    this.resends.push({ h, seq: this.seq() });
    this.dev(['handoff', 'resolve', `H${h}`, '--resend']);
  }

  received(h: number): boolean {
    return this.actors.some((a) => a.received.has(h));
  }

  /** The participant a session that acts is: of the task, or for an advisor or a memory-maker the workspace, at this place. */
  participantOf(who: Who, on = 0): string {
    if (isRole(who)) return `${this.tasks[on]!.id}.${who}`;
    const { name } = this.workspaces[on]!;
    return who === 'memory' ? memoryMakerIds(name).participant : advisorIds(name, Number(who.split('-')[1] ?? 1)).participant;
  }

  actorOf(who: Who, on = 0): Actor | undefined {
    const launch = q.latestLaunch(this.db, this.participantOf(who, on));
    return launch ? this.actors.find((a) => a.launchId === launch.id) : undefined;
  }

  /** Every session that may act, in order: each task's pair, then each workspace's advisors and memory-maker. */
  private seats(): { who: Who; on?: number }[] {
    const at = (who: Who, n: number) => ({ who, ...(n ? { on: n } : {}) });
    return [...this.tasks.flatMap((t) => ROLES.map((who) => at(who, t.n))), ...this.workspaces.flatMap((x) => SEATS.map((who) => at(who, x.n)))];
  }

  // ------------------------------------------------------------ events

  private concurrentChoices(): { w: number; x: Ev }[] {
    const out: { w: number; x: Ev }[] = [];
    for (const at of this.seats()) {
      if (this.actorOf(at.who, at.on)?.ready) out.push({ w: 4, x: { k: 'actor', ...at } });
      for (const ev of this.inflightEvents(at.who, at.on)) out.push({ w: 2, x: { k: 'hook', who: at.who, ev, ...(at.on ? { on: at.on } : {}) } });
    }
    for (const t of this.tasks) {
      const w = t.cfg.closing?.ownTurn;
      if (w && !this.fair) for (const who of ROLES) if (t.actorOf(who)?.canOwnTurn) out.push({ w, x: { k: 'own-turn', who, ...t.on } });
    }
    return out;
  }

  private inflightEvents(who: Who, on?: number): string[] {
    const id = this.participantOf(who, on);
    const evs = this.actors.filter((a) => a.caller.participant === id).flatMap((a) => a.inflight.map((h) => h.event));
    return [...new Set(evs)];
  }

  /** The last top-level event was a pass in which nothing else happened: another at once would change nothing. */
  quietTick = false;

  choices(): { w: number; x: Ev }[] {
    const out: { w: number; x: Ev }[] = [{ w: this.quietTick ? 0 : 3, x: { k: 'tick' } }];
    out.push({ w: 0.4, x: { k: 'jump', ms: this.sched.pick([1000, 5000, 30_000, 61_000, 300_000]) } });
    if (this.cfg.schedule) out.push({ w: 1, x: { k: 'jump', ms: HALF_DAY } });
    // Past the 15 minutes that a question waits for the advisor, while it still reads.
    if (this.tasks.some((t) => t.cfg.advice) && one(this.db, "SELECT 1 FROM questions WHERE status = 'waiting' AND advice IN ('advisor', 'check')")) out.push({ w: 0.3, x: { k: 'jump', ms: 16 * 60_000 } });
    out.push(...this.concurrentChoices());
    if (this.many) out.push(...this.many.choices(this.sched));
    for (const t of this.tasks) for (const c of devChoices(t, false)) out.push({ w: c.w, x: { k: 'dev', a: c.x, ...t.on } });
    return out;
  }

  enabled(e: Ev): boolean {
    const on = ('on' in e && e.on) || 0;
    if (on >= Math.max(this.tasks.length, this.workspaces.length)) return false;
    if (isMany(e)) return !!this.many?.enabled(e);
    switch (e.k) {
      case 'tick':
      case 'jump':
        return true;
      case 'actor':
        return !!this.actorOf(e.who, on)?.ready;
      case 'hook':
        return this.inflightEvents(e.who, on).includes(e.ev);
      case 'own-turn':
        return !!this.tasks[on]!.closing && !!this.actorOf(e.who, on)?.canOwnTurn;
      case 'dev':
        return devEnabled(this.tasks[on]!, e.a);
    }
  }

  apply(e: Ev): void {
    const cs = this.closings;
    if (!cs.length) return this.act(e);
    const by = cs.map((c) => c.by);
    const nested = e.k === 'tick' && this.depth > 0;
    if (nested) this.passInside = true;
    for (const c of cs) {
      if (e.k === 'tick') c.beforePass();
      if (e.k === 'tick' || e.k === 'dev') c.by = e.k === 'tick' ? 'watcher' : 'developer';
    }
    try {
      this.act(e);
      for (const c of cs) c.after(e.k === 'tick');
    } finally {
      cs.forEach((c, i) => (c.by = by[i]!));
      if (nested) this.passInside = false;
    }
  }

  private act(e: Ev): void {
    if (isMany(e)) return this.many!.act(e);
    switch (e.k) {
      case 'tick': {
        this.knownSeq = this.seq();
        // A pass ingests the spool first, before anything in it can change the thread.
        const waiting = this.tasks.map((t) => {
          const submits = t.submits.filter((x) => x.roundsAtIngest === undefined && existsSync(join(spoolDir(), x.spool)));
          return { t, submits, rounds: submits.length ? t.thread().length : 0, open: !t.closedAt };
        });
        const from = this.clock.t;
        tick(this.ctx);
        this.passes++;
        for (const { t, submits, rounds, open } of waiting) {
          if (open && !t.closedAt) t.passedAt = from;
          for (const x of submits) if (!existsSync(join(spoolDir(), x.spool))) x.roundsAtIngest = rounds;
        }
        return;
      }
      case 'jump':
        this.clock.advance(e.ms);
        return;
      case 'actor':
        this.actorOf(e.who, e.on)!.step();
        return;
      case 'hook':
        for (const a of this.actors) if (a.caller.participant === this.participantOf(e.who, e.on) && a.deliverHook(e.ev)) return;
        return;
      case 'own-turn':
        this.actorOf(e.who, e.on)!.ownTurn();
        return;
      case 'dev':
        devAct(this.tasks[e.on ?? 0]!, e.a);
    }
  }

  /** Applies a top-level event, recording what happened while Callboard waited inside it. */
  top(entry: Entry, replay: boolean): void {
    this.current = entry;
    this.pauses = 0;
    this.replayDuring = replay ? new Map(entry.during ?? []) : null;
    if (replay) delete entry.during;
    try {
      this.many?.before(entry.e);
      this.apply(entry.e);
      this.many?.after(entry.e, describeEv(entry.e));
      // Each event begins on a whole second, so a few more readings of the clock inside it do not reach the next second (againstNobody).
      if (this.many) this.clock.t = Math.ceil(this.clock.t / 1000) * 1000;
    } finally {
      this.current = null;
      this.replayDuring = null;
    }
    this.quietTick = entry.e.k === 'tick' && !entry.during?.length;
  }

  /** The fair next event: sessions first, then held hooks, then the developer's needed actions, then a pass. */
  fairNext(round: number): Ev {
    const first = this.many?.fairFirst();
    if (first) return first;
    for (const at of this.seats()) if (this.actorOf(at.who, at.on)?.ready) return { k: 'actor', ...at };
    for (const at of this.seats()) for (const ev of this.inflightEvents(at.who, at.on)) return { k: 'hook', who: at.who, ev, ...(at.on ? { on: at.on } : {}) };
    // The tasks the developer has something to do on take turns, so one whose action changes nothing holds up no other.
    const dev = this.tasks.flatMap((t) => devChoices(t, true).slice(0, 1).map((c): Ev => ({ k: 'dev', a: c.x, ...t.on })));
    if (round % 2 === 1 && dev.length) return dev[((round - 1) / 2) % dev.length]!;
    if (round % 7 === 6) return { k: 'jump', ms: 61_000 };
    return { k: 'tick' };
  }

  /** Whether the run is over: nothing more is to happen on any task (SimTask.over). */
  over(): boolean {
    return this.tasks.every((t) => t.over(this.fair));
  }

  setFair(on: boolean): void {
    this.fair = on;
  }

  setAt(i: number): void {
    this.at = i;
  }

  /** A summary of Callboard's state: when it stops changing in fair mode, the run is over. */
  fingerprint(): string {
    const h = all(this.db, 'SELECT id, status, hold_reason FROM handoffs ORDER BY id');
    const p = one(this.db, 'SELECT COUNT(*) AS n, MAX(id) AS id FROM predictions');
    const l = all(this.db, 'SELECT id, status FROM launches ORDER BY id');
    const qs = all(this.db, 'SELECT id, status FROM questions ORDER BY id');
    const t = this.tasks.map((x) => x.closedAt);
    const ps = all(this.db, 'SELECT id, status, state FROM participants ORDER BY id');
    const mem = all(this.db, 'SELECT id, status FROM advisor_proposals ORDER BY id');
    const pool = all(this.db, 'SELECT participant, item, launch_id FROM advisor_sessions ORDER BY participant');
    return JSON.stringify([h, p, l, qs, t, ps, mem, pool, this.actors.map((a) => [a.alive, a.queue.length, a.inflight.length, a.input])]);
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

/** Runs one simulation: from its seed, or by replaying a log. Never throws for an invariant: the result carries the failure. */
export function runSim(cfg: RunConfig, opts: { replay?: Entry[]; times?: number[]; keep?: boolean; fairEvents?: number } = {}): RunResult {
  const t0 = Date.now();
  const paths = makePaths();
  const clock = new SimClock();
  const leave = enterWorld(paths, clock);
  let w: World | null = null;
  const log: Entry[] = [];
  let failure: SimFailure | null = null;
  let outcome: RunResult['outcome'] = 'stalled';
  let why = '';
  const kinds: Record<string, number> = {};
  let stuck: string | null = null;
  const times: number[] = [];
  try {
    w = new World(cfg, paths, clock, cfg.many && manyLayout(cfg, paths));
    {
      (cfg.many ? manySetUp : setUp)(w);
      const check = (i: number, e: Ev) => {
        const v = checkInvariants(w!, e.k !== 'jump');
        if (v.length) failure = new SimFailure(v[0]!, cfg.seed, log, w!.notes);
        // After a pass Callboard has read every hook in the spool: a session it still holds working is stuck.
        if (!stuck && e.k === 'tick') {
          const s = stuckWorking(w!);
          if (s) stuck = `after event ${i + 1}: ${s}`;
        }
        return !v.length;
      };
      const step = (entry: Entry, replay: boolean): boolean => {
        w!.setAt(log.length);
        clock.t = opts.times?.[log.length] ?? clock.t;
        times.push(clock.t);
        log.push(entry);
        try {
          w!.top(entry, replay);
        } catch (e) {
          failure = new SimFailure({ inv: 'simulator', text: `event ${log.length} (${describeEv(entry.e)}) threw: ${(e as Error).stack ?? String(e)}` }, cfg.seed, log, w!.notes);
          return false;
        }
        return check(log.length - 1, entry.e);
      };
      let ok = true;
      if (opts.replay) {
        for (const x of opts.replay) {
          if (!w.enabled(x.e)) continue;
          const copy: Entry = JSON.parse(JSON.stringify(x));
          if (!(ok = step(copy, true))) break;
          if (w.over()) break;
        }
      } else {
        for (let i = 0; i < cfg.maxEvents && ok && !w.over(); i++) {
          const e = w['sched'].weighted(w.choices());
          ok = step({ e }, false);
        }
        if (ok && w.many) ok = step({ e: { k: 'sweep' } }, false);
      }
      if (ok) w.setFair(true);
      if (ok && !w.over()) {
        let quiet = 0;
        let last = w.fingerprint();
        for (let i = 0; i < (opts.fairEvents ?? cfg.fairEvents) && ok && !w.over(); i++) {
          ok = step({ e: w.fairNext(i) }, false);
          const fp = w.fingerprint();
          quiet = fp === last ? quiet + 1 : 0;
          last = fp;
          if (quiet >= 12 && !w.tasks.some((t) => t.gh.mergeUnseen())) break;
        }
      }
      if (ok && w.closings.length) {
        const v = finish(w);
        if (v.length) failure = new SimFailure(v[0]!, cfg.seed, log, w.notes);
      }
      ({ outcome, why } = outcomeOf(w));
      if (stuck) kinds['sim:stuck-working'] = 1;
      for (const r of all<{ kind: string; n: number }>(w.db, 'SELECT kind, COUNT(*) AS n FROM events GROUP BY kind')) kinds[r.kind] = r.n;
      for (const [k, n] of Object.entries(w.counts)) kinds[`sim:${k}`] = n;
    }
  } finally {
    onPausePoint(null);
    w?.close();
    leave();
    if (!opts.keep) removePaths(paths);
  }
  const r: RunResult = { seed: cfg.seed, cfg, log, failure, outcome, why, ms: Date.now() - t0, notes: w?.notes ?? new Map(), kinds, stuck, ...(w?.many ? { seen: w.many.lanes.seen, times } : {}) };
  return cfg.many ? againstNobody(cfg, r) : r;
}

/** Past park-timeout, two more passes, and invariant 5 at the end of the run: outside the event log, since every run ends so. */
export function finish(w: World): Violation[] {
  w.clock.advance(601_000);
  for (let i = 0; i < 2; i++) w.top({ e: { k: 'tick' } }, false);
  for (const c of w.closings) c.atEnd();
  return checkInvariants(w, true);
}

/** How the run ended: one open task that has not converged stalls it, whatever became of the others. */
export function outcomeOf(w: World): { outcome: RunResult['outcome']; why: string } {
  const open = w.tasks.filter((t) => !t.closedAt);
  const standing = open.find((t) => t.snapshot()?.prediction.next !== 'converged');
  const left = standing ?? open[0];
  const snap = (left ?? w.first).snapshot();
  const why = `${w.many && left ? `${left.id}: ` : ''}${snap ? `${snap.prediction.next}: ${snap.prediction.reason}` : 'no snapshot'}${standing ? stallWhy(standing) : ''}`;
  return { outcome: !left ? 'closed' : standing ? 'stalled' : 'converged', why };
}

/** What a stalled run's handoffs wait on. */
function stallWhy(t: SimTask): string {
  const held = all<{ id: number; kind: string; status: string; hold_reason: string | null }>(t.w.db,
    "SELECT id, kind, status, hold_reason FROM handoffs WHERE task_id = ? AND status IN ('pending', 'uncertain', 'sending')", t.id);
  const crashed = t.w.counts['crash'] ? '; a session crashed mid-turn' : '';
  return (held.length ? `; ${held.map((h) => `H${h.id} ${h.kind} ${h.status}${h.hold_reason ? ` (${h.hold_reason})` : ''}`).join('; ')}` : '') + crashed;
}
