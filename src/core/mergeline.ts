// The merge line of a repository's base branch: the pure rules for the order
// its PRs are to merge in, for moving one to the front, and for what each
// shows. src/mergeline.ts reads the facts. Callboard merges nothing from it
// by itself but an auto-merge run's PR (src/schedule.ts).
import { ordinal } from './stacks.ts';

/** A PR whose text the developer approved at some time. */
export interface LinePr {
  task: string;
  number: number;
  /** Its stored place (tasks.merge_place); null when nothing in the line was moved since it joined. */
  place: number | null;
  /** When the developer first approved its text. */
  approvedAt: string;
}

/** What each task is stacked on, by task; tasks with no PR in the line count too. */
export type Stacked = ReadonlyMap<string, readonly string[]>;

/**
 * The order: by stored place, those with none after the rest; then by first
 * approval; then by number. Each PR pulls those it is stacked on to just
 * before itself, so none is ever ahead of one below it. The links have no cycle.
 */
export function lineOrder(prs: readonly LinePr[], below: Stacked): string[] {
  const sorted = [...prs].sort((a, b) => ((a.place ?? Infinity) === (b.place ?? Infinity) ? 0 : (a.place ?? Infinity) - (b.place ?? Infinity))
    || (a.approvedAt < b.approvedAt ? -1 : a.approvedAt > b.approvedAt ? 1 : a.number - b.number)).map((p) => p.task);
  const out: string[] = [];
  const seen = new Set<string>();
  const put = (task: string) => {
    if (seen.has(task)) return;
    seen.add(task);
    for (const b of inOrder(below.get(task) ?? [], sorted)) put(b);
    if (sorted.includes(task)) out.push(task);
  };
  sorted.forEach(put);
  return out;
}

const inOrder = (tasks: readonly string[], order: readonly string[]) => [...tasks].sort((a, b) => order.indexOf(a) - order.indexOf(b));

/** The tasks one is stacked on, directly or through others. */
function allBelow(below: Stacked, task: string, seen = new Set<string>()): Set<string> {
  for (const b of below.get(task) ?? []) if (!seen.has(b)) allBelow(below, b, seen.add(b));
  return seen;
}

/** Moves a PR to the front, with those it is stacked on before it. passed: the PRs that were ahead of any of them. */
export function moveToFront(prs: readonly LinePr[], below: Stacked, task: string): { order: string[]; moved: string[]; passed: string[] } {
  const was = lineOrder(prs, below);
  const with_ = allBelow(below, task).add(task);
  const moved = was.filter((t) => with_.has(t));
  return { order: [...moved, ...was.filter((t) => !with_.has(t))], moved, passed: was.slice(0, was.indexOf(task)).filter((t) => !with_.has(t)) };
}

/** What decides how a PR in the line stands, in the line's order. */
export interface LineFacts {
  task: string;
  /** The open PRs, or tasks without one, that it is stacked on, as they are to be named. */
  behind: readonly string[];
  /** What a person or an agent has to do on it first, in a few words; null when nothing. */
  held: string | null;
  /** What it still waits for that comes by itself, or that it is ready; asked only of the one that merges next. */
  needs: () => string | null;
}

export interface LineStand {
  /** next: merges next; behind: stacked on an open PR; held: others may go first; turn: waits for its turn. */
  kind: 'next' | 'behind' | 'held' | 'turn';
  /** Its place among all PRs in the line, from 1. */
  place: number;
  text: string;
}

/** How each PR in the line stands: the first that is neither behind another nor held up merges next. */
export function standings(line: readonly LineFacts[]): Map<string, LineStand> {
  const next = line.find((f) => !f.behind.length && f.held === null);
  return new Map(line.map((f, i): [string, LineStand] => {
    const place = i + 1;
    if (f === next) return [f.task, { kind: 'next', place, text: ['merging next', f.needs()].filter(Boolean).join(' · ') }];
    if (f.behind.length) return [f.task, { kind: 'behind', place, text: `behind ${f.behind.join(' and ')} · stacked on ${f.behind.length > 1 ? 'them' : 'it'}` }];
    if (f.held !== null) return [f.task, { kind: 'held', place, text: `${ordinal(place)} in line, not ready · ${f.held}` }];
    return [f.task, { kind: 'turn', place, text: `${ordinal(place)} to merge` }];
  }));
}
