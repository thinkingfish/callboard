// Recorded checks: `callboard check` runs the repository's check command in a
// checkout and records the run by commit, so a reviewer of that commit need
// not run the full suite again.
//
// Each run is a JSON record beside its log, under the repository's common git
// directory (<common>/callboard-checks/<commit>/), where every worktree of
// the repository reads it: the author's submit, the reviewer, and the engine
// composing the review request. A lane binds that directory read-write
// (src/lanes.ts), and a launch outside a lane names it as writable to the
// harness's own sandbox (checksDirFor, src/launch.ts). The records are what
// an agent's session wrote, as a submission is: the reviewer is told to rerun
// the suite when it doubts one.
//
// Sessions can write the directory, so its readers trust nothing in it: they
// open only real directories and regular files with the names Callboard
// gives them, never follow a link, and read a bounded amount without
// blocking (the engine reads records inside its pass).
import { spawn, execFileSync } from 'node:child_process';
import { closeSync, constants, createWriteStream, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nowIso, nowMs } from './clock.ts';
import { NO_CHECK_COMMAND, checkCommandOf, checkStanding, mergeCheckLine, type CheckRecord, type CheckStanding } from './core/check.ts';

export const CHECKS_DIR = 'callboard-checks';

/** Runs and logs older than this are removed when a new run is recorded. */
const KEEP_MS = 14 * 24 * 3600 * 1000;

/** The largest record read back; a larger file is not a record Callboard wrote. */
const RECORD_MAX = 64 * 1024;

/** A commit directory's name: a full SHA-1 or SHA-256 object name. */
const COMMIT_NAME = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** A run's files: <start ms>-<pid>.json and .log, and the record's temp file while it is written. */
const RUN_FILE = /^\d+-\d+\.(?:json|log)$/;
const RUN_TEMP = /^\.\d+-\d+\.json\.tmp$/;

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
function readRegular(p: string, max: number): string | null {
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

/** The directory of a commit's runs. */
function commitDir(common: string, commit: string): string {
  return join(common, CHECKS_DIR, commit);
}

/** The check command the checkout at cwd declares in its working tree, or null. */
export function checkCommandIn(cwd: string): string | null {
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  const read = (f: string) => {
    try {
      return readFileSync(join(top, f), 'utf8');
    } catch {
      return null;
    }
  };
  return checkCommandOf({ packageJson: read('package.json'), makefile: MAKEFILES.map(read).find((x) => x !== null) ?? null });
}

/** The makefile GNU make reads when none is named: the first of these that exists. */
const MAKEFILES = ['GNUmakefile', 'makefile', 'Makefile'];

/**
 * The check command a repository declares at a revision, or null: what
 * `callboard check` would run on a checkout of that commit. Prompts about a
 * commit read it at that commit.
 */
export function checkCommandAt(repo: string, rev: string): string | null {
  const show = (f: string) => git(repo, ['show', `${rev}:${f}`]);
  return checkCommandOf({ packageJson: show('package.json'), makefile: MAKEFILES.map(show).find((x) => x !== null) ?? null });
}

/** The check command a task's repository declares on its branch, or at its base before the branch exists. */
export function taskCheckCommand(repo: string, branch: string, base: string): string | null {
  const onBranch = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  return checkCommandAt(repo, onBranch ?? base);
}

/**
 * status's Check line for a pair task: the head a merge would take (the open
 * PR's head as last polled, else the branch tip) and whether the lead's check
 * before merging can reuse its recorded run. The base is origin's when the
 * repository has it, as a merge on GitHub takes it, else the local branch.
 * Null when there is no head, or the head declares no check command and has
 * no record.
 */
export function mergeCheck(repo: string, branch: string, base: string, prHead: { number: number; oid: string } | null): string | null {
  const tip = git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  const head = prHead ? { commit: prHead.oid, what: `PR #${prHead.number}'s head` } : tip ? { commit: tip, what: 'branch tip' } : null;
  if (!head || !COMMIT_NAME.test(head.commit)) return null;
  const standing = standingOf(repo, head.commit);
  if (standing.kind === 'none' && !checkCommandAt(repo, head.commit)) return null;
  const remote = git(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${base}^{commit}`]);
  const local = remote ? null : git(repo, ['rev-parse', '--verify', '--quiet', `${base}^{commit}`]);
  const baseCommit = remote ?? local;
  const at = baseCommit
    ? { ref: remote ? `origin/${base}` : base, commit: baseCommit, contained: git(repo, ['merge-base', '--is-ancestor', baseCommit, head.commit]) !== null }
    : null;
  return mergeCheckLine(head, standing, at);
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

/** Every recorded run of a commit in the repository whose common git directory is given. Anything else in the directory is skipped. */
export function readChecks(common: string, commit: string): CheckRecord[] {
  if (!COMMIT_NAME.test(commit) || !realDir(join(common, CHECKS_DIR))) return [];
  const dir = commitDir(common, commit);
  if (!realDir(dir)) return [];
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
      const r = JSON.parse(text) as CheckRecord;
      // Only a record of this commit, with the fields a reader relies on.
      if (r.commit !== commit || typeof r.clean !== 'boolean' || (r.result !== 'pass' && r.result !== 'fail') || typeof r.started_at !== 'string' || typeof r.command !== 'string') continue;
      out.push(r);
    } catch {
      /* not a record */
    }
  }
  return out;
}

/** A commit's standing in a repository, read where any of its checkouts is (repo); none outside a repository. */
export function standingOf(repo: string, commit: string): CheckStanding {
  const common = commonGitDir(repo);
  return common ? checkStanding(readChecks(common, commit)) : { kind: 'none' };
}

/**
 * Removes runs and logs older than KEEP_MS, and commit directories left
 * empty. Only real commit directories and run files are touched: a link is
 * never followed, and a directory is removed only while it is empty, so a run
 * started meanwhile keeps its files.
 */
function prune(common: string): void {
  const root = join(common, CHECKS_DIR);
  if (!realDir(root)) return;
  const cutoff = nowMs() - KEEP_MS;
  let commits: string[];
  try {
    commits = readdirSync(root).filter((c) => COMMIT_NAME.test(c));
  } catch {
    return;
  }
  for (const c of commits) {
    const dir = join(root, c);
    if (!realDir(dir)) continue;
    try {
      for (const f of readdirSync(dir)) {
        if (!RUN_FILE.test(f) && !RUN_TEMP.test(f)) continue;
        const p = join(dir, f);
        const st = lstatSync(p);
        if (st.isFile() && st.mtimeMs < cutoff) rmSync(p);
      }
      rmdirSync(dir);
    } catch {
      /* not empty, or removed meanwhile */
    }
  }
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
}

/** The commit and log a run is about to use, before it starts. */
export interface CheckStart {
  commit: string;
  command: string;
  log: string;
}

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
  const command = checkCommandIn(cwd);
  if (!command) throw new Error(`the repository at ${toplevel(cwd)} ${NO_CHECK_COMMAND}`);
  const top = toplevel(cwd);
  const dir = commitDir(common, commit);
  // Each level is made here and must be a real directory: a link in its place would put the files elsewhere.
  for (const d of [join(common, CHECKS_DIR), dir]) {
    try {
      mkdirSync(d);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw new Error(`cannot make ${d}: ${(e as Error).message}`);
    }
    if (!realDir(d)) throw new Error(`${d} is not a directory (a link or a file is in its place); remove it and run callboard check again`);
  }
  const startMs = nowMs();
  const startedAt = nowIso();
  const stem = `${startMs}-${process.pid}`;
  const log = join(dir, `${stem}.log`);
  const before = uncommitted(top);
  // wx: a new file, never one already there (or a link someone left in its place).
  const out = createWriteStream('', { fd: openSync(log, 'wx') });
  started({ commit, command, log });
  return new Promise((done, fail) => {
    const child = spawn('sh', ['-c', command], { cwd: top, stdio: ['ignore', 'pipe', 'pipe'] });
    const take = (chunk: Buffer) => {
      out.write(chunk);
      o.echo(chunk);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (e) => {
      out.end();
      fail(e);
    });
    child.on('close', (code, signal) => {
      out.end(() => {
        const head = git(top, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
        const after = uncommitted(top);
        const unclean = before ? `before the run, ${before}` : head !== commit ? `HEAD moved to ${head?.slice(0, 12) ?? 'nothing'} during the run` : after ? `after the run, ${after}` : null;
        const record: CheckRecord = {
          commit, clean: unclean === null, unclean, result: code === 0 ? 'pass' : 'fail', exit: code, signal: signal ?? null, command,
          started_at: startedAt, finished_at: nowIso(), duration_ms: nowMs() - startMs, log, task: o.task, by: o.by,
        };
        try {
          const tmp = join(dir, `.${stem}.json.tmp`);
          writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' });
          renameSync(tmp, join(dir, `${stem}.json`));
          prune(common);
          done(record);
        } catch (e) {
          fail(e);
        }
      });
    });
  });
}

/** The top of the checkout at cwd. */
function toplevel(cwd: string): string {
  return git(cwd, ['rev-parse', '--show-toplevel']) ?? cwd;
}
