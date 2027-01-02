// What the commands share: their arguments, standard input and output, the
// database and context they run against, the tick lock, who is calling, and
// who acts for the developer.
import { spawnSync } from '../spawn.ts';
import { type ParseArgsConfig, parseArgs } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { type DB, getSetting, openDb, openDbReadOnly } from '../db.ts';
import { LANE_ENV } from '../lanes.ts';
import { dbPath } from '../paths.ts';
import { readBeforeClose } from '../prwatch.ts';
import { type Requester, all, one, q, sessionsStarted } from '../store.ts';
import { TMUX_SERVER_SETTING, type TmuxAdapter, TmuxTimeout, adapterNow } from '../adapters/tmux.ts';
import { type Ctx, ingestSpool, reconcileLaunches, refreshParticipants } from '../engine.ts';
import type { TemplateRole } from '../launch.ts';
import type { TaskFilter } from '../view.ts';
import { holderText, passesOf, stuckAction, stuckLine } from '../gate.ts';
import { githubBudget } from '../github.ts';
import { type Holder, type Lock, TICK_LOCK, acquireWaiting, progress, stuck } from '../ticklock.ts';
import type { Acting } from '../delegate.ts';
import { parseItem } from '../core/advisor.ts';
import { workspaceNow } from '../renamemoves.ts';
import type { LaneSpec } from './access.ts';

/** The report --report names, as R2 or 2; dies on anything else. */
export function reportRef(ref: string): number {
  const n = /^R?(\d+)$/.exec(ref)?.[1];
  if (!n) die(`--report takes a report such as R2, not ${ref}`);
  return Number(n);
}

/**
 * Shows text through the developer's pager: $PAGER, else less -R. less
 * shows the style escapes as styles when LESS is unset. False when no
 * pager could run, so the caller prints the text itself.
 */
export function page(text: string): boolean {
  const pager = process.env['PAGER']?.trim() || 'less -R';
  const r = spawnSync('sh', ['-c', pager], { input: text, stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, LESS: process.env['LESS'] ?? 'R' } });
  return !r.error && r.status !== 126 && r.status !== 127;
}

export function die(msg: string): never {
  process.stderr.write(`callboard: ${msg}\n`);
  process.exit(2);
}

export function args<const O extends NonNullable<ParseArgsConfig['options']>>(argv: string[], options: O) {
  let a;
  try {
    a = parseArgs({ args: readingClient(argv, options), options, allowPositionals: true, strict: true });
  } catch (e) {
    die((e as Error).message);
  }
  nameNow(a.values);
  return a;
}

/**
 * The arguments with the old --client and --client=NAME, which still work, as
 * --workspace: up to a bare --, after which every word is text. Only for a
 * command that reads the flag: in any other, --client is a word like the rest.
 */
export function clientNow(tokens: string[]): string[] {
  const end = tokens.indexOf('--');
  return tokens.map((t, i) => (end >= 0 && i > end ? t : t.replace(/^--client(?==|$)/, '--workspace')));
}

/** A command's arguments as it parses them: where it takes --workspace, --client is that, and the command says so once. */
export function readingClient(argv: string[], options: object): string[] {
  if (!Object.hasOwn(options, 'workspace')) return argv;
  const out = clientNow(argv);
  if (!clientSaid && out.some((t, i) => t !== argv[i])) {
    clientSaid = true;
    process.stderr.write(`callboard: --client is now --workspace. ${OLD_FORM}\n`);
  }
  return out;
}

/** Puts the workspace that parsed flags name under the name it has now. */
export function nameNow(values: { workspace?: unknown }): void {
  if (typeof values.workspace === 'string') values.workspace = calledNow(values.workspace);
}

/** An argument a view does not use, refused with what does what was asked: never dropped, which would show something else than was asked for. */
export function unusedArg(view: string, arg: string, instead: string): never {
  die(`${view} takes no ${arg}. ${instead}`);
}

/** The arguments of a read-only view. It refuses, naming what to run instead, a flag it does not have and any word past the first `words`; and a flag given an empty value, which would read as no flag and show everything. */
export function viewArgs<const O extends NonNullable<ParseArgsConfig['options']>>(view: string, argv: string[], options: O, instead: string, words = 0) {
  let a;
  try {
    a = parseArgs({ args: readingClient(argv, options), options, allowPositionals: true, strict: true });
  } catch (e) {
    const flag = (e as NodeJS.ErrnoException).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' ? /'(-[^']*)'/.exec((e as Error).message)?.[1] : undefined;
    if (flag) unusedArg(view, flag, instead);
    die((e as Error).message);
  }
  // --as says for itself that it names an agent: a delegate that left it out would see every workspace.
  const empty = Object.entries(a.values).find(([k, v]) => k !== 'as' && [v].flat().includes(''))?.[0];
  if (empty) die(`${view}: --${empty} was given no value: name one, or leave out --${empty}`);
  const extra = a.positionals[words];
  if (extra !== undefined) unusedArg(view, `"${extra}"`, instead);
  nameNow(a.values);
  return a;
}

/** The workspace a view was asked for, if any. One Callboard does not know is refused: it would read as a workspace with nothing in it. */
export function knownWorkspace(db: DB, name: string | undefined): string | undefined {
  if (name !== undefined && !q.client(db, name)) die(`no workspace ${name}`);
  return name;
}

export function roleOpt(r: string | undefined): TemplateRole[] | undefined {
  if (r === undefined) return undefined;
  if (r !== 'author' && r !== 'reviewer' && r !== 'worker') die(`--role must be author, reviewer, or worker, not ${r}`);
  return [r];
}

export function idNum(s: string | undefined, prefix: string): number {
  const m = new RegExp(`^${prefix}?(\\d+)$`, 'i').exec(s ?? '');
  if (!m) die(`expected ${prefix}<number>, got "${s ?? ''}"`);
  return Number(m[1]);
}

/**
 * What a command runs against. The CLI uses the defaults. Tests run commands
 * in their own process (test/inprocess.ts): the deterministic simulator
 * (test/sim/) passes its simulated runtime and its open database, and both
 * it and the end-to-end tests pass the command's standard input and collect
 * the databases it opens, to close them once it returns.
 */
export interface CliIo {
  adapter?: TmuxAdapter;
  /** Standard input, all of it; when given, standard input is not a terminal. */
  stdin?: string;
  db?: DB;
  /** When given, every database the command opens is added here, for its caller to close. */
  opened?: DB[];
}

export let io: CliIo = {};

/** Starts a command: what it runs against, with nobody acting for the developer yet and no former name said. */
export function begin(given: CliIo): void {
  io = given;
  acting = null;
  formerSaid = new Set();
  clientSaid = false;
}

/** What a command prints: a line on standard output. */
export const say = (s: string) => process.stdout.write(`${s}\n`);

/** Opens the database read-write for this command, adding it to io.opened when the caller collects them. */
export function openOwn(): DB {
  const own = openDb(dbPath());
  io.opened?.push(own);
  return own;
}

/** All of standard input. */
export function stdinText(): string {
  return io.stdin ?? readFileSync(0, 'utf8');
}

/** Whether standard input is a terminal the developer can answer at. */
export function stdinIsTerminal(): boolean {
  return io.stdin === undefined && Boolean(process.stdin.isTTY);
}

export function ctx(db: DB): Ctx {
  // Read for each use: the watcher keeps this context for every pass. An
  // adapter passed in (the simulator's runtime) is used as it is.
  const adapter = adapterNow(() => getSetting(db, TMUX_SERVER_SETTING, ''), () => sessionsStarted(db));
  const given = io.adapter;
  return {
    db,
    get adapter() {
      return given ?? adapter();
    },
    out: (l) => process.stdout.write(`${l}\n`),
    session: !!process.env['CALLBOARD_PARTICIPANT'],
  };
}

/** How long a command waits for the tick lock: a pass takes seconds. */
export const LOCK_WAIT_S = 30;

/**
 * Takes the tick lock for what, waiting for a pass (or another command) to
 * let it go, and saying so when its holder has held it much longer than a
 * pass takes.
 */
export function tickLock(db: DB, what: string, say: (s: string) => void, onWait?: (h: Holder) => void): Lock {
  return acquireWaiting(TICK_LOCK, what, LOCK_WAIT_S, { onWait, onStuck: (h) => say(`${stuckLine(h)} To ${stuckAction(h)}`), passes: () => passesOf(db) });
}

/** Does what a pass must not do at the same time: a pass and the command would each fill the same free slot. Throws, saying what did not happen, when the lock is not let go. */
export function underTickLock<T>(c: Ctx, what: string, undone: string, step: () => T): T {
  const lock = tickLock(c.db, what, (s) => process.stderr.write(`${s}\n`));
  if ('heldBy' in lock) throw new Error(`${undone}. ${notTaken(c.db, lock.heldBy)}`);
  try {
    return step();
  } finally {
    lock.release();
  }
}

/** Why a command that needs the tick lock did not get it. */
export function notTaken(db: DB, h: Holder): string {
  const s = stuck(h, passesOf(db));
  return s ? `${stuckLine(s)} To ${stuckAction(s)}` : `${holderText(h)} still holds the tick lock after ${LOCK_WAIT_S}s; try again`;
}

/**
 * Brings hook events and session states up to date before close and its kin
 * judge the sessions. It waits for a pass that is running; if the lock is
 * not let go, it says so and the command goes on with what the last pass
 * recorded. closing: the tasks to be closed, whose PRs are read again first.
 */
export function freshenSessions(c: Ctx, say: (s: string) => void = c.out, closing: readonly string[] = []): void {
  const lock = tickLock(c.db, 'bringing sessions up to date', say);
  if ('heldBy' in lock) {
    say(`sessions not brought up to date first: ${holderText(lock.heldBy)} held the tick lock for ${LOCK_WAIT_S}s; going on with what the last pass recorded`);
    return;
  }
  try {
    githubBudget(c.db, () => {
      readBeforeClose(c, closing);
      freshen(c);
    });
  } catch (e) {
    if (!(e instanceof TmuxTimeout)) throw e;
    say(`sessions not brought up to date first: ${e.message}; going on with what the last pass recorded`);
  } finally {
    lock.release();
  }
}

/** A pass's first steps, with the tick lock held: what sessions reported, and how each stands. */
export function freshen(c: Ctx): void {
  githubBudget(c.db, () => {
    progress('taking in what sessions reported');
    ingestSpool(c);
    progress('looking at the sessions');
    reconcileLaunches(c);
    refreshParticipants(c);
  });
}

/** The answer recorded for callboard answered without --note. */
export const TERMINAL_PLACEHOLDER = '(answered in the terminal)';

/** Where an "already happened" message says it happened. */

/**
 * The tasks a multi-task ack or close acts on: the named tasks, in order and
 * without repeats, or none when --all selects them. Refuses mixing the two,
 * and a filter without --all.
 */
export function namedTasks(cmd: string, positionals: string[], v: { all?: boolean; workspace?: string; initiative?: string }, usage: string): string[] {
  if (v.all && positionals.length) die(`${cmd}: name tasks or pass --all, not both`);
  if (!v.all && (v.workspace !== undefined || v.initiative !== undefined)) die(`${cmd}: --workspace and --initiative go with --all`);
  if (!v.all && !positionals.length) die(`usage: ${usage}`);
  return [...new Set(positionals)];
}

export function filterOf(db: DB, v: { workspace?: string; initiative?: string }): { f: TaskFilter; where: string } {
  knownWorkspace(db, v.workspace);
  if (v.initiative !== undefined && !q.initiative(db, v.initiative)) die(`no initiative ${v.initiative}`);
  const parts = [v.workspace !== undefined && `workspace ${v.workspace}`, v.initiative !== undefined && `initiative ${v.initiative}`].filter(Boolean);
  return { f: { client: v.workspace, initiative: v.initiative }, where: parts.length ? ` in ${parts.join(', ')}` : '' };
}

/** Prints one task's failure as its own error line; the command goes on with the rest. */
export function failLine(msg: string): void {
  process.stderr.write(`callboard: ${msg}\n`);
  process.exitCode = 2;
}

/** A session Callboard launched, as its environment names it. */
export interface Agent {
  participant: string;
  task: string;
  launch: string | null;
}

/** The session behind a command: the developer, or an agent and, once the database is read, its workspace. */
export type Caller =
  | { kind: 'developer' }
  | (Agent & { kind: 'agent'; initiative?: string; client?: string; problem?: string });

/** What a refused read named: a workspace, or the ID of an initiative, a task, or a session. */
export interface Named {
  kind: 'workspace' | 'id';
  name: string;
}

/** What an argument names, by what it stands for; an item other than a briefing or a brief names none of these. */
export function named(kind: NonNullable<LaneSpec['names']>, arg: string | undefined): Named[] {
  if (!arg) return [];
  if (kind !== 'item') return [{ kind, name: kind === 'workspace' ? calledNow(arg) : arg }];
  const item = parseItem(arg);
  return item?.kind === 'brief' || item?.kind === 'briefing' ? [{ kind: 'id', name: item.id }] : [];
}

/** Every value given for --name, as --name V or --name=V, up to a bare --. */
export function flagValues(tokens: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === '--') break;
    if (t === `--${name}`) {
      if (i + 1 < tokens.length) out.push(tokens[++i]!);
    } else if (t.startsWith(`--${name}=`)) out.push(t.slice(name.length + 3));
  }
  return out;
}

/**
 * Who runs this command. The developer when CALLBOARD_PARTICIPANT is unset;
 * otherwise the participant and its task, and, given the database, its
 * initiative and workspace. A participant Callboard does not know, or one whose
 * task is closed, comes back with a problem: it may send signals, which
 * ingest judges, and nothing else.
 */
export function resolveCaller(db?: DB): Caller {
  const participant = process.env['CALLBOARD_PARTICIPANT'];
  if (!participant) return { kind: 'developer' };
  // Participant IDs are <task>.<role>, so the task is known without the database.
  const task = process.env['CALLBOARD_TASK'] || participant.replace(/\.[^.]*$/, '');
  const who = { kind: 'agent' as const, participant, task, launch: process.env['CALLBOARD_LAUNCH'] || null };
  if (!db) return who;
  const row = one<{ task_id: string; closed_at: string | null; initiative_id: string; client: string }>(db,
    `SELECT p.task_id, t.closed_at, t.initiative_id, i.client FROM participants p JOIN tasks t ON t.id = p.task_id
     JOIN initiatives i ON i.id = t.initiative_id WHERE p.id = ?`, participant);
  if (!row) {
    return { ...who, problem: `this session is participant ${participant}, which Callboard does not know, so it can read nothing from Callboard. Raise it with: callboard ask --task ${task} "<what you need>"` };
  }
  if (row.closed_at) {
    return { ...who, task: row.task_id, problem: `this session's task ${row.task_id} is closed, so it can read nothing from Callboard. Stop here: the developer reopens the task if there is more to do` };
  }
  return { ...who, task: row.task_id, initiative: row.initiative_id, client: row.client };
}

// ---------------------------------------------------------------- delegation
//
// A developer action taken under a delegation names its agent: with --as,
// or, from a session Callboard launched, by that session's agent name. It
// runs only when a delegation of that agent's covers it, and is logged as
// "by <agent> under delegation". This records who acted; it is not
// authentication (see "Delegations" in docs/design-m1.md).

/** The delegate taking this command's action, once the gate has allowed it; null for the developer. */
export let acting: Acting | null = null;

/** Names the delegate this command acts for the developer as. */
export function actFor(a: Acting): void {
  acting = a;
}

/** Who asks for a launch this command makes: the delegate acting, or the developer. */
export function requester(): Requester {
  return acting ? { by: 'delegate', agent: acting.agent } : { by: 'developer' };
}

/** The active initiatives the caller may see: all of them for the developer, its own workspace's for a session Callboard launched. */
export function visibleInitiatives(db: DB, client?: string): { id: string; name: string; client: string; delivery: number }[] {
  const who = resolveCaller(db);
  const mine = who.kind === 'agent' ? who.client ?? null : null;
  return all<{ id: string; name: string; client: string; delivery: number }>(db, "SELECT id, name, client, delivery FROM initiatives WHERE lifecycle = 'active' ORDER BY created_at, id")
    .filter((i) => (who.kind !== 'agent' || i.client === mine) && (!client || i.client === client));
}

/** Refuses a command that names an initiative there is none of, naming the ones there are. */
export function noInitiative(db: DB, id: string): never {
  const ids = visibleInitiatives(db).map((i) => i.id);
  die(ids.length
    ? `no initiative ${id}. The active initiatives: ${ids.join(', ')} (callboard initiative list shows each one's workspace)`
    : `no initiative ${id}, and no initiative is active. Add one first: callboard initiative add <id> --workspace W --name N [--repo PATH]`);
}

/** Reads a brief, or what names it: from the file, or from stdin when the file is -. */
export function readBrief(file: string, what = 'the brief'): string {
  try {
    return file === '-' ? stdinText() : readFileSync(file, 'utf8');
  } catch (e) {
    die(`cannot read ${what} from ${file === '-' ? 'stdin' : file}: ${(e as Error).message}`);
  }
}

/** Runs fn, and fails the command with its error's message. */
export function attempt<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    die((e as Error).message);
  }
}

/** The arguments without any --name V or --name=V, up to a bare --. */
export function withoutFlag(tokens: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === '--') {
      out.push(...tokens.slice(i));
      break;
    }
    if (t === `--${name}`) i++;
    else if (!t.startsWith(`--${name}=`)) out.push(t);
  }
  return out;
}

/** What the old form of a command or a flag says after the new one. */
export const OLD_FORM = 'The old form still works for now; use the new one.';

/** Whether this command has said that --client is now --workspace. */
export let clientSaid = false;

/** The former names this command was given and has said the new name of. */
export let formerSaid = new Set<string>();

/**
 * A workspace by the name it has now, given one a command reads as a
 * workspace: the value of its --workspace, or the word lanes show takes. A
 * former name gives the new one, and says so once on standard error. The
 * arguments themselves are never changed: only the command knows which of
 * them are flags and which are the words of an answer or a note. In a
 * namespaced lane the database is absent and nothing takes a workspace. An
 * agent is told only of its own: another's names are not its to learn.
 */
export function calledNow(name: string): string {
  if (process.env[LANE_ENV] !== undefined || !existsSync(dbPath())) return name;
  let db: DB | null = null;
  let now: string | null;
  try {
    // Only read: a session's sandbox may not write Callboard's home. The command itself says what is wrong with a database this cannot read.
    db = io.db ?? openDbReadOnly(dbPath());
    now = workspaceNow(db, name);
    const who = now === null ? null : resolveCaller(db);
    if (now === null || (who?.kind === 'agent' && who.client !== now)) return name;
  } catch {
    return name;
  } finally {
    if (db && db !== io.db) db.close();
  }
  if (!formerSaid.has(name)) process.stderr.write(`callboard: workspace ${name} is now ${now}; use the new name.\n`);
  formerSaid.add(name);
  return now;
}
