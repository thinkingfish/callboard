// The CPU gate for test/run.ts: a run's test files start while the CPU has
// room, fewer at once (down to one) while the machine is busy, and as many
// as the run's concurrency allows once it is not.
//
// node --test starts up to its concurrency of file processes at once. Each
// loads test/cpugate-preload.ts first (--import), which connects to this
// gate, the runner's, over a Unix socket and waits for the word to go
// before the file's own code runs. The gate grants a file when, with the
// files it granted in the last window that still run (whose use the
// measurement does not show yet) and this one added at FILE_CPU cores each,
// busy CPU stays within CPU_SHARE of the cores, admission's ceiling
// (test/admission.ts), measured from /proc/stat over the last GATE_MS
// (readCounters, which tests point at a fake machine). The
// run waits for a first window of FIRST_GATE_MS before it starts files
// (CALLBOARD_TEST_GATE_FIRST_MS in tests). A file the gate holds asks again at
// each window. It always grants a file when none of the run's is running, so
// a run never stalls, and an unknown CPU never holds one. The connection
// stays open while the file runs: its process's exit closes it, which tells
// the gate the file ended. The preload names its file first, so the gate can
// say how long it held each file (Gate.held), which the run leaves out of
// the file's time when it records it (test/file-times.ts).
//
// The socket goes in the run's root; where that path is too long for a
// socket, in Linux's abstract namespace, passed to the preload as @name,
// since no environment holds the NUL such an address starts with.
//
// The gate is the run's own: it takes no ticket, holds no lock, writes no
// admission log line, and waits behind no other run. It lowers the number
// of files at once; CALLBOARD_TEST_UNIT_CONCURRENCY and
// CALLBOARD_TEST_CONCURRENCY remain the most. CALLBOARD_TEST_CPU_GATE=off
// leaves it out.
import { readFileSync, rmSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { type CpuTimes } from '../src/resources.ts';
import { CPU_SHARE, readCounters } from './admission.ts';

/** About what one test file adds, in busy cores: a node process, mostly on one thread. */
export const FILE_CPU = 1;
/** How often the gate measures the CPU, and how long a granted file's use is projected rather than measured. */
export const GATE_MS = 1000;
/** The first window, shorter: the run waits for it before it starts its files. */
export const FIRST_GATE_MS = 250;
/** The variable a test file's process finds the gate by. */
export const GATE_VAR = 'CALLBOARD_TEST_GATE';

/** What the gate did over a run, for its summary. */
export interface GateStats {
  /** Files it held back for CPU. */
  held: number;
  /** How long, in all, some file was held back. */
  heldMs: number;
  /** The fewest files running while one was held back: the run's concurrency at the busiest. */
  fewest: number | null;
}

/** What the gate does now, for callboard tests. */
export interface GateNow {
  running: number;
  held: number;
  /** Busy cores at the last measurement, and the cores. */
  cpu: number | null;
  cores: number;
}

/**
 * Whether one more file may start: always when none of the run's is
 * running, or the CPU is unknown; otherwise when busy CPU, with the files
 * granted in the last window and this one projected, stays within the
 * ceiling.
 */
export function mayStart(busy: number | null, cores: number, running: number, recent: number, share = CPU_SHARE): boolean {
  return running === 0 || busy === null || busy + (recent + 1) * FILE_CPU <= share * cores;
}

export interface Controller {
  /** A file asks to start; go is called when it may. Returns what tells the gate the file ended. */
  ask(go: () => void): () => void;
  /** Measures the CPU and grants what it can: the gate's tick. */
  tick(): void;
  stats(): GateStats;
  now(): GateNow;
}

/**
 * The gate's decisions, apart from its socket: files ask in order, and are
 * granted in that order. `read` reads the CPU counters (/proc/stat, or a
 * test's), `clock` the time; `changed` is told when the files running or
 * held change.
 */
export function controller(o: { read: () => CpuTimes | null; clock?: () => number; share?: number; changed?: (n: GateNow) => void }): Controller {
  const clock = o.clock ?? Date.now;
  let last = o.read();
  // Until the first window ends, the CPU is not measured yet: only a file with none running starts. Unreadable, it never holds one.
  let busy: number | null | 'unmeasured' = last ? 'unmeasured' : null;
  let cores = last?.cpus || availableParallelism();
  let lastAt = clock();
  /** The start of the window the measurement covers: files granted since are projected. */
  let measuredFrom = lastAt;
  let running = 0;
  const waiting: { go: () => void; counted: boolean }[] = [];
  /** When each running file was granted: projected until a measurement shows it, or until it ends. */
  let granted = new Map<object, number>();
  const stats: GateStats = { held: 0, heldMs: 0, fewest: null };
  let heldSince: number | null = null;

  const now = (): GateNow => ({ running, held: waiting.filter((w) => w.counted).length, cpu: typeof busy === 'number' ? busy : null, cores });
  /** Starts what may start; `before` is what the gate did before the change that calls it. */
  const grant = (before = now()) => {
    while (waiting.length) {
      let recent = 0;
      for (const at of granted.values()) if (at >= measuredFrom) recent++;
      if (busy === 'unmeasured' ? running > 0 : !mayStart(busy, cores, running, recent, o.share)) break;
      const w = waiting.shift()!;
      running++;
      granted.set(w, clock());
      w.go();
    }
    // What is still waiting is held back for CPU.
    for (const w of waiting) {
      if (w.counted) continue;
      w.counted = true;
      stats.held++;
    }
    if (waiting.length) {
      heldSince ??= clock();
      stats.fewest = Math.min(stats.fewest ?? Infinity, running);
    } else if (heldSince !== null) {
      stats.heldMs += clock() - heldSince;
      heldSince = null;
    }
    const after = now();
    if (o.changed && (after.running !== before.running || after.held !== before.held || (after.held && after.cpu !== before.cpu))) o.changed(after);
  };
  return {
    ask(go) {
      let state: 'waiting' | 'running' | 'ended' = 'waiting';
      const entry = { go: () => ((state = 'running'), go()), counted: false };
      const before = now();
      waiting.push(entry);
      grant(before);
      return () => {
        if (state === 'ended') return;
        const before = now();
        // A file that ended adds nothing more: its projection goes with it.
        if (state === 'running') running--;
        else waiting.splice(waiting.indexOf(entry), 1);
        granted.delete(entry);
        state = 'ended';
        grant(before);
      };
    },
    tick() {
      const before = now();
      const next = o.read();
      const at = clock();
      if (last && next && next.total > last.total) {
        cores = next.cpus || cores;
        busy = ((next.busy - last.busy) / (next.total - last.total)) * cores;
        measuredFrom = lastAt;
      } else if (!next) busy = null;
      last = next;
      lastAt = at;
      granted = new Map([...granted].filter(([, t]) => t >= measuredFrom));
      grant(before);
    },
    stats: () => {
      // A run that ends while a file is held (a signal) counts the hold to now.
      if (heldSince !== null) {
        const at = clock();
        stats.heldMs += at - heldSince;
        heldSince = at;
      }
      return { ...stats };
    },
    now,
  };
}

export interface Gate {
  /** What the test files' processes need: the preload's arguments and the gate's address. */
  args: string[];
  env: Record<string, string>;
  stats(): GateStats;
  /** How long the gate held each file it let start, in ms, by the file's absolute path, as its preload named it. */
  held(): Map<string, number>;
  /** The files it holds now, by absolute path: none of these has started its own code. */
  waiting(): Set<string>;
  close(): void;
}

/**
 * Opens the gate for a run, its socket in the run's root (or, where that
 * path is too long for a socket, in Linux's abstract namespace). Resolves
 * null when it cannot listen: the run's files then start as node --test
 * starts them.
 */
export async function openGate(root: string, changed?: (n: GateNow) => void, read: () => CpuTimes | null = () => readCounters(Date.now()).cpu, firstMs = FIRST_GATE_MS): Promise<Gate | null> {
  const c = controller({ read, changed });
  const file = join(root, 'gate.sock');
  // sun_path holds 107 bytes and a terminating zero.
  const address = Buffer.byteLength(file) <= 100 ? file : process.platform === 'linux' ? `\0callboard-test-gate-${process.pid}` : null;
  if (!address) return null;
  const sockets = new Set<Socket>();
  const held = new Map<string, number>();
  const waiting = new Set<string>();
  const server: Server = createServer((s) => {
    sockets.add(s);
    const asked = Date.now();
    // The file, from the first line the preload sends, and how long it was held, once it may start: either may come first.
    let file: string | null = null;
    let waited: number | null = null;
    const note = () => {
      if (file === null) return;
      if (waited === null) waiting.add(file);
      else {
        waiting.delete(file);
        held.set(file, waited);
      }
    };
    let line = '';
    s.setEncoding('utf8');
    s.on('data', (d: string) => {
      if (file !== null) return;
      line += d;
      const end = line.indexOf('\n');
      if (end < 0) return;
      file = line.slice(0, end);
      note();
    });
    let ended: (() => void) | null = null;
    s.on('error', () => {});
    s.on('close', () => {
      sockets.delete(s);
      if (file !== null) waiting.delete(file);
      ended?.();
    });
    ended = c.ask(() => {
      waited = Date.now() - asked;
      note();
      if (!s.destroyed) s.write('go\n');
    });
  });
  const listening = await new Promise<boolean>((ok) => {
    server.once('error', () => ok(false));
    server.listen(address, () => ok(true));
  });
  if (!listening) return null;
  server.unref();
  // The first window, measured before any file asks: a gate that has not measured the CPU yet starts one file at a time.
  await new Promise((r) => setTimeout(r, firstMs));
  c.tick();
  const timer = setInterval(() => c.tick(), GATE_MS);
  timer.unref();
  return {
    args: ['--import', join(import.meta.dirname, 'cpugate-preload.ts')],
    // A process's environment holds no NUL: an abstract address goes as @name, which the preload turns back.
    env: { [GATE_VAR]: address.startsWith('\0') ? `@${address.slice(1)}` : address },
    stats: () => c.stats(),
    held: () => new Map(held),
    waiting: () => new Set(waiting),
    close: () => {
      clearInterval(timer);
      for (const s of sockets) s.destroy();
      server.close();
      if (address === file) rmSync(file, { force: true });
    },
  };
}

/** The socket address a value of CALLBOARD_TEST_GATE names: @name is in the abstract namespace (test/cpugate-preload.ts reads it the same way). */
export const gateAddress = (value: string) => (value.startsWith('@') ? `\0${value.slice(1)}` : value);

/**
 * Whether a gate listens at a socket address (a path, or @name), from the
 * kernel's list of Unix sockets: an abstract address has no file to look
 * for. Linux only.
 */
export function gateListening(value: string): boolean {
  try {
    return readFileSync('/proc/net/unix', 'utf8').split('\n').some((l) => l.endsWith(` ${value}`));
  } catch {
    return false;
  }
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The summary's line for the gate: null when it held nothing back. */
export function gateLine(s: GateStats): string | null {
  if (!s.held) return null;
  return `held back ${plural(s.held, 'file')} for CPU, ${Math.round(s.heldMs / 1000)} s in all; ran ${plural(s.fewest ?? 1, 'file')} at once at the busiest`;
}

/** What callboard tests says of a run the gate holds files of: null when it holds none. */
export function gateWhy(n: GateNow): string | null {
  if (!n.held) return null;
  const cpu = n.cpu === null ? '' : ` (CPU ${n.cpu.toFixed(1)} of ${n.cores} cores busy)`;
  return `running ${plural(n.running, 'file')} at once; ${n.held} held back for CPU${cpu}`;
}
