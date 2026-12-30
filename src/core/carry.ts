// What a commit Callboard checks in place of a reviewer may change, as text
// alone: whether a journal entry's new bytes differ from its old ones only in
// the frontmatter fields that close it, and whether a commit's files are the
// converged ones with some of the editor's notes applied. Pure: src/carry.ts
// reads the bytes from git. File text here is latin1, one character per byte,
// so nothing is lost or normalized on the way.

/** Statuses an open entry may be closed with here; one closed already keeps its own. */
const CLOSES = new Set(['shipped', 'no-go']);
const CLOSED = new Set([...CLOSES, 'abandoned', 'superseded']);
const FIELDS = ['status', 'updated', 'prs'] as const;
type Field = (typeof FIELDS)[number];

interface Entry {
  /** The frontmatter's lines, each of the three fields' as its name alone. */
  shape: string[];
  fields: Partial<Record<Field, { value: string; comment: string }>>;
  /** Everything from the closing --- on. */
  rest: string;
}

/** An entry split at its frontmatter, or why it cannot be read as one. */
function readEntry(text: string): Entry | string {
  if (!text.startsWith('---\n')) return 'has no frontmatter Callboard can read';
  const end = text.indexOf('\n---\n', 3);
  if (end < 0) return 'has no frontmatter Callboard can read';
  const lines = end === 3 ? [] : text.slice(4, end).split('\n');
  const e: Entry = { shape: [], fields: {}, rest: text.slice(end) };
  for (const [i, line] of lines.entries()) {
    const key = FIELDS.find((f) => line.startsWith(`${f}:`));
    if (!key) {
      e.shape.push(` ${line}`);
      continue;
    }
    if (e.fields[key]) return `has two ${key}: lines`;
    // A value that goes on over the next lines is not the one this line shows.
    if (/^([ \t]|- |-$)/.test(lines[i + 1] ?? '')) return `has a ${key}: that is not on one line`;
    const m = /^[a-z]+:(?: +([^#]*?))?( +#.*)?$/.exec(line);
    if (!m) return `has a ${key}: line Callboard cannot read`;
    e.fields[key] = { value: (m[1] ?? '').trimEnd(), comment: (m[2] ?? '').trim() };
    e.shape.push(key);
  }
  return e;
}

function realDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

/** The numbers of a one-line list such as [7, 12], or null for anything else. */
function numbers(s: string): number[] | null {
  const m = /^\[ *((?:[1-9]\d*(?: *, *[1-9]\d*)*)?) *\]$/.exec(s);
  return m ? (m[1] ? m[1].split(',').map(Number) : []) : null;
}

/**
 * Why an entry's change is more than its close with PR `pr`, or null when it
 * is exactly that: outside the frontmatter the two are the same, byte for
 * byte, and in it only status, updated, and prs differ, each to a value that
 * closes the entry.
 */
export function closeProblem(before: string, after: string, pr: number): string | null {
  const was = readEntry(before);
  if (typeof was === 'string') return was;
  const is = readEntry(after);
  if (typeof is === 'string') return is;
  if (was.rest !== is.rest) return 'changes outside its frontmatter';
  // updated and prs may be new; every other line stays, in its order.
  const kept = is.shape.filter((l) => was.shape.includes(l) || (l !== 'updated' && l !== 'prs'));
  if (kept.length !== was.shape.length || kept.some((l, i) => l !== was.shape[i])) return 'changes its frontmatter beyond status, updated, and prs';
  for (const f of FIELDS) {
    const c = is.fields[f]?.comment;
    if (c && c !== was.fields[f]?.comment) return `changes the comment on ${f}:`;
  }
  const from = was.fields.status?.value;
  const to = is.fields.status?.value;
  if (!from || !to) return 'has no status';
  if (from === 'open' ? !CLOSES.has(to) : !(CLOSED.has(from) && from === to)) return `goes from status ${from} to ${to}, not from open to shipped or no-go`;
  const old = was.fields.updated?.value;
  const updated = is.fields.updated?.value;
  if (is.fields.updated && !realDate(updated!)) return `has updated: ${updated}, which is not a date`;
  if (old && !(realDate(old) && updated! >= old)) return `has updated: ${updated}, before ${old}`;
  const had = was.fields.prs ? numbers(was.fields.prs.value) : [];
  const has = is.fields.prs ? numbers(is.fields.prs.value) : null;
  if (!had || !has) return 'has a prs: that is not a one-line list of numbers';
  const want = new Set([...had, pr]);
  if (has.length !== want.size || has.some((n) => !want.has(n)) || new Set(has).size !== has.length) return `has prs: [${has.join(', ')}], not [${[...want].join(', ')}]`;
  return null;
}

/** One replacement of a note: the text it takes out of a file, and what goes in its place. */
export interface NotePair { file: string; before: string; after: string }
/** A note whose edits are given as exact text. */
export interface Note { name: string; pairs: NotePair[] }

/**
 * The notes of a docs round that give exact text: under "## Notes", each
 * "### N1. <title>" with its pairs, a fence opened as ```old <file> and then
 * one opened as ```new. A pair's text is what stands between its fences,
 * without the last line break. A note with no pairs, or with a fence that is
 * not half of one, is left out: Callboard cannot tell what taking it means.
 */
export function readNotes(body: string): Note[] {
  const notes: Note[] = [];
  let under = false;
  let note: (Note & { broken: boolean }) | null = null;
  let old: { file: string; before: string } | null = null;
  const end = () => {
    if (note && !note.broken && !old && note.pairs.length) notes.push({ name: note.name, pairs: note.pairs });
    note = null;
    old = null;
  };
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = /^( {0,3})(`{3,}|~{3,})([^`]*)$/.exec(lines[i]!);
    if (open) {
      const closes = new RegExp(`^ {0,3}${open[2]![0]}{${open[2]!.length},}\\s*$`);
      let j = i + 1;
      while (j < lines.length && !closes.test(lines[j]!)) j++;
      const text = lines.slice(i + 1, j).join('\n');
      const n = note as (Note & { broken: boolean }) | null;
      if (n) {
        const info = open[3]!.trim();
        const file = /^old\s+(.+)$/.exec(info)?.[1];
        const half = old as { file: string; before: string } | null;
        if (j === lines.length || open[1]) n.broken = true;
        else if (file && !half && text) old = { file, before: text };
        else if (info === 'new' && half && text !== half.before) {
          n.pairs.push({ ...half, after: text });
          old = null;
        } else n.broken = true;
      }
      i = j;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*?)\s*$/.exec(lines[i]!);
    if (!heading) continue;
    end();
    if (heading[1]!.length < 3) under = heading[1] === '##' && heading[2] === 'Notes';
    else if (under) {
      const name = /^(N\d+)\b/.exec(heading[2]!)?.[1];
      if (name) note = { name, pairs: [], broken: false };
    }
  }
  end();
  return notes;
}

/** How many choices to try before giving up: a commit that takes notes forces nearly every one. */
const MAX_STEPS = 20_000;

/**
 * Why files are not the converged ones with some of the notes applied, each
 * in all its pairs, or null when they are. Both maps hold every file a note
 * may change, by path. A note whose old text is not found exactly once, or
 * that names another file, is one the commit cannot have taken.
 */
export function notesProblem(before: Map<string, string>, after: Map<string, string>, notes: Note[]): string | null {
  const files = [...before.keys()];
  const sites = new Map<string, { note: number; at: number; pair: NotePair }[]>(files.map((f) => [f, []]));
  notes.forEach((n, note) => {
    const found = n.pairs.map((pair) => {
      const text = before.get(pair.file);
      const at = text === undefined ? -1 : text.indexOf(pair.before);
      return at < 0 || text!.indexOf(pair.before, at + 1) >= 0 ? null : { note, at, pair };
    });
    if (found.every((x) => x !== null)) for (const x of found) sites.get(x.pair.file)!.push(x);
  });
  for (const list of sites.values()) list.sort((a, b) => a.at - b.at);
  const taken = new Map<number, boolean>();
  let steps = 0;
  // From the k-th site of the f-th file, with the old text read up to b and the new up to a.
  const fits = (f: number, k: number, b: number, a: number): boolean => {
    if (++steps > MAX_STEPS) return false;
    const file = files[f];
    if (file === undefined) return true;
    const [was, is] = [before.get(file)!, after.get(file) ?? ''];
    const site = sites.get(file)![k];
    if (!site) return was.slice(b) === is.slice(a) && fits(f + 1, 0, 0, 0);
    // One that begins inside a replacement taken already cannot be taken too.
    const free = site.at >= b;
    if (free) {
      const gap = was.slice(b, site.at);
      if (!is.startsWith(gap, a)) return false;
      a += gap.length;
      b = site.at;
    }
    const known = taken.get(site.note);
    for (const take of [true, false]) {
      if (known !== undefined && known !== take) continue;
      if (take && !(free && is.startsWith(site.pair.after, a))) continue;
      taken.set(site.note, take);
      if (take ? fits(f, k + 1, b + site.pair.before.length, a + site.pair.after.length) : fits(f, k + 1, b, a)) return true;
      if (known === undefined) taken.delete(site.note);
    }
    return false;
  };
  return fits(0, 0, 0, 0) ? null : 'does not apply them word for word, each in all its pairs';
}
