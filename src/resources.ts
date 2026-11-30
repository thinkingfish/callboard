// Measures the machine's memory, as Linux reports it: available memory and
// swap from /proc/meminfo, memory pressure from PSI, each tmpfs mount's
// usage, and the resident memory of a process tree. Nothing here knows about
// Callboard's state; src/gate.ts applies the thresholds. On other platforms,
// or when a file cannot be read, a figure is unknown, and an unknown figure
// never holds a launch.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statfsSync } from 'node:fs';
import { join } from 'node:path';

export interface ProcPaths {
  meminfo: string;
  pressure: string;
  mounts: string;
  proc: string;
}

/**
 * Where the figures are read from. Tests point Callboard at fake files with
 * CALLBOARD_MEMINFO, CALLBOARD_PRESSURE, and CALLBOARD_MOUNTS.
 */
export function procPaths(env: NodeJS.ProcessEnv = process.env): ProcPaths {
  return {
    meminfo: env['CALLBOARD_MEMINFO'] || '/proc/meminfo',
    pressure: env['CALLBOARD_PRESSURE'] || '/proc/pressure/memory',
    mounts: env['CALLBOARD_MOUNTS'] || '/proc/self/mounts',
    proc: '/proc',
  };
}

/** Injected files are read on any platform; the real ones only on Linux. */
function readable(path: string, real: string): boolean {
  return path !== real || process.platform === 'linux';
}

function readText(path: string, real: string): string | null {
  if (!readable(path, real)) return null;
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

export interface Memory {
  /** Bytes; null when unknown. */
  total: number | null;
  available: number | null;
  swapTotal: number | null;
  swapFree: number | null;
  /** PSI "some avg10": the share of the last 10 s in which some task waited for memory, in percent. */
  pressure: number | null;
  /** Why a figure is unknown, when one is. */
  unknown: string | null;
}

export function parseMeminfo(text: string): Pick<Memory, 'total' | 'available' | 'swapTotal' | 'swapFree'> {
  const kb = (key: string): number | null => {
    const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, 'm').exec(text);
    return m ? Number(m[1]) * 1024 : null;
  };
  return { total: kb('MemTotal'), available: kb('MemAvailable'), swapTotal: kb('SwapTotal'), swapFree: kb('SwapFree') };
}

export function parsePressure(text: string): number | null {
  const m = /^some\s.*\bavg10=(\d+(?:\.\d+)?)/m.exec(text);
  return m ? Number(m[1]) : null;
}

export function readMemory(p: ProcPaths = procPaths()): Memory {
  const info = readText(p.meminfo, '/proc/meminfo');
  const psi = readText(p.pressure, '/proc/pressure/memory');
  const m = info ? parseMeminfo(info) : { total: null, available: null, swapTotal: null, swapFree: null };
  const pressure = psi ? parsePressure(psi) : null;
  const why = process.platform !== 'linux' && p.meminfo === '/proc/meminfo'
    ? `Callboard reads memory only on Linux, not ${process.platform}`
    : m.available === null ? `cannot read MemAvailable from ${p.meminfo}`
    : pressure === null ? `cannot read memory pressure from ${p.pressure}`
    : null;
  return { ...m, pressure, unknown: why };
}

export interface Tmpfs {
  mount: string;
  size: number;
  used: number;
}

/** Mount points of tmpfs file systems, from a mounts file. */
export function parseMounts(text: string): string[] {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    const [, mount, type] = line.split(' ');
    // Octal escapes, as the kernel writes spaces and tabs in paths.
    if (type === 'tmpfs' && mount) out.push(mount.replace(/\\([0-7]{3})/g, (_, o: string) => String.fromCharCode(parseInt(o, 8))));
  }
  return out;
}

/**
 * Each tmpfs mount that holds anything, largest use first. tmpfs lives in
 * memory (and swap), so what it holds is memory no process shows as its own.
 */
export function tmpfsUsage(p: ProcPaths = procPaths()): Tmpfs[] {
  const text = readText(p.mounts, '/proc/self/mounts');
  if (!text) return [];
  const out: Tmpfs[] = [];
  for (const mount of [...new Set(parseMounts(text))]) {
    try {
      const s = statfsSync(mount);
      const used = (s.blocks - s.bfree) * s.bsize;
      if (used > 0) out.push({ mount, size: s.blocks * s.bsize, used });
    } catch {
      /* unreadable mount: left out */
    }
  }
  return out.sort((a, b) => b.used - a.used);
}

export interface ProcTable {
  children: Map<number, number[]>;
  procDir: string;
}

/** Every process's parent, read once from /proc, so several trees can be measured from one snapshot. */
export function processTable(procDir = '/proc'): ProcTable | null {
  if (process.platform !== 'linux' && procDir === '/proc') return null;
  const children = new Map<number, number[]>();
  let names: string[];
  try {
    names = readdirSync(procDir);
  } catch {
    return null;
  }
  for (const name of names) {
    if (!/^\d+$/.test(name)) continue;
    let stat: string;
    try {
      stat = readFileSync(join(procDir, name, 'stat'), 'utf8');
    } catch {
      continue; // exited since the listing
    }
    // pid (comm) state ppid ...; comm may hold spaces and parentheses.
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const ppid = Number(rest[1]);
    const list = children.get(ppid);
    if (list) list.push(Number(name));
    else children.set(ppid, [Number(name)]);
  }
  return { children, procDir };
}

/** Resident memory of a process and all its descendants, in bytes; null when the process is gone. */
export function treeRss(t: ProcTable, pid: number): number | null {
  let total = 0;
  let found = false;
  const todo = [pid];
  const seen = new Set<number>();
  while (todo.length) {
    const p = todo.pop()!;
    if (seen.has(p)) continue;
    seen.add(p);
    try {
      const m = /^VmRSS:\s+(\d+)\s*kB/m.exec(readFileSync(join(t.procDir, String(p), 'status'), 'utf8'));
      if (m) total += Number(m[1]) * 1024;
      found = true;
    } catch {
      /* exited, or a kernel thread */
    }
    todo.push(...(t.children.get(p) ?? []));
  }
  return found ? total : null;
}

/**
 * Sizes of paths on disk, in bytes, by du (one process for all of them).
 * A path du could not fully read is reported with what it could; a path
 * missing from the result is left out.
 */
export function diskUsage(paths: string[], timeoutMs = 60_000): Map<string, number> {
  const out = new Map<string, number>();
  if (!paths.length || process.platform === 'win32') return out;
  const r = spawnSync('du', ['-s', '-k', '-x', '--', ...paths], { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  for (const line of (r.stdout ?? '').split('\n')) {
    const m = /^(\d+)\t(.+)$/.exec(line);
    if (m) out.set(m[2]!, Number(m[1]) * 1024);
  }
  return out;
}
