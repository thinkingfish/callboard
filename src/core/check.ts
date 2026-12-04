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

/** The makefiles GNU make looks for when none is named, in its order: it reads the first that exists. */
export const MAKEFILES = ['GNUmakefile', 'makefile', 'Makefile'];

/** A repository's check command and the file that declares it. */
export interface CheckEntry {
  command: string;
  file: string;
}

/**
 * The check command a repository declares and the file that declares it,
 * from a reader of its files (null for a file that is absent): package.json's
 * check script, else a check target in the makefile make would read.
 */
export function checkEntryOf(read: (file: string) => string | null): CheckEntry | null {
  if (checkCommandOf({ packageJson: read('package.json'), makefile: null })) return { command: 'npm run check', file: 'package.json' };
  for (const file of MAKEFILES) {
    const text = read(file);
    if (text !== null) return ruleTargets(text).has('check') ? { command: 'make check', file } : null;
  }
  return null;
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

/** What a merge would take, as status knows it: the task's PR as last polled, or only the branch tip before there is a PR. */
export type MergeTarget =
  | { kind: 'no-pr'; tip: string }
  | {
    kind: 'pr';
    number: number;
    /** The PR's head and its base's commit as the last poll saw them; null until a poll reports them. */
    head: string | null;
    base: string | null;
    baseRef: string;
    polledAt: string | null;
    /** Whether the head contains the base; null when the base commit is not in the repository. */
    contained: boolean | null;
  };

/**
 * status's Check line: the recorded check of the head a merge would take,
 * and whether the lead's check before merging may reuse it. It may only for
 * a passing run on a clean tree of the PR's exact head as polled, when that
 * head contains the PR's base as polled, and only if both still hold when
 * the lead merges: the line gives the commands that confirm them. With no
 * PR, or a PR not yet polled, nothing is reusable.
 */
export function mergeCheckLine(target: MergeTarget, s: CheckStanding): string {
  const standing = s.kind === 'passed' ? describeRun(s.record)
    : s.kind === 'failed' ? `its check failed: ${describeRun(s.record)}`
    : s.kind === 'unclean' ? 'its only check ran on a tree that was not clean'
    : 'no check is recorded for it';
  if (target.kind === 'no-pr') {
    return `${target.tip.slice(0, 12)} (branch tip): ${standing}. There is no PR yet; whether the check before merging may reuse a run is decided on the PR's head and base as polled.`;
  }
  if (!target.head || !target.base) return `PR #${target.number}: its head and base are not polled yet, so nothing is reusable; the check before merging runs in full.`;
  const h = `${target.head.slice(0, 12)} (PR #${target.number}'s head as polled${target.polledAt ? ` at ${target.polledAt}` : ''})`;
  const base = `its base, ${target.baseRef} at ${target.base.slice(0, 12)}`;
  if (s.kind !== 'passed') return `${h}: ${standing}. The check before merging runs in full.`;
  if (target.contained === null) return `${h}: ${standing}. ${base[0]!.toUpperCase()}${base.slice(1)}, is not in this repository (git fetch), so the check before merging runs in full.`;
  if (!target.contained) return `${h}: ${standing}. It does not contain ${base}, so the check before merging runs on the merged tree.`;
  return `${h}: ${standing}. It contains ${base}, so the check before merging may reuse this run if both still hold when you merge: ` +
    `gh pr view ${target.number} --json headRefOid,baseRefOid must show headRefOid ${target.head}, and git merge-base --is-ancestor <its baseRefOid> ${target.head.slice(0, 12)} must succeed.`;
}

/**
 * What `callboard submit` tells the author about the submitted commit's
 * check: its standing, and what the reviewer does about it. When the author
 * runs the full check is the repository's rule, so this says nothing of it.
 */
export function submitCheckLine(commit: string, s: CheckStanding, command: string | null): string {
  const short = commit.slice(0, 12);
  const converge = 'where the repository keeps a full check for converging on this revision, the reviewer records a passing one on the commit before it converges';
  if (s.kind === 'passed') return `recorded check of ${short}: ${describeRun(s.record)}. The reviewer is told it need not run the full suite again.`;
  if (s.kind === 'failed') return `recorded check of ${short}: ${describeRun(s.record)}. The review request says it failed; ${converge}.`;
  if (s.kind === 'unclean') return `no counted check of ${short}: the latest, ${describeRun(s.record)}, ran with uncommitted changes, which does not count. The review request says so; ${converge}.`;
  return command ? `no recorded check of ${short}; ${converge}.` : `no recorded check of ${short}; this repository declares no check command.`;
}
