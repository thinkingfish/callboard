// A change's blast radius, read from git: the paths a commit (or a working
// tree) changes against its merge base with the base branch, the
// repository's declaration at that merge base, and the coverage map recorded
// for code like the merge base's. The rule itself is src/core/scope.ts.
//
// The declaration is read at the merge base, never at the change: a change
// to check-scope.json is in no class, so it needs the full check, and no
// change can declare itself a smaller scope.
//
// A map is recorded by a full `callboard check` (src/check.ts) and kept
// under the common git directory by fingerprint: a hash of every file at the
// commit that the declaration does not class as quick (docs, the console
// page, unit tests: files no end-to-end file can notice). A map is used only
// for a merge base with the same fingerprint, so the code it saw run is the
// code the change starts from, byte for byte; any other merge base has no
// map, and its mapped paths need the full check.
import { exactGit, execFileSync } from './spawn.ts';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { checkCommandAt, commonGitDir, readChecks, readCoverageMap, standingOf } from './check.ts';
import { type BuiltOn, type CheckRecord, type CheckStanding, describeRun, mergeCheckLine, needCommand, type NeedView, standingFor } from './core/check.ts';
import { type CiJob, type CiPass, type CiTarget, ciSentence, type Spared } from './core/ci.ts';
import { askedSentence } from './core/cirun.ts';
import type { AskedFor } from './cirun.ts';
import type { CiChoice } from './prefs.ts';
import {
  type Change, classOf, docsAlone, hunkSpans, isUnit, JOURNAL, type MapState, parseHunks, parseScopeDecl, reasonLines, SCOPE_FILE, type Scope, scopeOf, scopeSince, type ScopeDecl,
} from './core/scope.ts';

function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return null;
  }
}

/** The declaration a repository has at a revision: null when it has none, or why it cannot be read. */
export function scopeDeclAt(repo: string, rev: string): ScopeDecl | { error: string } | null {
  const text = git(repo, ['show', `${rev}:${SCOPE_FILE}`]);
  return text === null ? null : parseScopeDecl(text);
}

/** A commit in full, by any name git takes for one; null when the repository has none such. */
export const commitAt = (repo: string, ref: string): string | null => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])?.trim() || null;

/** The files that differ between two commits, a renamed one by both its names; null when git cannot say. */
export function changedBetween(repo: string, from: string, to: string): string[] | null {
  return git(repo, ['diff', '--name-only', '--no-renames', '-z', from, to, '--'])?.split('\0').filter(Boolean) ?? null;
}

/** How many commits one has that another does not; null when git cannot say. */
export function commitsSince(repo: string, from: string, to: string): number | null {
  const n = git(repo, ['rev-list', '--count', `${from}..${to}`, '--'])?.trim();
  return n ? Number(n) : null;
}

/** Whether dir is the top of a git repository's checkout: where a scope can be declared for it. */
export function repoTop(dir: string): boolean {
  const top = git(dir, ['rev-parse', '--show-toplevel'])?.trim();
  try {
    return !!top && realpathSync(top) === realpathSync(dir);
  } catch {
    return false;
  }
}

/**
 * The branch a change in this checkout is measured against, when the caller
 * does not know its task's: CALLBOARD_CHECK_BASE (a session's task's base,
 * set at launch), else the branch origin's HEAD names (as a local branch
 * when there is one), else main, else master.
 */
export function defaultBase(repo: string): string {
  const given = process.env['CALLBOARD_CHECK_BASE'];
  if (given) return given;
  const has = (ref: string) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null;
  const origin = git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])?.trim();
  if (origin) {
    const local = origin.replace(/^origin\//, '');
    return has(`refs/heads/${local}`) ? local : origin;
  }
  return has('refs/heads/main') ? 'main' : has('refs/heads/master') ? 'master' : 'main';
}

/**
 * The fingerprint of the code at a revision that end-to-end files can
 * notice: every file the declaration does not class as quick, by path and
 * blob. Null when the revision cannot be listed.
 */
export function fingerprint(repo: string, rev: string, decl: ScopeDecl): string | null {
  const out = git(repo, ['ls-tree', '-r', '-z', '--full-tree', rev]);
  if (out === null) return null;
  const h = createHash('sha256');
  for (const entry of out.split('\0').filter(Boolean)) {
    const path = entry.slice(entry.indexOf('\t') + 1);
    if (classOf(path, decl)?.check === 'quick') continue;
    h.update(entry).update('\0');
  }
  return h.digest('hex');
}

/** The coverage map for a merge base, or why there is none. */
export function mapStateFor(repo: string, base: string, decl: ScopeDecl): MapState {
  if (!decl.classes.some((c) => c.check === 'map')) return { kind: 'none', why: 'the repository maps no coverage' };
  const common = commonGitDir(repo);
  const fp = fingerprint(repo, base, decl);
  if (!common || !fp) return { kind: 'none', why: 'cannot read the merge base' };
  const map = readCoverageMap(common, fp);
  if (!map) return { kind: 'none', why: `no coverage map is recorded for the code at the merge base (${base.slice(0, 12)}); a passing full callboard check of a commit with that code records one` };
  const e2e = endToEndFilesAt(repo, base, decl);
  const missing = e2e.filter((f) => !map.tests.includes(f));
  if (missing.length) return { kind: 'none', why: `the coverage map did not run ${missing[0]}${missing.length > 1 ? ` and ${missing.length - 1} more` : ''}` };
  return { kind: 'ok', map };
}

/** The end-to-end files at a revision: the paths in a class whose check is self. */
function endToEndFilesAt(repo: string, rev: string, decl: ScopeDecl): string[] {
  const out = git(repo, ['ls-tree', '-r', '-z', '--name-only', '--full-tree', rev]) ?? '';
  return out.split('\0').filter((p) => p && classOf(p, decl)?.check === 'self');
}

/** The unit and CLI files at a commit, or in the working tree when head is null, as the declaration names them. */
function unitFilesAt(repo: string, head: string | null, decl: ScopeDecl): string[] {
  const out = git(repo, head ? ['ls-tree', '-r', '-z', '--name-only', '--full-tree', head] : ['ls-files', '--cached', '--others', '--exclude-standard', '-z']) ?? '';
  const files = [...new Set(out.split('\0'))].filter((p) => p && isUnit(p, decl) && (head || existsSync(join(repo, p))));
  return files.sort();
}

/**
 * The paths a change touches against base: a commit's (head), or the
 * working tree's, untracked files included, when head is null. A mapped
 * path that is modified carries the spans of its base text that change.
 */
export function changesOf(repo: string, base: string, head: string | null, decl: ScopeDecl): Change[] | null {
  const range = head ? [base, head] : [base];
  const names = git(repo, ['diff', '--name-status', '-z', '--no-renames', '--no-ext-diff', ...range]);
  if (names === null) return null;
  const parts = names.split('\0');
  const out: Change[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const s = parts[i]!.charAt(0);
    out.push({ path: parts[i + 1]!, status: s === 'A' ? 'A' : s === 'D' ? 'D' : 'M', spans: null });
  }
  if (!head) {
    const untracked = git(repo, ['ls-files', '--others', '--exclude-standard', '-z']) ?? '';
    for (const p of untracked.split('\0').filter(Boolean)) if (!out.some((c) => c.path === p)) out.push({ path: p, status: 'A', spans: null });
  }
  const mapped = out.filter((c) => c.status === 'M' && classOf(c.path, decl)?.check === 'map');
  if (mapped.length) {
    const diff = git(repo, ['diff', '-U0', '--no-renames', '--no-ext-diff', '--no-color', ...range, '--', ...mapped.map((c) => c.path)]);
    const hunks = diff === null ? new Map() : parseHunks(diff);
    for (const c of mapped) {
      const h = hunks.get(c.path);
      const text = git(repo, ['show', `${base}:${c.path}`]);
      c.spans = !h || h.binary || text === null ? null : hunkSpans(text, h.hunks);
    }
  }
  return out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** A change's scope, or why it has none: the repository declares no scope, or the change cannot be read. */
export type ScopeResult =
  | { kind: 'scoped'; base: string; baseRef: string; decl: ScopeDecl; scope: Scope; on?: BuiltOn }
  | { kind: 'undeclared' }
  | { kind: 'unknown'; why: string };

/** In place of a base: a stacked task's own changes start where git does not tell (src/cut.ts), so its scope is unknown. */
export const NO_CUT = '';

/**
 * The scope of a commit (or the working tree, for head null) in repo,
 * against its merge base with baseRef. A base branch's tip on origin counts
 * as the base too, so a branch that started from origin's base (a task's
 * does, src/launch.ts branchStart), or merged it, ahead of a stale local
 * base, is measured from there: what origin merged since is not its change.
 *
 * Where the full check passed on a commit of the change and only docs changed
 * since, the scope is that of what changed since, and on names that run
 * (checkedSince); with whole, it is the whole change's all the same. ci:
 * where CI runs the full check, the commit it last passed on in full, which
 * serves as well when only the journal changed since.
 */
export function scopeFor(repo: string, head: string | null, baseRef: string, whole = false, ci: CiPass | null = null): ScopeResult {
  const tip = head ?? 'HEAD';
  if (baseRef === NO_CUT) return scopeDeclAt(repo, tip) === null ? { kind: 'undeclared' } : { kind: 'unknown', why: "git does not tell where the change's own commits start" };
  const has = (ref: string) => git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]) !== null;
  const onOrigin = `refs/remotes/origin/${baseRef}`;
  const refs = has(onOrigin) ? [baseRef, onOrigin].filter(has) : [baseRef];
  // With two refs, git takes the merge base with their union: the newer fork point when one contains the other.
  const base = git(repo, ['merge-base', tip, ...refs])?.trim();
  if (!base) {
    // Without a merge base there is no declaration to read either: one at the tip says the repository has one.
    const decl = scopeDeclAt(repo, tip);
    return decl === null ? { kind: 'undeclared' } : { kind: 'unknown', why: `no merge base of ${tip === 'HEAD' ? 'HEAD' : tip.slice(0, 12)} with ${baseRef}` };
  }
  const decl = scopeDeclAt(repo, base);
  if (decl === null) return { kind: 'undeclared' };
  if ('error' in decl) return { kind: 'unknown', why: decl.error };
  const changes = changesOf(repo, base, head, decl);
  if (!changes) return { kind: 'unknown', why: `cannot diff against ${baseRef}` };
  const unit = unitFilesAt(repo, head, decl);
  const since = whole || docsAlone(changes, decl) ? null : checkedSince(repo, head, base, decl, unit, ci);
  return { kind: 'scoped', base, baseRef, decl, ...(since ?? { scope: scopeOf(changes, decl, mapStateFor(repo, base, decl), unit) }) };
}

/**
 * What a change needs once the full check passed on an earlier commit of it
 * and only docs changed since, with that run; null when that is not so. The
 * nearest commit whose full check has a result decides: one that failed is
 * not built on, nor is one before it; nor is a commit's own full check, which
 * covers it as it is. The commit must contain the change's merge base, or
 * what the base brought since was never checked with it.
 */
function checkedSince(repo: string, head: string | null, base: string, decl: ScopeDecl, unit: string[], ci: CiPass | null): { scope: Scope; on: BuiltOn } | null {
  const common = commonGitDir(repo);
  if (!common) return null;
  for (const at of (git(repo, ['rev-list', '--topo-order', `${base}..${head ?? 'HEAD'}`]) ?? '').split('\n').filter(Boolean)) {
    // The runs that cover the full check: whole, on a clean tree.
    const s = standingFor(readChecks(common, at), { kind: 'full' });
    if (s.kind === 'failed' || (s.kind === 'passed' && at === head)) return null;
    const byCi = s.kind !== 'passed' && ci?.head === at && at !== head ? ci : null;
    if (s.kind !== 'passed' && !byCi) continue;
    if (git(repo, ['merge-base', '--is-ancestor', base, at]) === null) return null;
    const then = scopeDeclAt(repo, at);
    if (!then || 'error' in then) return null;
    const changes = changesOf(repo, at, head, decl);
    if (byCi && !changes?.every((c) => c.path.startsWith(`${JOURNAL}/`))) return null;
    const scope = changes && scopeSince(changes, decl, then, unit);
    return scope && { scope, on: { ...(byCi ? { ci: byCi } : { record: (s as { record: CheckRecord }).record }), changed: [...new Set(changes.map((c) => classOf(c.path, decl)!.name))] } };
  }
  return null;
}

/**
 * What a commit's change needs, for the lines about its check, measured
 * against its merge base with against (the base branch, or a commit of it,
 * named branch): null where the repository declares no scope; the full check
 * when it cannot be told. With whole, an earlier commit's full check is not
 * built on; ci: scopeFor's.
 */
export function needView(repo: string, head: string, against: string, branch = against, whole = false, ci: CiPass | null = null): NeedView | null {
  const r = scopeFor(repo, head, against, whole, ci);
  const baseRef = branch;
  if (r.kind === 'undeclared') return null;
  if (r.kind === 'unknown') return { need: { kind: 'full' }, baseRef, base: null, why: [`cannot tell what it needs: ${r.why}`] };
  return { need: r.scope.need, baseRef, base: r.base, why: reasonLines(r.scope.reasons), ...(r.on ? { on: r.on } : {}) };
}

/** A commit's standing for its need: only runs whose scope covers it count. Without a need (no scope is declared), only full runs. */
export function standingWith(repo: string, commit: string, nv: NeedView | null): CheckStanding {
  if (!nv) return standingOf(repo, commit);
  const common = commonGitDir(repo);
  return common ? standingFor(readChecks(common, commit), nv.need) : { kind: 'none' };
}

/** The PR status reads for its Check line: its number, and its head and its base branch's tip as last polled. */
export interface PolledPr {
  number: number;
  /** owner/name of the repository the PR is in. */
  repo: string;
  head: string | null;
  base: string | null;
  /** The branch the PR targets, as polled (baseRefName), whose tip base is; null until a poll reports it, when the task's base stands in. */
  baseRef?: string | null;
  polledAt: string | null;
  /** The head's Actions jobs as polled, for the line's CI part (ciSentence); none when left out. */
  ci?: CiJob[];
  /** The last run of CI that passed in full on any head of the PR; none when left out. */
  passed?: CiPass | null;
  /** The runs of CI asked for on the head and base as polled (askedFor); none when left out. */
  asked?: AskedFor;
  /** What a run Callboard asks for by itself waits for (retestLine); none when left out. */
  retest?: string | null;
}

/**
 * Whether an earlier pass of CI may spare a PR's head the wait for its own:
 * what changed between the two commits, and the head's latest recorded
 * check. Git is asked about the commits themselves (exactGit), which are what
 * a merge takes, and its failing to say counts as more than the journal
 * changing.
 */
function sparedBy(repo: string, passed: CiPass, head: string, at: string, base: string, ci: boolean): Spared {
  const names = git(repo, ['merge-base', '--is-ancestor', passed.head, head], exactGit()) === null ? null
    : git(repo, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', '--ignore-submodules=none', passed.head, head], exactGit());
  const files = names?.split('\0').filter(Boolean) ?? [];
  const common = commonGitDir(repo);
  const latest = (common ? readChecks(common, head) : []).sort((a, b) => (a.started_at < b.started_at ? 1 : -1))[0];
  const check = !latest ? { ok: false, words: 'no check of it is recorded' }
    : !latest.clean ? { ok: false, words: 'its latest check ran on a tree that was not clean' }
    : latest.result !== 'pass' ? { ok: false, words: `its latest check failed: ${describeRun(latest)}` }
    : latest.partial ? { ok: false, words: `its latest check left tests out: ${describeRun(latest)}` }
    : { ok: true, words: describeRun(latest) };
  // The check that would do: a quick one where it builds on the full check of the commit before (scopeFor), else what the whole change needs.
  const nv = check.ok ? null : polledNeed(needView(repo, head, at, base, false, ci ? passed : null), at);
  return { ...passed, command: nv ? needCommand('<task>', nv) : 'callboard check --task <task>', journalOnly: files.length > 0 && files.every((f) => f.startsWith(`${JOURNAL}/`)), check };
}

/**
 * Whether one more commit that changes only these files, which the commit's
 * change touches already, could take callboard check --quick, as scopeFor
 * will judge it: the change needs only the quick check as it is, or this
 * commit's full check passed and the files are ones a later commit builds on
 * it with (scopeSince).
 */
export function quickAfter(repo: string, commit: string, against: string, files: string[]): boolean {
  const r = scopeFor(repo, commit, against);
  if (r.kind !== 'scoped') return false;
  if (r.scope.need.kind === 'quick') return true;
  const then = scopeDeclAt(repo, commit);
  const changes = files.map((path): Change => ({ path, status: 'M', spans: null }));
  return standingOf(repo, commit).kind === 'passed' && then !== null && !('error' in then) && [r.decl, then].every((d) => docsAlone(changes, d));
}

const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * status's Check line for a pair task: what the change of the head a merge
 * would take needs, and the recorded check that covers it, judged against
 * the open PR's head and base as last polled (mergeCheckLine), or the branch
 * tip before there is a PR. Null when there is no head, or it declares no
 * check command and has no record. ci: who runs the full check (ciChoice in
 * src/prefs.ts), which the line says where CI was chosen.
 */
export function mergeCheck(repo: string, branch: string, taskBase: string, pr: PolledPr | null, choice: CiChoice = { kind: 'local' }): string | null {
  const line = mergeLine(repo, branch, taskBase, pr, choice.kind === 'ci');
  if (line === null || choice.kind === 'local') return line;
  return choice.kind === 'ci' ? `CI runs the full check here (check.full, ${choice.from}, since ${choice.since}). ${line}`
    : `check.full is ci (${choice.from}), but ${choice.why}: this machine runs the full check. ${line}`;
}

function mergeLine(repo: string, branch: string, taskBase: string, pr: PolledPr | null, byCi: boolean): string | null {
  const ok = (args: string[]) => git(repo, args) !== null;
  // A PR may target another branch than the task's base: its base is the branch it targets, as polled.
  const base = pr?.baseRef || taskBase;
  if (pr) {
    const head = pr.head && COMMIT_NAME.test(pr.head) ? pr.head : null;
    const at = pr.base && COMMIT_NAME.test(pr.base) ? pr.base : null;
    const known = at !== null && ok(['cat-file', '-e', `${at}^{commit}`]);
    // What the change needs is measured from the base as polled, the commit the PR's change is shown against, not from the
    // local branch, which may be ahead of it or behind; without that commit here, it cannot be told, so it is the full check.
    // An earlier full check is built on only for a head that contains that base: else what merges was never checked whole.
    const contained = head && at && known ? ok(['merge-base', '--is-ancestor', at, head]) : null;
    // CI's pass is built on only for the base it tested: a retarget to another that the head contains would else let the close alone be checked.
    const passed = byCi && pr.passed?.base === at ? pr.passed : null;
    const nv = !head ? null : known ? polledNeed(needView(repo, head, at!, base, !contained, passed), at!) : unknownNeed(repo, head, base, at);
    const standing = head ? standingWith(repo, head, nv) : { kind: 'none' as const };
    // A run someone asked for shows wherever it was asked for.
    if (!byCi && !pr.asked?.any && head && standing.kind === 'none' && !nv && !checkCommandAt(repo, head)) return null;
    const line = mergeCheckLine({ kind: 'pr', number: pr.number, repo: pr.repo, head, base: at, baseRef: base, polledAt: pr.polledAt, contained }, standing, nv, byCi);
    if (!head || !at) return line;
    const target: CiTarget = { number: pr.number, repo: pr.repo, head, base: at, baseRef: base };
    // One that was asked for and is the latest speaks for CI in place of the PR's own run.
    const decides = pr.asked?.decides;
    const ci = decides ? askedSentence(decides, target)
      : ciSentence(pr.ci ?? [], target, pr.passed ? sparedBy(repo, pr.passed, head, at, base, byCi) : null) ?? (byCi ? 'CI has not started on it as last polled.' : null);
    return [line, ci, ...(pr.asked?.also ?? []).map((r) => askedSentence(r, target)), pr.retest].filter(Boolean).join(' ');
  }
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])?.trim();
  if (!tip) return null;
  const nv = needView(repo, tip, base);
  const standing = standingWith(repo, tip, nv);
  if (!byCi && standing.kind === 'none' && !nv && !checkCommandAt(repo, tip)) return null;
  return mergeCheckLine({ kind: 'no-pr', tip }, standing, nv, byCi);
}

/**
 * Whether the Check line lets a lead merge the PR on a recorded check: one of
 * its head that covers its change, where the head contains the base as polled;
 * or, where its own run of CI has not ended (waiting), a pass of CI on the same
 * base before only the journal changed. For a repository whose full check CI runs.
 */
export function leadMayReuse(repo: string, head: string, at: string, base: string, passed: CiPass | null, waiting: boolean): boolean {
  if (git(repo, ['cat-file', '-e', `${at}^{commit}`]) === null) return false;
  const same = passed?.base === at ? passed : null;
  if (git(repo, ['merge-base', '--is-ancestor', at, head]) !== null && standingWith(repo, head, polledNeed(needView(repo, head, at, base, false, same), at)).kind === 'passed') return true;
  if (!same || !waiting || same.head === head) return false;
  const spared = sparedBy(repo, same, head, at, base, true);
  return spared.journalOnly && spared.check.ok;
}

/** A need measured from a PR's polled base, which it names as its branch at that commit. */
function polledNeed(nv: NeedView | null, at: string): NeedView | null {
  return nv && { ...nv, at };
}

/** The need of a PR head whose polled base is not in this repository: the full check, where the head declares a scope. */
function unknownNeed(repo: string, head: string, branch: string, at: string | null): NeedView | null {
  if (scopeDeclAt(repo, head) === null) return null;
  const why = at ? `${branch} at ${at.slice(0, 12)}, the PR's base as polled, is not in this repository (git fetch)` : 'the PR\'s base is not polled yet';
  return { need: { kind: 'full' }, baseRef: branch, base: null, why: [`cannot tell what it needs: ${why}`] };
}
