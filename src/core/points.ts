// The advisor's points: what it holds against a change or its text, each with
// a name (B459.1 of a briefing, K24.2 of a look), which the author answers
// before the developer is asked. Pure: src/points.ts keeps them.
import { outline, spanOf } from './sections.ts';

const MARKER = /^ {0,1}(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)/;

/** Where each top-level item of a list starts, by line; a marker inside fenced code starts none. */
function itemStarts(lines: readonly string[]): number[] {
  const o = outline(lines);
  return lines.flatMap((l, i) => (!o[i]!.code && MARKER.test(l) ? [i] : []));
}

/** A list's top-level items, each whole without its marker; or why the text is not one list. */
export function listItems(text: string): { items: string[]; problem: string | null } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const starts = itemStarts(lines);
  if (!starts.length) return { items: [], problem: 'it is not a list: start each point with "- "' };
  if (lines.slice(0, starts[0]).some((l) => l.trim())) return { items: [], problem: 'it has text before its first item: make each point an item of the list' };
  const items = starts.map((s, i) => {
    const width = MARKER.exec(lines[s]!)![0].length;
    const own = lines.slice(s, starts[i + 1] ?? lines.length);
    return own.map((l, j) => (j ? l.slice(Math.min(width, /^\s*/.exec(l)![0].length)) : l.slice(width))).join('\n').trim();
  });
  return { items, problem: items.some((x) => !x) ? 'one of its items says nothing' : null };
}

/** An author's answer to one point: kept as it is, or fixed by a commit, by the text, or by both. */
export interface Settled {
  name: string;
  kept: boolean;
  commit: string | null;
  text: boolean;
  why: string;
}

/** Points as a Markdown list, each under the name the author answers it by. */
export const namedList = (points: readonly { name: string; text: string }[]): string =>
  points.map((p) => `- ${p.name} ${p.text.replace(/\n(?=[^\n])/g, '\n  ')}`).join('\n');

/** The lines an author may answer with, for the prompt and a refusal. */
export const SETTLE_FORM = [
  '<point> fixed in <commit>: <how>',
  '<point> fixed in text: <how>',
  '<point> fixed in <commit> and text: <how>',
  '<point> kept: <why>',
] as const;

const NAME = /^(?:[-*+]\s+)?[`*]*([BK]\d+\.\d+)[`*]*\s+(.*)$/;
const ANSWER = /^(?:(kept)|fixed in (?:([0-9a-f]{7,64})(?: (and text))?|(text)))\s*:\s*(.*)$/i;

/** The author's answers to the points named, one each; problems say what is not so, and then nothing is recorded. owed: which of them must have one, given those answered; all, unless told otherwise. */
export function parseSettle(text: string, names: readonly string[], owed: (said: readonly string[]) => readonly string[] = () => names): { answers: Settled[]; problems: string[] } {
  const answers: Settled[] = [];
  const problems: string[] = [];
  let cur: Settled | null = null;
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    const m = NAME.exec(line);
    if (!m) {
      // A line that goes on from the one above is part of that answer.
      if (cur && /^\s/.test(raw)) cur.why = `${cur.why} ${line}`.trim();
      else problems.push(`"${line.slice(0, 60)}" cannot be read as an answer`);
      continue;
    }
    const a = ANSWER.exec(m[2]!.replace(/`/g, ''));
    if (!a) {
      problems.push(`"${line.slice(0, 60)}" cannot be read as an answer`);
      // Named, though not answered: the line below says so once.
      cur = null;
      answers.push({ name: m[1]!, kept: true, commit: null, text: false, why: '?' });
      continue;
    }
    // The reason as written, its code spans included.
    const why = m[2]!.slice(m[2]!.indexOf(':') + 1).trim();
    cur = { name: m[1]!, kept: !!a[1], commit: a[2]?.toLowerCase() ?? null, text: !!a[3] || !!a[4], why };
    answers.push(cur);
  }
  for (const x of new Set(answers.map((y) => y.name))) {
    if (!names.includes(x)) problems.push(`${x} is not a point you were sent`);
    if (answers.filter((y) => y.name === x).length > 1) problems.push(`${x} is answered twice`);
  }
  for (const n of owed(answers.map((y) => y.name))) if (!answers.some((x) => x.name === n)) problems.push(`${n} has no answer`);
  for (const x of answers) if (!x.why) problems.push(`${x.name} gives no reason`);
  return { answers, problems };
}

/** A point's answer, as its row keeps it. kept is null until it is answered. */
export interface PointAnswer {
  kept: number | null;
  fix_commit: string | null;
  fix_text: number;
}

/** What a question carries of a claimed fix. */
export interface Carried {
  /** Its commit contains the commit the author named. */
  hasCommit: boolean;
  /** It was asked after the points were sent, with a text other than the one they were made on. */
  newText: boolean;
}

/** Whether a point is fixed beside a question: only by the replacement its author named, each part of it. */
export function countsFixed(p: PointAnswer, at: Carried): boolean {
  if (p.kept !== 0) return false;
  return (!p.fix_commit || at.hasCommit) && (!p.fix_text || at.newText);
}

/** What became of a point, in one line. at says what the question it is shown beside carries, for a claim that does not count yet. */
export function answerWords(p: PointAnswer & { answer: string | null; fixed_at: string | null }, at: Carried = { hasCommit: true, newText: true }): string {
  if (p.kept === null) return 'open: the author has not answered it';
  if (p.kept) return `kept: ${p.answer}`;
  const lacks = [p.fix_commit && !at.hasCommit ? 'commit' : '', p.fix_text && !at.newText ? 'text' : ''].filter(Boolean);
  if (!p.fixed_at && lacks.length) return `open: the author says it is fixed, but not in this ${lacks.join(' or ')}: ${p.answer}`;
  const by = [p.fix_commit?.slice(0, 10), p.fix_text ? 'the text' : ''].filter(Boolean).join(' and ');
  return `fixed in ${by}: ${p.answer}`;
}

/** A briefing without some of the points under "Where I disagree", by number from 1; the section goes when none is left. */
export function withoutPoints(briefing: string, fixed: readonly number[]): string {
  if (!fixed.length) return briefing;
  const lines = briefing.split('\n');
  const span = spanOf(lines, 'Where I disagree');
  if (!span) return briefing;
  const body = lines.slice(span.start + 1, span.end);
  const starts = itemStarts(body);
  const left = starts.flatMap((s, i) => (fixed.includes(i + 1) ? [] : body.slice(s, starts[i + 1] ?? body.length)));
  const kept = starts.length === 0 ? body : left.length ? [...body.slice(0, starts[0]), ...left] : null;
  return [...lines.slice(0, span.start), ...(kept ? [lines[span.start]!, ...kept] : []), ...lines.slice(span.end)].join('\n').trim();
}
