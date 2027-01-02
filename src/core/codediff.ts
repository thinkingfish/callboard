// A task's code change, as the console's approval dialog shows it: which
// commit a PR body describes, and `git diff` output split into files with
// their line counts, cut off where it grows too large to read. Pure: the
// git commands that produce the input are in src/publishing/codediff.ts.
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

/** A path as git prints it in a patch: as is, or C-quoted when it holds a quote, a backslash, or a control character. */
export function unquotePath(s: string): string {
  if (!s.startsWith('"') || !s.endsWith('"') || s.length < 2) return s;
  const bytes: number[] = [];
  const ESC: Record<string, number> = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };
  const enc = new TextEncoder();
  for (let i = 1; i < s.length - 1; i++) {
    const ch = s[i]!;
    if (ch !== '\\') { bytes.push(...enc.encode(ch)); continue; }
    const next = s[i + 1] ?? '';
    if (/^[0-7]{3}$/.test(s.slice(i + 1, i + 4))) { bytes.push(parseInt(s.slice(i + 1, i + 4), 8)); i += 3; }
    else if (next in ESC) { bytes.push(ESC[next]!); i += 1; }
    else bytes.push(92);
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

/** `a/x` or `"a/x"` without its prefix; null for /dev/null or another prefix. */
function sidePath(raw: string, prefix: 'a/' | 'b/'): string | null {
  // git ends a name that holds a space with a tab, for patch(1).
  const p = unquotePath(raw.replace(/\t$/, ''));
  return p.startsWith(prefix) ? p.slice(prefix.length) : null;
}

/**
 * The path a patch block is about: the new path, as numstat names the
 * file. From the rename or copy target, else the +++ or --- line, else
 * (a binary file or a mode change) the `diff --git a/P b/P` line.
 */
export function blockPath(block: string[]): string | null {
  const at = block.findIndex((l) => l.startsWith('@@'));
  const head = at < 0 ? block : block.slice(0, at);
  for (const l of head) {
    if (l.startsWith('rename to ')) return unquotePath(l.slice('rename to '.length));
    if (l.startsWith('copy to ')) return unquotePath(l.slice('copy to '.length));
  }
  for (const l of head) if (l.startsWith('+++ ')) { const p = sidePath(l.slice(4), 'b/'); if (p !== null) return p; }
  for (const l of head) if (l.startsWith('--- ')) { const p = sidePath(l.slice(4), 'a/'); if (p !== null) return p; }
  const s = (block[0] ?? '').slice('diff --git '.length);
  if (s.startsWith('"')) {
    // A quoted name: the second, quoted, is the new one.
    const m = /^(?:"(?:[^"\\]|\\.)*"|\S+) ("(?:[^"\\]|\\.)*")$/.exec(s);
    return m ? sidePath(m[1]!, 'b/') : null;
  }
  const quoted = / ("(?:[^"\\]|\\.)*")$/.exec(s);
  if (quoted) return sidePath(quoted[1]!, 'b/');
  // a/P b/P: P is half of what is left once the prefixes go.
  const n = (s.length - 5) / 2;
  const p = s.slice(2, 2 + n);
  return Number.isInteger(n) && s === `a/${p} b/${p}` ? p : null;
}

/**
 * The files of a diff: the numstat lists every file; the patch, which may
 * have been cut short, gives each one's lines, matched to its file by path.
 * A file whose type changed (a file that became a symlink) has two blocks
 * in the patch, the old file deleted and the new one added, and is shown as
 * those two. A file past the patch's end, or past the limits, shows fewer
 * lines or none.
 *
 * A patch cut short ends inside a block, which is dropped. When that block
 * is the second half of a type change whose first half survived, the file
 * still shows as two, the second marked cut. When the block's first line
 * did not survive whole, which file it began cannot be told, so the file
 * of the last whole block is marked cut too. Either way the diff is cut.
 */
export function diffFiles(stats: Numstat[], patch: string, patchComplete: boolean, limits: DiffLimits = DIFF_LIMITS): { files: DiffFile[]; cut: boolean } {
  const blocks = splitPatch(patch);
  // A patch cut mid-way may end in a partial line, so its last block is not whole.
  const partial = patchComplete ? undefined : blocks.pop();
  const byPath = new Map<string, string[][]>();
  for (const b of blocks) {
    const p = blockPath(b);
    if (p === null) continue;
    const list = byPath.get(p);
    if (list) list.push(b);
    else byPath.set(p, [b]);
  }
  // What the cut block leaves unknown about the file of the last whole block: its second half, or whether it is whole.
  const last = blocks.at(-1);
  const lastPath = last ? blockPath(last) : null;
  // A block's first line is whole when a second line follows it; two blocks of one file share that line.
  const partialHead = partial && partial.length > 1 ? partial[0] : null;
  const secondHalfCut = partial !== undefined && last !== undefined && partialHead === last[0] ? lastPath : null;
  const maybeCut = partial !== undefined && partialHead === null ? lastPath : null;
  let left = limits.total;
  let cut = partial !== undefined;
  const file = (s: Numstat, block: string[] | null, added: number | null, removed: number | null, missing?: DiffFile['status']): DiffFile => {
    const at = block ? block.findIndex((l) => l.startsWith('@@')) : -1;
    const header = block ? (at < 0 ? block : block.slice(0, at)) : [];
    const hunks = block && at >= 0 ? block.slice(at) : [];
    const status = missing ?? (header.some((l) => l.startsWith('new file mode')) ? 'added'
      : header.some((l) => l.startsWith('deleted file mode')) ? 'deleted'
      : s.from !== null ? 'renamed' : 'modified');
    // A file with no lines (binary, or a mode change) has nothing to cut.
    const lines = !block || (hunks.length && left <= 0) ? null : hunks.slice(0, Math.min(left, limits.perFile));
    const short = !block || (lines?.length ?? 0) < hunks.length || (s.path === maybeCut && block === last);
    left -= lines?.length ?? 0;
    if (short) cut = true;
    return { path: s.path, from: s.from, status, added, removed, binary: s.added === null, generated: isGenerated(s.path), header, lines, cut: short };
  };
  const files: DiffFile[] = [];
  for (const s of stats) {
    const own = byPath.get(s.path) ?? [];
    if (own.length === 2 || (own.length === 1 && s.path === secondHalfCut)) {
      // A type change: numstat's counts are the old file's lines removed and the new one's added; git prints the deletion first.
      files.push(file(s, own[0]!, s.added === null ? null : 0, s.removed));
      files.push(file(s, own[1] ?? null, s.added, s.removed === null ? null : 0, own[1] ? undefined : 'added'));
    } else files.push(file(s, own[0] ?? null, s.added, s.removed));
  }
  return { files, cut };
}
