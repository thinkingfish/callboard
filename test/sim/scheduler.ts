// The seeded scheduler. It runs one pair task in a simulated world, picking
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
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { onPausePoint } from '../../src/faults.ts';
import { holderOf, TICK_LOCK } from '../../src/ticklock.ts';
import { spoolDir } from '../../src/paths.ts';
import { join } from 'node:path';
import { type DB } from '../../src/db.ts';
import { taskSnapshot, tick, type Ctx } from '../../src/engine.ts';
import { readThread, type Round } from '../../src/core/thread.ts';
import { all, one, q } from '../../src/store.ts';
import type { LaunchCommand } from '../../src/adapters/types.ts';
import { Actor, type ActorHost, type Fact, type HarnessKind, type Misbehavior, type Role, WELL_BEHAVED } from './harness.ts';
import { checkAtDelivery, checkInvariants, type Delivery, INVARIANTS, type InvariantName, stuckWorking, type Typed, type Violation } from './invariants.ts';
import { describeDev, devAct, devChoices, devEnabled, type DevAct } from './developer.ts';
import { Closing, type ClosingConfig } from './closing.ts';
import { Rng } from './rng.ts';
import { Progress, type ProgressConfig } from './progress.ts';
import { describeSilence, Silence, type SilenceConfig, type SilenceEv } from './silence.ts';
import type { SimGithub } from './github.ts';
import type { SimTmux } from './tmuxserver.ts';
import { SimRuntime, type RuntimeHost } from './runtime.ts';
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
  /** tmux and GitHub that stop answering (test/sim/silence.ts). Never drawn by configFor: withSilence(cfg) adds it. */
  silence?: SilenceConfig;
  /** Main moves on, and the author rebases (test/sim/progress.ts). Never drawn by configFor: withProgress(cfg) adds it. */
  progress?: ProgressConfig;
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

export type Ev =
  | { k: 'tick' }
  | { k: 'jump'; ms: number }
  | { k: 'actor'; who: Who }
  | { k: 'hook'; who: Who; ev: string }
  /** An idle session starts a turn of its own, as Claude Code does when a background command of its ends (cfg.closing). */
  | { k: 'own-turn'; who: Role }
  | { k: 'dev'; a: DevAct }
  | SilenceEv;

/** One logged event, with the events that happened while Callboard waited inside it: [pause index, events]. */
export interface Entry {
  e: Ev;
  during?: [number, Ev[]][];
}

export function describeEv(e: Ev): string {
  switch (e.k) {
    case 'tick': return 'watcher pass';
    case 'jump': return `clock +${e.ms / 1000}s`;
    case 'actor': return `${e.who} step`;
    case 'hook': return `${e.who} ${e.ev} hook lands`;
    case 'own-turn': return `${e.who} starts a turn of its own`;
    case 'dev': return `developer: ${describeDev(e.a)}`;
    default: return describeSilence(e);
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
  /** closed: the developer closed the task; converged: it converged, and its PR is ready; told: it stopped, and attention says why; stalled: it failed. */
  outcome: 'closed' | 'converged' | 'told' | 'stalled';
  why: string;
  ms: number;
  /** What Callboard and the developer's commands printed, by event. */
  notes: Map<number, string[]>;
  /** How many of each kind of event Callboard logged, and of each thing the world did: what the run exercised. */
  kinds: Record<string, number>;
  /** Set when a session idle at its prompt was still held to be working when the run ended (see stuckWorking). */
  stuck: string | null;
}

/**
 * The scripted GitHub: one PR at a time, opened by Callboard (gh pr create,
 * which the scripted gh records in created), its head wherever Callboard
 * pushed origin/feat/demo, and merged by the simulator.
 */
class SimGh {
  private readonly w: World;
  private n = 0;
  private pr: { n: number; branch: string; state: 'OPEN' | 'MERGED'; merge: string | null } | null = null;
  constructor(w: World) {
    this.w = w;
  }

  /** Takes in a PR the scripted gh opened since, and tells gh the number of the next. */
  private adopt(): void {
    const created = join(this.w.paths.ghDir, 'created');
    const n = existsSync(created) ? Number(readFileSync(created, 'utf8').trim()) : 0;
    if (n && n !== this.pr?.n) {
      this.pr = { n, branch: 'feat/demo', state: 'OPEN', merge: null };
      this.n = n;
      this.write();
    }
    writeFileSync(join(this.w.paths.ghDir, 'next'), String(this.n + 1));
  }

  /** The file gh pr create copies: an open PR whose head gh reads from origin when asked. */
  template(): void {
    writeFileSync(join(this.w.paths.ghDir, 'pr-template.json'), JSON.stringify(this.json('OPEN', null)));
    this.adopt();
  }

  open(): { n: number } | null {
    this.adopt();
    return this.pr?.state === 'OPEN' ? this.pr : null;
  }

  /** Whether the PR merged and no poll saw it yet: the next may be due minutes later. */
  mergeUnseen(): boolean {
    return this.pr?.state === 'MERGED' && !one(this.w.db, "SELECT 1 FROM prs WHERE task_id = ? AND state = 'MERGED'", this.w.taskId);
  }

  /** Whether the open PR is a draft, which GitHub does not merge. */
  draft(): boolean {
    return !!this.text()?.isDraft;
  }

  /** What the commands that wrote the PR left of it on GitHub. */
  text(): { title: string; body: string; isDraft: boolean } | null {
    const f = join(this.w.paths.ghDir, `text-${this.pr?.n}.json`);
    return existsSync(f) ? JSON.parse(`{${readFileSync(f, 'utf8')}}`) : null;
  }

  /** Merges the PR's head (origin/feat/demo, as Callboard pushed it) into main, as GitHub's merge button does. */
  merge(): void {
    this.adopt();
    if (!this.pr || this.pr.state !== 'OPEN') return;
    const env = gitEnvAt(this.w.clock);
    const head = gitIn(this.w.paths.repo, ['rev-parse', `refs/remotes/origin/${this.pr.branch}`]);
    // GitHub's main never had what only the local one holds, as an old draft merged by hand: where the two conflict, the PR's side stands.
    gitIn(this.w.paths.repo, ['merge', '--no-ff', '-q', '-X', 'theirs', '-m', `Merge pull request #${this.pr.n}`, head], env);
    this.pr.merge = gitIn(this.w.paths.repo, ['rev-parse', 'HEAD']);
    this.pr.state = 'MERGED';
    this.write();
  }

  private json(state: 'OPEN' | 'MERGED', merge: string | null): Record<string, unknown> {
    return {
      state, mergedAt: state === 'MERGED' ? this.w.clock.iso() : null, mergeCommit: merge ? { oid: merge } : null,
      headRefOid: '@ORIGIN@', headRefName: 'feat/demo', headRepository: { name: 'demo' }, headRepositoryOwner: { login: 'acme' }, mergeable: 'MERGEABLE', reviewDecision: '',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/demo/actions/runs/1/job/1' }],
      latestReviews: [], comments: [],
    };
  }

  private write(): void {
    const p = this.pr!;
    // The file gh reads; written whole, so a poll never sees half of it.
    const path = join(this.w.paths.ghDir, `pr-${p.n}.json`);
    writeFileSync(`${path}.tmp`, JSON.stringify(this.json(p.state, p.merge)));
    renameSync(`${path}.tmp`, path);
  }
}

/**
 * The sessions that act: the task's author and reviewer; its workspace's
 * advisor pool, whose sessions brief once the task converges (in the slot a
 * briefing started, or one on standby); and the workspace's memory-maker,
 * which writes the advisors' proposals into the memory.
 */
type Who = Role | 'advisor' | 'advisor-2' | 'advisor-3' | 'memory';
const ROLES: Who[] = ['author', 'reviewer', 'advisor', 'advisor-2', 'advisor-3', 'memory'];

export class World implements RuntimeHost, ActorHost {
  readonly cfg: RunConfig;
  readonly paths: Paths;
  readonly clock: SimClock;
  /** The sessions as they are, whatever tmux answers. */
  readonly runtime: SimRuntime | SimTmux;
  readonly db: DB;
  readonly ctx: Ctx;
  readonly gh: SimGh | SimGithub;
  /** With cfg.silence: the tmux and GitHub that can stop answering, and the rules for it. */
  readonly silence: Silence | null;
  /** With cfg.closing: the record invariant 5 is judged by. */
  readonly closing: Closing | null;
  /** How the run comes to rest, and the rule for a task that stops. */
  readonly progress = new Progress(this);
  /** What happens at each point Callboard waits, when a test drives the run itself (test/sim/drive.ts). */
  script: ((point: string) => Ev[]) | null = null;
  readonly taskId = 'demo.1';
  readonly findingsRounds: number;
  readonly privateName: string | null;
  readonly journal: { text: number } | null;
  readonly advice: { fix: number; ignore: number } | null;
  readonly rollout: boolean;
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
  /** Each submit an author made, with the rounds in the thread when it ran, and when Callboard ingested it, the rounds then. */
  readonly submits: { spool: string; commit: string; roundsBefore: number; seq: number; roundsAtIngest?: number }[] = [];
  readonly drafts = new Set<string>();
  typedCount = 0;
  judged = 0;
  /** Watcher passes so far. */
  passes = 0;
  /** When the last pass over the open task started: none settles the questions of a closed one; and the advisor's points already seen to be fixed, for the advice invariant. */
  passedAt = 0;
  readonly fixesJudged = new Set<string>();
  /** The pass counts at which the developer's close was refused while every session looked idle. */
  closeRefused: number[] = [];
  predictionChecked = '';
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
  private snap: { at: number; value: ReturnType<typeof taskSnapshot> | null } | null = null;
  private thr: { key: string; value: Round[] } | null = null;

  constructor(cfg: RunConfig, paths: Paths, clock: SimClock) {
    this.cfg = cfg;
    this.paths = paths;
    this.clock = clock;
    this.findingsRounds = cfg.findingsRounds;
    this.privateName = cfg.privateName ?? null;
    this.journal = cfg.journal ?? null;
    this.advice = cfg.advice ?? null;
    this.rollout = !!cfg.progress;
    this.root = new Rng(cfg.seed);
    this.sched = this.root.fork('scheduler');
    this.db = openWorldDb();
    this.silence = cfg.silence ? new Silence(this, cfg.silence) : null;
    this.runtime = this.silence?.tmux.observer ?? new SimRuntime(this);
    this.ctx = { db: this.db, adapter: this.silence?.tmux.watcher ?? this.runtime, out: (l) => this.note(`  callboard: ${l}`) };
    this.gh = this.silence?.github ?? new SimGh(this);
    this.gh.template();
    this.closing = cfg.closing ? new Closing(this, cfg.closing) : null;
    this.clock.onSleep = () => this.pause('sleep');
    if (this.closing) onPausePoint((p) => this.pause(p));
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
    const role = (cmd.env['CALLBOARD_PARTICIPANT'] ?? '').split('.').pop() as Who;
    const a = new Actor(this, ref, launchId, cmd, this.progress.resting ? WELL_BEHAVED : role === 'reviewer' ? this.cfg.reviewer.mis : role === 'advisor' ? WELL_BEHAVED : this.cfg.author.mis);
    if (this.closing && (role === 'author' || role === 'reviewer')) {
      a.closing = { rng: this.rng(`closing-L${launchId}`), litter: this.cfg.closing!.litter, stray: this.cfg.closing!.stray };
      a.ignoreExit = a.closing.rng.chance(this.cfg.closing!.ignoreExit);
      this.closing.wrote(a.cwd);
    }
    this.actors.push(a);
    return a;
  }

  cli(argv: string[], o: { cwd: string; caller: Caller; stdin?: string }): CliResult {
    return runCli(argv, { ...o, adapter: this.silence?.tmux.command() ?? this.runtime });
  }

  git(cwd: string, args: string[]): string {
    return gitIn(cwd, args, gitEnvAt(this.clock));
  }

  wrote(cwd: string): void {
    this.closing?.wrote(cwd);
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

  /** What the bridge holds: its round files. A round is never rewritten in place in these runs. */
  threadKey(): string {
    try {
      return readdirSync(join(this.paths.repo, '.git', 'review-feedback', 'threads'), { recursive: true }).sort().join('\n');
    } catch {
      return '';
    }
  }

  /** The thread as the bridge prints it, read again only when the bridge's files changed. */
  thread(): Round[] {
    const key = this.threadKey();
    if (this.thr?.key === key) return this.thr.value.map((r) => ({ ...r }));
    const value = readThread(this.paths.repo, 'feat/demo');
    this.thr = { key, value };
    return value.map((r) => ({ ...r }));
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

  fact(f: Fact): void {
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
    if (f.k === 'submit') this.submits.push({ ...f, seq });
    if (f.k === 'ask') this.progress.asks.push(f);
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
    this.closing?.delivering(d);
    return { done: (ok) => (d.accepted = ok) };
  }

  /** A point where Callboard waits: the world may act meanwhile. */
  pause(point: string): void {
    // Inside an event that happens while Callboard waits, only a pass waits in its turn: the sessions go on there too.
    if (!this.current || this.depth > (this.passInside ? 1 : 0)) return;
    const idx = this.pauses++;
    const applied: Ev[] = [];
    let own: Ev[] | null = null;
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
      } else if (!this.fair && (own = this.silence?.at(point) ?? null)) {
        for (const e of own) {
          this.apply(e);
          applied.push(e);
        }
      } else if (this.fair) {
        const e = this.concurrentChoices()[0]?.x;
        if (e) {
          this.apply(e);
          applied.push(e);
        }
      } else if (this.sched.chance(point === 'close-checked' ? Math.max(this.cfg.concurrency, this.cfg.closing!.gap) : this.cfg.concurrency)) {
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
  /** A watcher pass is running. */
  inPass = false;

  /** Whether a watcher pass can run where Callboard waits: inside a close of the developer's, which waits without the tick lock. */
  private mayPass(): boolean {
    return !this.passInside && !!this.closing?.mayPass() && holderOf(TICK_LOCK) === null;
  }

  // ------------------------------------------------------------ the developer's commands

  /** What the developer's last command printed. */
  printed = '';

  dev(argv: string[]): CliResult {
    // Commands about ideas and the advisor read no session's hooks.
    if (argv[0] !== 'idea' && argv[0] !== 'advisor') this.knownSeq = this.seq();
    const done = this.closing?.command(argv);
    this.silence?.commanding(argv);
    const r = runCli(argv, { cwd: this.paths.repo, adapter: this.silence?.tmux.command() ?? this.runtime, db: this.db });
    done?.();
    this.silence?.command(argv, r);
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

  /** The participant a session that acts is. */
  participantOf(who: Who): string {
    if (who === 'memory') return memoryMakerIds('acme').participant;
    if (who.startsWith('advisor')) return advisorIds('acme', Number(who.split('-')[1] ?? 1)).participant;
    return `${this.taskId}.${who}`;
  }

  actorOf(role: Who): Actor | undefined {
    const launch = q.latestLaunch(this.db, this.participantOf(role));
    return launch ? this.actors.find((a) => a.launchId === launch.id) : undefined;
  }

  snapshot(): ReturnType<typeof taskSnapshot> | null {
    if (this.snap?.at === this.n) return this.snap.value;
    const task = q.task(this.db, this.taskId);
    let value: ReturnType<typeof taskSnapshot> | null = null;
    try {
      value = task ? taskSnapshot(this.silence?.look ?? this.ctx, task) : null;
    } catch {
      value = null;
    }
    this.snap = { at: this.n, value };
    return value;
  }

  // ------------------------------------------------------------ events

  private concurrentChoices(): { w: number; x: Ev }[] {
    const out: { w: number; x: Ev }[] = [];
    for (const who of ROLES) {
      if (this.actorOf(who)?.ready) out.push({ w: 4, x: { k: 'actor', who } });
      for (const ev of this.inflightEvents(who)) out.push({ w: 2, x: { k: 'hook', who, ev } });
    }
    if (this.cfg.closing?.ownTurn && !this.fair) for (const who of ['author', 'reviewer'] as const) if (this.actorOf(who)?.canOwnTurn) out.push({ w: this.cfg.closing.ownTurn, x: { k: 'own-turn', who } });
    return out;
  }

  private inflightEvents(who: Who): string[] {
    const evs = this.actors.filter((a) => a.caller.participant === this.participantOf(who)).flatMap((a) => a.inflight.map((h) => h.event));
    return [...new Set(evs)];
  }

  /** The last top-level event was a pass in which nothing else happened: another at once would change nothing. */
  quietTick = false;

  choices(): { w: number; x: Ev }[] {
    const out: { w: number; x: Ev }[] = [{ w: this.quietTick ? 0 : 3, x: { k: 'tick' } }];
    out.push({ w: 0.4, x: { k: 'jump', ms: this.sched.pick([1000, 5000, 30_000, 61_000, 300_000]) } });
    if (this.cfg.schedule) out.push({ w: 1, x: { k: 'jump', ms: HALF_DAY } });
    // Past the 15 minutes that a question waits for the advisor, while it still reads.
    if (this.advice && one(this.db, "SELECT 1 FROM questions WHERE status = 'waiting' AND advice IN ('advisor', 'check')")) out.push({ w: 0.3, x: { k: 'jump', ms: 16 * 60_000 } });
    out.push(...this.concurrentChoices());
    for (const c of devChoices(this, false)) out.push({ w: c.w, x: { k: 'dev', a: c.x } });
    if (this.silence) out.push(...this.silence.choices());
    return out;
  }

  enabled(e: Ev): boolean {
    switch (e.k) {
      case 'tick':
      case 'jump':
        return true;
      case 'actor':
        return !!this.actorOf(e.who)?.ready;
      case 'hook':
        return this.inflightEvents(e.who).includes(e.ev);
      case 'own-turn':
        return !!this.closing && !!this.actorOf(e.who)?.canOwnTurn;
      case 'dev':
        return devEnabled(this, e.a);
      default:
        return !!this.silence?.enabled(e);
    }
  }

  apply(e: Ev): void {
    const c = this.closing;
    if (!c) return this.act(e);
    const by = c.by;
    const nested = e.k === 'tick' && this.depth > 0;
    if (nested) this.passInside = true;
    if (e.k === 'tick') c.beforePass();
    c.by = e.k === 'tick' ? 'watcher' : e.k === 'dev' ? 'developer' : by;
    try {
      this.act(e);
      c.after(e.k === 'tick');
    } finally {
      c.by = by;
      if (nested) this.passInside = false;
    }
  }

  private act(e: Ev): void {
    switch (e.k) {
      case 'tick': {
        this.knownSeq = this.seq();
        // A pass ingests the spool first, before anything in it can change the thread.
        const waiting = this.submits.filter((x) => x.roundsAtIngest === undefined && existsSync(join(spoolDir(), x.spool)));
        const rounds = waiting.length ? this.thread().length : 0;
        const from = this.clock.t;
        const open = () => !q.task(this.db, this.taskId)?.closed_at;
        const wasOpen = open();
        this.inPass = true;
        try {
          if (this.silence) this.silence.pass(() => tick(this.ctx));
          else tick(this.ctx);
        } finally {
          this.inPass = false;
        }
        if (wasOpen && open()) this.passedAt = from;
        this.passes++;
        for (const x of waiting) if (!existsSync(join(spoolDir(), x.spool))) x.roundsAtIngest = rounds;
        return;
      }
      case 'jump':
        this.clock.advance(e.ms);
        return;
      case 'actor':
        this.actorOf(e.who)!.step();
        return;
      case 'hook':
        for (const a of this.actors) if (a.caller.participant === this.participantOf(e.who) && a.deliverHook(e.ev)) return;
        return;
      case 'own-turn':
        this.actorOf(e.who)!.ownTurn();
        return;
      case 'dev':
        devAct(this, e.a);
        return;
      default:
        this.silence!.act(e);
    }
  }

  /** Applies a top-level event, recording what happened while Callboard waited inside it. */
  top(entry: Entry, replay: boolean): void {
    this.current = entry;
    this.pauses = 0;
    this.replayDuring = replay ? new Map(entry.during ?? []) : null;
    if (replay) delete entry.during;
    try {
      this.apply(entry.e);
    } finally {
      this.current = null;
      this.replayDuring = null;
    }
    this.quietTick = entry.e.k === 'tick' && !entry.during?.length;
  }

  /** The fair next event: sessions first, then held hooks, then the developer's needed actions, then a pass. */
  fairNext(round: number): Ev {
    const back = this.silence?.fairNext();
    if (back) return back;
    for (const who of ROLES) if (this.actorOf(who)?.ready) return { k: 'actor', who };
    for (const who of ROLES) for (const ev of this.inflightEvents(who)) return { k: 'hook', who, ev };
    const dev = devChoices(this, true);
    if (round % 2 === 1 && dev.length) return { k: 'dev', a: dev[0]!.x };
    if (round % 7 === 6) return { k: 'jump', ms: 61_000 };
    return { k: 'tick' };
  }

  /** Whether the run is over: the task closed; with cfg.closing, also no session of it left, and no reopen still to come. */
  over(): boolean {
    if (!q.task(this.db, this.taskId)?.closed_at) return false;
    if (!this.closing) return true;
    return !this.closing.sessions().length && (this.fair || this.closing.isMerged || this.closing.reopens >= this.closing.cfg.reopens);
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
    const t = one(this.db, 'SELECT closed_at FROM tasks WHERE id = ?', this.taskId);
    const ps = all(this.db, 'SELECT id, status, state FROM participants ORDER BY id');
    const mem = all(this.db, 'SELECT id, status FROM advisor_proposals ORDER BY id');
    const pool = all(this.db, 'SELECT participant, item, launch_id FROM advisor_sessions ORDER BY participant');
    return JSON.stringify([h, p, l, qs, t, ps, mem, pool, this.actors.map((a) => [a.alive, a.queue.length, a.inflight.length, a.input])]);
  }

  close(): void {
    this.silence?.close();
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

/** Runs one simulation: from its seed, or by replaying a log. Never throws for an invariant: the result carries the failure. */
export function runSim(cfg: RunConfig, opts: { replay?: Entry[]; keep?: boolean; fairEvents?: number; /** A bug to put in, before the first event. */ bug?: (db: DB) => void } = {}): RunResult {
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
  try {
    w = new World(cfg, paths, clock);
    {
      setUp(w);
      opts.bug?.(w.db);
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
      }
      // With silence: what GitHub still owes, and whether it came. False when it owes nothing.
      const recover = (): boolean => {
        if (!w!.silence?.owed()) return false;
        for (const e of w!.silence.drain()) if (!(ok = step({ e }, false))) return true;
        // What the drain found after its last event.
        const v = w!.silence.check();
        if (v.length) failure = new SimFailure(v[0]!, cfg.seed, log, w!.notes);
        ok = !v.length;
        return true;
      };
      if (ok) w.setFair(true);
      if (ok && !w.over()) {
        let quiet = 0;
        let last = w.fingerprint();
        for (let i = 0; i < (opts.fairEvents ?? cfg.fairEvents) && ok && !w.over(); i++) {
          ok = step({ e: w.fairNext(i) }, false);
          const fp = w.fingerprint();
          quiet = fp === last ? quiet + 1 : 0;
          last = fp;
          if (ok && quiet >= 12 && !w.gh.mergeUnseen()) {
            if (!recover()) break;
            quiet = 0;
          }
        }
        // The events may have run out first.
        if (ok && !w.over()) recover();
      }
      let told = '';
      if (ok && !closed(w)) {
        const r = w.progress.rest();
        told = r.told;
        ok = !r.found.length;
        if (!ok) failure = new SimFailure(r.found[0]!, cfg.seed, log, w.notes);
      }
      if (ok && w.closing) {
        const v = finish(w);
        if (v.length) failure = new SimFailure(v[0]!, cfg.seed, log, w.notes);
      }
      const snap = w.snapshot();
      outcome = closed(w) ? 'closed' : failure ? 'stalled' : snap?.prediction.next === 'converged' && told.startsWith('nothing waits') ? 'converged' : 'told';
      why = snap ? `${snap.prediction.next}: ${snap.prediction.reason}` : 'no snapshot';
      if (told) why += `; ${told}`;
      if (outcome === 'stalled') why += stallWhy(w);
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
  return { seed: cfg.seed, cfg, log, failure, outcome, why, ms: Date.now() - t0, notes: w?.notes ?? new Map(), kinds, stuck };
}

/** Past park-timeout, two more passes, and invariant 5 at the end of the run: outside the event log, since every run ends so. */
export function finish(w: World): Violation[] {
  // With silence: tmux and GitHub answer by then.
  for (let e = w.silence?.fairNext(); e; e = w.silence?.fairNext()) w.top({ e }, false);
  w.clock.advance(601_000);
  for (let i = 0; i < 2; i++) w.top({ e: { k: 'tick' } }, false);
  w.closing!.atEnd();
  return checkInvariants(w, true);
}

function closed(w: World): boolean {
  return !!q.task(w.db, w.taskId)?.closed_at;
}

/** What a stalled run's handoffs wait on. */
function stallWhy(w: World): string {
  const held = all<{ id: number; kind: string; status: string; hold_reason: string | null }>(w.db,
    "SELECT id, kind, status, hold_reason FROM handoffs WHERE task_id = ? AND status IN ('pending', 'uncertain', 'sending')", w.taskId);
  const crashed = w.counts['crash'] ? '; a session crashed mid-turn' : '';
  return (held.length ? `; ${held.map((h) => `H${h.id} ${h.kind} ${h.status}${h.hold_reason ? ` (${h.hold_reason})` : ''}`).join('; ')}` : '') + crashed;
}

/** The developer's setup, through the CLI: workspace, initiative, task, template, plan, delivery, start. */
export function setUp(w: World): void {
  const p = w.paths;
  const cmds = [
    ['workspace', 'set', 'acme', '--claude', p.profiles.claude, '--codex', p.profiles.codex],
    ['initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Demo', '--goal', 'Ship the demo', '--repo', p.repo],
    ['task', 'add', 'demo', '--repo', p.repo, '--branch', 'feat/demo', '--title', 'Demo task', '--brief', 'Write the draft.'],
    ['template', 'set', 'simpair', '--author', w.cfg.author.harness, '--reviewer', w.cfg.reviewer.harness],
    ['plan', w.taskId, '--template', 'simpair'],
    ['delivery', 'on', 'demo'],
    ['start', w.taskId],
  ];
  if (w.journal) {
    mkdirSync(join(p.repo, 'docs', 'journal'), { recursive: true });
    writeFileSync(join(p.repo, 'docs', 'journal', 'README.md'), '# Journal\n');
    gitIn(p.repo, ['add', 'docs']);
    gitIn(p.repo, ['commit', '-qm', 'Keep a journal'], gitEnvAt(w.clock));
  }
  // A public origin and a name marked private: the first draft holds it, and Callboard must keep it off origin.
  if (w.privateName) {
    writeFileSync(join(p.ghDir, 'visibility'), 'PUBLIC');
    cmds.unshift(['pref', 'set', 'privacy.names', w.privateName]);
  }
  if (w.cfg.drafts) cmds.splice(cmds.findIndex((c) => c[0] === 'plan'), 0, ['pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on']);
  if (w.cfg.schedule) {
    const brief = join(p.dir, 'nightly.md');
    writeFileSync(brief, 'Tidy the notes changed from {{since}} to {{until}}.\n');
    cmds.push(['template', 'set', 'simsolo', '--worker', 'claude'],
      ['schedule', 'add', SIM_SCHEDULE, '--initiative', 'demo', '--every', 'day', '--after', '17:10', '--tz', 'UTC', '--brief-file', brief, '--template', 'simsolo']);
  }
  for (const c of cmds) {
    const r = w.dev(c);
    if (r.code !== 0) throw new Error(`setup: callboard ${c.join(' ')} exited ${r.code}: ${r.out}`);
  }  // What the workspace's advisor remembers from earlier work: one note in the developer's own words, one an advisor inferred.
  const at = new Date(w.clock.t).toISOString();
  for (const [topic, text, source] of [['retries', 'Wants retries counted per operation.', 'developer'], ['tests', 'Asks which tests ran.', 'advisor']] as const) {
    const r = w.db.prepare("INSERT INTO advisor_notes (client, kind, topic, text, created_at, updated_at, source) VALUES ('acme', 'asks', ?, ?, ?, ?, ?)").run(topic, text, at, at, source);
    if (source === 'developer') w.developerNotes.add(Number(r.lastInsertRowid));
  }
}

