// What a change picks of the project's tests (test/pick.ts), read from git,
// the recorded checks, and the records of what each test ran (test/blocks.ts),
// for npm run test:changed and, where CI runs the full check, for the quick
// check (test/run.ts).
//
// The change is what differs, in the working tree, from the nearest commit of
// the branch with a recorded pass, so a commit's check runs what bears on it
// and not on the whole branch. A pass that was itself a pick covers what
// changed since the one before it, and its record names that commit
// (CheckRecord's from). Its name does not end in .test.ts, so the suite does
// not run it.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commonGitDir, readChecks } from '../src/check.ts';
import { type CheckRecord, checkStanding } from '../src/core/check.ts';
import { classOf, docsAlone, type ScopeDecl } from '../src/core/scope.ts';
import { changesOf } from '../src/scope.ts';
import { execFileSync } from '../src/spawn.ts';
import { type Areas, AREAS_FILE, asAreas } from './areas.ts';
import { type At, type FileRecord, HUNKS_ONLY, inOther, ranBlock, readFailed, readRecords, type TwoHunk, twoHunks } from './blocks.ts';
import { type Block, type Pick, pickLines, pickTests } from './pick.ts';
import { isTestFile } from './suite.ts';

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1024 ** 3 });
  } catch {
    return null;
  }
}

/** The areas the project declares in its working tree, or null when it declares none. */
export function areasIn(project: string): Areas | null {
  const at = join(project, AREAS_FILE);
  return existsSync(at) ? asAreas(readFileSync(at, 'utf8')) : null;
}

/** The commit a change is measured from, and the pass recorded for it; none for the merge base. */
export interface Start {
  commit: string;
  pass: CheckRecord | null;
}

/**
 * The nearest commit of the branch whose latest counted check passed, and
 * that contains the merge base, or else the merge base. again: a check of
 * HEAD itself, which picks what it did the first time.
 */
export function startOf(repo: string, base: string, again: boolean): Start {
  const common = commonGitDir(repo);
  const [head, ...rest] = (git(repo, ['rev-list', '--topo-order', `${base}..HEAD`]) ?? '').split('\n').filter(Boolean);
  for (const at of common && head ? [...(again ? [] : [head]), ...rest] : []) {
    const s = checkStanding(readChecks(common!, at));
    if (s.kind === 'passed' && git(repo, ['merge-base', '--is-ancestor', base, at]) !== null) return { commit: at, pass: s.record };
  }
  return { commit: base, pass: null };
}

export interface Changed {
  start: Start;
  pick: Pick;
  areas: Areas;
  /** Tests there are no records of. */
  unrecorded: number;
}

/** Whether V8 records the file, and its lines say something of the tests: not a test file, which only it runs. */
const recordable = (p: string) => /^(?:src|test)\/.*\.[cm]?[jt]s$/.test(p) && !isTestFile(p);

/** What changed in project since its last pass, and what that picks; null when git cannot say. */
export function pickChanged(o: { project: string; base: string; decl: ScopeDecl; areas: Areas; suite: string[]; named: string[]; cost: ReadonlyMap<string, number>; again: boolean }): Changed | null {
  const start = startOf(o.project, o.base, o.again);
  const changes = changesOf(o.project, start.commit, null, o.decl);
  const common = commonGitDir(o.project);
  if (!changes || !common) return null;
  const records = readRecords(common, o.suite);
  const docs = changes.filter((c) => classOf(c.path, o.decl)?.tests);
  const input = {
    paths: changes.map((c) => c.path), suite: o.suite, named: o.named, cost: o.cost, failed: readFailed(common, topOf(o.project)),
    docs: changes.length > 0 && docsAlone(changes, o.decl), docTests: [...new Set(docs.flatMap((c) => classOf(c.path, o.decl)!.tests!))],
    blocks: blocksOf(o.project, start.commit, changes.filter((c) => recordable(c.path)), records),
  };
  return { start, pick: pickTests(input, o.areas), areas: o.areas, unrecorded: o.suite.filter((f) => !records.has(f) && !o.areas.unrecorded.includes(f)).length };
}

/** The top of the checkout, as failures are kept by. */
export const topOf = (project: string) => git(project, ['rev-parse', '--show-toplevel'])?.trim() ?? project;

/** Each file's blob at a commit, or in the index of what HEAD has. */
export function blobsAt(repo: string, rev: string): Map<string, string> {
  return new Map((git(repo, ['ls-tree', '-r', '-z', '--full-tree', rev]) ?? '').split('\0').filter(Boolean).map((l) => [l.slice(l.indexOf('\t') + 1), l.split(/[ \t]/)[2]!]));
}

/** The changed blocks, each with the tests recorded to have run it, by the lines of the text the change is measured from. */
function blocksOf(repo: string, from: string, changes: { path: string; status: 'A' | 'M' | 'D' }[], records: ReturnType<typeof readRecords>): Block[] {
  if (!changes.length) return [];
  const old = changes.filter((c) => c.status !== 'A').map((c) => c.path);
  const hunks = old.length ? twoHunks(git(repo, [...HUNKS_ONLY, from, '--', ...old]) ?? '') : new Map<string, TwoHunk[]>();
  const blobs = blobsAt(repo, from);
  const between = new Map<string, TwoHunk[] | null>();
  /** Whether a record's text ran the lines, wherever they are in it. */
  const ran = (r: FileRecord | undefined, blob: string, at: At): boolean => {
    if (!r) return false;
    if (r.blob === blob) return ranBlock(r, at);
    const key = `${blob} ${r.blob}`;
    let h = between.get(key);
    if (h === undefined) {
      const diff = git(repo, [...HUNKS_ONLY, blob, r.blob]);
      // Two blobs differ: a diff that shows no hunk was not read, and says nothing of where a line is.
      const read = diff === null ? [] : [...twoHunks(diff).values()].flat();
      between.set(key, (h = read.length ? read : null));
    }
    const there = h && inOther(at, h);
    return !!there && ranBlock(r, there);
  };
  return changes.flatMap((c): Block[] => {
    if (c.status === 'A') return [{ path: c.path, at: 'new', tests: [] }];
    const mine = hunks.get(c.path);
    if (!mine) return [{ path: c.path, at: 'a diff that cannot be read', tests: [] }];
    return mine.map((h) => ({
      path: c.path,
      at: !h.count ? `after ${h.start}` : h.count === 1 ? `${h.start}` : `${h.start}-${h.start + h.count - 1}`,
      tests: [...records].filter(([, r]) => ran(r[c.path], blobs.get(c.path) ?? '', h)).map(([t]) => t),
    }));
  });
}

/** Where a pick starts, in words. */
export function startWords(s: Start, baseRef: string): string {
  const base = /^[0-9a-f]{40}/.test(baseRef) ? 'the merge base' : `the merge base with ${baseRef}`;
  return s.pass ? `${s.commit.slice(0, 12)}, which passed (${s.pass.command}, ${s.pass.finished_at})` : `${base}, ${s.commit.slice(0, 12)} (no commit since has a recorded pass)`;
}

/** A pick in lines, as its summary and --list show it. */
export function changedLines(c: Changed, cost: ReadonlyMap<string, number>): string[] {
  const files = [...c.pick.files.keys()];
  const unknown = files.filter((f) => !cost.has(f)).length;
  return [
    ...pickLines(c.pick, c.areas),
    ...(c.unrecorded ? [`tests with no record of what they run: ${c.unrecorded}`] : []),
    `cost: ${coreMinutes(files, cost)} core-minutes${unknown ? `, and ${unknown} file${unknown === 1 ? '' : 's'} whose cost is not known` : ''}`,
  ];
}

const coreMinutes = (files: string[], cost: ReadonlyMap<string, number>) => (files.reduce((sum, f) => sum + (cost.get(f) ?? 0), 0) / 60_000).toFixed(1);

/** The areas, a line each, for npm run test:area with no name. */
export function areaLines(d: Areas, cost: ReadonlyMap<string, number>): string[] {
  const wide = Math.max(...d.areas.map((a) => a.name.length));
  return d.areas.map((a) => `${a.name.padEnd(wide)}  ${a.tests.length} test files, ${coreMinutes(a.tests, cost)} core-minutes: ${a.about}`);
}
