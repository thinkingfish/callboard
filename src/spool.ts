// A directory of JSON files that sandboxed agents and harness hooks can write
// without opening the database. Writes are atomic (temp file + rename).
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { spoolDir } from './paths.ts';
import { nowIso, nowMs } from './clock.ts';

export interface SpoolEntry {
  name: string;
  data: Record<string, unknown>;
}

export function writeSpool(kind: string, data: Record<string, unknown>): string {
  const dir = spoolDir();
  mkdirSync(dir, { recursive: true });
  const name = `${nowMs().toString().padStart(15, '0')}-${kind}-${randomBytes(4).toString('hex')}.json`;
  const tmp = join(dir, `.${name}.tmp`);
  writeFileSync(tmp, JSON.stringify({ kind, at: nowIso(), ...data }));
  renameSync(tmp, join(dir, name));
  return name;
}

export function readSpool(): SpoolEntry[] {
  const dir = spoolDir();
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
  } catch {
    return [];
  }
  names.sort();
  const out: SpoolEntry[] = [];
  for (const name of names) {
    try {
      out.push({ name, data: JSON.parse(readFileSync(join(dir, name), 'utf8')) });
    } catch {
      out.push({ name, data: { kind: 'unreadable' } });
    }
  }
  return out;
}

export function removeSpool(name: string): void {
  rmSync(join(spoolDir(), name), { force: true });
}
