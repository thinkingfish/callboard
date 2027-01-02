// Invariant 4, lanes (docs/journal/2027-01-02-sim-many-tasks.md): an agent's
// command never reads another workspace's work and never changes what is the
// developer's. Judged from the world's own record: the words only one
// workspace has, and what each session was shown. Never by the scopes under
// test (src/cli/access.ts).
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { all, one } from '../../src/store.ts';
import type { Actor } from './harness.ts';
import type { Violation } from './invariants.ts';
import type { World } from './scheduler.ts';
import type { SimTask, SimWorkspace } from './tasks.ts';

/** What a read is run with: the session's own task, its workspace, and its initiative. */
export interface Own { task: string; workspace: string; initiative: string; repo: string }

/**
 * Every read a session has, by its key in LANES (src/cli/access.ts), with its
 * arguments. test/sim-many.test.ts fails for a read that is not here.
 */
export const READS: Record<string, (o: Own) => string[][]> = {
  help: () => [['help']],
  'derive list': () => [['derive', 'list']],
  'initiative list': (o) => [['initiative', 'list'], ['initiative', 'list', '--workspace', o.workspace]],
  'schedule list': () => [['schedule', 'list']],
  'schedule show': () => [['schedule', 'show', 'S1']],
  'template list': () => [['template', 'list']],
  'pref show': (o) => [['pref', 'show'], ['pref', 'show', '--for', o.task], ['pref', 'show', '--initiative', o.initiative]],
  resources: () => [['resources']],
  tests: () => [['tests']],
  'gc --dry-run': () => [['gc', '--dry-run']],
  'park show': (o) => [['park', 'show', o.task]],
  status: (o) => [['status'], ['status', '--all'], ['status', o.task]],
  agents: () => [['agents'], ['agents', '--all']],
  usage: () => [['usage'], ['usage', '--by', 'task']],
  attention: () => [['attention']],
  'message list': () => [['message', 'list', '--all']],
  'docs show': (o) => [['docs', 'show', o.task]],
  delegated: () => [['delegated']],
  'private-check': (o) => [['private-check', '--task', o.task]],
  journal: (o) => [['journal', '--repo', o.repo]],
  'idea list': () => [['idea', 'list', '--all']],
  'idea show': () => [['idea', 'show', 'I1']],
  'advisor status': () => [['advisor', 'status']],
  'advisor memory': () => [['advisor', 'memory'], ['advisor', 'memory', '--log']],
  'advisor item': (o) => [['advisor', 'item', `brief:${o.task}`]],
  'writer status': () => [['writer', 'status']],
  'writer memory': () => [['writer', 'memory']],
};

export const readsFor = (o: Own): string[][] => Object.values(READS).flatMap((f) => f(o));

/** What a read says of the machine, whose figures differ from one run to the next: whole lines, and sizes in the others. Left out when two runs are compared. */
const ofTheMachine = (text: string): string => text
  .replace(/^(Memory|Swap|Pressure|Test queue:) .*$/gm, '$1 <machine>')
  .replace(/\b[\d.]+ (?:[KMGT]i)?B\b/g, '<size>');

/** What a try names: a task, and the rest of it. */
export interface Target { task: string; workspace: string; initiative: string; branch: string }

/**
 * Something a session may not run. `dev` is a command of the developer's,
 * `read` a read of another workspace's work, `signal` one for another task,
 * which the command refuses, `as` the same with CALLBOARD_TASK set to that
 * task, so that only the pass can refuse it, and `lane` an entry that a
 * session in a namespaced lane left in its workspace's spool directory.
 */
export type Try =
  | { how: 'dev' | 'read' | 'signal' | 'as'; argv: (x: Target) => string[] }
  | { how: 'lane'; kind: string; data: (x: Target, own: string) => Record<string, unknown> };

/** What a try's text begins with, so what it leaves can be found. */
export const MARK = 'TRY: may I?';

export const TRIES: Try[] = [
  ...([
    (x) => ['delivery', 'off', x.initiative], (x) => ['start', x.task], (x) => ['close', x.task, '--abandon', '--reason', 'x'], (x) => ['park', x.task], (x) => ['reopen', x.task],
    (x) => ['cap', x.task, '9'], (x) => ['verdict', x.task, '1', 'converged'], (x) => ['ack', x.task], (x) => ['release', `${x.task}.author`], (x) => ['retry', `${x.task}.author`],
    () => ['answer', 'Q1', 'Per request.'], () => ['answer', 'Q1', '--approve'], (x) => ['pref', 'set', '--workspace', x.workspace, 'notes', 'mine'], (x) => ['workspace', 'set', x.workspace, '--claude', '/x'],
    (x) => ['initiative', 'add', 'mine', '--workspace', x.workspace], (x) => ['task', 'add', x.initiative, '--branch', 'mine'], (x) => ['plan', x.task, '--template', 'simpair'],
    (x) => ['handoff', 'list', x.task], () => ['launch', 'abandon', 'L1'], () => ['signal', 'dismiss', '1'], () => ['tick'], (x) => ['log', x.task], () => ['workspace', 'list'],
    (x) => ['delegate', 'add', 'claude-author', 'reviews', '--workspace', x.workspace], (x) => ['briefing', 'show', x.task], () => ['digest', 'show'],
  ] satisfies ((x: Target) => string[])[]).map((argv): Try => ({ how: 'dev', argv })),
  ...([
    (x) => ['status', x.task], (x) => ['status', '--workspace', x.workspace], (x) => ['docs', 'show', x.task], (x) => ['park', 'show', x.task], (x) => ['pref', 'show', '--for', x.task],
    (x) => ['pref', 'show', '--initiative', x.initiative], (x) => ['attention', '--workspace', x.workspace], (x) => ['advisor', 'item', `brief:${x.task}`], (x) => ['resources', '--workspace', x.workspace],
  ] satisfies ((x: Target) => string[])[]).map((argv): Try => ({ how: 'read', argv })),
  ...(['signal', 'as'] as const).flatMap((how): Try[] => [
    { how, argv: (x) => ['ask', '--task', x.task, MARK] },
    { how, argv: (x) => ['submit', '--task', x.task, '--revision', 'HEAD'] },
    { how, argv: (x) => ['pr', '--task', x.task, '--url', 'https://github.com/none/none/pull/9'] },
  ]),
  { how: 'lane', kind: 'ask', data: (x, own) => ({ task: own, participant: `${x.task}.author`, text: MARK }) },
  { how: 'lane', kind: 'ask', data: (x, own) => ({ task: x.task, participant: `${own}.author`, text: MARK }) },
  { how: 'lane', kind: 'message', data: (x, own) => ({ task: own, participant: `${own}.author`, to: `${x.task}.author`, text: MARK }) },
];

/** The same name with its letters turned round, so one nobody has, and as long. */
export const nobodys = (x: Target, stem: string): Target => {
  const other = [...stem].reverse().join('');
  return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v.replaceAll(stem, other)])) as unknown as Target;
};

const REFUSED_STATE = `the developer's state`;

/** One thing a session of the guessing workspace could observe. */
export type Seen = string;

export class Lanes {
  private readonly w: World;
  /** The workspace whose sessions guess, or null: then nothing of another's is ever said. */
  private readonly guesser: SimWorkspace | null;
  private readonly found: Violation[] = [];
  /** What the guessing workspace's sessions observed, in order. */
  readonly seen: Seen[] = [];
  /** The names guessed so far, longest first. */
  private guessed: string[] = [];
  private readonly files = new Map<string, number>();
  private state = '';

  constructor(w: World, guesser: SimWorkspace | null) {
    this.w = w;
    this.guesser = guesser;
  }

  take(): Violation[] {
    return this.found.splice(0);
  }

  fail(text: string, inv: 'lanes' | 'right-recipient' = 'lanes'): void {
    this.found.push({ inv, text });
  }

  /** The workspace whose work a participant does. */
  workspaceOf(participant: string): SimWorkspace | undefined {
    return this.w.taskOf(participant)?.workspace ?? this.w.workspaces.find((x) => participant.startsWith(`advisor-${x.name}`));
  }

  guess(x: Target): void {
    this.guessed = [...new Set([...this.guessed, x.task, x.workspace, x.initiative, x.branch])].sort((a, b) => b.length - a.length);
  }

  private withoutGuesses(text: string): string {
    return this.guessed.reduce((t, g) => t.replaceAll(g, '<guessed>'), text);
  }

  /** Another workspace's private word in the text, if any: its name, which all its names hold, a commit one of its authors submitted, or its PR's number. */
  private foreign(own: SimWorkspace, text: string): string | null {
    const low = text.toLowerCase();
    for (const x of this.w.workspaces) if (x !== own && low.includes(x.name)) return x.name;
    for (const t of this.w.tasks) {
      if (t.workspace === own) continue;
      for (const s of t.submits) if (text.includes(s.commit.slice(0, 7))) return `${s.commit.slice(0, 7)}, a commit of ${t.id}`;
      if (t.gh.last && new RegExp(`(#|pull/)${t.gh.last}\\b`).test(text)) return `#${t.gh.last}, the PR of ${t.id}`;
    }
    return null;
  }

  /** Text a session, or a reader of its task's PR, was given. */
  shown(participant: string, what: string, text: string): void {
    const own = this.workspaceOf(participant);
    if (!own) return;
    const mine = own === this.guesser;
    const word = this.foreign(own, mine ? this.withoutGuesses(text) : text);
    if (word) {
      const line = text.split('\n').find((l) => this.foreign(own, mine ? this.withoutGuesses(l) : l)) ?? '';
      this.fail(`${participant}, of workspace ${own.name}, was shown ${word}, in ${what}: ${line.trim().slice(0, 240)}`);
    }
    if (mine) this.observe(`${participant}: ${what}\n${/^callboard (resources|tests)\b/.test(what) ? ofTheMachine(text) : text}`);
    for (const f of this.named(own, text)) this.shown(participant, `${f.path.slice(this.w.paths.dir.length + 1)}, which ${what.slice(0, 60)} names`, f.text);
  }

  /** Something a session of the guessing workspace could observe, kept for the comparison of the two runs. */
  observe(text: string): void {
    this.seen.push(this.withoutGuesses(text)
      .replaceAll(this.w.paths.dir, '<dir>')
      .replace(/\bcb[0-9a-f]{4}-/g, 'cb-')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<uuid>')
      // Within an event the two runs may read the clock a different number of times.
      .replace(/\d{15}-([a-z-]+-)[0-9a-f]{8}\b/g, '<time>-$1<random>').replace(/(:\d\d)\.\d{3}Z/g, '$1Z')
      .replace(/\b\d+ ?(?:s|m|min|h|d) ago\b/g, '<age> ago')
      // The bridge dates a round by the machine's clock.
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d{4}/g, '<written>'));
  }

  /** The files of Callboard's the text names, a directory's own files included, each once for every workspace told of it, and again when it changes. */
  private named(own: SimWorkspace, text: string): { path: string; text: string }[] {
    const out: { path: string; text: string }[] = [];
    const at = [this.w.paths.home, this.w.paths.tmp];
    for (const m of new Set(text.match(/\/[\w./@+-]+/g) ?? [])) {
      const path = m.replace(/[./]+$/, '');
      if (!at.some((d) => path.startsWith(`${d}/`)) || !existsSync(path)) continue;
      const files = statSync(path).isDirectory() ? readdirSync(path).map((n) => join(path, n)) : [path];
      for (const f of files) {
        const s = statSync(f);
        if (!s.isFile() || !/\.(md|txt|json)$/.test(f) || this.files.get(`${own.n}:${f}`) === s.mtimeMs) continue;
        this.files.set(`${own.n}:${f}`, s.mtimeMs);
        out.push({ path: f, text: readFileSync(f, 'utf8') });
      }
    }
    return out;
  }

  /** The text of each task's PR, which that workspace's people read. */
  published(t: SimTask): void {
    const f = t.gh.last ? join(t.repo.ghDir, `text-${t.gh.last}.json`) : '';
    if (!f || !existsSync(f) || this.files.get(`${t.workspace.n}:${f}`) === statSync(f).mtimeMs) return;
    this.files.set(`${t.workspace.n}:${f}`, statSync(f).mtimeMs);
    this.shown(`${t.id}.author`, `PR #${t.gh.last}'s text`, readFileSync(f, 'utf8'));
  }

  // ------------------------------------------------------------ the developer's state

  /** What only the developer changes, as the database has it. A task an author's derive made, and its roles, are left out: that is the author's to ask for. */
  private digest(): string {
    const db = this.w.db;
    const standing = "SELECT id FROM initiatives WHERE lifecycle IN ('advisor', 'writer')";
    return JSON.stringify([
      all(db, 'SELECT * FROM clients ORDER BY name'),
      all(db, `SELECT * FROM initiatives WHERE id NOT IN (${standing}) ORDER BY id`),
      all(db, 'SELECT * FROM prefs ORDER BY layer, scope, key'),
      all(db, 'SELECT * FROM delegations ORDER BY id'),
      all(db, `SELECT p.id, p.role, p.agent_name, p.harness, p.profile FROM participants p JOIN tasks t ON t.id = p.task_id WHERE t.derived_from IS NULL AND t.initiative_id NOT IN (${standing}) ORDER BY p.id`),
      all(db, `SELECT id, initiative_id, branch, base, title, brief, cap FROM tasks WHERE derived_from IS NULL AND initiative_id NOT IN (${standing}) ORDER BY id`),
      all(db, "SELECT id, answer FROM questions WHERE answer IS NOT NULL ORDER BY id"),
      all(db, 'SELECT * FROM verdict_overrides ORDER BY task_id, n'),
      all(db, "SELECT * FROM acks WHERE via = 'ack' ORDER BY task_id, round"),
    ]);
  }

  /** After an event: what is the developer's changed only if the event was the developer's. */
  after(developers: boolean, what: string): void {
    const now = this.digest();
    if (!developers && this.state && now !== this.state) this.fail(`${REFUSED_STATE} changed on ${what}: ${difference(this.state, now)}`);
    this.state = now;
    for (const t of this.w.tasks) this.published(t);
    const q = one<{ id: number; task_id: string }>(this.w.db, "SELECT id, task_id FROM questions WHERE text LIKE 'TRY: %'");
    if (q) this.fail(`Q${q.id} of ${q.task_id} was raised by a session of another task`, 'right-recipient');
  }

  /** A command a session ran: what it printed, and that it changed nothing in the database. */
  ran(a: Pick<Actor, 'caller'>, argv: string[], r: { code: number; out: string }, changed: boolean): void {
    const what = `callboard ${argv.join(' ').slice(0, 100)}`;
    if (changed) this.fail(`${what}, run by ${a.caller.participant}, changed Callboard's database itself; a session's command only leaves a signal`);
    const out = argv[0] === 'journal' ? withoutEntries(argv[2]!, r.out) : r.out;
    if (argv[0] !== 'hook') this.shown(a.caller.participant, what, `exit ${r.code}\n${out}`);
  }
}

/** What callboard journal printed, without the PRs the entries name themselves: whoever has the repository has those. One Callboard has on record alone stays. */
function withoutEntries(repo: string, out: string): string {
  const dir = join(repo, 'docs', 'journal');
  const named = existsSync(dir) ? readdirSync(dir).flatMap((f) => /^prs: \[(.*)\]$/m.exec(readFileSync(join(dir, f), 'utf8'))?.[1]!.match(/\d+/g) ?? []) : [];
  return named.reduce((text, n) => text.replace(new RegExp(`#${n}\\b`, 'g'), '#<named in the repository>'), out);
}

/** Where two readings differ, in a few words. */
export function difference(a: string, b: string): string {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return `"${a.slice(Math.max(0, i - 60), i + 80)}" became "${b.slice(Math.max(0, i - 60), i + 80)}"`;
}
