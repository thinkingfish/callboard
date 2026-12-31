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
import { limitReset } from './core/turnerrors.ts';

export interface Down {
  /** start: they fail to start. limit: their account is at a usage limit. */
  kind: 'start' | 'limit';
  /** The last failure, in words: the launch and its cause; or what the harness says of the limit. */
  why: string;
  /** How many times in a row. */
  n: number;
  /** When the last was found. */
  at: string;
  /** When work goes to a session again by itself, at a limit when it resets; null once Callboard no longer tries, or for a limit that names no reset. */
  until: string | null;
  harness: string;
}

const keyOf = (client: string) => `advisor_down:${client}`;

/** What is recorded, its pause over or not; null when nothing is, or when it is of a harness the advisor no longer runs on. */
function recorded(db: DB, client: string): Down | null {
  const text = getSetting(db, keyOf(client), '');
  const d = text ? JSON.parse(text) as Down | { cleared: string } : null;
  return d && 'kind' in d && d.harness === advisorSettings(db, client).harness ? d : null;
}

/** Why no session of the workspace's advisor can work now; null when one may. */
export function advisorDown(db: DB, client: string): Down | null {
  const d = recorded(db, client);
  return d && (d.until === null || Date.parse(d.until) > nowMs()) ? d : null;
}

/** Nothing stands in the advisor's way, as the developer has it try now, or a session shows: a limit found before this counts no more. */
export function clearDown(db: DB, client: string): void {
  if (recorded(db, client)) setSetting(db, keyOf(client), JSON.stringify({ cleared: now() }));
}

/** An advisor session failed to start. Sessions asked for together fail together, as one failure in a row. */
export function noteStartFailed(db: DB, p: ParticipantRow, launch: LaunchRow, cause: string): void {
  const client = advisorWorkspace(db, p);
  if (!client || p.harness !== advisorSettings(db, client).harness) return;
  const before = recorded(db, client);
  if (before && launch.requested_at <= before.at) return;
  if (before?.kind === 'limit' && advisorDown(db, client)) return;
  const n = (before?.kind === 'start' ? before.n : 0) + 1;
  const d: Down = { kind: 'start', why: `L${launch.id}: ${cause}`, n, at: now(), until: againAt('other', n), harness: p.harness };
  setSetting(db, keyOf(client), JSON.stringify(d));
  logEvent(db, 'advisor-down', `${client}: ${downWords(d)}`, { task: p.task_id, participant: p.id });
}

/** An advisor session started. One that starts says nothing of a usage limit. */
export function noteStarted(db: DB, p: ParticipantRow): void {
  const client = advisorWorkspace(db, p);
  if (client && recorded(db, client)?.kind === 'start') clearDown(db, client);
}

/** An advisor session found its account at a usage limit. The latest found counts, and none from before the developer had it try again. */
export function noteLimit(db: DB, client: string, p: ParticipantRow, says: string, at: string): void {
  const text = getSetting(db, keyOf(client), '');
  const last = text ? JSON.parse(text) as Down | { cleared: string } : null;
  if (p.harness !== advisorSettings(db, client).harness || (last && at <= ('cleared' in last ? last.cleared : last.at))) return;
  const d: Down = { kind: 'limit', why: says, n: 1, at, until: limitReset(says, Date.parse(at)), harness: p.harness };
  setSetting(db, keyOf(client), JSON.stringify(d));
  logEvent(db, 'advisor-down', `${client}: ${downWords(d)}`, { task: p.task_id, participant: p.id });
}

/** Why nothing is typed into a session now, though it is idle: it is of an advisor whose account is at a usage limit, which another of its sessions may have found. Null for any other session. */
export function advisorAtLimit(db: DB, p: ParticipantRow): string | null {
  const client = advisorWorkspace(db, p);
  const down = client ? advisorDown(db, client) : null;
  return down?.kind === 'limit' ? downWords(down) : null;
}

/** Why the advisor's work waits, and until when, in words. */
export function downWords(d: Down): string {
  if (d.kind === 'limit') return `the advisor is at a usage limit ("${d.why}"), which ${d.until ? `resets at ${localTime(d.until)}` : 'names no reset time'}`;
  return d.until === null ? `the advisor's sessions do not start, ${d.n} times in a row (the last, ${d.why})`
    : `the advisor's sessions do not start (${d.why}); Callboard tries again at ${localTime(d.until)}`;
}
