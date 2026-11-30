// A task's code change, as the console's approval dialog shows it: which
// commit a PR body describes, and `git diff` output split into files with
// their line counts, cut off where it grows too large to read. Pure: the
// git commands that produce the input are in src/codediff.ts.
import type { Round } from './thread.ts';

/** The latest round in which a reviewer signed converged, or null. */
export function latestConverged(rounds: Round[]): Round | null {
  for (let i = rounds.length - 1; i >= 0; i--) {
    const r = rounds[i]!;
    if (r.role === 'reviewer' && r.verdict === 'converged') return r;
  }
  return null;
}

/** One file of `git diff --numstat -z`: counts are null for a binary file. */
export interface Numstat {
  path: string;
  /** The old path of a renamed or copied file. */
  from: string | null;
  added: number | null;
  removed: number | null;
}

export function parseNumstat(z: string): Numstat[] {
  const t = z.split('\0');
  const out: Numstat[] = [];
  for (let i = 0; i < t.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(t[i]!);
    if (!m) continue;
    const added = m[1] === '-' ? null : Number(m[1]);
    const removed = m[2] === '-' ? null : Number(m[2]);
    // A rename leaves the path empty, and the old and new paths follow.
    if (m[3] === '') {
      out.push({ path: t[i + 2] ?? '', from: t[i + 1] ?? null, added, removed });
      i += 2;
    } else out.push({ path: m[3]!, from: null, added, removed });
  }
  return out;
}

/** A patch's per-file blocks, each from its `diff --git` line. */
export function splitPatch(patch: string): string[][] {
  const blocks: string[][] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) blocks.push([line]);
    else if (blocks.length) blocks[blocks.length - 1]!.push(line);
  }
  // The patch ends with a newline, which leaves an empty last line.
  const last = blocks.at(-1);
  if (last && last.at(-1) === '') last.pop();
  return blocks;
}

/** Lockfiles, by name. */
const LOCKFILES = new Set([
  'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'Cargo.lock', 'Gemfile.lock',
  'composer.lock', 'poetry.lock', 'Pipfile.lock', 'uv.lock', 'go.sum', 'flake.lock', 'mix.lock', 'pubspec.lock',
  'Podfile.lock', 'packages.lock.json',
]);
/** Paths that are usually generated rather than written. */
const GENERATED = [/\.min\.(js|css)$/, /\.map$/, /(^|\/)(dist|vendor|node_modules)\//, /\.(pb|generated|g)\.\w+$/, /_pb2(_grpc)?\.py$/, /\.snap$/];

/** Whether a file is a lockfile or looks generated, so the dialog starts it collapsed. */
export function isGenerated(path: string): boolean {
  const name = path.slice(path.lastIndexOf('/') + 1);
  return LOCKFILES.has(name) || GENERATED.some((re) => re.test(path));
}

export interface DiffFile {
  path: string;
  from: string | null;
  status: 'added' | 'deleted' | 'renamed' | 'modified';
  /** null for a binary file. */
  added: number | null;
  removed: number | null;
  binary: boolean;
  generated: boolean;
  /** `diff --git` and the lines before the first hunk. */
  header: string[];
  /** The hunks' lines, as many as fit; null when the diff was cut off before this file. */
  lines: string[] | null;
  /** Some of this file's lines are not shown. */
  cut: boolean;
}

export interface DiffLimits {
  /** Hunk lines shown across all files. */
  total: number;
  /** Hunk lines shown of any one file. */
  perFile: number;
}

export const DIFF_LIMITS: DiffLimits = { total: 4000, perFile: 1500 };

/**
 * The files of a diff: the numstat lists every file; the patch, which may
 * have been cut short, gives each one's lines, in the same order. A file
 * past the patch's end, or past the limits, shows fewer lines or none.
 */
export function diffFiles(stats: Numstat[], patch: string, patchComplete: boolean, limits: DiffLimits = DIFF_LIMITS): { files: DiffFile[]; cut: boolean } {
  const blocks = splitPatch(patch);
  // A patch cut mid-way may end in a partial line, so its last block is not whole.
  const whole = patchComplete ? blocks.length : blocks.length - 1;
  let left = limits.total;
  let cut = false;
  const files = stats.map((s, i): DiffFile => {
    const block = i < whole ? blocks[i]! : null;
    const at = block ? block.findIndex((l) => l.startsWith('@@')) : -1;
    const header = block ? (at < 0 ? block : block.slice(0, at)) : [];
    const hunks = block && at >= 0 ? block.slice(at) : [];
    const status = header.some((l) => l.startsWith('new file mode')) ? 'added'
      : header.some((l) => l.startsWith('deleted file mode')) ? 'deleted'
      : s.from !== null ? 'renamed' : 'modified';
    // A file with no lines (binary, or a mode change) has nothing to cut.
    const lines = !block || (hunks.length && left <= 0) ? null : hunks.slice(0, Math.min(left, limits.perFile));
    const short = !block || (lines?.length ?? 0) < hunks.length;
    left -= lines?.length ?? 0;
    if (short) cut = true;
    return {
      path: s.path, from: s.from, status, added: s.added, removed: s.removed, binary: s.added === null,
      generated: isGenerated(s.path), header, lines, cut: short,
    };
  });
  return { files, cut };
}
