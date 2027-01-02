// tmux runtime adapter. Each participant runs in its own tmux session, so
// harness processes survive a Callboard restart and the developer can attach
// and answer in the native TUI.
import { execFile } from 'node:child_process';
import { spawnSync } from '../spawn.ts';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { nowMs } from '../clock.ts';
import { basename, dirname } from 'node:path';
import type { DeliveryResult, LaunchCommand, Pace, RuntimeAdapter, SessionInfo, StartedSession } from './types.ts';

/**
 * The pace of Claude Code and Codex (see Pace): their screens redraw in
 * pieces, and they take an Enter that comes too soon after a paste as part
 * of it. A harness whose launch names a pace of its own (the fake harness)
 * has it stamped on its session.
 */
export const DEFAULT_PACE: Pace = { settleMs: 800, pasteMs: 400 };

/** A session option's value as a pace's milliseconds, or null when unset. */
function paceMs(v: string | undefined): number | null {
  return v && /^\d+$/.test(v) ? Number(v) : null;
}

/** The variable that names the tmux server Callboard uses; it overrides the tmux-server setting. */
export const TMUX_SERVER_ENV = 'CALLBOARD_TMUX_SERVER';
/** The setting (callboard config set tmux-server) naming the tmux server; empty for the user's default server. */
export const TMUX_SERVER_SETTING = 'tmux_server';
/** A tmux socket name, as tmux -L takes it: no path. */
export const TMUX_SERVER_NAME = /^[A-Za-z0-9_.-]+$/;

/**
 * The tmux server Callboard runs sessions on: CALLBOARD_TMUX_SERVER when it
 * is set, else the tmux-server setting, else the user's default server
 * (''). Tests set the variable, so each test environment has a server of
 * its own and nothing it does reaches the developer's sessions.
 */
export function tmuxServer(setting: string): string {
  const env = process.env[TMUX_SERVER_ENV];
  const name = env !== undefined ? env : setting;
  if (name && !TMUX_SERVER_NAME.test(name)) throw new Error(`tmux server name "${name}" is not a socket name (letters, digits, '.', '_', '-')`);
  return name;
}

/** The arguments that select a tmux server: -L <name>, or none for the default server. */
export function serverArgs(server: string): string[] {
  return server ? ['-L', server] : [];
}

/**
 * The arguments of every tmux command Callboard runs and reads: -u, so tmux
 * takes the client for UTF-8 whatever the locale. Without a UTF-8 locale,
 * and outside tmux, it writes each tab of a format as "_", and the fields
 * the formats here separate with tabs run together.
 */
export function clientArgs(server: string, args: string[]): string[] {
  return ['-u', ...serverArgs(server), ...args];
}

function sleepMs(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** agy's question with its numbered options below it, as agy draws a dialog: the words alone, quoted in a reply, are not one. */
const agyQuestion = (q: string) => new RegExp(`^[ \\t]*${q}[ \\t]*\\n(?:[^\\n]*\\n){0,2}?[ \\t]*(?:[❯›>][ \\t]*)?1\\.[ \\t]`, 'm');

// Markers observed in Claude Code 2.1.332 and Codex 0.164.0 (see
// docs/adapter-evaluation.md), and agy 1.5.25 (its questions, each a line of
// its own above its options). A screen with any of these is not idle.
/** The interrupt hint, looked for from the input box down (belowTranscript): Claude Code 2.1.358 shows it in the line below its box. */
const HINT = /esc to interrupt/i;
/**
 * A working line, looked for on the whole screen, since Codex and agy draw
 * theirs above the input box, with queued messages or a tip between. It
 * starts at column 0, where a transcript has only markers: what a reply or a
 * prompt quotes is indented (Claude Code 2.1.358, Codex 0.179.0, agy 1.6.4).
 * A reply whose first line has the hint in parentheses looks the same, and
 * counts as working.
 */
const WORKING_LINE = [
  /^[^\s❯›>]\s[^\n]*\([^()\n]*esc to interrupt/im, // "• Working (2s • esc to interrupt) · …", "✻ Working… (esc to interrupt)"
  /^[\u2800-\u28ff]\s+[^\s\u2800-\u28ff]/m, // agy's braille spinner and phase: "⣾ Generating...", "⣟ Running command... 2s"
];
/**
 * What a narrow window leaves of either: cut anywhere, down to "· …" in
 * Claude Code's mode line and "• Working (…" in Codex. Claude Code 2.1.358
 * cuts it at 40 columns, Codex 0.179.0 under 33.
 */
const CUT_HINT = /(?:^|·)[ \t]*(?:e|es|esc|esc [a-z ]*)?…[ \t]*$/im;
const CUT_WORKING_LINE = /^[•◦]\s[^\n(]*\((?:\d[^()\n]*)?…[ \t]*$/m;
/**
 * A window under this many columns may show no trace of a working line:
 * Claude Code drops the hint whole at 22, and Codex's longest line,
 * "◦ Reconnecting... waiting for network (…", is cut before its parenthesis
 * under 40.
 */
export const MIN_COLS = 40;
const DIALOG = [
  agyQuestion('Run this command\\?'),
  agyQuestion('Do you trust the contents of this project\\?'),
  /^\s*[❯›>]\s*\d+\.\s/m, // numbered selection menu, the cursor on any option: permission, trust, theme, update, question
  /Do you want to proceed\?/,
  /Would you like to run the following command\?/,
  /Trust this folder\?/,
  /Do you trust the files in this folder\?/,
  /Press enter to confirm or esc to cancel/,
  /Esc to cancel/,
];

// eslint-disable-next-line no-control-regex
const SGR = /\x1b\[[0-9;:]*m/g;

export function stripSgr(s: string): string {
  return s.replace(SGR, '');
}

/** A horizontal rule, as the harnesses draw one above and below their input box. */
const RULE = /^\s*─{3,}\s*$/;

/**
 * The line of the harness's input box, or -1 when none is visible: the last
 * line that starts with ❯ (Claude Code) or › (Codex), or with > right below
 * a rule (agy, whose submitted prompts above start with > too, and whose
 * replies may quote with one); earlier such lines are submitted messages.
 * lines are plain text, without colours.
 */
function inputBoxLine(lines: string[]): number {
  return lines.findLastIndex((l, i) => /^\s*[❯›]/.test(l) || (/^\s*>/.test(l) && i > 0 && RULE.test(lines[i - 1]!)));
}

/** The line of the rule that closes the input box at line at, or -1 when the box is not drawn between two rules. A rule in a draft is indented. */
function boxEnd(lines: string[], at: number): number {
  return at > 0 && RULE.test(lines[at - 1]!) ? lines.findIndex((l, i) => i > at && /^─{3,}\s*$/.test(l)) : -1;
}

/**
 * The part of the screen where a dialog can be, and Claude Code's interrupt
 * hint: from the input box down. What is above it is the transcript, which
 * may quote the hint, and any dialog's words or menu; a dialog takes the
 * input box's place, so then the last marked line is a prompt sent earlier,
 * above the dialog, or an option of its menu.
 * An input box starts its line. Between two rules, as the harnesses draw it
 * now, what it holds is a draft, whatever it says. Without them, a numbered
 * line may be a menu's option, so the whole screen counts. It counts too
 * when the last marked line is indented, as is the box Codex 0.179.0 draws
 * for notes under a question's options.
 */
function belowTranscript(screen: string): string {
  const lines = screen.split('\n');
  const at = inputBoxLine(lines);
  if (at < 0 || !/^[❯›>]/.test(lines[at]!)) return screen;
  const end = boxEnd(lines, at);
  if (end >= 0) return lines.slice(end).join('\n');
  return /^.\s*\d+\.\s/.test(lines[at]!) ? screen : lines.slice(at).join('\n');
}

/**
 * Text in the harness's input box (inputBoxLine), or null when no input box
 * is visible: its first line that is not blank, read up to the box's closing
 * rule when it has one. Dim text is a placeholder, not a draft
 * (observed in Codex 0.164.0), and so are agy's grey mode hint ("Auto mode:
 * … (shift+tab to cycle)", colour 246, observed in agy 1.5.25) and Claude
 * Code's prompt suggestion (SUGGESTION).
 */
export function composerDraft(raw: string): string | null {
  const lines = raw.split('\n');
  const plain = lines.map(stripSgr);
  const at = inputBoxLine(plain);
  if (at < 0) return null;
  return boxLines(lines.slice(at, Math.max(boxEnd(plain, at), at + 1))).find((l) => l !== '') ?? '';
}

/**
 * All the text in the harness's input box, its lines joined with newlines
 * and blank ones at its end dropped; or null when it cannot be read whole:
 * no input box is visible, or it is not drawn between two rules.
 */
export function inputBoxText(raw: string): string | null {
  const lines = raw.split('\n');
  const plain = lines.map(stripSgr);
  const at = inputBoxLine(plain);
  const end = at < 0 ? -1 : boxEnd(plain, at);
  return end < 0 ? null : boxLines(lines.slice(at, end)).join('\n').trimEnd();
}

/**
 * An input box that holds only Claude Code's prompt suggestion, where Claude
 * Code draws its own cursor: the first letter in reverse video and not dim,
 * then the rest dim to the end of the box, on one line whatever its length
 * (2.1.358, on a fresh profile). Text typed there with the cursor on its first
 * letter is not dim after it, so anything else counts as typed.
 */
// eslint-disable-next-line no-control-regex
const SUGGESTION = /^(?:\x1b\[[0-9;]*m)*❯[ \u00a0]\x1b\[7m\S\x1b\[0;2m[^\x1b\n]+(?:\x1b\[[0-9;]*m|\s)*$/u;

/** The text of an input box's lines, each trimmed: without its marker, the dim placeholder, Claude Code's suggestion, and agy's grey hint. */
function boxLines(lines: string[]): string[] {
  if (SUGGESTION.test(lines.join('\n'))) return [''];
  // Drop dim spans (SGR 2 ... reset) and agy's grey hint, then the marker, then remaining codes.
  const undimmed = lines.join('\n').replace(/\x1b\[(?:[0-9;]*;)?2m[\s\S]*?(?=\x1b\[(?:0|22)?m|$)/g, '')
    .replace(/\x1b\[38;5;246m[\s\S]*?(?=\x1b\[(?:0|39)?m|$)/g, '');
  return stripSgr(undimmed).replace(/^\s*[❯›>]/, '').split('\n').map((l) => l.replace(/[\s\u00a0]+/g, ' ').trim());
}

/**
 * Whether the screen ends with agy's survey exactly as 1.6.4 draws it after a
 * turn, in place of its input box:
 *
 *   How's the CLI experience so far? Help us improve:
 *   [1] Good  [2] Fine  [3] Bad  [0] Skip
 *
 * with at most its one footer line below. An input box below, or either line
 * indented as a reply quotes it, is a transcript about the survey.
 */
export function agySurvey(screen: string): boolean {
  const lines = screen.split('\n').map((l) => l.trimEnd()).filter((l) => l !== '');
  if (/^\? for shortcuts/.test(lines.at(-1) ?? '')) lines.pop();
  return /^ ?\[1\] Good {2}\[2\] Fine {2}\[3\] Bad {2}\[0\] Skip$/.test(lines.at(-1) ?? '')
    && /^ ?How's the CLI experience so far\? Help us improve:$/.test(lines.at(-2) ?? '');
}

/**
 * What agy's recovery menu says when its account's quota is spent, which takes
 * the place of its input box and which no hook reports; or null when the
 * screen shows none. Its title at the left edge, the option that names the
 * reset below it, and no input box after them: a transcript that quotes the
 * menu has an input box below, or indents it.
 */
export function agyQuotaLimit(screen: string): string | null {
  const lines = screen.split('\n').map((l) => l.trimEnd()).filter((l) => l !== '');
  const at = lines.findLastIndex((l) => /^ ?Quota limit reached\b/.test(l));
  if (at < 0) return null;
  const below = lines.slice(at + 1);
  if (below.length > 12 || below.some((l) => /^ ?>$/.test(l))) return null;
  const resets = below.map((l) => /^[ >]*(?:\d+\. )?Wait until quota resets (.+)$/.exec(l)?.[1]).find((x) => x);
  return resets ? `Quota limit reached. Your quota resets ${resets}` : null;
}

/** The key that skips agy's survey, as its last option says: it rates nothing. */
export const AGY_SURVEY_KEY = '0';

/**
 * The most bytes one tmux command may take: each argument and its NUL,
 * summed. The client sends a command to the server in one message of at
 * most 16,384 bytes (MAX_IMSGSIZE), and the message header and argument
 * count take 20 of them. Measured on tmux 3.6: respawn-pane with one 16,332
 * byte argument is sent, with 16,333 it fails with "failed to send command".
 */
export const TMUX_COMMAND_MAX = 16_384 - 20;

/** The bytes a tmux command takes in the message the client sends: each argument and its NUL. */
export function commandBytes(args: string[]): number {
  return args.reduce((n, a) => n + Buffer.byteLength(a) + 1, 0);
}

/** The argv a session runs: env, its unsets and settings, then the harness command. */
function sessionArgv(cmd: LaunchCommand): string[] {
  return [
    'env',
    ...cmd.unset.flatMap((k) => ['-u', k]),
    ...Object.entries(cmd.env).map(([k, v]) => `${k}=${v}`),
    ...cmd.argv,
  ];
}

/** The tmux command that starts the harness in a session's pane. */
export function respawnArgs(ref: string, cmd: LaunchCommand): string[] {
  return ['respawn-pane', '-k', '-t', `=${ref}:`, '-c', cmd.cwd, '--', ...sessionArgv(cmd)];
}

/** The width Callboard starts a session's tmux window at; attaching a terminal may change it. */
export const SESSION_COLS = 200;

/**
 * The adapter for the tmux server in force at each call, given a function
 * that reads the setting now. The watcher and the console run for hours,
 * and `config set tmux-server` may change the setting while no session
 * runs; a process that kept the adapter it started with would look for new
 * sessions on the old server. The adapter is rebuilt only when the server
 * changes. started gives the sessions that have not ended, which it looks
 * for where they were started before it says that one has gone.
 */
export function adapterNow(setting: () => string, started: () => StartedSession[]): () => TmuxAdapter {
  let current: TmuxAdapter | null = null;
  return () => {
    const server = tmuxServer(setting());
    if (current?.server !== server) current = new TmuxAdapter(server, limitMs(), started);
    return current;
  };
}

/** How long Callboard waits for tmux to run one command before it says tmux does not answer. A healthy tmux takes milliseconds. */
export const TMUX_TIMEOUT_MS = 10_000;
/** The variable that sets another limit, in milliseconds, for a test. */
export const TMUX_TIMEOUT_ENV = 'CALLBOARD_TMUX_TIMEOUT_MS';
/** How long after a timeout the adapter's calls fail at once instead of asking again. */
export const TMUX_PAUSE_MS = 10_000;

/**
 * tmux did not answer in time: a server that is stuck, not a session that
 * is gone. The command may still have reached the server, which then runs
 * it once it goes on, so what it asked for may yet happen.
 */
export class TmuxTimeout extends Error {}

/**
 * tmux failed at once, and nothing shows that its server has exited: its
 * socket file may be gone or closed to Callboard while the server and its
 * sessions run on, or a new server took the path. It says as little of a
 * session as a timeout does, and callers treat it as one.
 */
export class TmuxUnreachable extends TmuxTimeout {}

/** What a look at the wrong server says: where the right one is, and the TMUX_TMPDIR that leads there when only the directory differs. */
function misplaced(socket: string, server: string): TmuxUnreachable {
  const sockets = dirname(socket);
  const dir = basename(socket) === (server || 'default') && basename(sockets) === `tmux-${process.getuid?.() ?? 0}` ? dirname(sockets) : null;
  return new TmuxUnreachable(`sessions Callboard started run on the tmux server at ${socket}, and this process looks for them at another place${dir ? `: it needs TMUX_TMPDIR=${dir}` : ''}`);
}

/** The place misplaced's words name, and the TMUX_TMPDIR they give; null for any other silence. */
export function misplacedAt(said: string): { socket: string; dir: string | null } | null {
  const m = /^sessions Callboard started run on the tmux server at (.+), and this process looks for them at another place(?:: it needs TMUX_TMPDIR=(.+))?$/.exec(said);
  return m && { socket: m[1]!, dir: m[2] ?? null };
}

/** Why a session is not idle: text in its input box, whatever it says; and a screen that did not hold still. */
export const UNSENT = 'input box holds unsent text';
export const CHANGING = 'screen still changing';
/** Why a session may not be idle: its window has no room for the line that would say it is at work. */
export const TOO_NARROW = 'its window is too narrow to show whether it is busy; widen the terminal attached to it, or detach it';

/** The words for a tmux that does not answer, in what Callboard says a prompt or a close waits for. */
export const NOT_ANSWERING = 'tmux is not answering';

/**
 * What ask reads from tmux, or otherwise when tmux does not answer: for a
 * view, or a step that takes no answer for no news. Never for a caller that
 * would read otherwise as a session that has gone.
 */
export function unlessStuck<T, U>(ask: () => T, otherwise: U): T | U {
  try {
    return ask();
  } catch (e) {
    if (e instanceof TmuxTimeout) return otherwise;
    throw e;
  }
}

function limitMs(): number {
  const v = process.env[TMUX_TIMEOUT_ENV];
  return v && /^[1-9]\d*$/.test(v) ? Number(v) : TMUX_TIMEOUT_MS;
}

/**
 * How a client that runs out of time is ended. tmux's client catches
 * SIGTERM, Node's default, and exits 0 having printed nothing, which reads
 * as an answer.
 */
const KILL = 'SIGKILL';

/** The server that answers: its socket's path and its process ID, which tmux gives for a target that matches no session too. */
const SERVER_FORMAT = '#{socket_path}\t#{pid}';
const INSPECT_FORMAT = `${SERVER_FORMAT}\t#{session_created}\t#{@callboard_launch}\t#{pane_dead}\t#{pane_dead_status}\t#{pane_width}\t#{@callboard_settle_ms}\t#{@callboard_paste_ms}`;

interface InspectHead {
  created: string;
  place: string | undefined;
  launch: string | undefined;
  dead: string | undefined;
  status: string | undefined;
  width: string | undefined;
  settle: number | null;
  paste: number | null;
}

/** display-message's answer for INSPECT_FORMAT, or null when its server has no such session; throws TmuxUnreachable when that server does not speak for the path. */
function inspectHead(out: string): InspectHead | null {
  const [path, pid, created, launch, dead, status, width, settleMs, pasteMs] = out.replace(/\n$/, '').split('\t');
  // tmux 3.6 answers a target that matches no session, while its server runs, with empty fields and status 0:
  // a session has a creation time, so without one there is no session.
  if (!created) {
    if (anotherServer(path, pid)) throw new TmuxUnreachable(ANOTHER_SERVER);
    return null;
  }
  return { created, place: path, launch, dead, status, width, settle: paceMs(settleMs), paste: paceMs(pasteMs) };
}

/** The screen's capture: -e keeps colours, which tell a dim placeholder from typed text; a dead pane's last output may already be in history, so it is included. */
function captureArgs(ref: string, dead: string | undefined): string[] {
  return ['capture-pane', '-p', '-e', ...(dead === '1' ? ['-S', '-200'] : []), '-t', `=${ref}:`];
}

function sessionInfo(head: InspectHead, raw: string): SessionInfo {
  const { created, place, launch, dead, status, width, settle, paste } = head;
  return {
    tag: created,
    launchId: launch ? Number(launch) : null,
    alive: dead !== '1',
    exitStatus: dead === '1' && status ? Number(status) : null,
    screen: stripSgr(raw),
    rawScreen: raw,
    ...(place ? { place } : {}),
    ...(width && Number(width) > 0 ? { width: Number(width) } : {}),
    ...(settle !== null && paste !== null ? { pace: { settleMs: settle, pasteMs: paste } } : {}),
  };
}

/** /proc/net/unix, or the file CALLBOARD_PROC_NET_UNIX names in tests; null when it cannot be read. */
function unixSockets(): string | null {
  try {
    return readFileSync(process.env['CALLBOARD_PROC_NET_UNIX'] || '/proc/net/unix', 'utf8');
  } catch {
    return null;
  }
}

/**
 * Whether a process still listens on the Unix socket bound at path, as
 * /proc/net/unix lists it: under the path
 * it was bound to, even once that file is moved or removed. True when the
 * list cannot be read, so nothing is taken for gone without it.
 */
export function socketListening(path: string): boolean {
  const text = unixSockets();
  if (text === null) return true;
  return text.split('\n').some((line) => line.trimEnd().endsWith(` ${path}`));
}

/** The words for a path where a server answers and another may still run (anotherServer). */
const ANOTHER_SERVER = 'tmux answers, but an earlier server that it replaced at the same socket path may still run, with its sessions';

/** The targets of a process's open files that are sockets, as "socket:[<inode>]"; none when they cannot be read. */
function socketsOf(pid: string): string[] {
  try {
    return readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
      try {
        const to = readlinkSync(`/proc/${pid}/fd/${fd}`);
        return to.startsWith('socket:') ? [to] : [];
      } catch {
        return []; // closed meanwhile
      }
    });
  } catch {
    return [];
  }
}

function mountNamespace(pid: string): string | null {
  try {
    return readlinkSync(`/proc/${pid}/ns/mnt`);
  } catch {
    return null;
  }
}

/**
 * Whether a server other than the one that answers (pid) still listens on
 * its socket path: one whose socket file was removed, so a new server could
 * take the path. The new one truthfully has none of the old one's sessions.
 * A listener in another mount namespace is no such server: a lane has a
 * /tmp of its own, and /proc/net/unix names its sockets alike. One nobody
 * can be found to hold counts as such a server.
 */
function anotherServer(path: string | undefined, pid: string | undefined): boolean {
  if (!path || !pid) return false; // a tmux too old to say
  const text = unixSockets();
  if (text === null) return false; // no such list here: the server's answer is all there is
  // Num RefCount Protocol Flags Type St Inode Path; the flag marks a socket that listens, not one of its connections.
  const listening = new Set(text.split('\n').filter((l) => l.endsWith(` ${path}`)).map((l) => l.trim().split(/\s+/))
    .filter((f) => f[3] === '00010000').map((f) => `socket:[${f[6]}]`));
  if (listening.size < 2) return false;
  const here = mountNamespace(pid);
  for (const other of readdirSync('/proc')) {
    if (!/^\d+$/.test(other)) continue;
    const ns = other === pid ? null : mountNamespace(other);
    // A namespace that cannot be read explains nothing away.
    if (other === pid || (ns !== null && here !== null && ns !== here)) for (const s of socketsOf(other)) listening.delete(s);
  }
  return listening.size > 0;
}

/**
 * Whether a tmux command that failed says there is no such session: the
 * server answered so, or it has exited, which only a path no process
 * listens on proves. A server whose socket file was moved or removed still
 * runs, with its sessions, and tmux then fails with the same words.
 */
function saysAbsent(stderr: string): boolean {
  if (/can't find (?:session|window|pane)/.test(stderr)) return true;
  // tmux 3.6 says "error connecting to <socket> (No such file or directory)", or "no server running on <socket>" for a socket no server holds.
  const m = /(?:no server running on (.+)|error connecting to (.+) \((?:No such file or directory|Connection refused)\))$/m.exec(stderr);
  return !!m && !socketListening((m[1] ?? m[2])!);
}

/** The command that lists the sessions of the server at a socket path. */
const placeArgs = (place: string): string[] => ['-u', '-S', place, 'list-sessions', '-F', `${SERVER_FORMAT}\t#{session_name}`];

/** Why what the server at a place answered (placeArgs) leaves one of refs perhaps running there, or null when none is. */
function elsewhere(server: string, place: string, refs: ReadonlySet<string>, ok: boolean, said: string): TmuxUnreachable | null {
  if (!ok) return saysAbsent(said.trimEnd()) ? null : unreachable(said);
  const lines = said.split('\n').filter(Boolean).map((l) => l.split('\t'));
  if (lines.some(([, , name]) => refs.has(name!))) return misplaced(place, server);
  const [at, pid] = lines[0] ?? [];
  return anotherServer(at, pid) ? new TmuxUnreachable(ANOTHER_SERVER) : null;
}

/** What a command that failed says, on one line. */
const unreachable = (said: string) => new TmuxUnreachable(`tmux could not be reached, though its server may still run (${said.trim().split('\n')[0]})`);

export class TmuxAdapter implements RuntimeAdapter {
  readonly name = 'tmux';
  /** The tmux server (-L name) this adapter runs sessions on; '' for the user's default server. */
  readonly server: string;

  private readonly timeoutMs: number;
  /** Until when, on Callboard's clock, calls fail at once: set by a timeout. */
  private pausedUntil = 0;
  /** How many calls had no answer to go by (TmuxTimeout, TmuxUnreachable), so a pass can tell whether one did since it began. */
  timeouts = 0;
  /** What the last of those said, in tmux's own words where it gave any. */
  lastSilence = '';

  /** The sessions Callboard started that have not ended, as far as it knows, each with the socket of its server. */
  private readonly started: () => StartedSession[];

  constructor(server = '', timeoutMs = limitMs(), started: () => StartedSession[] = () => []) {
    this.server = server;
    this.timeoutMs = timeoutMs;
    this.started = started;
  }

  /** Runs a tmux command and returns its output; throws what tmux said when it fails, and TmuxTimeout when it does not answer. */
  private tmux(args: string[], input?: string): string {
    const r = this.spawn(clientArgs(this.server, args), input);
    if (r.status !== 0) throw new Error(`tmux ${args[0]}: ${String(r.stderr ?? '').trim() || r.error?.message.split('\n')[0] || `exited with ${r.status ?? r.signal}`}`);
    return String(r.stdout);
  }

  /**
   * Runs a tmux command, whatever its exit status. Throws TmuxTimeout when
   * tmux does not answer within the limit, and at once for a while after
   * that: a pass that asks about thirty sessions waits for one timeout, not
   * thirty, and sends a stuck server no more commands to run later.
   */
  private spawn(command: string[], input?: string): ReturnType<typeof spawnSync> {
    if (nowMs() < this.pausedUntil) throw this.timedOut();
    const r = this.client(command, input);
    // The error, not the status: see KILL.
    if ((r.error as NodeJS.ErrnoException | undefined)?.code !== 'ETIMEDOUT') return r;
    this.pausedUntil = nowMs() + TMUX_PAUSE_MS;
    throw this.counted(this.timedOut());
  }

  /** Runs the tmux program. The simulator answers in its place (test/sim/tmuxserver.ts), below everything this adapter does. */
  protected client(command: string[], input?: string): ReturnType<typeof spawnSync> {
    return spawnSync('tmux', command, { encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], timeout: this.timeoutMs, killSignal: KILL });
  }

  /** A wait for a session's screen, in real time; the simulator's is on its own clock. */
  protected wait(ms: number): void {
    sleepMs(ms);
  }

  /** Counts a call that had no answer to go by, and keeps what it said. */
  private counted<E extends TmuxTimeout>(e: E): E {
    this.timeouts++;
    this.lastSilence = e.message;
    return e;
  }

  /**
   * Throws TmuxUnreachable when a session that is not on the server this
   * process asks runs on the one it was started on: that one's socket is at
   * another path, as for a watcher started with another TMUX_TMPDIR, or
   * another tmux-server name. Asked only about sessions not found here, so a
   * pass that finds them all asks nothing more.
   */
  private soughtWhereStarted(gone: (ref: string) => boolean): void {
    for (const [place, refs] of this.placesOf(gone)) {
      const r = this.spawn(placeArgs(place));
      const why = elsewhere(this.server, place, refs, r.status === 0, String((r.status === 0 ? r.stdout : r.stderr) ?? ''));
      if (why) throw this.counted(why);
    }
  }

  /** The sessions not found here, by the place each was started at. */
  private placesOf(gone: (ref: string) => boolean): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const s of this.started()) if (gone(s.ref)) out.set(s.place, (out.get(s.place) ?? new Set()).add(s.ref));
    return out;
  }

  /** A session tmux has no such of here, once it is not where it was started either: null, or it throws. */
  private absentEverywhere(ref: string): null {
    this.soughtWhereStarted((r) => r === ref);
    return null;
  }

  /** Runs a look at one session: null when tmux says there is none, and TmuxUnreachable, counted, when a failure does not tell. */
  private look<T>(ask: () => T): T | null {
    try {
      return ask();
    } catch (e) {
      return this.noSession(e);
    }
  }

  /** What a failed look says: null for no session, or it throws. */
  private noSession(e: unknown): null {
    if (e instanceof TmuxUnreachable) throw this.counted(e);
    if (e instanceof TmuxTimeout) throw e;
    const said = (e as Error).message;
    if (saysAbsent(said)) return null;
    throw this.counted(unreachable(said));
  }

  private timedOut(ms = this.timeoutMs): TmuxTimeout {
    return new TmuxTimeout(`tmux did not answer within ${ms / 1000}s`);
  }

  /**
   * Why tmux would refuse to start this command, or null when it fits. A
   * launch checks before it starts anything, so the developer reads what is
   * too long instead of tmux's "command too long".
   */
  commandProblem(ref: string, cmd: LaunchCommand): string | null {
    const args = respawnArgs(ref, cmd);
    const bytes = commandBytes(args);
    if (bytes <= TMUX_COMMAND_MAX) return null;
    const longest = sessionArgv(cmd)
      .map((a) => ({ a, n: Buffer.byteLength(a) }))
      .sort((x, y) => y.n - x.n)
      .slice(0, 3)
      .map(({ a, n }) => `${a.length > 40 ? `${a.slice(0, 40)}…` : a} (${n} bytes)`);
    return `the launch command is ${bytes} bytes, and tmux takes at most ${TMUX_COMMAND_MAX}; its longest parts: ${longest.join('; ')}`;
  }

  launch(ref: string, launchId: number, cmd: LaunchCommand): string {
    // Create the session with a placeholder, keep dead panes so a failed
    // harness leaves its exit status and output, stamp the launch ID, then
    // start the harness.
    // If anything after creation fails, remove the half-made session. Not
    // when tmux does not answer: the session may be coming up, and the
    // caller finds out once tmux answers.
    const cleanup = () => this.kill(ref);
    try {
      this.create(ref, launchId, cmd);
    } catch (e) {
      if (!(e instanceof TmuxTimeout) && !/duplicate session/.test((e as Error).message)) cleanup();
      throw e;
    }
    const info = this.inspect(ref);
    if (!info) throw new Error(`tmux session ${ref} vanished right after launch`);
    return info.tag;
  }

  private create(ref: string, launchId: number, cmd: LaunchCommand): void {
    this.tmux([
      'new-session', '-d', '-s', ref, '-x', String(SESSION_COLS), '-y', '50', '-c', cmd.cwd, 'sleep', '86400',
      // The session was just created under this exact name, so a bare target is safe here.
      ';', 'set-option', '-t', ref, 'remain-on-exit', 'on',
      ';', 'set-option', '-t', ref, '@callboard_launch', String(launchId),
      ...(cmd.pace ? [';', 'set-option', '-t', ref, '@callboard_settle_ms', String(cmd.pace.settleMs), ';', 'set-option', '-t', ref, '@callboard_paste_ms', String(cmd.pace.pasteMs)] : []),
    ]);
    this.tmux(respawnArgs(ref, cmd));
  }

  /**
   * The session's identity and whether its harness is alive, without its
   * screen: what inspect returns, less the capture, for a caller that reads
   * no screen (one tmux call instead of two). As with inspect, null says
   * there is no such session, and no answer to go by throws.
   */
  status(ref: string): Omit<SessionInfo, 'screen' | 'rawScreen' | 'width'> | null {
    const head = this.look(() => inspectHead(this.tmux(['display-message', '-p', '-t', `=${ref}:`, INSPECT_FORMAT])));
    if (!head) return this.absentEverywhere(ref);
    const { screen: _screen, rawScreen: _raw, width: _width, ...rest } = sessionInfo(head, '');
    return rest;
  }

  /**
   * The session as tmux describes it now, or null when tmux says there is
   * none, or has exited. Throws TmuxTimeout when tmux does not answer, and
   * TmuxUnreachable when it fails in a way that does not tell.
   */
  inspect(ref: string): SessionInfo | null {
    const head = this.look(() => inspectHead(this.tmux(['display-message', '-p', '-t', `=${ref}:`, INSPECT_FORMAT])));
    if (!head) return this.absentEverywhere(ref);
    let raw = '';
    try {
      raw = this.tmux(captureArgs(ref, head.dead));
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e;
      raw = '';
    }
    return sessionInfo(head, raw);
  }

  /**
   * inspect, without blocking the event loop: for the console, which serves
   * every page from one loop. A tmux that does not answer within timeoutMs
   * is an error, never a session that is not there.
   */
  async inspectAsync(ref: string, timeoutMs = this.timeoutMs): Promise<SessionInfo | null> {
    const run = (args: string[], command = clientArgs(this.server, args)) => new Promise<string>((ok, fail) => {
      execFile('tmux', command, { encoding: 'utf8', timeout: timeoutMs, killSignal: KILL, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        if (!err) return ok(stdout);
        if ((err as { killed?: boolean }).killed) return fail(this.timedOut(timeoutMs));
        fail(new Error(`tmux ${args[0]}: ${String(stderr).trim() || err.message.split('\n')[0]}`));
      });
    });
    let head: InspectHead | null;
    try {
      head = inspectHead(await run(['display-message', '-p', '-t', `=${ref}:`, INSPECT_FORMAT]));
    } catch (e) {
      head = this.noSession(e);
    }
    if (!head) {
      for (const [place, refs] of this.placesOf((r) => r === ref)) {
        const why = await run(['list-sessions'], placeArgs(place)).then((said) => elsewhere(this.server, place, refs, true, said), (e: unknown) => {
          if (e instanceof TmuxTimeout) throw e;
          return elsewhere(this.server, place, refs, false, (e as Error).message);
        });
        if (why) throw this.counted(why);
      }
      return null;
    }
    let raw = '';
    try {
      raw = await run(captureArgs(ref, head.dead));
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e;
      raw = '';
    }
    return sessionInfo(head, raw);
  }

  screenLooksIdle(info: SessionInfo): { idle: boolean; why: string } {
    if (!info.alive) return { idle: false, why: 'session exited' };
    const part = belowTranscript(info.screen);
    if (HINT.test(part) || WORKING_LINE.some((re) => re.test(info.screen))) return { idle: false, why: 'harness shows it is working' };
    for (const re of DIALOG) if (re.test(part)) return { idle: false, why: 'harness shows a dialog or permission prompt' };
    // Before the draft: beside one, a cut line is still a sign of work.
    if (CUT_HINT.test(part) || CUT_WORKING_LINE.test(info.screen) || (info.width !== undefined && info.width < MIN_COLS)) return { idle: false, why: TOO_NARROW };
    const draft = composerDraft(info.rawScreen);
    if (draft === null && agySurvey(info.screen)) return { idle: false, why: "agy's survey covers its input box" };
    if (draft === null) return { idle: false, why: 'no input prompt visible' };
    // Not what it says: the reason is stored (a held handoff, the event log), and a draft is the developer's until they submit it.
    if (draft) return { idle: false, why: UNSENT };
    return { idle: true, why: 'empty input prompt with no dialog' };
  }

  /** Screen must be unchanged across a short interval as well as idle. */
  settledIdle(ref: string): { idle: boolean; why: string; info: SessionInfo | null } {
    const a = this.inspect(ref);
    if (!a) return { idle: false, why: 'session not found', info: null };
    const first = this.screenLooksIdle(a);
    if (!first.idle) return { ...first, info: a };
    this.wait((a.pace ?? DEFAULT_PACE).settleMs);
    const b = this.inspect(ref);
    if (!b || b.tag !== a.tag) return { idle: false, why: 'session changed', info: b };
    if (b.screen !== a.screen) return { idle: false, why: CHANGING, info: b };
    return { ...this.screenLooksIdle(b), info: b };
  }

  /**
   * Types a prompt and submits it. When tmux stops answering once the paste
   * was asked for, the text may be in the input box, submitted, or still on
   * its way: the result is unsure, and nothing more is sent. So it is when
   * the paste went well and the Enter did not reach the session: its socket
   * was removed, or another server took the path, between the two.
   */
  deliver(ref: string, text: string): DeliveryResult {
    let pasted = false;
    let landed = false;
    const buf = `callboard-${process.pid}-${randomBytes(4).toString('hex')}`;
    try {
      this.tmux(['load-buffer', '-b', buf, '-'], text);
      pasted = true;
      // -p: bracketed paste, so newlines do not submit early.
      this.tmux(['paste-buffer', '-p', '-d', '-b', buf, '-t', `=${ref}:`]);
      landed = true;
      this.wait(this.pasteMs(ref));
      this.tmux(['send-keys', '-t', `=${ref}:`, 'Enter']);
      return { accepted: true, detail: 'pasted and submitted' };
    } catch (e) {
      if (e instanceof TmuxTimeout) return { accepted: false, detail: e.message, ...(pasted ? { unsure: true } : {}) };
      // Only a session that has gone takes the text with it.
      if (landed && !this.absent(ref)) return { accepted: false, detail: (e as Error).message.split('\n')[0]!, unsure: true };
      try {
        this.spawn(clientArgs(this.server, ['delete-buffer', '-b', buf]));
      } catch { /* the buffer stays; what the paste's failure said still holds */ }
      return { accepted: false, detail: (e as Error).message.split('\n')[0] ?? 'tmux error' };
    }
  }

  /** How long to let a paste into this session land before its Enter: its own pace, or the default. */
  private pasteMs(ref: string): number {
    try {
      return paceMs(this.tmux(['display-message', '-p', '-t', `=${ref}:`, '#{@callboard_paste_ms}']).trim()) ?? DEFAULT_PACE.pasteMs;
    } catch {
      return DEFAULT_PACE.pasteMs;
    }
  }

  /** Types keys as keystrokes: no bracketed paste and no Enter, as a person picks a menu option. */
  press(ref: string, keys: string): DeliveryResult {
    try {
      this.tmux(['send-keys', '-t', `=${ref}:`, '-l', keys]);
      return { accepted: true, detail: 'typed' };
    } catch (e) {
      return { accepted: false, detail: (e as Error).message.split('\n')[0] ?? 'tmux error', ...(e instanceof TmuxTimeout ? { unsure: true } : {}) };
    }
  }

  attachCommand(ref: string): string {
    return `tmux ${this.server ? `-L ${this.server} ` : ''}attach -t '=${ref}'`;
  }

  /** Shell command that prints the session's screen and recent history, without attaching to it or typing anything. */
  readCommand(ref: string): string {
    return `tmux ${this.server ? `-L ${this.server} ` : ''}capture-pane -p -J -S -80 -t '=${ref}:'`;
  }

  /** Ends a session, if there is one. Throws TmuxTimeout when tmux does not answer, or cannot be reached: the session may still run, or end later. */
  kill(ref: string): void {
    const r = this.spawn(clientArgs(this.server, ['kill-session', '-t', `=${ref}`]));
    if (r.status === 0 || this.status(ref) === null) return;
    throw this.counted(unreachable(String(r.stderr ?? '')));
  }

  /** Whether tmux confirms there is no session named ref, as status does; false, not an error, when it could not be asked. */
  absent(ref: string): boolean {
    return unlessStuck(() => this.status(ref) === null, false);
  }

  /**
   * Every tmux session on the server: the process ID of its first pane, and
   * its working directory. Empty when no server runs. Throws TmuxTimeout
   * when tmux does not answer, and TmuxUnreachable when it cannot be
   * reached or an earlier server may still run at its path: a pass, and a
   * launch, which would start a new server, ask this first.
   */
  sessions(): Map<string, { pid: number | null; path: string }> {
    const out = new Map<string, { pid: number | null; path: string }>();
    const lines = this.look(() => this.tmux(['list-panes', '-a', '-F', `${SERVER_FORMAT}\t#{session_name}\t#{pane_pid}\t#{session_path}`]).split('\n')) ?? [];
    const [at, server] = (lines[0] ?? '').split('\t');
    if (anotherServer(at, server)) throw this.counted(new TmuxUnreachable(ANOTHER_SERVER));
    for (const line of lines) {
      const [, , name, pid, path] = line.split('\t');
      if (name && !out.has(name)) out.set(name, { pid: pid ? Number(pid) : null, path: path ?? '' });
    }
    this.soughtWhereStarted((ref) => !out.has(ref));
    return out;
  }
}
