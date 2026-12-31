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
 * Where a scheduled run's sessions read the whole report of the run before
 * it, when that is longer than their brief shows. One file per run's task,
 * written at each launch and removed when the task closes.
 */
export function previousReportFile(taskId: string): string {
  return join(callboardHome(), 'previous-reports', `${taskId}.md`);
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
