// Who may run which command: the lane table, what each lane may name and see,
// and the gates for an agent and for a delegate. Every command goes through
// laneGate before dispatch (src/cli.ts) runs it.
import { type ParseArgsConfig, parseArgs } from 'node:util';
import type { DB } from '../db.ts';
import { LANE_ENV } from '../lanes.ts';
import { writeSpool } from '../spool.ts';
import { one, q } from '../store.ts';
import { shellWord } from '../prefs.ts';
import { checkDelegated, taskScope } from '../delegate.ts';
import { type Self, delegateWorkspace } from '../standing.ts';
import { itemOf } from '../advisor.ts';
import { type Agent, type Named, OLD_FORM, actFor, calledNow, clientNow, ctx, die, flagValues, named, openOwn, resolveCaller } from './common.ts';

// ---------------------------------------------------------------- lanes
//
// A session Callboard launched carries CALLBOARD_PARTICIPANT, CALLBOARD_TASK,
// and CALLBOARD_LAUNCH. From such a session, a read shows only the session's
// own workspace, a signal names only its own task, and a developer action is
// refused. This is a check on Callboard's own commands, keyed on the
// environment Callboard sets: it keeps a well-behaved agent in its lane, and
// it is not isolation (see "Agent lanes" in docs/design-m1.md).

/** What a command is: a read, an agent's signal, or the developer's action. */
export type Lane = 'read' | 'signal' | 'developer';

/**
 * How a read is limited to the agent's workspace: its arguments as they run,
 * or a refusal. A scope that refuses for an argument gives each one it
 * judged as names, for the refusal's record: a second reading of the
 * arguments could take another one for it. It gives them all, never which
 * ones exist, since that is not the session's to learn.
 */
export type Scope = (args: string[], who: Agent & { client: string }, db: DB) => string[] | { refuse: string; names?: Named[] };

export interface LaneSpec {
  lane: Lane;
  /** A developer command that only reads: refused to a session all the same, but its refusal is logged and never counts toward an attention item. */
  reads?: true;
  /** For a read: what its first argument names, a workspace, an item (brief:<task>), or the ID of a task, session, or initiative; left out when it names none of these. */
  names?: 'id' | 'workspace' | 'item';
  /**
   * For a read. Left out, which is the default: the command runs with
   * --workspace <the agent's workspace>, and a --workspace naming another is refused,
   * so the command must take --workspace. 'none' opts out for a command that
   * prints no workspace's data. A function scopes the arguments itself.
   */
  scope?: 'none' | Scope;
}

/** A command's lane, or one per subcommand. A key that starts with -- is a flag, which counts wherever it stands. */
export type LaneEntry = LaneSpec | { subs: Record<string, LaneSpec>; other: LaneSpec };

export const READ: LaneSpec = { lane: 'read' };
export const SIGNAL: LaneSpec = { lane: 'signal' };
export const DEV: LaneSpec = { lane: 'developer' };
export const DEV_READ: LaneSpec = { lane: 'developer', reads: true };

/**
 * Every command's lane, applied by laneGate before dispatch. A command with
 * no entry is refused to every agent, and test/lanes.test.ts fails until it
 * has one. A subcommand with no entry takes the command's `other` lane.
 */
export const LANES: Record<string, LaneEntry> = {
  help: { lane: 'read', scope: 'none' },
  hook: SIGNAL,
  // Claude Code's status line: keeps its figures for the session's own launch, like a hook.
  statusline: SIGNAL,
  'notify-run': DEV,
  submit: SIGNAL,
  // Runs the check in the session's own checkout and records it beside the repository's git data; no database.
  check: SIGNAL,
  ask: SIGNAL,
  done: SIGNAL,
  derive: { subs: { list: READ, accept: DEV, reject: DEV }, other: SIGNAL },
  workspace: { subs: { list: DEV_READ }, other: DEV },
  // initiative list is a view, scoped to the session's workspace like status; the rest is the developer's.
  initiative: { subs: { list: READ }, other: DEV },
  delivery: DEV,
  task: DEV,
  // A workspace's schedules are its own to read; adding and changing them is the developer's.
  schedule: { subs: { list: READ, show: READ }, other: DEV },
  template: { subs: { list: { lane: 'read', scope: 'none' } }, other: DEV },
  pref: { subs: { show: { lane: 'read', scope: prefShowScope } }, other: DEV },
  config: { subs: { show: DEV_READ }, other: DEV },
  plan: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  start: DEV,
  retry: DEV,
  resources: { lane: 'read', scope: ownViewScope },
  // The test queue is every workspace's runs: a session sees its own workspace's, and the rest as counts. Moving a run first is the developer's, or a tests delegate's.
  tests: { subs: { first: DEV }, other: READ },
  // The merge line is a view, scoped to the session's workspace; moving a PR in it is the developer's, or a converged delegate's.
  merge: { subs: { first: DEV }, other: READ },
  cleanup: DEV,
  // Listing the logs due is a view, scoped to the session's workspace; deleting them is the developer's.
  gc: { subs: { '--dry-run': { lane: 'read', scope: gcScope } }, other: DEV },
  launch: DEV,
  // Asks GitHub for a run of a PR's CI: the developer's, or a converged delegate's.
  ci: DEV,
  assign: DEV,
  release: DEV,
  answer: DEV,
  answered: DEV,
  verdict: DEV,
  cap: DEV,
  ack: DEV,
  close: DEV,
  reopen: DEV,
  // park show prints a task's handoff notes: its own workspace's only. park and resume are the developer's, or a park delegate's.
  park: { subs: { show: { lane: 'read', scope: parkShowScope, names: 'id' } }, other: DEV },
  resume: DEV,
  'handoff-note': SIGNAL,
  handoff: { subs: { show: DEV_READ, list: { ...DEV_READ, names: 'id' } }, other: DEV },
  signal: DEV,
  status: { lane: 'read', scope: statusScope, names: 'id' },
  agents: READ,
  usage: READ,
  console: DEV,
  attention: READ,
  probe: DEV,
  log: { ...DEV_READ, names: 'id' },
  report: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  relay: { subs: { show: { ...DEV_READ, names: 'id' } }, other: DEV },
  // A message to another task's session: send is a session's signal, list reads its own workspace's; deliver and decline are the developer's.
  message: { subs: { send: SIGNAL, list: READ }, other: DEV },
  // The old names of relay show and relay done; the review commands it also held are gone.
  shadow: DEV,
  // A docs task's readers and the developer's read of it are the developer's; show reads one task.
  docs: { subs: { show: { lane: 'read', scope: ownTaskScope, names: 'id' } }, other: DEV },
  // delegate handoff is a delegate's own, as is the rest of its record: instruction and worknote. delegateSelf lets an agent
  // that holds a delegation run them for itself in its workspace; any other session is refused, the lists included.
  delegate: { subs: { list: DEV_READ }, other: DEV },
  instruction: { subs: { list: DEV_READ }, other: DEV },
  worknote: { subs: { list: DEV_READ }, other: DEV },
  // The delegated items, as attention --delegated lists them; taking one back is the developer's.
  delegated: { subs: { take: DEV }, other: READ },
  note: DEV,
  say: DEV,
  typing: DEV,
  tick: DEV,
  watch: DEV,
  // pr --task T --url U records the author's own task's PR, like submit; seen, retry, restore, and keep are the developer's.
  pr: { subs: { seen: DEV, retry: DEV, restore: DEV, keep: DEV }, other: SIGNAL },
  // Changes nothing and opens the database read-only, so a sandboxed author can run it; laneGate's
  // scoped reads open the database to write, so it checks itself that --task is the session's own.
  'private-check': { lane: 'read', scope: 'none' },
  'private-name': DEV,
  price: DEV,
  // Reads a repository's docs/journal/, never Callboard's database, so it shows no workspace's data.
  journal: { lane: 'read', scope: 'none' },
  // An agent reads its own workspace's ideas and proposes one from its own task; the rest is the developer's.
  idea: { subs: { list: READ, show: { lane: 'read', scope: ownIdeaScope }, propose: SIGNAL }, other: DEV },
  // Every workspace's lane: what it binds is the developer's to see, and to try.
  lanes: { subs: { show: { ...DEV_READ, names: 'workspace' } }, other: DEV },
  // The advisor's status and memory are its workspace's to read; ask and propose are the advisor's signals, answer the author's;
  // remember, forget, and decline are the memory-maker's. advisor item prints what the developer reads, for the advisor answering
  // about it: its own workspace's only. reply and checked are the advisor's answers to the developer; consult, consults, and check are the developer's.
  advisor: {
    subs: {
      status: READ, memory: READ, item: { lane: 'read', scope: itemScope, names: 'item' }, ask: SIGNAL, answer: SIGNAL, propose: SIGNAL,
      remember: SIGNAL, forget: SIGNAL, decline: SIGNAL, reply: SIGNAL, checked: SIGNAL, settle: SIGNAL,
      briefings: DEV_READ, consults: { ...DEV_READ, names: 'item' },
    },
    other: DEV,
  },
  // A briefing is the developer's to read and to ask for; only the advisor submits one, and its note for the docs.
  // A stack's overview is the developer's to read, ask for, and call off; the advisor that has it hands it in, or keeps it.
  stack: { subs: { submit: SIGNAL, same: SIGNAL, show: { ...DEV_READ, names: 'id' } }, other: DEV },
  briefing: { subs: { submit: SIGNAL, docs: SIGNAL, show: { ...DEV_READ, names: 'id' } }, other: DEV },
  // The daily digest is the developer's: it spans a workspace's tasks, and its reads and answers are the developer's own.
  digest: { subs: { show: DEV_READ, list: DEV_READ }, other: DEV },
  // The writer's status and memory are its workspace's to read; task, close, remember, and forget are its signals.
  // Asking it for docs, what it tracks, and restarting or retrying it are the developer's.
  writer: { subs: { status: READ, memory: READ, task: SIGNAL, close: SIGNAL, remember: SIGNAL, forget: SIGNAL }, other: DEV },
};

/** Commands that open no database, so they run in a namespaced lane besides the signals. */
export const NO_DATABASE = ['help', 'journal'];

/** The signals that name a task, which must be the session's own. */
export const TASK_SIGNALS = ['submit', 'check', 'ask', 'done', 'derive', 'pr', 'handoff-note'];

/** pr's developer subcommands; anything else is the agent signal pr --task T --url U. */
export const PR_SUBS = ['seen', 'retry', 'ready', 'restore', 'keep'];

/** The command name LANES knows it by: help has three spellings. */
export function laneCommand(cmd: string | undefined): string {
  return !cmd || cmd === '--help' || cmd === '-h' ? 'help' : cmd;
}

/** A command's lane, and how many leading words (command, subcommand) name it. */
export function laneOf(argv: string[]): { spec: LaneSpec; words: number } | undefined {
  const e = LANES[laneCommand(argv[0])];
  if (!e) return undefined;
  if (!('subs' in e)) return { spec: e, words: 1 };
  const sub = argv[1];
  if (sub !== undefined && Object.hasOwn(e.subs, sub)) return { spec: e.subs[sub]!, words: 2 };
  const end = argv.indexOf('--');
  const flag = argv.slice(1, end < 0 ? undefined : end).find((t) => t.startsWith('--') && Object.hasOwn(e.subs, t));
  return { spec: flag ? e.subs[flag]! : e.other, words: 1 };
}

/** The commands that act when run with nothing after them; any other alone prints its usage, or what it shows. */
export const ACTS_ALONE = new Set(['notify-run', 'console', 'gc', 'tick', 'watch']);

/** Whether a developer command only reads. */
export function onlyReads(argv: string[]): boolean {
  return laneOf(argv)?.spec.reads === true || (argv.length === 1 && !ACTS_ALONE.has(argv[0]!));
}

/** The flags of a read that name something. */
export const NAMING_FLAGS = { workspace: 'workspace', initiative: 'id', for: 'id', task: 'id' } as const;

/** What a refused read named, by its flags and its first argument. */
export function namesIn(argv: string[]): Named[] {
  const found = laneOf(argv);
  if (!found) return [];
  const text = { type: 'string', multiple: true } as const;
  // Every other flag that takes a value, for the command that has it: elsewhere what follows it is an argument.
  const options: NonNullable<ParseArgsConfig['options']> = {
    workspace: text, initiative: text, for: text, task: text, as: text,
    ...(argv[0] === 'log' ? { n: { ...text, short: 'n' } } : {}), ...(argv[0] === 'pref' ? { repo: text } : {}),
  };
  const a = parseArgs({ args: clientNow(argv.slice(found.words)), options, allowPositionals: true, strict: false });
  const flags = Object.entries(NAMING_FLAGS).flatMap(([f, kind]) => [a.values[f] ?? []].flat().flatMap((v) => (typeof v === 'string' ? named(kind, v) : [])));
  return found.spec.names ? [...flags, ...named(found.spec.names, a.positionals[0])] : flags;
}

/** The command as a refusal names it: the command, and its subcommand when the next word is one. */
export function commandWords(argv: string[]): string {
  return argv.slice(0, /^[a-z][a-z-]*$/.test(argv[1] ?? '') ? 2 : 1).join(' ');
}

/** Every workspace given with --workspace, or the old --client, by the name it has now. */
export const workspacesNamed = (tokens: string[]) => flagValues(clientNow(tokens), 'workspace').map(calledNow);

export const GC_OPTIONS = { 'dry-run': { type: 'boolean' }, workspace: { type: 'string' }, as: { type: 'string', multiple: true } } as const;
export const STATUS_OPTIONS = { all: { type: 'boolean' }, workspace: { type: 'string' } } as const;

/** The default scope: the agent's own workspace, and never another's. */
export const workspaceScope: Scope = (args, who) => {
  const named = workspacesNamed(args);
  if (named.some((c) => c !== who.client)) {
    return { refuse: `you can read only your own workspace's work (workspace ${who.client}); leave out --workspace, or pass --workspace ${who.client}` };
  }
  return named.length ? args : ['--workspace', who.client, ...args];
};

/** status: the agent's workspace, and a task only when it is that workspace's; another's is refused just as one that does not exist. */
export function statusScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const scoped = workspaceScope(args, who, db);
  if ('refuse' in scoped) return scoped;
  const tasks = parseArgs({ args: clientNow(args), options: STATUS_OPTIONS, allowPositionals: true, strict: false }).positionals;
  if (tasks.some((t) => taskScope(db, t)?.client !== who.client)) {
    return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard status ${who.task}`, names: tasks.flatMap((t) => named('id', t)) };
  }
  return scoped;
}

/** gc --dry-run: the agent's workspace. --as adds nothing for a session, whose name Callboard knows, so it may name only that. */
export function gcScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  let as: string[] | undefined;
  try {
    as = parseArgs({ args: clientNow(args), options: GC_OPTIONS, allowPositionals: true, strict: true }).values.as;
  } catch {
    // Arguments that do not parse: gc reads them the same way, and says what is wrong.
    return workspaceScope(args, who, db);
  }
  if (!as) return workspaceScope(args, who, db);
  if (as.length > 1) return { refuse: '--as names one agent' };
  const me = q.participant(db, who.participant)?.agent_name;
  if (as[0] !== me) return { refuse: `this session acts only as ${me}, its own agent name` };
  return workspaceScope(withoutAs(args).rest, who, db);
}

/** pref show: the agent's workspace, initiative, or task; never another workspace's, and no repository layer. */
export function prefShowScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const mine = { refuse: `you can read only your own workspace's preferences; for those in effect for your task, run: callboard pref show --for ${who.task}` };
  if (flagValues(args, 'repo').length) return mine;
  if (workspacesNamed(args).some((c) => c !== who.client)) return mine;
  // Another workspace's task or initiative is refused just as one that does not exist.
  for (const t of flagValues(args, 'for')) {
    if (one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', t)?.client !== who.client) return mine;
  }
  for (const i of flagValues(args, 'initiative')) {
    if (q.initiative(db, i)?.client !== who.client) return mine;
  }
  const named = ['workspace', 'for', 'initiative'].some((f) => flagValues(clientNow(args), f).length);
  return named ? args : ['--workspace', who.client, ...args];
}

/**
 * docs show <task>: only a task of the agent's own workspace. Another workspace's
 * task is refused just as one that does not exist, so the refusal says
 * nothing about it, its tracked repositories included.
 */
export function ownTaskScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const task = args.find((a) => !a.startsWith('-'));
  const client = task ? one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', task)?.client : undefined;
  if (client !== who.client) return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard docs show ${who.task}`, names: named('id', task) };
  return args;
}

/** park show <task>: only a task of the agent's own workspace. */
export function parkShowScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const task = args.find((a) => !a.startsWith('-'));
  const client = task ? one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', task)?.client : undefined;
  if (client !== who.client) return { refuse: `you can read only your own workspace's tasks; for your own, run: callboard park show ${who.task}`, names: named('id', task) };
  return args;
}

/** idea show I<n>: only an idea of the agent's own workspace; another workspace's is refused as one that does not exist. */
export function ownIdeaScope(args: string[], who: Agent & { client: string }): ReturnType<Scope> {
  if (workspacesNamed(args).some((c) => c !== who.client)) return { refuse: `you can read only your own workspace's ideas (workspace ${who.client}); leave out --workspace` };
  return [...args, '--workspace', who.client];
}

/** advisor item <kind:id>: only an item of the agent's own workspace; another workspace's is refused as one that does not exist. */
export function itemScope(args: string[], who: Agent & { client: string }, db: DB): ReturnType<Scope> {
  const ref = args.find((a) => !a.startsWith('-')) ?? '';
  let client: string | null = null;
  try {
    client = itemOf(db, ref).client;
  } catch {
    client = null;
  }
  // Not echoed: what the agent named may be another workspace's identifier.
  if (client !== who.client) return { refuse: `you can read only your own workspace's items (workspace ${who.client}): name one of its briefings, briefs, reports, PR bodies, overviews, or ideas`, names: named('item', ref) };
  return args;
}

/** resources: no flag added, because its own scoping (viewOf in src/gate.ts) shows an agent its workspace in detail and refuses another's --workspace. */
export function ownViewScope(args: string[]): string[] {
  return args;
}

/**
 * Refuses the command, telling the agent what to do instead, and records the
 * refusal in the spool, which a sandboxed agent can write: the next pass logs
 * it, and repeated refusals from one session raise an attention item. A
 * command that only reads goes as a read whoever it belongs to, with the
 * names it gave, and those its scope judged: only one that names another
 * workspace's work counts.
 */
export function refuseAgent(who: Agent, argv: string[], lane: Lane, reason: string, judged: Named[] = []): never {
  const read = lane === 'read' || (lane === 'developer' && onlyReads(argv));
  try {
    writeSpool('refused', {
      participant: who.participant, task: who.task, launch: who.launch, lane: read ? 'read' : lane,
      // The command words only, never the text an agent passed with them; of a read, also what it named.
      command: commandWords(argv).slice(0, 80), reason, ...(read ? { names: [...namesIn(argv), ...judged] } : {}),
    });
  } catch {
    /* The refusal stands even when it cannot be recorded. */
  }
  die(reason);
}

/**
 * The lane check, applied before dispatch: returns the arguments the command
 * runs with. The developer's commands run unchanged. An agent's read is
 * limited to its workspace, its signal must name its own task, and a developer
 * action is refused.
 */
export function laneGate(argv: string[]): string[] {
  const caller = resolveCaller();
  const inLane = process.env[LANE_ENV];
  if (caller.kind === 'developer' && inLane === undefined) return delegateGate(argv);
  const found = laneOf(argv);
  // A command with no lane is unknown, or new and not yet classed: it never runs for an agent.
  if (!found) die(`unknown command "${argv[0]}"; run callboard help`);
  const { spec, words } = found;
  const shown = commandWords(argv);
  if (inLane !== undefined) {
    // In a namespaced lane the database is absent: only signals, which go through the workspace's spool, and commands that need no database run.
    if (spec.lane !== 'signal' && !NO_DATABASE.includes(laneCommand(argv[0]))) {
      const task = caller.kind === 'agent' ? caller.task : '<task>';
      if (spec.lane === 'developer') {
        const plain = `${shown}: this is the developer's action; raise it with callboard ask --task ${task} "<what you need and why>" instead${insteadHint(argv, task)}`;
        if (caller.kind === 'agent') refuseAgent(caller, argv, 'developer', plain);
        die(plain);
      }
      // Given to an advisor only outside a lane: this session's lane, fixed when it started, was turned off since.
      if (argv[0] === 'advisor' && argv[1] === 'item' && caller.kind === 'agent' && caller.participant.endsWith('.advisor')) {
        die(`${shown}: this session started in workspace ${inLane}'s lane, which cannot reach Callboard's database. If your prompt names a file with the item, read that. If it gave you this command, the lane was turned off after this session started: ` +
          `read what your case holds of the item, and say in your answer (for a check, as a finding) what you could not read and that the developer can run callboard advisor restart --workspace ${shellWord(inLane)}, then ask or approve again: a session started now is outside the lane`);
      }
      die(argv[0] === 'private-check'
        ? `private-check: this session runs in workspace ${inLane}'s lane, which cannot reach Callboard's database, where the private names are. Before a push, ask the developer to run it: callboard ask --task ${task} "<what you are about to push>"`
        : `${shown}: Callboard's views are not available in this session: it runs in workspace ${inLane}'s lane, which cannot reach Callboard's database. Your prompts carry what you need; callboard submit, ask, done, and derive work as usual`);
    }
    if (caller.kind === 'developer') return argv;
  }
  if (caller.kind === 'developer') return delegateGate(argv);
  if (spec.lane === 'developer') return agentDelegateGate(caller, argv, shown);
  if (spec.lane === 'signal') {
    if (argv[0] === 'hook') {
      // A hook reports the session it runs in, and never fails the harness.
      if (caller.launch && flagValues(argv, 'launch').some((l) => l !== caller.launch)) {
        try {
          writeSpool('refused', { participant: caller.participant, task: caller.task, launch: caller.launch, lane: 'signal', command: 'hook', reason: 'a hook event for another launch' });
        } catch {
          /* never fail the harness */
        }
        process.exit(0);
      }
      return argv;
    }
    // Another launch's figures are not kept; the profile's own status line still shows.
    if (argv[0] === 'statusline' && caller.launch && flagValues(argv, 'launch').some((l) => l !== caller.launch)) return ['statusline'];
    const taskSignal = TASK_SIGNALS.includes(argv[0]!) || (argv[0] === 'idea' && argv[1] === 'propose') || (argv[0] === 'advisor' && (argv[1] === 'answer' || argv[1] === 'settle')) || (argv[0] === 'message' && argv[1] === 'send');
    // The writer asks the developer on its own task; the rest of its work goes to the docs tasks it starts.
    if (taskSignal && caller.participant.endsWith('.writer') && argv[0] !== 'ask') {
      refuseAgent(caller, argv, 'signal', `${commandWords(argv)}: the writer sends no task signal but callboard ask. A change to the docs goes to a docs task: callboard writer task W<n> ...; ` +
        'work for later goes in a docs task\'s brief, or ask the developer');
    }
    // The advisor's own task is only where its session lives: what it cannot settle goes in the briefing.
    if (taskSignal && caller.participant.endsWith('.advisor')) {
      refuseAgent(caller, argv, 'signal', `${commandWords(argv)}: the advisor sends no task signals. What you cannot settle goes in the briefing's section for it; questions for the author go through callboard advisor ask`);
    }
    if (taskSignal && flagValues(argv, 'task').some((t) => t !== caller.task)) {
      refuseAgent(caller, argv, 'signal', `${argv[0]}: a session sends signals only for its own task, ${caller.task}; run it again with --task ${caller.task}. Work on another task is the developer's to arrange: raise it with callboard ask --task ${caller.task} "<what you need>"`);
    }
    return argv;
  }
  if (spec.scope === 'none') return argv;
  const db = openOwn();
  const who = resolveCaller(db);
  if (who.kind !== 'agent') return argv;
  if (who.problem || !who.client) refuseAgent(who, argv, 'read', `${shown}: ${who.problem}`);
  const scoped = (spec.scope ?? workspaceScope)(argv.slice(words), { ...who, client: who.client }, db);
  if ('refuse' in scoped) refuseAgent(who, argv, 'read', `${shown}: ${scoped.refuse}`, scoped.names);
  return [...argv.slice(0, words), ...scoped];
}

/** The arguments without --as, and the names it gave. */
export function withoutAs(argv: string[]): { rest: string[]; as: string[] } {
  const rest: string[] = [];
  const as: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i]!;
    if (t === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    if (t === '--as') {
      if (i + 1 < argv.length) as.push(argv[++i]!);
      continue;
    }
    if (t.startsWith('--as=')) {
      as.push(t.slice(5));
      continue;
    }
    rest.push(t);
  }
  return { rest, as };
}

/** Commands only a delegate runs, by their words: the developer has nothing to name with them. */
export const DELEGATE_ONLY: Record<string, string> = {
  note: 'note is how a delegate reports on work you delegated to it',
  say: 'say is how a delegate reports on work you delegated to it',
  typing: 'typing is how a delegate reports on work you delegated to it',
  'worknote add': 'worknote add is how a delegate keeps its working notes',
  'worknote change': 'worknote change is how a delegate keeps its working notes',
  'worknote done': 'worknote done is how a delegate keeps its working notes',
  'instruction use': "a use is the delegate's to record",
};

/** The DELEGATE_ONLY entry the arguments name, if any. */
export function delegateOnly(argv: string[]): string | null {
  return DELEGATE_ONLY[`${argv[0]} ${argv[1]}`] ?? DELEGATE_ONLY[argv[0]!] ?? null;
}

/**
 * The commands of a delegate's own record (src/standing.ts): its standing
 * instructions, working notes, and handoff. No delegation kind covers them;
 * delegateSelf lets an agent run them for itself, in a workspace where it
 * holds a delegation.
 */
export function isSelfCommand(argv: string[]): boolean {
  return argv[0] === 'instruction' || argv[0] === 'worknote' || (argv[0] === 'delegate' && argv[1] === 'handoff');
}

/** The delegate running a command of its own record, once the gate has allowed it; null for the developer. */
export let self: Self | null = null;

/** Forgets the delegate that a command before this one, in the same process, was run by. */
export function noDelegate(): void {
  self = null;
}

/**
 * Whether agent may run a command of its own record, and in which workspace:
 * the one named with --workspace, or the only one where it holds a
 * delegation. A launched session passes its own workspace, and reaches no other.
 */
export function delegateSelf(db: DB, argv: string[], agent: string, client?: string): Self | { refuse: string } {
  const words = commandWords(argv);
  const named = workspacesNamed(argv);
  if (named.length > 1) return { refuse: `${words}: name one workspace` };
  if (client !== undefined) {
    if (named.length && named[0] !== client) return { refuse: `${words}: this session works in workspace ${client}, and reaches no other; leave out --workspace` };
    return { agent, client };
  }
  const r = delegateWorkspace(db, agent, named[0]);
  return 'refuse' in r ? { refuse: `${words}: ${r.refuse}` } : { agent, client: r.client };
}

/** From the developer's shell: a developer action with --as runs only under a delegation that covers it. */
export function delegateGate(argv: string[]): string[] {
  const found = laneOf(argv);
  if (!found || found.spec.lane !== 'developer') return argv;
  const { rest, as } = withoutAs(argv);
  if (!as.length) {
    const only = delegateOnly(argv);
    if (only) die(`${only}: run it with --as <agent>`);
    return argv;
  }
  if (as.length > 1 || !as[0]) die('--as names one agent');
  const db = openOwn();
  if (isSelfCommand(rest)) {
    const s = delegateSelf(db, rest, as[0]);
    if ('refuse' in s) die(s.refuse);
    self = s;
    return rest;
  }
  const r = checkDelegated(ctx(db), rest, as[0]);
  if ('refuse' in r) die(r.refuse);
  actFor(r);
  return rest;
}

/** What the agent can run in place of a developer command: for say, tried with news for another session, a message; for pref, the preferences that hold for its task. */
export function insteadHint(argv: string[], task: string): string {
  if (argv[0] === 'pref') return `. What is in effect for your task: callboard pref show --for ${task}`;
  return argv[0] === 'say'
    ? `. To pass a message to another task's session, ask the developer to relay it: callboard message send --task ${task} --to <task>.<role> "<text>"`
    : '';
}

/**
 * From a session Callboard launched: a developer action runs only when the
 * session's agent name holds a delegation covering it, within the session's
 * own workspace. --as, if given, must be that name.
 */
export function agentDelegateGate(caller: Agent, argv: string[], shown: string): string[] {
  const plain = `${shown}: this is the developer's action; raise it with callboard ask --task ${caller.task} "<what you need and why>" instead${insteadHint(argv, caller.task)}`;
  const db = openOwn();
  const who = resolveCaller(db);
  const part = q.participant(db, caller.participant);
  // A session Callboard does not know, or whose task is closed, holds no delegation: the plain refusal, as before delegations.
  if (who.kind !== 'agent' || who.problem || !who.client || !part) refuseAgent(caller, argv, 'developer', plain);
  // The writer holds no delegation: each docs task's PR body, verdicts, docs helped, merging, plan, and start stay the developer's.
  if (part.role === 'writer') {
    refuseAgent(caller, argv, 'developer', `${shown}: this is the developer's, and the writer holds no delegation. A docs task you start with callboard writer task is planned and started for you; ` +
      `anything else you need from the developer: callboard ask --task ${caller.task} "<what you need and why>"`);
  }
  const { rest, as } = withoutAs(argv);
  if (as.some((a) => a !== part.agent_name)) {
    refuseAgent(caller, argv, 'developer', `${shown}: this session acts only as ${part.agent_name}, its own agent name`);
  }
  if (!one(db, 'SELECT 1 FROM delegations WHERE agent = ? AND client = ?', part.agent_name, who.client)) refuseAgent(caller, argv, 'developer', plain);
  if (isSelfCommand(rest)) {
    const s = delegateSelf(db, rest, part.agent_name, who.client);
    if ('refuse' in s) refuseAgent(caller, argv, 'developer', s.refuse);
    self = s;
    return rest;
  }
  const r = checkDelegated(ctx(db), rest, part.agent_name, who.client);
  if ('refuse' in r) refuseAgent(caller, argv, 'developer', `${r.refuse}. Anything else: raise it with callboard ask --task ${caller.task} "<what you need and why>"${insteadHint(argv, caller.task)}`);
  actFor(r);
  return rest;
}

/**
 * A workspace was called a client before, and the client command still works
 * as workspace, and says so. The flag --client is read where a command parses
 * its flags (readingClient): only there is it known from the words of an
 * answer or a note.
 */
export function renamedCommand(argv: string[]): { argv: string[]; note: string | null } {
  if (argv[0] !== 'client') return { argv, note: null };
  const named = (cmd: string) => `callboard ${cmd} ${argv[1] ?? ''}`.trimEnd();
  return { argv: ['workspace', ...argv.slice(1)], note: `${named('client')} is now ${named('workspace')}. ${OLD_FORM}` };
}

/** Other words for a command: pref list is pref show, and initiative alone, or with only --workspace, is initiative list. */
export function sameCommand(argv: string[]): string[] {
  const [cmd, sub, ...rest] = argv;
  if (cmd === 'pref' && sub === 'list') return [cmd, 'show', ...rest];
  if (cmd === 'initiative' && (sub === undefined || /^--(workspace|client)(=|$)/.test(sub))) return [cmd, 'list', ...argv.slice(1)];
  return argv;
}
