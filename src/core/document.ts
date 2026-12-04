// Questions that carry a document: the kinds there are, a line diff of the
// developer's edit, and the answer text an approval or a comment becomes.
// Pure: the files and the database are documents.ts's.

/** Question kinds besides a plain one. pr-body: approve a PR body, given as a file. */
export const QUESTION_KINDS = ['pr-body'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

export function isQuestionKind(s: string): s is QuestionKind {
  return (QUESTION_KINDS as readonly string[]).includes(s);
}

/** A document a question carries is at most this large, and a comment on it too. */
export const DOC_LIMIT = 64 * 1024;

export interface DiffLine {
  op: ' ' | '-' | '+';
  text: string;
}

/** Above this many cells, the middle of a diff is shown as removed and added whole. */
const DIFF_CELLS = 4_000_000;

/**
 * A line diff of b against a: the longest common subsequence, after the
 * common head and tail are taken off. Lines end at \n; a final newline does
 * not make an empty last line.
 */
export function lineDiff(a: string, b: string): DiffLine[] {
  const split = (s: string) => (s === '' ? [] : s.replace(/\n$/, '').split('\n'));
  const x = split(a);
  const y = split(b);
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const xs = x.slice(head, x.length - tail);
  const ys = y.slice(head, y.length - tail);
  const out: DiffLine[] = x.slice(0, head).map((text) => ({ op: ' ', text }));
  if (xs.length * ys.length > DIFF_CELLS) {
    out.push(...xs.map((text) => ({ op: '-' as const, text })), ...ys.map((text) => ({ op: '+' as const, text })));
  } else {
    // len[i][j]: the LCS length of xs[i..] and ys[j..], in one flat array.
    const w = ys.length + 1;
    const len = new Uint32Array((xs.length + 1) * w);
    for (let i = xs.length - 1; i >= 0; i--) {
      for (let j = ys.length - 1; j >= 0; j--) {
        len[i * w + j] = xs[i] === ys[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    while (i < xs.length || j < ys.length) {
      if (i < xs.length && j < ys.length && xs[i] === ys[j]) {
        out.push({ op: ' ', text: xs[i]! });
        i++;
        j++;
      } else if (i < xs.length && (j === ys.length || len[(i + 1) * w + j]! >= len[i * w + j + 1]!)) {
        // A removal comes before the addition that replaces it.
        out.push({ op: '-', text: xs[i]! });
        i++;
      } else {
        out.push({ op: '+', text: ys[j]! });
        j++;
      }
    }
  }
  out.push(...x.slice(x.length - tail).map((text) => ({ op: ' ' as const, text })));
  return out;
}

/** "2 lines removed, 3 added", or "no line changed" for a change only in the final newline. */
export function diffSummary(a: string, b: string): string {
  const d = lineDiff(a, b);
  const removed = d.filter((l) => l.op === '-').length;
  const added = d.filter((l) => l.op === '+').length;
  if (!removed && !added) return 'no line changed';
  const lines = (n: number) => `${n} line${n === 1 ? '' : 's'}`;
  if (!removed) return `${lines(added)} added`;
  if (!added) return `${lines(removed)} removed`;
  return `${lines(removed)} removed, ${added} added`;
}

export interface DocAnswer {
  /** Approve (the developer clicked Approve) or comment (Send comment). */
  approve: boolean;
  comment: string;
  /** The developer's version of the document, when they changed it. */
  edited: { path: string; base: string; summary: string } | null;
}

/**
 * The answer text the asker receives. An approval is "open it", and names
 * the developer's version when there is one; a comment is the developer's
 * words, followed by their version when they also edited the document.
 */
/**
 * Whether a typed answer to a PR-body question approves it: "open it" alone
 * (a full stop or "!" allowed). "open it once the date is set" is a
 * comment, not an approval: Callboard acts on an approval at once, so it
 * must be unconditional. The dialog and --approve approve by their flag,
 * never by this text.
 */
export function approves(answer: string): boolean {
  return /^open it[.!]?$/i.test(answer.trim());
}

/**
 * Whether an answer recorded before approvals were stored approved the body,
 * and which saved version: "open it" alone (the asker's copy), the text
 * docAnswer wrote for an approval with a note (the asker's copy), or for an
 * approval of the developer's own version, naming one of the question's
 * saved versions by its path (that version). Undefined when it approved
 * nothing. For the migration only: live answers go by approves and the flag.
 */
export function approvedBefore(answer: string, mine: readonly { id: number; path: string }[], asked: number): number | undefined {
  if (approves(answer) || answer.startsWith('open it\n\nA note from the developer: ')) return asked;
  return mine.find((d) => answer.startsWith(`open it. Use the body at ${d.path} exactly, without changes: it is the developer's version of the body you asked about `))?.id;
}

/** Whether an answer to the no-PR decision closes the task: "close it" alone. Anything else sends it back. */
export function closesWithNoPr(answer: string): boolean {
  return /^close it[.!]?$/i.test(answer.trim());
}

export function docAnswer(a: DocAnswer): string {
  const comment = a.comment.trim();
  const against = a.edited ? `(compared with the copy you asked about, ${a.edited.base}: ${a.edited.summary})` : '';
  if (a.approve) {
    const parts = [a.edited
      ? `open it. Use the body at ${a.edited.path} exactly, without changes: it is the developer's version of the body you asked about ${against}.`
      : 'open it'];
    if (comment) parts.push(`A note from the developer: ${comment}`);
    return parts.join('\n\n');
  }
  return a.edited ? `${comment}\n\nThe developer also edited the body: their version is at ${a.edited.path} ${against}. Start your revision from it.` : comment;
}
