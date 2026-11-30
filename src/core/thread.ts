// Reads review-exchange threads through the bridge's own commands. Callboard
// always reads with --peek under an observer name, so no participant's read
// position moves.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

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

/** Bridge format installed in the repo's common git dir, or 0 when absent. */
export function bridgeVersion(repo: string): number {
  let common: string;
  try {
    common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  } catch {
    return 0;
  }
  const f = join(common, 'review-feedback', 'VERSION');
  if (!existsSync(f)) return 0;
  const v = Number.parseInt(readFileSync(f, 'utf8').trim(), 10);
  return Number.isFinite(v) ? v : 0;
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

export function readThread(repo: string, branch: string): Round[] {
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
  const out = git(repo, ['review-feedback', '--as', agent, '--list']);
  const slug = threadSlug(branch);
  for (const line of out.split('\n')) {
    const m = LIST_LINE.exec(line);
    if (!m || m[1] !== slug) continue;
    const unread = Number(m[3]);
    const sorted = rounds.map((r) => r.n).sort((a, b) => a - b);
    const readCount = sorted.length - unread;
    return readCount <= 0 ? 0 : sorted[readCount - 1]!;
  }
  return 0;
}
