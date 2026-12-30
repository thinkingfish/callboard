// Measures the machine's memory, as Linux reports it: available memory and
// swap from /proc/meminfo, memory pressure from PSI, each tmpfs mount's
// usage, and the resident memory of a process tree; and the counters that
// CPU and disk utilization are measured from, /proc/stat and
// /proc/diskstats. Nothing here knows about
// Callboard's state; src/gate.ts applies the thresholds. On other platforms,
// or when a file cannot be read, a figure is unknown, and an unknown figure
// never holds a launch.
import { spawnSync } from './spawn.ts';
import { readdirSync, readFileSync, readlinkSync, statfsSync } from 'node:fs';
import { join } from 'node:path';

export interface ProcPaths {
  meminfo: string;
  pressure: string;
  mounts: string;
  stat: string;
  diskstats: string;
  proc: string;
  /** The machine's shared memory, a tmpfs, where test runs keep their files (test/place.ts). */
  shm: string;
}

/**
 * Where the figures are read from. Tests point Callboard at fake files with
 * CALLBOARD_MEMINFO, CALLBOARD_PRESSURE, CALLBOARD_MOUNTS, CALLBOARD_STAT,
 * and CALLBOARD_DISKSTATS, at a fake process table with CALLBOARD_PROC, and
 * at a directory in place of /dev/shm with CALLBOARD_SHM.
 */
export function procPaths(env: NodeJS.ProcessEnv = process.env): ProcPaths {
  return {
    meminfo: env['CALLBOARD_MEMINFO'] || '/proc/meminfo',
    pressure: env['CALLBOARD_PRESSURE'] || '/proc/pressure/memory',
    mounts: env['CALLBOARD_MOUNTS'] || '/proc/self/mounts',
    stat: env['CALLBOARD_STAT'] || '/proc/stat',
    diskstats: env['CALLBOARD_DISKSTATS'] || '/proc/diskstats',
    proc: env['CALLBOARD_PROC'] || '/proc',
    shm: env['CALLBOARD_SHM'] || '/dev/shm',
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

/** CPU time since boot, summed over all CPUs, in clock ticks. */
export interface CpuTimes {
  /** Ticks not idle and not waiting for I/O. */
  busy: number;
  total: number;
  /** The cpuN lines: CPUs online. */
  cpus: number;
}

/** The "cpu" line of /proc/stat: user nice system idle iowait irq softirq steal (guest time is inside user). */
export function parseStat(text: string): CpuTimes | null {
  const m = /^cpu\s+(.+)$/m.exec(text);
  if (!m) return null;
  const f = m[1]!.trim().split(/\s+/).slice(0, 8).map(Number);
  if (f.length < 5 || f.some((x) => !Number.isFinite(x))) return null;
  const total = f.reduce((a, b) => a + b, 0);
  return { busy: total - f[3]! - f[4]!, total, cpus: text.match(/^cpu\d+\s/gm)?.length ?? 0 };
}

export function readCpu(p: ProcPaths = procPaths()): CpuTimes | null {
  const text = readText(p.stat, '/proc/stat');
  return text ? parseStat(text) : null;
}

/** Whole disks, not partitions, loop devices, or device-mapper volumes over them. */
const DISK = /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|hd[a-z]+|nvme\d+n\d+|mmcblk\d+|md\d+)$/;

/** Each whole disk's time spent doing I/O since boot, in ms (field 13 of /proc/diskstats). */
export function parseDiskstats(text: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length >= 13 && DISK.test(f[2]!)) out.set(f[2]!, Number(f[12]));
  }
  return out;
}

export function readDisks(p: ProcPaths = procPaths()): Map<string, number> | null {
  const text = readText(p.diskstats, '/proc/diskstats');
  return text ? parseDiskstats(text) : null;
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
export function processTable(procDir = procPaths().proc): ProcTable | null {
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

/** A process's command line, as its arguments; null when it has exited or cannot be read. */
export function cmdline(t: ProcTable, pid: number): string[] | null {
  try {
    const raw = readFileSync(join(t.procDir, String(pid), 'cmdline'), 'utf8');
    const args = raw.split('\0');
    if (args.at(-1) === '') args.pop();
    return args.length ? args : null;
  } catch {
    return null;
  }
}

/**
 * Clock ticks per second in /proc/<pid>/stat. Linux has reported 100 to
 * user space on every architecture Node runs on (USER_HZ), whatever the
 * kernel's own HZ.
 */
const USER_HZ = 100;

/** How long a process has been running, in seconds, from its start time and the machine's uptime; null when unknown. */
export function processAgeS(t: ProcTable, pid: number): number | null {
  try {
    const stat = readFileSync(join(t.procDir, String(pid), 'stat'), 'utf8');
    // Field 22 is starttime; the fields after comm start at field 3.
    const start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    const up = Number(readFileSync(join(t.procDir, 'uptime'), 'utf8').split(' ')[0]);
    if (!Number.isFinite(start) || !Number.isFinite(up)) return null;
    return Math.max(0, up - start / USER_HZ);
  } catch {
    return null;
  }
}

/**
 * A process's start time and the CPU time it and the children it has
 * waited for have used, both in clock ticks; null when it has exited.
 */
export function processTimes(t: ProcTable, pid: number): { start: number; cpu: number } | null {
  try {
    const rest = readFileSync(join(t.procDir, String(pid), 'stat'), 'utf8');
    // After comm, field 3 is index 0: utime (14), stime (15), cutime (16), cstime (17), starttime (22).
    const f = rest.slice(rest.lastIndexOf(')') + 2).split(' ').map(Number);
    const cpu = f[11]! + f[12]! + f[13]! + f[14]!;
    const start = f[19]!;
    return Number.isFinite(cpu) && Number.isFinite(start) ? { start, cpu } : null;
  } catch {
    return null;
  }
}

/** A process and all its descendants, the process first. */
export function treeOf(t: ProcTable, pid: number): number[] {
  const out: number[] = [];
  const todo = [pid];
  const seen = new Set<number>();
  while (todo.length) {
    const p = todo.shift()!;
    if (seen.has(p)) continue;
    seen.add(p);
    out.push(p);
    todo.push(...(t.children.get(p) ?? []));
  }
  return out;
}

/** The CPU time a process and its descendants have used, in clock ticks; null when the process has exited. */
export function treeCpu(t: ProcTable, pid: number): number | null {
  const own = processTimes(t, pid);
  if (!own) return null;
  let total = own.cpu;
  for (const p of treeOf(t, pid).slice(1)) total += processTimes(t, p)?.cpu ?? 0;
  return total;
}

/** What a process's standard input is: a path such as /dev/pts/3 or /dev/null, or pipe:[n] or socket:[n]; null when unknown. */
export function stdinOf(t: ProcTable, pid: number): string | null {
  try {
    return readlinkSync(join(t.procDir, String(pid), 'fd', '0'));
  } catch {
    return null;
  }
}
