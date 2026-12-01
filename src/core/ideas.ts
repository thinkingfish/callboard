// The rules for showing ideas (callboard idea): an idea's shown status from
// its own status and its tasks', the progress line, what a blocker says, and
// the order the list and the console's ideas view sort by. Pure: the rows
// come from src/ideas.ts.

export const IDEA_STATUSES = ['proposed', 'open', 'done', 'dropped'] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];
export const isIdeaStatus = (s: string): s is IdeaStatus => (IDEA_STATUSES as readonly string[]).includes(s);

export const BLOCKER_KINDS = ['none', 'decision', 'task', 'idea', 'outside'] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];
export const isBlockerKind = (s: string): s is BlockerKind => (BLOCKER_KINDS as readonly string[]).includes(s);

/** What the list shows: an idea's status, or "in progress" for an open one with an open task, or a stage in progress. */
export type ShownStatus = IdeaStatus | 'in progress';

/** Where one of an idea's tasks stands, as its progress line counts it. */
export type TaskStage = 'merged' | 'closed' | 'abandoned' | 'running' | 'queued';
const STAGE_ORDER: TaskStage[] = ['merged', 'closed', 'abandoned', 'running', 'queued'];

/** A task as the idea rules read it. */
export interface IdeaTask {
  id: string;
  closed: boolean;
  outcome: string | null;
  /** Its PR merged. */
  merged: boolean;
  /** A session of it has started (launching, running, or ended without a close). */
  started: boolean;
}

export function taskStage(t: IdeaTask): TaskStage {
  if (t.merged) return 'merged';
  if (t.closed) return t.outcome === 'abandoned' ? 'abandoned' : 'closed';
  return t.started ? 'running' : 'queued';
}

/** "3 tasks: 2 merged, 1 running"; '' for none. */
export function progressText(tasks: IdeaTask[]): string {
  if (!tasks.length) return '';
  const n = new Map<TaskStage, number>();
  for (const t of tasks) n.set(taskStage(t), (n.get(taskStage(t)) ?? 0) + 1);
  const parts = STAGE_ORDER.filter((s) => n.has(s)).map((s) => `${n.get(s)} ${s}`);
  return `${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}: ${parts.join(', ')}`;
}

/**
 * An idea's shown status. Done and dropped are the developer's marks, and
 * proposed waits for the developer; an open idea is in progress while any of
 * its tasks is open, or any of its stages is in progress. Closed tasks never
 * make an idea done: they do not prove it is finished.
 */
export function shownStatus(status: IdeaStatus, tasks: IdeaTask[], children: ShownStatus[] = []): ShownStatus {
  if (status !== 'open') return status;
  return tasks.some((t) => !t.closed) || children.includes('in progress') ? 'in progress' : 'open';
}

/** A parent's line for its stages: "3 stages: 1 done, 1 in progress, 1 open"; '' for none. */
export function stagesText(children: ShownStatus[]): string {
  if (!children.length) return '';
  const order: ShownStatus[] = ['done', 'in progress', 'open', 'proposed', 'dropped'];
  const parts = order.filter((s) => children.includes(s)).map((s) => `${children.filter((c) => c === s).length} ${s}`);
  return `${children.length} ${children.length === 1 ? 'stage' : 'stages'}: ${parts.join(', ')}`;
}

/** What a blocker says in the list: "needs you", "waits on callboard.41", "waits on I3", "waits outside"; '' for none. */
export function blockerLabel(kind: BlockerKind, ref: string | null): string {
  switch (kind) {
    case 'none': return '';
    case 'decision': return 'needs you';
    case 'task': return `waits on ${ref ?? 'a task'}`;
    case 'idea': return `waits on ${ref ?? 'an idea'}`;
    case 'outside': return 'waits outside';
  }
}

/** The blocker with what it waits for: "needs you: which store to use". */
export function blockerText(kind: BlockerKind, ref: string | null, text: string | null): string {
  const label = blockerLabel(kind, ref);
  return label && text ? `${label}: ${text}` : label;
}

/** I3 for idea 3. */
export const ideaId = (n: number): string => `I${n}`;

/** 3 for "I3" or "i3" or "3"; null for anything else. */
export function parseIdeaId(s: string | undefined): number | null {
  const m = /^I?(\d+)$/i.exec(s ?? '');
  return m ? Number(m[1]) : null;
}

/** A label: letters, digits, dots, dashes, underscores, and colons, as one word. */
export const LABEL = /^[\p{L}\p{N}][\p{L}\p{N}._:-]{0,39}$/u;

export interface Sortable {
  id: number;
  status: IdeaStatus;
  first_discussed: string;
}

/** The list's order: proposed ideas first, for you to accept or drop; then newest first discussed, then newest added. */
export function compareIdeas(a: Sortable, b: Sortable): number {
  const p = Number(b.status === 'proposed') - Number(a.status === 'proposed');
  if (p) return p;
  if (a.first_discussed !== b.first_discussed) return a.first_discussed < b.first_discussed ? 1 : -1;
  return b.id - a.id;
}

/** Whether a date is written YYYY-MM-DD and is a real day. */
export function validDay(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
