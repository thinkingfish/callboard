// Reads review-exchange threads. For the bridge formats whose store layout
// Callboard knows (2 and 3), it reads the round files and cursors under the
// common git dir directly, and keeps each thread's parsed rounds until a
// round file changes; for any other format it runs the bridge's own
// commands. Either way it never writes, so no participant's read position
// moves: the commands run with --peek under an observer name.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileClockMs } from '../clock.ts';

export const OBSERVER = 'callboard-observer';

export type Role = 'author' | 'reviewer';
export type Verdict = 'converged' | 'findings';

export interface Round {
  n: number;
  agent: string;
  role: string;
  verdict: Verdict | null;
  branch: string;
  base: string;
  commit: string;
  mergeBase: string;
  repliesTo: number | null;
  written: string;
  body: string;
  /** sha256 of the round file as the bridge printed it. */
  hash: string;
}

function git(repo: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Each repository path's common git dir, resolved as the bridge resolves it (physical path), once per process. */
const commonDirs = new Map<string, string>();

/**
 * The repository's common git dir, or null when it is not a repository. A
 * path's common dir does not change while the directory exists, so a found
 * one is kept and checked only for existence; a failure is not kept, so a
 * repository created later is found.
 */
export function commonDir(repo: string): string | null {
  const known = commonDirs.get(repo);
  if (known !== undefined && existsSync(known) && existsSync(repo)) return known;
  commonDirs.delete(repo);
  // A directory with no .git in it or above it is no repository: say so without starting git.
  if (!underGit(repo)) return null;
  try {
    const dir = realpathSync(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
    commonDirs.set(repo, dir);
    return dir;
  } catch {
    return null;
  }
}

/** Whether the directory exists and it or a directory above it holds a .git entry. */
function underGit(repo: string): boolean {
  let dir = resolve(repo);
  if (!existsSync(dir)) return false;
  for (;;) {
    if (existsSync(join(dir, '.git'))) return true;
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}

/** Bridge format installed in the repo's common git dir, or 0 when absent. */
export function bridgeVersion(repo: string): number {
  const common = commonDir(repo);
  if (common === null) return 0;
  return versionAt(join(common, 'review-feedback'));
}

function versionAt(store: string): number {
  let text: string;
  try {
    text = readFileSync(join(store, 'VERSION'), 'utf8');
  } catch {
    return 0;
  }
  const v = Number.parseInt(text.trim(), 10);
  return Number.isFinite(v) ? v : 0;
}

/** Bridge formats whose store layout Callboard reads directly: threads/<slug>/NNN-<agent>-<short>.md and cursors/<slug>/<agent>. */
const DIRECT_FORMATS = new Set([2, 3]);

/** The bridge's store when its format is one Callboard reads directly, else null. */
function directStore(repo: string): string | null {
  const common = commonDir(repo);
  if (common === null) return null;
  const store = join(common, 'review-feedback');
  return DIRECT_FORMATS.has(versionAt(store)) ? store : null;
}

/** The bridge's round files: three digits, a dash, then the agent and commit, as its glob `[0-9][0-9][0-9]-*.md` matches. */
const ROUND_FILE = /^[0-9]{3}-.*\.md$/s;

/**
 * How recently a file may have changed and still not be trusted to show a
 * later change in its stamp. A file rewritten at the same size within one
 * timestamp tick keeps its stamp, so, as git does for its index, a file
 * changed this recently is read again each time instead of kept.
 */
const RACY_MS = 2000;

interface RoundFile {
  name: string;
  path: string;
  /** Inode, size, and change times: what changes when the file does. */
  stamp: string;
  /** Changed within RACY_MS: its stamp may not show the next change. */
  racy: boolean;
}

/** A thread's round files in the order the bridge prints them. */
function roundFiles(dir: string): RoundFile[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const now = fileClockMs();
  const out: RoundFile[] = [];
  for (const name of names.filter((n) => ROUND_FILE.test(n)).sort()) {
    const path = join(dir, name);
    try {
      const st = statSync(path, { bigint: true });
      if (!st.isFile()) continue;
      out.push({ name, path, stamp: `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`, racy: now - Number(st.mtimeMs) < RACY_MS });
    } catch {
      // Gone between the listing and the stat: not part of the thread now.
    }
  }
  return out;
}

/**
 * What readThread and bridgeVersion would return for the thread depends on,
 * as one string: where the repository's store is, the bridge format, and,
 * for a format read directly, each round file's name and stamp. Equal
 * signatures mean equal results. Null when nothing can be kept: a format
 * read through the bridge's command, or a round file changed too recently
 * for its stamp to be trusted.
 */
export function threadSignature(repo: string, branch: string): string | null {
  const common = commonDir(repo);
  if (common === null) return 'no repository';
  const store = join(common, 'review-feedback');
  const version = versionAt(store);
  if (version === 0) return `${store} no bridge`;
  if (!DIRECT_FORMATS.has(version)) return null;
  const files = roundFiles(join(store, 'threads', threadSlug(branch)));
  if (files.some((f) => f.racy)) return null;
  return `${store} format ${version}\n${signatureOf(files)}`;
}

function signatureOf(files: RoundFile[]): string {
  return files.map((f) => `${f.name} ${f.stamp}`).join('\n');
}

const ROUND_MARK = /^--- (\d{3,})-(.+)-([0-9a-f]{4,}) ---$/;

/**
 * Parses `git review-feedback --all --peek` output into rounds. A round
 * marker counts only when the next line opens a header whose `round:` value
 * matches the marker, so a body line that merely looks like a marker does
 * not split a round.
 */
export function parseFeedback(text: string): Round[] {
  const lines = text.split('\n');
  const starts: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = ROUND_MARK.exec(lines[i] ?? '');
    if (!m) continue;
    if (lines[i + 1] !== '---') continue;
    const roundLine = /^round:\s+(\d+)$/.exec(lines[i + 2] ?? '');
    if (!roundLine || Number(roundLine[1]) !== Number(m[1])) continue;
    starts.push(i);
  }
  const rounds: Round[] = [];
  for (let k = 0; k < starts.length; k++) {
    const start = starts[k]!;
    const end = k + 1 < starts.length ? starts[k + 1]! : lines.length;
    // The bridge prints the file, then one blank line.
    let fileLines = lines.slice(start + 1, end);
    while (fileLines.length > 0 && fileLines[fileLines.length - 1] === '') fileLines.pop();
    const fileText = fileLines.join('\n') + '\n';
    rounds.push(parseRoundFile(fileText));
  }
  return rounds;
}

export function parseRoundFile(fileText: string): Round {
  const lines = fileText.split('\n');
  if (lines[0] !== '---') throw new Error('round file does not open with a header');
  const header: Record<string, string> = {};
  let i = 1;
  for (; i < lines.length && lines[i] !== '---'; i++) {
    const m = /^([a-z_]+):\s*(.*)$/.exec(lines[i] ?? '');
    if (m) header[m[1]!] = m[2]!.trim();
  }
  const body = lines.slice(i + 1).join('\n').replace(/^\n/, '').replace(/\n+$/, '');
  const verdict = header['verdict'];
  return {
    n: Number(header['round']),
    agent: header['agent'] ?? '',
    role: header['role'] ?? '',
    verdict: verdict === 'converged' || verdict === 'findings' ? verdict : null,
    branch: header['branch'] ?? '',
    base: header['base'] ?? '',
    commit: header['commit'] ?? '',
    mergeBase: header['merge_base'] ?? '',
    repliesTo: header['replies_to'] ? Number(header['replies_to']) : null,
    written: header['written'] ?? '',
    body,
    hash: createHash('sha256').update(fileText).digest('hex'),
  };
}

/** Each directly read thread's last rounds, by its directory, with the signature they were read at. */
const threads = new Map<string, { signature: string; rounds: Round[] }>();

/**
 * A thread's rounds, oldest first. A format Callboard reads directly is read
 * from the round files, and a thread whose files have not changed since the
 * last read is not read again; the caller gets its own copy of each round.
 */
export function readThread(repo: string, branch: string): Round[] {
  const store = directStore(repo);
  if (store === null) return readThreadCommand(repo, branch);
  const dir = join(store, 'threads', threadSlug(branch));
  const files = roundFiles(dir);
  const signature = signatureOf(files);
  let kept = threads.get(dir);
  if (!kept || kept.signature !== signature) {
    const rounds: Round[] = [];
    let whole = true;
    for (const f of files) {
      let text: string;
      try {
        text = readFileSync(f.path, 'utf8');
      } catch {
        whole = false;
        continue;
      }
      // The bridge prints each file, then a blank line; parseFeedback drops the trailing blank lines and ends the file with one newline.
      const fileText = text.replace(/\n+$/, '') + '\n';
      // A file the bridge is still writing has no header yet: it is not a round until it does.
      if (!fileText.startsWith('---\n')) {
        whole = false;
        continue;
      }
      rounds.push(parseRoundFile(fileText));
    }
    kept = { signature, rounds };
    if (whole && !files.some((f) => f.racy)) threads.set(dir, kept);
    else threads.delete(dir);
  }
  return kept.rounds.map((r) => ({ ...r }));
}

/** The thread as the bridge's own command prints it, for a format Callboard does not read directly. */
export function readThreadCommand(repo: string, branch: string): Round[] {
  const out = git(repo, [
    'review-feedback',
    '--as',
    OBSERVER,
    '--branch',
    branch,
    '--all',
    '--peek',
  ]);
  return parseFeedback(out);
}

/** A thread's name in the bridge's store and in `--list`: its branch, with each `/` as `-`. */
export function threadSlug(branch: string): string {
  return branch.replaceAll('/', '-');
}

const LIST_LINE = /^(.*) — (\d+) rounds?, (\d+) unread$/;

/**
 * Parses `git review-feedback --list` into each thread's round count, by
 * slug. The bridge lists only threads that hold a round. A slug is any
 * branch name, `__proto__` and `constructor` included, so the record has
 * no prototype: every key is its own.
 */
export function parseThreadList(text: string): Record<string, number> {
  const counts = Object.create(null) as Record<string, number>;
  for (const line of text.split('\n')) {
    const m = LIST_LINE.exec(line);
    if (m) counts[m[1]!] = Number(m[2]);
  }
  return counts;
}

/**
 * How many rounds each thread in the repository holds now, by slug, read
 * under the observer name so no read position moves; null when the bridge
 * is not installed or cannot list.
 */
export function readThreadCounts(repo: string): Record<string, number> | null {
  if (bridgeVersion(repo) === 0) return null;
  const store = directStore(repo);
  if (store !== null) {
    const counts = Object.create(null) as Record<string, number>;
    let slugs: string[];
    try {
      // The bridge's `threads/*/` glob: no hidden directory.
      slugs = readdirSync(join(store, 'threads')).filter((x) => !x.startsWith('.')).sort();
    } catch {
      return counts;
    }
    for (const slug of slugs) {
      const n = roundFiles(join(store, 'threads', slug)).length;
      if (n > 0) counts[slug] = n;
    }
    return counts;
  }
  try {
    return parseThreadList(git(repo, ['review-feedback', '--as', OBSERVER, '--list']));
  } catch {
    return null;
  }
}

/**
 * Highest round number the agent has read, derived from the bridge's own
 * `--list` unread count so Callboard does not depend on the cursor layout.
 */
export function readPosition(repo: string, branch: string, agent: string, rounds: Round[]): number {
  const unread = unreadCount(repo, branch, agent);
  if (unread === null) return 0;
  const sorted = rounds.map((r) => r.n).sort((a, b) => a - b);
  const readCount = sorted.length - unread;
  return readCount <= 0 ? 0 : sorted[readCount - 1]!;
}

/** The thread's unread rounds for the agent, as `--list` counts them; null when the thread holds no round. */
function unreadCount(repo: string, branch: string, agent: string): number | null {
  const slug = threadSlug(branch);
  const store = directStore(repo);
  if (store === null) {
    const out = git(repo, ['review-feedback', '--as', agent, '--list']);
    for (const line of out.split('\n')) {
      const m = LIST_LINE.exec(line);
      if (m && m[1] === slug) return Number(m[3]);
    }
    return null;
  }
  const files = roundFiles(join(store, 'threads', slug));
  if (!files.length) return null;
  // The bridge's get_cursor: the file's digits, else 0.
  let cursor = 0;
  try {
    const v = readFileSync(join(store, 'cursors', slug, agent), 'utf8').replace(/\n+$/, '');
    if (/^[0-9]+$/.test(v)) cursor = Number(v);
  } catch {
    // No cursor: nothing read.
  }
  return files.filter((f) => Number(f.name.slice(0, 3)) > cursor).length;
}
