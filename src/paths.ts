import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

/** The Callboard home when CALLBOARD_HOME is not set. */
export function defaultHome(): string {
  return join(homedir(), '.local', 'share', 'callboard');
}

export function callboardHome(): string {
  return process.env['CALLBOARD_HOME'] ?? defaultHome();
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

/**
 * Where a launch's briefing goes when it is too long for the command line
 * (INLINE_BRIEFING_MAX in src/core/prompts.ts). One file per launch, removed
 * with the launch's temp files when its task's sessions are closed.
 */
export function briefingFile(launchId: number): string {
  return join(callboardHome(), 'briefings', `L${launchId}.md`);
}
