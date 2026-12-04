// The console's record of itself, for its health view (:health) and the
// answer dialog: each action it ran, from when the request came to when its
// command exited and what it waited on in between; the requests it is
// serving and the slow ones it served; and the times its event loop was
// held up, with the requests that were running then. In memory only, the
// last few hundred of each: nothing is written beyond what Callboard
// already writes.
//
// Every time here is on Callboard's clock (src/clock.ts), passed in by the
// caller, except a hold-up's length, which is measured by the event loop
// itself (monitorEventLoopDelay) because a test clock moves without the
// loop being held.

/** How many actions, slow requests, and hold-ups the console keeps. */
export const ACTION_LIMIT = 300;
export const SLOW_LIMIT = 100;
export const STALL_LIMIT = 50;

/** A request that takes at least this long is kept among the slow ones. */
export const SLOW_MS = 1000;
/** An event loop held up at least this long is a hold-up worth keeping: the console answered nothing meanwhile. */
export const STALL_MS = 1000;

/**
 * queued: waiting behind another action on the same thing; running: its
 * command runs; then how it ended. refused: the console did not run it (a
 * bad argument, out of scope, cancelled before it came).
 */
export type ActionState = 'queued' | 'running' | 'done' | 'failed' | 'timed-out' | 'cancelled' | 'refused';

export const FINISHED: readonly ActionState[] = ['done', 'failed', 'timed-out', 'cancelled', 'refused'];

/** Who holds the tick lock while an action waits for it. */
export interface WaitHolder {
  pid: number;
  /** What it holds it for ("a watcher's pass"), or null for an older Callboard. */
  what: string | null;
  since: number;
}

/**
 * What an action waited on: queue, the action ahead of it on the same
 * thing (behind: its id); tick-lock, the tick lock, which its command waits
 * for while another process holds it.
 */
export interface ActionWait {
  kind: 'queue' | 'tick-lock';
  since: number;
  until: number | null;
  /** The action ahead, as its command; or the tick lock's holder, as holderText says it. */
  detail: string;
  behind?: string;
  holder?: WaitHolder | null;
}

export interface ActionEntry {
  /** The page's id for it (the dialog follows it by this), or one the console made. */
  id: string;
  /** The command as you would run it in a terminal; text it reads on stdin shows as -. */
  command: string;
  /** What it acts on, as Q119 or demo.1; '' when it was refused before that was known. */
  target: string;
  state: ActionState;
  receivedAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  pid: number | null;
  exit: number | null;
  waits: ActionWait[];
  /** Why the console is stopping its command, once it has told it to: it ran too long, or you cancelled it. */
  stopping: 'timeout' | 'cancel' | null;
  /** What the command printed (at most OUTPUT_LIMIT), or why it did not run. */
  output: string;
}

const OUTPUT_LIMIT = 4000;

const cut = (output: string): string => (output.length > OUTPUT_LIMIT ? `${output.slice(0, OUTPUT_LIMIT)}…` : output);

export interface ActionLog {
  add(e: Omit<ActionEntry, 'waits' | 'startedAt' | 'finishedAt' | 'pid' | 'exit' | 'output' | 'stopping'> & Partial<ActionEntry>): ActionEntry;
  get(id: string): ActionEntry | undefined;
  /** Newest first. */
  list(): ActionEntry[];
  /** Records a change to e and tells the listener. */
  changed(e: ActionEntry): void;
  /** Starts a wait; returns it, to end with endWait. */
  wait(e: ActionEntry, w: Omit<ActionWait, 'until'>): ActionWait;
  endWait(e: ActionEntry, w: ActionWait, at: number): void;
  finish(e: ActionEntry, state: ActionState, at: number, exit: number | null, output: string): void;
}

/** The action log; onChange hears each change (the console pushes it to its pages). */
export function actionLog(onChange: (e: ActionEntry) => void = () => {}, limit = ACTION_LIMIT): ActionLog {
  const entries: ActionEntry[] = [];
  const byId = new Map<string, ActionEntry>();
  const log: ActionLog = {
    add(x) {
      // One added already ended (refused) carries its outcome in its one event.
      const e: ActionEntry = { startedAt: null, finishedAt: null, pid: null, exit: null, output: '', waits: [], stopping: null, ...x };
      e.output = cut(e.output);
      entries.push(e);
      byId.set(e.id, e);
      // The oldest finished one goes first; one still in flight stays however old it is.
      while (entries.length > limit) {
        const i = entries.findIndex((y) => FINISHED.includes(y.state));
        if (i < 0) break;
        byId.delete(entries.splice(i, 1)[0]!.id);
      }
      onChange(e);
      return e;
    },
    get: (id) => byId.get(id),
    list: () => entries.slice().reverse(),
    changed: (e) => onChange(e),
    wait(e, w) {
      const open: ActionWait = { ...w, until: null };
      e.waits.push(open);
      onChange(e);
      return open;
    },
    endWait(e, w, at) {
      if (w.until !== null) return;
      w.until = at;
      onChange(e);
    },
    finish(e, state, at, exit, output) {
      for (const w of e.waits) if (w.until === null) w.until = at;
      e.state = state;
      e.finishedAt = at;
      e.exit = exit;
      e.output = cut(output);
      onChange(e);
    },
  };
  return log;
}

/** A request the console serves: its method and path (never the query, which may carry the token), and when it came. */
export interface RequestEntry {
  route: string;
  since: number;
  /** Once it has answered: how long it took, and its status. */
  ms?: number;
  status?: number;
}

/** A time the event loop was held up: when it ended, for how long, and the requests running then. */
export interface Stall {
  at: number;
  ms: number;
  during: string[];
}

export interface Activity {
  begin(route: string, at: number): RequestEntry;
  end(r: RequestEntry, status: number, at: number): void;
  /** Oldest first. */
  inFlight(): RequestEntry[];
  /** Newest first. */
  slow(): RequestEntry[];
  /** Records a hold-up of ms that ended at, naming the requests that ran in it. */
  stall(ms: number, at: number): Stall;
  /** Newest first. */
  stalls(): Stall[];
}

/** The requests in flight, the slow ones served, and the event loop's hold-ups. */
export function activity(): Activity {
  const live = new Set<RequestEntry>();
  /** Requests that answered lately, for naming those a hold-up covered. */
  const recent: RequestEntry[] = [];
  const slow: RequestEntry[] = [];
  const stalls: Stall[] = [];
  const keep = <T>(list: T[], x: T, n: number) => {
    list.push(x);
    if (list.length > n) list.shift();
  };
  return {
    begin(route, at) {
      const r: RequestEntry = { route, since: at };
      live.add(r);
      return r;
    },
    end(r, status, at) {
      if (!live.delete(r)) return;
      r.ms = Math.max(0, at - r.since);
      r.status = status;
      keep(recent, r, SLOW_LIMIT);
      if (r.ms >= SLOW_MS) keep(slow, r, SLOW_LIMIT);
    },
    inFlight: () => [...live],
    slow: () => slow.slice().reverse(),
    stall(ms, at) {
      // Those running when it ended, and those that answered within it: one of them most likely held the loop.
      const from = at - ms;
      const during = [...[...live].map((r) => `${r.route} (running ${secs(at - r.since)})`),
        ...recent.filter((r) => r.since + (r.ms ?? 0) >= from).map((r) => `${r.route} (took ${secs(r.ms ?? 0)})`)];
      const s: Stall = { at, ms, during };
      keep(stalls, s, STALL_LIMIT);
      return s;
    },
    stalls: () => stalls.slice().reverse(),
  };
}

/** A length of time as the health view says it: 850ms, 4.2s, 3m 05s, 2h 04m. */
export function secs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(Math.floor(s % 60)).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** An argument as the log shows it: a long one cut, so a comment does not fill the view. */
export function shownArg(x: string): string {
  const s = /^[\w.:=/-]+$/.test(x) ? x : JSON.stringify(x);
  return s.length > 80 ? `${s.slice(0, 77)}…` : s;
}
