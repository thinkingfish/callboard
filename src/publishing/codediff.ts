// The code change a PR body describes, read with git for the console's
// approval dialog: from the merge base of the commit with the task's base
// branch to the commit. Read-only: it runs only git commands that change
// nothing, in the task's repository, whose worktrees share its commits.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { type DiffFile, diffFiles, parseNumstat } from '../core/codediff.ts';

/** The most of `git diff` read; past it the diff is cut off. */
const PATCH_BYTES = 4 << 20;
const GIT_TIMEOUT_MS = 30_000;

export type CodeDiff =
  | { missing: string }
  | {
    missing: null;
    commit: string;
    /** The base branch, and the refs of it the merge base was taken against. */
    base: string;
    baseRefs: string[];
    mergeBase: string;
    files: DiffFile[];
    /** Some file's lines are not shown. */
    cut: boolean;
    /** What shows all of it, in a terminal. */
    command: string;
  };

/** git's environment, read for each call: a process that runs commands for several homes (a test's) changes its own. */
const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' });
/** Options that keep a user's git config from changing what the diff looks like. */
const PLAIN = ['-c', 'core.quotePath=false', '-c', 'diff.noprefix=false', '-c', 'diff.mnemonicPrefix=false', '-c', 'color.ui=false'];

function git(repo: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((done) => {
    execFile('git', [...PLAIN, ...args], { cwd: repo, env: gitEnv(), encoding: 'utf8', timeout: GIT_TIMEOUT_MS, maxBuffer: 16 << 20 },
      (err, stdout) => done({ ok: !err, out: String(stdout) }));
  });
}

/** git's output up to `limit` bytes, and whether that was all of it. */
function gitCapped(repo: string, args: string[], limit: number): Promise<{ ok: boolean; out: string; complete: boolean }> {
  return new Promise((done) => {
    const p = spawn('git', [...PLAIN, ...args], { cwd: repo, env: gitEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let complete = true;
    const timer = setTimeout(() => { complete = false; p.kill('SIGKILL'); }, GIT_TIMEOUT_MS);
    p.stdout.on('data', (d: Buffer) => {
      if (!complete) return;
      chunks.push(d);
      size += d.length;
      if (size > limit) {
        complete = false;
        p.kill('SIGKILL');
      }
    });
    p.on('error', () => { clearTimeout(timer); done({ ok: false, out: '', complete: false }); });
    p.on('close', (code) => {
      clearTimeout(timer);
      const out = Buffer.concat(chunks).subarray(0, limit).toString('utf8');
      done({ ok: complete ? code === 0 : true, out, complete });
    });
  });
}

const short = (sha: string) => sha.slice(0, 12);
/** A path as a shell reads it. */
const shellWord = (s: string) => (/^[\w./~:@+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);

/**
 * The diff of `commit` against its merge base with `base` in `repo`. The
 * base is the local branch or origin's, whichever the commit joined last.
 * When the commit or the base is not there, says so in `missing`.
 * patchBytes: the most of the patch read (tests set it low).
 */
export async function codeDiff(repo: string, base: string, commit: string, o: { patchBytes?: number } = {}): Promise<CodeDiff> {
  if (!existsSync(repo)) return { missing: `The repository ${repo} is not there, so the change cannot be shown.` };
  if (!(await git(repo, ['cat-file', '-e', `${commit}^{commit}`])).ok) {
    return { missing: `Commit ${short(commit)} is not in ${repo}, so its change cannot be shown. Its branch may have been deleted.` };
  }
  const refs: string[] = [];
  for (const ref of [`refs/heads/${base}`, `refs/remotes/origin/${base}`]) {
    if ((await git(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) refs.push(ref);
  }
  if (!refs.length) return { missing: `The base branch ${base} is not in ${repo}, locally or on origin, so there is nothing to compare commit ${short(commit)} with.` };
  const mb = await git(repo, ['merge-base', commit, ...refs]);
  const mergeBase = mb.out.trim();
  if (!mb.ok || !mergeBase) return { missing: `Commit ${short(commit)} shares no history with ${base} in ${repo}, so there is nothing to compare it with.` };
  const range = [mergeBase, commit];
  const stat = await git(repo, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', ...range, '--']);
  if (!stat.ok) return { missing: `git diff failed in ${repo}, so the change cannot be shown.` };
  const patch = await gitCapped(repo, ['diff', '-M', '--no-ext-diff', '--no-textconv', '--src-prefix=a/', '--dst-prefix=b/', ...range, '--'], o.patchBytes ?? PATCH_BYTES);
  if (!patch.ok) return { missing: `git diff failed in ${repo}, so the change cannot be shown.` };
  const { files, cut } = diffFiles(parseNumstat(stat.out), patch.out, patch.complete);
  return {
    missing: null, commit, base, baseRefs: refs.map((r) => r.replace(/^refs\/(heads|remotes)\//, '')), mergeBase, files, cut,
    command: `git -C ${shellWord(repo)} diff ${short(mergeBase)} ${short(commit)}`,
  };
}
