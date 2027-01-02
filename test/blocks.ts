// Which lines each test file ran, and which files failed: what runs of the
// tests leave for the next pick (test/pick.ts), beside the recorded checks in
// the common git directory (callboard-checks/blocks), where every worktree
// shares it. test/blocks-preload.ts records it in each process of a file.
//
// A test's record names each source file by its blob, so it is never read
// against another text: inOther finds a line of one text in another. Only a
// file that passed whole replaces its record (saveRecords); a run with node
// --test options of its own, or one that left a test out for lack of
// sockets, does not. A session can write these files, and what they say
// decides only what a pick runs, never what covers a merge.
// Its name does not end in .test.ts, so the suite does not run it.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CHECKS_DIR, inDir, readRegular } from '../src/check.ts';

/** Lines as pairs, first and last, one after another: [1, 3, 6, 9] is 1 to 3 and 6 to 9. */
type Lines = number[];

/** What a test ran of a file: the lines, and those after which an added line would be in code that ran, the file's top level aside, which every test that loads it runs. */
export interface FileRecord {
  blob: string;
  ran: Lines;
  inner: Lines;
}

export type TestRecord = Record<string, FileRecord>;

/** One hunk of `git diff -U0`: count lines from start, 0 for lines added after start, and where they are in the other text. */
export interface TwoHunk {
  start: number;
  count: number;
  to: number;
  toCount: number;
}

/** The arguments of a diff twoHunks reads, whatever the developer's own settings for git diff. */
export const HUNKS_ONLY = ['diff', '-U0', '--inter-hunk-context=0', '--no-renames', '--no-ext-diff', '--no-color', '--src-prefix=a/', '--dst-prefix=b/'];

/** The hunks in the output of `git diff` with HUNKS_ONLY, by each file's path (its old one). A file whose hunks cannot be read, as a binary one's, has no entry. */
export function twoHunks(diff: string): Map<string, TwoHunk[]> {
  const out = new Map<string, TwoHunk[]>();
  let cur: TwoHunk[] = [];
  let path = '';
  for (const line of diff.split('\n')) {
    const head = /^diff --git a\/(.*) b\/.*$/.exec(line);
    if (head) out.set((path = head[1]!), (cur = []));
    else if (line.startsWith('diff --git ')) cur = [];
    if (line.startsWith('Binary files ')) out.delete(path);
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h) cur.push({ start: Number(h[1]), count: Number(h[2] ?? 1), to: Number(h[3]), toCount: Number(h[4] ?? 1) });
  }
  return out;
}

/** Lines of a text, or a point after one (count 0). */
export interface At {
  start: number;
  count: number;
}

/** Where lines of a text are in another, by the hunks between them: null where the other has none of them. */
export function inOther(a: At, hunks: TwoHunk[]): At | null {
  const lineAt = (n: number): [number, number] | null => {
    let shift = 0;
    for (const h of hunks) {
      if (h.count && n >= h.start && n < h.start + h.count) return h.toCount ? [h.to, h.to + h.toCount - 1] : null;
      if (n < h.start + (h.count || 1)) break;
      shift += h.toCount - h.count;
    }
    return [n + shift, n + shift];
  };
  if (!a.count) {
    const p = a.start === 0 ? ([0, 0] as const) : lineAt(a.start);
    return p && { start: p[1], count: 0 };
  }
  let [from, to] = [Infinity, 0];
  for (let n = a.start; n < a.start + a.count; n++) {
    const p = lineAt(n);
    if (p) [from, to] = [Math.min(from, p[0]), Math.max(to, p[1])];
  }
  return to ? { start: from, count: to - from + 1 } : null;
}

const meets = (lines: Lines, from: number, to: number) => {
  for (let i = 0; i < lines.length; i += 2) if (lines[i]! <= to && from <= lines[i + 1]!) return true;
  return false;
};

/** Whether the test ran any of these lines, or, for a point, the code an added line would be in. */
export function ranBlock(r: FileRecord, a: At): boolean {
  return a.count ? meets(r.ran, a.start, a.start + a.count - 1) : meets(r.inner, a.start, a.start);
}

/**
 * The lines that ran, from what V8 says of each process: a list of the
 * file's functions, the whole file first, each its spans one after another
 * ([start, end, 1 when it ran], in UTF-16 offsets), the function's own and
 * then the blocks in it that ran otherwise. A blank line goes with those
 * around it.
 */
export function linesOf(text: string, processes: number[][][]): { ran: Lines; inner: Lines } {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const n = starts.length;
  // Each line's first character that is no space, or -1, and the end of the line, where a line added after it goes.
  const first = starts.map((s, i) => {
    const end = i + 1 < n ? starts[i + 1]! - 1 : text.length;
    let k = s;
    while (k < end && (text[k] === ' ' || text[k] === '\t' || text[k] === '\r')) k++;
    return k < end ? k : -1;
  });
  const ran = new Uint8Array(n);
  const inner = new Uint8Array(n);
  const hit = new Uint8Array(text.length + 1);
  const deep = new Uint8Array(text.length + 1);
  for (const fns of processes) {
    hit.fill(0);
    deep.fill(0);
    fns.forEach((spans, f) => {
      for (let i = 0; i < spans.length; i += 3) hit.fill(spans[i + 2]!, spans[i]!, spans[i + 1]!);
      if (f) deep.fill(1, spans[0]!, spans[1]!);
    });
    for (let i = 0; i < n; i++) {
      if (first[i]! >= 0 && hit[first[i]!]) ran[i] = 1;
      const end = i + 1 < n ? starts[i + 1]! - 1 : text.length;
      if (hit[end] && deep[end]) inner[i] = 1;
    }
  }
  const pairs = (on: Uint8Array, blank: (i: number) => boolean): Lines => {
    const out: Lines = [];
    let open = false;
    for (let i = 0; i < n; i++) {
      if (on[i]) {
        if (open) out[out.length - 1] = i + 1;
        else out.push(i + 1, i + 1);
        open = true;
      } else if (!blank(i)) open = false;
    }
    return out;
  };
  return { ran: pairs(ran, (i) => first[i]! < 0), inner: pairs(inner, () => false) };
}

/**
 * What the processes of a run recorded in dir (test/blocks-preload.ts): by
 * test file, and by source file, what V8 said of it in each process, once.
 */
export function readDumps(dir: string): Map<string, Map<string, Set<string>>> {
  const out = new Map<string, Map<string, Set<string>>>();
  for (const n of readdirSync(dir)) {
    if (!n.endsWith('.json')) continue;
    let d: { file: string; scripts: Record<string, string> };
    try {
      d = JSON.parse(readFileSync(join(dir, n), 'utf8')) as typeof d;
    } catch {
      continue; /* a process ended as it wrote: what it ran is not known */
    }
    const mine = out.get(d.file) ?? new Map<string, Set<string>>();
    out.set(d.file, mine);
    for (const [path, spans] of Object.entries(d.scripts)) mine.set(path, (mine.get(path) ?? new Set()).add(spans));
  }
  return out;
}

const BLOCKS_DIR = 'blocks';
const RECORD_MAX = 4 * 1024 * 1024;

/** Reads or writes in the records' directory; null where it is not there and may not be made. */
function inBlocks<T>(common: string, make: boolean, fn: (at: string) => T): T | null {
  const at = (d: string) => {
    if (!make) return;
    try {
      mkdirSync(d);
    } catch {
      /* there, or refused: opening it tells */
    }
  };
  at(join(common, CHECKS_DIR));
  return inDir(join(common, CHECKS_DIR), (root) => {
    at(join(root, BLOCKS_DIR));
    return inDir(join(root, BLOCKS_DIR), fn);
  });
}

function put(at: string, name: string, value: unknown): void {
  const tmp = join(at, `.${name}.${process.pid}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, { flag: 'wx' });
  renameSync(tmp, join(at, name));
}

const jsonIn = (at: string, name: string): unknown => {
  try {
    return JSON.parse(readRegular(join(at, name), RECORD_MAX) ?? 'null');
  } catch {
    return null;
  }
};

const numbers = (v: unknown): v is number[] => Array.isArray(v) && v.length % 2 === 0 && v.every((n) => typeof n === 'number');

function asRecord(j: unknown): TestRecord | null {
  const files = (j as { version?: unknown; files?: unknown } | null)?.version === 1 ? (j as { files: unknown }).files : null;
  if (!files || typeof files !== 'object') return null;
  return Object.fromEntries(Object.entries(files as Record<string, Partial<FileRecord>>).filter(([, r]) => /^[0-9a-f]{40,64}$/.test(r?.blob ?? '') && numbers(r.ran) && numbers(r.inner))) as TestRecord;
}

/** The name of a test's record: its path in test/, in one word, so two tests by the same name in different directories have one each. */
const nameOf = (test: string) => `${encodeURIComponent(test.replace(/^test\//, '').replace(/\.test\.ts$/, ''))}.json`;

/** The records there are of these tests. */
export function readRecords(common: string, tests: string[]): Map<string, TestRecord> {
  return inBlocks(common, false, (at) => new Map(tests.flatMap((t) => {
    const r = asRecord(jsonIn(at, nameOf(t)));
    return r ? [[t, r] as const] : [];
  }))) ?? new Map();
}

/** What a file's run teaches: replace its record, or, where it skipped a test, only add to it. */
export type Taught = 'replace' | 'add';

/**
 * Keeps what a run recorded in dir of the files that taught something.
 * blobs: the project's files that are as the commit has them, each with its
 * blob. Of any other, the text that ran is in no commit, so what an earlier
 * run said of it stays.
 */
export function saveRecords(common: string, dir: string, taught: Map<string, Taught>, blobs: Map<string, string>, textOf: (path: string) => string): void {
  const dumps = readDumps(dir);
  const spans = new Map<string, number[][]>();
  const parsed = (hash: string) => {
    let s = spans.get(hash);
    if (!s) spans.set(hash, (s = JSON.parse(readFileSync(join(dir, `${hash}.spans`), 'utf8')) as number[][]));
    return s;
  };
  const lines = new Map<string, { ran: Lines; inner: Lines }>();
  inBlocks(common, true, (at) => {
    for (const [test, how] of taught) {
      const ran = dumps.get(test);
      if (!ran) continue;
      const old = asRecord(jsonIn(at, nameOf(test))) ?? {};
      const files: TestRecord = how === 'add' ? { ...old } : Object.fromEntries(Object.entries(old).filter(([p]) => !blobs.has(p)));
      for (const [path, hashes] of ran) {
        const blob = blobs.get(path);
        const was = files[path];
        if (!blob || path === test || (how === 'add' && was && was.blob !== blob)) continue;
        // Most tests ran most files alike.
        const key = `${path} ${[...hashes].sort().join(' ')}`;
        let l = lines.get(key);
        if (!l) lines.set(key, (l = linesOf(textOf(path), [...hashes].map(parsed))));
        files[path] = { blob, ...(how === 'add' && was ? { ran: both(was.ran, l.ran), inner: both(was.inner, l.inner) } : l) };
      }
      put(at, nameOf(test), { version: 1, files });
    }
  });
}

/** The lines of either. */
function both(a: Lines, b: Lines): Lines {
  const pairs = [a, b].flatMap((l) => l.flatMap((n, i) => (i % 2 ? [] : [[n, l[i + 1]!] as [number, number]]))).sort((x, y) => x[0] - y[0]);
  const out: Lines = [];
  for (const [from, to] of pairs) {
    if (out.length && from <= out.at(-1)! + 1) out[out.length - 1] = Math.max(out.at(-1)!, to);
    else out.push(from, to);
  }
  return out;
}

const failedName = (top: string) => `failed-${createHash('sha256').update(top).digest('hex').slice(0, 24)}.json`;

/** The test files that failed in the checkout at top and have not passed whole since. */
export function readFailed(common: string, top: string): string[] {
  const j = inBlocks(common, false, (at) => jsonIn(at, failedName(top)));
  return Array.isArray(j) ? j.filter((f): f is string => typeof f === 'string') : [];
}

/** Adds the files of a run that failed, and takes out those that passed whole. */
export function saveFailed(common: string, top: string, failed: string[], passed: string[]): void {
  const was = readFailed(common, top);
  const now = [...new Set([...was.filter((f) => !passed.includes(f)), ...failed])].sort();
  if (now.join() !== was.join()) inBlocks(common, true, (at) => put(at, failedName(top), now));
}
