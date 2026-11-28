import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export function callboardHome(): string {
  return process.env['CALLBOARD_HOME'] ?? join(homedir(), '.local', 'share', 'callboard');
}

export function dbPath(): string {
  return join(callboardHome(), 'callboard.db');
}

/** Agents and harness hooks write signals here; `tick` ingests them. */
export function spoolDir(): string {
  return join(callboardHome(), 'spool');
}

export function callboardBin(): string {
  return resolve(import.meta.dirname, '..', 'bin', 'callboard');
}

export function expandHome(p: string): string {
  return p.startsWith('~/') ? join(homedir(), p.slice(2)) : p === '~' ? homedir() : p;
}
