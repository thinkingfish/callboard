// The shared limits (docs/journal/2027-01-02-sim-many-tasks.md): every
// workspace's launches get their turn, a start takes no place kept for an
// older launch, and a workspace stays within its limit. The world counts the
// sessions itself, from those the simulated tmux runs, and knows each limit
// from the run's configuration. Who waits, and since when, is read from the
// launch_waits table. launchGate, heldLaunches, and placesTaken (src/gate.ts)
// are under test and never asked.
//
// The session limit counts authors, reviewers, and workers. An advisor or a
// memory-maker takes no place under it and needs none.
import { all, one } from '../../src/store.ts';
import type { Violation } from './invariants.ts';
import type { World } from './scheduler.ts';
import type { SimTask, SimWorkspace } from './tasks.ts';

interface Waiting {
  participant: string;
  /** Null for a standing session: the limit neither counts nor holds it. */
  task: SimTask | null;
  since: string;
}

export class Limits {
  private readonly w: World;
  private readonly limit: (t: SimTask) => number | null;
  /** Memory is short now. */
  short = false;
  /** The developer's command that runs was given --force. */
  forced = false;
  private readonly found: Violation[] = [];
  /** For each waiting launch, how many passes in a row left it waiting though it was ready. */
  private readonly passedOver = new Map<string, number>();
  private waited = new Map<string, string>();
  private launching = false;

  constructor(w: World, limit: (t: SimTask) => number | null) {
    this.w = w;
    this.limit = limit;
  }

  take(): Violation[] {
    return this.found.splice(0);
  }

  /** The workspace's live sessions the limit counts. */
  count(x: SimWorkspace): number {
    return [...this.w.runtime.live.values()].filter((s) => s.actor.alive && this.w.taskOf(s.actor.caller.participant)?.workspace === x).length;
  }

  /** The launches that wait, oldest first, but those of a parked task or in their pause after a failed start. */
  private line(): Waiting[] {
    const now = new Date(this.w.clock.t).toISOString();
    return all<{ participant_id: string; since: string; reason: string }>(this.w.db,
      `SELECT w.* FROM launch_waits w JOIN participants p ON p.id = w.participant_id JOIN tasks t ON t.id = p.task_id
       WHERE t.closed_at IS NULL AND (t.park_requested_at IS NULL OR t.resumed_at >= t.park_requested_at) AND (t.parked_at IS NULL OR t.resumed_at >= t.parked_at) AND (w.not_before IS NULL OR w.not_before <= ?)
       ORDER BY w.since, w.participant_id`, now)
      .filter((r) => !/^(fetching origin|no answer to go by from tmux)/.test(r.reason))
      .map((r) => ({ participant: r.participant_id, task: this.w.taskOf(r.participant_id) ?? null, since: r.since }));
  }

  private ready(x: Waiting): boolean {
    if (this.short) return false;
    const max = x.task ? this.limit(x.task) : null;
    return max === null || this.count(x.task!.workspace) < max;
  }

  /** A session of the participant's is about to start. */
  starting(participant: string): void {
    const t = this.w.taskOf(participant);
    if (!t || this.forced) return;
    const n = this.count(t.workspace);
    const max = this.limit(t);
    if (max !== null && n >= max) this.fail(`The limit holds: ${participant} started as session ${n + 1} of workspace ${t.workspace.name}, whose limit is ${max}`);
    const mine = this.waited.get(participant);
    const before = (x: Waiting) => mine === undefined || x.since < mine || (x.since === mine && x.participant < participant);
    const older = this.line().filter((x) => x.task?.workspace === t.workspace && x.participant !== participant && before(x));
    const could = this.couldStart(older, n);
    const still = this.couldStart(older, n + 1);
    const loses = could.find((x) => !still.includes(x));
    if (loses) this.fail(`A kept place is not taken: ${participant} started while ${loses.participant}, which has waited since ${loses.since}, could start, and now it cannot: workspace ${t.workspace.name} has ${n + 1} sessions, of ${this.limit(loses.task!)}`);
  }

  private couldStart(line: Waiting[], n: number): Waiting[] {
    if (this.short) return [];
    return line.filter((x) => {
      const max = this.limit(x.task!);
      if (max !== null && n >= max) return false;
      n++;
      return true;
    });
  }

  beforePass(): void {
    this.launching = !!one(this.w.db, "SELECT 1 FROM launches WHERE status IN ('requested', 'started')");
  }

  /** After every event; pass: it was a watcher's pass. */
  after(pass: boolean): void {
    const line = this.line();
    const ready = line.filter((x) => this.ready(x));
    for (const p of [...this.passedOver.keys()]) if (!ready.some((x) => x.participant === p)) this.passedOver.delete(p);
    // While a launch waits for its session to report, Callboard starts no other.
    if (pass && !this.launching) {
      ready.forEach((x, ahead) => {
        const n = (this.passedOver.get(x.participant) ?? 0) + 1;
        this.passedOver.set(x.participant, n);
        const where = x.task ? `workspace ${x.task.workspace.name} has ${this.count(x.task.workspace)} sessions, of ${this.limit(x.task) ?? 'any number'}` : 'the session limit does not count it';
        // A memory-maker starts outside the line, one in each workspace, and may take a pass from it.
        if (n > ahead + 2 + this.w.workspaces.length) this.fail(`Every workspace gets its turn: ${x.participant} could start, and ${n} passes left it waiting with ${ahead} ready launches ahead of it (${where})`);
      });
    }
    this.waited = new Map(all<{ participant_id: string; since: string }>(this.w.db, 'SELECT participant_id, since FROM launch_waits').map((x) => [x.participant_id, x.since]));
  }

  private fail(text: string): void {
    this.found.push({ inv: 'limits', text });
  }
}
