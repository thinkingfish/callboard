// Work a session runs in the background: a command its harness started that
// is still running after the turn ended, such as `npm run check` waiting for
// a test slot. Seen in the session's process tree, the same tree callboard
// resources measures for memory; the harness's screen is never the signal.
//
// The pane's process is the harness (tmux runs it in place of a shell), or in
// a lane the shell and bwrap around it, which are not its work (harnessIn);
// each command an agent runs is a direct child of it. A child is a command
// when it is a shell running a script (`<shell> -c <script>`: Claude Code
// 2.1.332 wraps every command so), or when its standard input is a terminal
// or /dev/null (a command a harness starts in a terminal of its own, as Codex
// does, which a shell may have replaced with the command itself). The
// harness's other children, its MCP servers and helpers, talk to it over
// their standard input, a pipe or a socket, and run no shell script: they
// are left out (observed with Claude Code 2.1.332 and Codex 0.172). So is a
// Callboard command the harness runs for a hook or the status line.
//
// Work that runs inside the harness, a background subagent or a task the
// harness tracks, need not show in the tree: the watcher reads it from the
// session's own records (src/inharness.ts), and it counts here alike.
//
// Progress. Work with no progress for longer than the idle-after setting is
// stale: it still shows, with how long it has been quiet, but it no longer
// holds back the items that say a session stopped or sits idle, so hung
// work does not hide a stuck session. In-harness work progresses when its
// records move; a command when it, or a process under it, uses CPU time,
// which the watcher reads on each pass (trackBackground) and keeps in
// background_cpu. A command the watcher has not read yet counts as making
// progress.
//
// Polling. A command whose tree is only shells and the short commands a
// loop polls with (sleep, pgrep, test) waits on something else: the CPU
// time its forks and reaped children add is not progress. Such a command is
// said to be polling, and its CPU time never counts, so a loop that waits
// for what never comes (a pgrep that matches the loop's own shell) is stale
// after idle-after, like any work that has stopped. Work under the same
// session that does make progress still holds it back.
//
// The test queue. A command whose tree holds a ticket in the test runner's
// queue (src/testqueue.ts) waits for a test run: it is said so, with the
// runs ahead of it.
//
// Ending a session. A harness that exits can leave its background commands
// running, a test run in the queue included, holding its place, its CPU,
// and its memory for a session that is gone (I104). So whatever ends a
// session (close, park, launch abandon) reads the commands under its pane
// first (leftRunning), and once the session has ended, stops each one still
// running, and every process under it (stopLeftRunning). A command that
// ended with the session, or whose pid now names another process, is left
// alone. Work that escaped the tree (a daemon that forked twice) is not
// seen, nor is the work of a session whose harness had already exited.
import { basename } from 'node:path';
import { type DB, getSetting } from './db.ts';
import { nowIso } from './clock.ts';
import { type ProcTable, cmdline, processAgeS, processTable, processTimes, stdinOf, treeCpu, treeOf } from './resources.ts';
import { type ParticipantRow, all, one, run } from './store.ts';
import { unlessStuck } from './adapters/tmux.ts';
import { oneLine, pendingWork, secondsSince, workLabel } from './inharness.ts';
import { queuePlace } from './testqueue.ts';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'busybox']);

/** The short commands a poll loop runs between its sleeps: none of them is the work it waits for. */
const POLLS = new Set(['sleep', 'pgrep', 'pidof', 'ps', 'test', '[', 'true', 'false', 'kill', 'stat', 'date']);

export interface Background {
  /** What the session waits on, shortened for one line: the command the agent ran, as it wrote it, or in-harness work ("subagent: reader trial"). */
  command: string;
  /** How long it has been running, in seconds; null when unknown. */
  ageS: number | null;
  /** Other background work besides this one. */
  more: number;
  /** Every piece has made no progress for longer than idle-after: it no longer holds back the stopped and idle items. */
  stale?: boolean;
  /** For stale work: seconds since its last progress. */
  quietS?: number | null;
  /** The command waits for a test run in the test runner's queue: the runs still waiting ahead of it, and seconds since it joined. */
  queue?: { ahead: number; waitedS: number | null };
  /** It is a poll loop: only shells and the commands they poll with, which make no progress of their own. */
  polling?: boolean;
}

/** Minutes a turn may sit without a new round before it is listed as idle; also how long background work may go without progress. */
export function idleAfterMinutes(db: DB): number {
  return Number(getSetting(db, 'idle_after_min', '30'));
}

/**
 * Minutes a session idle on its turn may wait on background work that is
 * still making progress before it is listed among the idle turns anyway, so
 * a session that waits forever is still seen (config set waiting-after).
 */
export function waitingAfterMinutes(db: DB): number {
  return Number(getSetting(db, 'waiting_after_min', '120'));
}

/** The script a shell runs, given its arguments: the word after -c (or a flag word holding c, such as -lc). */
export function shellScript(args: string[]): string | null {
  if (!SHELLS.has(basename(args[0] ?? ''))) return null;
  const i = args.findIndex((a, n) => n > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
  return i > 0 && i + 1 < args.length ? args[i + 1]! : null;
}

/**
 * The command inside a harness's wrapper. Claude Code wraps a command as
 * `source <snapshot> ... && eval '<command>' < /dev/null && pwd -P >| <file>`;
 * Codex runs the command itself.
 */
export function commandOf(script: string): string {
  // A quote inside is written '"'"' (Claude Code 2.1.332) or '\\''.
  const m = /\beval '((?:[^']|'"'"'|'\\'')*)'/.exec(script);
  return (m ? m[1]!.replaceAll(`'"'"'`, "'").replaceAll("'\\''", "'") : script).replace(/\s+/g, ' ').trim();
}

/** A command shortened to one line of at most `max` characters. */
export function shorten(s: string, max = 60): string {
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

/** Callboard's own commands that a harness runs for a hook or the status line. */
const OWN = /\bcallboard\b\S*\s+(hook|statusline)\b/;

/** A background command: what the agent ran, its process, and how long it has run. */
export interface Command {
  command: string;
  ageS: number | null;
  pid: number;
  /** Its start time in clock ticks, which with the pid names it; null when unknown. */
  started: number | null;
  /** Its tree is only shells and the commands they poll with (isPolling). */
  polling: boolean;
}

/**
 * Whether a command's tree is only shells and the short commands a loop
 * polls with: a poll loop, whose CPU time is not progress. A process that
 * exited since the snapshot is left out; the command's own must be there.
 */
export function isPolling(t: ProcTable, pid: number): boolean {
  if (!cmdline(t, pid)) return false;
  return treeOf(t, pid).every((p) => {
    const args = cmdline(t, p);
    if (!args) return true;
    const name = basename(args[0] ?? '');
    return SHELLS.has(name) || POLLS.has(name);
  });
}

/** Whether a process is the bwrap a lane's shell starts (laneArgv in src/core/lanes.ts): its monitor, or its copy that is the lane's process 1. */
function isLaneBwrap(t: ProcTable, pid: number): boolean {
  const args = cmdline(t, pid);
  return !!args && basename(args[0] ?? '') === 'bwrap' && args.slice(1, 4).join(' ') === '--args 3 --';
}

/**
 * The harness of a pane: the pane's process, or in a lane the process inside
 * it. The shell that starts a keyring's proxy stays above bwrap, and bwrap
 * runs twice, outside the lane and as its process 1. That one also takes in
 * what a command in the lane left behind: the harness is its first child.
 */
function harnessIn(t: ProcTable, panePid: number): number {
  const kids = (pid: number) => t.children.get(pid) ?? [];
  let pid = panePid;
  if (shellScript(cmdline(t, pid) ?? []) !== null) pid = kids(pid).find((k) => isLaneBwrap(t, k)) ?? pid;
  while (isLaneBwrap(t, pid)) {
    const inner = kids(pid);
    if (!inner.length) break; // still starting
    const startOf = (k: number) => processTimes(t, k)?.start ?? Infinity;
    pid = inner.reduce((a, b) => (startOf(b) < startOf(a) ? b : a));
  }
  return pid;
}

/** The background commands of a session, given its pane's process. */
export function commandsOf(t: ProcTable, panePid: number): Command[] {
  const found: Command[] = [];
  for (const child of t.children.get(harnessIn(t, panePid)) ?? []) {
    const args = cmdline(t, child);
    if (!args) continue;
    const script = shellScript(args);
    const stdin = stdinOf(t, child);
    const talks = stdin === null || /^(pipe|socket):/.test(stdin);
    if (script === null && talks) continue; // an MCP server or a helper of the harness
    const command = script !== null ? commandOf(script) : args.join(' ');
    if (OWN.test(command)) continue;
    found.push({ command, ageS: processAgeS(t, child), pid: child, started: processTimes(t, child)?.start ?? null, polling: isPolling(t, child) });
  }
  return found;
}

/** The background commands of a session, given its pane's process, longest-running first. */
export function backgroundOf(t: ProcTable, panePid: number): Background | null {
  return summarize(commandsOf(t, panePid).map((c) => ({ ...c, stale: false, quietS: null })));
}

interface Piece {
  command: string;
  ageS: number | null;
  stale: boolean;
  quietS: number | null;
  queue?: Background['queue'];
  polling?: boolean;
}

/** One summary of the pieces: work still moving first, then a test run in the queue, then work that is not polling, then the longest-running. */
function summarize(found: Piece[]): Background | null {
  if (!found.length) return null;
  found.sort((a, b) => Number(a.stale) - Number(b.stale) || Number(!a.queue) - Number(!b.queue) || Number(!!a.polling) - Number(!!b.polling) || (b.ageS ?? -1) - (a.ageS ?? -1));
  const top = found[0]!;
  return {
    command: shorten(top.command), ageS: top.ageS, more: found.length - 1,
    ...(top.stale ? { stale: true, quietS: top.quietS } : {}),
    ...(top.queue ? { queue: top.queue } : {}),
    ...(top.polling ? { polling: true } : {}),
  };
}

/** "1m 20s", "45s", "2h 05m": a running time. */
export function duration(s: number | null): string {
  if (s === null) return 'for an unknown time';
  const n = Math.round(s);
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, '0')}s`;
  return `${Math.floor(n / 3600)}h ${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}m`;
}

/**
 * "waiting on background work: npm run check, 3m 10s (and 1 more)";
 * "waiting on background work: subagent: reader trial, 52m 10s, no progress
 * for 45m 00s"; "waiting for a test run: 3 runs ahead, 42m 05s so far";
 * "waiting on background work: until ! pgrep -f run.sh; do sleep 30; done
 * (polling), 2h 05m, nothing but polling for 31m 00s".
 */
export function backgroundText(b: Background): string {
  const more = b.more ? ` (and ${b.more} more)` : '';
  if (b.queue && !b.stale) {
    const ahead = b.queue.ahead ? `${b.queue.ahead} run${b.queue.ahead === 1 ? '' : 's'} ahead` : 'next in line';
    return `waiting for a test run: ${ahead}, ${duration(b.queue.waitedS)} so far${more}`;
  }
  const quiet = !b.stale ? '' : b.polling ? `, nothing but polling for ${duration(b.quietS ?? null)}` : `, no progress for ${duration(b.quietS ?? null)}`;
  return `waiting on background work: ${b.command}${b.polling ? ' (polling)' : ''}, ${duration(b.ageS)}${quiet}${more}`;
}

/**
 * What the views need to look into sessions' process trees: each tmux
 * session's pane process, and one snapshot of /proc; and the database the
 * watcher keeps sessions' in-harness work in, when the view has one.
 */
export interface Procs {
  pane: (ref: string) => number | null;
  table: ProcTable | null;
  db?: DB;
  /** tmux did not answer, so no session's processes could be looked into: that none shows says nothing. */
  unanswered?: boolean;
}

/**
 * A snapshot taken the first time it is used, so a view that shows no idle
 * session never reads /proc. One snapshot serves a whole view.
 */
export function lazyProcs(c: { db: DB; adapter: { sessions: () => Map<string, { pid: number | null }> } }, procDir?: string): () => Procs {
  let p: Procs | null = null;
  return () => {
    if (!p) {
      const panes = unlessStuck(() => c.adapter.sessions(), null);
      p = { pane: (ref) => panes?.get(ref)?.pid ?? null, table: processTable(procDir), db: c.db, ...(panes ? {} : { unanswered: true }) };
    }
    return p;
  };
}

/**
 * A running session's background work while it is idle: the commands in its
 * process tree and the in-harness work the watcher read from its records. A
 * task or monitor whose command the tree shows counts once, as the command.
 * Null when it is not idle or waits on nothing Callboard can see.
 */
export function idleBackground(procs: () => Procs, part: ParticipantRow): Background | null {
  if (part.status !== 'running' || part.state !== 'idle' || !part.adapter_ref) return null;
  const p = procs();
  const pid = p.pane(part.adapter_ref);
  const commands = p.table && pid ? commandsOf(p.table, pid) : [];
  const staleS = p.db ? idleAfterMinutes(p.db) * 60 : null;
  const pieces: Piece[] = commands.map((c) => {
    const place = p.table ? queuePlace(p.table, c.pid) : null;
    const queue = place ? { queue: { ahead: place.ahead, waitedS: secondsSince(new Date(place.arrived).toISOString()) } } : {};
    // Progress, as the watcher last read the command's CPU time.
    const cpu = p.db && c.started !== null
      ? one<{ changed_at: string }>(p.db, 'SELECT changed_at FROM background_cpu WHERE participant_id = ? AND pid = ? AND started = ?', part.id, c.pid, c.started)
      : undefined;
    const quietS = cpu ? secondsSince(cpu.changed_at) : null;
    return { command: c.command, ageS: c.ageS, stale: staleS !== null && quietS !== null && quietS > staleS, quietS, ...queue, ...(c.polling ? { polling: true } : {}) };
  });
  if (p.db) {
    for (const w of pendingWork(p.db, part)) {
      const quietS = secondsSince(w.progress ?? w.since);
      // A task or monitor whose command the tree shows counts once, as the command, with the latest progress either shows:
      // its CPU time, or the harness's record (a monitor's event).
      const same = w.command ? pieces.filter((x, i) => i < commands.length && oneLine(commands[i]!.command) === w.command) : [];
      if (same.length) {
        for (const x of same) {
          if (x.quietS === null || quietS === null) continue; // the command not sampled yet: making progress
          x.quietS = Math.min(x.quietS, quietS);
          x.stale = x.quietS > staleS!;
        }
        continue;
      }
      pieces.push({ command: workLabel(w), ageS: secondsSince(w.since), stale: quietS !== null && quietS > staleS!, quietS });
    }
  }
  return summarize(pieces);
}

/**
 * The watcher's pass over idle sessions' background commands: each one's
 * CPU time, with when it last moved, so a view can tell a command that
 * makes progress from one that has stopped. A poll loop's CPU time is kept
 * but never counts as moving (isPolling). A command that ended, or whose
 * session is no longer idle, is forgotten. A session that waits on work
 * still making progress, a command or in-harness work, is stamped
 * (background_live_at), so a stop counts from when that work ended.
 */
export function trackBackground(c: { db: DB; adapter: { sessions: () => Map<string, { pid: number | null }> } }, procDir?: string): void {
  const parts = all<ParticipantRow>(c.db, "SELECT * FROM participants WHERE status = 'running' AND state = 'idle' AND adapter_ref IS NOT NULL");
  // Commands still to be tracked; a session the pass could not look into keeps what it had.
  const kept = new Set<string>();
  const unseen = new Set<string>();
  const panes = parts.length ? c.adapter.sessions() : new Map<string, { pid: number | null }>();
  const pidOf = (part: ParticipantRow) => panes.get(part.adapter_ref!)?.pid ?? null;
  // One snapshot of /proc, and only when there is a pane process to look under.
  const table = parts.some(pidOf) ? processTable(procDir) : null;
  const at = nowIso();
  for (const part of parts) {
    const pid = pidOf(part);
    if (!table || !pid) {
      unseen.add(part.id);
      continue;
    }
    for (const cmd of commandsOf(table, pid)) {
      const cpu = cmd.started === null ? null : treeCpu(table, cmd.pid);
      if (cpu === null) continue;
      const was = one<{ cpu: number }>(c.db, 'SELECT cpu FROM background_cpu WHERE participant_id = ? AND pid = ? AND started = ?', part.id, cmd.pid, cmd.started);
      if (!was) run(c.db, 'INSERT INTO background_cpu (participant_id, pid, started, cpu, changed_at) VALUES (?, ?, ?, ?, ?)', part.id, cmd.pid, cmd.started, cpu, at);
      else if (was.cpu !== cpu && cmd.polling) run(c.db, 'UPDATE background_cpu SET cpu = ? WHERE participant_id = ? AND pid = ? AND started = ?', cpu, part.id, cmd.pid, cmd.started);
      else if (was.cpu !== cpu) run(c.db, 'UPDATE background_cpu SET cpu = ?, changed_at = ? WHERE participant_id = ? AND pid = ? AND started = ?', cpu, at, part.id, cmd.pid, cmd.started);
      kept.add(`${part.id}:${cmd.pid}:${cmd.started}`);
    }
  }
  for (const r of all<{ participant_id: string; pid: number; started: number }>(c.db, 'SELECT participant_id, pid, started FROM background_cpu')) {
    if (unseen.has(r.participant_id)) continue;
    if (!kept.has(`${r.participant_id}:${r.pid}:${r.started}`)) run(c.db, 'DELETE FROM background_cpu WHERE participant_id = ? AND pid = ? AND started = ?', r.participant_id, r.pid, r.started);
  }
  for (const part of parts) {
    const bg = idleBackground(() => ({ pane: () => pidOf(part), table, db: c.db }), part);
    if (bg && !bg.stale) run(c.db, 'UPDATE participants SET background_live_at = ? WHERE id = ?', at, part.id);
  }
}

/** A background command recorded before its session ends, to be stopped once it has. */
export interface LeftRunning {
  /** The command the agent ran, as it wrote it. */
  command: string;
  pid: number;
  /** Its start time in clock ticks, which with the pid names it. */
  started: number;
  /** It waits for a test run in the test runner's queue. */
  queued: boolean;
  /**
   * Every process of it then, itself first, each named by pid and start
   * time: a process under it outlives the shell when the shell exits as
   * the harness ends, and is still stopped.
   */
  tree: { pid: number; started: number }[];
}

/** The background commands under a session's pane process now: what ending the session may leave running. */
export function leftRunning(pane: number | null | undefined, procDir?: string): LeftRunning[] {
  if (!pane) return [];
  const t = processTable(procDir);
  if (!t) return [];
  return commandsOf(t, pane).filter((c) => c.started !== null).map((c) => ({
    command: c.command, pid: c.pid, started: c.started!, queued: !!queuePlace(t, c.pid),
    tree: treeOf(t, c.pid).flatMap((pid) => {
      const started = processTimes(t, pid)?.start;
      return started === undefined ? [] : [{ pid, started }];
    }),
  }));
}

/**
 * Stops the background commands a session left running when it ended:
 * each process of one recorded before it ended that still runs as
 * recorded (the same pid and start time), its parent gone or not, and
 * every process under it now, gets SIGTERM, on which the test runner
 * gives up its place in the queue and cleans up. A pid now naming
 * another process is left alone. Returns the commands it signalled.
 */
export function stopLeftRunning(cmds: LeftRunning[], procDir?: string): LeftRunning[] {
  if (!cmds.length) return [];
  const t = processTable(procDir);
  if (!t) return [];
  const stopped: LeftRunning[] = [];
  const done = new Set<number>();
  for (const c of cmds) {
    let signalled = false;
    for (const r of c.tree) {
      if (processTimes(t, r.pid)?.start !== r.started) continue; // ended with its session, or its pid now names another process
      for (const pid of treeOf(t, r.pid)) {
        if (done.has(pid)) continue;
        done.add(pid);
        try {
          process.kill(pid, 'SIGTERM');
          signalled = true;
        } catch {
          /* exited since the snapshot */
        }
      }
    }
    if (signalled) stopped.push(c);
  }
  return stopped;
}

/** What stopLeftRunning stopped, in words: 'stopped the background work it left running: "npm run check" (a test run waiting in the queue)'. */
export function stoppedText(cmds: LeftRunning[]): string {
  return `stopped the background work it left running: ${cmds.map((c) => `"${oneLine(c.command, 80)}"${c.queued ? ' (a test run waiting in the queue)' : ''}`).join(', ')}`;
}
