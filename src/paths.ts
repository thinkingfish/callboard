import { homedir } from 'node:os';
import { realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

/** The Callboard home when CALLBOARD_HOME is not set. */
export function defaultHome(): string {
  return join(homedir(), '.local', 'share', 'callboard');
}

export function callboardHome(): string {
  return process.env['CALLBOARD_HOME'] ?? defaultHome();
}

/**
 * The ways a Callboard home is spelled: its physical path first, then the
 * path as given (resolved) when a symlink makes the two differ. Two
 * spellings name one home when their lists share a path: a home reached
 * through a symlink, and the same home by its physical path. In a lane,
 * where only some of the home's directories are bound at the path as
 * given, the two are one.
 */
export function homeSpellings(home = callboardHome()): string[] {
  const given = resolve(home);
  let real = given;
  try {
    real = realpathSync(given);
  } catch {
    /* not there: as given */
  }
  return real === given ? [given] : [real, given];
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

/**
 * Whether a file is inside a directory as the filesystem resolves both: a
 * link inside the directory that leads out of it does not count. False when
 * either cannot be resolved.
 */
export function inside(file: string, dir: string): boolean {
  try {
    const root = realpathSync(dir);
    return realpathSync(file).startsWith(root.endsWith(sep) ? root : root + sep);
  } catch {
    return false;
  }
}
