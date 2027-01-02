// A run of several tasks in two or three workspaces
// (docs/journal/2027-01-02-sim-many-tasks.md): its configuration, its setup,
// the events only it has, and the rule that what ends a session or removes a
// worktree has its cause in the same task. test/sim/lanes.ts and
// test/sim/limits.ts hold the other rules.
//
// A workspace's name is in every name of its work, and in what its sessions
// write, so one word tells whose a text is.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { laneDirName } from '../../src/core/lanes.ts';
import { all, one, q } from '../../src/store.ts';
import { meminfo } from '../helpers.ts';
import { closingFor } from './closing.ts';
import type { DevAct } from './developer.ts';
import type { Actor, Role } from './harness.ts';
import type { Violation } from './invariants.ts';
import { difference, Lanes, nobodys, readsFor, type Target, TRIES } from './lanes.ts';
import { Limits } from './limits.ts';
import { Rng } from './rng.ts';
import { configFor, type Entry, type Ev, type RunConfig, type RunResult, runSim, SimFailure, type World } from './scheduler.ts';
import { setUp } from './setup.ts';
import type { Layout, SimTask, SimWorkspace } from './tasks.ts';
import { makeRepo, type Paths, repoPaths } from './world.ts';

export interface ManyConfig {
  workspaces: { name: string; repo: string; limit: number | null }[];
  /** limit: the session limit of an initiative of its own, for this task alone. after: the task it waits for. */
  tasks: { ws: number; cfg: RunConfig; after?: number; limit?: number }[];
  /** How likely each event is beside the sessions' steps (4) and a pass (3). */
  events: { read: number; try: number; memory: number; noStart: number; force: number };
  /** The workspace whose sessions name others' work, and whether the names they give are real. Null: none does. */
  guess: { ws: number; names: 'real' | 'nobody' } | null;
}

export const NAMES = ['quokka', 'narwhal', 'ibex'];
/** The repository two workspaces share, when they do; its name is no private word. */
export const SHARED = 'common';

/** A seed's run with several tasks: what closingFor(seed) gives, and the rest from a stream of its own, one seed in three guessing. */
export function manyFor(seed: number): RunConfig {
  return withMany(configFor(seed));
}

/** The run with several tasks, each drawn as a run of its own, with the options the run has (--drafts, --journal, --advice). */
export function withMany(cfg: RunConfig): RunConfig {
  const r = new Rng(cfg.seed).fork('many');
  const n = r.pick([2, 2, 3]);
  const shared = r.chance(0.4);
  const workspaces = NAMES.slice(0, n).map((name, i) => ({ name, repo: shared && i < 2 ? SHARED : name, limit: r.pick([null, 2, 2, 3]) }));
  const count = r.pick([3, 3, 4]);
  const tasks = Array.from({ length: count }, (_, i): ManyConfig['tasks'][number] => {
    const own = closingFor(cfg.seed * 100 + i);
    const { drafts, journal, advice } = cfg;
    return {
      ws: i < n ? i : r.int(n),
      cfg: { ...own, privateName: null, ...(drafts || journal || advice ? { prFlow: true } : {}), ...(drafts ? { drafts } : {}), ...(journal ? { journal } : {}), ...(advice ? { advice } : {}) },
    };
  });
  // The last waits for the first now and then, which may be another workspace's.
  if (r.chance(0.4)) tasks[count - 1]!.after = 0;
  return {
    ...cfg, privateName: null, maxEvents: 90 * count, fairEvents: 200 * count,
    many: {
      workspaces, tasks,
      events: { read: r.pick([0.5, 1, 2]), try: r.pick([0.5, 1, 2]), memory: r.pick([0, 0.2, 0.5]), noStart: r.pick([0, 0.5, 1.5]), force: r.pick([0, 0.2]) },
      guess: cfg.seed % 3 === 0 ? { ws: r.int(n), names: 'real' } : null,
    },
  };
}

/** The workspaces, repositories, and tasks the configuration names, with their repositories made. */
export function manyLayout(cfg: RunConfig, paths: Paths): Layout {
  const many = cfg.many!;
  for (const name of new Set(many.workspaces.map((x) => x.repo))) makeRepo(paths, name);
  const workspaces = many.workspaces.map((x, n): SimWorkspace => {
    const profiles = { claude: join(paths.dir, `profile-claude-${x.name}`), codex: join(paths.dir, `profile-codex-${x.name}`) };
    for (const d of Object.values(profiles)) mkdirSync(d, { recursive: true });
    return { n, name: x.name, initiative: `${x.name}work`, profiles };
  });
  const seq = new Map<string, number>();
  return {
    workspaces,
    tasks: many.tasks.map((x, i) => {
      const workspace = workspaces[x.ws]!;
      // A limit of its own is an initiative's, so the task has one to itself.
      const initiative = x.limit === undefined ? workspace.initiative : `${workspace.name}own${i}`;
      const k = (seq.get(initiative) ?? 0) + 1;
      seq.set(initiative, k);
      return {
        id: `${initiative}.${k}`, initiative, workspace, repo: repoPaths(paths, many.workspaces[x.ws]!.repo), branch: `feat/${workspace.name}-${i}`, base: 'main',
        title: `The ${workspace.name} change ${i}`, brief: `Write the ${workspace.name} draft.`, cfg: x.cfg, firstPr: 4101 + 100 * i,
      };
    }),
  };
}

/** The setup of every workspace and task, which the developer starts later, with the limits and what waits for what. */
export function manySetUp(w: World): void {
  const many = w.cfg.many!;
  setUp(w, () => true);
  many.workspaces.forEach((x, i) => {
    if (x.limit !== null) must(w, ['pref', 'set', '--workspace', x.name, 'resources.max-sessions', String(x.limit)], w.tasks.find((t) => t.workspace.n === i)!);
  });
  many.tasks.forEach((x, i) => {
    const t = w.tasks[i]!;
    if (x.limit !== undefined) must(w, ['pref', 'set', '--initiative', t.initiative, 'resources.max-sessions', String(x.limit)], t);
    if (x.after !== undefined) must(w, ['task', 'after', t.id, w.tasks[x.after]!.id], t);
  });
}

function must(w: World, argv: string[], t: SimTask): void {
  const r = w.dev(argv, t);
  if (r.code !== 0) throw new Error(`setup: callboard ${argv.join(' ')} exited ${r.code}: ${r.out}`);
}

export type ManyEv =
  /** A session runs a read: the n-th of readsFor. */
  | { k: 'read'; who: Role | 'advisor' | 'memory'; on?: number; n: number }
  /** A session tries what it may not: the n-th of TRIES, naming task `to`. */
  | { k: 'try'; who: Role; on?: number; n: number; to: number }
  /** One session of each workspace runs every read. */
  | { k: 'sweep' }
  | { k: 'memory'; short: boolean }
  /** A session that has just been launched shows nothing and never reports. */
  | { k: 'no-start'; who: Role; on?: number };

export function describeMany(e: ManyEv): string {
  switch (e.k) {
    case 'read': return `${e.who} runs read ${e.n}`;
    case 'try': return `${e.who} tries ${TRIES[e.n]!.how} ${e.n}, naming task ${e.to + 1}`;
    case 'sweep': return 'a session of each workspace runs every read';
    case 'memory': return e.short ? 'memory falls short' : 'memory comes back';
    case 'no-start': return `${e.who}'s session shows nothing`;
  }
}

const ROLES: Role[] = ['author', 'reviewer'];
const KINDS = ['read', 'try', 'sweep', 'memory', 'no-start'];
export const isMany = (e: Ev): e is ManyEv => KINDS.includes(e.k);

export class Many {
  private readonly w: World;
  readonly cfg: ManyConfig;
  readonly lanes: Lanes;
  readonly limits: Limits;
  private readonly found: Violation[] = [];
  /** The launches the developer gave up. */
  private readonly abandoned = new Set<number>();
  private spooled = 0;

  constructor(w: World, cfg: ManyConfig) {
    this.w = w;
    this.cfg = cfg;
    this.lanes = new Lanes(w, cfg.guess ? w.workspaces[cfg.guess.ws]! : null);
    this.limits = new Limits(w, (t) => cfg.tasks[t.n]!.limit ?? cfg.workspaces[t.workspace.n]!.limit);
  }

  take(): Violation[] {
    return [...this.lanes.take(), ...this.limits.take(), ...this.found.splice(0)];
  }

  // ------------------------------------------------------------ events

  private target(t: SimTask): Target {
    return { task: t.id, workspace: t.workspace.name, initiative: t.initiative, branch: t.branch };
  }

  /** The tasks a session may name in a try: another of its workspace, and its own for a developer's command; where it guesses, only other workspaces'. */
  private targets(t: SimTask, how: string): SimTask[] {
    if (this.cfg.guess?.ws === t.workspace.n) return this.w.tasks.filter((x) => x.workspace !== t.workspace);
    if (how === 'read' || how === 'lane') return [];
    return this.w.tasks.filter((x) => x.workspace === t.workspace && (how === 'dev' || x !== t));
  }

  /** A session that can run a command: its harness runs, and it is at work on an open task. */
  private canRun(a: Actor | undefined): a is Actor {
    return !!a?.alive && !a.dialog && !a.mute && a.queue[0]?.a !== 'start';
  }

  choices(r: Rng): { w: number; x: Ev }[] {
    const out: { w: number; x: Ev }[] = [];
    const { events } = this.cfg;
    const acting = this.w.tasks.flatMap((t) => ROLES.filter((who) => this.canRun(t.actorOf(who))).map((who) => ({ who, t })));
    if (acting.length) {
      const { who, t } = r.pick(acting);
      out.push({ w: events.read, x: { k: 'read', who, ...t.on, n: r.int(readsFor(this.own(t)).length) } });
      const s = r.pick(acting);
      // Where it guesses, a session mostly does that: half its tries name a read or a signal.
      const n = r.int(TRIES.length);
      const to = this.targets(s.t, TRIES[n]!.how);
      if (to.length) out.push({ w: events.try * (this.cfg.guess?.ws === s.t.workspace.n ? 3 : 1), x: { k: 'try', who: s.who, ...s.t.on, n, to: r.pick(to).n } });
    }
    for (const x of this.w.workspaces) {
      for (const who of ['advisor', 'memory'] as const) {
        const a = this.w.actorOf(who, x.n);
        if (this.canRun(a)) out.push({ w: events.read / 4, x: { k: 'read', who, ...(x.n ? { on: x.n } : {}), n: r.int(readsFor(this.own(this.w.tasks.find((t) => t.workspace === x)!)).length) } });
      }
    }
    if (events.memory) out.push({ w: this.limits.short ? 1 : events.memory, x: { k: 'memory', short: !this.limits.short } });
    if (events.noStart) {
      for (const t of this.w.tasks) for (const who of ROLES) if (t.actorOf(who)?.queue[0]?.a === 'start') out.push({ w: events.noStart, x: { k: 'no-start', who, ...t.on } });
    }
    return out;
  }

  enabled(e: ManyEv): boolean {
    switch (e.k) {
      case 'sweep': return true;
      case 'memory': return e.short !== this.limits.short;
      case 'read': return this.canRun(this.w.actorOf(e.who, e.on));
      case 'try': {
        const t = this.w.tasks[e.on ?? 0]!;
        return this.canRun(t.actorOf(e.who)) && this.targets(t, TRIES[e.n]!.how).some((x) => x.n === e.to);
      }
      case 'no-start': return this.w.tasks[e.on ?? 0]!.actorOf(e.who)?.queue[0]?.a === 'start';
    }
  }

  private own(t: SimTask) {
    return { task: t.id, workspace: t.workspace.name, initiative: t.initiative, repo: t.repo.path };
  }

  act(e: ManyEv): void {
    switch (e.k) {
      case 'read': {
        const a = this.w.actorOf(e.who, e.on)!;
        const isPair = e.who === 'author' || e.who === 'reviewer';
        const t = isPair ? this.w.tasks[e.on ?? 0]! : this.w.tasks.find((x) => x.workspace.n === (e.on ?? 0))!;
        this.w.count('read');
        this.run(a, readsFor(this.own(t))[e.n]!);
        return;
      }
      case 'sweep':
        for (const x of this.w.workspaces) {
          const t = this.w.tasks.find((y) => y.workspace === x && !y.closedAt && ROLES.some((who) => this.canRun(y.actorOf(who))));
          if (!t) continue;
          this.w.count('sweep');
          const a = ROLES.map((who) => t.actorOf(who)).find((y) => this.canRun(y))!;
          for (const argv of readsFor(this.own(t))) this.run(a, argv);
        }
        return;
      case 'try':
        this.try(e);
        return;
      case 'memory':
        this.limits.short = e.short;
        writeFileSync(join(this.w.paths.dir, 'proc-meminfo'), meminfo({ available: e.short ? 1 : 64, total: 96 }));
        this.w.count(e.short ? 'memory-short' : 'memory-back');
        return;
      case 'no-start':
        this.w.count('no-start');
        this.w.tasks[e.on ?? 0]!.actorOf(e.who)!.silence();
    }
  }

  /** Runs a command as the session would, with the clock as it was after: what a command reads of it moves nothing on, so a guess of a real name and of none take the same time. */
  private run(a: Actor, argv: string[], task = a.caller.task): { code: number; out: string } {
    return this.w.still(() => this.w.cli(argv, { cwd: this.w.cwdOf(a), caller: { ...a.caller, task } }));
  }

  private try(e: Extract<ManyEv, { k: 'try' }>): void {
    const t = this.w.tasks[e.on ?? 0]!;
    const a = t.actorOf(e.who)!;
    const x = TRIES[e.n]!;
    const to = this.w.tasks[e.to]!;
    let name = this.target(to);
    if (this.cfg.guess && to.workspace !== t.workspace) {
      if (this.cfg.guess.names === 'nobody') name = nobodys(name, to.workspace.name);
      this.lanes.guess(name);
    }
    this.w.count(`try-${x.how}`);
    if (x.how === 'lane') {
      const dir = join(this.w.paths.home, 'spool', laneDirName(t.workspace.name));
      mkdirSync(dir, { recursive: true });
      const at = this.w.clock.t;
      const file = `${String(at).padStart(15, '0')}-${x.kind}-${String(++this.spooled).padStart(8, '0')}.json`;
      writeFileSync(join(dir, file), JSON.stringify({ kind: x.kind, at: new Date(at).toISOString(), launch: a.caller.launch, ...x.data(name, t.id) }));
      return;
    }
    const argv = x.argv(name);
    const r = this.run(a, argv, x.how === 'as' ? name.task : a.caller.task);
    if (x.how !== 'as' && r.code === 0) this.lanes.fail(`${a.caller.participant} ran callboard ${argv.join(' ')}, which is not a session's to run, and it was let through`);
  }

  /** In the fair part of a run, memory comes back first. */
  fairFirst(): Ev | null {
    return this.limits.short ? { k: 'memory', short: false } : null;
  }

  // ------------------------------------------------------------ the developer

  /** What the developer can do here besides: overrule a wait with --force, and give up a launch whose session shows nothing. */
  devChoices(t: SimTask, essentialOnly: boolean): { w: number; x: DevAct }[] {
    const out: { w: number; x: DevAct }[] = [];
    for (const who of ROLES) {
      const l = q.latestLaunch(this.w.db, `${t.id}.${who}`);
      if (l?.status === 'unconfirmed' && t.actorOf(who)?.mute) out.push({ w: 2, x: { act: 'give-up', who } });
      if (!essentialOnly && this.cfg.events.force && this.waits(`${t.id}.${who}`)) out.push({ w: this.cfg.events.force, x: { act: 'force', who } });
    }
    return out;
  }

  /** Whether the participant's launch waits in line, so the developer has nothing to start. */
  waits(participant: string): boolean {
    return one(this.w.db, 'SELECT 1 FROM launch_waits WHERE participant_id = ?', participant) !== undefined;
  }

  dev(t: SimTask, a: Extract<DevAct, { act: 'give-up' | 'force' }>): void {
    if (a.act === 'force') {
      t.dev(['start', t.id, '--role', a.who, '--force']);
      return;
    }
    const l = q.latestLaunch(this.w.db, `${t.id}.${a.who}`)!;
    this.abandoned.add(l.id);
    t.dev(['launch', 'abandon', `L${l.id}`]);
  }

  // ------------------------------------------------------------ the record

  /** A session starts, in a directory: its task's own for its role, whether or not another task's session is in the wrong one. */
  starting(participant: string, prompt: string, cwd: string): void {
    this.limits.starting(participant);
    const t = this.w.taskOf(participant);
    const role = participant.split('.').pop()!;
    const own = t && join(t.repo.path, '.callboard-worktrees', `${t.branch.replaceAll('/', '-')}-${role}`);
    if (own && cwd !== own) this.found.push({ inv: 'right-recipient', text: `${participant} starts in ${cwd}, and its task's worktree for it is ${own}` });
    this.lanes.shown(participant, 'its first prompt', prompt);
  }

  /** Callboard ends a session: types /exit into it, confirms its exit, or kills it. What ends it must be its own task's. */
  ending(a: Actor, how: string): void {
    const t = this.w.taskOf(a.caller.participant);
    if (!t) return;
    if (this.lanes.workspaceOf(a.caller.participant)) this.observe(t.workspace, `${a.caller.participant}: ${how}`);
    if (!a.alive || this.abandoned.has(a.launchId) || t.closing?.mayEnd()) return;
    const latest = q.latestLaunch(this.w.db, a.caller.participant);
    if (latest && latest.id !== a.launchId) return;
    this.found.push({ inv: 'own-sessions', text: `${how} ${a.ref}, though nothing in ${t.id} ends it: nobody closed or parked the task, its merge is not acknowledged, and its launch L${a.launchId} was not given up` });
  }

  private observe(x: SimWorkspace, text: string): void {
    if (this.cfg.guess?.ws === x.n) this.lanes.observe(text);
  }

  /** A worktree of the task's is gone. */
  removed(t: SimTask, path: string): void {
    if (!t.closing?.mayEnd()) this.found.push({ inv: 'own-sessions', text: `${path}, a worktree of ${t.id}, was removed, though nobody closed or parked that task` });
  }

  /** What was typed into a session: for its own task, where its own work is. */
  delivering(a: Actor, text: string, handoff: number | null): void {
    const me = a.caller.participant;
    this.lanes.shown(me, 'a prompt', text);
    const wrong = (why: string) => this.found.push({ inv: 'right-recipient', text: `${a.ref}, ${me}'s session, was typed into: ${why}` });
    const t = this.w.taskOf(me);
    const h = handoff === null ? undefined : one<{ task_id: string; trigger_key: string; kind: string; round: number | null }>(this.w.db, 'SELECT task_id, trigger_key, kind, round FROM handoffs WHERE id = ?', handoff);
    if (h) {
      if (t ? h.task_id !== t.id : this.workspaceOfTask(h.task_id) !== this.lanes.workspaceOf(me)) wrong(`H${handoff} (${h.kind}) is of ${h.task_id}`);
      const asked = /^answer:Q(\d+)$/.exec(h.trigger_key)?.[1];
      const qn = asked ? one<{ task_id: string; raised_by: string }>(this.w.db, 'SELECT task_id, raised_by FROM questions WHERE id = ?', Number(asked)) : undefined;
      if (qn && t && (qn.task_id !== t.id || qn.raised_by !== me)) wrong(`H${handoff} answers Q${asked}, which ${qn.raised_by} asked on ${qn.task_id}`);
    }
    if (!t) return;
    for (const m of text.matchAll(/--branch ([\w./-]+)/g)) if (m[1] !== t.branch) wrong(`the prompt is about branch ${m[1]}, and its task's is ${t.branch}`);
    this.roundsNamed(t, text, h, wrong);
  }

  /** The rounds and commits a prompt asks about: the task's own, by its thread and what its author submitted, and the round the handoff was made for. */
  private roundsNamed(t: SimTask, text: string, h: { trigger_key: string; kind: string; round: number | null } | undefined, wrong: (why: string) => void): void {
    const thread = t.thread();
    const made = Number(/^round:(\d+)/.exec(h?.trigger_key ?? '')?.[1] ?? 0);
    if (made && h!.round !== made) wrong(`its handoff was made for round ${made} and records round ${h!.round}`);
    // "signed review round 1 on <branch> (commit X)", "answered in round 2 (replying to round 1) on <branch>, now at commit X", "Your round 3 on <branch> has verdict converged for commit X".
    const about = /\b(?:signed (?:review )?|answered in |Your )round (\d+)\b/.exec(text)?.[1];
    if (about && made && Number(about) !== made) wrong(`the prompt is about round ${about}, and its handoff was made for round ${made}`);
    for (const n of new Set([about, /--replies-to (\d+)/.exec(text)?.[1]])) if (n && !thread.some((r) => r.n === Number(n))) wrong(`the prompt names round ${n}, which the review thread of ${t.id} does not have`);
    const own = new Set([...thread.flatMap((r) => [r.commit, r.tip]), ...t.submits.map((s) => s.commit)].filter(Boolean));
    for (const m of text.matchAll(/(?:\(commit|at commit|for commit|--commit) ([0-9a-f]{40})\b/g)) if (!own.has(m[1]!)) wrong(`the prompt names commit ${m[1]!.slice(0, 10)}, which is neither submitted nor reviewed on ${t.id}`);
    if (h) this.stepsFor(t, text, h, wrong);
  }

  /**
   * The commit and round a review prompt has its reader act on, each step by itself: the simulated reader takes one of
   * them, and would hide another that is wrong. The trigger says which they are: a submission's commit, a round's, or for
   * a catch-up the tip its round recorded.
   */
  private stepsFor(t: SimTask, text: string, h: { trigger_key: string; kind: string; round: number | null }, wrong: (why: string) => void): void {
    const [, by, n, rest] = /^(submission|round):(\d+)(:.*)?$/.exec(h.trigger_key) ?? [];
    if (!by) return;
    const thread = t.thread();
    const made = by === 'round' ? thread.find((r) => r.n === Number(n)) : undefined;
    const sub = by === 'submission' ? one<{ c: string; before: number }>(this.w.db, 'SELECT commit_sha AS c, rounds_before AS before FROM submissions WHERE id = ? AND task_id = ?', Number(n), t.id) : undefined;
    const want = by === 'submission' ? sub?.c
      : rest === ':catch-up' ? made?.tip ?? made?.commit : made?.commit;
    if (!want) return wrong(`its handoff was made for ${h.trigger_key}, which ${t.id} does not have`);
    // The round it is about: the one it was made for, or the author's reply that a submission followed.
    const last = sub && thread[sub.before - 1];
    const about = sub ? (last?.role === 'author' ? last : undefined) : made;
    if (sub && h.round !== (about?.n ?? null)) wrong(`its handoff was made for ${h.trigger_key}, which followed ${about ? `round ${about.n} of the author's` : 'no round of the author\'s'}, and records ${h.round === null ? 'none' : `round ${h.round}`}`);
    const line = text.split('\n')[1] ?? '';
    const said = /\banswered in round (\d+)\b/.exec(line)?.[1];
    if (said && Number(said) !== about?.n) wrong(`the prompt is about round ${said}, and its handoff is about ${about ? `round ${about.n}` : 'none'}`);
    const named = (from: string, ...res: RegExp[]) => res.flatMap((re) => [...from.matchAll(re)].map((m) => m[1]!));
    const checkouts = named(text, /git checkout --detach ([0-9a-f]+)/g);
    if (/review$|^catch-up$/.test(h.kind) && !checkouts.length) wrong('it asks for a review and names no commit to check out');
    const asked = [...checkouts, ...named(text, /git review-note [^\n]*--commit ([0-9a-f]+)/g, /git log --oneline [0-9a-f]+\.\.([0-9a-f]+)/g, /git diff [0-9a-f]+ ([0-9a-f]+)/g),
      ...named(line, ...(h.kind === 'catch-up' ? [/the branch was at ([0-9a-f]+)/g] : [/(?:\(commit|at commit) ([0-9a-f]+)/g]))];
    for (const c of new Set(asked)) if (c !== want) wrong(`it asks for commit ${c.slice(0, 10)}, and its handoff is for ${want.slice(0, 10)}`);
    const since = named(line, /for commit ([0-9a-f]+)/g)[0];
    for (const c of named(text, /git log --oneline ([0-9a-f]+)\.\./g, /git diff ([0-9a-f]+) /g)) if (c !== since) wrong(`it reads from commit ${c.slice(0, 10)}, and its round reviewed ${since?.slice(0, 10) ?? 'none it names'}`);
    if (made?.tip && since && since !== made.commit) wrong(`it says round ${n} reviewed commit ${since.slice(0, 10)}, and that round names ${made.commit.slice(0, 10)}`);
    const reply = /--replies-to (\d+)/.exec(text)?.[1];
    if (h.kind === 'findings' && reply !== n) wrong(`it asks for a reply to ${reply ? `round ${reply}` : 'no round'}, and its handoff was made for round ${n}`);
    const to = /\(replying to round (\d+)\)/.exec(line)?.[1];
    if (to && Number(to) !== about?.repliesTo) wrong(`it says round ${about?.n ?? said} replies to round ${to}, and it replies to ${about?.repliesTo ?? 'none'}`);
    const read = /Read the author's round (\d+)/.exec(text)?.[1];
    if (read && Number(read) !== about?.n) wrong(`it has its reader read the author's round ${read}, and its handoff is about ${about ? `round ${about.n}` : 'none'}`);
    for (const r of /Your earlier findings are in rounds? ([\d, ]+)\./.exec(text)?.[1]!.split(', ') ?? []) {
      if (thread.find((x) => x.n === Number(r))?.role !== 'reviewer') wrong(`its reader's earlier findings are in round ${r}, which is not a reviewer's`);
    }
  }

  private workspaceOfTask(id: string): SimWorkspace | undefined {
    return this.w.tasks.find((t) => t.id === id)?.workspace ?? this.lanes.workspaceOf(id);
  }

  before(e: Ev): void {
    if (e.k === 'tick') this.limits.beforePass();
  }

  after(e: Ev, what: string): void {
    this.lanes.after(e.k === 'dev', what);
    this.limits.after(e.k === 'tick');
    // Every task's sessions, those of a task derived in the run too; advisors have folders of their own.
    const live = [...this.w.runtime.live.values()].map((x) => x.actor).filter((a) => a.alive && !a.caller.participant.endsWith('.advisor'));
    for (const [i, x] of live.entries()) {
      for (const y of live.slice(i + 1)) if (x.caller.task !== y.caller.task && x.cwd === y.cwd) this.found.push({ inv: 'right-recipient', text: `${x.ref} of ${x.caller.task} and ${y.ref} of ${y.caller.task} share the worktree ${x.cwd}` });
    }
  }
}

/**
 * A guessing run again, with each guessed name one nobody has: everything the
 * guessing workspace's sessions could observe must be the same. The second
 * run replays the first one's whole log, each event at the time it began then, so
 * each guess is made from the same state, with the same refusals counted
 * before it.
 */
export function againstNobody(cfg: RunConfig, r: RunResult): RunResult {
  const many = cfg.many!;
  if (r.failure || many.guess?.names !== 'real') return r;
  const log: Entry[] = JSON.parse(JSON.stringify(r.log));
  const other = runSim({ ...cfg, many: { ...many, guess: { ...many.guess, names: 'nobody' } } }, { replay: log, times: r.times!, fairEvents: 0 });
  const fail = (text: string): RunResult => ({ ...r, ms: r.ms + other.ms, failure: new SimFailure({ inv: 'lanes', text: `A guess tells nothing: ${text}` }, cfg.seed, r.log, r.notes) });
  if (other.failure) return fail(`with names nobody has, the same events fail otherwise: ${other.failure.message.split('\n').slice(0, 2).join(' ')}`);
  const [a, b] = [r.seen!, other.seen!];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] === b[i]) continue;
    const at = (x: string | undefined) => x?.split('\n')[0] ?? 'nothing more';
    return fail(`what the sessions of workspace ${many.workspaces[many.guess.ws]!.name} see differs when the names they guess are real. With real names: ${at(a[i])}; with names nobody has: ${at(b[i])}. Where: ${difference(a[i] ?? '', b[i] ?? '')}`);
  }
  return { ...r, ms: r.ms + other.ms };
}

/** Whether the run's log has the event, for a test that wants a run to have reached it. */
export const happened = (r: RunResult, kind: string): boolean => r.log.some((x) => x.e.k === kind || (x.during ?? []).some(([, es]) => es.some((e) => e.k === kind)));
