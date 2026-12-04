// A recorded check: one run of a repository's check command on a commit, as
// `callboard check` records it. The pure rules: which command a repository
// declares, which recorded run counts for a commit, and how a run reads.
// The runs themselves are read and written in src/check.ts.

/** One run of the check command, as recorded. */
export interface CheckRecord {
  /** The commit checked out when the run started. */
  commit: string;
  /** True when the tree had no uncommitted changes before or after the run, and HEAD did not move. */
  clean: boolean;
  /** Why the tree was not clean, or null. */
  unclean: string | null;
  result: 'pass' | 'fail';
  /** The command's exit status, or null when a signal ended it. */
  exit: number | null;
  signal: string | null;
  command: string;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  /** Where the command's output is. */
  log: string;
  task: string | null;
  /** The participant (or --as name) that ran it, or null for the developer. */
  by: string | null;
}

/** The files a repository may declare its check command in, as read at one revision (null when absent). */
export interface CheckSources {
  packageJson: string | null;
  makefile: string | null;
}

/**
 * The check command a repository declares: a `check` script in package.json
 * runs as `npm run check`, otherwise a `check` target in its Makefile runs
 * as `make check`. Null when it declares neither.
 */
export function checkCommandOf(s: CheckSources): string | null {
  if (s.packageJson !== null) {
    try {
      const scripts = (JSON.parse(s.packageJson) as { scripts?: Record<string, unknown> }).scripts;
      if (scripts && typeof scripts === 'object' && typeof scripts['check'] === 'string' && scripts['check'].trim()) return 'npm run check';
    } catch {
      /* not JSON: no script */
    }
  }
  if (s.makefile !== null && ruleTargets(s.makefile).has('check')) return 'make check';
  return null;
}

/**
 * The targets a makefile's rules name, as far as a plain reading shows: each
 * line outside a recipe whose first colon comes before any `=` and is not
 * part of `:=` or `::=`, split at whitespace. `.PHONY: check` names .PHONY,
 * not check; `check := x` is a variable.
 */
export function ruleTargets(makefile: string): Set<string> {
  const out = new Set<string>();
  for (const line of makefile.replace(/\\\n/g, ' ').split('\n')) {
    if (line.startsWith('\t') || /^\s*#/.test(line)) continue;
    const m = /^([^:=#]+?)\s*::?(?![:=])/.exec(line);
    if (!m || /[?+!]$/.test(m[1]!)) continue;
    for (const target of m[1]!.trim().split(/\s+/)) out.add(target);
  }
  return out;
}

/** What a repository must add for `callboard check` to have a command to run. */
export const NO_CHECK_COMMAND = 'declares no check command: add a "check" script to its package.json, or a check target to its Makefile';

/**
 * Where a commit's check stands for its reviewer: the latest run on a clean
 * tree counts; a run on a tree with uncommitted changes never does.
 */
export type CheckStanding =
  | { kind: 'passed'; record: CheckRecord }
  | { kind: 'failed'; record: CheckRecord }
  | { kind: 'unclean'; record: CheckRecord }
  | { kind: 'none' };

/** The standing of a commit from its recorded runs, in any order. */
export function checkStanding(records: CheckRecord[]): CheckStanding {
  const sorted = [...records].sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));
  const counted = sorted.find((r) => r.clean);
  if (counted) return { kind: counted.result === 'pass' ? 'passed' : 'failed', record: counted };
  return sorted[0] ? { kind: 'unclean', record: sorted[0] } : { kind: 'none' };
}

/** "9m 12s", "48s". */
export function duration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}

/** How a run ended: "exit 0", "exit 1", "killed by SIGTERM". */
export function ending(r: CheckRecord): string {
  return r.signal ? `killed by ${r.signal}` : `exit ${r.exit ?? '?'}`;
}

/** One line for a run: "`npm run check` passed on a clean tree (exit 0, 9m 12s, finished 2026-12-03T10:14:00Z, run by demo.1.reviewer); log: <path>". */
export function describeRun(r: CheckRecord): string {
  const tree = r.clean ? 'on a clean tree' : `on a tree that was not clean (${r.unclean ?? 'uncommitted changes'})`;
  return `\`${r.command}\` ${r.result === 'pass' ? 'passed' : 'failed'} ${tree} (${ending(r)}, ${duration(r.duration_ms)}, finished ${r.finished_at}${r.by ? `, run by ${r.by}` : ''}); log: ${r.log}`;
}

/** A standing in a few words, for the event log: "check passed on a clean tree", "no check recorded". */
export function standingWords(s: CheckStanding): string {
  if (s.kind === 'passed') return `check passed on a clean tree (\`${s.record.command}\`, ${duration(s.record.duration_ms)})`;
  if (s.kind === 'failed') return `check failed on a clean tree (\`${s.record.command}\`, ${ending(s.record)})`;
  if (s.kind === 'unclean') return 'no counted check: the latest ran on a tree that was not clean';
  return 'no check recorded';
}

/**
 * The status line for the head a merge would take (a PR's head, or the
 * branch tip): its standing, and whether the lead's check before merging can
 * reuse it. It can when a passing run on a clean tree is recorded for that
 * exact head and the head already contains the base as it is now, so the
 * merge adds nothing the run did not test.
 */
export function mergeCheckLine(head: { commit: string; what: string }, s: CheckStanding, base: { ref: string; commit: string; contained: boolean } | null): string {
  const h = `${head.commit.slice(0, 12)} (${head.what})`;
  if (s.kind !== 'passed') {
    const why = s.kind === 'failed' ? `its check failed: ${describeRun(s.record)}` : s.kind === 'unclean' ? 'its only check ran on a tree that was not clean' : 'no check is recorded for it';
    return `${h}: ${why}. The check before merging runs in full.`;
  }
  const run = describeRun(s.record);
  if (!base) return `${h}: ${run}. Whether it contains the base could not be read, so the check before merging runs in full.`;
  return base.contained
    ? `${h}: ${run}. It contains ${base.ref} (${base.commit.slice(0, 12)}), so the check before merging can reuse this run.`
    : `${h}: ${run}. It does not contain ${base.ref} (${base.commit.slice(0, 12)}), so the check before merging runs on the merged tree.`;
}

/** What `callboard submit` tells the author about the submitted commit's check. */
export function submitCheckLine(commit: string, s: CheckStanding, command: string | null, taskId: string): string {
  const short = commit.slice(0, 12);
  const run = `callboard check --task ${taskId}`;
  if (s.kind === 'passed') return `recorded check of ${short}: ${describeRun(s.record)}. The reviewer is told it need not run the full suite again.`;
  if (s.kind === 'failed') return `recorded check of ${short}: ${describeRun(s.record)}. The review request says it failed, and the reviewer runs the suite itself.`;
  const how = command ? `run ${run} in this worktree before you submit` : 'this repository declares no check command';
  if (s.kind === 'unclean') return `no counted check of ${short}: the latest, ${describeRun(s.record)}, ran with uncommitted changes, which does not count. The review request says so, and the reviewer runs the suite itself; next time, ${how}.`;
  return `no recorded check of ${short}. The review request says so, and the reviewer runs the suite itself; next time, ${how}.`;
}
