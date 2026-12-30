// What a journal's close may change, as text alone: whether an entry's new
// bytes differ from its old ones only in the frontmatter fields that close
// it. Pure: src/carry.ts reads the bytes from git. Text here is latin1, one
// character per byte, so nothing is lost or normalized on the way.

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
