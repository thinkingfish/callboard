// Reads review-exchange threads. For the bridge formats whose store layout
// Callboard knows (2 to 4), it reads the round files and cursors under the
// common git dir directly, and keeps each thread's parsed rounds until a
// round file changes; for any other format it runs the bridge's own
// commands. Either way it never writes, so no participant's read position
// moves: the commands run with --peek under an observer name.
import { execFileSync } from '../spawn.ts';
import { createHash } from 'node:crypto';
import { type BigIntStats, existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
  /** The commit the round covers: the one a reviewer named (--commit, format 4), else the branch's tip when it was signed. */
  commit: string;
  /**
   * The branch's tip when the round was signed, set only when the reviewer
   * named the commit it reviewed: then a tip other than `commit` means the
   * branch moved during the review, and the commits after `commit` were not
   * reviewed. Absent, the round names no commit, and `commit` is the tip.
   */
  tip?: string;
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

/** Each repository path's common git dir, resolved as the bridge resolves it (physical path), with the repository identity it was found for. */
const commonDirs = new Map<string, { identity: string; dir: string }>();

/**
 * The repository's common git dir, or null when it is not a repository. Git
 * is asked once for each repository at a path: the answer is kept while the
 * path resolves to the same directory and the .git entry that makes it a
 * repository is the same (repoIdentity), so a symlink switched to another
 * repository, a repository replaced in place, or a linked worktree's
 * rewritten gitfile is asked again. A failure is not kept, so a repository
 * created later is found.
 */
export function commonDir(repo: string): string | null {
  const identity = repoIdentity(repo);
  // A directory with no .git in it or above it is no repository: say so without starting git.
  if (identity === null) {
    commonDirs.delete(repo);
    return null;
  }
  const known = commonDirs.get(repo);
  if (known !== undefined && known.identity === identity && existsSync(known.dir)) return known.dir;
  commonDirs.delete(repo);
  try {
    const dir = realpathSync(git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
    commonDirs.set(repo, { identity, dir });
    return dir;
  } catch {
    return null;
  }
}

/**
 * Which repository a path is in, as far as the file system says without
 * git: the path's physical location, and the device and inode of the
 * nearest .git entry at or above it (with a gitfile's size and modification
 * time, since rewriting one in place keeps its inode), or of the nearest
 * directory that is itself a git directory (a bare repository, or a .git
 * directory), checked at each level after .git as git does. Null when the
 * path does not exist or neither is found.
 */
function repoIdentity(repo: string): string | null {
  let real: string;
  try {
    real = realpathSync(repo);
  } catch {
    return null;
  }
  for (let dir = real; ; ) {
    let st: BigIntStats | undefined;
    try {
      st = statSync(join(dir, '.git'), { bigint: true });
    } catch {
      st = undefined;
    }
    if (st) return `${real}\0${dir}\0${st.dev}:${st.ino}${st.isFile() ? `:${st.size}:${st.mtimeNs}` : ''}`;
    if (isGitDir(dir)) {
      const own = statSync(dir, { bigint: true });
      return `${real}\0${dir}\0bare ${own.dev}:${own.ino}`;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** Whether a directory is itself a git directory, by git's own test: HEAD, objects, and refs in it. */
function isGitDir(dir: string): boolean {
  return existsSync(join(dir, 'HEAD')) && existsSync(join(dir, 'objects')) && existsSync(join(dir, 'refs'));
}

/** Bridge format installed in the repo's common git dir, or 0 when absent. */
export function bridgeVersion(repo: string): number {
  const common = commonDir(repo);
  if (common === null) return 0;
  return versionAt(join(common, 'review-feedback'));
}

/** The store's format: 0 when no VERSION is there; a VERSION that is there but cannot be read is thrown, so a task's thread is not taken for empty. */
function versionAt(store: string): number {
  let text: string;
  try {
    text = readFileSync(join(store, 'VERSION'), 'utf8');
  } catch (e) {
    if (gone(e)) return 0;
    throw e;
  }
  const v = Number.parseInt(text.trim(), 10);
  return Number.isFinite(v) ? v : 0;
}

/** Bridge formats whose store layout Callboard reads directly: threads/<slug>/NNN-<agent>-<short>.md and cursors/<slug>/<agent>. Format 4 only adds a header line. */
const DIRECT_FORMATS = new Set([2, 3, 4]);

/** The bridge's store when its format is one Callboard reads directly, else null. */
function directStore(repo: string): string | null {
  const common = commonDir(repo);
  if (common === null) return null;
  const store = join(common, 'review-feedback');
  return DIRECT_FORMATS.has(versionAt(store)) ? store : null;
}

/** The bridge's round files: three digits, a dash, then the agent and commit, as its glob `[0-9][0-9][0-9]-*.md` matches. */
const ROUND_FILE = /^[0-9]{3}-.*\.md$/s;
/** A round file's name as the bridge writes it: `%03d-<agent>-<short commit>.md`. */
const ROUND_NAME = /^([0-9]{3})-(.+)-([0-9a-f]+)\.md$/s;
/** The claim a writer holds on a round number while it writes that round's file (`.claim-%03d`). */
const CLAIM_FILE = /^\.claim-([0-9]{3})$/;

/**
 * How recently a file may have changed and still not be trusted to show a
 * later change in its stamp. A file rewritten at the same size within one
 * timestamp tick keeps its stamp, so, as git does for its index, a file
 * changed this recently is not kept past the current pass (threadPass).
 */
const RACY_MS = 2000;

interface RoundFile {
  name: string;
  path: string;
  /** Inode, size, and change times: what changes when the file does. */
  stamp: string;
}

interface Listing {
  /** The round files, in the order the bridge prints them. */
  files: RoundFile[];
  /** Round numbers a writer holds a claim on: their files may be half written. */
  writing: Set<number>;
  /** Each file's name and stamp, and each claim: equal listings read the same. */
  signature: string;
  /** A file changed within RACY_MS: the signature may not show the next change. */
  racy: boolean;
}

/** Whether an error says the file is not there (any more). */
function gone(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * A thread's directory as it stands. A thread with no directory has no
 * rounds; any other failure to list or stat it is thrown, as the bridge's
 * command fails, so no caller takes part of a thread for all of it.
 */
function listThread(dir: string): Listing {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (e) {
    if (gone(e)) return { files: [], writing: new Set(), signature: '', racy: false };
    throw e;
  }
  const now = fileClockMs();
  const files: RoundFile[] = [];
  const writing = new Set<number>();
  const lines: string[] = [];
  let racy = false;
  for (const name of names.sort()) {
    const claim = CLAIM_FILE.exec(name);
    if (!claim && !ROUND_FILE.test(name)) continue;
    const path = join(dir, name);
    let st: BigIntStats;
    try {
      st = statSync(path, { bigint: true });
    } catch (e) {
      // Gone between the listing and the stat: not part of the thread now.
      if (gone(e)) continue;
      throw e;
    }
    if (claim) {
      // The bridge drops a claim only once its round is written; a claim left by a writer that died keeps its unfinished round out for good.
      writing.add(Number(claim[1]));
      lines.push(`${name} writing`);
      continue;
    }
    if (!st.isFile()) continue;
    const stamp = `${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
    files.push({ name, path, stamp });
    lines.push(`${name} ${stamp}`);
    if (now - Number(st.mtimeMs) < RACY_MS) racy = true;
  }
  return { files, writing, signature: lines.join('\n'), racy };
}

/**
 * The pass under way (threadPass), or null outside one. Within a pass, a
 * thread whose stamps are too fresh to trust is still read once and shared
 * by every caller; the next pass reads it again.
 */
let pass: number | null = null;
let passes = 0;

/**
 * Runs one watcher pass or board build: every read of a thread inside it is
 * shared by its callers, including a thread changed too recently to keep
 * across passes and a format read through the bridge's command. Synchronous
 * by design, so no other work runs inside the pass. A nested call joins the
 * pass under way.
 */
export function threadPass<T>(fn: () => T): T {
  if (pass !== null) return fn();
  pass = ++passes;
  try {
    return fn();
  } finally {
    pass = null;
  }
}

/** A listing's key for keeping what was read from it: its signature, limited to this pass when it cannot be trusted past it; null when it cannot be kept at all. */
function keepKey(l: Listing): string | null {
  if (!l.racy) return l.signature;
  return pass === null ? null : `${l.signature}\npass ${pass}`;
}

/**
 * What readThread and bridgeVersion would return for the thread depends on,
 * as one string: where the repository's store is, the bridge format, and,
 * for a format read directly, each round file's name and stamp and each
 * claim. Equal signatures mean equal results. A thread that can be
 * trusted only for the current pass (a fresh file, or a format
 * read through the bridge's command) has a signature for this pass alone,
 * and outside a pass none (null).
 */
export function threadSignature(repo: string, branch: string): string | null {
  const common = commonDir(repo);
  if (common === null) return 'no repository';
  const store = join(common, 'review-feedback');
  const version = versionAt(store);
  if (version === 0) return `${store} no bridge`;
  if (!DIRECT_FORMATS.has(version)) return pass === null ? null : `${store} format ${version} pass ${pass}`;
  const key = keepKey(listThread(join(store, 'threads', threadSlug(branch))));
  return key === null ? null : `${store} format ${version}\n${key}`;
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
  const tip = header['tip'];
  return {
    n: Number(header['round']),
    agent: header['agent'] ?? '',
    role: header['role'] ?? '',
    verdict: verdict === 'converged' || verdict === 'findings' ? verdict : null,
    branch: header['branch'] ?? '',
    base: header['base'] ?? '',
    commit: header['commit'] ?? '',
    ...(tip ? { tip } : {}),
    mergeBase: header['merge_base'] ?? '',
    repliesTo: header['replies_to'] ? Number(header['replies_to']) : null,
    written: header['written'] ?? '',
    body,
    hash: createHash('sha256').update(fileText).digest('hex'),
  };
}

/** Each directly read thread's last rounds, by its directory, with the key they were read at (keepKey). */
const threads = new Map<string, { key: string; rounds: Round[] }>();
/** Each thread read through the bridge's command in the current pass, by repository and branch. */
const commandReads = new Map<string, { pass: number; rounds: Round[] }>();

const copyRounds = (rounds: Round[]): Round[] => rounds.map((r) => ({ ...r }));

/**
 * A thread's rounds, oldest first, each caller with its own copy. A format
 * Callboard reads directly is read from the round files: a thread whose
 * files have not changed since the last read is not read again, and one
 * changed too recently to trust is read once per pass. Any other format
 * is read through the bridge's command, once per pass.
 */
export function readThread(repo: string, branch: string): Round[] {
  const store = directStore(repo);
  if (store === null) return copyRounds(readThroughCommand(repo, branch));
  return copyRounds(publishedRounds(join(store, 'threads', threadSlug(branch))));
}

/**
 * The published rounds in a thread's directory, kept by directory until its
 * listing changes (keepKey). Callers copy them before handing them out.
 */
function publishedRounds(dir: string): Round[] {
  const listing = listThread(dir);
  const key = keepKey(listing);
  const kept = key === null ? undefined : threads.get(dir);
  if (kept && kept.key === key) return kept.rounds;
  const { rounds, whole } = readRounds(listing);
  if (whole && key !== null) threads.set(dir, { key, rounds });
  else threads.delete(dir);
  return rounds;
}

/**
 * The published rounds among a thread's files. A round a writer holds a
 * claim on, or whose header is not complete and does not match its file
 * name, is not published: it is left out. Both are decided by the listing
 * (the claim and the file's stamp are in its signature), so what was read
 * can be kept. A file gone between the listing and the read leaves the
 * read not whole, so it is not kept. A file that cannot be read for any
 * other reason is thrown, as the bridge's command fails on it.
 */
function readRounds(l: Listing): { rounds: Round[]; whole: boolean } {
  const rounds: Round[] = [];
  let whole = true;
  for (const f of l.files) {
    if (l.writing.has(Number(f.name.slice(0, 3)))) continue;
    let text: string;
    try {
      text = readFileSync(f.path, 'utf8');
    } catch (e) {
      if (!gone(e)) throw new Error(`cannot read round file ${f.path}: ${(e as Error).message}`);
      whole = false;
      continue;
    }
    // The bridge prints each file, then a blank line; parseFeedback drops the trailing blank lines and ends the file with one newline.
    const round = completeRound(f.name, text.replace(/\n+$/, '') + '\n');
    if (round) rounds.push(round);
  }
  return { rounds, whole };
}

/**
 * The round in a file, or null while it is not a complete round: its header
 * must open and close, and name the round number and agent its file name
 * does, a role, the commit its file name abbreviates, and the time written
 * (the header's last line).
 */
function completeRound(name: string, fileText: string): Round | null {
  const m = ROUND_NAME.exec(name);
  const lines = fileText.split('\n');
  if (!m || lines[0] !== '---' || lines.indexOf('---', 1) < 0) return null;
  const r = parseRoundFile(fileText);
  const complete = r.n === Number(m[1]) && r.agent === m[2] && (r.role === 'author' || r.role === 'reviewer') && r.commit.startsWith(m[3]!) && r.written !== '';
  return complete ? r : null;
}

/** The thread through the bridge's command, read once per pass and not kept past it. */
function readThroughCommand(repo: string, branch: string): Round[] {
  if (pass === null) return readThreadCommand(repo, branch);
  const k = `${repo}\0${branch}`;
  const kept = commandReads.get(k);
  if (kept?.pass === pass) return kept.rounds;
  const rounds = readThreadCommand(repo, branch);
  commandReads.set(k, { pass, rounds });
  return rounds;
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

/**
 * The highest round number signed: what a later round is compared with to
 * tell it came after (a handoff's base_round). Not the thread's length: a
 * round abandoned under its claim leaves a gap in the numbers.
 */
export function lastRoundNumber(rounds: Round[]): number {
  return rounds.reduce((m, r) => Math.max(m, r.n), 0);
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
 * is not installed or cannot list. For a format read directly these are
 * the published rounds readThread returns, so a count taken at submit and
 * one taken at ingest agree, and a thread that cannot be read counts null:
 * unknown, which is not zero, and leaves every other thread's count as it is.
 * A store whose threads cannot be listed is thrown: no count is known, and
 * null here means the legacy case, a format whose count the bridge's
 * command could not give.
 */
export function readThreadCounts(repo: string): Record<string, number | null> | null {
  if (bridgeVersion(repo) === 0) return null;
  const store = directStore(repo);
  if (store !== null) {
    const counts = Object.create(null) as Record<string, number | null>;
    let slugs: string[];
    try {
      // The bridge's `threads/*/` glob: no hidden directory.
      slugs = readdirSync(join(store, 'threads')).filter((x) => !x.startsWith('.')).sort();
    } catch (e) {
      // No threads directory: no thread holds a round. Any other failure is thrown: a count that is not known
      // must not become the count at ingest, which would put a round signed in between before the submission.
      if (gone(e)) return counts;
      throw e;
    }
    for (const slug of slugs) {
      try {
        // Published rounds, as readThread counts them: a submission's place in the thread is the same count at submit and at ingest.
        const n = publishedRounds(join(store, 'threads', slug)).length;
        if (n > 0) counts[slug] = n;
      } catch {
        counts[slug] = null;
      }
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
 * Highest round number, among the rounds given, that the agent has read.
 * For a format read directly, that is the highest at or below the agent's
 * cursor, so a round left out of the rounds (one still being written)
 * does not shift it. For any other format it is derived from the bridge's
 * own `--list` unread count, so Callboard does not depend on that format's
 * cursor layout.
 */
export function readPosition(repo: string, branch: string, agent: string, rounds: Round[]): number {
  const slug = threadSlug(branch);
  const store = directStore(repo);
  const sorted = rounds.map((r) => r.n).sort((a, b) => a - b);
  if (store !== null) {
    const cursor = cursorOf(store, slug, agent);
    return sorted.filter((n) => n <= cursor).at(-1) ?? 0;
  }
  const out = git(repo, ['review-feedback', '--as', agent, '--list']);
  for (const line of out.split('\n')) {
    const m = LIST_LINE.exec(line);
    if (!m || m[1] !== slug) continue;
    const readCount = sorted.length - Number(m[3]);
    return readCount <= 0 ? 0 : sorted[readCount - 1]!;
  }
  return 0;
}

/** The agent's cursor in the thread, as the bridge's get_cursor reads it: the file's digits, else 0. */
function cursorOf(store: string, slug: string, agent: string): number {
  let v: string;
  try {
    v = readFileSync(join(store, 'cursors', slug, agent), 'utf8').replace(/\n+$/, '');
  } catch {
    // No cursor, or none the bridge could read ([ -r ]): nothing read.
    return 0;
  }
  return /^[0-9]+$/.test(v) ? Number(v) : 0;
}
