// Attention's sections: what each item asks of the developer. The console's
// attention view and `callboard attention` both list items under these
// headings, in this order, each keeping attention's own order within it.
// The page gets ATTENTION_SECTIONS put in by the server.
//
// The last, waiting, holds no item: the console shows under it, dimmed, one
// pane for the sessions idle on their turn that wait on work they started,
// which is still making progress (a test run in the queue, a build); the
// CLI gives them one line. A delegated task's such sessions count with the
// delegate's items instead. They need nothing from the developer until that
// work ends or stops making progress, or they have waited longer than
// waiting-after; then they are idle turns, under what looks wrong.

export const ATTENTION_SECTIONS = [
  { key: 'pr-body', heading: 'PR bodies to approve' },
  { key: 'question', heading: 'Questions for you' },
  { key: 'finished', heading: 'Finished work to read' },
  { key: 'wrong', heading: 'Something looks wrong' },
  { key: 'housekeeping', heading: 'Housekeeping' },
  { key: 'waiting', heading: 'Waiting on work they started' },
] as const;

export type AttentionSection = (typeof ATTENTION_SECTIONS)[number]['key'];

/** Work that ended and waits for you to read it, then acknowledge it or close the task. */
const FINISHED = new Set(['converged', 'finished', 'no-go', 'merged', 'digest']);

/** Something that did not go as it should: a session, a launch, a prompt, a signal, the watcher, the tick lock, tmux, a rename not finished. */
const WRONG = new Set([
  'watcher', 'lock', 'tmux', 'stopped', 'idle', 'signal-rejected', 'profile', 'session-ended', 'submission-warning', 'round-changed',
  'close-left', 'close-waits', 'memory', 'advisor-waiting', 'advisor-full', 'pr-watch', 'github', 'writer-failed', 'writer-repo', 'writer-waiting', 'publish', 'ci', 'stack',
  'schedule-error', 'schedule-skipped', 'schedule-merge', 'price', 'rename',
]);

/** Routine steps that keep work moving: a prompt to relay, a session to hand back, a task to start or resume, space or a place under the session limit to free, a policy to look at again. */
const HOUSEKEEPING = new Set(['cleanup', 'typed', 'relay', 'ready', 'parked', 'waiting: session limit', 'waiting: you', 'policy']);

/**
 * The section an item of this kind goes under. prBody: the item is a
 * question that asks you to approve a PR body; a body edited on GitHub
 * asks you which one stands, so it goes there too. Anything not named here,
 * such as a held verdict or a derived task to accept, is a question for you.
 */
export function attentionSection(kind: string, prBody = false): AttentionSection {
  if (kind === 'decision') return prBody ? 'pr-body' : 'question';
  if (kind === 'pr-body-edited') return 'pr-body';
  if (FINISHED.has(kind)) return 'finished';
  if (HOUSEKEEPING.has(kind)) return 'housekeeping';
  // A launch short of memory or held by pressure is [waiting: ...] too.
  if (WRONG.has(kind) || kind.startsWith('launch-') || kind.startsWith('handoff-') || kind.startsWith('waiting')) return 'wrong';
  return 'question';
}

/**
 * The item's own number, which its heading shows beside its task's ID: the
 * one its key carries (decision:Q306, signal-rejected:S12), when the
 * developer types it in the command the item offers. Null for an item whose
 * command names only the task.
 */
export function itemRef(i: { key: string; action: string }): string | null {
  return i.key.split(':').slice(1).find((x) => /^[A-Z]\d+$/.test(x) && new RegExp(`\\b${x}\\b`).test(i.action)) ?? null;
}

/** Items in section order, attention's own order kept within each section. */
export function bySection<T extends { section: AttentionSection }>(items: T[]): T[] {
  const at = (s: AttentionSection) => ATTENTION_SECTIONS.findIndex((x) => x.key === s);
  return items.map((i, n) => ({ i, n })).sort((a, b) => at(a.i.section) - at(b.i.section) || a.n - b.n).map((x) => x.i);
}

/** A question's item in parts: who asks it, the question, and what else goes with it (its context first, then what Callboard adds), each a paragraph. */
export interface Asked { from: string; question: string; rest: string[] }

/** The parts of a question's item, and its text in one piece for what takes a line. */
export function askedItem(from: string, qn: { text: string; context: string | null }, more: string[] = []): { asks: Asked; text: string } {
  const rest = [...(qn.context ? [qn.context] : []), ...more.filter(Boolean)];
  return { asks: { from, question: qn.text, rest }, text: `${from}: ${[qn.text, ...rest].join(' ')}` };
}

/** An item's text as a terminal shows it, indented: a question as a paragraph of its own, with a blank line before and after it. */
export function itemTextLines(i: { text: string; asks?: Asked }): string {
  if (!i.asks) return `   ${i.text}`;
  const paragraphs = [`${i.asks.from}:`, i.asks.question, ...i.asks.rest];
  return `${paragraphs.map((p) => p.trim().split('\n').map((l) => (l.trim() ? `   ${l}` : '')).join('\n')).join('\n\n')}\n`;
}

/** One step of an item's action: how it follows the one before (then), stands in for it (or), or neither, and what to do. */
export interface ActionStep { how: '' | 'then' | 'or'; text: string }

/** Where the quote, parenthesis, or <placeholder> opening at i ends, or i when none opens there. */
function groupEnd(s: string, i: number): number {
  const c = s[i]!;
  // An apostrophe inside or after a word opens nothing.
  if (c === '"' || c === '`' || (c === "'" && !/[\w>]/.test(s[i - 1] ?? ''))) {
    // Inside double quotes a backslash keeps the next character; inside single quotes it is only itself, as in the shell.
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\\' && c === '"') j++;
      else if (s[j] === c) return j;
    }
    return i;
  }
  const close = c === '(' ? ')' : c === '<' ? '>' : null;
  if (!close) return i;
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === close) return j;
    j = s[j] === '\\' ? j + 1 : groupEnd(s, j);
  }
  return i;
}

/**
 * An action as its steps, one to a line wherever it shows. The text says
 * where each begins: after a semicolon or the end of a sentence, and at
 * ", then" and ", or". Nothing inside quotes, parentheses, or a
 * <placeholder> begins one, so a command stays whole; nor does ", or" inside
 * a condition ("if it fails, or does not list ...").
 */
export function actionSteps(action: string): ActionStep[] {
  const cuts: number[] = [];
  let from = 0;
  for (let i = 0; i < action.length; i++) {
    // An escaped quote opens nothing: a quoted path with an apostrophe is 'a'\''b'.
    if (action[i] === '\\') { i++; continue; }
    const end = groupEnd(action, i);
    if (end > i) { i = end; continue; }
    const rest = action.slice(i);
    const cut = /^(;|\.(?= [A-Z])|,(?= then\b)|(?= then: )|,(?= or\b))/.exec(rest);
    if (!cut) continue;
    if (/^, or\b/.test(rest) && /^\W*(or |then )?(if|when|once|until)\b[^:]*$/i.test(action.slice(from, i))) continue;
    cuts.push(i);
    from = i + 1;
  }
  return [...cuts, action.length].map((end, n) => action.slice(n ? cuts[n - 1]! : 0, end).replace(/^[;.,]?\s*/, '').trim())
    .filter(Boolean)
    .map((text, n) => {
      const m = n ? /^(then|or)\b[:,]?\s*/i.exec(text) : null;
      return { how: m ? (m[1]!.toLowerCase() as 'then' | 'or') : '', text: (m ? text.slice(m[0].length) : text).replace(/(?<!\.)\.$/, '') };
    });
}

/** A step as a line of its own. */
export const stepLine = (x: ActionStep): string => (x.how ? `${x.how} ${x.text}` : x.text);

/** An action as a terminal shows it under its item: an arrow, then a step to a line. */
export const stepsText = (action: string): string => `→ ${actionSteps(action).map(stepLine).join('\n     ')}`;
