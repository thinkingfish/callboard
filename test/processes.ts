// What the tests ask the system about processes: whether one runs, its
// group, its children nothing has reaped, the files it has open, and which
// were started with a Callboard home. Linux answers from /proc. macOS has no
// /proc, so there ps and lsof answer, both of which it ships.
import { readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { WRAPPER } from '../src/github.ts';
import { spawnSync } from '../src/spawn.ts';

const MAC = process.platform === 'darwin';

export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  /** One letter: R, S, Z (ended, not reaped), and the like. */
  state: string;
}

function output(command: string, args: string[]): string {
  // Without this process's home, which a test may set: ps would list itself among the home's processes.
  const { CALLBOARD_HOME: _, ...env } = process.env;
  return spawnSync(command, args, { encoding: 'utf8', env: { ...env, LC_ALL: 'C' }, maxBuffer: 256 * 1024 * 1024 }).stdout ?? '';
}

/** The lines of `ps -o pid=,ppid=,pgid=,stat=`. */
export function parsePs(text: string): Proc[] {
  return text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S)/.exec(line);
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), state: m[4]! }] : [];
  });
}

/** A process as the system lists it, or null when there is none with this pid. */
export function procOf(pid: number): Proc | null {
  if (MAC) return parsePs(output('ps', ['-o', 'pid=,ppid=,pgid=,stat=', '-p', String(pid)]))[0] ?? null;
  try {
    // pid (comm) state ppid pgrp ...; comm may hold any character.
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [state, ppid, pgid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    return { pid, ppid: Number(ppid), pgid: Number(pgid), state: state! };
  } catch {
    return null;
  }
}

/** Whether a process runs: it exists and is not a zombie, which has ended and waits to be reaped. */
export function running(pid: number): boolean {
  const p = procOf(pid);
  return p !== null && p.state !== 'Z' && p.state !== 'X';
}

/** The pids of a process's children that exited and were not reaped. */
export function zombiesOf(pid: number): number[] {
  const all = MAC ? parsePs(output('ps', ['-axo', 'pid=,ppid=,pgid=,stat=']))
    : readdirSync('/proc').filter((d) => /^\d+$/.test(d)).flatMap((d) => procOf(Number(d)) ?? []);
  return all.filter((p) => p.ppid === pid && p.state === 'Z').map((p) => p.pid);
}

/** What a process has open, by descriptor: a file's real path, or what the system calls a pipe or a socket. */
export function openFiles(pid: number): Map<number, string> {
  const out = new Map<number, string>();
  if (MAC) {
    let fd: number | null = null;
    for (const line of output('lsof', ['-a', '-p', String(pid), '-d', '0-9999', '-Fn']).split('\n')) {
      if (line[0] === 'f') fd = Number(line.slice(1));
      else if (line[0] === 'n' && fd !== null) out.set(fd, line.slice(1));
    }
    return out;
  }
  let fds: string[];
  try {
    fds = readdirSync(`/proc/${pid}/fd`);
  } catch {
    return out;
  }
  for (const fd of fds) {
    try {
      out.set(Number(fd), readlinkSync(`/proc/${pid}/fd/${fd}`));
    } catch {
      /* closed since the listing */
    }
  }
  return out;
}

export interface HomeProc {
  pid: number;
  cmd: string;
}

/** What `ps -o pid=,ppid=,lstart=,command=` prints, by pid. */
function psLines(text: string): Map<number, { pid: number; ppid: number; start: string; text: string }> {
  return new Map(text.split('\n').flatMap((line) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line);
    return m ? [[Number(m[1]), { pid: Number(m[1]), ppid: Number(m[2]), start: m[3]!, text: m[4]! }] as const] : [];
  }));
}

/**
 * The processes started with this Callboard home, and those under them, from
 * two lists of ps: `withEnv` (-E) gives each command with its environment
 * after it, `commands` the command alone. Only what comes after the command
 * is its environment: an argument can read just like a variable. A process
 * the two do not agree on (it ended, or runs another program now) is left
 * out; a later look finds it.
 *
 * macOS leaves out the environment of the programs it ships (sh, sleep), so
 * those are found only under a process that is found. The shell that wraps a
 * GitHub call leads its own tree: it is known by its whole command and by its
 * pid, which it wrote in the call's directory (pidIn reads it). Naming a file
 * of the home is no such proof: the developer's editor may, and cleanup kills
 * what is found here.
 */
export function homeProcs(withEnv: string, commands: string, home: string, self: number, pidIn: (dir: string) => number): HomeProc[] {
  const alone = psLines(commands);
  const all = [...psLines(withEnv).values()].flatMap((p) => {
    const cmd = alone.get(p.pid);
    if (!cmd || cmd.start !== p.start || !`${p.text} `.startsWith(`${cmd.text} `)) return [];
    return [{ pid: p.pid, ppid: p.ppid, cmd: cmd.text, env: `${p.text.slice(cmd.text.length)} ` }];
  });
  const calls = `/bin/sh -c ${WRAPPER} ${home}/github/`;
  const wraps = (p: { pid: number; cmd: string }) => {
    const id = p.cmd.startsWith(calls) && /^\d+(?= )/.exec(p.cmd.slice(calls.length))?.[0];
    return !!id && pidIn(`${home}/github/${id}`) === p.pid;
  };
  const found = new Set(all.filter((p) => p.pid !== self && (p.env.includes(` CALLBOARD_HOME=${home} `) || wraps(p))).map((p) => p.pid));
  for (let n = -1; n !== found.size;) {
    n = found.size;
    for (const p of all) if (found.has(p.ppid) && p.pid !== self) found.add(p.pid);
  }
  return all.filter((p) => found.has(p.pid)).map((p) => ({ pid: p.pid, cmd: p.cmd.trim() }));
}

/** The pid a GitHub call's wrapper wrote in its directory, or 0. */
function recordedPid(dir: string): number {
  try {
    return Number(readFileSync(`${dir}/pid`, 'utf8').trim());
  } catch {
    return 0;
  }
}

/** This user's processes started with this Callboard home: its tmux server, sessions, hooks, and notify runners. */
export function processesOf(home: string): HomeProc[] {
  if (MAC) {
    const list = ['-o', 'pid=,ppid=,lstart=,command='];
    return homeProcs(output('ps', ['-xEww', ...list]), output('ps', ['-xww', ...list]), home, process.pid, recordedPid);
  }
  const want = `\0CALLBOARD_HOME=${home}\0`;
  const found: HomeProc[] = [];
  for (const p of readdirSync('/proc')) {
    if (!/^\d+$/.test(p) || Number(p) === process.pid) continue;
    try {
      if (!`\0${readFileSync(`/proc/${p}/environ`, 'utf8')}`.includes(want)) continue;
      found.push({ pid: Number(p), cmd: readFileSync(`/proc/${p}/cmdline`, 'utf8').replace(/\0+/g, ' ').trim() });
    } catch {
      /* gone, or not ours */
    }
  }
  return found;
}
