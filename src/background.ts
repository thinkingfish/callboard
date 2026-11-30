// Work a session runs in the background: a command its harness started that
// is still running after the turn ended, such as `npm run check` waiting for
// a test slot. Seen in the session's process tree, the same tree callboard
// resources measures for memory; the harness's screen is never the signal.
//
// The pane's process is the harness (tmux runs it in place of a shell), and
// each command an agent runs is a direct child of it. A child is a command
// when it is a shell running a script (`<shell> -c <script>`: Claude Code
// 2.1.332 wraps every command so), or when its standard input is a terminal
// or /dev/null (a command a harness starts in a terminal of its own, as Codex
// does, which a shell may have replaced with the command itself). The
// harness's other children, its MCP servers and helpers, talk to it over
// their standard input, a pipe or a socket, and run no shell script: they
// are left out (observed with Claude Code 2.1.332 and Codex 0.172). So is a
// Callboard command the harness runs for a hook or the status line.
import { basename } from 'node:path';
import { type ProcTable, cmdline, processAgeS, processTable, stdinOf } from './resources.ts';
import type { ParticipantRow } from './store.ts';

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'ash', 'busybox']);

export interface Background {
  /** The command the agent ran, as it wrote it, shortened for one line. */
  command: string;
  /** How long it has been running, in seconds; null when unknown. */
  ageS: number | null;
  /** Other background commands besides this one. */
  more: number;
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

/** The background commands under a harness process, longest-running first. */
export function backgroundOf(t: ProcTable, harnessPid: number): Background | null {
  const found: { command: string; ageS: number | null }[] = [];
  for (const child of t.children.get(harnessPid) ?? []) {
    const args = cmdline(t, child);
    if (!args) continue;
    const script = shellScript(args);
    const stdin = stdinOf(t, child);
    const talks = stdin === null || /^(pipe|socket):/.test(stdin);
    if (script === null && talks) continue; // an MCP server or a helper of the harness
    const command = script !== null ? commandOf(script) : args.join(' ');
    if (OWN.test(command)) continue;
    found.push({ command, ageS: processAgeS(t, child) });
  }
  if (!found.length) return null;
  found.sort((a, b) => (b.ageS ?? -1) - (a.ageS ?? -1));
  return { command: shorten(found[0]!.command), ageS: found[0]!.ageS, more: found.length - 1 };
}

/** "1m 20s", "45s", "2h 05m": a running time. */
export function duration(s: number | null): string {
  if (s === null) return 'for an unknown time';
  const n = Math.round(s);
  if (n < 60) return `${n}s`;
  if (n < 3600) return `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, '0')}s`;
  return `${Math.floor(n / 3600)}h ${String(Math.floor((n % 3600) / 60)).padStart(2, '0')}m`;
}

/** "waiting on background work: npm run check, 3m 10s (and 1 more)". */
export function backgroundText(b: Background): string {
  return `waiting on background work: ${b.command}, ${duration(b.ageS)}${b.more ? ` (and ${b.more} more)` : ''}`;
}

/** What the views need to look into sessions' process trees: each tmux session's pane process, and one snapshot of /proc. */
export interface Procs {
  pane: (ref: string) => number | null;
  table: ProcTable | null;
}

/**
 * A snapshot taken the first time it is used, so a view that shows no idle
 * session never reads /proc. One snapshot serves a whole view.
 */
export function lazyProcs(sessions: () => Map<string, { pid: number | null }>, procDir?: string): () => Procs {
  let p: Procs | null = null;
  return () => {
    if (!p) {
      const panes = sessions();
      p = { pane: (ref) => panes.get(ref)?.pid ?? null, table: processTable(procDir) };
    }
    return p;
  };
}

/** A running session's background work while it is idle; null when it is not idle, has none, or its tree cannot be read. */
export function idleBackground(procs: () => Procs, part: ParticipantRow): Background | null {
  if (part.status !== 'running' || part.state !== 'idle' || !part.adapter_ref) return null;
  const p = procs();
  const pid = p.pane(part.adapter_ref);
  return p.table && pid ? backgroundOf(p.table, pid) : null;
}
