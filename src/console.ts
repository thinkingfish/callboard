// callboard console: a local web console over the board view model
// (board.ts). It serves one self-contained page on 127.0.0.1 and pushes the
// board to it with Server-Sent Events.
//
// It reads Callboard's state through its own database connection and never
// takes the tick lock, so it runs beside `callboard watch` or inside it
// (`callboard watch --console`). It writes nothing itself: a developer action
// runs the Callboard CLI command of the same name, and text the developer
// types goes into the session through the adapter's bracketed paste, exactly
// as if typed in tmux, so the typed-prompt hold engages.
//
// The token and the port persist in CALLBOARD_HOME (console.json, mode 0600),
// so a restarted console serves the same URL and an open page reconnects by
// itself. `--new-token` replaces the token.
//
// It keeps a record of itself in memory (src/consolelog.ts): each action
// from its request to its command's exit and what it waited on, the
// requests it serves, and the times its event loop was held up. The console
// health view (GET /api/health) shows it, and the answer dialog follows its
// own action by the id the page gave it. The screen reads the page sends
// every 1.5 s ask tmux without blocking the event loop: a slow tmux would
// otherwise hold up every page and every action.
//
// Security: every request must carry the token printed with the URL, the Host
// must be this server, and a state-changing request must be JSON and must not
// come from a foreign Origin. Any page the developer visits can send requests
// to localhost; the token and the Origin check are what stop it.
import { digestView } from './digest.ts';
import { type StackView, stackView } from './overview.ts';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { type ChildProcess, execFile } from 'node:child_process';
import { execFileSync } from './spawn.ts';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getSetting, openDb } from './db.ts';
import { nowIso, nowMs } from './clock.ts';
import { callboardBin, callboardHome, dbPath, expandHome } from './paths.ts';
import { SESSION_COLS, TMUX_SERVER_SETTING, TmuxTimeout, adapterNow } from './adapters/tmux.ts';
import { layoutPanes } from './core/layout.ts';
import { ATTENTION_SECTIONS } from './core/attention.ts';
import { boardAge } from './core/boardage.ts';
import { CONSOLE_VIEWS } from './core/views.ts';
import { judgePrompts } from './adapters/harness.ts';
import { PR_LIMIT, PR_SEARCHES, PR_TTL_MS, type PrEntry, type PrSource, type RepoPrs, bothPrs, mergePrSearches, readPrs } from './board.ts';
import { type PrSnapshot, WorkerTimeout, helper, prKey } from './consoleworker.ts';
import { parseTrack } from './core/docs.ts';
import { branchFor, branchOrDirectoryTaken, branchUseAsync, defaultBranch, freeBranchAsync, initiativeRepos, nextTaskId, validBranch } from './tasks.ts';
import { repoRoot } from './launch.ts';
import { repoAt, repoInScope, rootsFor, scanRoots, searchRepos } from './reposearch.ts';
import { remoteOf } from './derive.ts';
import { ideaView } from './ideas.ts';
import { type UsageQuery, queryError } from './usage.ts';
import { DIMENSIONS, dimensionName, MEASURES, type Dimension, type Measure, type Where, parseWhen, parseWhere } from './core/usage.ts';
import { parseIdeaId } from './core/ideas.ts';
import { bridgeVersion } from './core/thread.ts';
import { attention } from './view.ts';
import { cleanupFinding } from './delegate.ts';
import { waitingRunTask } from './testqueue.ts';
import { measuredFrom } from './stackwork.ts';
import { type ParticipantRow, type QuestionRow, all, one, q, questionTask, sessionsStarted } from './store.ts';
import { type Ctx, taskSnapshot } from './engine.ts';
import { latestConverged } from './core/codediff.ts';
import { parseMarkdown } from './core/markdown.ts';
import { parseItem } from './core/advisor.ts';
import { memoryView } from './advisor.ts';
import { codeDiff } from './publishing/codediff.ts';
import type { Round } from './core/thread.ts';
import type { SessionInfo } from './adapters/types.ts';
import { type ActionEntry, type ActionState, type ActionWait, ACTION_LIMIT, FINISHED, STALL_MS, activity, actionLog, secs, shownArg } from './consolelog.ts';
import { TICK_LOCK, WATCH_LOCK, holderOf, stuck, tickWaiters } from './ticklock.ts';
import { holderText, passesOf, viewOf, watcherAdvice, watcherHealth, watcherLine } from './gate.ts';

export const PAGE_PATH = join(import.meta.dirname, 'console.html');

/** Where the page's script takes the shared pane geometry (src/core/layout.ts), its views (src/core/views.ts), and attention's sections (src/core/attention.ts). */
const LAYOUT_MARK = '/* @layout: the console puts layoutPanes, SESSION_COLS, VIEWS, and ATTENTION_SECTIONS here */';
/** Where the page's script takes the Markdown parser (src/core/markdown.ts), which the terminal's report show uses too. */
const MARKDOWN_MARK = '/* @markdown: the console puts parseMarkdown here */';
/** Where the page's script takes the version of Callboard that served it, which it compares with the console's after a reconnect. */
const VERSION_MARK = '/* @version: the console puts PAGE_VERSION here */';

/**
 * Which Callboard a console runs: the commit of its checkout (with changes
 * not committed, when src/ or bin/ has some), and a hash of the page it
 * serves. A page whose version differs from the console's after a
 * reconnect was served by another Callboard, and says to reload it.
 */
export interface ConsoleVersion {
  commit: string;
  changed: boolean;
  page: string;
  id: string;
}

/**
 * The page as served, before its script nonce: console.html with the pane
 * geometry function and the Markdown parser put in, and the version that
 * serves it (null when none is given). Each function is its own source, as
 * Node runs it with the types stripped, so the page and the tmux board
 * share one layout rule, and the page and the terminal one Markdown reader.
 */
export function pageSource(version: ConsoleVersion | null = null): string {
  const page = readFileSync(PAGE_PATH, 'utf8');
  if (!page.includes(LAYOUT_MARK)) throw new Error(`${PAGE_PATH} has lost its layout mark`);
  if (!page.includes(MARKDOWN_MARK)) throw new Error(`${PAGE_PATH} has lost its markdown mark`);
  if (!page.includes(VERSION_MARK)) throw new Error(`${PAGE_PATH} has lost its version mark`);
  return page.replace(MARKDOWN_MARK, () => parseMarkdown.toString()).replace(LAYOUT_MARK, () => `const SESSION_COLS = ${SESSION_COLS};\n${layoutPanes.toString()}\n` +
    `/** The views, numbered in this order on the tabs and by :1, :2, and so on (src/core/views.ts). */\nconst VIEWS = ${JSON.stringify(CONSOLE_VIEWS)};\n` +
    `/** Attention's sections, in the order the attention view lists them (src/core/attention.ts). */\nconst ATTENTION_SECTIONS = ${JSON.stringify(ATTENTION_SECTIONS)};`)
    .replace(VERSION_MARK, () => `/** The Callboard that served this page (src/console.ts); null when none says. */\nconst PAGE_VERSION = ${JSON.stringify(version)};`);
}

/** The version of this Callboard and its page (ConsoleVersion), read once when the console starts. */
export function consoleVersion(page = pageSource()): ConsoleVersion {
  const root = join(import.meta.dirname, '..');
  // git's own variables would point it at another repository: a test's, or a hook's.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim();
  let commit = 'unknown';
  let changed = false;
  try {
    commit = git(['rev-parse', '--short=12', 'HEAD']);
    changed = git(['status', '--porcelain', '--', 'src', 'bin']) !== '';
  } catch {
    /* not a git checkout: the page's hash still tells one page from another */
  }
  const hash = createHash('sha256').update(page).digest('hex').slice(0, 12);
  return { commit, changed, page: hash, id: `${commit}${changed ? '+' : ''}:${hash}` };
}

/** What persists across console starts: the token, and the port each console (by --workspace) last served on. */
interface Saved {
  token: string;
  ports: Record<string, number>;
}

export function consoleStatePath(): string {
  return join(callboardHome(), 'console.json');
}

const TOKEN_RE = /^[\w-]{32}$/;

function readSaved(): Saved | null {
  try {
    const j = JSON.parse(readFileSync(consoleStatePath(), 'utf8')) as Partial<Saved>;
    if (typeof j.token !== 'string' || !TOKEN_RE.test(j.token)) return null;
    const ports: Record<string, number> = {};
    for (const [k, v] of Object.entries(j.ports ?? {})) if (Number.isInteger(v) && v > 0 && v < 65536) ports[k] = v;
    return { token: j.token, ports };
  } catch {
    return null;
  }
}

/** Writes the state readable by the developer only, replacing the file in one step. */
function writeSaved(s: Saved): void {
  const file = consoleStatePath();
  mkdirSync(callboardHome(), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

/** A board is rebuilt at least this often while a page is connected, so ages and idle turns move. */
const SLOW_MS = 10_000;
/** How long the health view says that the board's worker stopped and was restarted. */
const RESTART_NOTE_MS = 60_000;
/** How long GET /api/board waits for a board that covers what changed before the request. */
const BOARD_WAIT_MS = 15_000;
/** How long the usage pane's pivot may take before its request answers with an error. */
const USAGE_TIMEOUT_MS = 20_000;
/** A request: room for a document and a comment (each at most DOC_LIMIT) in JSON. */
const BODY_LIMIT = 512 * 1024;
const TYPE_LIMIT = 16 * 1024;
/** How long the repositories found under the roots are reused before the roots are scanned again. */
const SCAN_TTL_MS = 10 * 60_000;

export interface ConsoleOpts {
  /** 0: the port this console served on last time, or any free one. */
  port: number;
  client?: string;
  /** Replace the saved token: pages opened with the old one stop working. */
  newToken?: boolean;
  /** How often to look for a change in Callboard's state while a page is connected. */
  refreshMs?: number;
}

export interface ConsoleHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

class HttpError extends Error {
  status: number;
  /** More for the reply's JSON: a refused action's id and state. */
  extra: Record<string, unknown>;
  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

/** An argument the CLI command takes: a value that must match, and a description for the error. */
const ID = /^[\w.-]+$/;
/** --report=R<n>: an ack or close bound to the report the developer read. */
const REPORT_FLAG = /^--report=R\d+$/;

/**
 * The developer actions the console runs, each as the CLI command of the same
 * name. Agent signals (submit, ask, done, derive) are not among them. Each
 * entry checks its arguments and names what they act on, so the console can
 * keep to its --workspace.
 */
type Target = { kind: 'question' | 'idea' | 'report' | 'standing' | 'message' | 'digest' | 'overview'; id: number } | { kind: 'task' | 'participant' | 'initiative' | 'item' | 'workspace' | 'test run'; id: string };
/** input: what the command reads on stdin. repos: the repositories it names, which must be in the console's --workspace scope too. */
type Planned = {
  argv: string[]; target: Target; input?: string; repos?: string[];
  /** task add with no --repo: the initiative whose repository the CLI will use, which is checked like a named one. */
  defaultRepoOf?: string;
  /** What else it names, which must be in the console's --workspace scope too: task add --idea's idea. */
  also?: Target[];
  /** Its answer names other tasks than its target: it runs with the console's own --workspace, which keeps another workspace's out of it. */
  scoped?: boolean;
};

/**
 * Flags given as --name=value, each only if named in `allowed` (a name ending
 * in * may repeat). Passed on as --name=value, so a value that starts with a
 * dash is never read as a flag.
 */
function namedFlags(flags: string[], allowed: string[], usage: string): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = [];
  for (const f of flags) {
    const m = /^--([a-z-]+)=([\s\S]*)$/.exec(f);
    const name = m?.[1] ?? '';
    const many = allowed.includes(`${name}*`);
    if (!m || (!allowed.includes(name) && !many)) throw new HttpError(400, `${usage}; not ${f.split('=')[0]}`);
    if (!many && out.some((x) => x.name === name)) throw new HttpError(400, `--${name} is given twice`);
    out.push({ name, value: m[2]! });
  }
  return out;
}

const ACTIONS: Record<string, (a: string[]) => Planned> = {
  answer: (a) => {
    const n = qid(a[0]);
    // The answer dialog's form: --approve, --ready or --draft, --briefing=B<n>, --commit=<sha>, --comment=<text>, --body=<the edited body>.
    // The body reaches callboard answer on stdin, so its size never meets a limit on arguments.
    if (a.slice(1).some((x) => /^--(approve|comment|body|anyway|ready|draft|briefing|commit)(=|$)/.test(x))) {
      const argv = ['answer', `Q${n}`];
      let input: string | undefined;
      for (const x of a.slice(1)) {
        if (x === '--approve') argv.push('--approve');
        // Approve anyway: past the advisor's check of your edited body.
        else if (x === '--anyway') argv.push('--anyway');
        // What the approval does with the PR: marks it ready, or keeps it a draft.
        else if (x === '--ready' || x === '--draft') argv.push(x);
        // The briefing the form showed when they approved, which goes on the PR with it.
        else if (/^--briefing=B\d+$/.test(x)) argv.push(x);
        // The commit the form showed the question for: the approval is for no other.
        else if (/^--commit=[0-9a-f]{7,64}$/.test(x)) argv.push(x);
        else if (x.startsWith('--comment=')) argv.push(`--comment=${x.slice('--comment='.length)}`);
        else if (x.startsWith('--body=') && input === undefined) {
          input = x.slice('--body='.length);
          argv.push('--body', '-');
        } else throw new HttpError(400, `answer takes --approve, --anyway, --ready, --draft, --briefing=B<n>, --commit=<sha>, --comment=<text>, and one --body=<text>, not ${x.split('=')[0]}`);
      }
      return { argv, target: { kind: 'question', id: n }, input };
    }
    const text = a.slice(1).join(' ').trim();
    if (!text) throw new HttpError(400, 'answer needs the answer text: :answer Q<id> <text>');
    return { argv: ['answer', `Q${n}`, text], target: { kind: 'question', id: n } };
  },
  answered: (a) => {
    const n = qid(a[0]);
    const note = a.slice(1).join(' ').trim();
    return { argv: ['answered', `Q${n}`, ...(note ? [`--note=${note}`] : [])], target: { kind: 'question', id: n } };
  },
  verdict: (a) => {
    const [task, n, v] = a;
    // A docs task's failed check: accept it, or send it back.
    // text-only accept|return is behavior-change's old name: the CLI runs it and says the new form.
    if (task && ID.test(task) && (n === 'behavior-change' || n === 'skills' || n === 'text-only')) {
      const verbs = n === 'behavior-change' ? ['accept', 'reject'] : ['accept', 'return'];
      if (!v || !verbs.includes(v)) throw new HttpError(400, `usage: :verdict <task> ${n} ${verbs.join('|')}`);
      return { argv: ['verdict', task, n, v], target: { kind: 'task', id: task } };
    }
    if (!task || !ID.test(task) || !/^\d+$/.test(n ?? '') || (v !== 'converged' && v !== 'findings')) throw new HttpError(400, 'usage: :verdict <task> <round> converged|findings');
    return { argv: ['verdict', task, n!, v], target: { kind: 'task', id: task } };
  },
  cap: (a) => {
    const [task, n] = a;
    if (!task || !ID.test(task) || !/^\d+$/.test(n ?? '')) throw new HttpError(400, 'usage: :cap <task> <reviewer rounds>');
    return { argv: ['cap', task, n!], target: { kind: 'task', id: task } };
  },
  ack: (a) => {
    const [task, report] = a;
    // The report dialog names the report it shows, so a later one is not acknowledged unread.
    if (!task || !ID.test(task) || a.length > 2 || (report !== undefined && !REPORT_FLAG.test(report))) throw new HttpError(400, 'usage: :ack <task>');
    return { argv: ['ack', task, ...(report ? [report] : [])], target: { kind: 'task', id: task } };
  },
  // Taking a delegated item back, by its task or, when the task has more than one, by the item's key.
  // The developer's revoke of a delegate's standing instruction; the rest of instruction stays in the CLI.
  instruction: (a) => {
    const [sub, ref, ...why] = a;
    const m = /^G?(\d+)$/i.exec(ref ?? '');
    if (sub !== 'end' || !m) throw new HttpError(400, 'usage: :instruction end G<n> [because]');
    const because = why.join(' ').trim();
    return { argv: ['instruction', 'end', `G${m[1]}`, ...(because ? [`--because=${because}`] : [])], target: { kind: 'standing', id: Number(m[1]) } };
  },
  // A message an agent asked you to relay: deliver it (--text=<your edit>, which reaches the CLI on stdin), or decline it with a reason.
  message: (a) => {
    const [sub, ref, ...more] = a;
    const m = /^X?(\d+)$/i.exec(ref ?? '');
    const usage = 'usage: :message deliver X<n> [--text=<your edit>] | :message decline X<n> [<reason>]';
    if ((sub !== 'deliver' && sub !== 'decline') || !m) throw new HttpError(400, usage);
    const target: Target = { kind: 'message', id: Number(m[1]) };
    const x = `X${m[1]}`;
    if (sub === 'decline') {
      const reason = more.join(' ').trim();
      return { argv: ['message', 'decline', x, ...(reason ? [`--reason=${reason}`] : [])], target };
    }
    if (more.length > 1 || (more.length === 1 && !more[0]!.startsWith('--text='))) throw new HttpError(400, usage);
    return more.length ? { argv: ['message', 'deliver', x, '--file', '-'], target, input: more[0]!.slice('--text='.length) } : { argv: ['message', 'deliver', x], target };
  },
  take: (a) => {
    const [ref] = a;
    if (!ref || a.length !== 1 || !/^[\w.:/@+-]+$/.test(ref)) throw new HttpError(400, 'usage: :take <task>|<item>');
    return { argv: ['delegated', 'take', ref], target: ID.test(ref) ? { kind: 'task', id: ref } : { kind: 'item', id: ref } };
  },
  release: (a) => {
    const [p] = a;
    if (!p || !ID.test(p) || a.length !== 1) throw new HttpError(400, 'usage: :release <participant>');
    return { argv: ['release', p], target: { kind: 'participant', id: p } };
  },
  delivery: (a) => {
    const [mode, ini] = a;
    if ((mode !== 'on' && mode !== 'off') || !ini || !ID.test(ini) || a.length !== 2) throw new HttpError(400, 'usage: :delivery on|off <workstream>');
    return { argv: ['delivery', mode, ini], target: { kind: 'initiative', id: ini } };
  },
  start: (a) => {
    // start <task>, the new-task form's Start now, which waits while memory is short;
    // or a waiting launch's own command: start <task> --role <role> --force.
    const [task, flag, role, force] = a;
    if (task && ID.test(task) && a.length === 1) return { argv: ['start', task], target: { kind: 'task', id: task } };
    if (!task || !ID.test(task) || flag !== '--role' || !role || !['author', 'reviewer', 'worker'].includes(role) || force !== '--force' || a.length !== 4) {
      throw new HttpError(400, 'usage: :start <task>, or :start <task> --role <role> --force (to start a launch that waits for memory)');
    }
    return { argv: ['start', task, '--role', role, '--force'], target: { kind: 'task', id: task } };
  },
  // The new-task form, a queued task's brief, its title and name, and holding a task back. A brief reaches the CLI on stdin.
  task: (a) => {
    const [sub, id, ...rest] = a;
    if (!id || !ID.test(id)) throw new HttpError(400, 'usage: task add <initiative> --name=value... | task brief|title|name|move|hold|unhold|discard <task> ...');
    if (sub === 'add') {
      const usage = 'task add takes --repo=, --branch=, --base=, --name=, --title=, --template=, --brief=, --idea=, --hold=yes, and any number of --after=, --track=, --reader=';
      const flags = namedFlags(rest, ['repo', 'branch', 'base', 'name', 'title', 'template', 'brief', 'idea', 'hold', 'after*', 'track*', 'reader*'], usage);
      const argv = ['task', 'add', id];
      const repos: string[] = [];
      const also: Target[] = [];
      let input: string | undefined;
      for (const f of flags) {
        if (f.name === 'brief') {
          input = f.value;
          argv.push('--brief-file', '-');
          continue;
        }
        // The new-task form adds a task held while you read its plan.
        if (f.name === 'hold') {
          if (f.value !== 'yes') throw new HttpError(400, `--hold=yes, not --hold=${f.value}`);
          argv.push('--hold');
          continue;
        }
        if (f.name === 'repo') repos.push(f.value);
        if (f.name === 'track') {
          try {
            repos.push(parseTrack(f.value).repo);
          } catch (e) {
            throw new HttpError(400, (e as Error).message);
          }
        }
        if (f.name === 'after' && !ID.test(f.value)) throw new HttpError(400, `--after names a task, not ${f.value}`);
        // The idea is checked like the initiative, so another workspace's is refused as one that does not exist.
        if (f.name === 'idea') also.push(ideaTarget(f.value));
        argv.push(`--${f.name}=${f.value}`);
      }
      return { argv, target: { kind: 'initiative', id }, input, repos, also, ...(flags.some((f) => f.name === 'repo') ? {} : { defaultRepoOf: id }) };
    }
    if (sub === 'brief') {
      const [brief] = rest;
      if (rest.length !== 1 || !brief!.startsWith('--brief=')) throw new HttpError(400, 'usage: task brief <task> --brief=<text>');
      return { argv: ['task', 'brief', id, '--brief-file', '-'], target: { kind: 'task', id }, input: brief!.slice('--brief='.length) };
    }
    if (sub === 'title') {
      const title = rest.join(' ').trim();
      if (!title) throw new HttpError(400, 'usage: task title <task> <one-sentence tagline>');
      return { argv: ['task', 'title', id, title], target: { kind: 'task', id } };
    }
    if (sub === 'name') {
      const name = rest.join(' ').trim();
      // Empty clears it; after --, so a name that starts with a dash stays a name.
      return { argv: name ? ['task', 'name', id, '--', name] : ['task', 'name', id, '--clear'], target: { kind: 'task', id } };
    }
    if (sub === 'move') {
      const [at, other, ...extra] = rest;
      const beside = at === 'before' || at === 'behind';
      if ((!beside && at !== 'first' && at !== 'last') || beside !== (other !== undefined) || (other !== undefined && !ID.test(other)) || extra.length) throw new HttpError(400, 'usage: task move <task> first|last | task move <task> before|behind <other>');
      // The other task is checked like the first, so another workspace's is refused as one that does not exist.
      return { argv: ['task', 'move', id, at!, ...(other ? [other] : [])], target: { kind: 'task', id }, also: other ? [{ kind: 'task', id: other }] : [] };
    }
    if ((sub === 'discard' || sub === 'hold' || sub === 'unhold') && !rest.length) return { argv: ['task', sub, id], target: { kind: 'task', id } };
    throw new HttpError(400, 'usage: task add <initiative> --name=value... | task brief|title|name|move|hold|unhold|discard <task> ...');
  },
  // The ideas view: changes to an idea. A brief reaches the CLI on stdin.
  idea: (a) => {
    const [sub, ref, ...rest] = a;
    const usage = 'usage: idea edit|label|done|drop|reopen|accept|answer|split I<n> ...';
    const target = ideaTarget(ref);
    const id = `I${target.id}`;
    if ((sub === 'done' || sub === 'reopen' || sub === 'accept') && !rest.length) return { argv: ['idea', sub, id], target };
    if (sub === 'drop') {
      // --question: the answer dialog's, so a drop meant for one question is refused once the idea asks another.
      const flags = namedFlags(rest, ['reason', 'question'], 'idea drop takes --reason=<why> and --question=<text>');
      const reason = flags.find((f) => f.name === 'reason')?.value.trim();
      if (!reason) throw new HttpError(400, 'say why it is dropped: --reason=<why>');
      const question = flags.find((f) => f.name === 'question');
      return { argv: ['idea', 'drop', id, `--reason=${reason}`, ...(question ? ['--question', question.value] : [])], target };
    }
    if (sub === 'answer') {
      // The answer dialog: the text, then --question=<the question it showed>, so an answer is never
      // kept against another question. The text reaches the CLI on stdin, as a brief does.
      const [answer, ...more] = rest;
      const text = answer?.trim() ?? '';
      if (!text || text.startsWith('--')) throw new HttpError(400, 'usage: idea answer I<n> <answer> [--question=<text>]: write the answer');
      const question = namedFlags(more, ['question'], 'idea answer takes the answer and --question=<text>')[0];
      return { argv: ['idea', 'answer', id, '--answer-file', '-', ...(question ? ['--question', question.value] : [])], target, input: text };
    }
    if (sub === 'label') {
      const remove = rest.includes('--remove');
      const labels = rest.filter((x) => x !== '--remove');
      if (!labels.length || labels.some((l) => l.startsWith('-'))) throw new HttpError(400, 'usage: idea label I<n> <label>... [--remove]');
      return { argv: ['idea', 'label', id, ...labels, ...(remove ? ['--remove'] : [])], target };
    }
    if (sub === 'split') {
      const titles = rest.map((x) => x.trim()).filter(Boolean);
      if (!titles.length) throw new HttpError(400, 'usage: idea split I<n> <stage title>...');
      // idea split reads every word after the idea as a title, so a title that starts with a dash stays a title.
      return { argv: ['idea', 'split', id, ...titles], target };
    }
    if (sub === 'edit') {
      const flags = namedFlags(rest, ['title', 'brief', 'brief-path', 'blocker-kind', 'blocker', 'blocker-ref', 'first-discussed', 'source', 'initiative', 'parent'],
        'idea edit takes --title=, --brief=, --brief-path=, --blocker-kind=, --blocker=, --blocker-ref=, --first-discussed=, --source=, --initiative=, and --parent=');
      const argv = ['idea', 'edit', id];
      let input: string | undefined;
      let title: string | null = null;
      for (const f of flags) {
        if (f.name === 'title') title = f.value;
        else if (f.name === 'brief') {
          input = f.value;
          argv.push('--brief-file', '-');
        } else argv.push(`--${f.name}=${f.value}`);
      }
      // After --, so a title that starts with a dash is never read as a flag.
      if (title !== null) argv.push('--', title);
      return { argv, target, input };
    }
    throw new HttpError(400, usage);
  },
  plan: (a) => {
    const [task, ...rest] = a;
    if (!task || !ID.test(task)) throw new HttpError(400, 'usage: plan <task> [--template=T] [--swap]');
    const argv = ['plan', task];
    for (const f of rest) {
      if (f === '--swap' && !argv.includes('--swap')) argv.push(f);
      else if (/^--template=[\w.-]+$/.test(f) && !argv.some((x) => x.startsWith('--template='))) argv.push(f);
      else throw new HttpError(400, `plan takes --template=<name> and --swap here, not ${f}`);
    }
    return { argv, target: { kind: 'task', id: task } };
  },
  // A new initiative from the new-task form: its workspace decides which profiles its sessions use.
  initiative: (a) => {
    const [sub, id, ...rest] = a;
    // The workstream dialog: its name, its goal, or both.
    if (sub === 'edit' && id && ID.test(id)) {
      const flags = namedFlags(rest, ['name', 'goal'], 'initiative edit takes --name= and --goal=');
      if (!flags.length) throw new HttpError(400, 'usage: initiative edit <id> [--name=N] [--goal=G]');
      return { argv: ['initiative', 'edit', id, ...flags.map((f) => `--${f.name}=${f.value}`)], target: { kind: 'initiative', id } };
    }
    if (sub !== 'add' || !id || !ID.test(id)) throw new HttpError(400, 'usage: initiative add <id> --workspace=W --name=N [--goal=G] [--repo=PATH]');
    // --client= is the name --workspace= had; it still works, as --workspace=, so naming both is naming it twice.
    const named = rest.map((f) => (f.startsWith('--client=') ? `--workspace=${f.slice('--client='.length)}` : f));
    const flags = namedFlags(named, ['workspace', 'name', 'goal', 'repo'], 'initiative add takes --workspace=, --name=, --goal=, and --repo=');
    const client = flags.find((f) => f.name === 'workspace')?.value;
    if (!client) throw new HttpError(400, 'a new initiative needs --workspace=<workspace>: it decides which profiles its sessions use');
    return {
      argv: ['initiative', 'add', id, ...flags.map((f) => `--${f.name}=${f.value}`)],
      target: { kind: 'workspace', id: client }, repos: flags.filter((f) => f.name === 'repo').map((f) => f.value),
    };
  },
  // The advisor beside what you read: your question about an item, which reaches the CLI on stdin.
  advisor: (a) => {
    const [sub, ref, ...rest] = a;
    // Ending a busy advisor session, for the work waiting for one ([advisor-full]).
    if (sub === 'free' && ref && /^[\w.-]+$/.test(ref) && !rest.length) return { argv: ['advisor', 'free', ref], target: { kind: 'participant', id: ref } };
    if (sub !== 'consult' || !ref) throw new HttpError(400, 'usage: advisor consult <kind:id> --question=<text>, or advisor free <session>');
    const flags = namedFlags(rest, ['question'], 'advisor consult takes --question=<text>');
    const question = flags[0]?.value.trim() ?? '';
    if (!question) throw new HttpError(400, 'write your question for the advisor');
    return { argv: ['advisor', 'consult', ref, '--file', '-'], target: itemTarget(ref), input: question };
  },
  // Opening the briefing counts a read of what it shows, as briefing show does: the briefing B<n>, and the findings K<n> of the advisor's look at the PR's text.
  // Asking for one, and calling one off, run the same commands as the terminal's.
  briefing: (a) => {
    const [sub, task, ...which] = a;
    if (!task || !ID.test(task) || !(sub === 'read' ? /^(B\d+)?( ?K\d+)?$/.test(which.join(' ')) : (sub === 'ask' || sub === 'skip') && !which.length)) {
      throw new HttpError(400, 'usage: briefing read <task> [B<n>] [K<n>], briefing ask <task>, or briefing skip <task>');
    }
    return { argv: ['briefing', sub!, task, ...which], target: { kind: 'task', id: task } };
  },
  // The overview of a task's stack: showing a version is your read of it.
  stack: (a) => {
    const [sub, task, ...rest] = a;
    if (!task || !ID.test(task) || !(sub === 'read' ? /^O\d{1,9} \d{1,9}$/.test(rest.join(' ')) && rest.length === 2 : (sub === 'ask' || sub === 'skip') && !rest.length)) {
      throw new HttpError(400, 'usage: stack read <task> O<n> <version>, stack ask <task>, or stack skip <task>');
    }
    return { argv: ['stack', sub!, task, ...rest], target: { kind: 'task', id: task } };
  },
  // The digest dialog: opening it is your read; Record gives your docs answers in one step; :digest skip leaves it unread.
  digest: (a) => {
    const [sub, ref, ...rest] = a;
    const m = /^D(\d+)$/.exec(ref ?? '');
    const ok = m && (sub === 'helped' ? rest.length > 0 && rest.every((x) => /^[\w.-]+=(yes|partly|no)$/.test(x)) : (sub === 'read' || sub === 'skip') && !rest.length);
    if (!ok) throw new HttpError(400, 'usage: digest read D<n>, digest skip D<n>, or digest helped D<n> <task>=yes|partly|no...');
    return { argv: ['digest', sub!, ref!, ...rest], target: { kind: 'digest', id: Number(m[1]) } };
  },
  park: (a) => {
    const [task, ...flags] = a;
    if (!task || !ID.test(task)) throw new HttpError(400, 'usage: :park <task> [--now] [--reason=<text>]');
    for (const f of flags) if (f !== '--now' && !/^--reason=./s.test(f)) throw new HttpError(400, `park does not take ${f} here`);
    return { argv: ['park', task, ...flags], target: { kind: 'task', id: task } };
  },
  resume: (a) => {
    const [task] = a;
    if (!task || !ID.test(task) || a.length !== 1) throw new HttpError(400, 'usage: :resume <task>');
    return { argv: ['resume', task], target: { kind: 'task', id: task } };
  },
  // Moving a task's PR, with those it is stacked on, to the front of the merge line of its base branch.
  merge: (a) => {
    const [sub, task] = a;
    if (sub !== 'first' || !task || !ID.test(task) || a.length !== 2) throw new HttpError(400, 'usage: :merge first <task>');
    return { argv: ['merge', 'first', task], target: { kind: 'task', id: task }, scoped: true };
  },
  // Moving a waiting test run, by pid, or a task's next run, to the head of its lane of the test queue; --undo puts it back.
  tests: (a) => {
    const [sub, ref, undo] = a;
    if (sub !== 'first' || !ref || !(ID.test(ref)) || (undo !== undefined && undo !== '--undo') || a.length > 3) throw new HttpError(400, 'usage: :tests first <task>|<pid> [--undo]');
    return { argv: ['tests', 'first', ref, ...(undo ? [undo] : [])], target: /^\d+$/.test(ref) ? { kind: 'test run', id: ref } : { kind: 'task', id: ref } };
  },
  close: (a) => {
    const [task, ...flags] = a;
    if (!task || !ID.test(task)) throw new HttpError(400, 'usage: :close <task> [--force] [--abandon --reason=<text>]');
    for (const f of flags) if (!/^--(force|abandon)$/.test(f) && !/^--reason=./s.test(f) && !REPORT_FLAG.test(f)) throw new HttpError(400, `close does not take ${f} here`);
    return { argv: ['close', task, ...flags], target: { kind: 'task', id: task } };
  },
};

/** What a question to the advisor is about, as the scope check knows it: its task, question, report, idea, or overview. */
function itemTarget(ref: string): Target {
  const item = parseItem(ref);
  if (!item) throw new HttpError(400, `"${ref}" names nothing to ask about: briefing:<task>, brief:<task>, report:R<n>, pr-body:Q<n>, overview:O<n>, or idea:I<n>`);
  if (item.kind === 'briefing' || item.kind === 'brief') return { kind: 'task', id: item.id };
  const n = Number(item.id.slice(1));
  return item.kind === 'overview' ? { kind: 'overview', id: n } : item.kind === 'pr-body' ? { kind: 'question', id: n } : item.kind === 'report' ? { kind: 'report', id: n } : { kind: 'idea', id: n };
}

/** The idea an action names, as I3. */
function ideaTarget(s: string | undefined): { kind: 'idea'; id: number } {
  const n = parseIdeaId(s);
  if (n === null) throw new HttpError(400, `expected an idea like I3, got "${s ?? ''}"`);
  return { kind: 'idea', id: n };
}

function qid(s: string | undefined): number {
  const m = /^Q?(\d+)$/i.exec(s ?? '');
  if (!m) throw new HttpError(400, `expected a question like Q3, got "${s ?? ''}"`);
  return Number(m[1]);
}

/** The environment for a CLI action: the console's own, without an agent's identity. */
function childEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete env[k];
  return env;
}

/** How long an action's command may run before the console stops it, on Callboard's clock. */
export const ACTION_TIMEOUT_MS = 300_000;
/** How often the console looks at a running command: whether it waits for the tick lock, and whether it has run too long. */
const ACTION_POLL_MS = 250;

/** Starts a CLI action; done tells how it exited: its code (null when a signal ended it) and what it printed. */
function spawnCli(argv: string[], input?: string): { child: ChildProcess; done: Promise<{ code: number | null; output: string }> } {
  let child!: ChildProcess;
  const done = new Promise<{ code: number | null; output: string }>((ok) => {
    child = execFile(callboardBin(), argv, { env: childEnv(), maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      const code = !err ? 0 : typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null;
      ok({ code, output: `${stdout}${stderr}`.trim() });
    });
    child.stdin?.on('error', () => {});
    child.stdin?.end(input ?? '');
  });
  return { child, done };
}

/** What an action acts on, as the log names it: Q119, I3, R2, demo.1. */
function targetText(t: Target): string {
  return t.kind === 'question' ? `Q${t.id}` : t.kind === 'idea' ? `I${t.id}` : t.kind === 'report' ? `R${t.id}` : t.kind === 'standing' ? `G${t.id}` : t.kind === 'message' ? `X${t.id}` : t.kind === 'digest' ? `D${t.id}` : t.kind === 'overview' ? `O${t.id}` : String(t.id);
}

/** The command an action runs, as you would type it; text it reads on stdin shows as -. */
function commandText(argv: string[], short = false): string {
  return `callboard ${argv.map((x) => (short ? shownArg(x) : /^[\w.:=/-]+$/.test(x) ? x : JSON.stringify(x))).join(' ')}`;
}

/** An action id the page gives: letters, digits, - and _. */
const ACTION_ID = /^[\w-]{1,64}$/;

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        fail(new HttpError(413, 'request too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => {
      try {
        ok(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'));
      } catch {
        fail(new HttpError(400, 'the body is not JSON'));
      }
    });
    req.on('error', fail);
  });
}

const SECURITY_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function startConsole(o: ConsoleOpts): Promise<ConsoleHandle> {
  const db = openDb(dbPath());
  // Read for each use: the setting can change while the console runs.
  const adapter = adapterNow(() => getSetting(db, TMUX_SERVER_SETTING, ''), () => sessionsStarted(db));
  const c: Ctx = {
    db,
    get adapter() {
      return adapter();
    },
    out: () => {},
  };
  const saved = (!o.newToken && readSaved()) || { token: randomBytes(24).toString('base64url'), ports: readSaved()?.ports ?? {} };
  const token = saved.token;
  const portKey = o.client ?? '*';
  const startedAt = nowMs();
  const version = consoleVersion();
  const page = pageSource(version);
  let port = 0;

  // ---------------------------------------------------------- pull requests
  // Only yours and those you review (readPrs), fetched here, where the event
  // loop runs gh; the board's worker reads a copy of this cache.
  let ghMissing = false;
  type Section = keyof RepoPrs;
  const prCache = new Map<string, PrEntry>();
  /**
   * Changes the console has seen: each commit by another connection (when
   * data_version moves), and each thing it did or heard of itself (an
   * action, typing, a pull request fetch, a worker that stopped). A build
   * covers the changes seen when it started.
   */
  let changes = 0;
  const touch = () => void changes++;

  /** One search's open pull requests, PR_LIMIT + 1 of them so a cut shows. Read only: the console never writes to GitHub. */
  const ghList = (remote: string, args: string[]): Promise<{ rows: Record<string, unknown>[] } | { error: string; missing: boolean }> => new Promise((done) => {
    execFile('gh', ['pr', 'list', '--repo', remote, '--state', 'open', ...args, '--limit', String(PR_LIMIT + 1), '--json', 'number,title,headRefName,isDraft,url,statusCheckRollup'],
      { timeout: 30_000, maxBuffer: 4 << 20, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } },
      (err, stdout, stderr) => {
        if (err) {
          const missing = (err as { code?: unknown }).code === 'ENOENT';
          done({ error: `${stderr}`.trim().split('\n')[0] || err.message.split('\n')[0] || 'gh failed', missing });
          return;
        }
        try {
          const rows = JSON.parse(stdout) as unknown;
          done(Array.isArray(rows) ? { rows: rows as Record<string, unknown>[] } : { error: 'gh printed something other than a list', missing: false });
        } catch {
          done({ error: 'gh printed something other than JSON', missing: false });
        }
      });
  });

  const fetchPrs = (remote: string, repo: string, section: Section) => {
    const key = prKey(remote, section);
    const e = prCache.get(key) ?? { at: 0, rows: null, more: [], error: null, busy: false };
    e.busy = true;
    prCache.set(key, e);
    const searches = PR_SEARCHES[section];
    void Promise.all(searches.map((x) => ghList(remote, x.args))).then((answers) => {
      e.busy = false;
      e.at = nowMs();
      const failed = answers.find((a) => 'error' in a);
      if (failed && 'error' in failed) {
        if (failed.missing) ghMissing = true;
        e.error = failed.error;
      } else {
        const merged = mergePrSearches(repo, answers.map((a, i) => ({ query: searches[i]!.query, rows: 'rows' in a ? a.rows : [] })));
        e.rows = merged.rows;
        e.more = merged.more;
        e.error = null;
      }
      touch();
      refresh();
    });
  };
  const prSource: PrSource = {
    get ghMissing() {
      return ghMissing;
    },
    entry: (remote, section) => prCache.get(prKey(remote, section)),
    fetch: fetchPrs,
  };
  const prs = (remote: string | null, tasks: { id: string; branch: string }[]): RepoPrs => readPrs(prSource, remote, tasks);

  // ---------------------------------------------------------- the board, live
  // A worker builds the board (src/consoleworker.ts), one build at a time:
  // requests are served from the last board it sent and never wait on a
  // build, and a change while one runs is covered by one more build after it.
  const streams = new Set<ServerResponse>();
  /** The last board built, as JSON; '' before the first. */
  let board = '';
  let compare = '';
  /** How old the board is, when the page should say so, and the pause between builds. */
  const aging = boardAge();
  /** Whether a page's own action changed something no build covers yet: its build skips the pause. */
  let hurry = false;
  /** When the last build started, and the changes it covers. */
  let lastStart = 0;
  let started = -1;
  /** The changes the board covers. */
  let covered = -1;
  let building: { since: number } | null = null;
  /** When the board's last build finished, and how long it took. */
  let lastBuild: { at: number; ms: number } | null = null;
  let buildError: string | null = null;
  let restarted: { at: number; reason: string } | null = null;
  /** Worker stops in a row, and the time before which none starts again: a worker that keeps stopping is restarted less and less often. */
  let stops = 0;
  let notBefore = 0;
  /** GET /api/board requests waiting for a build that covers `need` changes, until their deadline: done(null) when one is built, or done(why not). */
  const waiters: { need: number; deadline: number; done: (why: string | null) => void }[] = [];

  const boardWorker = helper('board', (reason) => {
    stops++;
    restarted = { at: nowMs(), reason };
    notBefore = nowMs() + Math.min(60_000, 1000 * 2 ** (stops - 1));
    touch();
  });
  const usageWorker = helper('usage', () => {});

  // data_version changes whenever another connection (a tick, a CLI command) commits.
  let dataVersion = -1;
  /** The changes seen so far, counting a commit by another connection since the last look. */
  const seen = (): number => {
    const v = Number(one<{ data_version: number }>(db, 'PRAGMA data_version')!.data_version);
    if (v !== dataVersion) {
      dataVersion = v;
      touch();
    }
    return changes;
  };
  // A failed build is tried again on the same terms as a board is rebuilt, not at once, so a build that always fails does not spin.
  const stale = () => seen() > started || nowMs() - lastStart >= SLOW_MS;
  const watched = () => streams.size > 0 || waiters.length > 0;
  /** What the page shows: the last board, or before any, why there is none. */
  const shown = () => board || (buildError ? JSON.stringify({ error: `cannot build the board: ${buildError}` }) : '');
  const send = (event: string, data: string) => {
    for (const s of streams) s.write(`event: ${event}\ndata: ${data}\n\n`);
  };

  /**
   * How the board stands, for the page's notice: its age once it is old, the
   * last build failed, or the worker stopped and no board came since; and
   * then how long a build has run. All null while there is nothing to say,
   * however long a build runs.
   */
  const stateNow = (): string => {
    const now = nowMs();
    const old = aging.old(now);
    const stopped = restarted && restarted.at >= (lastBuild?.at ?? 0) ? restarted.reason : null;
    const say = old !== null || buildError !== null || stopped !== null;
    const age = say ? aging.age(now) : null;
    return JSON.stringify({
      building: say && building ? Math.floor((now - building.since) / 1000) : null,
      age: age === null ? null : Math.floor(age / 1000),
      error: buildError,
      restarted: stopped,
    });
  };
  let lastState = '';
  const pushState = () => {
    const st = stateNow();
    if (st === lastState) return;
    lastState = st;
    send('state', st);
  };

  const build = () => {
    if (building || nowMs() < notBefore) return;
    const since = nowMs();
    // Each build covers a count of its own, so a request can tell the build that runs from the one that made the board.
    touch();
    const covers = seen();
    lastStart = since;
    started = covers;
    hurry = false;
    building = { since };
    const prs: PrSnapshot = { ghMissing, entries: [...prCache] };
    void boardWorker.call({ kind: 'board', client: o.client ?? null, prs }).then((d) => {
      lastBuild = { at: nowMs(), ms: nowMs() - since };
      buildError = null;
      stops = 0;
      aging.built(since, nowMs());
      covered = covers;
      if (d.same !== compare) {
        compare = d.same;
        board = d.json;
        send('board', board);
      }
      for (const w of d.wants) {
        const e = prCache.get(prKey(w.remote, w.section));
        if (!e || (!e.busy && nowMs() - e.at > PR_TTL_MS)) fetchPrs(w.remote, w.repo, w.section);
      }
    }, (e: Error) => {
      buildError = e.message;
      aging.failed(since, nowMs());
      if (!board) send('board', shown());
    }).finally(() => {
      building = null;
      // Those this build covered have their answer: its board, or why there is none.
      for (let i = waiters.length - 1; i >= 0; i--) {
        if (waiters[i]!.need <= covers) waiters.splice(i, 1)[0]!.done(covered >= covers ? null : `cannot build the board: ${buildError}`);
      }
      pushState();
      refresh();
    });
  };

  /**
   * Starts a build if a page or a request waits on the board and it is out of
   * date; a build that runs now is followed by one more, after a pause, so
   * that changes that keep coming do not keep a core busy. A request that
   * waits, or a page's own action, has its build at once.
   */
  const refresh = () => {
    try {
      if (watched() && stale() && (hurry || waiters.length > 0 || aging.rested(nowMs()))) build();
    } catch {
      /* the next interval tries again */
    }
  };

  /**
   * Waits, without blocking, for a board that covers every change seen
   * before now, joining the build that runs if it covers them: null once
   * there is one, or why there is not, after at most BOARD_WAIT_MS. A
   * board, or a failed build, at least SLOW_MS old answers no request: the
   * same interval rebuilds the board for a page, and retries a failed build.
   */
  const fresh = (): Promise<string | null> => {
    // A board shows more than the database (git, tmux, gh, ages): one SLOW_MS old, as the page's would be rebuilt, answers no request.
    // With no build running, the request needs a new one; with one running, that one, which started after this board's.
    const old = building ? (aging.age(nowMs()) ?? Infinity) >= SLOW_MS : nowMs() - lastStart >= SLOW_MS;
    if (old && !building) touch();
    const need = old && building ? Math.max(seen(), started) : seen();
    if (board && covered >= need) return Promise.resolve(null);
    // The last build covered them, and failed: the next is tried on the usual terms.
    if (!building && started >= need && buildError) return Promise.resolve(`cannot build the board: ${buildError}`);
    return new Promise((done) => {
      waiters.push({ need, deadline: nowMs() + BOARD_WAIT_MS, done });
      refresh();
    });
  };

  const timer = setInterval(() => {
    boardWorker.expire();
    usageWorker.expire();
    const now = nowMs();
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.deadline < now) waiters.splice(i, 1)[0]!.done(`the board does not show yet what changed before this request: no build covering it finished within ${BOARD_WAIT_MS / 1000}s`);
    }
    refresh();
    pushState();
  }, o.refreshMs ?? 1000);
  const ping = setInterval(() => {
    for (const s of streams) s.write(': ping\n\n');
  }, 15_000);

  // ---------------------------------------------------------- the console's own health
  // Each action from its request to its command's exit, the requests being
  // served, and the times the event loop was held up (src/consolelog.ts);
  // GET /api/health serves them, with the watcher's health and the tick
  // lock's holder, to the console health view. Each change to an action
  // goes to the pages at once, so the dialog that sent it says what it
  // waits on.
  const log = actionLog((e) => send('action', JSON.stringify({ ...e, now: nowMs() })));
  const served = activity();
  // The loop's own measure of how long it was held up: a test clock that moves does not hold it.
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  const loopWatch = setInterval(() => {
    const ms = delay.max / 1e6;
    delay.reset();
    if (ms >= STALL_MS) served.stall(ms, nowMs());
  }, 1000);
  /** Ids the page cancelled before their request came: a request that comes late with one is refused, not run. */
  const cancelledEarly = new Set<string>();
  /** Running and queued actions: how to cancel each. */
  const cancels = new Map<string, () => void>();
  /**
   * The last action on each target (kind:id): one on the same thing waits
   * until it, and every action before it there, has ended. settled once
   * they all have; prev, the one before it.
   */
  type Lane = { entry: ActionEntry; prev: Lane | null; settled: boolean; done: Promise<void> };
  const lanes = new Map<string, Lane>();

  /**
   * Runs an action's command, after any action already queued or running
   * on the same thing, and records it all in the log: while it runs, the
   * console looks whether its command waits for the tick lock (its ticket
   * under tick.waiters/), and stops it once it has run ACTION_TIMEOUT_MS on
   * Callboard's clock, or when the page cancels it.
   */
  const runAction = async (e: ActionEntry, plan: Planned): Promise<{ code: number | null; output: string; state: ActionState }> => {
    const key = `${plan.target.kind}:${plan.target.id}`;
    const ahead = lanes.get(key) ?? null;
    let finished!: () => void;
    const own = new Promise<void>((ok) => (finished = ok));
    const mine: Lane = { entry: e, prev: ahead, settled: false, done: Promise.resolve() };
    mine.done = Promise.all([ahead?.done, own]).then(() => {
      mine.settled = true;
      if (lanes.get(key) === mine) lanes.delete(key);
    });
    lanes.set(key, mine);
    let cancelled = false;
    let stop: (() => void) | null = null;
    cancels.set(e.id, () => {
      cancelled = true;
      stop?.();
    });
    try {
      if (ahead && !ahead.settled) {
        // Named after the action that holds it up: the nearest one ahead that has not ended.
        let by: Lane = ahead;
        while (FINISHED.includes(by.entry.state) && by.prev && !by.prev.settled) by = by.prev;
        const w = log.wait(e, { kind: 'queue', since: nowMs(), detail: by.entry.command, behind: by.entry.id });
        await Promise.race([ahead.done, new Promise<void>((ok) => (stop = ok))]);
        log.endWait(e, w, nowMs());
      }
      if (cancelled) return { code: null, output: 'cancelled before its command started; nothing was run', state: 'cancelled' };
      const { child, done } = spawnCli(plan.argv, plan.input);
      e.state = 'running';
      e.startedAt = nowMs();
      e.pid = child.pid ?? null;
      log.changed(e);
      let timedOut = false;
      stop = () => {
        e.stopping = 'cancel';
        log.changed(e);
        child.kill('SIGTERM');
      };
      let lockWait: ActionWait | null = null;
      const look = setInterval(() => {
        try {
          if (e.startedAt !== null && nowMs() - e.startedAt >= ACTION_TIMEOUT_MS && !timedOut) {
            timedOut = true;
            e.stopping = 'timeout';
            log.changed(e);
            child.kill('SIGTERM');
          }
          const waiting = e.pid !== null && tickWaiters().has(e.pid);
          if (waiting) {
            const h = holderOf(TICK_LOCK);
            const detail = h ? holderText(h) : 'another Callboard command, between its take and its pid';
            if (!lockWait || lockWait.detail !== detail) {
              if (lockWait) log.endWait(e, lockWait, nowMs());
              lockWait = log.wait(e, { kind: 'tick-lock', since: nowMs(), detail, holder: h ? { pid: h.pid, what: h.what, since: h.since } : null });
            }
          } else if (lockWait) {
            log.endWait(e, lockWait, nowMs());
            lockWait = null;
          }
        } catch {
          /* the next look tries again */
        }
      }, ACTION_POLL_MS);
      const r = await done.finally(() => clearInterval(look));
      if (timedOut) {
        return { ...r, state: 'timed-out', output: `${commandText(plan.argv)} did not finish within ${ACTION_TIMEOUT_MS / 60_000} min, so the console stopped it.${r.output ? ` What it printed:\n${r.output}` : ''}` };
      }
      // A cancel that came after the command exited changes nothing: it ended as it ended.
      if (cancelled && r.code === null) return { ...r, state: 'cancelled', output: `stopped while it ran.${r.output ? ` What it printed:\n${r.output}` : ''}` };
      return { ...r, state: r.code === 0 ? 'done' : 'failed' };
    } finally {
      cancels.delete(e.id);
      finished();
    }
  };

  /** The console's health, for the console health view. */
  const health = () => {
    const now = nowMs();
    const w = watcherHealth(db, o.client ?? null);
    const watcher = holderOf(WATCH_LOCK);
    const tick = holderOf(TICK_LOCK);
    // A stuck holder has its own warning, which says what to do: advice to wait for it would contradict it.
    const held = tick !== null && stuck(tick, passesOf(db)) !== null;
    const v = viewOf(db, o.client ?? undefined);
    return {
      ok: true,
      now,
      server: { pid: process.pid, startedAt, version, node: process.version, workspace: o.client ?? null, pages: streams.size },
      board: { building: building ? building.since : null, lastBuild, error: buildError, restarted: restarted && now - restarted.at < RESTART_NOTE_MS ? restarted.reason : null },
      requests: { inFlight: served.inFlight(), slow: served.slow().slice(0, 20) },
      stalls: served.stalls().slice(0, 20),
      actions: log.list(),
      watcher: { pid: watcher?.pid ?? null, lastPass: w.lastPass, intervalS: w.intervalS, stale: w.stale, sessions: w.sessions, why: w.stale && !held ? `${watcherLine(w, v)} ${watcherAdvice(w)}` : null },
      tickLock: tick ? { pid: tick.pid, what: tick.what, since: tick.since, stuck: held, text: holderText(tick) } : null,
      waiting: tickWaiters().size,
    };
  };

  // ---------------------------------------------------------- scope
  const workspaceOf = (t: Target): string | null => {
    // An attention item: its task's workspace, or for an item of no task (a Callboard session's temp files), the finding's.
    // A waiting test run: its task's workspace; one of no task is in no workspace's scope, so only an all-workspaces console moves it.
    if (t.kind === 'test run') {
      const r = waitingRunTask(db, Number(t.id));
      if (!r.found) return null;
      return r.task ? workspaceOf({ kind: 'task', id: r.task }) : o.client ? null : '';
    }
    if (t.kind === 'item') {
      const i = attention(c).find((x) => x.key === t.id);
      if (!i) return null;
      if (i.task !== '-') return workspaceOf({ kind: 'task', id: i.task });
      return i.key.startsWith('cleanup:') ? cleanupFinding(db, i.key.slice('cleanup:'.length))?.client ?? null : null;
    }
    const row = t.kind === 'idea'
      ? one<{ client: string }>(db, 'SELECT client FROM ideas WHERE id = ?', t.id)
      : t.kind === 'report'
      ? one<{ client: string }>(db, 'SELECT i.client FROM reports r JOIN tasks t ON t.id = r.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE r.id = ?', t.id)
      : t.kind === 'question'
      // A delegate's question that names no task has its own workspace; a task's question, its task's.
      ? one<{ client: string }>(db, 'SELECT COALESCE(i.client, x.client) AS client FROM questions x LEFT JOIN tasks t ON t.id = x.task_id LEFT JOIN initiatives i ON i.id = t.initiative_id WHERE x.id = ?', t.id)
      : t.kind === 'standing'
      ? one<{ client: string }>(db, 'SELECT client FROM standing WHERE id = ?', t.id)
      : t.kind === 'message'
      // The sender's workspace, which is its target's too: ingest refuses a message to another.
      ? one<{ client: string }>(db, 'SELECT i.client FROM messages m JOIN tasks t ON t.id = m.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE m.id = ?', t.id)
      : t.kind === 'digest'
      ? one<{ client: string }>(db, 'SELECT client FROM digests WHERE id = ?', t.id)
      : t.kind === 'overview'
      ? one<{ client: string }>(db, 'SELECT client FROM overviews WHERE id = ?', t.id)
      : t.kind === 'task'
        ? one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', t.id)
        : t.kind === 'participant'
          ? one<{ client: string }>(db, 'SELECT i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE p.id = ?', t.id)
          : t.kind === 'workspace'
            ? one<{ client: string }>(db, 'SELECT name AS client FROM clients WHERE name = ?', t.id)
          : one<{ client: string }>(db, 'SELECT client FROM initiatives WHERE id = ?', t.id);
    return row?.client ?? null;
  };
  /** Refuses a target that does not exist or belongs to another workspace, the same way, so neither leaks. */
  const checkScope = (t: Target) => {
    const client = workspaceOf(t);
    if (client === null || (o.client && client !== o.client)) {
      const name = t.kind === 'question' ? `Q${t.id}` : t.kind === 'idea' ? `I${t.id}` : t.kind === 'report' ? `R${t.id}` : t.kind === 'standing' ? `G${t.id}` : t.kind === 'message' ? `X${t.id}` : t.kind === 'digest' ? `D${t.id}` : t.kind === 'overview' ? `O${t.id}` : t.id;
      const what = t.kind === 'initiative' ? 'workstream' : t.kind === 'item' ? 'attention item' : t.kind === 'standing' ? 'instruction' : t.kind;
      throw new HttpError(404, `no ${what} ${name}${o.client ? ` for workspace ${o.client}` : ''}`);
    }
  };
  /**
   * Refuses a repository another workspace's initiatives use, as one that does
   * not exist. The repository is the one the CLI records: a subdirectory or
   * a linked worktree is its repository's root (repoRoot), as task add and
   * --track resolve it.
   */
  const checkRepo = (path: string) => {
    const abs = resolve(expandHome(path));
    let root = abs;
    try {
      root = repoRoot(abs);
    } catch {
      /* not a git repository: the CLI refuses it, and the path stands for itself */
    }
    for (const p of new Set([abs, root])) {
      const hit = repoAt(db, p, []) ?? { initiatives: [] };
      if (!repoInScope(hit, o.client)) throw new HttpError(404, `no repository ${abs} for workspace ${o.client}`);
    }
    return root;
  };

  // ---------------------------------------------------------- repository search
  /** What the roots held when last scanned: rescanned on request, when the roots change, and at most every ten minutes otherwise. */
  let scan = { at: 0, roots: '', found: [] as string[] };
  const found = (rescan: boolean): string[] => {
    const roots = rootsFor(db, o.client);
    const key = roots.join('\n');
    if (rescan || key !== scan.roots || nowMs() - scan.at > SCAN_TTL_MS) scan = { at: nowMs(), roots: key, found: scanRoots(roots) };
    return scan.found;
  };

  /**
   * The participant's session, only while it is the one Callboard launched
   * for it, as tmux describes it now. Asked without blocking the event loop:
   * a tmux that is slow to answer holds up this request alone, and one that
   * does not answer is an error, never a session that has gone.
   */
  const ownSession = async (pid: unknown): Promise<{ p: ParticipantRow; ref: string; info: SessionInfo }> => {
    if (typeof pid !== 'string' || !ID.test(pid)) throw new HttpError(400, 'name a participant, e.g. callboard.3.author');
    checkScope({ kind: 'participant', id: pid });
    const p = q.participant(db, pid)!;
    if (p.status === 'external' || !p.adapter_ref) throw new HttpError(409, `${p.id} is an external session: Callboard did not launch it, so talk to it where it runs`);
    if (p.status !== 'running') throw new HttpError(409, `${p.id} is ${p.status}, not running`);
    const launch = q.latestLaunch(db, p.id);
    let info: SessionInfo | null;
    try {
      info = await adapter().inspectAsync(p.adapter_ref);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw new HttpError(504, `${e.message} about ${p.adapter_ref}, so its screen cannot be shown`);
      throw e;
    }
    if (!info || !launch || info.tag !== p.adapter_tag || info.launchId !== launch.id) {
      throw new HttpError(409, `the tmux session ${p.adapter_ref} is not the one Callboard launched for ${p.id}`);
    }
    if (!info.alive) throw new HttpError(409, `${p.id}'s harness has exited`);
    return { p, ref: p.adapter_ref, info };
  };

  // ---------------------------------------------------------- requests
  const ownHost = (h: string | undefined) => h === `127.0.0.1:${port}` || h === `localhost:${port}`;
  const ownOrigin = (origin: string) => origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
  const want = Buffer.from(token);
  const tokenOk = (given: string | null) => {
    if (!given) return false;
    const b = Buffer.from(given);
    return b.length === want.length && timingSafeEqual(b, want);
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    // A DNS-rebinding page reaches 127.0.0.1 under its own host name.
    if (!ownHost(req.headers.host)) throw new HttpError(403, 'wrong host');
    const u = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const given = u.searchParams.get('token') ?? (typeof req.headers['x-callboard-token'] === 'string' ? req.headers['x-callboard-token'] : null);
    if (!tokenOk(given)) throw new HttpError(403, 'missing or wrong token: open the URL callboard console printed');
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin !== undefined && !ownOrigin(origin)) throw new HttpError(403, `requests from ${origin} are refused`);
      if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) throw new HttpError(415, 'send JSON');
    } else if (req.method !== 'GET') throw new HttpError(405, 'GET or POST only');

    const route = `${req.method} ${u.pathname}`;
    if (route === 'GET /') {
      const nonce = randomBytes(16).toString('base64');
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      });
      res.end(page.replace('<script>', `<script nonce="${nonce}">`));
      return;
    }
    if (route === 'GET /api/board') {
      // For a script or a test: the board as of this request, so it shows what a command it just ran changed; else 503 and why not.
      const why = await fresh();
      if (why) throw new HttpError(503, why);
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8' });
      res.end(board);
      return;
    }
    if (route === 'GET /events') {
      // The last board at once, if there is one; each later board and change of state as it comes.
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
      res.write('retry: 2000\n\n');
      streams.add(res);
      req.on('close', () => streams.delete(res));
      // Which Callboard serves this stream, so a page served by another says to reload it.
      res.write(`event: hello\ndata: ${JSON.stringify({ version, startedAt, pid: process.pid })}\n\n`);
      res.write(`event: state\ndata: ${stateNow()}\n\n`);
      const b = shown();
      if (b) res.write(`event: board\ndata: ${b}\n\n`);
      refresh();
      return;
    }
    if (route === 'GET /api/usage') {
      // The agents view's usage pane: a pivot of use, estimated cost, or skill coverage over a range.
      // rows=D,D (by= the same), cols=D, where=D=V,V (repeated), measure=, top=, since=.
      const list = (k: string) => u.searchParams.getAll(k).flatMap((v) => v.split(',')).filter(Boolean).map(dimensionName);
      const rows = [...list('rows'), ...list('by')];
      const bad = [...rows, ...list('cols')].find((d) => !(DIMENSIONS as readonly string[]).includes(d));
      if (bad !== undefined) throw new HttpError(400, `rows and cols: dimensions, of ${DIMENSIONS.join(', ')}; not ${bad}`);
      const colsText = u.searchParams.get('cols');
      const cols = colsText === null ? null : dimensionName(colsText);
      const measure = u.searchParams.get('measure') ?? 'cost';
      if (!(MEASURES as readonly string[]).includes(measure)) throw new HttpError(400, `measure: ${MEASURES.join(', ')}`);
      const topText = u.searchParams.get('top');
      const top = topText === null || topText === '' ? null : Number(topText);
      const since = u.searchParams.get('since');
      let from: number | null = null;
      let where: Where = {};
      try {
        from = since && since !== 'all' ? parseWhen(since, nowMs()) : null;
        where = parseWhere(u.searchParams.getAll('where'));
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
      // A --workspace console reads only that workspace's sessions.
      const query: UsageQuery = {
        rows: (rows.length ? rows : ['task']) as Dimension[], cols: cols && cols !== 'none' ? cols as Dimension : null, where, measure: measure as Measure,
        top, since: from, client: o.client ?? null,
      };
      const err = queryError(query);
      if (err) throw new HttpError(400, err);
      // In a worker of its own, so it waits on neither a board build nor the requests behind it.
      try {
        sendJson(res, 200, { ok: true, usage: await usageWorker.call({ kind: 'usage', query }, nowMs() + USAGE_TIMEOUT_MS) });
      } catch (e) {
        if (e instanceof WorkerTimeout) {
          throw new HttpError(504, `reading the usage took longer than ${USAGE_TIMEOUT_MS / 1000}s, so Callboard stopped it: choose a shorter range or fewer dimensions and ask again`);
        }
        throw e;
      }
      return;
    }
    if (route === 'GET /api/idea') {
      // The ideas view's focused idea: its brief (text, or a document's path), tasks, and stages.
      const t = ideaTarget(u.searchParams.get('id') ?? '');
      checkScope(t);
      sendJson(res, 200, { ok: true, idea: ideaView(db, t.id) });
      return;
    }
    if (route === 'GET /api/memory') {
      // The memory view: what a workspace's advisor remembers, and each change with what prompted it. Read only: the advisor changes it.
      // client= is the name workspace= had; it still works.
      const client = u.searchParams.get('workspace') ?? u.searchParams.get('client') ?? o.client ?? '';
      if (!client || !ID.test(client)) throw new HttpError(400, 'name the workspace whose advisor\'s memory to show: workspace=<name>');
      checkScope({ kind: 'workspace', id: client });
      sendJson(res, 200, { ok: true, memory: memoryView(db, client) });
      return;
    }
    if (route === 'GET /api/digest') {
      // A digest by its number: read, it has left attention and the board, and the page opens it again after a reload or by :digest D<n>. Fetching it records no read.
      const n = u.searchParams.get('id') ?? '';
      if (!/^\d{1,15}$/.test(n)) throw new HttpError(400, 'name a digest by its number: id=<n>');
      checkScope({ kind: 'digest', id: Number(n) });
      sendJson(res, 200, { ok: true, digest: digestView(db, Number(n)) });
      return;
    }
    if (route === 'GET /api/brief') {
      // A task's brief, to read beside the advisor once the task has started (the board carries it only while it can change).
      const id = u.searchParams.get('task') ?? '';
      if (!ID.test(id)) throw new HttpError(400, 'name a task: task=<id>');
      checkScope({ kind: 'task', id });
      const t = q.task(db, id)!;
      sendJson(res, 200, { ok: true, task: id, title: t.title || t.branch, brief: t.brief });
      return;
    }
    if (route === 'GET /api/stack') {
      // The overview of the stack a task is in, with what changed since the developer read it. The page shows its drawing as an image, never as part of itself. Fetching it records no read.
      const id = u.searchParams.get('task') ?? '';
      if (!ID.test(id)) throw new HttpError(400, 'name a task: task=<id>');
      checkScope({ kind: 'task', id });
      let stack: StackView;
      try {
        stack = stackView(db, id);
      } catch (e) {
        throw new HttpError(404, (e as Error).message);
      }
      sendJson(res, 200, { ok: true, stack });
      return;
    }
    if (route === 'GET /api/repos') {
      // The search bar (/): repositories by name or path, each with its initiatives, their workspaces, and its open pull requests.
      const hits = searchRepos(db, u.searchParams.get('q') ?? '', found(u.searchParams.get('rescan') === '1'), o.client);
      const results = hits.map((h, i) => {
        const there = existsSync(h.path);
        const remote = there ? remoteOf(h.path) : null;
        const tasks = all<{ id: string; branch: string }>(db, 'SELECT id, branch FROM tasks WHERE repo = ? AND closed_at IS NULL', h.path);
        return {
          ...h, remote, there,
          bridge: there ? bridgeVersion(h.path) : 0,
          defaultBranch: there ? defaultBranch(h.path) : 'main',
          // Pull requests for the first few only, so a broad search does not ask gh about every repository.
          prs: !there ? bothPrs({ status: 'unavailable', note: 'the repository is not there', prs: [] }) : i < 10 ? prs(remote, tasks) : bothPrs({ status: 'unavailable', note: 'narrow the search to see its pull requests', prs: [] }),
        };
      });
      const roots = rootsFor(db, o.client);
      sendJson(res, 200, { ok: true, results, roots });
      return;
    }
    if (route === 'GET /api/branch') {
      // The new-task form's branch: the name a new task gets (from the task's name, taskname, else its title), and whether a name is free here and on origin.
      const repo = checkRepo(u.searchParams.get('repo') ?? '');
      if (!existsSync(repo)) throw new HttpError(404, `${repo} is not there`);
      const ini = u.searchParams.get('initiative') ?? '';
      let name = (u.searchParams.get('name') ?? '').trim();
      let suggested = false;
      if (!name) {
        const id = ini && ID.test(ini) ? nextTaskId(db, ini) : 'task';
        name = await freeBranchAsync(db, repo, branchFor({ name: u.searchParams.get('taskname') ?? '', title: u.searchParams.get('title') ?? '' }, id));
        suggested = true;
      }
      if (!validBranch(repo, name)) {
        sendJson(res, 200, { ok: true, name, suggested, valid: false, where: null, remoteChecked: true });
        return;
      }
      const use = await branchUseAsync(repo, name);
      sendJson(res, 200, { ok: true, name, suggested, valid: true, where: branchOrDirectoryTaken(db, repo, name, use), remoteChecked: use.remoteChecked });
      return;
    }
    if (route === 'GET /api/diff') {
      // The approval dialog's diff: the code change at the commit a PR-body question was asked for.
      const id = qid(u.searchParams.get('question') ?? undefined);
      checkScope({ kind: 'question', id });
      const qn = one<QuestionRow>(db, 'SELECT * FROM questions WHERE id = ?', id)!;
      // The change a PR body describes: any other question, a delegate's that names no task among them, has none.
      if (qn.kind !== 'pr-body') throw new HttpError(404, `Q${id} carries no PR body, so it has no change to show`);
      const task = q.task(db, questionTask(qn))!;
      let rounds: Round[] = [];
      try {
        rounds = taskSnapshot(c, task).rounds;
      } catch {
        /* the thread cannot be read: only a recorded commit can be shown */
      }
      // A question asked before Callboard recorded its commit: the task's latest converged commit.
      const commit = qn.commit_sha ?? latestConverged(rounds)?.commit ?? null;
      const round = commit ? rounds.filter((r) => r.role === 'reviewer' && r.verdict === 'converged' && r.commit === commit).at(-1)?.n ?? null : null;
      const head = { ok: true, question: id, task: task.id, repo: task.repo, recorded: qn.commit_sha !== null, round };
      if (!commit) {
        sendJson(res, 200, { ...head, commit: null, missing: `The review of ${task.id} has not converged, so there is no reviewed commit to show.` });
        return;
      }
      sendJson(res, 200, { ...head, ...(await codeDiff(task.repo, measuredFrom(db, task, commit), commit)), commit });
      return;
    }
    if (route === 'GET /api/screen') {
      const { info } = await ownSession(u.searchParams.get('participant'));
      const text = info.screen.split('\n').map((l) => l.trimEnd()).join('\n').trimEnd();
      sendJson(res, 200, { ok: true, text, cols: info.width ?? null, at: nowIso() });
      return;
    }
    if (route === 'POST /api/action') {
      const body = (await readBody(req)) as { cmd?: unknown; args?: unknown; id?: unknown } | null;
      const cmd = typeof body?.cmd === 'string' ? body.cmd : '';
      // The page names each action, so its dialog can follow it in the log and cancel it.
      const id = typeof body?.id === 'string' && ACTION_ID.test(body.id) ? body.id : randomBytes(8).toString('hex');
      if (log.get(id)) throw new HttpError(409, `the console already has an action ${id}; send each action with an id of its own`);
      const receivedAt = nowMs();
      let plan: Planned;
      try {
        if (cancelledEarly.delete(id)) throw new HttpError(409, 'you cancelled this before the console received it, so it was not run');
        const argList = Array.isArray(body?.args) && body.args.every((x) => typeof x === 'string') ? (body.args as string[]) : null;
        const action = ACTIONS[cmd];
        if (!action || !Object.hasOwn(ACTIONS, cmd)) throw new HttpError(400, `the console does not run "${cmd}"; its actions: ${Object.keys(ACTIONS).join(', ')}`);
        if (!argList) throw new HttpError(400, 'args must be a list of strings');
        plan = action(argList);
        checkScope(plan.target);
        for (const t of plan.also ?? []) checkScope(t);
        for (const r of plan.repos ?? []) checkRepo(r);
        if (plan.scoped && o.client) plan.argv.push(`--workspace=${o.client}`);
        // Left out, --repo is the initiative's one repository (task add): the same check. With none or several, the CLI refuses.
        if (plan.defaultRepoOf) {
          const repos = initiativeRepos(db, plan.defaultRepoOf);
          if (repos.length === 1) checkRepo(repos[0]!);
        }
      } catch (err) {
        // Refused: recorded too, without what it named, which may be out of this console's scope.
        // Added already ended, so its one event carries the reason.
        log.add({ id, command: `callboard ${cmd ? shownArg(cmd) : '(no command)'}`, target: '', state: 'refused', receivedAt, finishedAt: nowMs(), output: (err as Error).message });
        if (err instanceof HttpError) throw new HttpError(err.status, err.message, { id, state: 'refused' });
        throw err;
      }
      const e = log.add({ id, command: commandText(plan.argv, true), target: targetText(plan.target), state: 'queued', receivedAt });
      let r: Awaited<ReturnType<typeof runAction>>;
      try {
        r = await runAction(e, plan);
      } catch (err) {
        log.finish(e, 'failed', nowMs(), null, `the console could not run it: ${(err as Error).message}`);
        throw err;
      }
      log.finish(e, r.state, nowMs(), r.code, r.output);
      touch();
      hurry = true;
      refresh();
      sendJson(res, 200, { ok: r.state === 'done', id, state: r.state, ms: (e.finishedAt ?? receivedAt) - receivedAt, command: commandText(plan.argv), output: r.output });
      return;
    }
    if (route === 'POST /api/cancel') {
      // The dialog's Cancel while its action is queued or running: dropped from the queue, or its command stopped.
      const body = (await readBody(req)) as { id?: unknown } | null;
      const id = typeof body?.id === 'string' && ACTION_ID.test(body.id) ? body.id : '';
      if (!id) throw new HttpError(400, 'name the action to cancel: {"id": "<its id>"}');
      const e = log.get(id);
      if (!e) {
        // Not received yet (the browser may still hold it): refused when it comes.
        cancelledEarly.add(id);
        // The oldest go first: a request that never came is not kept for ever.
        if (cancelledEarly.size > ACTION_LIMIT) cancelledEarly.delete(cancelledEarly.values().next().value!);
        sendJson(res, 200, { ok: true, id, state: 'not-received', detail: 'the console has not received it; if it comes, it is refused, not run' });
        return;
      }
      const cancel = cancels.get(id);
      if (!cancel) {
        // How it ended, as its reply said it: the dialog settles on this when it has not heard.
        const action = { ok: e.state === 'done', id, state: e.state, command: e.command, output: e.output };
        sendJson(res, 200, { ok: true, id, state: e.state, detail: `it had already ended: ${e.state}`, action });
        return;
      }
      const was = e.state;
      cancel();
      sendJson(res, 200, { ok: true, id, state: was, detail: was === 'queued' ? 'dropped from the queue before its command started' : 'its command is being stopped' });
      return;
    }
    if (route === 'GET /api/health') {
      // The console health view: this server, its actions and requests, the watcher, and the tick lock.
      sendJson(res, 200, health());
      return;
    }
    if (route === 'POST /api/type') {
      const body = (await readBody(req)) as { participant?: unknown; text?: unknown } | null;
      const text = typeof body?.text === 'string' ? body.text : '';
      if (!text.trim()) throw new HttpError(400, 'nothing to send');
      if (Buffer.byteLength(text) > TYPE_LIMIT) throw new HttpError(413, `at most ${TYPE_LIMIT} bytes`);
      // The hold engages only for a prompt the hook judges typed: no Callboard nonce, not the harness's own.
      if (!judgePrompts([text]).typed) throw new HttpError(400, "this text looks like Callboard's own prompt or the harness's, so it would not hold delivery; reword it");
      const { p, ref } = await ownSession(body?.participant);
      const r = c.adapter.deliver(ref, text);
      touch();
      if (r.unsure) throw new HttpError(504, `tmux stopped answering while Callboard typed this, so it may or may not have reached ${p.agent_name}. Look at the session before you send it again`);
      sendJson(res, r.accepted ? 200 : 502, {
        ok: r.accepted,
        detail: r.accepted
          ? `sent to ${p.agent_name} as your own message. Callboard will stop typing into ${p.id} so it doesn't talk over you; when you're done, release the session to hand it back: the release button, a, or :release`
          : `not sent: ${r.detail}`,
      });
      return;
    }
    throw new HttpError(404, 'not found');
  };

  const server = createServer((req, res) => {
    // The path alone: the query may carry the token.
    const r = served.begin(`${req.method} ${(req.url ?? '/').split('?')[0]}`, nowMs());
    // An event stream is in flight for as long as its page is open: not a request the console is busy with.
    if (r.route === 'GET /events') served.end(r, 200, nowMs());
    res.on('close', () => served.end(r, res.statusCode, nowMs()));
    handle(req, res).catch((e: unknown) => {
      const status = e instanceof HttpError ? e.status : 500;
      if (!res.headersSent) sendJson(res, status, { ok: false, error: (e as Error).message, ...(e instanceof HttpError ? e.extra : {}) });
      else res.end();
    });
  });

  const stop = () => {
    clearInterval(timer);
    clearInterval(ping);
    clearInterval(loopWatch);
    delay.disable();
    void boardWorker.close();
    void usageWorker.close();
    db.close();
  };
  // The port asked for; or, with none, the one this console served on last time, then any.
  const tries = o.port ? [o.port] : [...(saved.ports[portKey] ? [saved.ports[portKey]] : []), 0];
  const listen = (at: number): Promise<void> => new Promise((ok, fail) => {
    const onError = (e: Error) => fail(e);
    server.once('error', onError);
    server.listen(at, '127.0.0.1', () => {
      server.off('error', onError);
      ok();
    });
  });
  return (async (): Promise<ConsoleHandle> => {
    for (let i = 0; ; i++) {
      try {
        await listen(tries[i]!);
        break;
      } catch (e) {
        if (i + 1 < tries.length && (e as NodeJS.ErrnoException).code === 'EADDRINUSE') continue;
        stop();
        throw e;
      }
    }
    const addr = server.address();
    port = typeof addr === 'object' && addr ? addr.port : o.port;
    // Saved only now, so a console that never served leaves the state as it was.
    const latest = readSaved();
    writeSaved({ token, ports: { ...(latest?.token === token ? latest.ports : saved.ports), [portKey]: port } });
    return {
      url: `http://127.0.0.1:${port}/?token=${token}`,
      port,
      close: () => new Promise<void>((done) => {
        clearInterval(timer);
        clearInterval(ping);
        clearInterval(loopWatch);
        delay.disable();
        for (const s of streams) s.end();
        for (const w of waiters.splice(0)) w.done('the console is closing');
        server.closeAllConnections();
        server.close(() => {
          void Promise.all([boardWorker.close(), usageWorker.close()]).then(() => {
            db.close();
            done();
          });
        });
      }),
    };
  })();
}
