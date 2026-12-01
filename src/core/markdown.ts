// The Markdown subset Callboard reads documents in (a PR body, a brief, a
// solo task's report): headings, paragraphs, lists, block quotes, code,
// tables, rules, emphasis, and links. parseMarkdown turns the text into a
// tree, and two renderers draw it: the console page's MD.render (the page
// takes parseMarkdown's own source, as it takes layoutPanes'), and
// terminalLines here, for `callboard report show` in a terminal. So both
// render the same constructs.

/** Inline content. A link is safe when its target is http(s) or mailto; another target is shown, never followed. */
export type MdInline =
  | { t: 'text'; s: string }
  | { t: 'br' }
  | { t: 'code'; s: string }
  | { t: 'strong'; c: MdInline[] }
  | { t: 'em'; c: MdInline[] }
  | { t: 'link'; href: string; safe: boolean; c: MdInline[] };

/** A block. raw holds the rest of a document nested past the depth limit, as plain text. */
export type MdBlock =
  | { t: 'p'; c: MdInline[] }
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'hr' }
  | { t: 'code'; s: string }
  | { t: 'raw'; s: string }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'list'; ordered: boolean; start: number; items: MdBlock[][] }
  | { t: 'table'; head: MdInline[][]; rows: MdInline[][][] };

/**
 * The tree of a Markdown document. Every search is bounded, so no input
 * takes long. The function holds everything it uses: the console page
 * runs its source as is (src/console.ts puts it in), so it may not refer to
 * anything outside itself.
 */
export function parseMarkdown(text: string): MdBlock[] {
  const SAFE = /^(https?:\/\/|mailto:)[^\s<>"']+$/i;
  const MAX_DEPTH = 8;
  const MAX_URL = 2048;
  const MAX_LABEL = 1000;
  const LIST = /^( *)([-*+]|\d{1,9}[.)])( +|$)(.*)$/;
  const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
  const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
  const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
  const QUOTE = /^ {0,3}> ?(.*)$/;
  const TABLE_SEP = /^ *\|? *:?-+:? *(\| *:?-+:? *)*\|? *$/;
  const blank = (l: string): boolean => /^\s*$/.test(l);
  const lead = (l: string): number => /^ */.exec(l)![0].length;

  /** Inline text: code spans, emphasis, links, autolinks, and backslash escapes. */
  function inline(src: string, depth: number): MdInline[] {
    const out: MdInline[] = [];
    let text = '';
    const flush = (): void => { if (text) { out.push({ t: 'text', s: text }); text = ''; } };
    // A closer looked for and not found is not there from that point on either: remember it.
    const none: Record<string, number> = {};
    const find = (s: string, from: number): number => {
      if (none[s] !== undefined && none[s] <= from) return -1;
      const i = src.indexOf(s, from);
      if (i < 0) none[s] = from;
      return i;
    };
    let i = 0;
    while (i < src.length) {
      const c = src[i]!;
      if (c === '\\' && i + 1 < src.length && /[!-/:-@[-`{-~]/.test(src[i + 1]!)) { text += src[i + 1]; i += 2; continue; }
      if (c === '\n') { flush(); out.push({ t: 'br' }); i++; continue; }
      if (c === '`') {
        let n = 1;
        while (src[i + n] === '`') n++;
        const fence = '`'.repeat(n);
        const end = find(fence, i + n);
        if (end > 0) {
          flush();
          out.push({ t: 'code', s: src.slice(i + n, end).replace(/\n/g, ' ') });
          i = end + n;
          continue;
        }
        text += fence;
        i += n;
        continue;
      }
      if (depth < MAX_DEPTH && (c === '*' || c === '_')) {
        const strong = src[i + 1] === c;
        const mark = strong ? c + c : c;
        const after = src[i + mark.length];
        // _ inside a word (snake_case) is a letter, not emphasis.
        const wordy = c === '_' && i > 0 && /\w/.test(src[i - 1]!);
        if (after && !/\s/.test(after) && !wordy) {
          const end = find(mark, i + mark.length);
          if (end > i + mark.length && !/\s/.test(src[end - 1]!)) {
            flush();
            out.push({ t: strong ? 'strong' : 'em', c: inline(src.slice(i + mark.length, end), depth + 1) });
            i = end + mark.length;
            continue;
          }
        }
        text += mark;
        i += mark.length;
        continue;
      }
      if (c === '[' || (c === '!' && src[i + 1] === '[')) {
        const image = c === '!';
        const open = image ? i + 1 : i;
        const close = closing(src, open);
        if (close > 0 && src[close + 1] === '(') {
          const at = src.slice(close + 2, close + 3 + MAX_URL).indexOf(')');
          const end = at < 0 ? -1 : close + 2 + at;
          const url = end > 0 ? src.slice(close + 2, end).trim() : null;
          if (url !== null && !/\s/.test(url)) {
            flush();
            const label = src.slice(open + 1, close);
            const c: MdInline[] = image ? [{ t: 'text', s: `image: ${label || url}` }] : depth < MAX_DEPTH ? inline(label, depth + 1) : [{ t: 'text', s: label }];
            out.push({ t: 'link', href: url, safe: SAFE.test(url), c });
            i = end + 1;
            continue;
          }
        }
        text += c;
        i++;
        continue;
      }
      if (c === '<') {
        const at = src.slice(i + 1, i + 2 + MAX_URL).indexOf('>');
        const end = at < 0 ? -1 : i + 1 + at;
        const url = end > 0 ? src.slice(i + 1, end) : '';
        if (SAFE.test(url)) { flush(); out.push({ t: 'link', href: url, safe: true, c: [{ t: 'text', s: url }] }); i = end + 1; continue; }
        text += c;
        i++;
        continue;
      }
      if ((c === 'h' || c === 'H') && (i === 0 || !/\w/.test(src[i - 1]!)) && /^https?:\/\//i.test(src.slice(i, i + 8))) {
        const m = /^https?:\/\/[^\s<>"'`]{1,2048}/i.exec(src.slice(i, i + 2100));
        if (m) {
          // Trailing punctuation ends the sentence, not the URL.
          const url = m[0].replace(/[.,;:!?)\]]+$/, '');
          flush();
          out.push({ t: 'link', href: url, safe: SAFE.test(url), c: [{ t: 'text', s: url }] });
          i += url.length;
          continue;
        }
      }
      text += c;
      i++;
    }
    flush();
    return out;
  }

  /** The ] that closes the [ at i, counting nesting, within a bounded distance; -1 if none. */
  function closing(src: string, i: number): number {
    let depth = 0;
    const stop = Math.min(src.length, i + MAX_LABEL);
    for (let j = i; j < stop; j++) {
      const c = src[j];
      if (c === '\\') { j++; continue; }
      if (c === '[') depth++;
      else if (c === ']' && --depth === 0) return j;
      else if (c === '\n' && src[j + 1] === '\n') return -1;
    }
    return -1;
  }

  function cells(line: string): string[] {
    let l = line.trim();
    if (l.startsWith('|')) l = l.slice(1);
    if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
    const out: string[] = [];
    let cur = '';
    for (let i = 0; i < l.length; i++) {
      if (l[i] === '\\' && l[i + 1] === '|') { cur += '|'; i++; } else if (l[i] === '|') { out.push(cur.trim()); cur = ''; } else cur += l[i];
    }
    out.push(cur.trim());
    return out;
  }

  const startsBlock = (l: string): boolean => FENCE.test(l) || HEADING.test(l) || RULE.test(l) || QUOTE.test(l) || LIST.test(l);

  function blocks(lines: string[], depth: number): MdBlock[] {
    const out: MdBlock[] = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i]!;
      if (blank(line)) { i++; continue; }
      if (depth >= MAX_DEPTH) {
        out.push({ t: 'raw', s: lines.slice(i).join('\n') });
        break;
      }
      let m: RegExpExecArray | null;
      if ((m = FENCE.exec(line))) {
        const mark = m[1]!;
        const close = new RegExp(`^ {0,3}${mark[0] === '`' ? '`' : '~'}{${mark.length},}\\s*$`);
        const body: string[] = [];
        i++;
        while (i < lines.length && !close.test(lines[i]!)) body.push(lines[i++]!);
        i++;
        out.push({ t: 'code', s: body.join('\n') });
        continue;
      }
      if ((m = HEADING.exec(line))) {
        out.push({ t: 'h', level: m[1]!.length, c: inline(m[2] || '', depth) });
        i++;
        continue;
      }
      if (RULE.test(line)) { out.push({ t: 'hr' }); i++; continue; }
      if (QUOTE.test(line)) {
        const body: string[] = [];
        while (i < lines.length && !blank(lines[i]!)) {
          const q = QUOTE.exec(lines[i]!);
          body.push(q ? q[1]! : lines[i]!);
          i++;
        }
        out.push({ t: 'quote', c: blocks(body, depth + 1) });
        continue;
      }
      if ((m = LIST.exec(line))) {
        const indent = m[1]!.length;
        const ordered = /\d/.test(m[2]!);
        const items: MdBlock[][] = [];
        while (i < lines.length) {
          const it = LIST.exec(lines[i]!);
          if (!it || it[1]!.length !== indent || /\d/.test(it[2]!) !== ordered) break;
          const inner = indent + it[2]!.length + Math.max(1, Math.min(it[3]!.length, 4));
          let body = [it[4]!];
          i++;
          while (i < lines.length) {
            const l = lines[i]!;
            if (blank(l)) {
              let k = i;
              while (k < lines.length && blank(lines[k]!)) k++;
              if (k < lines.length && lead(lines[k]!) > indent) { while (i < k) { body.push(''); i++; } continue; }
              break;
            }
            const n = lead(l);
            if (n > indent) { body.push(l.slice(Math.min(n, inner))); i++; continue; }
            if (startsBlock(l)) break;
            body.push(l); // A lazy continuation of the item's paragraph.
            i++;
          }
          // A task list item's box starts its first line.
          const task = /^\[([ xX])\] (.*)$/.exec(body[0]!);
          if (task) body = [`${task[1] === ' ' ? '☐' : '☑'} ${task[2]}`, ...body.slice(1)];
          items.push(blocks(body, depth + 1));
        }
        out.push({ t: 'list', ordered, start: ordered ? Number(m[2]!.slice(0, -1)) : 1, items });
        continue;
      }
      if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
        const head = cells(line);
        const rows: MdInline[][][] = [];
        i += 2;
        while (i < lines.length && !blank(lines[i]!) && lines[i]!.includes('|')) {
          const r = cells(lines[i++]!);
          rows.push(head.map((_, k) => inline(r[k] || '', depth)));
        }
        out.push({ t: 'table', head: head.map((c) => inline(c, depth)), rows });
        continue;
      }
      const para: string[] = [];
      while (i < lines.length && !blank(lines[i]!) && (para.length === 0 || !startsBlock(lines[i]!))) para.push(lines[i++]!.trim());
      out.push({ t: 'p', c: inline(para.join('\n'), depth) });
    }
    return out;
  }

  return blocks(String(text || '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n'), 0);
}

// ---------------------------------------------------------------- the terminal

/** A run of text and how it shows: bold, dim, or italic; k for code, whose spaces are kept as written. */
interface Piece {
  s: string;
  b?: boolean;
  d?: boolean;
  i?: boolean;
  k?: boolean;
}
export type Look = Omit<Piece, 's'>;

/** The terminal's text styles. Each line ends with every style off, so a pager may show any line alone. */
const SGR = { reset: '\x1b[0m', b: '\x1b[1m', d: '\x1b[2m', i: '\x1b[3m' };

/** How many columns a string takes: one per code point. */
const columns = (s: string): number => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};

/** One line from its pieces, with the style escapes when color is on. */
function line(pieces: Piece[], color: boolean): string {
  if (!color) return pieces.map((p) => p.s).join('');
  let out = '';
  let on = '';
  for (const p of pieces) {
    if (!p.s) continue;
    const want = `${p.b ? SGR.b : ''}${p.d ? SGR.d : ''}${p.i ? SGR.i : ''}`;
    if (want !== on) {
      if (on) out += SGR.reset;
      out += want;
      on = want;
    }
    out += p.s;
  }
  return on ? out + SGR.reset : out;
}

/**
 * Inline content as pieces. A link shows its text followed by its target
 * in parentheses, unless the text is the target. A line break in the
 * source stays one, as the console shows it: a report often gives one fact
 * per line.
 */
function pieces(xs: MdInline[], look: Look): Piece[] {
  const out: Piece[] = [];
  for (const x of xs) {
    if (x.t === 'text') out.push({ s: x.s, ...look });
    else if (x.t === 'br') out.push({ s: '\n', ...look });
    else if (x.t === 'code') out.push({ s: x.s, ...look, d: true, k: true });
    else if (x.t === 'strong') out.push(...pieces(x.c, { ...look, b: true }));
    else if (x.t === 'em') out.push(...pieces(x.c, { ...look, i: true }));
    else {
      const label = pieces(x.c, look);
      out.push(...label);
      if (label.map((p) => p.s).join('') !== x.href) out.push({ s: ` (${x.href})`, ...look });
    }
  }
  return out;
}

/**
 * Pieces wrapped at spaces to lines of at most width columns; a word longer
 * than that is cut, and a line break starts a line. Code is never broken at
 * its spaces, nor are they squeezed: a code span is part of one word, and is
 * cut only when it is wider than a line.
 */
function wrap(ps: Piece[], width: number): Piece[][] {
  // Words: runs of non-space characters (and code), each a list of pieces; null for a line break.
  const words: (Piece[] | null)[] = [];
  let word: Piece[] = [];
  for (const p of ps) {
    if (p.k) {
      if (p.s) word.push(p);
      continue;
    }
    for (const part of p.s.split(/(\s+)/)) {
      if (!part) continue;
      if (/^\s/.test(part)) {
        if (word.length) words.push(word);
        word = [];
        for (const _ of part.matchAll(/\n/g)) words.push(null);
      } else word.push({ ...p, s: part });
    }
  }
  if (word.length) words.push(word);
  const lines: Piece[][] = [];
  let cur: Piece[] = [];
  let used = 0;
  for (const w of words) {
    if (!w) {
      lines.push(cur);
      cur = [];
      used = 0;
      continue;
    }
    const n = w.reduce((k, p) => k + columns(p.s), 0);
    if (used && used + 1 + n <= width) {
      // The space between two words in one style is in that style, so a bold line is one bold run.
      const before = cur[cur.length - 1]!;
      const after = w[0]!;
      const same = !!before.b === !!after.b && !!before.d === !!after.d && !!before.i === !!after.i;
      cur.push(same ? { ...after, s: ' ' } : { s: ' ' }, ...w);
      used += 1 + n;
      continue;
    }
    if (used) lines.push(cur);
    cur = [];
    used = 0;
    if (n <= width) {
      cur = [...w];
      used = n;
      continue;
    }
    // Too long for a line by itself (a long URL): cut it at the width.
    for (const p of w) {
      let rest = [...p.s];
      while (rest.length) {
        if (used === width) { lines.push(cur); cur = []; used = 0; }
        const take = rest.slice(0, width - used);
        cur.push({ ...p, s: take.join('') });
        used += take.length;
        rest = rest.slice(take.length);
      }
    }
  }
  if (used) lines.push(cur);
  return lines;
}

const BULLETS = ['•', '◦', '▪'];

/** Blocks as lines of at most width columns (code excepted), a blank line between blocks unless tight. */
function draw(bs: MdBlock[], width: number, color: boolean, nest: number, tight: boolean): string[] {
  const w = Math.max(width, 10);
  const dim = (s: string): string => line([{ s, d: true }], color);
  const out: string[] = [];
  for (const b of bs) {
    if (out.length && !tight) out.push('');
    switch (b.t) {
      case 'p':
        out.push(...wrap(pieces(b.c, {}), w).map((l) => line(l, color)));
        break;
      case 'h':
        out.push(...wrap(pieces(b.c, { b: true }), w).map((l) => line(l, color)));
        break;
      case 'hr':
        out.push(dim('─'.repeat(w)));
        break;
      case 'code':
        // Code keeps its lines: wrapping would change what it says.
        out.push(...b.s.split('\n').map((l) => (l ? `  ${dim(l)}` : '')));
        break;
      case 'raw':
        out.push(...b.s.split('\n'));
        break;
      case 'quote': {
        const bar = dim('│');
        out.push(...draw(b.c, w - 2, color, nest, false).map((l) => (l ? `${bar} ${l}` : bar)));
        break;
      }
      case 'list': {
        const marks = b.items.map((_, k) => (b.ordered ? `${b.start + k}.` : BULLETS[nest % BULLETS.length]!));
        const room = Math.max(...marks.map(columns)) + 1;
        b.items.forEach((item, k) => {
          const inner = draw(item, w - room, color, nest + 1, true);
          const mark = marks[k]!.padStart(b.ordered ? room - 1 : 1).padEnd(room);
          if (!inner.length) out.push(mark.trimEnd());
          inner.forEach((l, j) => out.push(j ? (l ? `${' '.repeat(room)}${l}` : '') : `${mark}${l}`));
        });
        break;
      }
      case 'table':
        out.push(...table(b, w, color));
        break;
    }
  }
  return out;
}

/**
 * A table: its columns aligned under a bold header when they fit the
 * width; otherwise each row as "header: value" lines, a blank line between rows.
 */
function table(b: Extract<MdBlock, { t: 'table' }>, width: number, color: boolean): string[] {
  const head = b.head.map((c) => pieces(c, { b: true }));
  const rows = b.rows.map((r) => r.map((c) => pieces(c, {})));
  const size = (ps: Piece[]): number => ps.reduce((k, p) => k + columns(p.s), 0);
  const widths = head.map((h, k) => Math.max(size(h), ...rows.map((r) => size(r[k]!))));
  const gap = '  ';
  if (widths.reduce((a, n) => a + n, 0) + gap.length * (widths.length - 1) <= width) {
    const row = (r: Piece[][]): string => r.map((c, k) => line([...c, { s: ' '.repeat(widths[k]! - size(c)) }], color)).join(gap).trimEnd();
    return [row(head), line([{ s: widths.map((n) => '─'.repeat(n)).join(gap), d: true }], color), ...rows.map(row)];
  }
  const out: string[] = [];
  rows.forEach((r, j) => {
    if (j) out.push('');
    r.forEach((c, k) => out.push(...wrap([...head[k]!, { s: ': ' }, ...c], width).map((l) => line(l, color))));
  });
  return out;
}

/** Plain text (not Markdown) wrapped to lines at most width columns wide, in one look. */
export function textLines(text: string, width: number, color: boolean, look: Look = {}): string[] {
  return wrap([{ s: text, ...look }], Math.max(width, 10)).map((l) => line(l, color));
}

/**
 * A Markdown document as terminal lines at most width columns wide (a code
 * line may be wider: it is shown as written): headings bold, list bullets
 * and numbers, block quotes behind a bar, code and rules dim, emphasis in
 * italics, and links as their text followed by the URL. With color off,
 * the same lines without the style escapes.
 */
export function terminalLines(text: string, width: number, color: boolean): string[] {
  return draw(parseMarkdown(text), width, color, 0, false);
}
