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
