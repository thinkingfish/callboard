// The queue of an initiative, and its stacks: pure rules over its open tasks
// and the links between them. A stack is a chain of tasks, each depending on
// the one below it. It is worked out from the links each time and never
// stored. A stack, or a task that stands alone, is a group, and takes one
// place in the queue.

/** An open task of the initiative. Lists of them are in the order they were added. */
export interface Member {
  id: string;
  /** Whether it has left the queue: a session of it started, or its launch waits. */
  started: boolean;
  /** Its stored place (tasks.queue_place); null when nothing has moved in the queue since it was added. */
  place: number | null;
}

/** task depends on after. Lists of them are in the order they were made. */
export interface Link {
  task: string;
  after: string;
}

export interface Group {
  /** Bottom first: the order they merge in. */
  tasks: string[];
  /** Whether a task of it has started. */
  underWay: boolean;
  /** Its place in the queue, from 1; null when all its tasks have started. */
  place: number | null;
}

export type Where = { at: 'first' | 'last' } | { at: 'before' | 'behind'; other: string };

/**
 * The chains the links make, bottom first, each task in one. The links are
 * taken oldest first, and one joins two tasks when the upper has none below
 * it yet and the lower none above it yet. So a later link never changes a
 * stack, and of two tasks that depend on one, the first linked stands on it.
 */
function chains(ids: readonly string[], links: readonly Link[]): string[][] {
  const below = new Map<string, string>();
  const above = new Map<string, string>();
  for (const l of links) {
    if (!ids.includes(l.task) || !ids.includes(l.after) || below.has(l.task) || above.has(l.after)) continue;
    below.set(l.task, l.after);
    above.set(l.after, l.task);
  }
  return ids.filter((id) => !below.has(id)).map((id) => {
    const chain = [id];
    for (let next = above.get(id); next !== undefined; next = above.get(next)) chain.push(next);
    return chain;
  });
}

/** Work under way first, oldest first; then the queue, in order. A stack's place is that of its first task still in the queue. */
export function groupsOf(members: readonly Member[], links: readonly Link[]): Group[] {
  const queue = members.filter((m) => !m.started)
    .sort((a, b) => (a.place ?? Infinity) === (b.place ?? Infinity) ? 0 : (a.place ?? Infinity) - (b.place ?? Infinity)).map((m) => m.id);
  const added = members.map((m) => m.id);
  const started = new Set(members.filter((m) => m.started).map((m) => m.id));
  const first = (tasks: string[], order: string[]) => Math.min(...tasks.map((t) => order.indexOf(t)).filter((i) => i >= 0));
  const groups = chains(added, links).map((tasks): Group => ({ tasks, underWay: tasks.some((t) => started.has(t)), place: null }));
  const queued = groups.filter((g) => g.tasks.some((t) => !started.has(t))).sort((a, b) => first(a.tasks, queue) - first(b.tasks, queue));
  queued.forEach((g, i) => { g.place = i + 1; });
  return [...groups.filter((g) => g.underWay).sort((a, b) => first(a.tasks, added) - first(b.tasks, added)), ...queued.filter((g) => !g.underWay)];
}

/** The links no stack draws, which the views say in words. */
export function undrawn(groups: readonly Group[], links: readonly Link[]): Link[] {
  return links.filter((l) => !groups.some((g) => g.tasks.includes(l.task) && g.tasks[g.tasks.indexOf(l.task) - 1] === l.after));
}

/** The groups that have a place, in the queue's order, each with only its tasks still in the queue. */
function queueOf(members: readonly Member[], links: readonly Link[]): string[][] {
  const inQueue = new Set(members.filter((m) => !m.started).map((m) => m.id));
  return groupsOf(members, links).filter((g) => g.place !== null).sort((a, b) => a.place! - b.place!)
    .map((g) => g.tasks.filter((t) => inQueue.has(t)));
}

/** The tasks in the queue, in the order they are to start. */
export function queueOrder(members: readonly Member[], links: readonly Link[]): string[] {
  return queueOf(members, links).flat();
}

/** Moves a task, with the tasks of its stack still in the queue. Gives the queue's new order; throws on a refusal. */
export function move(members: readonly Member[], links: readonly Link[], id: string, where: Where): { order: string[]; moved: string[] } {
  const queue = queueOf(members, links);
  const groupOf = (task: string): string[] => {
    const g = queue.find((x) => x.includes(task));
    if (!g) throw new Error(`${task} has started, so it has no place in the queue`);
    return g;
  };
  const moved = groupOf(id);
  const rest = queue.filter((g) => g !== moved);
  let at = where.at === 'first' ? 0 : rest.length;
  if ('other' in where) {
    if (where.other === id) throw new Error(`${id} cannot be moved ${where.at} itself`);
    const other = groupOf(where.other);
    if (other === moved) throw new Error(`${id} and ${where.other} are in the same stack, and what depends on what sets the order there`);
    at = rest.indexOf(other) + (where.at === 'behind' ? 1 : 0);
  }
  rest.splice(at, 0, moved);
  return { order: rest.flat(), moved };
}

/**
 * The queue once the dropped links are places in it: each task that waited
 * goes behind those it waited for, unless it is there already. The groups are
 * settled together, those waited for first, so the order the links are given
 * in does not matter. The links dropped are all those of some tasks, or some
 * tasks' links to one task, as task later drops them. Then no stack has to be
 * both before and behind another group; other parts of the links could ask
 * for that, and throw. So does a link to a task that is not among the members,
 * since no place here can keep a task behind it.
 */
export function later(members: readonly Member[], links: readonly Link[], drop: readonly Link[]): { order: string[] } {
  const dropped = (l: Link) => drop.some((d) => d.task === l.task && d.after === l.after);
  const kept = links.filter((l) => !dropped(l));
  const start = queueOf(members, kept);
  const stray = drop.find((d) => !members.some((m) => m.id === d.after));
  if (stray) throw new Error(`${stray.after} is not in this initiative, so no place in its queue can keep ${stray.task} behind it`);
  const groupOf = (task: string) => start.find((g) => g.includes(task));
  const behind = new Map(start.map((g) => [g, new Set<string[]>()]));
  for (const d of drop) {
    const [t, o] = [groupOf(d.task), groupOf(d.after)];
    if (t && o && t !== o) behind.get(t)!.add(o);
  }
  const queue = [...start];
  const left = [...start];
  while (left.length) {
    const g = left.find((x) => ![...behind.get(x)!].some((o) => left.includes(o)));
    if (!g) throw new Error('these waits put a stack both before and behind a task');
    left.splice(left.indexOf(g), 1);
    const last = Math.max(-1, ...[...behind.get(g)!].map((o) => queue.indexOf(o)));
    const at = queue.indexOf(g);
    if (last > at) {
      queue.splice(last + 1, 0, g);
      queue.splice(at, 1);
    }
  }
  return { order: queue.flat() };
}

/** "1st", "2nd", "11th". */
export function ordinal(n: number): string {
  const tens = n % 100;
  return `${n}${tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** Where a task is in its stack: "2nd of 3 from the bottom; above demo.1, below demo.3". Null for one that stands alone. */
export function stackText(g: Group, id: string): string | null {
  const n = g.tasks.length;
  if (n < 2) return null;
  const i = g.tasks.indexOf(id);
  const next = [i > 0 && `above ${g.tasks[i - 1]}`, i < n - 1 && `below ${g.tasks[i + 1]}`].filter(Boolean).join(', ');
  return `${i === 0 ? `bottom of ${n}, merges first` : i === n - 1 ? `top of ${n}` : `${ordinal(i + 1)} of ${n} from the bottom`}; ${next}`;
}
