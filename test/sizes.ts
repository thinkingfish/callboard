// The limit on how long a file of src/ or test/ may be, so that one that
// grows too long is noticed in the change that makes it so. A long file is
// one an agent cannot read whole, and one where tasks that change different
// things conflict (docs/journal/2027-01-01-split-files.md).
//
// test/size-limits.json sets it: "lines", for every file, and under "files"
// a limit of its own for one that is longer, with why. An author whose file
// goes past it splits the file by subject, or raises its limit there, for the
// reviewer to weigh. A new limit is the file's length plus 100, rounded up to
// the next hundred. One a file no longer needs is taken out. Fixtures have no limit.
// Its name does not end in .test.ts, so the suite does not run it.
import { isFixture } from './suite.ts';

export const SIZE_LIMITS_FILE = 'test/size-limits.json';

export interface SizeLimits {
  /** The most lines a file may have. */
  lines: number;
  /** The files that may have more, by path, each with its own limit and why. */
  files: Record<string, { lines: number; why: string }>;
}

/** The limits in size-limits.json's text; throws when it does not hold them. */
export function asSizeLimits(text: string): SizeLimits {
  const j = JSON.parse(text) as Partial<SizeLimits> | null;
  if (!j || !(j.lines! > 0) || !j.files) throw new Error(`${SIZE_LIMITS_FILE} says no limit ("lines") or has no "files"`);
  for (const [f, l] of Object.entries(j.files)) {
    if (!(l?.lines > j.lines!) || !l.why) throw new Error(`${SIZE_LIMITS_FILE}: ${f} needs "lines" over ${j.lines} and "why"`);
  }
  return j as SizeLimits;
}

/** How many lines a text has: the last counts with or without a newline at its end. */
export const linesOf = (text: string) => text.split('\n').length - (text === '' || text.endsWith('\n') ? 1 : 0);

/** Whether a file is held to the limit. */
export const isSized = (f: string) => /^(?:src|test)\/.*\.(?:[cm]?[jt]s|html|css)$/.test(f) && !isFixture(f);

/** What is wrong, a line each, with what to do, given each file's length in lines. */
export function sizeProblems(d: SizeLimits, sizes: ReadonlyMap<string, number>): string[] {
  const out: string[] = [];
  for (const [f, n] of sizes) {
    const own = d.files[f];
    if (n <= (own?.lines ?? d.lines)) continue;
    const next = Math.ceil((n + 100) / 100) * 100;
    out.push(`${f} has ${n} lines, over its limit of ${own?.lines ?? d.lines}: split it by subject, or ${own ? 'raise its limit' : 'give it a limit of its own'} in ${SIZE_LIMITS_FILE} (${next}), with why, for the reviewer to weigh`);
  }
  for (const f of Object.keys(d.files)) {
    const n = sizes.get(f);
    if (n === undefined) out.push(`${f}, in ${SIZE_LIMITS_FILE}, is not there: take it out`);
    else if (n <= d.lines) out.push(`${f} has ${n} lines and needs no limit of its own: take it out of ${SIZE_LIMITS_FILE}`);
  }
  return out;
}
