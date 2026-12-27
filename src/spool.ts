// A directory of JSON files that sandboxed agents and harness hooks can write
// without opening the database. Writes are atomic (temp file + rename).
import { type Dirent, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { spoolDir } from './paths.ts';
import { nowIso, nowMs } from './clock.ts';

export interface SpoolEntry {
  /** The file's name, under its lane's directory (<dir>/<file>) for a lane's entry. */
  name: string;
  data: Record<string, unknown>;
  /**
   * The spool directory of the lane that wrote it (laneDirName of its
   * workspace), or undefined for the spool itself. A session in a lane sees
   * only its workspace's directory, bound where the spool is, so the
   * directory, not the entry, says which workspace sent it.
   */
  lane?: string;
}

/**
 * The time the last entry this process wrote to a spool directory is named
 * for. A process that sends two signals in the same millisecond (a test runs
 * commands in its own process) names the second a millisecond later, so the
 * spool's order stays the order they were sent.
 */
let last: { dir: string; ms: number } | null = null;

/** An entry not yet in the spool: text goes to tmp, which is then renamed to file. */
export function spoolEntry(kind: string, data: Record<string, unknown>): { name: string; tmp: string; file: string; text: string } {
  const dir = spoolDir();
  mkdirSync(dir, { recursive: true });
  const ms = last?.dir === dir ? Math.max(nowMs(), last.ms + 1) : nowMs();
  last = { dir, ms };
  const name = `${ms.toString().padStart(15, '0')}-${kind}-${randomBytes(4).toString('hex')}.json`;
  return { name, tmp: join(dir, `.${name}.tmp`), file: join(dir, name), text: JSON.stringify({ kind, at: nowIso(), ...data }) };
}

export function writeSpool(kind: string, data: Record<string, unknown>): string {
  const e = spoolEntry(kind, data);
  writeFileSync(e.tmp, e.text);
  renameSync(e.tmp, e.file);
  return e.name;
}

/** Every entry in the spool and in each lane's directory under it, oldest first. */
export function readSpool(): SpoolEntry[] {
  const dir = spoolDir();
  let top: Dirent[];
  try {
    top = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: { file: string; lane?: string }[] = [];
  const isEntry = (n: string) => n.endsWith('.json') && !n.startsWith('.');
  for (const d of top) {
    if (d.isFile() && isEntry(d.name)) found.push({ file: d.name });
    else if (d.isDirectory()) {
      let names: string[] = [];
      try {
        names = readdirSync(join(dir, d.name)).filter(isEntry);
      } catch {
        /* removed meanwhile */
      }
      for (const n of names) found.push({ file: n, lane: d.name });
    }
  }
  // Names start with the time they were written, so this is the order they were sent, across lanes.
  found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  const out: SpoolEntry[] = [];
  for (const f of found) {
    const name = f.lane === undefined ? f.file : `${f.lane}/${f.file}`;
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(readFileSync(join(dir, name), 'utf8'));
    } catch {
      data = { kind: 'unreadable' };
    }
    out.push(f.lane === undefined ? { name, data } : { name, data, lane: f.lane });
  }
  return out;
}

export function removeSpool(name: string): void {
  rmSync(join(spoolDir(), name), { force: true });
}
