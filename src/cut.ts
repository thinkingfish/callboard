// The commit a stacked task's own changes start from (its cut), worked out
// from git and a list of commits, so callboard check, submit, and the test
// runner can do it in a sandbox, where Callboard's database cannot be read. A
// pass keeps the list for them beside the recorded checks (noteStacks in
// src/stackwork.ts, readStacks in src/check.ts).
import { commonGitDir, readStacks } from './check.ts';
import { defaultBase } from './scope.ts';
import { exactGit, execFileSync } from './spawn.ts';

function git(repo: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: repo, env: exactGit(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

const holds = (repo: string, a: string, b: string) => git(repo, ['merge-base', '--is-ancestor', a, b]) !== null;

/**
 * Of the commits known of the tasks a task stood on, and where it left its
 * base, the one its commit contains that contains the others. Null when git
 * does not tell, as when neither of two contains the other.
 */
export function cutAmong(repo: string, base: string, known: readonly string[], commit: string): string | null {
  const forks = [`refs/remotes/origin/${base}`, base].map((ref) => git(repo, ['merge-base', ref, commit])).filter((x): x is string => !!x);
  const within = [...new Set([...known, ...forks])].filter((c) => holds(repo, c, commit));
  return within.find((c) => within.every((x) => x === c || holds(repo, x, c))) ?? null;
}

/** What a check in this checkout measures its change from: a stacked task's cut, as a pass last listed what it takes; else defaultBase. */
export function checkBase(repo: string, task: string | undefined): string {
  const common = task ? commonGitDir(repo) : null;
  const s = common ? readStacks(common)[task!] : undefined;
  return (s && cutAmong(repo, s.base, s.known, 'HEAD')) || defaultBase(repo);
}
