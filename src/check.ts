// Recorded checks: `callboard check` runs the repository's check command in a
// checkout and records the run by commit: the author's evidence, which the
// reviewer of that commit judges in place of running tests.
//
// Each run is a JSON record beside its log, under the repository's common git
// directory (<common>/callboard-checks/<commit>/), where every worktree of
// the repository reads it: the author's submit, the reviewer, and the engine
// composing the review request. A lane binds that directory read-write
// (src/lanes.ts), and a launch outside a lane names it as writable to the
// harness's own sandbox (checksDirFor, src/launch.ts). The records are what
// an agent's session wrote, as a submission is.
//
// Sessions can write the directory, so nothing in it is trusted: Callboard
// opens only real directories and regular files with the names it gives
// them, never follows a link, and reads a bounded amount without blocking
// (the engine reads records inside its pass). Each directory is opened once
// (O_NOFOLLOW) and used through /proc/self/fd, so a link put in its place
// after the check is not followed, by a read, a write, or a removal.
import { spawn } from 'node:child_process';
import { execFileSync } from './spawn.ts';
import { withStdio } from './stdio.ts';
import { closeSync, constants, createWriteStream, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { nowIso, nowMs } from './clock.ts';
import { asPartial, NO_CHECK_COMMAND, checkEntryOf, standingFor, type CheckEntry, type CheckRecord, type CheckStanding, type PartialRun, wasStopped } from './core/check.ts';
import type { CiPass } from './core/ci.ts';
import { asCoverageMap, type CoverageMap, covers, type Need } from './core/scope.ts';

export const CHECKS_DIR = 'callboard-checks';

/** Runs and logs older than this are removed when a new run is recorded. */
const KEEP_MS = 14 * 24 * 3600 * 1000;

/** The largest record read back; a larger file is not a record Callboard wrote. */
const RECORD_MAX = 64 * 1024;

/** A commit directory's name: a full SHA-1 or SHA-256 object name. */
const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A run's files: <start ms>-<pid>.json and .log, the record's temp file while it is written, and the coverage map a full run writes. */
const RUN_FILE = /^\d+-\d+\.(?:json|log)$/;
const RUN_TEMP = /^\.\d+-\d+\.json\.tmp$/;

/** The coverage maps a full run records, by fingerprint (src/scope.ts): <common>/callboard-checks/coverage/<sha-256>.json. */
const MAPS_DIR = 'coverage';
const MAP_FILE = /^[0-9a-f]{64}\.json$/;
/** The largest report of what a run left out read back (asPartial keeps less of it). */
const PARTIAL_MAX = 4 * 1024 * 1024;
/** The largest map read back. */
const MAP_MAX = 64 * 1024 * 1024;

/** True when the path is a directory itself, not a link to one. */
function realDir(p: string): boolean {
  try {
    const st = lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * The text of a regular file of at most max bytes, or null: opened without
 * following a link and without blocking, so a FIFO or a device returns null
 * at once instead of stalling the reader.
 */
export function readRegular(p: string, max: number): string | null {
  let fd: number;
  try {
    fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > max) return null;
    const buf = Buffer.alloc(max + 1);
    let n = 0;
    for (let got = -1; got !== 0 && n <= max;) {
      got = readSync(fd, buf, n, buf.length - n, null);
      n += got;
    }
    return n > max ? null : buf.subarray(0, n).toString('utf8');
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** The repository's common git directory, as an absolute path, or null outside a repository. */
export function commonGitDir(cwd: string): string | null {
  return git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
}

/**
 * Runs fn with a path to the directory at p as it is when opened: the opened
 * descriptor under /proc/self/fd, which later lookups go through instead of
 * resolving p again. Null when p is not a real directory (a link, a file, or
 * absent).
 */
export function inDir<T>(p: string, fn: (at: string) => T): T | null {
  let fd: number;
  try {
    fd = openSync(p, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    return fn(`/proc/self/fd/${fd}`);
  } finally {
    closeSync(fd);
  }
}

/** The directory of a commit's runs. */
function commitDir(common: string, commit: string): string {
  return join(common, CHECKS_DIR, commit);
}

/** The check command the checkout at cwd declares in its working tree, and the file that declares it, or null. */
function checkEntryIn(top: string): CheckEntry | null {
  return checkEntryOf((f) => {
    try {
      return readFileSync(join(top, f), 'utf8');
    } catch {
      return null;
    }
  });
}

/** The check command a repository declares at a revision, and its file, or null. */
function checkEntryAt(repo: string, rev: string): CheckEntry | null {
  return checkEntryOf((f) => git(repo, ['show', `${rev}:${f}`]));
}

/**
 * The check command a repository declares at a revision, or null: what
 * `callboard check` would run on a checkout of that commit. Prompts about a
 * commit read it at that commit.
 */
export function checkCommandAt(repo: string, rev: string): string | null {
  return checkEntryAt(repo, rev)?.command ?? null;
}

/** The check command a task's repository declares on its branch, or at its base before the branch exists. */
export function taskCheckCommand(repo: string, branch: string, base: string): string | null {
  const onBranch = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return checkCommandAt(repo, onBranch ?? base);
}

/** Why the checkout's tree is not clean, or null: its uncommitted changes, tracked or not, ignored files aside. */
function uncommitted(cwd: string): string | null {
  const out = git(cwd, ['status', '--porcelain', '--untracked-files=normal']);
  if (out === null) return 'git status failed';
  const lines = out.split('\n').filter(Boolean);
  if (!lines.length) return null;
  const paths = lines.map((l) => l.slice(3));
  return `uncommitted changes: ${paths.slice(0, 3).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`;
}

/** A partial pass's result in its record. A Callboard from before partial runs reads only pass and fail, so it passes over the record, never taking it for a whole pass. */
const PARTIAL_PASS = 'partial';

/** The same for the pass of a run that left out unit and CLI files its change cannot break: a Callboard from before such runs would count it for a change that needs them. */
const NARROW_PASS = 'narrow';

/** The same for the pass of a run that leaves the rest to CI: a Callboard from before would spare a merge the wait for CI on it, whatever changed. */
const TO_CI_PASS = 'rest-to-ci';
const toCi = (r: { scope?: Need }) => r.scope?.kind === 'quick' && r.scope.ci === true;
const leftOf = (r: { scope?: Need }) => (r.scope?.kind === 'quick' ? r.scope.left : undefined);

/** A run as its record file holds it. */
function encoded(r: CheckRecord): object {
  if (r.result !== 'pass') return r;
  return r.partial ? { ...r, result: PARTIAL_PASS } : toCi(r) ? { ...r, result: TO_CI_PASS } : leftOf(r) ? { ...r, result: NARROW_PASS } : r;
}

/** A record file's run, its fields still unchecked. One that says anything of being partial is: never read as a whole run. */
function decoded(j: unknown): CheckRecord {
  const r = j as Omit<CheckRecord, 'result'> & { result: string };
  // What it left out decides what it covers: a record that does not say it in a list is no record (its result stays unread).
  if (leftOf(r) !== undefined && !isPaths(leftOf(r))) return { ...r, result: 'unreadable' } as unknown as CheckRecord;
  // A run that was stopped says nothing of the commit, nor does one recorded as failed before runs were told apart: its result stays unread.
  if (r.result === 'fail' && wasStopped(r as { exit: number | null; signal: string | null })) return { ...r, result: 'stopped' } as CheckRecord;
  if (r.result === TO_CI_PASS && r.partial === undefined && toCi(r)) return { ...r, result: 'pass' } as CheckRecord;
  if (r.result === NARROW_PASS && r.partial === undefined && leftOf(r)) return { ...r, result: 'pass' } as CheckRecord;
  if (r.result !== PARTIAL_PASS && r.partial === undefined) return r as CheckRecord;
  return { ...r, result: r.result === PARTIAL_PASS ? 'pass' : r.result, partial: asPartial(r.partial) } as CheckRecord;
}

/** Every recorded run of a commit in the repository whose common git directory is given. Anything else in the directory is skipped. */
export function readChecks(common: string, commit: string): CheckRecord[] {
  if (!COMMIT_NAME.test(commit)) return [];
  return inDir(join(common, CHECKS_DIR), (root) => inDir(join(root, commit), (dir) => {
    let names: string[];
    try {
      names = readdirSync(dir).filter((n) => RUN_FILE.test(n) && n.endsWith('.json'));
    } catch {
      return [];
    }
    const out: CheckRecord[] = [];
    for (const n of names) {
      const text = readRegular(join(dir, n), RECORD_MAX);
      if (text === null) continue;
      try {
        const r = decoded(JSON.parse(text));
        // Only a record of this commit, with the fields a reader relies on.
        if (r.commit !== commit || typeof r.clean !== 'boolean' || (r.result !== 'pass' && r.result !== 'fail') || typeof r.started_at !== 'string' || typeof r.command !== 'string') continue;
        // What names no commit is no start of a pick.
        if (r.from !== undefined && !(typeof r.from === 'string' && COMMIT_NAME.test(r.from))) delete r.from;
        out.push(r);
      } catch {
        /* not a record */
      }
    }
    return out;
  }) ?? []) ?? [];
}

/** The tasks whose full check CI runs (check.full), for callboard check and submit, which run where Callboard's database cannot be read. */
const CI_TASKS = 'ci-tasks.json';
const CI_TASKS_MAX = 256 * 1024;

/** Each such task by ID, with the commit CI last passed on in full. */
export type CiTasks = Record<string, { passed: CiPass | null }>;

/**
 * The tasks a pass last listed (writeCiTasks). A session can write the file,
 * so what it says decides only what callboard check runs and how submit words
 * it: whether CI decides a merge, or opens the PR body's question, is read
 * from the database.
 */
export function readCiTasks(common: string): CiTasks {
  const text = inDir(join(common, CHECKS_DIR), (dir) => readRegular(join(dir, CI_TASKS), CI_TASKS_MAX));
  if (!text) return {};
  let j: unknown;
  try {
    j = JSON.parse(text);
  } catch {
    return {};
  }
  const passOf = (v: unknown): CiPass | null => {
    const p = v as Partial<CiPass> | null;
    return typeof p?.head === 'string' && COMMIT_NAME.test(p.head) && typeof p.base === 'string' && COMMIT_NAME.test(p.base) && typeof p.run === 'string' && /^\d+$/.test(p.run)
      ? { head: p.head, base: p.base, run: p.run } : null;
  };
  return Object.fromEntries(Object.entries((j ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null && typeof v === 'object').map(([id, v]) => [id, { passed: passOf((v as { passed?: unknown }).passed) }]));
}

/** Lists the tasks, replacing the list; none leaves no file. The directory is made for the first. */
export const writeCiTasks = (common: string, tasks: CiTasks): void => writeListed(common, CI_TASKS, tasks);

function writeListed(common: string, file: string, tasks: Record<string, unknown>): void {
  const root = join(common, CHECKS_DIR);
  if (Object.keys(tasks).length) mkdirSync(root, { recursive: true });
  inDir(root, (dir) => {
    if (!Object.keys(tasks).length) return rmSync(join(dir, file), { force: true });
    const tmp = join(dir, `.${file}.${process.pid}.tmp`);
    rmSync(tmp, { force: true });
    writeFileSync(tmp, `${JSON.stringify(tasks)}\n`, { flag: 'wx' });
    renameSync(tmp, join(dir, file));
  });
}

const STACKS = 'stacks.json';

/** Each stacked task by ID: its base, and the commits known of the tasks it stood on, of which one is its cut (src/cut.ts). */
export type Stacks = Record<string, { base: string; known: string[] }>;

/** The stacked tasks a pass last listed, read as the CI tasks are, and trusted as little. */
export function readStacks(common: string): Stacks {
  const text = inDir(join(common, CHECKS_DIR), (dir) => readRegular(join(dir, STACKS), CI_TASKS_MAX));
  try {
    return Object.fromEntries(Object.entries(JSON.parse(text ?? '{}') as Record<string, { base?: unknown; known?: unknown } | null>).flatMap(([id, v]) =>
      (typeof v?.base === 'string' && !v.base.startsWith('-') && Array.isArray(v.known) ? [[id, { base: v.base, known: v.known.filter((c): c is string => typeof c === 'string' && COMMIT_NAME.test(c)) }]] : [])));
  } catch {
    return {};
  }
}

export const writeStacks = (common: string, stacks: Stacks): void => writeListed(common, STACKS, stacks);

/** Every recorded run in the repository whose common git directory is given, of any commit. */
export function allChecks(common: string): CheckRecord[] {
  const commits = inDir(join(common, CHECKS_DIR), (root) => readdirSync(root).filter((c) => COMMIT_NAME.test(c))) ?? [];
  return commits.flatMap((c) => readChecks(common, c));
}

/** A commit's standing for the full check in a repository, read where any of its checkouts is (repo); none outside a repository. */
export function standingOf(repo: string, commit: string): CheckStanding {
  const common = commonGitDir(repo);
  // Where no scope is declared the check is the full one, so only a full run counts; a record from before scopes were recorded is one.
  return common ? standingFor(readChecks(common, commit), { kind: 'full' }) : { kind: 'none' };
}

/** The coverage map recorded for a fingerprint, or null when none is, or the file is not one. */
export function readCoverageMap(common: string, fp: string): CoverageMap | null {
  if (!/^[0-9a-f]{64}$/.test(fp)) return null;
  return inDir(join(common, CHECKS_DIR), (root) => inDir(join(root, MAPS_DIR), (dir) => {
    const text = readRegular(join(dir, `${fp}.json`), MAP_MAX);
    if (text === null) return null;
    try {
      const m = asCoverageMap(JSON.parse(text));
      return m && (m.fingerprint === undefined || m.fingerprint === fp) ? m : null;
    } catch {
      return null;
    }
  }) ?? null) ?? null;
}

/**
 * Keeps the map a full run wrote (text) as the map of its fingerprint, with
 * the commit it was recorded on; returns false when the text is not a map.
 * Through the checks directory as opened, as a run's files are.
 */
function storeCoverageMap(rootAt: string, commit: string, fp: string, text: string): boolean {
  let m: CoverageMap | null;
  try {
    m = asCoverageMap(JSON.parse(text));
  } catch {
    m = null;
  }
  if (!m) return false;
  try {
    mkdirSync(join(rootAt, MAPS_DIR));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return false;
  }
  return inDir(join(rootAt, MAPS_DIR), (dir) => {
    const tmp = join(dir, `.${fp}.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify({ ...m, commit, fingerprint: fp }), { flag: 'wx' });
    renameSync(tmp, join(dir, `${fp}.json`));
    return true;
  }) ?? false;
}

/**
 * Removes runs and logs older than KEEP_MS, and commit directories left
 * empty. Only real commit directories and run files are touched, each
 * through the directory as opened (inDir), so a link never leads the removal
 * elsewhere; a directory is removed only while it is empty, so a run started
 * meanwhile keeps its files.
 */
function prune(common: string): void {
  const cutoff = nowMs() - KEEP_MS;
  inDir(join(common, CHECKS_DIR), (root) => {
    let commits: string[];
    try {
      commits = readdirSync(root).filter((c) => COMMIT_NAME.test(c));
    } catch {
      return;
    }
    inDir(join(root, MAPS_DIR), (dir) => {
      try {
        for (const f of readdirSync(dir)) {
          if (!MAP_FILE.test(f) && !/^\.[0-9a-f]{64}\.\d+\.tmp$/.test(f)) continue;
          const st = lstatSync(join(dir, f));
          if (st.isFile() && st.mtimeMs < cutoff) rmSync(join(dir, f));
        }
      } catch {
        /* removed meanwhile */
      }
    });
    for (const c of commits) {
      inDir(join(root, c), (dir) => {
        try {
          for (const f of readdirSync(dir)) {
            if (!RUN_FILE.test(f) && !RUN_TEMP.test(f)) continue;
            const p = join(dir, f);
            const st = lstatSync(p);
            if (st.isFile() && st.mtimeMs < cutoff) rmSync(p);
          }
        } catch {
          /* removed meanwhile */
        }
      });
      try {
        // rmdir never follows a link in the last place: a link there fails, as a directory with files does.
        rmdirSync(join(root, c));
      } catch {
        /* not empty, or not a directory */
      }
    }
  });
}

/**
 * The directory a launch names as writable to the harness's sandbox, so its
 * session can record checks: made if missing (unless make is false, for a
 * preview). Null outside a repository, or
 * when something other than a real directory is in its place.
 */
export function checksDirFor(repo: string, opts: { make: boolean } = { make: true }): string | null {
  const common = commonGitDir(repo);
  if (!common) return null;
  const root = join(common, CHECKS_DIR);
  // plan shows the launch without making anything.
  if (!opts.make) return root;
  try {
    mkdirSync(root, { recursive: true });
  } catch {
    return null;
  }
  return realDir(root) ? root : null;
}

export interface CheckRun {
  cwd: string;
  task: string | null;
  by: string | null;
  /** Each chunk of the command's output, besides the log: the terminal, normally. */
  echo: (chunk: Buffer) => void;
  /**
   * Run the repository's quick command with these end-to-end files, which
   * the scope of the commit's change gives (src/scope.ts), instead of the
   * full check: the command check-scope.json declares at the merge base.
   * base is that merge base; baseRef what it was planned against, which
   * the runner gets as CALLBOARD_CHECK_BASE so it measures the same scope.
   * left is the unit and CLI files the scope leaves out; the record holds
   * those the runner says it left out (CALLBOARD_CHECK_LEFT), as one that
   * says nothing ran them all. ci: the change needs the full check, which
   * CI runs, and e2e is what the author named.
   *
   * picks, where the command picks its own files (ScopeDecl's picks): what
   * the change needs, which leaves nothing to CI when the pick covers it.
   * The record then holds the end-to-end files the runner says it ran and
   * the commit it picked from (CALLBOARD_CHECK_PICK). named is every file
   * the author named, unit and CLI files too.
   */
  quick?: { command: string; e2e: string[]; left?: string[]; ci?: true; picks?: Need; named?: string[]; base: string; baseRef: string };
  /** For a full run: the fingerprint of the commit's code, under which a coverage map the run writes is kept. */
  map?: { fingerprint: string };
}

/** The commit and log a run is about to use, before it starts. */
export interface CheckStart {
  commit: string;
  command: string;
  log: string;
  scope: Need;
}

/** A path as one shell word. */
const shellWord = (s: string) => (/^[\w./@%+=:,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * Runs the checkout's check command and records the run. Throws, before
 * running anything, outside a repository or when the repository declares no
 * command. The returned promise settles once the record is written.
 */
export function runCheck(o: CheckRun, started: (s: CheckStart) => void): Promise<CheckRecord> {
  const cwd = resolve(o.cwd);
  const common = commonGitDir(cwd);
  const commit = git(cwd, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
  if (!common || !commit) throw new Error(`${cwd} is not inside a git repository with a commit checked out; run callboard check in your worktree`);
  const top = toplevel(cwd);
  // What runs is what the checkout declares; it counts for the commit only if the commit declares the same, in the same file.
  // A quick run's command is the one check-scope.json declares at the merge base, as git has it, so no checkout file decides it.
  const entry = o.quick ? { command: [o.quick.command, ...(o.quick.named ?? o.quick.e2e).map(shellWord)].join(' '), file: 'check-scope.json' } : checkEntryIn(top);
  if (!entry) throw new Error(`the repository at ${top} ${NO_CHECK_COMMAND}`);
  const declared = o.quick ? entry : checkEntryAt(top, commit);
  const differs = declared?.file === entry.file && declared.command === entry.command ? null
    : `the command came from ${entry.file} in the checkout, ${declared ? `but commit ${commit.slice(0, 12)} declares \`${declared.command}\` in ${declared.file}` : `which commit ${commit.slice(0, 12)} does not declare`} (a file git ignores or does not track decides it)`;
  const scope: Need = o.quick ? { kind: 'quick', e2e: [...o.quick.e2e], ...(o.quick.left?.length ? { left: [...o.quick.left] } : {}), ...(o.quick.ci ? { ci: true } : {}) } : { kind: 'full' };
  const root = join(common, CHECKS_DIR);
  const dir = commitDir(common, commit);
  const notDir = (d: string) => new Error(`${d} is not a directory (a link or a file is in its place); remove it and run callboard check again`);
  const openDir = (d: string) => openSync(d, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  // The root is made, then opened without following a link; the commit's directory is made and opened through it, as readChecks reads them.
  try {
    mkdirSync(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`cannot make ${root}: ${(e as Error).message}`);
  }
  let rootFd: number;
  try {
    rootFd = openDir(root);
  } catch {
    throw notDir(root);
  }
  // The run's directory, held open for the run: its files are written through it (see inDir), never through a path that could have changed.
  let dirFd: number;
  try {
    const under = join(`/proc/self/fd/${rootFd}`, commit);
    try {
      mkdirSync(under);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`cannot make ${dir}: ${(e as Error).message}`);
    }
    try {
      dirFd = openDir(under);
    } catch {
      throw notDir(dir);
    }
  } finally {
    closeSync(rootFd);
  }
  const at = `/proc/self/fd/${dirFd}`;
  const startMs = nowMs();
  const startedAt = nowIso();
  const stem = `${startMs}-${process.pid}`;
  const log = join(dir, `${stem}.log`);
  const before = uncommitted(top);
  let out: ReturnType<typeof createWriteStream>;
  try {
    // wx: a new file, never one already there.
    out = createWriteStream('', { fd: openSync(join(at, `${stem}.log`), 'wx') });
  } catch (e) {
    closeSync(dirFd);
    throw e;
  }
  // What the command reports goes in files of a directory of this run's own (mode 0700, made here, never the shared check
  // store). A run that left tests out says which (PartialRun). A full run's test runner writes the coverage map, if it maps
  // coverage (test/run.ts), which is kept only from a passing run on a clean tree that left nothing out, stored through the
  // held root like the run's other files.
  let reports: string;
  try {
    reports = mkdtempSync(join(tmpdir(), 'callboard-check-'));
  } catch (e) {
    closeSync(dirFd);
    out.end();
    throw e;
  }
  const partialOut = join(reports, 'partial.json');
  const leftOut = join(reports, 'left.json');
  const pickOut = o.quick?.picks ? join(reports, 'pick.json') : null;
  const mapOut = o.map ? join(reports, 'map.json') : null;
  started({ commit, command: entry.command, log, scope });
  return new Promise((done, fail) => {
    const finish = (e: unknown, r?: CheckRecord) => {
      try {
        closeSync(dirFd);
      } catch {
        /* closed */
      }
      if (r) done(r);
      else fail(e);
    };
    // A quick run's runner measures the scope again, for its summary and its files: against the base this run was planned from.
    // Its Node processes load src/stdio.ts first, so what they print reaches this pipe inside an agent's sandbox too.
    const env = withStdio({ ...process.env, CALLBOARD_CHECK_PARTIAL: partialOut, CALLBOARD_CHECK_LEFT: leftOut, ...(pickOut ? { CALLBOARD_CHECK_PICK: pickOut } : {}), ...(mapOut ? { CALLBOARD_COVERAGE_MAP: mapOut } : o.quick ? { CALLBOARD_CHECK_BASE: o.quick.baseRef, ...(o.task ? { CALLBOARD_TASK: o.task } : {}) } : {}) });
    const child = spawn('sh', ['-c', entry.command], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'], env });
    const take = (chunk: Buffer) => {
      out.write(chunk);
      o.echo(chunk);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => {
      out.end();
      finish(e);
    });
    child.on('close', (code, signal) => {
      out.end(() => {
        const head = git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
        const after = uncommitted(top);
        const unclean = before ? `before the run, ${before}` : head !== commit ? `HEAD moved to ${head?.slice(0, 12) ?? 'nothing'} during the run` : after ? `after the run, ${after}` : differs;
        let map: string | null = null;
        const left = leftAt(leftOut);
        // A report of what it left out that cannot be read: something was, so the run is partial.
        const partial = partialAt(partialOut) ?? (left === 'unreadable' ? asPartial(null) : null);
        const pick = pickOut ? pickAt(pickOut) : null;
        const quick: Need = { kind: 'quick', e2e: pick?.e2e ?? [...(o.quick?.e2e ?? [])], ...(Array.isArray(left) && left.length ? { left } : {}) };
        const ran: Need = !o.quick ? scope : o.quick.ci && !(o.quick.picks && covers(quick, o.quick.picks)) ? { ...quick, ci: true } : quick;
        if (mapOut) {
          const text = readRegular(mapOut, MAP_MAX);
          if (text !== null && code === 0 && unclean === null && !partial && o.map) {
            try {
              const fp = o.map.fingerprint;
              if (inDir(root, (rootAt) => storeCoverageMap(rootAt, commit, fp, text))) map = fp;
            } catch {
              /* not kept: the next full run records one */
            }
          }
        }
        try {
          rmSync(reports, { recursive: true, force: true });
        } catch {
          /* gone */
        }
        const record: CheckRecord = {
          commit, clean: unclean === null, unclean, result: code === 0 ? 'pass' : wasStopped({ exit: code, signal }) ? 'stopped' : 'fail', exit: code, signal: signal ?? null, command: entry.command,
          started_at: startedAt, finished_at: nowIso(), duration_ms: nowMs() - startMs, log, task: o.task, by: o.by, scope: ran, ...(partial ? { partial } : {}),
          ...(o.quick ? { base: o.quick.base } : {}), ...(pick ? { from: pick.from } : {}), ...(o.map ? { map } : {}),
        };
        try {
          const tmp = join(at, `.${stem}.json.tmp`);
          writeFileSync(tmp, `${JSON.stringify(encoded(record), null, 2)}\n`, { flag: 'wx' });
          renameSync(tmp, join(at, `${stem}.json`));
          prune(common);
          finish(null, record);
        } catch (e) {
          finish(e);
        }
      });
    });
  });
}

/** What a run's command said it left out, or null when it said nothing. Whatever is there but cannot be read still says it left something out. */
function partialAt(p: string): PartialRun | null {
  if (!lstatSync(p, { throwIfNoEntry: false })) return null;
  try {
    return asPartial(JSON.parse(readRegular(p, PARTIAL_MAX) ?? 'null'));
  } catch {
    return asPartial(null);
  }
}

/** The unit and CLI files a quick run says it left out, as its change cannot break them: none when it says nothing. */
function leftAt(p: string): string[] | 'unreadable' {
  if (!lstatSync(p, { throwIfNoEntry: false })) return [];
  try {
    const j = JSON.parse(readRegular(p, RECORD_MAX / 2) ?? 'null') as unknown;
    return isPaths(j) ? j : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/** The commit a run says it picked its files from, and the end-to-end files it ran; null when it says no such thing. */
function pickAt(p: string): { from: string; e2e: string[] } | null {
  try {
    const j = JSON.parse(readRegular(p, RECORD_MAX / 2) ?? 'null') as { from?: unknown; e2e?: unknown } | null;
    return typeof j?.from === 'string' && COMMIT_NAME.test(j.from) && isPaths(j.e2e) ? { from: j.from, e2e: j.e2e } : null;
  } catch {
    return null;
  }
}

const isPaths = (j: unknown): j is string[] => Array.isArray(j) && j.every((f) => typeof f === 'string');

/** The top of the checkout at cwd. */
function toplevel(cwd: string): string {
  return git(cwd, ['rev-parse', '--show-toplevel']) ?? cwd;
}
