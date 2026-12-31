// A scripted stand-in for a harness TUI, used by the end-to-end tests. It runs
// in a tmux pane, accepts bracketed-paste prompts, emits Claude-shaped hook
// events through `callboard hook fake`, keeps a transcript under its profile,
// and performs scripted actions (sign rounds, commit, submit, ask, done,
// invoke a skill, change a tracked repository's worktree).
//
// Environment:
//   FAKE_PROFILE   profile directory (required; must exist)
//   TMPDIR         where it keeps per-session temp files, in Claude Code's
//                  layout (fake-<uid>/<worktree slug>/<session id>), so tests
//                  can see callboard close remove them
//   FAKE_AGENT_MAX_S  seconds after which it ends its own tmux session
//                  (default 600)
// It also ends its own tmux session when its profile directory is removed,
// so a test that dies before its cleanup leaves no fake agent running.
// Progress markers: each step it takes appends a line, `<ms>\t<event>\t<detail>`,
// to <profile>/events/<role>-<session id>.log, so a test waits for the step
// (agentEvents in test/helpers.ts) instead of for a deadline: started,
// prompt (detail: its nonce, or typed, pasted, or harness), turn-end,
// committed, round (the review round written), submitted, asked, done,
// briefing-file (detail: the file its first prompt named, which it read),
// waiting and opened (a gate), exit-ignored, exit-prompt (shown instead of
// exiting), exiting, exited, and error.
// Per-role behaviour lives in the profile directory, so the launch command is
// the same shape as a real harness's (<role> is read from the briefing):
//   <role>.script.json  [{ "match": "<regex>", "do": [<action>...] }, ...]
//                       (<role> is author, reviewer, a solo task's worker,
//                       a workspace's advisor, its memory-maker, or its writer)
//   <role>.fail         if present, print its text and exit 1 (launch rejected)
//   <role>.startup-error  with --harness agy: if present, its text is shown as
//                       agy shows an error it failed to start its first turn
//                       with, above an empty input box, and that is all: no
//                       hook, no transcript, no turn. Its startup-error
//                       marker says the screen is drawn
//   <role>.survey       with --harness agy: if present, its first turn ends with
//                       agy's survey in place of the input box (markers
//                       survey, and survey-skipped once 0 is typed); with
//                       "stays" in the file, no key ends it
//   <role>.drop         comma-separated hook events never to emit; "transcript"
//                       also stops recording prompts in the transcript
//   <role>.hooks-held   while present, hook events wait, in order, and are
//                       sent once it is removed: a hook that arrives late
//                       (a slow machine), however late the test wants it
//   <role>.ignore-exit  if present, /exit and /quit do nothing (a harness that
//                       does not exit, for the close-grace timeout); each one
//                       ignored writes an exit-ignored marker, so a test
//                       knows when a close has started waiting out its grace
//   <role>.exit-gate    the name of a gate to wait at after /exit before
//                       exiting (a harness that takes a while to shut down,
//                       for as long as the test needs)
//   gates/<name>        a script's { "gate": "<name>" } action waits, busy,
//                       until the test creates this file (openGate)
//   <role>.exit-prompt  text to show on /exit instead of exiting, as Claude
//                       Code shows a confirmation while background work runs.
//                       Typing 1, or Enter, then exits; any other key is
//                       logged on the screen and changes nothing
// With --harness agy it stands in for agy (the Antigravity CLI), as
// test/helpers.ts's fakeAgy runs it: it takes agy's flags, reads its profile
// from CALLBOARD_AGY_PROFILE, runs the hooks in each of its workspaces'
// .agents/hooks.json with agy's camelCase payloads (the prompt's receipt is
// PreInvocation, invocationNum 0, as agy has no prompt hook), works in the
// first of its workspaces as sorted, as agy does, draws agy's screens, and
// sends no SessionEnd. Its transcript has agy's lines for a prompt and for the
// reply that ends a turn. Its agy-args marker says what it was given and where
// it runs.
// /exit or /quit, as callboard close types it, emits SessionEnd and exits 0,
// as Claude Code does; like a real slash command it is not a prompt, so it
// emits no UserPromptSubmit.
// A prompt arrives either as a bracketed paste (how Callboard delivers) or as
// keystrokes ending in Enter (how the developer types; see typeInto in
// test/helpers.ts). Both emit UserPromptSubmit with the prompt, so a typed
// prompt reaches Callboard as one without a nonce. The notify action submits
// a prompt of the harness's own mid-turn, as Claude Code does with a
// <task-notification> when a background command finishes: it emits
// UserPromptSubmit with that text and matches no rule.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { nowIso, nowMs } from '../src/clock.ts';
import { spawnSync } from '../src/spawn.ts';
import { appendFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isatty } from 'node:tty';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { briefingFileOf } from '../src/core/prompts.ts';

const a = parseArgs({
  options: {
    launch: { type: 'string' }, 'session-id': { type: 'string' }, harness: { type: 'string' },
    // agy's own flags.
    'dangerously-skip-permissions': { type: 'boolean' }, settings: { type: 'string' }, 'add-dir': { type: 'string', multiple: true },
    model: { type: 'string' }, 'prompt-interactive': { type: 'string', short: 'i' },
  },
  allowPositionals: true,
});
const agy = a.values.harness === 'agy';
const launch = a.values.launch ?? process.env['CALLBOARD_LAUNCH'] ?? '';
const sessionId = a.values['session-id'] ?? (agy ? randomUUID() : `fake-${process.pid}`);
const initial = agy ? a.values['prompt-interactive'] ?? '' : a.positionals.join(' ');
// agy's workspaces: where it started and each directory added, sorted; it works in the first.
const workspaces = agy ? [...new Set([process.cwd(), ...(a.values['add-dir'] ?? [])])].sort() : [];
if (agy) process.chdir(workspaces[0]!);
// A briefing too long for the command line is in a file the first prompt
// names; like a real agent, the fake reads it and works from it. The prompt
// it submits (and its hook) is still the one it was given.
const briefingPath = briefingFileOf(initial);
const briefing = briefingPath ? `${initial}\n${readFileSync(briefingPath, 'utf8')}` : initial;
const bin = resolve(import.meta.dirname, '..', 'bin', 'callboard');

/**
 * When tmux ends the session (Callboard kills it, or a test's cleanup kills
 * the server), the terminal hangs up and the agent gets SIGHUP. It exits
 * then, through exit, rather than being killed by the signal wherever it
 * was: a process killed in the middle of its work leaves its test file's
 * coverage incomplete (test/coverage.ts). A handler runs only once the
 * callback in progress ends, so a timer or input already due could make the
 * agent act after its session ended (an earlier signal handler, in the
 * coverage preload, let a restarted session answer a question its restart
 * was meant to take away). So before each step, a mark, a hook, a command,
 * or a draw, the agent looks at its terminal, which reads as no terminal
 * from the moment it hangs up, and exits instead of acting.
 *
 * In a lane there is no handler: the hangup also ends the lane's process 1,
 * and with it the kernel kills every process of the lane's pid namespace, so
 * the handler, itself a callback, would be cut off before it exits. An idle
 * agent killed at once has nothing unwritten.
 */
const onTty = isatty(0);
function exitIfHungUp(): void {
  if (onTty && !isatty(0)) process.exit(0);
}
if (!process.env['CALLBOARD_LANE']) process.on('SIGHUP', () => process.exit(0));

const profile = agy ? process.env['CALLBOARD_AGY_PROFILE'] : process.env['FAKE_PROFILE'];
if (!profile || !existsSync(profile)) {
  process.stderr.write(`fake-agent: profile ${profile ?? '(unset)'} does not exist\n`);
  process.exit(1);
}
const role = /You are the (author|reviewer|worker|advisor|memory-maker|writer)/.exec(briefing)?.[1] ?? 'unknown';
const roleFile = (ext: string) => join(profile, `${role}.${ext}`);
if (existsSync(roleFile('fail'))) {
  process.stderr.write(`fake-agent: ${readFileSync(roleFile('fail'), 'utf8').trim()}\n`);
  process.exit(1);
}
const drop = new Set((existsSync(roleFile('drop')) ? readFileSync(roleFile('drop'), 'utf8') : '').trim().split(',').filter(Boolean));
const transcript = agy
  ? join(profile, 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs', 'transcript_full.jsonl')
  : join(profile, 'projects', process.cwd().replaceAll('/', '-'), `${sessionId}.jsonl`);
mkdirSync(join(transcript, '..'), { recursive: true });

interface Rule {
  match: string;
  do: Action[];
  /** Matches every prompt it fits, not only the first. */
  repeat?: boolean;
  used?: boolean;
}
type Action =
  | { note: { role: 'author' | 'reviewer'; verdict?: string; body: string; repliesTo?: number } }
  | { commit: { file: string; text: string; message: string } }
  | { submit: { inputs: string[]; note?: string; revision?: string; rebaseOf?: string } }
  | { ask: string }
  | { askDoc: { file: string; text: string; question: string; title?: string } }
  | { quote: string }
  | { askAsPrompted: true }
  /** Answers each of the advisor's points in the prompt: kept. */
  | { keepPoints: true }
  | { pr: string }
  | { push: true }
  | { rebaseOnto: string }
  /** Merges the ref into the branch, in one merge commit. */
  | { mergeFrom: string }
  | { resetSoft: string }
  | { done: string; outcome?: string }
  | { checkout: string }
  | { sleep: number }
  /** Stays busy until the test opens the gate (creates <profile>/gates/<name>). */
  | { gate: string }
  | { permission: true }
  | { say: string }
  | { notify: string }
  /** A skills-mcp tool call, reported as Claude's PostToolUse hook reports it. */
  | { skill: string }
  /** Claude's Skill tool, naming the skill in its input. */
  | { skillTool: string }
  /** Writes a file into the first tracked repository's worktree the briefing lists (a docs task must not). */
  | { touchTracked: { file: string; text: string } }
  /** A reply's usage, written to the transcript as Claude Code writes an assistant message (with no text). */
  | { usage: { input?: number; cacheRead?: number; cacheCreate?: number; output?: number; model?: string; effort?: string } }
  /** Ends the turn on an error from the API, as Claude Code does: the error in its transcript and on its screen, and no Stop hook. */
  | { apiError: string; class?: string }
  /**
   * Starts a command in the background, as a harness runs one an agent left running, and goes on without waiting for it.
   * With outlives, the command keeps running after the agent exits and its tmux session is killed, as one a real harness
   * left behind does (I104): in a session of its own, so the hangup misses it, and not ended when the agent exits.
   */
  | { background: string; outlives?: boolean }
  /** Runs callboard with these arguments, each with the placeholders filled ({task}, {aq}, {draft}, {for-docs}, ...), and input, filled too, on its standard input; a failure is an error marker. */
  | { cb: string[]; input?: string }
  /**
   * The memory-maker's move: each proposal the prompt lists, in order, written
   * as proposed (a remember or forget citing it), or declined when its note is
   * gone or its text is in this list.
   */
  | { settle: { decline?: string[] } }
  /** Writes a file (placeholders filled in its path and text). */
  | { write: { file: string; text: string } };

const events = join(profile, 'events', `${role}-${sessionId}.log`);
mkdirSync(dirname(events), { recursive: true });
/**
 * Appends a progress marker for the test to wait on. Never throws: once the
 * test's directory is gone, the agent must live on to end its own session
 * (below), not die on a marker and leave a dead pane.
 */
function mark(event: string, detail = ''): void {
  exitIfHungUp();
  try {
    appendFileSync(events, `${Date.now()}\t${event}\t${detail.replace(/[\t\n]+/g, ' ')}\n`);
  } catch {
    /* the profile is gone */
  }
}

const rules: Rule[] = existsSync(roleFile('script.json')) ? (JSON.parse(readFileSync(roleFile('script.json'), 'utf8')) as Rule[]) : [];
let agentName = '';
// The advisor's session lives in a task of its own; the task it briefs is the one its briefing names.
let taskId = role === 'advisor' ? '' : process.env['CALLBOARD_TASK'] ?? '';
let branch = '';

/**
 * Commands started in the background: ended when the fake agent exits. When
 * tmux ends the session instead, they share its process group and get the
 * same hangup.
 */
const backgroundKids: ChildProcess[] = [];
process.on('exit', () => {
  for (const k of backgroundKids) k.kill();
});

/** Whether input is read yet: from once the agent has started (the end of this file). */
let listening = false;

/**
 * Runs work, which sends hook events, with input left unread until it is
 * done: a key that arrives meanwhile is read after the screen and markers
 * work leaves, as it was when a hook blocked the agent.
 */
async function holdingInput<T>(work: () => Promise<T>): Promise<T> {
  if (!listening) return work();
  process.stdin.pause();
  try {
    return await work();
  } finally {
    process.stdin.resume();
  }
}

/** A hook command to run: Callboard's for the fake harness, or one from agy's hooks file, run where that file is. */
interface HookRun {
  input: string;
  via?: { command: string; cwd: string };
}

/** Hook events waiting for <role>.hooks-held to go, oldest first. */
const heldHooks: HookRun[] = [];
/** Polls for <role>.hooks-held to go, only while hook events wait for it: an idle agent runs no timer it does not need. */
let heldPoll: NodeJS.Timeout | null = null;
/** The last hook event sent: the next one starts once its process has exited, so they reach Callboard in order. */
let lastHook: Promise<void> = Promise.resolve();

/**
 * Sends a hook event, as a harness runs its hook command, and resolves once
 * the command has exited. It does not block: while the command runs, the
 * agent waits on its event loop, idle, as a process with nothing to do. And
 * the command runs detached, in a session of its own, so a session that
 * ends while it runs (Callboard kills the tmux session, which hangs up on
 * the pane's process group) lets it finish: an event already sent is
 * recorded, as a real hook that got that far would be. The cleanup of a
 * test waits for every process of its home, so none outlives the test.
 * The coverage map (test/coverage.ts) needs both: a process killed in the
 * middle of its work, or in its start-up, leaves its test file's coverage
 * incomplete, and the agent used to be killed in the middle of a hook,
 * blocked in spawnSync, with the hook in its start-up.
 */
function sendHook(h: HookRun): Promise<void> {
  const send = () => new Promise<void>((done) => {
    exitIfHungUp();
    const child = h.via
      ? spawn('sh', ['-c', h.via.command], { cwd: h.via.cwd, stdio: ['pipe', 'ignore', 'ignore'], detached: true })
      : spawn(bin, ['hook', 'fake', '--launch', launch], { stdio: ['pipe', 'ignore', 'ignore'], detached: true });
    child.on('error', () => done());
    child.on('close', () => done());
    child.stdin!.on('error', () => { /* the hook exited without reading it */ });
    child.stdin!.end(h.input);
  });
  lastHook = lastHook.then(send);
  return lastHook;
}

function flushHooks(): void {
  while (heldHooks.length && !existsSync(roleFile('hooks-held'))) void sendHook(heldHooks.shift()!);
  if (!heldHooks.length && heldPoll) {
    clearInterval(heldPoll);
    heldPoll = null;
  }
}

/** The prompt agy's payloads carry as lastUserInput: the last one submitted. */
let lastUserInput = initial;

/** agy's event for each of Claude Code's the agent sends; agy has no permission or end event. */
const AGY_EVENT: Record<string, string> = { SessionStart: 'SessionStart', UserPromptSubmit: 'PreInvocation', PostToolUse: 'PostToolUse', Stop: 'Stop' };

/** The handlers agy's hooks files in its workspaces name for an event, each with the directory its file is in, where agy runs it. */
function agyHandlers(event: string): { command: string; cwd: string }[] {
  const out: { command: string; cwd: string }[] = [];
  for (const w of workspaces) {
    const dir = join(w, '.agents');
    let specs: Record<string, Record<string, unknown>>;
    try {
      specs = JSON.parse(readFileSync(join(dir, 'hooks.json'), 'utf8')) as typeof specs;
    } catch {
      continue;
    }
    for (const spec of Object.values(specs)) {
      if (spec['enabled'] === false) continue;
      const entries = (spec[event] ?? []) as { command?: string; hooks?: { command: string }[] }[];
      for (const x of entries) for (const h of x.hooks ?? [x as { command: string }]) out.push({ command: h.command, cwd: dir });
    }
  }
  return out;
}

/** An event as agy's hooks get it: camelCase, with the fields agy 1.5.25 sends. */
function agyPayload(event: string, extra: Record<string, unknown>): Record<string, unknown> {
  if (event === 'PreInvocation') lastUserInput = String(extra['prompt'] ?? lastUserInput);
  const common = {
    conversationId: sessionId, rootConversationId: sessionId, transcriptPath: transcript, cwd: workspaces[0], workspacePaths: workspaces,
    modelName: a.values.model ?? 'auto', lastUserInput, hookEventName: event,
  };
  if (event === 'PreInvocation') return { ...common, invocationNum: 0, initialNumSteps: 1 };
  if (event === 'Stop') return { ...common, executionNum: 0, terminationReason: 'NO_TOOL_CALL', fullyIdle: true, continuationActive: false };
  if (event === 'PostToolUse') return { ...common, toolCall: { name: String(extra['tool_name'] ?? 'run_command'), args: {} }, stepIdx: 1 };
  return common;
}

/**
 * Sends a hook event, unless <role>.drop names it. Resolves once it has been
 * sent; a held one resolves at once, and goes when the hold does.
 */
function hook(event: string, extra: Record<string, unknown> = {}): Promise<void> {
  if (drop.has(event)) return Promise.resolve();
  let runs: HookRun[];
  if (agy) {
    const name = AGY_EVENT[event];
    if (!name) return Promise.resolve();
    const input = JSON.stringify(agyPayload(name, extra));
    runs = agyHandlers(name).map((via) => ({ input, via }));
  } else {
    runs = [{ input: JSON.stringify({ hook_event_name: event, session_id: sessionId, transcript_path: transcript, ...extra }) }];
  }
  if (heldHooks.length || existsSync(roleFile('hooks-held'))) {
    heldHooks.push(...runs);
    heldPoll ??= setInterval(flushHooks, 100);
    heldPoll.unref();
    return Promise.resolve();
  }
  let last: Promise<void> = Promise.resolve();
  for (const r of runs) last = sendHook(r);
  return last;
}

const RULE = '─'.repeat(40);

/** The input box, empty: Claude Code's ❯, or agy's > between two rules, with its grey mode hint after a turn, as agy 1.5.25 draws it. */
function idleBox(hint = false): string {
  if (!agy) return '❯ ';
  const box = hint ? '\x1b[38;5;32m>\x1b[39m \x1b[38;5;246mAuto mode: edits & safe commands auto-approved (shift+tab to cycle)\x1b[39m' : '\x1b[38;5;32m>\x1b[39m';
  return `${RULE}\n${box}\n${RULE}\n? for shortcuts`;
}

/** agy's survey in place of its input box, as agy 1.6.4 draws it after a turn. */
let survey: 'due' | 'shown' | 'over' = 'due';
const SURVEY = " \x1b[1mHow's the CLI experience so far? Help us improve:\x1b[0m\n \x1b[38;5;32m[1] Good  [2] Fine  [3] Bad  [0] Skip\x1b[39m\n\n? for shortcuts";

/** Busy, with an input box below: Claude Code's working line, or agy's spinner and phase. */
function busyScreen(): string {
  return agy ? `⣾  Generating...\n${idleBox(true)}` : '✻ Working… (esc to interrupt)\n\n❯ ';
}

function draw(status: string): void {
  exitIfHungUp();
  process.stdout.write(`\x1b[?2004h\x1b[2J\x1b[H fake-agent (${agentName || 'unnamed'}) session ${sessionId}\n`);
  for (const l of log.slice(-30)) process.stdout.write(`${l}\n`);
  process.stdout.write(`\n${status}\n`);
}

const log: string[] = [];
let busy = false;
let waitingPermission: (() => void) | null = null;

/**
 * Runs a command of the agent's turn (git, callboard) and resolves with its
 * output, trimmed; rejects as execFileSync throws when it fails. Like a hook
 * (sendHook), it does not block the agent, and it runs detached, so a session
 * that ends while it runs lets it finish rather than killing it part done.
 */
function sh(cmd: string, args: string[], input?: string): Promise<string> {
  return new Promise((done, fail) => {
    exitIfHungUp();
    const child = spawn(cmd, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    child.stdout!.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr!.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', fail);
    child.on('close', (status, signal) => {
      if (status === 0) done(stdout.trim());
      else fail(new Error(`Command failed: ${[cmd, ...args].join(' ')}${signal ? ` (${signal})` : ''}\n${stderr}`));
    });
    if (input !== undefined) {
      child.stdin!.on('error', () => { /* it exited without reading its input */ });
      child.stdin!.end(input);
    }
  });
}

function sub(s: string, round: number | null, prompt = ''): string {
  return s.replaceAll('{round}', String(round ?? '')).replaceAll('{agent}', agentName).replaceAll('{task}', taskId)
    .replaceAll('{taskn}', taskId.split('.').pop() ?? '')
    // What a stacked task's author is asked to rebase onto, and the commit its own changes start from.
    .replaceAll('{onto}', /git rebase (--onto \w+ \w+)/.exec(prompt)?.[1] ?? '')
    .replaceAll('{rebase-of}', /--rebase-of ([0-9a-f]+)/.exec(prompt)?.[1] ?? '')
    // The advisor's question an author is asked to answer, and where the advisor drafts its briefing.
    .replaceAll('{aq}', /question (A\d+)/.exec(prompt)?.[1] ?? '')
    // A standby advisor is handed its case in a later prompt, not its first.
    .replaceAll('{draft}', (/Write the briefing to (\S+), outside the checkout/.exec(prompt) ?? /Write the briefing to (\S+), outside the checkout/.exec(briefing))?.[1] ?? '')
    .replaceAll('{for-docs}', (/write it to (\S+), as the brief of a docs task/i.exec(prompt) ?? /write it to (\S+), as the brief of a docs task/i.exec(briefing))?.[1] ?? '')
    // The developer's question to the advisor, the check of their PR body, and the files the advisor answers in.
    .replaceAll('{consult}', /\(question (C\d+)\)/.exec(prompt)?.[1] ?? '')
    .replaceAll('{check}', /\((?:check|look) (K\d+)\)/.exec(prompt)?.[1] ?? '')
    // The overview a stack's advisor hands in: where it drafts it, and the reading it answers.
    .replaceAll('{overview-file}', /--file (\S+overview-draft\.md)/.exec(prompt)?.[1] ?? '')
    .replaceAll('{reading}', /--from (V\d+)/.exec(prompt)?.[1] ?? '')
    .replaceAll('{answer-file}', /advisor reply C\d+ --file (\S+)/.exec(prompt)?.[1] ?? '')
    .replaceAll('{findings-file}', /advisor checked K\d+ --file (\S+)/.exec(prompt)?.[1] ?? '')
    // The writer's input, and where it drafts the docs task's brief.
    .replaceAll('{input}', /This session is for input (W\d+)/.exec(briefing)?.[1] ?? '')
    .replaceAll('{brief-file}', /--brief-file (\S+) --repo/.exec(briefing)?.[1] ?? '')
    // In a lane, the item a question or check is about, from the file Callboard wrote it to, on one line.
    .replaceAll('{item-words}', () => itemWords(prompt));
}

function itemWords(prompt: string): string {
  const file = /(\S+\/item-[CK]\d+\.md)/.exec(prompt)?.[1];
  try {
    return file ? readFileSync(file, 'utf8').replace(/\s+/g, ' ').trim() : '(no item file)';
  } catch (e) {
    return `(cannot read ${file}: ${(e as Error).message})`;
  }
}

async function act(rule: Rule, prompt: string): Promise<void> {
  const replyRound = Number(/round (\d+)/.exec(prompt)?.[1] ?? 0) || null;
  for (const x of rule.do) {
    exitIfHungUp();
    if ('note' in x) {
      const args = ['review-note', '--as', agentName, '--role', x.note.role, '--branch', branch, '-m', sub(x.note.body, replyRound)];
      if (x.note.verdict) args.push('--verdict', x.note.verdict);
      if (x.note.role === 'author') args.push('--replies-to', String(x.note.repliesTo ?? replyRound ?? 1));
      const out = await sh('git', args);
      log.push(`$ git review-note ... → ${out}`);
      mark('round', `${x.note.role} ${Number(/(\d{3})-[^/\s]*\.md/.exec(out)?.[1] ?? 0) || '?'}${x.note.verdict ? ` ${x.note.verdict}` : ''}`);
    } else if ('commit' in x) {
      mkdirSync(dirname(resolve(sub(x.commit.file, replyRound))), { recursive: true });
      writeFileSync(sub(x.commit.file, replyRound), sub(x.commit.text, replyRound));
      await sh('git', ['add', sub(x.commit.file, replyRound)]);
      await sh('git', ['commit', '-qm', x.commit.message]);
      const head = await sh('git', ['rev-parse', '--short', 'HEAD']);
      log.push(`$ git commit → ${head}`);
      mark('committed', head);
    } else if ('submit' in x) {
      // Without a revision, the full SHA of HEAD, as most authors pass it.
      const rev = x.submit.revision ?? (await sh('git', ['rev-parse', 'HEAD']));
      const args = ['submit', '--task', taskId, '--revision', rev, ...x.submit.inputs.flatMap((i) => ['--input', i])];
      if (x.submit.note) args.push('--note', x.submit.note);
      if (x.submit.rebaseOf) args.push('--rebase-of', sub(x.submit.rebaseOf, replyRound, prompt));
      log.push(`$ callboard submit → ${await sh(bin, args)}`);
      mark('submitted', rev);
    } else if ('ask' in x) {
      log.push(`$ callboard ask → ${await sh(bin, ['ask', '--task', taskId, x.ask])}`);
      mark('asked', x.ask);
    } else if ('askDoc' in x) {
      // Asks with a document (a PR body), written to the file first.
      writeFileSync(x.askDoc.file, x.askDoc.text);
      log.push(`$ callboard ask --kind pr-body → ${(await sh(bin, ['ask', '--task', taskId, '--kind', 'pr-body', '--title', x.askDoc.title ?? `Change ${branch}`, '--file', x.askDoc.file, x.askDoc.question])).split('.')[0]}`);
    } else if ('quote' in x) {
      // Shows the prompt's first line that matches, so a test can read it on the screen.
      log.push(`● ${prompt.split('\n').find((l) => new RegExp(x.quote).test(l)) ?? `(no line matches ${x.quote})`}`);
    } else if ('askAsPrompted' in x) {
      // The exact command the prompt gave, as an agent that follows it would run it; a PR body is written to its file first.
      const m = /callboard ask --task \S+ (?:--kind (\S+) --title "[^"]*" --file (\S+) )?"(.*)"/.exec(prompt);
      if (!m) throw new Error('the prompt gives no question to ask');
      const [, kind, file, q] = m;
      if (kind && file) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `## TL;DR\n\nThe change on ${branch}.\n\n## Summary\n\nMore.\n`);
      }
      log.push(`$ callboard ask → ${await sh(bin, ['ask', '--task', taskId, ...(kind && file ? ['--kind', kind, '--title', `Change ${branch}`, '--file', file] : []), q!])}`);
    } else if ('keepPoints' in x) {
      const file = join(profile!, `points-${taskId}.md`);
      writeFileSync(file, [...prompt.matchAll(/^([BK]\d+\.\d+): /gm)].map((m) => `${m[1]} kept: it matches the old workspace\n`).join(''));
      log.push(`$ callboard advisor settle → ${await sh(bin, ['advisor', 'settle', '--task', taskId, '--file', file])}`);
    } else if ('pr' in x) {
      log.push(`$ callboard pr → ${await sh(bin, ['pr', '--task', taskId, '--url', sub(x.pr, replyRound)])}`);
    } else if ('push' in x) {
      // Stands in for git push: the remote-tracking ref moves, as a real push moves it.
      await sh('git', ['update-ref', `refs/remotes/origin/${branch}`, 'HEAD']);
      log.push(`$ git push → origin/${branch} at ${await sh('git', ['rev-parse', '--short', 'HEAD'])}`);
    } else if ('resetSoft' in x) {
      await sh('git', ['reset', '-q', '--soft', x.resetSoft]);
    } else if ('rebaseOnto' in x) {
      await sh('git', ['rebase', '-q', ...sub(x.rebaseOnto, replyRound, prompt).split(' ')]);
      log.push(`$ git rebase ${x.rebaseOnto} → ${await sh('git', ['rev-parse', '--short', 'HEAD'])}`);
    } else if ('mergeFrom' in x) {
      await sh('git', ['merge', '-q', '--no-ff', '--no-edit', x.mergeFrom]);
      log.push(`$ git merge ${x.mergeFrom} → ${await sh('git', ['rev-parse', '--short', 'HEAD'])}`);
    } else if ('done' in x) {
      const file = join(profile!, `report-${process.pid}.md`);
      writeFileSync(file, sub(x.done, replyRound));
      const outcome = x.outcome ? ['--outcome', x.outcome] : [];
      log.push(`$ callboard done → ${await sh(bin, ['done', '--task', taskId, ...outcome, '--note-file', file])}`);
      mark('done', x.outcome ?? '');
    } else if ('checkout' in x) {
      await sh('git', ['checkout', '-q', '--detach', sub(x.checkout, replyRound) || branch]);
    } else if ('sleep' in x) {
      await new Promise((r) => setTimeout(r, x.sleep));
    } else if ('gate' in x) {
      const gate = join(profile!, 'gates', x.gate);
      mark('waiting', x.gate);
      while (!existsSync(gate)) await new Promise((r) => setTimeout(r, 50));
      mark('opened', x.gate);
    } else if ('permission' in x) {
      // Wrapped: an async function returning the promise itself would wait for the answer with input held.
      const { answered } = await holdingInput(async () => {
        await hook('PermissionRequest');
        await hook('Notification', { notification_type: 'permission_prompt' });
        draw(agy ? `echo hi\nRun this command?\n\x1b[38;5;32m>\x1b[39m 1. Yes, run command\n  4. No, cancel` : ' Do you want to proceed?\n ❯ 1. Yes\n   2. No');
        return { answered: new Promise<void>((r) => (waitingPermission = r)) };
      });
      await answered;
    } else if ('say' in x) {
      log.push(`● ${x.say}`);
    } else if ('skill' in x) {
      await hook('PostToolUse', { tool_name: `mcp__skills-mcp__${x.skill}`, tool_input: {} });
      log.push(`● ${x.skill} (skills-mcp)`);
    } else if ('skillTool' in x) {
      await hook('PostToolUse', { tool_name: 'Skill', tool_input: { skill: x.skillTool } });
      log.push(`● Skill(${x.skillTool})`);
    } else if ('touchTracked' in x) {
      const dir = /^- \S+@[0-9a-f]{7} \([0-9a-f]+\) at ([^;\s]+)/m.exec(briefing)?.[1];
      if (!dir) throw new Error('the briefing lists no tracked worktree');
      writeFileSync(join(dir, x.touchTracked.file), x.touchTracked.text);
      log.push(`$ edit ${join(dir, x.touchTracked.file)}`);
    } else if ('usage' in x) {
      const u = x.usage;
      toTranscript(JSON.stringify({
        type: 'assistant', timestamp: nowIso(), requestId: `req_${Date.now()}`, effort: u.effort,
        message: { id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, model: u.model ?? 'fake-model', role: 'assistant', content: [],
          usage: { input_tokens: u.input ?? 0, cache_read_input_tokens: u.cacheRead ?? 0, cache_creation_input_tokens: u.cacheCreate ?? 0, output_tokens: u.output ?? 0 } },
      }) + '\n');
      log.push(`● (${(u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheCreate ?? 0)} tokens in context)`);
    } else if ('apiError' in x) {
      toTranscript(JSON.stringify({
        type: 'assistant', uuid: `err_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, timestamp: nowIso(), isSidechain: false, isApiErrorMessage: true, error: x.class ?? 'server_error',
        message: { model: '<synthetic>', role: 'assistant', content: [{ type: 'text', text: x.apiError }] },
      }) + '\n');
      log.push(`● ${x.apiError}`);
      endedOnError = true;
    } else if ('background' in x) {
      // Claude Code's shape: a shell running the command, as a direct child, with no terminal.
      const child = spawn('sh', ['-c', `${x.background}; true`], { stdio: 'ignore', detached: !!x.outlives });
      if (x.outlives) child.unref();
      else backgroundKids.push(child);
      log.push(`$ ${x.background} (in the background)`);
    } else if ('cb' in x) {
      const args = x.cb.map((v) => sub(v, replyRound, prompt));
      const input = x.input === undefined ? undefined : sub(x.input, replyRound, prompt);
      log.push(`$ callboard ${args.slice(0, 2).join(' ')} → ${(await sh(bin, args, input)).split('\n')[0]}`);
      mark('cb', args.slice(0, 2).join(' '));
    } else if ('settle' in x) {
      for (const p of proposalsIn(prompt)) {
        const args = p.gone || x.settle.decline?.some((d) => p.text.includes(d))
          ? ['advisor', 'decline', `P${p.id}`, '--because', p.gone ? 'its note is gone' : 'the memory says otherwise']
          : p.action === 'remove' ? ['advisor', 'forget', `N${p.note}`, '--for', `P${p.id}`]
          : ['advisor', 'remember', '--for', `P${p.id}`, ...(p.action === 'change' ? ['--replaces', `N${p.note}`] : []), '--kind', p.kind, '--topic', p.topic, `${p.text}.`];
        log.push(`$ callboard ${args.slice(0, 2).join(' ')} → ${(await sh(bin, args)).split('\n')[0]}`);
        mark('cb', args.slice(0, 2).join(' '));
      }
    } else if ('write' in x) {
      const file = sub(x.write.file, replyRound, prompt);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, sub(x.write.text, replyRound, prompt));
    } else if ('notify' in x) {
      if (!drop.has('transcript')) toTranscript(JSON.stringify({ type: 'user', prompt: x.notify }) + '\n');
      await hook('UserPromptSubmit', { prompt: x.notify });
      mark('prompt', 'harness');
      log.push(`⎿ ${x.notify.split('\n')[0]} (from the harness)`);
    }
  }
}

/** Whether this turn ends on an error from the API. */
let endedOnError = false;
/** Set once the agent is exiting: input is no longer read. */
let leaving = false;
/** Set while the exit prompt is shown: what a keystroke does to it. */
let exitPrompt: ((key: string) => void) | null = null;
let exitConfirmed = false;

function onExit(cmd: string): void {
  if (existsSync(roleFile('exit-prompt')) && !exitConfirmed) {
    const text = readFileSync(roleFile('exit-prompt'), 'utf8').replace(/\n+$/, '');
    exitPrompt = (key) => {
      if (key === '1' || key === '\r' || key === '\n') {
        exitPrompt = null;
        exitConfirmed = true;
        log.push(`(exit prompt: chose ${key === '1' ? '1' : 'Enter'})`);
        draw('');
        return onExit(cmd);
      }
      log.push(`(exit prompt: key ${JSON.stringify(key)} ignored)`);
      draw(text);
    };
    draw(text);
    mark('exit-prompt', cmd);
    return;
  }
  if (existsSync(roleFile('ignore-exit'))) {
    log.push(`(${cmd} ignored)`);
    draw(idleBox());
    mark('exit-ignored', cmd);
    return;
  }
  // Exits once SessionEnd is sent, as Claude Code runs its hook before it exits.
  const bye = () => {
    void hook('SessionEnd', { reason: 'prompt_input_exit' }).then(() => {
      mark('exited', '0');
      process.stdout.write(agy ? `\nResume with -c (or command below):\nagy --conversation=${sessionId}\n` : '\nbye\n');
      process.exit(0);
    });
  };
  // Shutting down from here, through an exit gate too: keys typed from now on, the rest of this read's included, go nowhere.
  leaving = true;
  mark('exiting', cmd);
  const gate = existsSync(roleFile('exit-gate')) ? readFileSync(roleFile('exit-gate'), 'utf8').trim() : '';
  if (!gate) return bye();
  log.push(`(${cmd}: shutting down)`);
  draw('');
  mark('waiting', gate);
  const wait = setInterval(() => {
    if (!existsSync(join(profile!, 'gates', gate))) return;
    clearInterval(wait);
    mark('opened', gate);
    bye();
  }, 50);
}

/** The proposals a memory-maker's prompt lists, as proposalLine writes them. */
function proposalsIn(prompt: string): { id: number; action: string; note: string; kind: string; topic: string; text: string; gone: boolean }[] {
  const out = [];
  for (const m of prompt.matchAll(/^- P(\d+)[^\n]*?: (add|change N(\d+) to|remove N(\d+))(?: (\w+) \[([^\]]*)\] (.*?))?( \(N\d+ is gone now\))?(?: \(N\d+ changed[^\n]*\))?\. Because: /gm)) {
    out.push({ id: Number(m[1]), action: m[2]!.split(' ')[0]!, note: m[3] ?? m[4] ?? '', kind: m[5] ?? '', topic: m[6] ?? '', text: m[7] ?? '', gone: !!m[8] });
  }
  return out;
}

/** What a prompt's progress marker names: its nonce, or how it came when it has none. */
function promptKind(prompt: string, typed: boolean): string {
  return /^\[callboard (?:launch L\d+|handoff H\d+)\]/.exec(prompt)?.[0] ?? (typed ? 'typed' : 'pasted');
}

/**
 * Writes to the transcript, whose modification time is then the time on
 * Callboard's clock, as a real harness's is: a test's clock may be ahead of
 * the real one (startOffset in test/helpers.ts), and Callboard compares the two.
 */
function toTranscript(text: string): void {
  appendFileSync(transcript, text);
  const now = new Date(nowMs());
  utimesSync(transcript, now, now);
}

let steps = 0;
/** Appends a line to the transcript, unless <role>.drop names it; agy numbers its lines. */
function record(line: Record<string, unknown>): void {
  if (!drop.has('transcript')) toTranscript(`${JSON.stringify(agy ? { step_index: steps++, ...line } : line)}\n`);
}

/** A prompt submitted; reads is the text the agent works from (the briefing a first prompt names). */
async function onPrompt(prompt: string, typed: boolean, reads = prompt): Promise<void> {
  if (/^\/(exit|quit)$/.test(prompt.trim())) return onExit(prompt.trim());
  busy = true;
  mark('prompt', promptKind(prompt, typed));
  record(agy ? { source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: `<USER_REQUEST>\n${prompt}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: (now).\n</ADDITIONAL_METADATA>` } : { type: 'user', prompt });
  log.push(`${agy ? '\x1b[1m\x1b[38;5;32m>' : '❯'} ${prompt.split('\n')[0]}${prompt.includes('\n') ? ` [+${prompt.split('\n').length - 1} lines]` : ''}${agy ? '\x1b[0m' : ''}`);
  agentName ||= /(?:review-exchange|Callboard) name is ([\w.-]+)\./.exec(reads)?.[1] ?? '';
  branch ||= /Branch: (\S+) \(base/.exec(reads)?.[1] ?? '';
  taskId ||= /Callboard task (\S+) /.exec(reads)?.[1] ?? '';
  // Busy from the moment the prompt is taken in, as Claude Code shows it,
  // and before the prompt hook, which takes a while to run: until then the
  // screen would show an idle prompt that a pass could type into. Below the
  // busy line, an empty input box, as Claude Code keeps one while it works:
  // otherwise the last ❯ line on the screen is the submitted prompt echoed
  // above, which reads as a draft still in the input box when Callboard
  // looks before this turn ends (a slow turn on a loaded machine).
  draw(busyScreen());
  await hook('UserPromptSubmit', { prompt });
  const rule = rules.find((r) => !r.used && new RegExp(r.match).test(reads));
  try {
    if (rule) {
      rule.used = !rule.repeat;
      await act(rule, reads);
    } else {
      log.push('● ready');
    }
  } catch (e) {
    log.push(`! ${(e as Error).message.split('\n')[0]}`);
    mark('error', (e as Error).message.split('\n')[0] ?? '');
  }
  await new Promise((r) => setTimeout(r, 200));
  await holdingInput(async () => {
    busy = false;
    // The reply that ends agy's turn: the one with no tool call.
    if (agy) record({ source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', content: 'Done.' });
    if (!endedOnError) await hook('Stop');
    endedOnError = false;
    if (agy && survey === 'due' && existsSync(roleFile('survey'))) {
      survey = 'shown';
      mark('survey', 'shown');
    }
    draw(survey === 'shown' ? SURVEY : idleBox(true));
    mark('turn-end', rule ? rule.match : 'no rule');
  });
}

let input = '';
let inPaste = false;
/** Whether the input being collected came, at least in part, from a paste. */
let pasted = false;
process.stdin.setRawMode?.(true);
process.stdin.setEncoding('utf8');
// Ask the terminal for bracketed paste, as real harness TUIs do; tmux only
// wraps pasted text in markers when the application enabled them.
process.stdout.write('\x1b[?2004h');
let carry = '';
/** Input, read once the agent has started (below): until then it waits in the terminal, as it did while SessionStart blocked. */
function onData(chunk: string): void {
  exitIfHungUp();
  if (leaving) return;
  let s = carry + chunk;
  carry = '';
  // Keep a partial escape sequence for the next chunk.
  const esc = s.lastIndexOf('\x1b');
  if (esc >= 0 && s.length - esc < 6 && !/^\x1b\[20[01]~/.test(s.slice(esc))) {
    carry = s.slice(esc);
    s = s.slice(0, esc);
  }
  // Once a key starts the exit, the rest of the input goes unread, as Claude Code takes none after /exit.
  while (s.length && !leaving) {
    if (s.startsWith('\x1b[200~')) { inPaste = true; pasted = true; s = s.slice(6); continue; }
    if (s.startsWith('\x1b[201~')) { inPaste = false; s = s.slice(6); continue; }
    const ch = s[0]!;
    s = s.slice(1);
    if (ch === '\x03') process.exit(0);
    if (exitPrompt && !inPaste) {
      exitPrompt(ch);
      continue;
    }
    if (waitingPermission && !inPaste) {
      if (ch === '1') { const r = waitingPermission; waitingPermission = null; r(); }
      continue;
    }
    if (survey === 'shown' && !inPaste) {
      if (ch === '0' && !readFileSync(roleFile('survey'), 'utf8').includes('stays')) {
        survey = 'over';
        mark('survey-skipped', ch);
        draw(idleBox(true));
      }
      continue;
    }
    if ((ch === '\r' || ch === '\n') && !inPaste) {
      const p = input;
      const typed = !pasted;
      input = '';
      pasted = false;
      if (p.trim() && !busy) void onPrompt(p, typed);
      else if (p.trim()) log.push(`(typed while busy, ignored: ${p.slice(0, 40)})`);
      continue;
    }
    input += ch === '\r' ? '\n' : ch;
  }
}

// Temp files, as Claude Code keeps them per session (agy keeps none).
if (!agy) {
  const temp = join(tmpdir(), `fake-${process.getuid?.() ?? 0}`, process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), sessionId);
  mkdirSync(temp, { recursive: true });
  writeFileSync(join(temp, 'scratch.bin'), Buffer.alloc(64 * 1024));
}

// Never outlive the test that started it: end the whole tmux session (a
// dead pane would stay, as Callboard keeps one) when the test's directory
// is gone or the time is up.
const started = Date.now();
const maxMs = Number(process.env['FAKE_AGENT_MAX_S'] ?? '600') * 1000;
setInterval(() => {
  if (existsSync(profile) && Date.now() - started < maxMs) return;
  const pane = process.env['TMUX_PANE'];
  if (pane) spawnSync('tmux', ['kill-session', '-t', pane]);
  process.exit(0);
}, 1000).unref();

const startupError = agy && existsSync(roleFile('startup-error')) ? readFileSync(roleFile('startup-error'), 'utf8').trim() : null;
if (startupError === null && !drop.has('transcript')) {
  writeFileSync(transcript, '');
  toTranscript('');
}
if (agy) {
  const trusted = ((JSON.parse(a.values.settings ?? '{}') as { trustedWorkspaces?: string[] }).trustedWorkspaces ?? []).join(',');
  const hooked = workspaces.filter((w) => existsSync(join(w, '.agents', 'hooks.json'))).join(',');
  mark('agy-args', `${a.values['dangerously-skip-permissions'] ? 'skip-permissions' : 'checks-on'} add-dir=${(a.values['add-dir'] ?? []).join(',')} trusted=${trusted} `
    + `lane=${process.env['CALLBOARD_LANE'] ?? ''} bus=${process.env['DBUS_SESSION_BUS_ADDRESS'] ?? ''} cwd=${process.cwd()} hooks=${hooked}`);
}
if (startupError !== null) {
  log.push(`> ${initial.split('\n')[0]}`, `⚠ ${startupError}`);
  draw(idleBox());
  mark('startup-error', startupError);
  process.stdin.on('data', (s: string) => { if (s.includes('\x03')) process.exit(0); });
} else void hook('SessionStart').then(() => {
  draw(idleBox());
  mark('started', launch);
  if (briefingPath) mark('briefing-file', briefingPath);
  if (initial) void onPrompt(initial, false, briefing);
  process.stdin.on('data', onData);
  listening = true;
});
