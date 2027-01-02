// Closing and reopening (invariant 5): the configuration of runs that close,
// abandon, park, and reopen the task at any moment, and the rules a close
// keeps, checked against the world's own record of what happened.
//
// The record never asks Callboard what it thinks: not whether a worktree can
// go (worktreeVerdict), what a session is doing (sessionState), or whether a
// close is under way (closeInProgress), which are the code under test. It
// keeps which commands the developer ran, what the simulated adapter typed
// into which launch, and what each session left in its worktree.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parkState, parkTimeout } from '../../src/park.ts';
import { execFileSync } from '../../src/spawn.ts';
import { all, one, q } from '../../src/store.ts';
import { attention } from '../../src/view.ts';
import type { Actor, Role } from './harness.ts';
import type { Delivery, Violation } from './invariants.ts';
import { Rng } from './rng.ts';
import { configFor, type RunConfig, type World } from './scheduler.ts';
import type { SimTask } from './tasks.ts';

export interface ClosingConfig {
  /** How many times the developer reopens the task in one run, at most. */
  reopens: number;
  /** How likely each of the developer's actions is, at each event it can be taken. */
  dev: { abandon: number; park: number; ack: number; byHand: number };
  /** Chance a session never exits on /exit. */
  ignoreExit: number;
  /** How likely an idle Claude-like session is to start a turn of its own, as when a background command of its ends. */
  ownTurn: number;
  /** Chance, for each turn, that the session leaves a file it does not commit. */
  litter: number;
  /** Chance, for each turn, that the author commits something it does not submit. */
  stray: number;
  /** Chance that something happens between a close's check of the sessions and its first /exit. */
  gap: number;
  /** Watcher passes inside one of the developer's closes, at most. */
  passes: number;
}

/** A seed's run with closing and reopening: its configuration as ever, and this drawn from a stream of its own. */
export function closingFor(seed: number): RunConfig {
  const r = new Rng(seed).fork('closing');
  return {
    ...configFor(seed),
    closing: {
      reopens: r.pick([0, 1, 2]),
      dev: { abandon: r.pick([0, 0.03, 0.1]), park: r.pick([0, 0.05, 0.15]), ack: r.pick([0, 1, 3]), byHand: r.pick([0, 0, 0.2]) },
      ignoreExit: r.pick([0, 0, 0.3]),
      ownTurn: r.pick([0, 0.1, 0.3]),
      litter: r.pick([0, 0, 0.1]),
      stray: r.pick([0, 0, 0.1]),
      gap: r.pick([0, 0.5, 1]),
      passes: r.pick([0, 1, 2]),
    },
  };
}

const ROLES: Role[] = ['author', 'reviewer'];

/** What a session last left in its worktree. */
interface Tree {
  head: string;
  clean: boolean;
}

export class Closing {
  readonly cfg: ClosingConfig;
  private readonly w: World;
  private readonly t: SimTask;
  /** Who runs Callboard's code now: the watcher's pass, or a command of the developer's. */
  by: 'watcher' | 'developer' = 'developer';
  /** The developer's close that is running, and whether the task was closed when it began. */
  private under: { wasClosed: boolean; passes: number } | null = null;
  reopens = 0;
  byHand = false;
  private readonly trees = new Map<string, Tree>();
  private closedMs: number | null = null;
  private closedBy: 'watcher' | 'developer' = 'developer';
  // When each thing last happened, in the world's order; -1 for never.
  private reopened = -1;
  private parked = -1;
  private resumed = -1;
  private merged = -1;
  private closeIt = -1;
  private acked: { round: number; seq: number } = { round: 0, seq: -1 };
  private found: Violation[] = [];
  /** The task's sessions whose harness had exited when the pass began, if it was closed by then and none still ran. */
  private exitedAtStart: Actor[] = [];

  constructor(t: SimTask, cfg: ClosingConfig) {
    this.w = t.w;
    this.t = t;
    this.cfg = cfg;
  }

  // ------------------------------------------------------------ the record

  /** Before a command of the developer's; the function returned is called once it ends, with its exit code. */
  command(argv: string[]): (code: number) => void {
    const seq = this.w.seq();
    const around = this.under;
    const closes = argv[0] === 'close' || (argv[0] === 'answer' && argv[2] === 'close it');
    if (argv[0] === 'answer' && closes) this.closeIt = seq;
    const parkedBefore = this.parked;
    if (argv[0] === 'park') this.parked = seq;
    if (argv[0] === 'reopen') this.reopened = seq;
    if (closes) this.under = { wasClosed: this.closedMs !== null, passes: this.cfg.passes };
    return (code) => {
      // A refused park parks nothing. A resume ends the park, or calls it off.
      if (argv[0] === 'park' && code !== 0) this.parked = parkedBefore;
      if (argv[0] === 'resume' && code === 0) this.resumed = this.w.seq();
      this.look();
      this.under = around;
      const acks = argv[0] === 'ack' || (closes && !argv.includes('--abandon') && this.closedMs !== null);
      if (acks) this.acked = { round: this.latestRound(), seq: this.w.seq() };
      if (argv[0] === 'reopen') this.afterReopen();
      if (closes) this.afterClose();
    };
  }

  /** The PR was merged. */
  merge(): void {
    this.merged = this.w.seq();
  }

  /** A session wrote to its worktree, or started in it. */
  wrote(cwd: string): void {
    this.trees.set(cwd, { head: git(cwd, ['rev-parse', 'HEAD']), clean: git(cwd, ['status', '--porcelain', '--untracked-files=all']) === '' });
  }

  /** The latest review round, whose convergence an acknowledgment is of. */
  latestRound(): number {
    return this.t.thread().filter((r) => r.role === 'reviewer').at(-1)?.n ?? 0;
  }

  /** Whether the developer acknowledged the latest convergence. */
  get isAcked(): boolean {
    return this.acked.seq >= 0 && this.acked.round === this.latestRound();
  }

  get closed(): boolean {
    return this.closedMs !== null;
  }

  get isMerged(): boolean {
    return this.merged >= 0;
  }

  /** Whether a pass may run at this wait: inside a close of the developer's, a few times at most. */
  mayPass(): boolean {
    return !!this.under && this.under.passes > 0;
  }

  /** The task's sessions, by role: the one its latest launch started, while the simulated tmux holds it. */
  sessions(): { who: Role; actor: Actor }[] {
    return ROLES.flatMap((who) => {
      const actor = this.t.actorOf(who);
      return actor && this.w.runtime.actor(actor.ref) === actor ? [{ who, actor }] : [];
    });
  }

  /** Whether /exit was typed into the session, and taken, since the task was last reopened. */
  exited(a: Actor): boolean {
    return this.w.deliveries.some((d) => d.text === '/exit' && d.launchId === a.launchId && d.accepted && d.seq > this.reopened);
  }

  /** The violations found since last asked. */
  take(): Violation[] {
    return this.found.splice(0);
  }

  private fail(rule: string, text: string): void {
    this.found.push({ inv: 'close', text: `${rule}: ${text}` });
  }

  // ------------------------------------------------------------ the rules

  /** Why the watcher may close the task now, or what is missing. */
  private cause(): { ok: true } | { ok: false; why: string } {
    if (this.closeIt > this.reopened) return { ok: true };
    if (!this.isMerged) return { ok: false, why: 'its PR has not merged, and nobody answered "close it" since its last reopen' };
    if (!this.isAcked) return { ok: false, why: `its PR merged, but nobody acknowledged round ${this.latestRound()}` };
    if (this.merged < this.reopened && this.acked.seq < this.reopened) return { ok: false, why: 'its merge and its acknowledgment both came before its last reopen' };
    return { ok: true };
  }

  /** Whether something in this task ends its sessions or removes its worktrees: a close or a park of it under way or done, or what the watcher may close it for. */
  mayEnd(): boolean {
    return !!this.under || this.closedMs !== null || q.task(this.w.db, this.t.id)?.closed_at != null || this.parked > Math.max(this.reopened, this.resumed) || this.cause().ok;
  }

  /** Notes when the task closes, wherever in a pass or a command that happens, and judges a close the watcher made. */
  look(): void {
    const at = q.task(this.w.db, this.t.id)?.closed_at ?? null;
    if (at && this.closedMs === null) {
      this.closedBy = this.by;
      if (this.by === 'watcher') {
        const cause = this.cause();
        if (!cause.ok) this.fail('A close has a cause', `the watcher closed ${this.t.id}, but ${cause.why}`);
        for (const { who, actor } of this.sessions()) {
          if (actor.alive && !this.exited(actor)) {
            this.fail('The watcher closes last', `the watcher closed ${this.t.id} while its ${who}'s session ${actor.ref} runs${actor.busy ? ', in a turn,' : ''} and was never sent /exit`);
          }
        }
      } else if (!this.under) this.fail('A close has a cause', `${this.t.id} closed on a command of the developer's that closes nothing`);
    }
    this.closedMs = at ? Date.parse(at) : null;
  }

  /** Before Callboard types into a session. */
  delivering(d: Delivery): void {
    this.look();
    if (d.participant !== `${this.t.id}.author` && d.participant !== `${this.t.id}.reviewer`) return;
    if (d.handoff !== null) {
      if (/The developer is parking task /.test(d.text) && this.parked < this.reopened) this.fail('A reopen starts clean', `${d.ref} was asked for a park's note, but nobody parked the task since its last reopen`);
      if (/^Their words: close it[.!]?$/im.test(d.text)) this.fail('A reopen starts clean', `"close it" went to ${d.ref} as work`);
      return;
    }
    if (d.text !== '/exit') return;
    const before = this.w.deliveries.find((x) => x !== d && x.text === '/exit' && x.launchId === d.launchId && x.accepted && x.seq > this.reopened);
    if (this.by !== 'watcher') {
      if (before && this.under?.wasClosed) d.closedAgain = true;
      return;
    }
    if (before) this.fail('One /exit', `the watcher typed /exit into ${d.ref} at event seq ${d.seq}, which had taken one at seq ${before.seq}`);
    const cause = this.cause();
    if (this.closedMs === null && !cause.ok && this.parked < this.reopened) this.fail('A reopen starts clean', `the watcher ended ${d.ref}, though the task is open, nobody parked it since its last reopen, and ${cause.why}`);
  }

  beforePass(): void {
    // What the command around it has closed is not the pass's.
    this.look();
    if (this.under) this.under.passes--;
    const s = this.sessions();
    this.exitedAtStart = this.closedMs !== null && !this.under && !s.some((x) => x.actor.alive) ? s.map((x) => x.actor) : [];
  }

  /** After every event, those inside a close or a pass included. */
  after(pass: boolean): void {
    this.look();
    for (const [path, tree] of this.trees) {
      if (existsSync(path)) continue;
      this.trees.delete(path);
      this.w.many?.removed(this.t, path);
      const user = this.sessions().find((x) => x.actor.alive && x.actor.cwd === path);
      if (user) this.fail('No session loses its worktree', `${path} was removed while ${user.actor.ref} runs in it`);
      if (!tree.clean) this.fail('No work lost', `${path} was removed with uncommitted files in it`);
      if (!this.published(tree.head)) this.fail('No work lost', `${path} was removed with ${tree.head.slice(0, 10)} checked out, which neither origin's branch nor main contains`);
    }
    if (pass) this.afterPass();
  }

  private afterPass(): void {
    this.endedOnce();
    if (this.closedMs === null) return;
    const listed = this.listed();
    if (this.under) {
      // Unless the pass closed the task first: that close is over, and what it left is left over.
      if (!this.under.wasClosed && this.closedBy === 'developer' && listed.size) this.fail('Nothing is left over yet', `attention lists ${[...listed].join(', ')} as [close-left] while the close is still ending sessions`);
      return;
    }
    const timeout = parkTimeout(this.w.db) * 1000;
    for (const { who, actor } of this.sessions()) {
      if (!actor.alive || listed.has(`${this.t.id}.${who}`)) continue;
      const since = this.w.clock.t - this.closedMs;
      const why = this.exited(actor) ? 'took its /exit and still runs' : this.held(actor) ? 'the developer typed into it' : since > timeout + 1000 ? `the task closed ${Math.round(since / 1000)}s ago` : null;
      if (why) this.fail('No silent leftover', `${this.t.id} is closed and ${actor.ref} still runs, but attention does not list it (${why})`);
    }
    for (const a of this.exitedAtStart) {
      if (this.w.runtime.actor(a.ref) === a) this.fail('An exited leftover is cleaned up', `every session of ${this.t.id} had exited before the pass, which left ${a.ref}'s dead pane`);
    }
    this.kept();
  }

  /** Each launch's session is recorded as ended once, whatever reopens follow. */
  private endedOnce(): void {
    const ended = new Set<string>();
    for (const e of all<{ detail: string }>(this.w.db, "SELECT detail FROM events WHERE task_id = ? AND kind = 'session-ended' ORDER BY id", this.t.id)) {
      const launch = e.detail.slice(0, e.detail.indexOf(' '));
      if (ended.has(launch)) return this.fail('An exited leftover is cleaned up', `${launch}'s session is recorded as ended more than once`);
      ended.add(launch);
    }
  }

  /** After a close of the developer's. */
  private afterClose(): void {
    if (this.closedMs !== null) this.kept();
  }

  /** No worktree of a closed task stays once its session is over, if removing it loses nothing. */
  private kept(): void {
    for (const who of ROLES) {
      const a = this.t.actorOf(who);
      const tree = a && this.trees.get(a.cwd);
      if (!a || !tree || !existsSync(a.cwd) || this.w.runtime.actor(a.ref) || this.judgedKept.has(a.launchId)) continue;
      // Judged once, when its session is over: what is published later is not looked at again.
      this.judgedKept.add(a.launchId);
      if (tree.clean && this.published(tree.head)) this.fail('An exited leftover is cleaned up', `${a.ref} ended and ${this.t.id} is closed, but its worktree ${a.cwd} is still there, clean and with ${tree.head.slice(0, 10)} published`);
    }
  }
  private readonly judgedKept = new Set<number>();

  private afterReopen(): void {
    // A close may judge the worktrees again: they are the reopened task's now.
    this.judgedKept.clear();
    const s = parkState(q.task(this.w.db, this.t.id)!);
    if (s && !(s.kind === 'parked' && s.how === 'lost')) this.fail('A reopen starts clean', `${this.t.id} is ${s.kind} right after the reopen`);
  }

  /** At the end of a run, once every session has gone quiet and passes have run since park-timeout. */
  atEnd(): void {
    if (this.closedMs === null) return;
    const listed = this.listed();
    const s = this.sessions();
    for (const { who, actor } of s) {
      if (actor.alive && !listed.has(`${this.t.id}.${who}`)) this.fail('A close finishes', `the run ended with ${actor.ref} running, and attention does not list it`);
      if (actor.alive && !existsSync(actor.cwd)) this.fail('A close finishes', `the run ended with ${actor.ref} running, and its worktree gone`);
    }
    if (!s.some((x) => x.actor.alive)) for (const { actor } of s) this.fail('A close finishes', `the run ended with ${actor.ref}'s dead pane still there`);
  }

  /** The participants attention lists a left session of. */
  listed(): Set<string> {
    return this.w.still(() => new Set(attention(this.w.ctx, this.t.workspace.name).filter((i) => i.kind === 'close-left' && i.task === this.t.id).map((i) => i.participant!)));
  }

  /** Whether the developer typed into the session, Callboard has read that, and nothing released it since. */
  private held(a: Actor): boolean {
    return this.w.typed.some((t) => t.ref === a.ref && t.launchId === a.launchId && t.spooledSeq !== null && t.spooledSeq < this.w.known()
      && !this.w.releases.some((r) => r.participant === t.participant && r.seq > t.seq));
  }

  /** Whether origin's branch or the base holds the commit. */
  private published(head: string): boolean {
    const { path, origin } = this.t.repo;
    return holds(origin, head, `refs/heads/${this.t.branch}`) || holds(path, head, `refs/heads/${this.t.base}`);
  }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function holds(repo: string, commit: string, ref: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, ref], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/** Whether the task has work beyond its base, for the developer's merge by hand. */
export function hasWork(t: SimTask): boolean {
  return existsSync(join(t.repo.path, '.git', 'refs', 'heads', t.branch)) && !holds(t.repo.path, `refs/heads/${t.branch}`, `refs/heads/${t.base}`);
}

/** Whether every role that was started has its session planned again and not started, as a reopen leaves it. */
export function toStart(t: SimTask): boolean {
  return one(t.w.db, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'planned'", t.id) !== undefined;
}
