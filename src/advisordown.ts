// The one reason none of a workspace's advisor sessions can work now. They
// share an account and a harness, so what stops one stops them all: their
// sessions do not start, as with no network, or the account is at a usage
// limit. The work waits, the memory-maker's too; attention has one item for
// the workspace; and Callboard goes on by itself, by the rule for trying
// again (src/core/again.ts), or when the limit resets.
import { type DB, getSetting, logEvent, now, setSetting } from './db.ts';
import type { LaunchRow, ParticipantRow } from './store.ts';
import { nowMs } from './clock.ts';
import { advisorSettings, advisorWorkspace } from './advisor.ts';
import { againAt } from './outage.ts';
import { localTime } from './ideas.ts';

export interface Down {
  kind: 'start';
  /** The last failure, in words: the launch and its cause. */
  why: string;
  /** How many times in a row. */
  n: number;
  /** When the last was found. */
  at: string;
  /** When work goes to a session again by itself; null once Callboard no longer tries. */
  until: string | null;
  harness: string;
}

const keyOf = (client: string) => `advisor_down:${client}`;

/** What is recorded, its pause over or not; null when nothing is, or when it is of a harness the advisor no longer runs on. */
function recorded(db: DB, client: string): Down | null {
  const text = getSetting(db, keyOf(client), '');
  const d = text ? JSON.parse(text) as Down : null;
  return d && d.harness === advisorSettings(db, client).harness ? d : null;
}

/** Why no session of the workspace's advisor can work now; null when one may. */
export function advisorDown(db: DB, client: string): Down | null {
  const d = recorded(db, client);
  return d && (d.until === null || Date.parse(d.until) > nowMs()) ? d : null;
}

/** Nothing stands in the advisor's way: a session started, or the developer has it try now. */
export function clearDown(db: DB, client: string): void {
  if (getSetting(db, keyOf(client), '')) setSetting(db, keyOf(client), '');
}

/** An advisor session failed to start. Sessions asked for together fail together, as one failure in a row. */
export function noteStartFailed(db: DB, p: ParticipantRow, launch: LaunchRow, cause: string): void {
  const client = advisorWorkspace(db, p);
  if (!client || p.harness !== advisorSettings(db, client).harness) return;
  const before = recorded(db, client);
  if (before && launch.requested_at <= before.at) return;
  const n = (before?.n ?? 0) + 1;
  const d: Down = { kind: 'start', why: `L${launch.id}: ${cause}`, n, at: now(), until: againAt('other', n), harness: p.harness };
  setSetting(db, keyOf(client), JSON.stringify(d));
  logEvent(db, 'advisor-down', `${client}: ${downWords(d)}`, { task: p.task_id, participant: p.id });
}

/** An advisor session started. */
export function noteStarted(db: DB, p: ParticipantRow): void {
  const client = advisorWorkspace(db, p);
  if (client) clearDown(db, client);
}

/** Why the advisor's work waits, and until when, in words. */
export function downWords(d: Down): string {
  return d.until === null ? `the advisor's sessions do not start, ${d.n} times in a row (the last, ${d.why})`
    : `the advisor's sessions do not start (${d.why}); Callboard tries again at ${localTime(d.until)}`;
}
