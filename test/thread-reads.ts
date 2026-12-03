// Counts what a piece of Callboard starts and reads while a test runs: git
// processes, and reads of the review bridge's round files. It replaces the
// functions node:child_process and node:fs export, for ESM importers too
// (syncBuiltinESMExports), and puts them back when the test ends.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { Cleanup } from './helpers.ts';

export interface Reads {
  /** git processes started since the last reset, each as its arguments. */
  gitCalls: () => string[][];
  git: () => number;
  /** Reads of round files under review-feedback/threads since the last reset, each as its path. */
  roundFileReads: () => string[];
  roundFiles: () => number;
  reset: () => void;
}

export function countReads(t: Cleanup): Reads {
  const gits: string[][] = [];
  const files: string[] = [];
  const saved = { execFileSync: cp.execFileSync, spawnSync: cp.spawnSync, readFileSync: fs.readFileSync };
  const wrapSpawn = <F extends (...a: never[]) => unknown>(orig: F): F => ((cmd: string, args?: readonly string[], ...rest: unknown[]) => {
    if (cmd === 'git') gits.push([...(args ?? [])]);
    return (orig as unknown as (...a: unknown[]) => unknown)(cmd, args, ...rest);
  }) as unknown as F;
  const m = cp as unknown as Record<string, unknown>;
  m['execFileSync'] = wrapSpawn(saved.execFileSync);
  m['spawnSync'] = wrapSpawn(saved.spawnSync);
  (fs as unknown as Record<string, unknown>)['readFileSync'] = ((path: unknown, ...rest: unknown[]) => {
    if (typeof path === 'string' && /\/review-feedback\/threads\//.test(path)) files.push(path);
    return (saved.readFileSync as unknown as (...a: unknown[]) => unknown)(path, ...rest);
  });
  syncBuiltinESMExports();
  t.after(() => {
    m['execFileSync'] = saved.execFileSync;
    m['spawnSync'] = saved.spawnSync;
    (fs as unknown as Record<string, unknown>)['readFileSync'] = saved.readFileSync;
    syncBuiltinESMExports();
  });
  return {
    gitCalls: () => gits.map((g) => [...g]),
    git: () => gits.length,
    roundFileReads: () => [...files],
    roundFiles: () => files.length,
    reset: () => {
      gits.length = 0;
      files.length = 0;
    },
  };
}

/**
 * Sets each round file written in the last minute an hour back, so none
 * counts as just written (RACY_MS in src/core/thread.ts). Older files are
 * left alone: setting a time changes the file's change time, which would
 * make its thread read again.
 */
export function settle(repo: string): void {
  const threads = join(repo, '.git', 'review-feedback', 'threads');
  const then = new Date(Date.now() - 3_600_000);
  for (const slug of fs.readdirSync(threads)) {
    for (const f of fs.readdirSync(join(threads, slug))) {
      const path = join(threads, slug, f);
      if (Date.now() - fs.statSync(path).mtimeMs < 60_000) fs.utimesSync(path, then, then);
    }
  }
}
