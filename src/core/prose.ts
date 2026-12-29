// What a briefing's opening (its TL;DR, or a docs task's Summary) may hold:
// how many sentences and words it has, and the marks of evidence or layout
// that belong in the sections below it. Pure: no I/O.

/** Words that end in a period and end no sentence, whatever follows. */
const ABBREVIATIONS = new Set(['eg', 'ie', 'vs', 'cf', 'mr', 'mrs', 'ms', 'dr', 'prof', 'approx', 'fig']);
/** Ones that may also be a sentence's last word: they end it unless a lowercase letter follows. */
const MAY_END = new Set(['etc', 'inc', 'ltd', 'al', 'jr', 'sr']);

/** A code span, as one word: nothing in it ends a sentence. */
const CODE_SPAN = /(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g;
/** Sentence-ending marks, with any closing quotes, brackets, or emphasis, before a space or the end. */
const END = /([.!?…]+)(["'”’)\]*_]*)(?=\s|$)/g;

/**
 * How many sentences a text has. A sentence ends at ., !, ?, or … before a
 * space, at a blank line, and at the end. So a version (22.18.1), a file
 * name (config.toml), and a code span end none, nor do e.g., i.e., vs., U.S.,
 * "No. 5", or a quoted question the sentence goes on after. Where an
 * abbreviation could also be a sentence's end (U.S., a lone initial), it
 * counts as none: the word limit holds what this lets by.
 */
export function sentences(text: string): number {
  return text.replace(/\r\n?/g, '\n').replace(CODE_SPAN, 'code').split(/\n\s*\n/).reduce((n, p) => n + sentencesIn(p), 0);
}

function sentencesIn(paragraph: string): number {
  let n = 0;
  let from = 0;
  for (const m of paragraph.matchAll(END)) {
    const end = m.index + m[0].length;
    const next = /^[\s"'“‘(\[*_]*(.)/su.exec(paragraph.slice(end))?.[1] ?? '';
    const word = /\S*$/.exec(paragraph.slice(0, m.index))![0].replace(/^[^\p{L}\p{N}]+/u, '');
    if (next && !endsSentence(word, m[1]!, m[2]!, next)) continue;
    if (hasWord(paragraph.slice(from, end))) n++;
    from = end;
  }
  return n + (hasWord(paragraph.slice(from)) ? 1 : 0);
}

/** Whether marks after word end its sentence, when next is the first letter after them. */
function endsSentence(word: string, marks: string, closers: string, next: string): boolean {
  const lower = /\p{Ll}/u.test(next);
  // "Are you sure?" before a close; (yes!) is kept; the rest... goes.
  if (lower && (/["'”’)\]]/.test(closers) || /…|\.\./.test(marks))) return false;
  if (marks !== '.') return true;
  const w = word.toLowerCase();
  if (ABBREVIATIONS.has(w) || /^(?:\p{L}\.)+\p{L}$/u.test(word) || /^\p{Lu}$/u.test(word)) return false;
  if (MAY_END.has(w)) return !lower;
  return !(w === 'no' && /\p{N}/u.test(next));
}

const hasWord = (s: string) => /[\p{L}\p{N}]/u.test(s);

/** How many words a text has, those in code spans included; a dash between words parts them. */
export function words(text: string): number {
  return text.split(/[\s—–]+/).filter(hasWord).length;
}

/** The first source label ([checked], [author: ...]), in or out of a code span, or null. */
export function sourceLabel(text: string): string | null {
  return /\[(?:checked|author|reviewer|unverified)\b[^\]]*\]/i.exec(text)?.[0] ?? null;
}

/** Whether a line of the text is a list item. */
export function hasList(text: string): boolean {
  return /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\S/m.test(text);
}

/** The first file path with a directory (src/a.ts), or file name with a line (a.ts:12), or null; a URL is neither. */
export function filePlace(text: string): string | null {
  return text.split(/[\s`"'“”()[\]]+/).map((w) => w.replace(/[.,;:!?*_]+$/, ''))
    .find((w) => !w.includes('://') && (/\/[^/]*[\w-]\.[a-z]\w{0,4}(?::\d.*)?$/i.test(w) || /[\w-]\.[a-z]\w{0,4}:\d/i.test(w))) ?? null;
}
