// How a Markdown text's ## sections are read: a briefing's, a note for the
// docs, and a PR's text. A line inside fenced code is never a heading.
// Pure: no I/O.

const heading = (line: string) => /^##\s+(.+?)\s*#*\s*$/.exec(line)?.[1] ?? null;
export const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

/** A fence's opening line: after any indentation, list markers, or quote marks, three or more backticks (with no backtick after them) or tildes. */
const FENCE_OPEN = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)]|>)[ \t]+)*(?:>[ \t]*)?(`{3,}(?!.*`)|~{3,})/;
/** A fence's closing line, at any indentation, as a fence in a list item closes, or after quote marks. */
const FENCE_CLOSE = /^[ \t]*(?:>[ \t]*)*(`{3,}|~{3,})[ \t]*$/;

/**
 * Each line's ## heading, or null, and whether it ends a section (a # or ##
 * heading). A line inside a fenced code block is neither: a shell comment
 * there is code, not a heading. A fence may open on a list item's or a
 * quote's line, and closes on a line of the same character, at least as
 * long, at any indentation. A line's CR, from CRLF line ends, is ignored.
 * code says the line is in such a block, its closing fence included.
 */
export function outline(lines: readonly string[]): { h: string | null; ends: boolean; code: boolean }[] {
  let open: string | null = null;
  // A CRLF text split on LF keeps each line's CR: read each line without it, and leave the text as it is.
  return lines.map((raw) => {
    const l = raw.replace(/\r$/, '');
    if (open !== null) {
      const f = FENCE_CLOSE.exec(l)?.[1];
      if (f && f[0] === open[0] && f.length >= open.length) open = null;
      return { h: null, ends: false, code: true };
    }
    const f = FENCE_OPEN.exec(l)?.[1];
    if (f) {
      open = f;
      return { h: null, ends: false, code: false };
    }
    return { h: heading(l), ends: /^#{1,2}\s/.test(l), code: false };
  });
}

/** A text's ## headings, outside fenced code. */
export const headingList = (text: string) => outline(text.split('\n')).map((o) => o.h).filter((h): h is string => !!h);

export function headingsOf(text: string): Set<string> {
  return new Set(headingList(text).map(norm));
}

/** The body under a ## heading, or null when there is none or it is empty. */
export function bodyUnder(text: string, title: string): string | null {
  const span = spanOf(text.split('\n'), title);
  if (!span) return null;
  const body = text.split('\n').slice(span.start + 1, span.end).join('\n').trim();
  return body || null;
}

/** Where a ## section lies, by line: its heading, and the line after its last (the next # or ## heading, or the end); headings inside fenced code do not count. */
export function spanOf(lines: readonly string[], title: string): { start: number; end: number } | null {
  const want = norm(title);
  const o = outline(lines);
  const start = o.findIndex((x) => x.h !== null && norm(x.h) === want);
  if (start < 0) return null;
  const end = o.findIndex((x, i) => i > start && x.ends);
  return { start, end: end < 0 ? lines.length : end };
}
