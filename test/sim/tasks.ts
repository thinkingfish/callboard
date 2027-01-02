// What one run holds several of (docs/journal/2027-01-02-sim-many-tasks.md):
// its workspaces, its repositories, and its tasks. A task's record keeps what
// the developer and the invariants remember for that one task. A run has one
// of each unless its configuration says otherwise (RunConfig.many), and then
// the first is the one every run has: workspace acme, its repository demo,
// and task demo.1 on feat/demo.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { taskSnapshot } from '../../src/engine.ts';
import { readThread, type Round } from '../../src/core/thread.ts';
import { q } from '../../src/store.ts';
import type { Closing } from './closing.ts';
import { SimGh } from './github.ts';
import type { Actor, ActorHost, Fact, Role } from './harness.ts';
import { SIM_ENTRY } from './harness.ts';
import type { Rng } from './rng.ts';
import type { RunConfig, World } from './scheduler.ts';
import { type Caller, type CliResult, type Paths, type RepoPaths, repoPaths, type SimClock } from './world.ts';

export interface SimWorkspace {
  /** Its place in the run's list, which an event of its advisors or memory-maker names. */
  n: number;
  name: string;
  initiative: string;
  profiles: { claude: string; codex: string };
}

/** A repository, with its bare origin and the scripted GitHub's files for it. Its PRs are its tasks' (SimTask.gh), by branch. */
export type SimRepo = RepoPaths;

/** What makes a task, before the run begins. */
export interface TaskSpec {
  id: string;
  initiative: string;
  workspace: SimWorkspace;
  repo: SimRepo;
  branch: string;
  base: string;
  title: string;
  brief: string;
  /** How its sessions and the developer behave on it: the run's own configuration, for the first. */
  cfg: RunConfig;
  /** The number of its first PR. */
  firstPr: number;
}

/** What a run holds: its workspaces, and its tasks in order. */
export interface Layout {
  workspaces: SimWorkspace[];
  tasks: TaskSpec[];
}

/** The layout of a run of one task. */
export function oneTask(cfg: RunConfig, paths: Paths): Layout {
  const workspace: SimWorkspace = { n: 0, name: 'acme', initiative: 'demo', profiles: paths.profiles };
  return {
    workspaces: [workspace],
    tasks: [{ id: 'demo.1', initiative: 'demo', workspace, repo: repoPaths(paths, 'demo'), branch: 'feat/demo', base: 'main', title: 'Demo task', brief: 'Write the draft.', cfg, firstPr: 1 }],
  };
}

/** A submit an author made, with the rounds in the thread when it ran, and when Callboard ingested it, the rounds then. */
export interface Submit { spool: string; commit: string; roundsBefore: number; seq: number; roundsAtIngest?: number }

export class SimTask {
  readonly w: World;
  /** Its place in the run's list, which an event on it names. */
  readonly n: number;
  readonly id: string;
  readonly initiative: string;
  readonly workspace: SimWorkspace;
  readonly repo: SimRepo;
  readonly branch: string;
  readonly base: string;
  readonly title: string;
  readonly brief: string;
  readonly cfg: RunConfig;
  readonly gh: SimGh;
  /** With cfg.closing: the record invariant 5 is judged by. */
  closing: Closing | null = null;
  readonly submits: Submit[] = [];
  /** Prompts the developer typed into its sessions. */
  typedCount = 0;
  /** When the last pass over the open task started: none settles the questions of a closed one; and the advisor's points already seen to be fixed, for the advice invariant. */
  passedAt = 0;
  readonly fixesJudged = new Set<string>();
  /** The pass counts at which the developer's close was refused while every session looked idle. */
  closeRefused: number[] = [];
  predictionChecked = '';
  /** What the publish invariant has seen of the branch on origin, and the commits whose convergence the history accepted. */
  readonly published: { head: string | null; calls: number; accepted: Set<string> } = { head: null, calls: 0, accepted: new Set() };
  /** The file its author drafts, and its journal entry: its own, so tasks of one repository do not conflict. */
  readonly draft: string;
  readonly entry: string;
  private snap: { at: number; value: ReturnType<typeof taskSnapshot> | null } | null = null;
  private thr: { key: string; value: Round[] } | null = null;

  constructor(w: World, n: number, spec: TaskSpec) {
    this.w = w;
    this.n = n;
    this.id = spec.id;
    this.initiative = spec.initiative;
    this.workspace = spec.workspace;
    this.repo = spec.repo;
    this.branch = spec.branch;
    this.base = spec.base;
    this.title = spec.title;
    this.brief = spec.brief;
    this.cfg = spec.cfg;
    this.draft = n === 0 ? 'draft.md' : `draft-${n}.md`;
    this.entry = n === 0 ? SIM_ENTRY : SIM_ENTRY.replace('demo', `task-${n}`);
    this.gh = new SimGh(this, spec.firstPr);
  }

  /** An event on this task names it only when it is not the first, so logs of one task read as they always did. */
  get on(): { on?: number } {
    return this.n ? { on: this.n } : {};
  }

  get closedAt(): string | null {
    return q.task(this.w.db, this.id)?.closed_at ?? null;
  }

  actorOf(role: Role): Actor | undefined {
    return this.w.actorOf(role, this.n);
  }

  /** Runs a command of the developer's about this task. */
  dev(argv: string[]): CliResult {
    return this.w.dev(argv, this);
  }

  /** What the bridge holds: its round files. A round is never rewritten in place in these runs. */
  threadKey(): string {
    try {
      return readdirSync(join(this.repo.path, '.git', 'review-feedback', 'threads'), { recursive: true }).sort().join('\n');
    } catch {
      return '';
    }
  }

  /** The thread as the bridge prints it, read again only when the bridge's files changed. */
  thread(): Round[] {
    const key = this.threadKey();
    if (this.thr?.key === key) return this.thr.value.map((r) => ({ ...r }));
    const value = readThread(this.repo.path, this.branch);
    this.thr = { key, value };
    return value.map((r) => ({ ...r }));
  }

  snapshot(): ReturnType<typeof taskSnapshot> | null {
    const at = this.w.now();
    if (this.snap?.at === at) return this.snap.value;
    const task = q.task(this.w.db, this.id);
    let value: ReturnType<typeof taskSnapshot> | null = null;
    try {
      value = task ? taskSnapshot(this.w.ctx, task) : null;
    } catch {
      value = null;
    }
    this.snap = { at, value };
    return value;
  }

  /** Whether nothing more is to happen on it: it closed; with cfg.closing, also no session of it left, and no reopen still to come. */
  over(fair: boolean): boolean {
    if (!this.closedAt) return false;
    const c = this.closing;
    if (!c) return true;
    return !c.sessions().length && (fair || c.isMerged || c.reopens >= c.cfg.reopens);
  }
}

/** The world as a session of one task sees it: the thread, the draft, and the configuration are its task's. */
export class TaskHost implements ActorHost {
  private readonly t: SimTask;
  readonly clock: SimClock;
  readonly findingsRounds: number;
  readonly privateName: string | null;
  readonly journal: { text: number } | null;
  readonly advice: { fix: number; ignore: number } | null;
  readonly draft: string;
  readonly entry: string;
  readonly word: string;

  constructor(t: SimTask) {
    this.t = t;
    this.clock = t.w.clock;
    this.findingsRounds = t.cfg.findingsRounds;
    this.privateName = t.cfg.privateName ?? null;
    this.journal = t.cfg.journal ?? null;
    this.advice = t.cfg.advice ?? null;
    this.draft = t.draft;
    this.entry = t.entry;
    this.word = t.w.many ? ` (${t.workspace.name})` : '';
  }

  rng(label: string): Rng { return this.t.w.rng(label); }
  count(what: string): void { this.t.w.count(what); }
  cli(argv: string[], o: { cwd: string; caller: Caller; stdin?: string }): CliResult { return this.t.w.cli(argv, o); }
  git(cwd: string, args: string[]): string { return this.t.w.git(cwd, args); }
  thread(): Round[] { return this.t.thread(); }
  fact(f: Fact): void { this.t.w.fact(f, this.t); }
  newTyped(ref: string, launchId: number, participant: string, text: string): number { return this.t.w.newTyped(ref, launchId, participant, text); }
  wrote(cwd: string): void { this.t.closing?.wrote(cwd); }
}
