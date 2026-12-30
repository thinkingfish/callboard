// A recorded check: one run of a repository's check command on a commit, as
// `callboard check` records it. The pure rules: which command a repository
// declares, which recorded run counts for a commit, and how a run reads.
// The runs themselves are read and written in src/check.ts.
import type { CiPass } from './ci.ts';
import { covers, type Need, needWords } from './scope.ts';

/**
 * What a commit's change needs, as the lines about its check say it: the
 * need, the branch it was measured against, and why, a line per class
 * (reasonLines). Null where the repository declares no scope: its check is
 * the full check, as before scopes, and the lines say what they said then.
 */
export interface NeedView {
  need: Need;
  /** The base branch, and the merge base the change was measured from (null when there is none). */
  baseRef: string;
  base: string | null;
  /** The commit of baseRef the change was measured against, where it is not the local branch's: a PR's base as polled. */
  at?: string;
  why: string[];
  /** The full check of an earlier commit that the need builds on, where only docs changed since. */
  on?: BuiltOn;
}

/** A passing full check of an earlier commit, recorded here or CI's own (where CI runs the full check), and the classes of all that changed since. */
export type BuiltOn = { changed: string[] } & ({ record: CheckRecord } | { ci: CiPass });

/** "Only docs changed since 0123456789ab, whose full check it builds on: `npm run check` passed ...". */
export function builtOnSentence(on: BuiltOn): string {
  const [commit, run] = 'ci' in on ? [on.ci.head, `CI's run ${on.ci.run} passed on it merged with ${on.ci.base.slice(0, 12)}`] : [on.record.commit, describeRun(on.record)];
  return `Only ${on.changed.join(' and ')} changed since ${commit.slice(0, 12)}, whose full check it builds on: ${run}`;
}

/**
 * The command that runs a need: callboard check, with --quick and what the
 * need was measured against for a quick need: the commit, where it was a
 * PR's polled base (the branch may have moved since), else the base branch.
 */
export function needCommand(task: string, nv: NeedView): string {
  return `callboard check --task ${task}${nv.need.kind === 'quick' ? ` --quick --base ${nv.at ?? nv.baseRef}` : ''}`;
}

/** "the change against main needs the quick check, with no end-to-end file (docs (no end-to-end file): docs/a.md)". */
export function needSentence(nv: NeedView, max = 3): string {
  const why = nv.why.slice(0, max).join('; ') + (nv.why.length > max ? `; and ${nv.why.length - max} more` : '');
  return `its change against ${nv.baseRef}${nv.at ? ` at ${nv.at.slice(0, 12)}` : ''} needs ${needWords(nv.need)}${why ? ` (${why})` : ''}${nv.on ? `. ${builtOnSentence(nv.on)}` : ''}`;
}

/** One run of the check command, as recorded. */
export interface CheckRecord {
  /** The commit checked out when the run started. */
  commit: string;
  /** True when the tree had no uncommitted changes before or after the run, and HEAD did not move. */
  clean: boolean;
  /** Why the tree was not clean, or null. */
  unclean: string | null;
  /** stopped: someone ended the run before its end (wasStopped), so it says nothing of the commit; readChecks never gives one. */
  result: 'pass' | 'fail' | 'stopped';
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
  /** What the run covered: the full check, or the quick check with its end-to-end files, less the unit and CLI files it says it left out. Absent in records from before scopes: the full check. */
  scope?: Need;
  /** For a quick run, the merge base its scope was measured from. */
  base?: string;
  /** For a run that picked its files by what changed since an earlier pass, the commit of that pass, or the merge base. */
  from?: string;
  /** What a partial run left out, as its command reported it (CALLBOARD_CHECK_PARTIAL); absent for a run that left nothing out. */
  partial?: PartialRun;
  /** For a full run that maps coverage, the fingerprint of the map it kept, or null when it kept none. */
  map?: string | null;
}

/** Whether a run was stopped, by a signal or, as a runner says of one it took, with 130 (SIGINT) or 143 (SIGTERM): it neither passed nor failed. */
export function wasStopped(r: { exit: number | null; signal: string | null }): boolean {
  return !!r.signal || r.exit === 130 || r.exit === 143;
}

/**
 * What a check command left out of its run, because it could not run there
 * (the tests that need a socket, in an agent's sandbox), and why. The
 * command writes it as JSON to the file CALLBOARD_CHECK_PARTIAL names; one
 * that leaves nothing out writes nothing.
 */
export interface PartialRun {
  why: string;
  /** Tests, each as its file and name, and whole test files. */
  tests: string[];
  files: string[];
  /** How many more of each the run left out than are named here: the record keeps so many names (the log has them all). */
  more?: { tests: number; files: number };
}

/** How much of the names a record keeps, in characters: a record is read back only up to a size (RECORD_MAX in src/check.ts). */
const PARTIAL_NAMES = 12_000;

/**
 * A command's report of what it left out, from its JSON, made safe to keep
 * and to show. Anything else than such a report still says something was
 * left out: it never reads as a whole run.
 */
export function asPartial(j: unknown): PartialRun {
  const o = (j ?? {}) as { why?: unknown; tests?: unknown; files?: unknown; more?: { tests?: unknown; files?: unknown } };
  const line = (s: string) => s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 300);
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map(line) : null);
  const tests = names(o.tests);
  const files = names(o.files);
  if (typeof o.why !== 'string' || !tests || !files) return { why: 'its report of what it left out cannot be read', tests: [], files: [] };
  let room = PARTIAL_NAMES;
  const kept = (list: string[]) => {
    const out: string[] = [];
    for (const n of list) {
      if ((room -= n.length) < 0) break;
      out.push(n);
    }
    return out;
  };
  const [f, x] = [kept(files), kept(tests)];
  const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0);
  const more = { tests: tests.length - x.length + count(o.more?.tests), files: files.length - f.length + count(o.more?.files) };
  return { why: line(o.why), tests: x, files: f, ...(more.tests || more.files ? { more } : {}) };
}

/** "leaving out 24 tests and 42 test files". */
function leavingOut(p: PartialRun): string {
  const some = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? '' : 's'}`] : []);
  const parts = [...some(p.tests.length + (p.more?.tests ?? 0), 'test'), ...some(p.files.length + (p.more?.files ?? 0), 'test file')];
  return `leaving out ${parts.join(' and ') || 'tests it does not name'}`;
}

/** What a run that left tests out asks of whoever needs the commit checked. */
export const RUN_WHOLE = 'run it outside the agent\'s sandbox, where it leaves nothing out';

/** What a recorded run covered. */
export function scopeRan(r: CheckRecord): Need {
  return r.scope ?? { kind: 'full' };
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
 * tree counts; a run on a tree with uncommitted changes never does, nor
 * does a pass that left tests out (partial): nobody ran those. A failure
 * counts though the run left some out. rest-to-ci is no run that counts
 * either: the latest that ran only what its author named, passed or failed,
 * where CI runs the full check.
 */
export type CheckStanding =
  | { kind: 'passed'; record: CheckRecord }
  | { kind: 'failed'; record: CheckRecord }
  | { kind: 'partial'; record: CheckRecord }
  | { kind: 'rest-to-ci'; record: CheckRecord }
  | { kind: 'unclean'; record: CheckRecord }
  | { kind: 'none' };

/** The standing of a commit from its recorded runs, in any order. */
export function checkStanding(records: CheckRecord[]): CheckStanding {
  const sorted = [...records].sort((a, b) => (a.started_at < b.started_at ? 1 : a.started_at > b.started_at ? -1 : 0));
  const partial = (r: CheckRecord) => r.partial !== undefined && r.result === 'pass';
  const counted = sorted.find((r) => r.clean && !partial(r));
  if (counted) return { kind: counted.result === 'pass' ? 'passed' : 'failed', record: counted };
  const part = sorted.find((r) => r.clean);
  if (part) return { kind: 'partial', record: part };
  return sorted[0] ? { kind: 'unclean', record: sorted[0] } : { kind: 'none' };
}

/**
 * The standing of a commit for what its change needs: the latest run on a
 * clean tree whose scope covers the need counts (a full run covers any). A
 * clean run that does not cover it, such as a quick run of fewer files, does
 * not count; nor does any run on a tree that was not clean.
 */
export function standingFor(records: CheckRecord[], need: Need): CheckStanding {
  const s = checkStanding(records.filter((r) => !r.clean || covers(scopeRan(r), need)));
  if (s.kind !== 'none' && s.kind !== 'unclean') return s;
  const some = checkStanding(records.filter((r) => { const ran = scopeRan(r); return r.clean && ran.kind === 'quick' && ran.ci; }));
  return some.kind === 'none' ? s : { kind: 'rest-to-ci', record: some.record };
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
  const ran = r.scope?.kind === 'quick' ? `, ${needWords(r.scope).replace(/^the /, '')}${r.from ? `, picked for what changed since ${r.from.slice(0, 12)}` : ''}` : '';
  const left = r.partial ? `, ${leavingOut(r.partial)} (${r.partial.why})` : '';
  return `\`${r.command}\` ${r.result === 'pass' ? (r.partial ? 'passed in part' : 'passed') : r.result === 'stopped' ? 'was stopped' : 'failed'} ${tree}${left} (${ending(r)}, ${duration(r.duration_ms)}, finished ${r.finished_at}${ran}${r.by ? `, run by ${r.by}` : ''}); log: ${r.log}`;
}

/** A standing in a few words, for the event log: "check passed on a clean tree", "no check recorded". */
export function standingWords(s: CheckStanding): string {
  if (s.kind === 'passed') return `check passed on a clean tree (\`${s.record.command}\`, ${duration(s.record.duration_ms)})`;
  if (s.kind === 'failed') return `check failed on a clean tree (\`${s.record.command}\`, ${ending(s.record)})`;
  if (s.kind === 'partial') return `no counted check: the latest passed in part${s.record.partial ? `, ${leavingOut(s.record.partial)}` : ''}`;
  if (s.kind === 'rest-to-ci') return `check ${s.record.result === 'pass' ? 'passed' : 'failed'} on a clean tree, leaving the rest to CI (\`${s.record.command}\`, ${duration(s.record.duration_ms)})`;
  if (s.kind === 'unclean') return 'no counted check: the latest ran on a tree that was not clean';
  return 'no check recorded';
}

/** What a merge would take, as status knows it: the task's PR as last polled, or only the branch tip before there is a PR. */
export type MergeTarget =
  | { kind: 'no-pr'; tip: string }
  | {
    kind: 'pr';
    number: number;
    /** owner/name of the repository the PR is in, for the command that reads its base branch's tip. */
    repo: string;
    /** The PR's head, and its base branch's tip on GitHub, as the last poll saw them; null until a poll reports them. */
    head: string | null;
    base: string | null;
    baseRef: string;
    polledAt: string | null;
    /** Whether the head contains the base; null when the base commit is not in the repository. */
    contained: boolean | null;
  };

/**
 * The command that prints the tip of a PR's base branch on GitHub, as the PR
 * poll reads it (githubHead in src/privacy.ts): what the lead runs to confirm
 * the base a line judged on still holds. Not gh pr view's baseRefOid, which
 * GitHub leaves where it was when the branch moves.
 */
export function tipCommand(repo: string, baseRef: string): string {
  return `gh api ${shq(githubRefPath(repo, baseRef))} --jq .object.sha`;
}

/**
 * The REST path of a branch's ref on GitHub, its name percent-encoded a
 * segment at a time: gh would read a # in it as a fragment and a ? as a
 * query, and ask for another branch (release#1 as release).
 */
export function githubRefPath(repo: string, branch: string): string {
  return `repos/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * What the lead confirms of the PR itself at merge: its head, and the branch
 * it targets, whose tip tipCommand then reads. A PR retargeted since the
 * poll keeps its head, so the head alone would not show it.
 */
export function confirmPr(number: number, head: string, baseRef: string): string {
  return `gh pr view ${number} --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName ${baseRef}`;
}

/** A word as a shell reads it: what githubRefPath leaves unencoded may still hold a quote, a parenthesis, or a *. */
export function shq(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * status's Check line: the recorded check of the head a merge would take,
 * and whether the lead's check before merging may reuse it. It may only for
 * a passing run on a clean tree of the PR's exact head as polled, when that
 * head contains the PR's base as polled, and only if both still hold when
 * the lead merges: the line gives the commands that confirm them. With no
 * PR, or a PR not yet polled, nothing is reusable. ci: CI runs the full
 * check, so the line asks for no local one, and what CI says follows it.
 */
export function mergeCheckLine(target: MergeTarget, s: CheckStanding, nv: NeedView | null = null, ci = false): string {
  // With a declared scope, what a run must cover is the PR's change's need, which a run of a larger scope covers too.
  const what = nv ? `${needSentence(nv)}. ` : '';
  const runs = nv ? `runs ${needWords(nv.need)}` : 'runs in full';
  const standing = s.kind === 'passed' ? describeRun(s.record)
    : s.kind === 'failed' ? `its check failed: ${describeRun(s.record)}`
    : s.kind === 'partial' ? `its only check passed in part, which does not cover what it left out: ${describeRun(s.record)}`
    : s.kind === 'rest-to-ci' ? `its only check left the rest to CI, so it does not cover it: ${describeRun(s.record)}`
    : s.kind === 'unclean' ? `its only check${nv ? ' that covers it' : ''} ran on a tree that was not clean`
    : nv ? 'no recorded check covers it' : 'no check is recorded for it';
  if (target.kind === 'no-pr') {
    if (ci) return `${target.tip.slice(0, 12)} (branch tip): ${what}${standing}. There is no PR yet; ${CI_RUNS_IT}.`;
    return `${target.tip.slice(0, 12)} (branch tip): ${what}${standing}. There is no PR yet; whether the check before merging may reuse a run is decided on the PR's head and base as polled.`;
  }
  if (ci && (!target.head || !target.base)) return `PR #${target.number}: its head and base are not polled yet, so what CI says of it is not known.`;
  if (!target.head || !target.base) return `PR #${target.number}: its head and base are not polled yet, so nothing is reusable; the check before merging runs in full.`;
  const h = `${target.head.slice(0, 12)} (PR #${target.number}'s head as polled${target.polledAt ? ` at ${target.polledAt}` : ''})`;
  const base = `its base, ${target.baseRef} at ${target.base.slice(0, 12)}`;
  if (ci && (s.kind !== 'passed' || !target.contained)) return `${h}: ${what}${standing}.${s.kind === 'passed' ? ` It does not contain ${base}, so that run does not stand in for CI's.` : ''}`;
  if (s.kind !== 'passed') return `${h}: ${what}${standing}. The check before merging ${runs}${nv ? ` (${needCommand('<task>', nv)})` : ''}.`;
  if (target.contained === null) return `${h}: ${what}${standing}. ${base[0]!.toUpperCase()}${base.slice(1)}, is not in this repository (git fetch), so the check before merging runs in full.`;
  if (!target.contained) return `${h}: ${what}${standing}. It does not contain ${base}, so the check before merging ${nv ? `${runs} on the merged tree` : 'runs on the merged tree'}.`;
  // A quick scope was measured from this base: another base can need more, so it must be this one.
  if (nv?.need.kind === 'quick') {
    return `${h}: ${what}${standing}. It contains ${base}, so the check before merging may reuse this run if both still hold when you merge: ` +
      `${confirmPr(target.number, target.head, target.baseRef)}, and ${tipCommand(target.repo, target.baseRef)} must show ${target.base}. If the base moved, wait for the next poll, which measures what the change needs from the new base.`;
  }
  return `${h}: ${what}${standing}. It contains ${base}, so the check before merging may reuse this run if both still hold when you merge: ` +
    `${confirmPr(target.number, target.head, target.baseRef)}, and git merge-base --is-ancestor <the commit ${tipCommand(target.repo, target.baseRef)} shows> ${target.head.slice(0, 12)} must succeed.`;
}

/** CI's part in the full check, for a line about a commit it has not run on. */
export const CI_RUNS_IT = 'CI runs the full check once the review converges';

/** The command by which an author records what a change needs of them where CI runs the full check. */
export const ciQuickCommand = (task: string) => `callboard check --task ${task} --quick [<end-to-end test file> ...]`;

/**
 * What `callboard submit` tells the author about the submitted commit's
 * check: its standing, and, where nothing recorded shows the reviewer that
 * the commit was tested, how to show it, for the reviewer runs no tests.
 * When the author runs the full check is the repository's rule, so this says
 * nothing of it. ci: CI runs it (check.full), and whether the repository
 * declares a quick check to record here.
 */
export function submitCheckLine(commit: string, s: CheckStanding, command: string | null, nv: NeedView | null = null, task = 'T', ci: { quick: boolean } | null = null): string {
  const short = commit.slice(0, 12);
  const rest = ci ? ` ${CI_RUNS_IT}.` : '';
  const record = ci ? (ci.quick ? ciQuickCommand(task) : null) : nv ? needCommand(task, nv) : command ? `callboard check --task ${task}` : null;
  const give = 'The reviewer runs no tests, and takes missing evidence for a finding: ' +
    (record ? `record a check of this commit (${record})${s.kind === 'partial' ? ` and ${RUN_WHOLE}` : ''}, or give the command, the test files, and the result for it in --note or your round.`
      : 'give the command, the test files, and the result for this commit in --note or your round.');
  const shows = 'The review request shows it.';
  const showsFailure = 'The review request shows the failure, which is a finding until a later run passes.';
  if (s.kind === 'rest-to-ci') return `${short}: ${nv ? `${needSentence(nv)}. ` : ''}The recorded check leaves the rest to CI: ${describeRun(s.record)}. ${s.record.result === 'pass' ? shows : showsFailure}${rest}`;
  if (nv) {
    const head = `${short}: ${needSentence(nv)}`;
    if (s.kind === 'passed') return `${head}. A recorded check covers it: ${describeRun(s.record)}. ${shows}${rest}`;
    if (s.kind === 'failed') return `${head}. The recorded check that covers it failed: ${describeRun(s.record)}. ${showsFailure}${rest}`;
    if (s.kind === 'partial') return `${head}. No recorded check covers it: the latest, ${describeRun(s.record)}, does not cover what it left out. ${give}${rest}`;
    if (s.kind === 'unclean') return `${head}. No recorded check covers it: the latest, ${describeRun(s.record)}, ran with uncommitted changes. ${give}${rest}`;
    return `${head}. No recorded check covers it. ${give}${rest}`;
  }
  if (s.kind === 'passed') return `recorded check of ${short}: ${describeRun(s.record)}. ${shows}${rest}`;
  if (s.kind === 'failed') return `recorded check of ${short}: ${describeRun(s.record)}. ${showsFailure}${rest}`;
  if (s.kind === 'partial') return `no counted check of ${short}: the latest, ${describeRun(s.record)}, does not cover what it left out. ${give}${rest}`;
  if (s.kind === 'unclean') return `no counted check of ${short}: the latest, ${describeRun(s.record)}, ran with uncommitted changes, which does not count. ${give}${rest}`;
  return `no recorded check of ${short}${command ? '' : '; this repository declares no check command'}. ${give}${rest}`;
}
