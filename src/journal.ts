// callboard journal: the engineering journal's index, generated from each
// entry's frontmatter and printed, never written to a file. The journal keeps
// no index table, so two branches that each add an entry do not conflict.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const JOURNAL_DIR = 'docs/journal';
/** The statuses an entry's frontmatter may hold (engineering-journal). */
export const ENTRY_STATUSES = ['open', 'shipped', 'no-go', 'superseded'] as const;

/** An entry file's name: YYYY-MM-DD-<slug>.md. */
const ENTRY_NAME = /^(\d{4}-\d{2}-\d{2})-[\w.-]+\.md$/;

export interface JournalEntry {
  file: string;
  opened: string;
  title: string;
  status: string | null;
  prs: number[];
  /** What is wrong with the entry's frontmatter, if anything. */
  problems: string[];
}

/** The frontmatter block between the leading --- lines, or null. */
function frontmatter(text: string): string | null {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? null;
}

/**
 * One frontmatter field's value, or null. A quoted value is read up to its
 * closing quote; otherwise a YAML comment (# at the start or after
 * whitespace) ends the value, as in `status: open  # open | shipped`.
 */
export function field(text: string, name: string): string | null {
  const fm = frontmatter(text);
  if (fm === null) return null;
  const m = new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(fm);
  if (!m) return null;
  const raw = m[1]!;
  const quoted = /^(["'])(.*?)\1/.exec(raw);
  const v = quoted ? quoted[2]! : raw.replace(/(^|\s)#.*$/, '').trim();
  return v === '' ? null : v;
}

/** An entry, read from its file name and text. */
export function parseEntry(file: string, text: string): JournalEntry {
  const problems: string[] = [];
  const status = field(text, 'status')?.toLowerCase() ?? null;
  if (status === null) problems.push('no status in its frontmatter');
  else if (!(ENTRY_STATUSES as readonly string[]).includes(status)) problems.push(`status "${status}" is not ${ENTRY_STATUSES.join(', ')}`);
  const opened = field(text, 'opened') ?? ENTRY_NAME.exec(file)?.[1] ?? '';
  if (!field(text, 'opened')) problems.push('no opened date in its frontmatter');
  const prsField = field(text, 'prs');
  const prs = prsField ? [...prsField.matchAll(/\d+/g)].map((m) => Number(m[0])) : [];
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, '');
  const title = /^#[ \t]+(.+)$/m.exec(body)?.[1]?.trim() ?? file.replace(/\.md$/, '');
  return { file, opened, title, status, prs, problems };
}

/** The repository's journal directory: under the git top level of `repo`, or `repo` itself outside git. */
export function journalDir(repo: string): string {
  let top = resolve(repo);
  try {
    top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    /* not a git checkout: use the path as given */
  }
  return join(top, JOURNAL_DIR);
}

/**
 * Every entry in `dir`, sorted by file name, which is the order they were
 * opened in: entries are named YYYY-MM-DD-<slug>.md. README.md and other
 * files not named that way are not entries.
 */
export function readJournal(dir: string): JournalEntry[] {
  return readdirSync(dir)
    .filter((f) => ENTRY_NAME.test(f))
    .sort()
    .map((f) => parseEntry(f, readFileSync(join(dir, f), 'utf8')));
}

/**
 * The table callboard journal prints: date, status, PR, and title, one entry
 * per line. An entry whose frontmatter names no PR yet shows the PR Callboard
 * recorded for the task whose branch changes it, if `known` has one.
 */
export function journalTable(entries: JournalEntry[], known: ReadonlyMap<string, number> = new Map()): string {
  if (!entries.length) return 'no entries';
  const pr = (e: JournalEntry) => (e.prs.length ? e.prs.map((n) => `#${n}`).join(' ') : known.has(e.file) ? `#${known.get(e.file)}` : '-');
  const rows = entries.map((e) => [e.opened, e.status ?? '?', pr(e), e.title]);
  const head = ['OPENED', 'STATUS', 'PR', 'TITLE'];
  const widths = head.slice(0, -1).map((h, i) => Math.max(h.length, ...rows.map((r) => r[i]!.length)));
  const line = (r: string[]) => r.map((c, i) => (i < widths.length ? c.padEnd(widths[i]!) : c)).join('  ');
  return [line(head), ...rows.map(line)].join('\n');
}

/** callboard journal's output and exit code: 1 when an entry's frontmatter has a problem. */
export function journalCommand(repo: string, status?: string, known?: ReadonlyMap<string, number>): { out: string; err: string; code: number } {
  const dir = journalDir(repo);
  if (!existsSync(dir)) return { out: '', err: `no journal at ${dir}`, code: 1 };
  if (status !== undefined && !(ENTRY_STATUSES as readonly string[]).includes(status)) {
    return { out: '', err: `--status is ${ENTRY_STATUSES.join(', ')}, not "${status}"`, code: 1 };
  }
  const all = readJournal(dir);
  const shown = status === undefined ? all : all.filter((e) => e.status === status);
  const err = all.flatMap((e) => e.problems.map((p) => `${JOURNAL_DIR}/${e.file}: ${p}`)).join('\n');
  return { out: journalTable(shown, known), err, code: err ? 1 : 0 };
}
