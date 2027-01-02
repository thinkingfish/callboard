// Simulated harness sessions: Claude-like and Codex-like actors that live in
// the simulated runtime's sessions. Each is a small state machine: a prompt
// submitted at its input box starts a turn, which fires the harness's hooks
// through the real `callboard hook` entry point and does what the prompt
// asks through the real bridge (git review-note), git, and CLI signals
// (callboard submit, ask, pr). Each step of a session is one scheduler
// event, so the scheduler decides how a session's work interleaves with
// Callboard's passes and with the developer.
//
// Misbehavior is configured per actor: a hook held in flight (delivered
// later, out of order) or lost, a prompt left unsubmitted in the input box,
// a prompt the TUI submits late, Claude Code's exit dialog, a crash, a
// question to the developer, and a reviewer round without a verdict.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { extractNonces, pathSlug } from '../../src/adapters/harness.ts';
import { spoolDir } from '../../src/paths.ts';
import { briefingFileOf } from '../../src/core/prompts.ts';
import type { LaunchCommand } from '../../src/adapters/types.ts';
import type { Round } from '../../src/core/thread.ts';
import type { Rng } from './rng.ts';
import type { Caller, CliResult, SimClock } from './world.ts';
import { SECTIONS } from '../../src/core/advisor.ts';
import { type Progress, REBASE } from './progress.ts';

export type HarnessKind = 'claude' | 'codex';
export type Role = 'author' | 'reviewer';

export interface Misbehavior {
  /**
   * Chance a hook is slow to reach the spool; the scheduler delivers it
   * later. Claude Code waits for its hooks, so a Claude-like session takes no
   * step until it lands. Codex runs notify without waiting, so a Codex-like
   * session goes on, and a later turn's notify can land first.
   */
  hookDelay: number;
  /**
   * Chance a Claude-like session's prompt hook lands only after the session
   * has acted on the prompt (its round, its Stop): a harness that does not
   * wait for that hook, which Claude Code 2.1.332 does.
   */
  replyBeforeHook: number;
  /** Chance a hook never reaches the spool. */
  hookLoss: number;
  /** Chance the Enter after a paste is taken as a newline: the prompt stays in the input box. */
  unsubmitted: number;
  /** Chance the TUI takes the Enter but submits the prompt only at its next step. */
  slowSubmit: number;
  /** Claude Code's "Background work is running" confirmation on the first /exit (Claude-like only). */
  exitDialog: boolean;
  /** Chance, at each step, that the session dies. */
  crash: number;
  /** Chance the actor asks the developer a question before its first piece of work. */
  ask: number;
  /** Chance a reviewer round carries no verdict. */
  noVerdict: number;
  /**
   * Chance, at a step in a turn, that a subagent the session spawned ends a
   * turn of its own (Codex-like only): Codex runs notify for it with the
   * subagent's thread-id and the subagent's prompt, while the session works on.
   */
  subagentTurnEnd?: number;
}

export const WELL_BEHAVED: Misbehavior = {
  hookDelay: 0, replyBeforeHook: 0, hookLoss: 0, unsubmitted: 0, slowSubmit: 0, exitDialog: false, crash: 0, ask: 0, noVerdict: 0,
};

/** The journal entry a run with a journal keeps, and its text. */
export const SIM_ENTRY = 'docs/journal/2026-12-01-demo.md';
export const simEntry = (status: string, prs: string, text: string): string => `---\nstatus: ${status}\nprs: ${prs}\n---\n# Demo\n\n${text}\n`;

/** What a session's actor reports to the world, for the invariants and the developer. */
export type Fact =
  | { k: 'received'; ref: string; launchId: number; handoff: number | null; typed: number | null }
  | { k: 'hook'; ref: string; launchId: number; event: string; typed: number[]; lost: boolean; thread?: string }
  | { k: 'submit'; spool: string; commit: string; roundsBefore: number }
  | { k: 'ask'; spool: string; participant: string; text: string };

/** What an actor needs from the world. */
export interface ActorHost {
  clock: SimClock;
  rng(label: string): Rng;
  count(what: string): void;
  cli(argv: string[], o: { cwd: string; caller: Caller; stdin?: string }): CliResult;
  git(cwd: string, args: string[]): string;
  thread(): Round[];
  fact(f: Fact): void;
  /** Records a prompt someone typed (no Callboard nonce); returns its id. */
  newTyped(ref: string, launchId: number, participant: string, text: string): number;
  findingsRounds: number;
  /** A name the developer marked private, which the author's first draft holds; null for none. */
  privateName: string | null;
  /** The repository keeps a journal: the author's first draft opens an entry, and its close also changes the text this often. Null: no journal. */
  journal: { text: number } | null;
  /** How often the author fixes a point of the advisor's, and leaves the points unanswered. Null: it keeps every one. */
  advice: { fix: number; ignore: number } | null;
  readonly progress: Progress;
  /** Codex's rollout says when a turn began and ended, and what was asked. */
  readonly rollout: boolean;
  /** The session changed what its worktree holds. */
  wrote(cwd: string): void;
}

type Step =
  | { a: 'start' }
  | { a: 'begin'; text: string; typed: number | null }
  | { a: 'submit-input' }
  | { a: 'commit'; file: string; text: string; msg: string }
  /** Rewrites the branch since the base as one commit with this text, as Callboard's private-name prompt says to. */
  | { a: 'rewrite'; from: string; file: string; text: string; msg: string }
  | { a: 'submit'; rebaseOf?: string }
  /** Rebases the branch onto main, and submits it (test/sim/progress.ts). */
  | { a: 'rebase' }
  | { a: 'note'; role: Role; verdict: 'converged' | 'findings' | null; body: string; repliesTo?: number }
  | { a: 'checkout'; rev: string }
  | { a: 'ask'; text: string; file?: string; reworded?: boolean }
  | { a: 'say'; text: string }
  /** The advisor writes its briefing, or has nothing to add, and submits it. */
  | { a: 'brief'; task: string; file: string }
  /** Then proposes what it learned: a note to add (now and then twice), change, or forget, now and then in the developer's words. */
  | { a: 'propose'; task: string | null; developer?: boolean }
  /** The advisor answers the developer's question about what they read. */
  | { a: 'reply'; c: string; file: string }
  /** The advisor's check of a PR's text: with a finding, or none. */
  | { a: 'check'; k: string; file: string }
  /** The memory-maker settles the proposals its prompt lists, in order. */
  | { a: 'settle'; text: string }
  /** The author answers the advisor's points, and brings what it said it fixed: a commit, a new text, or both. */
  | { a: 'points'; names: string[] }
  /** Answers a park's request with a handoff note. */
  | { a: 'park-note' }
  /** Leaves a file it does not commit. */
  | { a: 'litter' }
  | { a: 'stop' }
  | { a: 'exit' };

interface Hook {
  event: string;
  payload: Record<string, unknown>;
  typed: number[];
  /** The harness waits for it before its next step. */
  awaited: boolean;
  /** Another thread's, not the session's. */
  thread?: string;
}

/** What Claude Code submits by itself when a background command of the session's ends. */
const NOTIFICATION = '<task-notification>a background command finished</task-notification>';

const EXIT_DIALOG = [
  'Background work is running',
  'The following will stop when you exit:',
  'shell · Wait for the check to finish',
  '❯ 1. Exit and stop tasks',
  '  2. Stay',
  'Enter to confirm · Esc to cancel',
];

export class Actor {
  readonly kind: HarnessKind;
  readonly ref: string;
  readonly launchId: number;
  readonly caller: Caller;
  readonly cwd: string;
  readonly profile: string;
  readonly sessionId: string;
  /** None once the run is brought to rest. */
  mis: Misbehavior;
  alive = true;
  exitStatus: number | null = null;
  input = '';
  /** The exit dialog is showing. */
  dialog = false;
  private exitConfirmed = false;
  /** It never exits on /exit, until the developer ends what holds it. */
  ignoreExit = false;
  /** With cfg.closing: what it may leave behind at a turn's end. */
  closing: { rng: Rng; litter: number; stray: number } | null = null;
  private inTurn = false;
  readonly queue: Step[] = [];
  readonly inflight: Hook[] = [];
  private readonly log: string[] = [];
  private readonly rng: Rng;
  private readonly host: ActorHost;
  private readonly transcript: string;
  // Codex's notify reports every user message of the thread so far, not only the turn's (Codex 0.172).
  private threadPrompts: string[] = [];
  private turnTyped: number[] = [];
  /** Subagents that have ended a turn, each with a thread of its own. */
  private subagents = 0;
  // What the agent knows, from its briefing.
  role: Role | null = null;
  private name = '';
  private branch = '';
  private base = 'main';
  private task = '';
  private asked = false;
  /** Work put off until the developer answers this actor's question. */
  private pending: Step[] | null = null;
  /** Handoffs whose prompt this session took. */
  readonly received = new Set<number>();

  constructor(host: ActorHost, ref: string, launchId: number, cmd: LaunchCommand, mis: Misbehavior) {
    this.host = host;
    this.ref = ref;
    this.launchId = launchId;
    this.kind = cmd.argv[0] === 'codex' ? 'codex' : 'claude';
    this.caller = { participant: cmd.env['CALLBOARD_PARTICIPANT']!, task: cmd.env['CALLBOARD_TASK']!, launch: cmd.env['CALLBOARD_LAUNCH']! };
    this.cwd = cmd.cwd;
    this.profile = cmd.env[this.kind === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'] ?? '';
    this.mis = mis;
    this.rng = host.rng(`actor-L${launchId}`);
    const sid = cmd.argv[cmd.argv.indexOf('--session-id') + 1];
    // Codex picks its own thread id; the simulator's is fixed by the launch, so runs repeat.
    this.sessionId = this.kind === 'claude' && sid ? sid : `00000000-0000-4000-8000-${String(launchId).padStart(12, '0')}`;
    this.transcript = this.kind === 'claude'
      ? join(this.profile, 'projects', pathSlug(this.cwd), `${this.sessionId}.jsonl`)
      : join(this.profile, 'sessions', ...ymd(host.clock.t), `rollout-${new Date(host.clock.t).toISOString().slice(0, 19).replaceAll(':', '-')}-${this.sessionId}.jsonl`);
    this.queue.push({ a: 'start' });
    const briefing = cmd.argv[cmd.argv.length - 1]!;
    this.queue.push({ a: 'begin', text: briefing, typed: null });
  }

  get busy(): boolean {
    return this.inTurn || this.queue.some((s) => s.a === 'begin');
  }

  /** The TUI took an Enter and has yet to submit what its input box shows. */
  get submitting(): boolean {
    return this.queue.some((s) => s.a === 'submit-input');
  }

  /** Whether the session could start a turn of its own: Claude-like, idle, and its input box empty. */
  get canOwnTurn(): boolean {
    return this.alive && this.kind === 'claude' && !this.busy && !this.dialog && !this.input && !this.queue.length && !this.inflight.length;
  }

  ownTurn(): void {
    this.host.count('own-turn');
    this.queue.push({ a: 'begin', text: NOTIFICATION, typed: null });
  }

  /** Whether the session has a step to take: not while Claude Code waits for a hook of its own. */
  get ready(): boolean {
    return this.alive && this.queue.length > 0 && !this.dialog && !this.inflight.some((h) => h.awaited);
  }

  // ------------------------------------------------------------ terminal

  render(): string {
    const lines = [this.kind === 'claude' ? ` Claude Code (sim) · session ${this.sessionId}` : ` Codex (sim) · thread ${this.sessionId}`, '', ...this.log.slice(-20), ''];
    if (!this.alive) {
      lines.push(`Pane is dead (status ${this.exitStatus ?? 0})`);
      return lines.join('\n');
    }
    if (this.dialog) {
      lines.push(...EXIT_DIALOG);
      return lines.join('\n');
    }
    if (this.busy) lines.push(this.kind === 'claude' ? '✻ Working… (esc to interrupt)' : '• Working (2s • esc to interrupt)');
    const [first, ...rest] = this.input.split('\n');
    lines.push(`${this.kind === 'claude' ? '❯' : '›'} ${first ?? ''}`);
    for (const l of rest) lines.push(`  ${l}`);
    return lines.join('\n');
  }

  paste(text: string): void {
    if (this.alive && !this.dialog) this.input += text;
  }

  /** A keystroke: Enter, or literal text. */
  key(k: string): void {
    if (!this.alive) return;
    if (this.dialog) {
      if (k === '1' || k === 'Enter') {
        this.dialog = false;
        this.exitConfirmed = true;
        this.log.push('(exit: Exit and stop tasks)');
        this.queue.unshift({ a: 'exit' });
      }
      return;
    }
    if (k !== 'Enter') {
      this.input += k;
      return;
    }
    if (!this.input.trim()) return;
    if (this.rng.chance(this.mis.unsubmitted)) {
      this.host.count('enter-as-newline');
      this.input += '\n';
      return;
    }
    if (this.rng.chance(this.mis.slowSubmit)) {
      this.host.count('slow-submit');
      if (!this.queue.some((s) => s.a === 'submit-input')) this.queue.unshift({ a: 'submit-input' });
      return;
    }
    this.submitInput();
  }

  clearInput(): void {
    this.input = '';
  }

  kill(): void {
    this.alive = false;
    this.queue.length = 0;
  }

  // ------------------------------------------------------------ steps

  /** Takes the session's next step. */
  step(): void {
    if (!this.ready) return;
    if (this.rng.chance(this.mis.crash)) {
      this.host.count('crash');
      this.die(1, 'crashed');
      return;
    }
    // Drawn only when configured, so a run without subagents draws what it always did.
    if (this.kind === 'codex' && this.inTurn && (this.mis.subagentTurnEnd ?? 0) > 0 && this.rng.chance(this.mis.subagentTurnEnd!)) {
      this.host.count('subagent-turn-end');
      this.subagents += 1;
      this.fire('agent-turn-complete', { 'input-messages': ['Read the draft as a new reader.'], 'last-assistant-message': 'read' }, [], `00000000-0000-4000-9000-${String(this.launchId * 100 + this.subagents).padStart(12, '0')}`);
      return;
    }
    const s = this.queue.shift()!;
    // A step that throws is a fault in the simulator or in what it drives (git, the bridge), not a
    // modeled misbehavior: it fails the run. Misbehavior is the configured kind only.
    try {
      this.take(s);
    } catch (e) {
      throw new Error(`${this.ref}: step ${s.a} threw: ${(e as Error).message}`, { cause: e });
    }
  }

  /** Delivers the oldest hook held in flight for event, if any. */
  deliverHook(event: string): boolean {
    const i = this.inflight.findIndex((h) => h.event === event);
    if (i < 0) return false;
    const [h] = this.inflight.splice(i, 1);
    this.send(h!);
    return true;
  }

  /** Writes a file in an advisor's case, whose directory goes when its task closes: the write then fails, and the command after it. */
  private inCase(file: string, text: string): void {
    if (existsSync(dirname(file))) writeFileSync(file, text);
  }

  private take(s: Step): void {
    switch (s.a) {
      case 'start':
        mkdirSync(dirname(this.transcript), { recursive: true });
        // Codex begins a rollout with its session_meta, which says whose thread it is (Codex 0.172).
        writeFileSync(this.transcript, this.kind === 'codex'
          ? `${JSON.stringify({ timestamp: new Date(this.host.clock.t).toISOString(), type: 'session_meta', payload: { id: this.sessionId, source: 'cli', thread_source: 'user' } })}\n`
          : '');
        if (this.kind === 'claude') this.fire('SessionStart', { source: 'startup' });
        return;
      case 'submit-input':
        if (this.input.trim()) this.submitInput();
        return;
      case 'begin': {
        this.inTurn = true;
        appendFileSync(this.transcript, `${JSON.stringify({ type: 'user', prompt: s.text })}\n`);
        if (this.kind === 'claude') this.fire('UserPromptSubmit', { prompt: s.text }, s.typed === null ? [] : [s.typed]);
        else {
          this.threadPrompts.push(s.text);
          if (this.host.rollout) {
            this.rollout({ type: 'task_started', turn_id: `t${this.host.clock.t}` });
            this.rollout({ type: 'item_completed', thread_id: this.sessionId, item: { type: 'UserMessage', content: [{ type: 'text', text: s.text }] } });
          }
          if (s.typed !== null) this.turnTyped.push(s.typed);
        }
        // A first prompt that names the briefing's file: the agent reads the file and works from it.
        const file = briefingFileOf(s.text);
        const steps = this.plan(file ? `${s.text}\n${readFileSync(file, 'utf8')}` : s.text);
        this.queue.unshift(...steps, ...this.leaves(), { a: 'stop' });
        return;
      }
      case 'stop':
        this.inTurn = false;
        if (this.kind === 'claude') this.fire('Stop', {});
        else {
          if (this.host.rollout) this.rollout({ type: 'task_complete', turn_id: `t${this.host.clock.t}` });
          this.fire('agent-turn-complete', { 'input-messages': [...this.threadPrompts], 'last-assistant-message': 'done' }, this.turnTyped);
          this.turnTyped = [];
        }
        return;
      case 'exit':
        if (this.kind === 'claude') this.fire('SessionEnd', { reason: 'prompt_input_exit' });
        this.die(0, 'bye');
        return;
      case 'commit': {
        // The same text as before, as after the branch merged: something else, or git finds nothing to commit.
        const path = join(this.cwd, s.file);
        const same = existsSync(path) && readFileSync(path, 'utf8') === s.text;
        writeFileSync(path, same ? `${s.text}again, in L${this.launchId}\n` : s.text);
        this.host.git(this.cwd, ['add', s.file]);
        this.host.git(this.cwd, ['commit', '-qm', s.msg]);
        this.log.push(`● committed ${this.host.git(this.cwd, ['rev-parse', '--short', 'HEAD'])}`);
        this.host.wrote(this.cwd);
        return;
      }
      case 'rewrite': {
        this.host.git(this.cwd, ['reset', '--soft', s.from]);
        // As for a commit: already in the base, after a merge by hand, it has nothing to add.
        const same = this.host.git(this.cwd, ['ls-tree', '--name-only', s.from, '--', s.file]) !== '' && this.host.git(this.cwd, ['show', `${s.from}:${s.file}`]) === s.text.trim();
        writeFileSync(join(this.cwd, s.file), same ? `${s.text}again, in L${this.launchId}\n` : s.text);
        this.host.git(this.cwd, ['add', s.file]);
        this.host.git(this.cwd, ['commit', '-qm', s.msg]);
        this.log.push(`● rewrote the branch as ${this.host.git(this.cwd, ['rev-parse', '--short', 'HEAD'])}`);
        this.host.wrote(this.cwd);
        return;
      }
      case 'litter':
        this.host.count('litter');
        writeFileSync(join(this.cwd, 'scratch.txt'), `not committed, L${this.launchId}\n`);
        this.host.wrote(this.cwd);
        return;
      case 'park-note': {
        const r = this.host.cli(['handoff-note', '--task', this.task, '--file', '-'], { cwd: this.cwd, caller: this.caller, stdin: `NOTE-${this.role}\n` });
        this.log.push(`● callboard handoff-note: ${r.code === 0 ? 'queued' : r.out.trim().split('\n')[0]}`);
        return;
      }
      case 'submit': {
        const commit = this.host.git(this.cwd, ['rev-parse', 'HEAD']);
        const roundsBefore = this.host.thread().length;
        const r = this.cli(['submit', '--task', this.task, '--revision', 'HEAD', '--input', 'spec.md', ...(s.rebaseOf ? ['--rebase-of', s.rebaseOf] : [])]);
        const spool = /\(([^()]+\.json)\)/.exec(r.out)?.[1];
        if (r.code === 0 && spool) this.host.fact({ k: 'submit', spool, commit, roundsBefore });
        this.log.push(`● callboard submit: ${r.code === 0 ? 'queued' : r.out.trim().split('\n')[0]}`);
        return;
      }
      case 'rebase':
        this.queue.unshift({ a: 'submit', rebaseOf: this.host.progress.rebase(this.cwd, this.rng, `draft, written anew, L${this.launchId}\n`) });
        this.log.push('● rebased onto main');
        this.host.wrote(this.cwd);
        return;
      case 'note': {
        const args = ['review-note', '--as', this.name, '--role', s.role, '--branch', this.branch, '-m', s.body];
        if (s.verdict) args.push('--verdict', s.verdict);
        if (s.repliesTo !== undefined) args.push('--replies-to', String(s.repliesTo));
        this.log.push(`● ${this.host.git(this.cwd, args).split('\n')[0]}`);
        return;
      }
      case 'checkout':
        this.host.git(this.cwd, ['checkout', '-q', '--detach', s.rev]);
        this.host.wrote(this.cwd);
        return;
      case 'ask': {
        if (s.file) {
          mkdirSync(dirname(s.file), { recursive: true });
          // With points to fix, a text says which commit it is for and how often it was reworded, so a new one differs.
          writeFileSync(s.file, `## TL;DR\n\nThe change on ${this.branch}${this.host.advice ? `, at ${this.host.git(this.cwd, ['rev-parse', '--short', 'HEAD'])}${s.reworded ? ', reworded' : ''}` : ''}.\n`);
        }
        const asks = () => (existsSync(spoolDir()) ? readdirSync(spoolDir()).filter((n) => /-ask-[0-9a-f]+\.json$/.test(n)) : []);
        const before = new Set(asks());
        const r = this.cli(['ask', '--task', this.task, ...(s.file ? ['--kind', 'pr-body', '--title', `Change ${this.branch}`, '--file', s.file] : []), s.text]);
        // ask does not name its entry, as submit does. One it said it queued and did not is lost already.
        if (r.code === 0) this.host.fact({ k: 'ask', spool: asks().find((n) => !before.has(n)) ?? 'never written', participant: this.caller.participant, text: s.text });
        this.log.push(`● callboard ask: ${r.code === 0 ? 'queued' : r.out.trim().split('\n')[0]}`);
        return;
      }
      case 'brief': {
        // Something to say most times, so what follows a disagreement is reached; nothing the rest.
        const say = SECTIONS.filter(() => this.rng.chance(0.6));
        if (say.length) this.inCase(s.file, say.map((x) => `## ${x.title}\n- ${x.key} of ${s.task}. [unverified]`).join('\n\n'));
        const r = this.cli(['briefing', 'submit', '--task', s.task, ...(say.length ? ['--file', s.file] : ['--nothing'])]);
        this.log.push(`● callboard briefing submit: ${r.code === 0 ? 'queued' : r.out.trim().split('\n')[0]}`);
        return;
      }
      case 'propose':
        this.propose(s.task, s.developer);
        return;
      case 'reply':
        this.inCase(s.file, 'Yes: per operation, not per request. [checked]');
        this.run(['advisor', 'reply', s.c, '--file', s.file]);
        return;
      case 'check': {
        const finds = this.rng.chance(0.3);
        if (finds) this.inCase(s.file, '- [left out] A failed cold start now reports success. Round 2.');
        this.run(['advisor', 'checked', s.k, ...(finds ? ['--file', s.file] : ['--none'])]);
        return;
      }
      case 'settle':
        this.settle(s.text);
        return;
      case 'points':
        this.answerPoints(s.names);
        return;
      case 'say':
        this.log.push(`● ${s.text}`);
        return;
    }
  }

  /** Answers each of the advisor's points: kept, or fixed in a commit, in the text, or in both. */
  private answerPoints(names: string[]): void {
    const rng = this.host.rng(`points-L${this.launchId}`);
    const how = names.map(() => (rng.chance(this.host.advice?.fix ?? 0) ? rng.pick(['code', 'text', 'both'] as const) : 'kept'));
    const [code, text] = [how.some((h) => h === 'code' || h === 'both'), how.some((h) => h === 'text' || h === 'both')];
    if (code) {
      writeFileSync(join(this.cwd, 'draft.md'), `draft, with the advisor's points, L${this.launchId}\n`);
      this.host.git(this.cwd, ['commit', '-qam', "Address the advisor's points"]);
      this.host.wrote(this.cwd);
    }
    const head = this.host.git(this.cwd, ['rev-parse', 'HEAD']);
    const file = join(this.profile, `points-${this.launchId}.md`);
    writeFileSync(file, names.map((n, i) => `${n} ${{ code: `fixed in ${head}`, text: 'fixed in text', both: `fixed in ${head} and text`, kept: 'kept' }[how[i]!]}: as the simulator says\n`).join(''));
    this.host.count(`points-${code && text ? 'both' : code ? 'code' : text ? 'text' : 'kept'}`);
    const bring: Step[] = code ? [{ a: 'submit' }] : text ? [{ a: 'ask', text: "Approve the PR's text?", file: join(this.profile, `pr-${this.launchId}.md`), reworded: true }] : [];
    this.run(['advisor', 'settle', '--task', this.task, '--file', file]);
    this.queue.unshift(...bring);
  }

  private run(argv: string[]): void {
    const r = this.cli(argv);
    this.log.push(`● callboard ${argv.slice(0, 2).join(' ')}: ${r.code === 0 ? 'ok' : r.out.trim().split('\n')[0]}`);
  }

  /** An advisor's proposals after a briefing, against the memory as it reads now. */
  private propose(task: string | null, developer = false): void {
    const notes = [...this.cli(['advisor', 'memory']).out.matchAll(/^- N(\d+) \[([^\]]*)\]/gm)].map((m) => ({ id: m[1]!, topic: m[2]! }));
    const said = developer || this.rng.chance(0.2) ? ['--developer', 'per operation, I said'] : [];
    if (said.length) this.host.count('propose-developer');
    const because = task ? ['--task', task, '--because', `the briefing on ${task}`] : ['--because', 'the developer corrected me'];
    const target = notes.length ? this.rng.pick(notes) : null;
    if (target && this.rng.chance(0.35)) {
      this.host.count('propose-change');
      this.run(['advisor', 'propose', '--replaces', `N${target.id}`, '--kind', 'asks', '--topic', target.topic, ...because, ...said, `Asks about ${target.topic}, as of L${this.launchId}.`]);
      return;
    }
    if (target && this.rng.chance(0.2)) {
      this.host.count('propose-forget');
      this.run(['advisor', 'propose', '--forget', `N${target.id}`, ...because, ...said]);
      return;
    }
    const add = ['advisor', 'propose', '--kind', 'asks', '--topic', `t${this.launchId}`, ...because, ...said, `Asks about ${task ?? 'ideas'}.`];
    this.run(add);
    // A second advisor learning the same thing: the memory-maker merges them.
    if (this.rng.chance(0.3)) {
      this.host.count('propose-twice');
      this.run(add);
    }
  }

  /**
   * The memory-maker's turn: each proposal in order, written as proposed;
   * two alike merged into one note; one whose note is gone, or an advisor's
   * inference against the developer's own words, declined. Now and then it
   * tries the last anyway, once, and Callboard refuses it.
   */
  private settle(text: string): void {
    const mine = new Set([...text.matchAll(/^- N(\d+) [^\n]*\(the developer's own words\)$/gm)].map((m) => m[1]!));
    const ps = [...text.matchAll(/^- P(\d+)( \(again[^)]*\))?, from (the developer's own words|[^\n]*?'s own inference)[^\n]*?: (add|change N(\d+) to|remove N(\d+))(?: (\w+) \[([^\]]*)\] (.*?))?( \(N\d+ is gone now\))?(?: \(N\d+ changed[^\n]*\))?\. Because: /gm)]
      .map((m) => ({
        id: m[1]!, again: !!m[2], developer: m[3]!.startsWith('the developer'), action: m[4]!.split(' ')[0]!, note: m[5] ?? m[6] ?? '',
        kind: m[7] ?? '', topic: m[8] ?? '', text: m[9] ?? '', gone: !!m[10],
      }));
    for (let i = 0; i < ps.length; i++) {
      const p = ps[i]!;
      if (p.gone) {
        this.run(['advisor', 'decline', `P${p.id}`, '--because', 'its note is gone']);
        continue;
      }
      if (!p.developer && p.note && mine.has(p.note) && (p.again || !this.rng.chance(0.3))) {
        this.run(['advisor', 'decline', `P${p.id}`, '--because', `N${p.note} is the developer's own words`]);
        continue;
      }
      if (!p.developer && p.note && mine.has(p.note)) this.host.count('memory-against-developer');
      const next = ps[i + 1];
      const twin = next && p.action === 'add' && next.action === 'add' && next.kind === p.kind && next.topic === p.topic && next.text === p.text && !next.gone;
      const cite = twin ? `P${p.id},P${next.id}` : `P${p.id}`;
      if (twin) {
        this.host.count('memory-merge');
        i++;
      } else if (this.rng.chance(0.1)) {
        this.run(['advisor', 'decline', `P${p.id}`, '--because', 'not worth keeping']);
        continue;
      }
      if (p.action === 'remove') this.run(['advisor', 'forget', `N${p.note}`, '--for', cite]);
      else this.run(['advisor', 'remember', '--for', cite, ...(p.action === 'change' ? ['--replaces', `N${p.note}`] : []), '--kind', p.kind, '--topic', p.topic, `${p.text}.`]);
    }
  }

  private cli(argv: string[]): CliResult {
    return this.host.cli(argv, { cwd: this.cwd, caller: this.caller });
  }

  private submitInput(): void {
    const text = this.input;
    this.input = '';
    if (/^\/(exit|quit)$/.test(text.trim())) {
      if (this.ignoreExit) {
        this.host.count('exit-ignored');
        this.log.push('(cannot exit yet)');
        return;
      }
      if (this.kind === 'claude' && this.mis.exitDialog && !this.exitConfirmed) {
        this.host.count('exit-dialog');
        this.dialog = true;
      }
      else this.queue.unshift({ a: 'exit' });
      return;
    }
    const handoff = /\[callboard handoff H(\d+)\]/.exec(text);
    const typed = extractNonces(text).length === 0 ? this.host.newTyped(this.ref, this.launchId, this.caller.participant, text) : null;
    if (handoff) this.received.add(Number(handoff[1]));
    this.host.fact({ k: 'received', ref: this.ref, launchId: this.launchId, handoff: handoff ? Number(handoff[1]) : null, typed });
    this.log.push(`> ${text.split('\n')[0]}${text.includes('\n') ? ` [+${text.split('\n').length - 1} lines]` : ''}`);
    this.queue.push({ a: 'begin', text, typed });
  }

  /** A line of Codex's rollout (Codex 0.179): a turn's start, its end, and what the user said. */
  private rollout(payload: Record<string, unknown>): void {
    appendFileSync(this.transcript, `${JSON.stringify({ timestamp: new Date(this.host.clock.t).toISOString(), type: 'event_msg', payload })}\n`);
  }

  private die(status: number, why: string): void {
    this.log.push(`(${why})`);
    this.alive = false;
    this.exitStatus = status;
    this.inTurn = false;
    this.queue.length = 0;
  }

  // ------------------------------------------------------------ hooks

  /** Fires a hook; thread names another thread than the session's (a Codex subagent's). */
  private fire(event: string, extra: Record<string, unknown>, typed: number[] = [], thread?: string): void {
    const payload = this.kind === 'claude'
      ? { hook_event_name: event, session_id: this.sessionId, transcript_path: this.transcript, ...extra }
      : { type: event, 'thread-id': thread ?? this.sessionId, 'turn-id': `t${this.host.clock.t}`, cwd: this.cwd, ...extra };
    if (this.rng.chance(this.mis.hookLoss)) {
      this.host.fact({ k: 'hook', ref: this.ref, launchId: this.launchId, event, typed, lost: true, ...(thread ? { thread } : {}) });
      return;
    }
    const h = { event, payload, typed, awaited: this.kind === 'claude', ...(thread ? { thread } : {}) };
    if (this.kind === 'claude' && event === 'UserPromptSubmit' && this.rng.chance(this.mis.replyBeforeHook)) {
      this.host.count('reply-before-hook');
      this.inflight.push({ ...h, awaited: false });
      return;
    }
    if (this.rng.chance(this.mis.hookDelay)) {
      this.host.count('hook-held');
      this.inflight.push(h);
      return;
    }
    this.send(h);
  }

  /** Runs the hook command the harness was configured with: callboard hook, in-process. */
  private send(h: Hook): void {
    const launch = ['--launch', String(this.launchId)];
    // A hook that lands after the session ended and its worktree went still reports: callboard hook reads nothing there.
    const cwd = existsSync(this.cwd) ? this.cwd : join(this.cwd, '..', '..');
    if (this.kind === 'claude') this.host.cli(['hook', 'claude', ...launch], { cwd, caller: this.caller, stdin: JSON.stringify(h.payload) });
    else this.host.cli(['hook', 'codex', ...launch, JSON.stringify(h.payload)], { cwd, caller: this.caller });
    this.host.fact({ k: 'hook', ref: this.ref, launchId: this.launchId, event: h.event, typed: h.typed, lost: false, ...(h.thread ? { thread: h.thread } : {}) });
  }

  // ------------------------------------------------------------ the agent

  /** What the session leaves behind at the end of a turn, now and then: a file it does not commit, a commit it does not submit. */
  private leaves(): Step[] {
    const c = this.closing;
    if (!c || !this.role) return [];
    return [
      ...(c.rng.chance(c.litter) ? [{ a: 'litter' } as const] : []),
      ...(this.role === 'author' && c.rng.chance(c.stray) ? [{ a: 'commit', file: 'stray.md', text: `more, L${this.launchId}\n`, msg: 'Add more' } as const] : []),
    ];
  }

  /** What the agent does with a prompt, as steps. */
  private plan(text: string): Step[] {
    // The workspace's memory-maker: each batch of proposals, settled in order.
    if (/^\[callboard handoff H\d+\]\nProposals for the memory of workspace /.test(text)) return [{ a: 'settle', text }];
    // The developer's question to the advisor: answered, and now and then it corrects a note, in their own words.
    const consult = /^\[callboard handoff H\d+\]\nThe developer asks you about [^\n]*\(question (C\d+)\)[\s\S]*Write it to (\S+) and run:/.exec(text);
    // Its look at the author's text, or its check of the developer's edit.
    const check = /With nothing to report[^\n]*callboard advisor checked (K\d+) --none/.exec(text);
    if (check) return [{ a: 'check', k: check[1]!, file: / --file (\S+)/.exec(text)![1]! }];
    if (consult) return [{ a: 'reply', c: consult[1]!, file: consult[2]! }, ...(this.rng.chance(0.6) ? [{ a: 'propose', task: null, developer: true } as const] : [])];
    // A workspace's advisor: each session briefs on one converged task (started for it, or handed it on standby), and proposes what it learned.
    const adv = /You are briefing the developer on Callboard task (\S+) [\s\S]*Write the briefing to (\S+), outside the checkout/.exec(text);
    if (adv) return [{ a: 'brief', task: adv[1]!, file: adv[2]! }, { a: 'propose', task: adv[1]! }];
    const me = /You are the (author|reviewer) on Callboard task (\S+) /.exec(text);
    if (me) {
      this.role = me[1] as Role;
      this.task = me[2]!;
      this.name = /Your review-exchange name is ([\w.-]+)\./.exec(text)?.[1] ?? '';
      const b = /Branch: (\S+) \(base (\S+)\)/.exec(text);
      this.branch = b?.[1] ?? '';
      this.base = b?.[2] ?? 'main';
      // A resumed session told prompts come next waits for them: they carry the work.
      if (/Then stop and wait: (a prompt comes|\d+ prompts come) next/.test(text)) return [{ a: 'say', text: 'waiting for the prompts' }];
      if (this.role === 'reviewer') return [{ a: 'say', text: 'ready' }];
      // A relaunched author finds its draft already committed.
      if (Number(this.host.git(this.cwd, ['rev-list', '--count', `${this.base}..HEAD`])) > 0) return [{ a: 'say', text: 'resuming' }];
      return this.maybeAsk([
        { a: 'commit', file: 'draft.md', text: `draft v1${this.host.privateName ? ` for ${this.host.privateName}` : ''}\n`, msg: 'Draft the change' },
        ...(this.host.journal ? [{ a: 'commit', file: SIM_ENTRY, text: simEntry('open', '[]', 'Done.'), msg: 'Open the journal entry' } as const] : []),
        { a: 'submit' },
      ]);
    }
    if (!this.role) return [{ a: 'say', text: 'no task yet' }];
    if (text === NOTIFICATION) return [{ a: 'say', text: 'writing' }, { a: 'say', text: 'written' }];
    if (/^The developer is parking task /m.test(text)) return [{ a: 'park-note' }];
    if (/answered your question Q\d+/.test(text) && this.pending) {
      const p = this.pending;
      this.pending = null;
      return p;
    }
    const points = /^\[callboard handoff H\d+\]\nThe developer's advisor read your change on task \S+ /.test(text);
    if (points) {
      if (this.host.advice && this.host.rng(`ignore-L${this.launchId}`).chance(this.host.advice.ignore)) return [{ a: 'say', text: 'noted' }];
      return [{ a: 'points', names: [...text.matchAll(/^([BK]\d+\.\d+): /gm)].map((m) => m[1]!) }];
    }
    if (this.role === 'reviewer') {
      const rev = /git checkout --detach ([0-9a-f]{7,})/.exec(text)?.[1];
      if (!rev) return [{ a: 'say', text: 'ok' }];
      const findings = this.host.thread().filter((r) => r.role === 'reviewer' && r.verdict === 'findings').length;
      const verdict = findings < this.host.findingsRounds ? 'findings' : 'converged';
      const body = verdict === 'findings' ? `Findings\n1. draft.md:1 needs work (${findings + 1})` : 'Nothing actionable.';
      return this.maybeAsk([
        { a: 'checkout', rev },
        { a: 'note', role: 'reviewer', verdict: this.rng.chance(this.mis.noVerdict) ? null : verdict, body },
      ]);
    }
    // The developer's author-asks act (test/sim/developer.ts): an ordinary question.
    if (/^Ask me whether the retry budget should change\./.test(text)) return [{ a: 'ask', text: 'Should the retry budget change?' }];
    if (text.startsWith(REBASE)) return [{ a: 'rebase' }];
    // The developer's revise act (test/sim/developer.ts): another commit, submitted.
    if (/^Revise the draft and submit it again\./.test(text)) {
      const n = Number(this.host.git(this.cwd, ['rev-list', '--count', `${this.base}..HEAD`])) + 1;
      return [{ a: 'commit', file: 'draft.md', text: `draft v${n}\n`, msg: `Revise the draft (v${n})` }, { a: 'submit' }];
    }
    // Callboard holds the push of a branch holding a private name: the author rewrites it out of every commit and submits again.
    if (/Do not push it, and do not open a PR: the branch holds a name the developer marked private/.test(text)) {
      return [{ a: 'rewrite', from: /git reset --soft ([0-9a-f]{40})/.exec(text)![1]!, file: 'draft.md', text: 'draft, without the private name\n', msg: 'Draft the change' }, { a: 'submit' }];
    }
    const findings = /signed review round (\d+) on \S+ \(commit [0-9a-f]+\) with verdict findings/.exec(text);
    if (findings) {
      const n = Number(this.host.git(this.cwd, ['rev-list', '--count', `${this.base}..HEAD`])) + 1;
      return [
        { a: 'commit', file: 'draft.md', text: `draft v${n}\n`, msg: `Address round ${findings[1]}` },
        { a: 'note', role: 'author', verdict: null, body: '1. fixed', repliesTo: Number(findings[1]) },
        ...(this.rng.chance(0.3) ? [{ a: 'submit' } as const] : []),
      ];
    }
    // The PR is open: the entry closes with its number, and the author sometimes changes its text too, which takes a review.
    const close = /In the frontmatter of (\S+), set status to shipped .* and add (\d+) to prs/.exec(text);
    if (close) {
      const more = this.rng.chance(this.host.journal?.text ?? 0);
      return [{ a: 'commit', file: close[1]!, text: simEntry('shipped', `[${close[2]}]`, more ? 'Done, and merged.' : 'Done.'), msg: 'Close the journal entry' }, { a: 'submit' }];
    }
    const body = /--kind pr-body --title "[^"]*" --file (\S+) "(.*)"/.exec(text);
    if (body && /draft the PR body|bring its text up to date/.test(text)) return [{ a: 'ask', text: body[2]!, file: body[1]! }];
    // Callboard pushes and opens the PR on an approval: nothing for the author to do.
    if (/answered your PR-body question/.test(text)) return [{ a: 'say', text: /The developer approved it/.test(text) ? 'nothing to do' : 'revising' }];
    return [{ a: 'say', text: 'ok' }];
  }

  /** Before its first piece of work, the agent may ask the developer, and put the work off until the answer. */
  private maybeAsk(work: Step[]): Step[] {
    if (this.asked || !this.rng.chance(this.mis.ask)) return work;
    this.asked = true;
    this.pending = work;
    return [{ a: 'ask', text: `Should ${this.role === 'author' ? 'the draft' : 'the review'} cover retries per request or per operation?` }];
  }
}

/** The date directories Codex files a rollout under, in local time. */
function ymd(ms: number): string[] {
  const d = new Date(ms);
  return [String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')];
}
