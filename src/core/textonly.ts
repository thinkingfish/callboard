// The behavior-change check's reading of files: which changed files are
// documentation, and, for a source file, what is left of it once its
// comments are removed. A docs task may change comments in code but nothing
// the code does, so two versions of a source file pass when what is left is
// the same. Pure: the caller reads the files from git.

/** How one language writes comments and strings. */
export interface Syntax {
  name: string;
  line: string[];
  /** Block comments open and close with these; Rust's nest. */
  block: { open: string; close: string; nests: boolean } | null;
  /** '#' starts a comment only at the start of a word (shells, YAML, TOML). */
  hashAtWordStart?: boolean;
  /** Quote characters that open a string; escapes with a backslash except where noted. */
  quotes: string[];
  /** Quotes in which a backslash escapes nothing (shell single quotes). */
  rawQuotes?: string[];
  /** Python's ''' and """. */
  triple?: boolean;
  /** A ' that does not close on the same short span is a lifetime or label, not a char literal (Rust, C). */
  charLiterals?: boolean;
  /** Rust raw strings: r"..." and r#"..."#. */
  rawStrings?: boolean;
  /** JavaScript regular expression literals, which can hold // and /*. */
  regexLiterals?: boolean;
}

const C_LIKE = { line: ['//'], block: { open: '/*', close: '*/', nests: false } };
const JS: Syntax = { name: 'javascript', ...C_LIKE, quotes: ['"', "'", '`'], regexLiterals: true };
const SYNTAXES: Record<string, Syntax> = {
  js: JS,
  c: { name: 'c', ...C_LIKE, quotes: ['"'], charLiterals: true },
  go: { name: 'go', ...C_LIKE, quotes: ['"', '`'], rawQuotes: ['`'], charLiterals: true },
  java: { name: 'java', ...C_LIKE, quotes: ['"'], charLiterals: true },
  rust: { name: 'rust', line: ['//'], block: { open: '/*', close: '*/', nests: true }, quotes: ['"'], charLiterals: true, rawStrings: true },
  css: { name: 'css', line: [], block: { open: '/*', close: '*/', nests: false }, quotes: ['"', "'"] },
  python: { name: 'python', line: ['#'], block: null, quotes: ['"', "'"], triple: true },
  shell: { name: 'shell', line: ['#'], block: null, quotes: ['"', "'"], rawQuotes: ["'"], hashAtWordStart: true },
  hash: { name: 'hash', line: ['#'], block: null, quotes: ['"', "'"], hashAtWordStart: true },
};

const BY_EXTENSION: Record<string, string> = {
  ts: 'js', tsx: 'js', mts: 'js', cts: 'js', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', cs: 'c', swift: 'c', kt: 'java', kts: 'java', scala: 'java', java: 'java',
  go: 'go', rs: 'rust', css: 'css', scss: 'js', less: 'js',
  py: 'python', pyi: 'python',
  sh: 'shell', bash: 'shell', zsh: 'shell',
  rb: 'hash', pl: 'hash', pm: 'hash', yaml: 'hash', yml: 'hash', toml: 'hash', r: 'hash', mk: 'hash',
};

const ext = (path: string) => {
  const base = path.split('/').pop() ?? path;
  if (base === 'Makefile' || base === 'Dockerfile') return 'mk';
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i + 1).toLowerCase() : '';
};

/** The comment syntax Callboard knows for a path, or null. */
export function syntaxFor(path: string): Syntax | null {
  const k = BY_EXTENSION[ext(path)];
  return k ? SYNTAXES[k]! : null;
}

/** TypeScript and JavaScript, which the check can also compare by transpiling. */
export function isScript(path: string): boolean {
  return ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'].includes(ext(path));
}

const PROSE = new Set(['md', 'markdown', 'mdx', 'rst', 'adoc', 'asciidoc', 'txt']);
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif', 'ico']);
const DIAGRAMS = new Set(['mmd', 'mermaid', 'dot', 'gv', 'puml', 'plantuml', 'd2', 'drawio', 'excalidraw']);
const PAGES = new Set(['html', 'htm']);

/** A path inside a directory named docs or doc. */
export function underDocs(path: string): boolean {
  return path.split('/').slice(0, -1).some((d) => d === 'docs' || d === 'doc');
}

export type FileClass = 'docs' | 'source' | 'other';

/**
 * Documentation passes the check as it is: prose, images, diagram sources,
 * a README, and HTML pages under a docs directory. A source file passes when
 * only its comments changed. Anything else is a change the developer judges.
 */
export function classify(path: string): FileClass {
  const e = ext(path);
  const base = path.split('/').pop() ?? path;
  if (PROSE.has(e) || IMAGES.has(e) || DIAGRAMS.has(e) || /^README(\.|$)/i.test(base)) return 'docs';
  if (PAGES.has(e) && underDocs(path)) return 'docs';
  if (syntaxFor(path)) return 'source';
  return 'other';
}

/**
 * The file with every comment blanked out: comment characters become spaces,
 * newlines stay, and strings stay as they are. Line numbers are unchanged, so
 * a line is code exactly when its stripped form is not blank.
 */
export function stripComments(text: string, s: Syntax): string {
  return lex(text, s).stripped;
}

/**
 * The lexer behind stripComments: the stripped text, and for each of its
 * characters whether it belongs to a string, character, or regular
 * expression literal, so later passes leave literal contents exactly as
 * they are, across line breaks too.
 */
function lex(text: string, s: Syntax): { stripped: string; literal: boolean[] } {
  const out: string[] = [];
  const literal: boolean[] = [];
  const keep = (chunk: string, lit: boolean) => {
    out.push(chunk);
    for (let k = 0; k < chunk.length; k++) literal.push(lit);
  };
  let i = 0;
  const n = text.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) keep(text[k] === '\n' ? '\n' : ' ', false);
  };
  const at = (tok: string) => text.startsWith(tok, i);
  // The last character of code before i that is not whitespace: decides whether a / opens a regex.
  let lastCode = '';
  let lastWord = '';
  while (i < n) {
    const ch = text[i]!;
    // Comments.
    if (s.block && at(s.block.open)) {
      let depth = 0;
      let k = i;
      while (k < n) {
        if (text.startsWith(s.block.open, k)) {
          depth++;
          k += s.block.open.length;
          if (!s.block.nests && depth > 1) depth = 1;
        } else if (text.startsWith(s.block.close, k)) {
          depth--;
          k += s.block.close.length;
          if (depth === 0) break;
        } else {
          k++;
        }
      }
      blank(i, k);
      i = k;
      continue;
    }
    const lineTok = s.line.find((t) => at(t));
    if (lineTok && (!s.hashAtWordStart || i === 0 || /\s/.test(text[i - 1]!))) {
      let k = text.indexOf('\n', i);
      if (k < 0) k = n;
      blank(i, k);
      i = k;
      continue;
    }
    // Strings, kept as they are.
    if (s.rawStrings && ch === 'r' && /^r(#*)"/.test(text.slice(i, i + 40)) && !/[A-Za-z0-9_]/.test(text[i - 1] ?? '')) {
      const hashes = /^r(#*)"/.exec(text.slice(i, i + 40))![1]!;
      const close = `"${hashes}`;
      const start = i + 2 + hashes.length;
      const end = text.indexOf(close, start);
      const k = end < 0 ? n : end + close.length;
      keep(text.slice(i, k), true);
      i = k;
      lastCode = '"';
      continue;
    }
    if (s.triple && (at('"""') || at("'''"))) {
      const q = text.slice(i, i + 3);
      let k = i + 3;
      while (k < n && !text.startsWith(q, k)) k += text[k] === '\\' ? 2 : 1;
      k = Math.min(n, k + 3);
      keep(text.slice(i, k), true);
      i = k;
      lastCode = '"';
      continue;
    }
    if (ch === "'" && s.charLiterals) {
      const m = /^'(?:\\[^']{1,10}|[^\\'\n])'/.exec(text.slice(i, i + 14));
      if (m) {
        keep(m[0], true);
        i += m[0].length;
        lastCode = "'";
        continue;
      }
      keep(ch, false); // A lifetime or a label.
      i++;
      lastCode = ch;
      continue;
    }
    if (s.quotes.includes(ch)) {
      const raw = s.rawQuotes?.includes(ch) ?? false;
      const multiline = ch === '`' || s.name === 'shell';
      let k = i + 1;
      while (k < n && text[k] !== ch) {
        if (!multiline && text[k] === '\n') break;
        k += !raw && text[k] === '\\' ? 2 : 1;
      }
      k = Math.min(n, k + 1);
      keep(text.slice(i, k), true);
      i = k;
      lastCode = ch;
      continue;
    }
    if (s.regexLiterals && ch === '/' && regexCanStart(lastCode, lastWord)) {
      const m = /^\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/.exec(text.slice(i, text.indexOf('\n', i) < 0 ? n : text.indexOf('\n', i)));
      if (m) {
        keep(m[0], true);
        i += m[0].length;
        lastCode = '/';
        continue;
      }
    }
    keep(ch, false);
    if (!/\s/.test(ch)) {
      if (/[A-Za-z0-9_$]/.test(ch)) lastWord = /[A-Za-z0-9_$]/.test(lastCode) ? lastWord + ch : ch;
      else lastWord = '';
      lastCode = ch;
    }
    i++;
  }
  return { stripped: out.join(''), literal };
}

const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);

function regexCanStart(lastCode: string, lastWord: string): boolean {
  if (lastCode === '') return true;
  if (/[A-Za-z0-9_$]/.test(lastCode)) return REGEX_AFTER_WORD.has(lastWord);
  return !/[)\]}"'`]/.test(lastCode);
}

/**
 * What a source file does, as far as comments go: its stripped lines with
 * blank ones dropped, each with its indentation kept, whitespace between
 * code collapsed, and trailing whitespace removed. Literals are kept exactly,
 * including the line breaks and whitespace inside a multiline string. Two
 * versions whose skeletons are equal differ only in comments and blank
 * lines outside literals.
 */
export function skeleton(text: string, s: Syntax): string[] {
  const { stripped, literal } = lex(text, s);
  const lines: string[] = [];
  let cur = '';
  let atIndent = true;
  let space = false;
  let content = false;
  for (let k = 0; k < stripped.length; k++) {
    const c = stripped[k]!;
    if (literal[k]) {
      if (space) cur += ' ';
      space = false;
      atIndent = false;
      content = true;
      cur += c;
    } else if (c === '\n') {
      if (content) lines.push(cur);
      cur = '';
      atIndent = true;
      space = false;
      content = false;
    } else if (/\s/.test(c)) {
      if (atIndent) cur += c;
      else space = true;
    } else {
      if (space) cur += ' ';
      space = false;
      atIndent = false;
      content = true;
      cur += c;
    }
  }
  if (content) lines.push(cur);
  return lines;
}

/** Per line (1-based index - 1): whether any code is on it, not only comments and whitespace. */
export function codeLines(text: string, s: Syntax): boolean[] {
  return stripComments(text, s).split('\n').map((l) => l.trim() !== '');
}

/** True when two versions of a source file differ only in comments and blank lines. */
export function sameCode(before: string, after: string, s: Syntax): boolean {
  const a = skeleton(before, s);
  const b = skeleton(after, s);
  return a.length === b.length && a.every((l, k) => l === b[k]);
}

export interface Hunk {
  header: string;
  oldStart: number;
  oldLines: string[];
  newStart: number;
  newLines: string[];
}

/** The hunks of a `git diff -U0` of one file. */
export function parseHunks(diff: string): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  for (const line of diff.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      cur = { header: line, oldStart: Number(m[1]), oldLines: [], newStart: Number(m[2]), newLines: [] };
      hunks.push(cur);
    } else if (cur && line.startsWith('-') && !line.startsWith('---')) {
      cur.oldLines.push(line.slice(1));
    } else if (cur && line.startsWith('+') && !line.startsWith('+++')) {
      cur.newLines.push(line.slice(1));
    }
  }
  return hunks;
}

/**
 * The hunks that touch code: a removed line that held code in the old
 * version or an added line that holds code in the new one. When none does,
 * yet the files differ in code (a comment opener added on its own line can
 * turn the lines below it into comment), every hunk is returned.
 */
export function codeHunks(hunks: Hunk[], before: string, after: string, s: Syntax): Hunk[] {
  const oldCode = codeLines(before, s);
  const newCode = codeLines(after, s);
  const touches = hunks.filter((h) =>
    h.oldLines.some((_, k) => oldCode[h.oldStart - 1 + k]) || h.newLines.some((_, k) => newCode[h.newStart - 1 + k]));
  return touches.length ? touches : hunks;
}

/** Whether any comment changed between two versions: the comment text, line by line. */
export function commentsChanged(before: string, after: string, s: Syntax): boolean {
  const comments = (t: string) => {
    const stripped = stripComments(t, s);
    let out = '';
    for (let k = 0; k < t.length; k++) out += stripped[k] === t[k] ? (t[k] === '\n' ? '\n' : ' ') : t[k];
    return out.split('\n').map((l) => l.trim()).filter(Boolean);
  };
  const a = comments(before);
  const b = comments(after);
  return a.length !== b.length || a.some((l, k) => l !== b[k]);
}
