// Which converged changes the advisor reads. A read costs a session and
// holds the question to the developer, so it goes where one is likely to
// help: a change to what the repository says matters, one that touches
// another task's work, one the review found hard, or one the reviewer asks a
// second opinion on. Pure: src/route.ts gathers the facts.
import { outline } from './sections.ts';
import { type AdvisorPaths, matches } from './scope.ts';
import type { AdvisorSetting } from './prefs.ts';

/** From how many review rounds with findings a change counts as one the review found hard. */
export const MANY_ROUNDS = 3;

/** One skipped change in this many is read anyway, to show what the rules miss. */
export const SAMPLE_EVERY = 5;

/** How many of them a workspace's sample has: then it ends, and the digest gives what it showed, for the developer to decide. */
export const SAMPLE_SIZE = 20;

export interface RouteFacts {
  /** The advisor preference. */
  setting: AdvisorSetting;
  /** A changed file the repository wants read, and its class. */
  readPath: { file: string; name: string } | null;
  /** An open task this one builds on, or that builds on it. */
  linked: string | null;
  /** A changed code file that another open task or PR of the workspace changes. */
  shared: { file: string; task: string } | null;
  /** Review rounds with findings on the implementation. */
  rounds: number;
  docs: boolean;
  /** The kinds the change is all of, when the repository has every changed file skipped. */
  onlySkipped: string | null;
  /** What the reviewer said in the converging round. */
  reviewer: { yes: boolean; why: string } | null;
}

export interface Route {
  go: 'read' | 'skip' | 'off';
  /** Why, as the end of "because …": no capital and no full stop. */
  why: string;
}

/** Read or skip, by the first rule that holds. */
export function routeOf(f: RouteFacts): Route {
  if (f.setting === 'off') return { go: 'off', why: 'the advisor is off for this work' };
  if (f.setting === 'every') return { go: 'read', why: 'you have every change read' };
  if (f.readPath) return { go: 'read', why: `it changes ${f.readPath.file} (${f.readPath.name})` };
  if (f.linked) return { go: 'read', why: `it is linked to ${f.linked}, which is open` };
  if (f.shared) return { go: 'read', why: `it changes ${f.shared.file}, as ${f.shared.task} does, which is open` };
  if (f.rounds >= MANY_ROUNDS && !f.docs) return { go: 'read', why: `its review took ${f.rounds} rounds with findings` };
  if (f.docs) return { go: 'skip', why: 'it is a docs task, which an editor and a trial reader have read' };
  if (f.onlySkipped) return { go: 'skip', why: `it changes only ${f.onlySkipped}` };
  if (f.reviewer) return { go: f.reviewer.yes ? 'read' : 'skip', why: `the reviewer ${f.reviewer.yes ? 'asks for' : 'sees no need of'} a second opinion: ${f.reviewer.why}` };
  return { go: 'read', why: 'nothing says it can be skipped' };
}

/** Whether a skipped change of this task is read anyway: by a hash of its ID, so the answer is the same each time. */
export function sampled(taskId: string): boolean {
  let h = 0x811c9dc5;
  for (let i = 0; i < taskId.length; i++) h = Math.imul(h ^ taskId.charCodeAt(i), 0x01000193) >>> 0;
  // IDs differ in their last characters alone, which FNV leaves in the low bits: mix them through.
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) % SAMPLE_EVERY === 0;
}

/** The route with the sample drawn: a skipped change picked for it is read, while the sample is open. */
export function settledRoute(f: RouteFacts, taskId: string, open: boolean): Route & { sampled: boolean } {
  const r = routeOf(f);
  if (r.go !== 'skip' || !open || !sampled(taskId)) return { ...r, sampled: false };
  return { go: 'read', why: `one skipped change in five is read anyway; otherwise skipped, since ${r.why}`, sampled: true };
}

/** What the changed files say of a change, by the repository's declaration. */
export function pathFacts(files: readonly string[], decl: AdvisorPaths | null): Pick<RouteFacts, 'readPath' | 'onlySkipped'> {
  if (!decl) return { readPath: null, onlySkipped: null };
  for (const c of decl.read) {
    const file = files.find((f) => matches(f, c.paths));
    if (file) return { readPath: { file, name: c.name }, onlySkipped: null };
  }
  const classes = files.map((f) => decl.skip.find((c) => matches(f, c.paths)));
  if (!files.length || classes.includes(undefined)) return { readPath: null, onlySkipped: null };
  return { readPath: null, onlySkipped: listed(decl.skip.filter((c) => classes.includes(c)).map((c) => c.name)) };
}

function listed(names: readonly string[]): string {
  if (names.length < 3) return names.join(' and ');
  return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
}

/** The reviewer's line in a round: whether a second opinion would help, and why. The last one counts; null for none that can be read. */
export function secondOpinion(round: string): { yes: boolean; why: string } | null {
  const lines = round.split('\n');
  const o = outline(lines);
  let found: { yes: boolean; why: string } | null = null;
  lines.forEach((raw, i) => {
    if (o[i]!.code) return;
    const m = /^\s*(?:[-*+]\s+)?second opinion\s*:\s*(yes|no)\b(.*)$/i.exec(raw.replace(/[*_`]/g, '').trimEnd());
    if (!m) return;
    const why = m[2]!.replace(/^[\s,.;:–—-]+/, '').replace(/[.\s]+$/, '');
    found = { yes: m[1]!.toLowerCase() === 'yes', why: why || 'it gave no reason' };
  });
  return found;
}

const FIGURE = /(?<![\w.#])\d[\d,]*(?:\.\d+)?\s?(?:%|(?:ns|µs|us|ms|s|sec|secs|seconds?|min|mins|minutes?|h|hours?|days?|times|x|[KMGT]i?B|bytes?)(?![\w]))/i;

/** Whether a text gives a figure with a unit, outside code: what the looks found overstated most. */
export function givesFigure(text: string): boolean {
  const lines = text.split('\n');
  const o = outline(lines);
  return FIGURE.test(lines.filter((_, i) => !o[i]!.code).join('\n').replace(/`[^`\n]*`/g, ' '));
}
