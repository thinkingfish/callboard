// Recorded checks: `callboard check` runs the repository's check command in a
// checkout and records the run by commit, so a reviewer of that commit need
// not run the full suite again.
//
// Each run is a JSON record beside its log, under the repository's common git
// directory (<common>/callboard-checks/<commit>/), where every worktree of
// the repository reads it: the author's submit, the reviewer, and the engine
// composing the review request. A lane binds that directory read-write
// (src/lanes.ts). The records are what an agent's session wrote, as a
// submission is: the reviewer is told to rerun the suite when it doubts one.
import { spawn, execFileSync } from 'node:child_process';
import { createWriteStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { nowIso, nowMs } from './clock.ts';
import { NO_CHECK_COMMAND, checkCommandOf, checkStanding, type CheckRecord, type CheckStanding } from './core/check.ts';

export const CHECKS_DIR = 'callboard-checks';

/** Runs and logs older than this are removed when a new run is recorded. */
const KEEP_MS = 14 * 24 * 3600 * 1000;

/** The largest record read back; a larger file is not a record Callboard wrote. */
const RECORD_MAX = 64 * 1024;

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
  return checkCommandOf({ packageJson: read('package.json'), makefile: read('Makefile') ?? read('makefile') ?? read('GNUmakefile') });
}

/** The check command a repository declares at a revision, or null (for briefings, which Callboard writes outside any checkout). */
export function checkCommandAt(repo: string, rev: string): string | null {
  const show = (f: string) => git(repo, ['show', `${rev}:${f}`]);
  return checkCommandOf({ packageJson: show('package.json'), makefile: show('Makefile') ?? show('makefile') ?? show('GNUmakefile') });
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

/** Every recorded run of a commit in the repository whose common git directory is given. Unreadable files are skipped. */
export function readChecks(common: string, commit: string): CheckRecord[] {
  const dir = commitDir(common, commit);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
  } catch {
    return [];
  }
  const out: CheckRecord[] = [];
  for (const n of names) {
    try {
      const p = join(dir, n);
      if (statSync(p).size > RECORD_MAX) continue;
      const r = JSON.parse(readFileSync(p, 'utf8')) as CheckRecord;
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

/** Removes runs and logs older than KEEP_MS, and commit directories left empty. */
function prune(common: string): void {
  const root = join(common, CHECKS_DIR);
  const cutoff = nowMs() - KEEP_MS;
  let commits: string[];
  try {
    commits = readdirSync(root);
  } catch {
    return;
  }
  for (const c of commits) {
    const dir = join(root, c);
    try {
      let left = 0;
      for (const f of readdirSync(dir)) {
        const p = join(dir, f);
        if (statSync(p).mtimeMs < cutoff) rmSync(p, { force: true });
        else left++;
      }
      if (!left) rmSync(dir, { recursive: true, force: true });
    } catch {
      /* removed meanwhile, or not a directory */
    }
  }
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
  mkdirSync(dir, { recursive: true });
  const startMs = nowMs();
  const startedAt = nowIso();
  const stem = `${startMs}-${process.pid}`;
  const log = join(dir, `${stem}.log`);
  const before = uncommitted(top);
  const out = createWriteStream(log);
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
          writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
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
