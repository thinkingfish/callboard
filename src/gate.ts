// Callboard's view of the machine's memory: the launch gate and its
// thresholds, what Callboard's own sessions and temp files use, the sweep for
// what it does not track, the watcher's health, and the attention items and
// report built from them. The figures come from src/resources.ts.
import { existsSync, readdirSync, readlinkSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { type DB, getSetting, logEvent, now, setSetting, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { callboardHome } from './paths.ts';
import { all, one, q, run, type FindingRow, type ParticipantRow, type Requester, type TaskRow, type WaitRow } from './store.ts';
import { chainForTask, prefsFor, prefsForTask, rowsFor, shellWord } from './prefs.ts';
import { formatBytes, layerName, parseBytes, valueOf, winningRow, type Effective } from './core/prefs.ts';
import { diskUsage, processTable, procPaths, readMemory, tmpfsUsage, treeRss, type Memory, type Tmpfs } from './resources.ts';
import { misplacedAt, unlessStuck } from './adapters/tmux.ts';
import { taskSnapshot, type Ctx } from './engine.ts';
import { pendingRename, RENAME_ACTION, renameLeftText } from './renamemoves.ts';
import { removeScratch, scratchLanesDir, scratchRoot } from './lanes.ts';
import { deferring } from './park.ts';
import { ago, clock, idleAfterMinutes, plural, type AttentionItem } from './view.ts';
import { duration } from './background.ts';
import { ordinal } from './core/stacks.ts';
import { type Holder, type Passes, type Progress, type Stuck, TICK_LOCK, WATCH_LOCK, heldMs, holderOf, kernelFile, progressOf, stuckTickHolder } from './ticklock.ts';

// ---------------------------------------------------------------- thresholds

export interface Thresholds {
  minAvailable: number;
  maxSessions: number | null;
  maxPressure: number;
}

export function thresholds(eff: readonly Effective[]): Thresholds {
  const max = valueOf(eff, 'resources.max-sessions');
  return {
    minAvailable: parseBytes('resources.min-available', valueOf(eff, 'resources.min-available') ?? '4GiB'),
    maxSessions: max ? Number(max) : null,
    maxPressure: Number((valueOf(eff, 'resources.max-pressure') ?? '20%').replace(/%$/, '')),
  };
}

/** The thresholds set on the global layer: those that apply to the machine as a whole. */
export function globalThresholds(db: DB): Thresholds {
  return thresholds(prefsFor(db, {}));
}

export function cleanupSize(db: DB): number {
  return parseBytes('resources.cleanup-size', valueOf(prefsFor(db, {}), 'resources.cleanup-size') ?? '500MiB');
}

export const fmt = (n: number | null) => (n === null ? 'unknown' : formatBytes(n));

/** "1 test directory", "2 test directories". */
export const dirs = (n: number, what = '') => `${n} ${what ? `${what} ` : ''}director${n === 1 ? 'y' : 'ies'}`;

/** Participants whose session Callboard launched and has not seen end. */
const LIVE_PARTS = "('launching', 'running', 'unconfirmed', 'ambiguous')";

/**
 * Callboard's live sessions, of one workspace or of all. The standing ones, the
 * advisors' and the writer's, are counted apart (advisors: 'only'), or with
 * the rest (advisors: 'too'): resources.max-sessions limits the others,
 * advisor.max-sessions the advisors (initiatives with lifecycle 'advisor',
 * src/advisor.ts), and a workspace has one writer (lifecycle 'writer',
 * src/writer.ts).
 */
export function sessionCount(db: DB, client?: string | null, o: { advisors?: 'apart' | 'only' | 'too' } = {}): number {
  const which = o.advisors === 'only' ? "AND i.lifecycle IN ('advisor', 'writer')" : o.advisors === 'too' ? '' : "AND i.lifecycle NOT IN ('advisor', 'writer')";
  return one<{ n: number }>(db, `SELECT COUNT(*) AS n FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE p.status IN ${LIVE_PARTS} ${which} ${client == null ? '' : 'AND i.client = ?'}`, ...(client == null ? [] : [client]))!.n;
}

export function workspaceOfTask(db: DB, task: TaskRow): string {
  return q.initiative(db, task.initiative_id)!.client;
}

/** Memory the other workspaces have reserved (resources.reserve on their workspace layers), which a launch for this workspace must leave free. */
export function reservedByOthers(db: DB, client: string): number {
  return all<{ value: string }>(db, "SELECT value FROM prefs WHERE layer = 'client' AND key = 'resources.reserve' AND scope != ?", client)
    .reduce((n, r) => n + parseBytes('resources.reserve', r.value), 0);
}

// ---------------------------------------------------------------- whose view

/**
 * Who a resource view is for. The developer sees every workspace unless they
 * ask for one with --workspace. A command run from a session Callboard
 * launched (CALLBOARD_PARTICIPANT set) is an agent's, and an agent works
 * only in its own workspace's lane: it sees its own workspace in detail, and
 * everything else as one figure.
 */
export interface View {
  /**
   * The one workspace shown in detail; null for the developer's full view.
   * '' matches no workspace: a launched session whose participant this
   * Callboard home does not know sees no workspace's detail.
   */
  client: string | null;
}

/** The workspace of the session Callboard launched that this process runs in: undefined outside one, '' when this home does not know it. */
export function agentWorkspace(db: DB): string | undefined {
  const pid = process.env['CALLBOARD_PARTICIPANT'];
  if (!pid) return undefined;
  const p = q.participant(db, pid);
  const task = p && q.task(db, p.task_id);
  return task ? workspaceOfTask(db, task) : '';
}

/**
 * The agent's own workspace comes first: a --workspace flag never widens or
 * moves an agent's view. Outside a launched session, the developer's flag
 * picks the workspace, and no flag means the full view.
 */
export function viewOf(db: DB, client?: string): View {
  const agent = agentWorkspace(db);
  if (agent !== undefined) return { client: agent };
  return { client: client ?? null };
}

/** How a scoped view names its workspace. */
export function workspaceLabel(v: View): string {
  return v.client === '' ? 'this session\'s workspace (unknown to this Callboard home)' : `workspace ${v.client}`;
}

/**
 * What kind of reason holds a launch. A shortage: nobody chose it (memory,
 * pressure), so it may need the developer. A policy: the developer set how
 * much runs at once (the session limit), so a wait on it is Callboard doing
 * as told, and asks nothing by itself.
 */
export type WaitKind = 'shortage' | 'policy';

/** One reason a launch waits. Memory another workspace reserved counts as a shortage: what runs short is what the reserve leaves. */
export interface WaitReason {
  kind: WaitKind;
  /** The cause as every view names it: [waiting: memory], "session limit: ...". */
  cause: 'memory' | 'pressure' | 'session limit';
  /** The preference that sets the threshold or the limit. */
  key: string;
  /** The reason as a clause the developer reads. */
  text: string;
}

export interface Gate {
  ok: boolean;
  reasons: WaitReason[];
  mem: Memory;
  t: Thresholds;
  sessions: number;
}

/**
 * Whether a launch for this task may start now. It decides on the machine's
 * figures (available memory and pressure) and the limits of the task's own
 * workspace: its session limit, and the memory other workspaces reserved, which
 * it names only as "memory reserved for other work". An unknown figure
 * never holds a launch.
 */
export function launchGate(db: DB, task: TaskRow, mem: Memory = readMemory()): Gate {
  const t = thresholds(prefsForTask(db, task));
  const client = workspaceOfTask(db, task);
  // An advisor's launch is limited by advisor.max-sessions, which src/advisor.ts keeps, and the writer is one session (src/writer.ts);
  // both by the machine, not by resources.max-sessions.
  const advisor = isStanding(db, task);
  const sessions = sessionCount(db, client);
  const reserved = reservedByOthers(db, client);
  const reasons: WaitReason[] = [];
  if (mem.available !== null && mem.available < t.minAvailable) {
    reasons.push({ kind: 'shortage', cause: 'memory', key: 'resources.min-available', text: `${fmt(mem.available)} of memory is available, below the ${fmt(t.minAvailable)} threshold (resources.min-available)` });
  } else if (mem.available !== null && reserved > 0 && mem.available < t.minAvailable + reserved) {
    reasons.push({
      kind: 'shortage', cause: 'memory', key: 'resources.reserve',
      text: `${fmt(mem.available)} of memory is available, and a launch here must leave ${fmt(t.minAvailable + reserved)} free: the ${fmt(t.minAvailable)} threshold (resources.min-available) and memory reserved for other work`,
    });
  }
  if (mem.pressure !== null && mem.pressure > t.maxPressure) {
    reasons.push({ kind: 'shortage', cause: 'pressure', key: 'resources.max-pressure', text: `memory pressure is ${mem.pressure}% (some avg10), above the ${t.maxPressure}% threshold (resources.max-pressure)` });
  }
  if (!advisor && t.maxSessions !== null && sessions >= t.maxSessions) {
    reasons.push({ kind: 'policy', cause: 'session limit', key: SESSION_LIMIT, text: limitText(sessions, t.maxSessions) });
  }
  return { ok: reasons.length === 0, reasons, mem, t, sessions };
}

export const SESSION_LIMIT = 'resources.max-sessions';

/** Whether a task holds a standing session, an advisor's or the writer's, which the session limit does not count or hold. */
export function isStanding(db: DB, task: TaskRow): boolean {
  return ['advisor', 'writer'].includes(q.initiative(db, task.initiative_id)!.lifecycle);
}

/** "session limit: 2nd in line, 12 of 12 sessions (resources.max-sessions)"; without places, no place in line. */
function limitText(sessions: number, max: number, places: readonly number[] = []): string {
  return `session limit: ${places.length ? `${places.map(ordinal).join(' and ')} in line, ` : ''}${sessions} of ${max} sessions (${SESSION_LIMIT})`;
}

/**
 * The command that sets a resources preference for a task: on the layer its
 * value came from, so that it takes effect. The session limit set globally, or
 * not at all, is raised for the task's workspace alone.
 */
export function setCommand(db: DB, task: TaskRow, key: string, value: string): string {
  const row = winningRow(rowsFor(db, chainForTask(db, task)), key);
  // Stored under the repository's address, for its workspace; the command takes the folder.
  if (row?.layer === 'repo') return `callboard pref set --workspace ${shellWord(workspaceOfTask(db, task))} --repo ${shellWord(task.repo)} ${key} ${value}`;
  const at = row && row.layer !== 'global' ? row : key === SESSION_LIMIT ? { layer: 'client' as const, scope: workspaceOfTask(db, task) } : null;
  return `callboard pref set ${at ? `--${layerName(at.layer)} ${shellWord(at.scope)} ` : ''}${key} ${value}`;
}

// ---------------------------------------------------------------- waiting launches

export function waitOf(db: DB, participantId: string): WaitRow | undefined {
  return one<WaitRow>(db, 'SELECT * FROM launch_waits WHERE participant_id = ?', participantId);
}

/**
 * Records (or refreshes) a held launch; the time it began waiting, and who
 * asked for it, stay. The watcher's launch of it later carries that
 * requester on.
 */
/** How the reason of a launch that waits for its base to be fetched begins, not for memory. */
export const FETCH_WAIT = 'fetching origin/';
/** How the reason of a launch that waits for tmux begins: while it cannot be asked, the role's last session may still run. */
export const TMUX_WAIT = 'no answer to go by from tmux: ';

/** Whether a launch's session failed to start, and its pause before the next try is not over (src/startagain.ts). */
export const pausing = (w: Pick<WaitRow, 'not_before'>): boolean => w.not_before !== null && Date.parse(w.not_before) > nowMs();

/** What starts a waiting launch by itself, for a view; null when the gate holds it (a shortage or a policy), which the developer can overrule. */
export function waitsUntil(w: Pick<WaitRow, 'reason' | 'not_before'>): string | null {
  return pausing(w) ? 'the pause is over' : w.reason.startsWith(FETCH_WAIT) ? 'the fetch ends' : w.reason.startsWith(TMUX_WAIT) ? 'tmux answers' : null;
}

export function holdLaunch(db: DB, p: ParticipantRow, via: string, reasons: readonly string[], by: Requester): WaitRow {
  const reason = reasons.join('; ');
  run(db, `INSERT INTO launch_waits (participant_id, since, via, reason, checked_at, requested_by, requested_agent) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(participant_id) DO UPDATE SET reason = excluded.reason, checked_at = excluded.checked_at, not_before = NULL`,
    p.id, now(), via, reason, now(), by.by, by.by === 'delegate' ? by.agent : null);
  return waitOf(db, p.id)!;
}

export function dropWait(db: DB, participantId: string): void {
  run(db, 'DELETE FROM launch_waits WHERE participant_id = ?', participantId);
}

/** The command that starts a waiting launch at once, whatever its thresholds say. */
export function forceCommand(p: ParticipantRow): string {
  return `callboard start ${p.task_id} --role ${p.role} --force`;
}

/** A waiting launch as it stands now, whatever held it when it was last tried. */
export interface HeldLaunch {
  w: WaitRow;
  p: ParticipantRow;
  task: TaskRow;
  client: string;
  gate: Gate;
  /** What it waits for beside the gate: a fetch, or tmux (waitsUntil); null when the gate decides. */
  until: string | null;
  /** Its place among its workspace's waiting launches; null for a parked task's, one's in its pause after a failed start, and a standing session's, which the session limit does not hold. */
  place: number | null;
  /** Whether a launch ahead of it goes first. */
  behind: boolean;
}

/**
 * Every waiting launch of the open tasks, in the order the watcher takes them
 * (startWaiting): oldest first. A shortage holds every workspace's launches,
 * since the machine is one; a session limit holds only the launches it
 * counts, those of its own workspace. A parked task's keep their place in
 * the table but hold nobody up, nor does one in its pause after a failed start.
 */
export function heldLaunches(db: DB, mem: Memory = readMemory()): HeldLaunch[] {
  const line = new Map<string, number>();
  const full = new Set<string>();
  let blocked = false;
  return all<WaitRow>(db, `SELECT w.* FROM launch_waits w JOIN participants p ON p.id = w.participant_id JOIN tasks t ON t.id = p.task_id
      WHERE t.closed_at IS NULL ORDER BY w.since, w.participant_id`).map((w) => {
    const p = q.participant(db, w.participant_id)!;
    const task = q.task(db, p.task_id)!;
    const client = workspaceOfTask(db, task);
    const gate = launchGate(db, task, mem);
    const until = waitsUntil(w);
    const held = { w, p, task, client, gate, until };
    if (deferring(task) || pausing(w)) return { ...held, place: null, behind: false };
    const counted = !isStanding(db, task);
    const place = counted ? (line.get(client) ?? 0) + 1 : null;
    if (place !== null) line.set(client, place);
    const behind = blocked || (counted && full.has(client));
    if (until === null && onlyPolicy(gate.reasons)) full.add(client);
    else if (!behind) blocked = true;
    return { ...held, place, behind };
  });
}

/** Which of these waiting launches could start, taken in their order from this many sessions, each under its own session limit. */
function couldStart(line: readonly HeldLaunch[], sessions: number): HeldLaunch[] {
  let n = sessions;
  return line.filter((h) => {
    const max = h.gate.t.maxSessions;
    if (isShort(h.gate.reasons) || (max !== null && n >= max)) return false;
    n++;
    return true;
  });
}

/**
 * Why a launch there is room for stands in line all the same: started now, it
 * would leave an older launch of its workspace, which could start now, no
 * place under that one's own limit. Limits may differ by initiative, so what
 * counts is what the older ones lose, not the limit of this one. Null when
 * they lose nothing: it may start.
 */
export function placesTaken(db: DB, p: ParticipantRow, task: TaskRow, g: Gate): string | null {
  if (isStanding(db, task)) return null;
  const client = workspaceOfTask(db, task);
  const line = heldLaunches(db, g.mem).filter((h) => h.client === client && h.place !== null);
  const mine = line.findIndex((h) => h.p.id === p.id);
  const older = mine < 0 ? line : line.slice(0, mine);
  const after = couldStart(older, g.sessions + 1);
  const loses = couldStart(older, g.sessions).find((h) => !after.includes(h));
  return loses ? `${limitText(g.sessions, loses.gate.t.maxSessions!, [older.length + 1])}, and a place is kept for ${loses.p.id}, which has waited longer` : null;
}

/** Whether what holds a launch is only a policy: nothing is short. */
export function onlyPolicy(reasons: readonly WaitReason[]): boolean {
  return reasons.length > 0 && reasons.every((r) => r.kind === 'policy');
}

/** Whether a shortage is among what holds a launch. */
export function isShort(reasons: readonly WaitReason[]): boolean {
  return reasons.some((r) => r.kind === 'shortage');
}

/** Why launches of one task wait, in words, as status, attention, and resources all say it: each cause, with their places in line under the session limit. */
export function waitText(held: readonly HeldLaunch[]): string {
  const h = held[0]!;
  if (h.until) return h.w.reason;
  if (h.gate.ok) return h.behind ? 'there is room now; it starts after the launches ahead of it, one each pass' : "there is room now; the watcher's next pass starts it";
  const places = held.map((x) => x.place).filter((n): n is number => n !== null);
  return h.gate.reasons.map((r) => (r.kind === 'policy' ? limitText(h.gate.sessions, h.gate.t.maxSessions!, places) : r.text)).join('; ');
}

/** What has to happen before a waiting launch starts by itself: "memory is available", "a place is free". */
export function startsOnce(h: Pick<HeldLaunch, 'gate' | 'until'>): string {
  if (h.until) return h.until;
  const what = { memory: 'memory is available', pressure: 'memory pressure falls', 'session limit': 'a place is free' };
  return h.gate.reasons.map((r) => what[r.cause]).join(' and ') || 'its turn comes';
}

/** The waiting launch of one participant as it stands now, or undefined when none waits. */
export function heldLaunch(db: DB, participantId: string): HeldLaunch | undefined {
  return waitOf(db, participantId) && heldLaunches(db).find((h) => h.p.id === participantId);
}

/** The stage of a task whose sessions all still wait to start, or null: "waiting to start: session limit: 1st and 2nd in line, ...". */
export function waitingStage(db: DB, task: TaskRow): string | null {
  const parts = q.participantsOf(db, task.id);
  if (deferring(task) || parts.some((p) => p.status !== 'external' && q.latestLaunch(db, p.id)) || !parts.some((p) => waitOf(db, p.id))) return null;
  const held = heldLaunches(db).filter((h) => h.task.id === task.id);
  return held.length ? `waiting to start: ${waitText(held)}` : null;
}

// ---------------------------------------------------------------- Callboard's consumers

export interface SessionUse {
  p: ParticipantRow;
  task: TaskRow;
  client: string;
  /** Resident memory of the session's process tree, in bytes; null when unknown. */
  rss: number | null;
  /** closed, converged, finished, or no-go; null while the task is under way. */
  ended: string | null;
  idle: boolean;
}

export interface TaskUse {
  task: TaskRow;
  ended: string | null;
  /** Every session of the task is idle, and the task has ended. */
  done: boolean;
  total: number;
  uses: SessionUse[];
}

/** Callboard's live sessions with the memory each holds, for one workspace, or for all when workspace is null or omitted. */
export function sessionUses(c: Ctx, client?: string | null): SessionUse[] {
  const rows = all<ParticipantRow & { client: string }>(c.db,
    `SELECT p.*, i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE p.status IN ${LIVE_PARTS} AND p.adapter_ref IS NOT NULL`).filter((r) => client == null || r.client === client);
  if (!rows.length) return [];
  // Without an answer from tmux, the memory each holds is unknown.
  const panes = unlessStuck(() => c.adapter.sessions(), new Map<string, { pid: number | null }>());
  const table = processTable();
  const endings = new Map<string, string | null>();
  const endedOf = (t: TaskRow): string | null => {
    if (endings.has(t.id)) return endings.get(t.id)!;
    let e: string | null = null;
    if (t.closed_at) e = 'closed';
    else {
      try {
        const p = taskSnapshot(c, t).prediction;
        e = p.next === 'converged' ? 'converged' : p.next === 'finished' ? (p.report.outcome === 'no-go' ? 'no-go' : 'finished') : null;
      } catch {
        e = null;
      }
    }
    endings.set(t.id, e);
    return e;
  };
  return rows.map(({ client: cl, ...p }) => {
    const task = q.task(c.db, p.task_id)!;
    const pid = panes.get(p.adapter_ref!)?.pid ?? null;
    return { p, task, client: cl, rss: table && pid ? treeRss(table, pid) : null, ended: endedOf(task), idle: p.state === 'idle' || p.state === 'exited' };
  });
}

/** By task, largest first, with ended tasks whose sessions are all idle ahead of the rest. */
export function byTask(uses: SessionUse[]): TaskUse[] {
  const m = new Map<string, TaskUse>();
  for (const u of uses) {
    const t = m.get(u.task.id) ?? { task: u.task, ended: u.ended, done: true, total: 0, uses: [] };
    t.uses.push(u);
    t.total += u.rss ?? 0;
    m.set(u.task.id, t);
  }
  for (const t of m.values()) t.done = t.ended !== null && t.uses.every((u) => u.idle);
  return [...m.values()].sort((a, b) => Number(b.done) - Number(a.done) || b.total - a.total);
}

/** "callboard.12 (converged; author idle, reviewer idle) 1.8 GiB". */
export function taskUseText(t: TaskUse): string {
  const parts = t.uses.map((u) => `${u.p.role} ${u.idle ? 'idle' : u.p.state}`).join(', ');
  return `${t.task.id} (${t.ended ? `${t.ended}; ` : ''}${parts}) ${fmt(t.total)}`;
}

/** The command that frees an ended task's sessions. */
function closeCommand(t: TaskUse): string {
  return t.ended === 'closed' ? `callboard close ${t.task.id} --force` : `callboard close ${t.task.id}`;
}

/**
 * Memory in use on the machine outside the sessions shown: every process
 * that is not one of them, tmpfs, and the kernel. Null when unknown.
 */
export function everythingElse(mem: Memory, shown: number): number | null {
  if (mem.total === null || mem.available === null) return null;
  return Math.max(0, mem.total - mem.available - shown);
}

const ELSE = 'everything else on this machine';

/**
 * The largest consumers in one line. The developer's full view names
 * Callboard's sessions by task, then tmpfs; a scoped view names only its
 * workspace's sessions. Both end with everything else as one figure, which
 * says nothing about what it holds.
 */
export function consumersLine(v: View, tasks: TaskUse[], tmpfs: Tmpfs[], mem: Memory, n = 3): string {
  const bits = tasks.slice(0, n).map(taskUseText);
  if (tasks.length > n) bits.push(`${tasks.length - n} more task(s) ${fmt(tasks.slice(n).reduce((s, t) => s + t.total, 0))}`);
  const whose = v.client === null ? 'Callboard sessions' : `${workspaceLabel(v)}'s sessions`;
  const sessions = bits.length ? `${whose} by task: ${bits.join('; ')}` : `no ${whose} are running`;
  const fs = v.client === null ? tmpfs.filter((f) => f.used >= 64 * 1024 * 1024).map((f) => `${f.mount} ${fmt(f.used)}`) : [];
  const rest = everythingElse(mem, tasks.reduce((s, t) => s + t.total, 0));
  return `${sessions}${fs.length ? `. tmpfs (held in memory): ${fs.join(', ')}` : ''}${rest === null ? '' : `. ${ELSE}: ${fmt(rest)}`}`;
}

/** What the developer can do to free memory: close ended tasks first. */
function freeingActions(tasks: TaskUse[]): string[] {
  return tasks.filter((t) => t.done).slice(0, 2).map((t) => `close a task that is done: ${closeCommand(t)}`);
}

// ---------------------------------------------------------------- watcher health

export const LAST_PASS = 'last_pass_at';
export const WATCH_INTERVAL = 'watch_interval_s';

export function recordPass(db: DB): void {
  setSetting(db, LAST_PASS, now());
}

export interface WatcherHealth {
  stale: boolean;
  lastPass: string | null;
  intervalS: number;
  sessions: number;
  /** The process that holds the watcher lock (or an older Callboard's watcher, which holds the tick lock alone), or null: no watcher runs. */
  watcher: Holder | null;
  /** The process that holds the tick lock now, which may be another command's, or null. */
  holder: Holder | null;
  /** What that process is doing, when it says. */
  step: Progress | null;
}

/**
 * The watcher's passes are stale when none has ended for three of its
 * intervals (and at least 30 s, so one slow pass is not reported), while
 * Callboard sessions run. The two locks tell why (watcherLine): the watcher
 * lock's holder is the watcher, and the tick lock's is whoever works now. A session launched since the last pass counts from
 * its launch, so a fresh launch is not reported before a pass could run.
 */
export function watcherHealth(db: DB, client?: string | null): WatcherHealth {
  const lastPass = getSetting(db, LAST_PASS, '') || null;
  const intervalS = Number(getSetting(db, WATCH_INTERVAL, '3')) || 3;
  // Counted for the view's workspace only, so a scoped view says nothing of other work.
  const live = all<{ requested_at: string }>(db,
    `SELECT l.requested_at FROM participants p JOIN launches l ON l.id = (SELECT MAX(id) FROM launches WHERE participant_id = p.id)
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
     WHERE p.status IN ${LIVE_PARTS} ${client == null ? '' : 'AND i.client = ?'}`, ...(client == null ? [] : [client]));
  const holder = holderOf(TICK_LOCK);
  const who = { watcher: holderOf(WATCH_LOCK) ?? (holder?.what === null ? holder : null), holder, step: holder && progressOf(holder) };
  if (!live.length) return { stale: false, lastPass, intervalS, sessions: 0, ...who };
  const since = [lastPass, ...live.map((l) => l.requested_at)].filter((x): x is string => !!x).map((x) => Date.parse(x));
  const ref = Math.max(...since);
  const limitMs = Math.max(3 * intervalS, 30) * 1000;
  return { stale: nowMs() - ref > limitMs, lastPass, intervalS, sessions: live.length, ...who };
}

/** The command that starts a watcher for this Callboard home. */
export function watchCommand(h: WatcherHealth): string {
  const home = process.env['CALLBOARD_HOME'] ? `CALLBOARD_HOME=${process.env['CALLBOARD_HOME']} ` : '';
  return `${home}callboard watch --interval ${h.intervalS}`;
}

/** "It is reading a pull request from GitHub (PR #12 of demo.3), for 4s." A view of one workspace is told no other's task. */
function stepText(p: Progress | null, full: boolean): string {
  if (!p) return '';
  return ` It is ${p.step}${full && p.about ? ` (${p.about})` : ''}, for ${duration((nowMs() - p.at) / 1000)}.`;
}

/** Why no pass has ended for so long: no watcher runs, its pass is slow, or it waits for another command. */
export function watcherLine(h: WatcherHealth, v: View = { client: null }): string {
  const whose = v.client === null ? 'Callboard session' : `session of ${workspaceLabel(v)}`;
  const last = `the last pass was ${h.lastPass ? `at ${clock(h.lastPass)} (${ago(h.lastPass)})` : 'never'}, while ${h.sessions} ${h.sessions === 1 ? whose : whose.replace('session', 'sessions')} ${h.sessions === 1 ? 'runs' : 'run'}`;
  const until = 'Until a pass runs, no submission, question, or hook event is processed and nothing is delivered.';
  const step = stepText(h.step, v.client === null);
  const worked = h.holder && duration(heldMs(h.holder) / 1000);
  if (!h.watcher) {
    const other = h.holder ? ` ${cap(holderText(h.holder))} has worked for ${worked}.${step} No pass follows it until a watcher runs.` : '';
    return `The watcher is not running: ${last}.${other} ${until}`;
  }
  const watcher = `The watcher (callboard process ${h.watcher.pid})`;
  if (h.holder?.pid === h.watcher.pid && h.holder.what !== null) {
    return `${watcher} is running, but its pass has taken ${worked} so far.${step} Until it ends, no submission, question, or hook event is processed and nothing is delivered.`;
  }
  if (h.holder && h.holder.pid !== h.watcher.pid) return `${watcher} waits for ${holderText(h.holder)}, which has worked for ${worked}.${step} ${until}`;
  return `${watcher} is running, but has ended no pass lately: ${last}. ${until}`;
}

const cap = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** What to do about it: start a watcher only when none runs, and never a kill, since nothing here is stuck (stuckLine). */
export function watcherAction(h: WatcherHealth): string {
  if (!h.watcher) return `start it, for example in tmux: tmux new-session -d -s callboard-watch '${watchCommand(h)}'`;
  if (h.holder && h.holder.what !== null) return 'nothing to do yet: it is still working, and passes go on by themselves';
  return 'look at the terminal it runs in';
}

/** watcherAction as a sentence's beginning: "To start it, ..." or "Nothing to do yet: ...". */
export function watcherAdvice(h: WatcherHealth): string {
  return h.watcher ? cap(watcherAction(h)) : `To ${watcherAction(h)}`;
}

// ---------------------------------------------------------------- tick lock

/** "callboard process 4242 (a watcher's pass)": who holds a lock. */
export function holderText(h: Holder): string {
  // Between taking the lock and writing its pid, or clearing a dead holder's, which another process may have now.
  if (!(h.pid > 0)) return 'a callboard process whose pid is not on file';
  return `callboard process ${h.pid} (${h.what ?? 'a Callboard from before per-pass locks, whose watcher holds the lock for its whole life'})`;
}

/** The watcher's passes as recorded: when the last ran, on Callboard's clock (null when none has), and how often a pass runs. */
export function passesOf(db: DB): Passes {
  const at = getSetting(db, LAST_PASS, '');
  return { last: at ? Date.parse(at) : null, everyMs: (Number(getSetting(db, WATCH_INTERVAL, '3')) || 3) * 1000 };
}

/** The tick lock's holder when it keeps passes from running, or null; an older Callboard's watcher is told by its passes. */
export function stuckHolder(db: DB): Stuck | null {
  return stuckTickHolder(passesOf(db));
}

/** What a second watcher says while it waits for the one that holds the watcher lock. */
export function watcherWaitLine(h: Holder, waitS: number): string {
  return h.pid > 0
    ? `waiting up to ${waitS}s for the watcher already running (callboard process ${h.pid}) to exit`
    : `waiting up to ${waitS}s for the watcher already running, whose pid is not on file, to exit`;
}

/** Why a second watcher did not start; a pid to stop only when one is known. */
export function watcherRefusal(h: Holder, waitS: number): string {
  const keep = 'if it is a watcher you want, leave it running';
  if (h.pid > 0) return `another watcher (callboard process ${h.pid}) is still running after ${waitS}s. If it is a watcher you meant to replace, stop it (kill ${h.pid}) and run callboard watch again; ${keep}`;
  return `another watcher is still running after ${waitS}s, and its pid is not on file. If it is a watcher you meant to replace, find its pid (fuser -v ${kernelFile(WATCH_LOCK)} names the process that has the watcher lock), stop it, and run callboard watch again; ${keep}`;
}

/** How long a holder has kept passes from running: "for 12m 05s (since 10:02)". */
function heldText(s: Stuck): string {
  return `for ${duration((nowMs() - s.stuckSince) / 1000)} (since ${clock(new Date(s.stuckSince).toISOString())})`;
}

/** A holder that has kept passes from running with nothing moving, and what that stops. full names its step's task, for the developer's full view. */
export function stuckLine(s: Stuck, full = false): string {
  const step = s.step && `${s.step.step}${full && s.step.about ? ` (${s.step.about})` : ''}`;
  const why = s.what === null
    ? `The tick lock is held by ${holderText(s)}, and no pass has run ${heldText(s)}, so it may be stuck.`
    : step
      ? `The tick lock has been held for ${duration(heldMs(s) / 1000)} by ${holderText(s)}, and nothing has moved ${heldText(s)}: its last step was ${step}. It may be stuck.`
      : `The tick lock has been held ${heldText(s)} by ${holderText(s)}; a pass takes seconds, so it may be stuck.`;
  // An older Callboard's holder is its watcher. Freeing the lock is not enough where no watcher runs.
  const alone = s.what === null || holderOf(WATCH_LOCK) ? '' : ' No watcher runs either: start one once the lock is free.';
  return `${why} Until it lets go, no pass runs, nothing is delivered, and callboard say, park, close, and tick wait for it.${alone}`;
}

export function stuckAction(h: Holder): string {
  return `free it, if process ${h.pid} is stuck: kill ${h.pid}`;
}

/** [lock]: the tick lock's holder has stopped moving. It stops every workspace's work, so every view lists it. */
function lockItem(db: DB, full: boolean): AttentionItem | null {
  const h = stuckHolder(db);
  if (!h) return null;
  return { key: `lock:${h.pid}:${h.stuckSince}`, kind: 'lock', initiative: '-', task: '-', at: new Date(h.stuckSince).toISOString(), text: stuckLine(h, full), action: stuckAction(h) };
}

// ---------------------------------------------------------------- a tmux that does not answer

const TMUX_STUCK = 'tmux_stuck_since';
/** What the adapter said when it last had no answer, for [tmux]: the watcher is another process than the one that shows it. */
const TMUX_SAID = 'tmux_stuck_said';

/** Since when the watcher's passes have had no answer from tmux; null when the last one did. */
export function tmuxStuckSince(db: DB): string | null {
  return getSetting(db, TMUX_STUCK, '') || null;
}

/** Records what a pass found: tmux answered all through it, or it did not. The first pass without an answer sets the time, and its event keeps what tmux said. */
export function recordTmux(c: Ctx, answered: boolean): void {
  const since = tmuxStuckSince(c.db);
  const said = answered ? '' : c.adapter.lastSilence ?? '';
  if (said !== getSetting(c.db, TMUX_SAID, '')) setSetting(c.db, TMUX_SAID, said);
  if (answered === !since) return;
  setSetting(c.db, TMUX_STUCK, answered ? '' : now());
  if (answered) logEvent(c.db, 'tmux-answered', `tmux answers again; it had not since ${since}`);
  else logEvent(c.db, 'tmux-stuck', 'tmux did not answer, or could not be reached; nothing is typed, started, or ended until it does' + (c.adapter.lastSilence ? `: ${c.adapter.lastSilence}` : ''));
  c.out(answered ? 'tmux answers again' : 'tmux does not answer; shown in attention');
}

/** [tmux]: the tmux server does not answer. It stops every workspace's sessions, so every view lists it. */
function tmuxItem(c: Ctx): AttentionItem | null {
  const since = tmuxStuckSince(c.db);
  if (!since) return null;
  const at = misplacedAt(getSetting(c.db, TMUX_SAID, ''));
  if (at) {
    const there = `tmux -S ${shellWord(at.socket)} list-sessions`;
    return {
      key: `tmux:${since}`, kind: 'tmux', initiative: '-', task: '-', at: since,
      text: `Since ${clock(since)}, sessions Callboard started run on the tmux server at ${at.socket}, and the watcher looks for them at another place. Until it finds them, Callboard types into no session and starts or ends none, and it takes none of them for ended.`,
      action: `${at.dir ? `stop the watcher and start it again with TMUX_TMPDIR=${shellWord(at.dir)}` : "stop the watcher and start it again with the environment and tmux-server setting the sessions were started with"}, and the console too; to see the sessions: ${there}`,
    };
  }
  const list = `tmux ${c.adapter.server ? `-L ${c.adapter.server} ` : ''}list-sessions`;
  return {
    key: `tmux:${since}`, kind: 'tmux', initiative: '-', task: '-', at: since,
    text: `tmux has not answered Callboard since ${clock(since)}. Until it does, Callboard types into no session and starts or ends none, and it takes none of them for ended: they may be running as before. This clears by itself once tmux answers.`,
    action: `see whether tmux answers you: ${list}. If that hangs, its server is stuck; if it fails, or does not list your sessions, their server may still run with its socket file gone. Killing the server ends every session on it, so do that only if it does not recover`,
  };
}

// ---------------------------------------------------------------- sweep

/** Session names Callboard gives: cb<home tag>-<task>-<role>-L<launch>. */
export const SESSION_NAME = /^cb[0-9a-f]{4}-.+-L\d+$/;
/** Test temp directories: an e2e home and repo, a unit test's files, a whole test run. */
export const TEST_DIR = /^cb-(e2e|test|run)-/;
export const SWEEP_EVERY_S = 300;
const SWEPT_AT = 'swept_at';
export const TEST_TEMP = 'test_temp';

/** The roots a test run puts its temp files under. */
export function testTmpRoot(): string {
  return process.env['CALLBOARD_TEST_TMP'] || tmpdir();
}

function tempRoots(): string[] {
  return [...new Set([tmpdir(), testTmpRoot()].map((r) => resolve(r)))];
}

/**
 * Where test runs leave their directories: the temp roots, and /dev/shm,
 * where a run keeps its files by default (test/place.ts). That one is shared
 * by every program on the machine, so Callboard reads nothing there but
 * directories named as test runs name theirs (TEST_DIR).
 */
export function testRoots(): string[] {
  const shm = procPaths().shm;
  return [...new Set([...tempRoots(), ...(existsSync(shm) ? [resolve(shm)] : [])])];
}

/** The test runs' directories in a root: directories only, never a file or a link of that name, which may be another program's (a shared memory object is a file). */
export function testDirsIn(root: string): string[] {
  try {
    return readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && TEST_DIR.test(d.name)).map((d) => join(root, d.name));
  } catch {
    return [];
  }
}

/** Whether a path lies in a test run's directory in /dev/shm. */
function inSharedTestDir(path: string): boolean {
  try {
    const rel = relative(realpathSync(procPaths().shm), realpathSync(path));
    return TEST_DIR.test(rel);
  } catch {
    return false;
  }
}

/** The home tag of a Callboard home: the cb<tag>- prefix of its session names. */
export function homeTagOf(home: string): string {
  return `cb${createHash('sha256').update(resolve(home)).digest('hex').slice(0, 4)}-`;
}

function modified(path: string): string | null {
  try {
    return statSync(path).mtime.toISOString();
  } catch {
    return null;
  }
}

/** Temp directories of live Callboard sessions, each with whose it is: never listed for cleanup. */
function liveTempDirs(db: DB): Map<string, string> {
  return new Map(all<{ temp_dir: string; id: number; participant_id: string }>(db,
    `SELECT l.temp_dir, l.id, l.participant_id FROM launches l JOIN participants p ON p.id = l.participant_id
     WHERE l.temp_dir IS NOT NULL AND l.id = (SELECT MAX(id) FROM launches WHERE participant_id = p.id) AND p.status IN ${LIVE_PARTS}`)
    .map((r) => [resolve(r.temp_dir), `${r.participant_id} (L${r.id})`] as const));
}

/** A path with its links resolved; as given where it cannot be, as when it is gone. */
function realOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Every place a path passes through on the way to where it leads: each folder and link by where it really is, and last its end. */
function placesOn(path: string): string[] {
  const out: string[] = [];
  const todo = path.split(sep);
  let at: string = sep;
  let links = 0;
  while (todo.length) {
    const name = todo.shift()!;
    if (!name || name === '.') continue;
    if (name === '..') {
      at = dirname(at);
      continue;
    }
    const next = join(at, name);
    out.push(next);
    let to: string | null = null;
    try {
      to = readlinkSync(next);
    } catch {
      /* no link, or gone */
    }
    // Linux follows at most 40.
    if (to === null || ++links > 40) at = next;
    else {
      todo.unshift(...to.split(sep));
      if (isAbsolute(to)) at = sep;
    }
  }
  return [...out, at];
}

/**
 * The running session whose temp directory a path is, holds, or lies in, by
 * where both really are; undefined when there is none. A link counts by where
 * it is, which is what a removal removes, and by where it leads. A path holds
 * the directory too when it holds, or is, a link the recorded path goes
 * through: the session would lose its directory with it.
 */
export function liveTempAt(db: DB, path: string): { dir: string; whose: string; how: 'is' | 'holds' | 'is inside' } | undefined {
  const at = [join(realOr(dirname(path)), basename(path)), realOr(path)];
  const inside = (a: string, b: string) => a.startsWith(b.endsWith(sep) ? b : b + sep);
  for (const [dir, whose] of liveTempDirs(db)) {
    const places = placesOn(dir);
    const real = places.at(-1)!;
    const how = at.includes(real) ? 'is' : places.some((x) => at.some((p) => x === p || inside(x, p))) ? 'holds' : at.some((p) => inside(p, real)) ? 'is inside' : null;
    if (how) return { dir, whose, how };
  }
  return undefined;
}

export interface TestTemp {
  bytes: number;
  /** How much of it is in memory, under /dev/shm; absent when an earlier Callboard measured it. */
  memory?: number;
  count: number;
  roots: string[];
  at: string;
}

export function testTemp(db: DB): TestTemp | null {
  const raw = getSetting(db, TEST_TEMP, '');
  return raw ? (JSON.parse(raw) as TestTemp) : null;
}

/**
 * Finds what Callboard does not track, at most every SWEEP_EVERY_S seconds:
 * tmux sessions named like Callboard's that this database never launched,
 * and the temp files of sessions Callboard launched that have ended, at or
 * above resources.cleanup-size. No other program's temp directory, nor another
 * session's, is listed: it may be in use. Records test temp
 * space for the report. Lists; never removes, except a lane's scratch whose
 * session has ended (removeEndedScratch).
 */
export function sweep(c: Ctx, force = false): void {
  const last = getSetting(c.db, SWEPT_AT, '');
  if (!force && last && nowMs() - Date.parse(last) < SWEEP_EVERY_S * 1000) return;
  setSetting(c.db, SWEPT_AT, now());
  const at = now();
  const found: FindingRow[] = [];

  const known = new Set(all<{ adapter_ref: string }>(c.db, 'SELECT adapter_ref FROM launches').map((r) => r.adapter_ref));
  const panes = c.adapter.sessions();
  const table = processTable();
  const ownTag = homeTagOf(callboardHome());
  for (const [name, { pid, path }] of panes) {
    if (!SESSION_NAME.test(name) || known.has(name)) continue;
    // Another home's session is that home's to track, unless it works in a
    // temp directory, as a test run's sessions do.
    const own = name.startsWith(ownTag);
    if (!own && !insideTempRoot(path) && !inSharedTestDir(path)) continue;
    found.push({
      key: `session:${name}`, kind: 'session', subject: name, size: table && pid ? treeRss(table, pid) : null, client: null, found_at: at,
      detail: own ? 'a tmux session named like this Callboard home\'s, which its database has no launch for'
        : `a tmux session of another Callboard home, working in ${path} (left by a test run)`,
    });
  }

  const live = liveTempDirs(c.db);
  const uid = process.getuid?.() ?? 0;
  const candidates: string[] = [];
  const tests: string[] = [];
  for (const root of tempRoots()) {
    let names: string[];
    try {
      names = readdirSync(root);
    } catch {
      continue;
    }
    const dirsHere = new Set(testDirsIn(root));
    for (const n of names) {
      const path = join(root, n);
      if (dirsHere.has(path)) tests.push(path);
      else if (n === `claude-${uid}` || n === `fake-${uid}`) {
        // Per-session directories, so a live session's files are told from an ended one's.
        for (const slug of safeList(path)) for (const s of safeList(join(path, slug))) candidates.push(join(path, slug, s));
      } else candidates.push(path);
    }
  }
  const shared = testRoots().filter((r) => !tempRoots().includes(r)).flatMap(testDirsIn);
  tests.push(...shared);
  const min = cleanupSize(c.db);
  const launched = new Map(all<{ temp_dir: string; participant_id: string; id: number; client: string }>(c.db,
    `SELECT l.temp_dir, l.participant_id, l.id, i.client FROM launches l JOIN participants p ON p.id = l.participant_id
     JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE l.temp_dir IS NOT NULL`)
    .map((r) => [resolve(r.temp_dir), r]));
  const ours = candidates.filter((p) => launched.has(resolve(p)));
  const sizes = diskUsage([...new Set([...ours, ...tests])]);
  for (const path of ours) {
    const size = sizes.get(path);
    if (size === undefined || size < min || live.has(resolve(path)) || tempRoots().includes(resolve(path))) continue;
    const mod = modified(path);
    const l = launched.get(resolve(path))!;
    found.push({ key: `temp:${path}`, kind: 'temp', subject: path, size, client: l.client, found_at: at, detail: `temp files of ${l.participant_id}'s ended session (L${l.id}), last modified ${ago(mod)}` });
  }
  // A lane's scratch that a crash or a moved root left behind; removed, not listed: nothing reads it once its session has ended.
  removeEndedScratch(c, scratchLanesDirs(c.db));
  const sum = (paths: string[]) => paths.reduce((s, p) => s + (sizes.get(p) ?? 0), 0);
  const bytes = sum(tests);
  const memory = sum(shared);
  setSetting(c.db, TEST_TEMP, JSON.stringify({ bytes, memory, count: tests.length, roots: testRoots(), at } satisfies TestTemp));
  if (tests.length && bytes >= min) {
    found.push({
      key: 'tests', kind: 'tests', subject: testRoots().join(', '), size: bytes, client: null, found_at: at,
      detail: `${dirs(tests.length, 'test temp')} (cb-e2e-*, cb-test-*, cb-run-*) left by test runs${memory ? `, ${fmt(memory)} of it in memory` : ''}`,
    });
  }
  tx(c.db, () => {
    // A finding still listed keeps when it was first found: its age in attention, and how long a delegate has left it, count from then.
    const first = new Map(all<{ key: string; found_at: string }>(c.db, 'SELECT key, found_at FROM cleanup_findings').map((r) => [r.key, r.found_at]));
    run(c.db, 'DELETE FROM cleanup_findings');
    for (const f of found) {
      run(c.db, 'INSERT INTO cleanup_findings (key, kind, subject, size, detail, client, found_at) VALUES (?, ?, ?, ?, ?, ?, ?)', f.key, f.kind, f.subject, f.size, f.detail, f.client, first.get(f.key) ?? f.found_at);
    }
  });
}

// ---------------------------------------------------------------- lane scratch

/** A lanes run's scratch, after the home tag: run-<pid of the callboard that runs it>. */
const RUN_SCRATCH = /^run-(\d+)$/;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when a tmux session of that name exists and its pane has not exited; inspect of a missing session gives an empty tag. */
function sessionAlive(c: Ctx, name: string): boolean {
  const info = c.adapter.inspect(name);
  return !!info && info.tag !== '' && info.alive;
}

/**
 * Removes this home's lane scratch whose session has ended: under each
 * lanes directory, <workspace>/<tmux session> when no live session has that
 * name and its launch is not still starting, and <workspace>/<tag>run-<pid>
 * when that lanes run has exited. Another home's scratch is that home's to
 * remove. Every pass looks under the current root; the sweep also looks
 * where earlier launches recorded theirs, should lanes.scratch have moved.
 */
export function removeEndedScratch(c: Ctx, lanesDirs: readonly string[]): string[] {
  const tag = homeTagOf(callboardHome());
  const removed: string[] = [];
  for (const lanes of new Set(lanesDirs)) {
    for (const workspaceDir of safeList(lanes)) {
      for (const name of safeList(join(lanes, workspaceDir))) {
        if (!name.startsWith(tag)) continue;
        const dir = join(lanes, workspaceDir, name);
        const ran = RUN_SCRATCH.exec(name.slice(tag.length));
        const l = ran ? undefined : one<{ id: number; status: string; participant_id: string; task_id: string }>(c.db,
          'SELECT l.id, l.status, l.participant_id, p.task_id FROM launches l JOIN participants p ON p.id = l.participant_id WHERE l.adapter_ref = ? ORDER BY l.id DESC LIMIT 1', name);
        if (ran ? pidAlive(Number(ran[1])) : l?.status === 'requested' || sessionAlive(c, name)) continue;
        const size = diskUsage([dir]).get(dir) ?? null;
        try {
          removeScratch(dir);
        } catch (e) {
          logEvent(c.db, 'error', `lane scratch ${dir}: ${(e as Error).message.split('\n')[0]}`);
          continue;
        }
        removed.push(dir);
        const whose = ran ? 'its callboard lanes run exited' : l ? `L${l.id}'s session ended` : 'no launch of this home has that session';
        logEvent(c.db, 'scratch-removed', `${dir} (${fmt(size)}): ${whose}`, l ? { task: l.task_id, participant: l.participant_id } : undefined);
      }
    }
  }
  return removed;
}

/** The lanes directories scratch may lie in: the current root's, and those earlier launches recorded. */
function scratchLanesDirs(db: DB): string[] {
  const out = [scratchLanesDir(scratchRoot(db))];
  for (const r of all<{ temp_dir: string; adapter_ref: string }>(db, "SELECT DISTINCT temp_dir, adapter_ref FROM launches WHERE temp_dir LIKE '%/lanes/%'")) {
    if (basename(r.temp_dir) === r.adapter_ref && basename(dirname(dirname(r.temp_dir))) === 'lanes') out.push(dirname(dirname(r.temp_dir)));
  }
  return out;
}

/** Each pass: removes the scratch of sessions that ended since the last. */
export function releaseScratch(c: Ctx): void {
  removeEndedScratch(c, [scratchLanesDir(scratchRoot(c.db))]);
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** Whether a path lies strictly inside one of the temp roots, after resolving links. */
export function insideTempRoot(path: string): boolean {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    return false;
  }
  return tempRoots().some((r) => {
    let root: string;
    try {
      root = realpathSync(r);
    } catch {
      return false;
    }
    return real !== root && real.startsWith(root.endsWith(sep) ? root : root + sep);
  });
}


// ---------------------------------------------------------------- attention

export interface Measured {
  mem: Memory;
  tmpfs: Tmpfs[];
  tasks: TaskUse[];
}

/** One measurement per list: memory, tmpfs, and the view's sessions by task. */
export function measure(c: Ctx, v: View): Measured {
  return { mem: readMemory(), tmpfs: tmpfsUsage(), tasks: byTask(sessionUses(c, v.client)) };
}

/** The thresholds that apply to a view: the global layer, or the view's workspace layer. */
function viewThresholds(db: DB, v: View): Thresholds {
  return thresholds(prefsFor(db, v.client === null ? {} : { client: v.client }));
}

const LOW_SINCE = 'memory_low_since';

/** Kept by each pass, so a [memory] item stays one item while memory stays short. */
export function trackMemory(db: DB): void {
  const mem = readMemory();
  const low = mem.available !== null && mem.available < globalThresholds(db).minAvailable && sessionCount(db, null, { advisors: 'too' }) > 0;
  const since = getSetting(db, LOW_SINCE, '');
  if (low && !since) setSetting(db, LOW_SINCE, now());
  if (!low && since) setSetting(db, LOW_SINCE, '');
  trackShortages(db, mem);
}

/**
 * Keeps since when a shortage has held each waiting launch: whoever is told of
 * it has had only that long to act, however long the launch has waited its
 * turn. None while nobody is told: its task is parked, or it waits for a fetch
 * or tmux.
 */
export function trackShortages(db: DB, mem: Memory = readMemory()): void {
  for (const h of heldLaunches(db, mem)) {
    const short = !h.until && !deferring(h.task) && isShort(h.gate.reasons);
    if (short && !h.w.short_since) run(db, 'UPDATE launch_waits SET short_since = ? WHERE participant_id = ?', now(), h.p.id);
    if (!short && h.w.short_since) run(db, 'UPDATE launch_waits SET short_since = NULL WHERE participant_id = ?', h.p.id);
  }
}

/**
 * [watcher], [memory], and [cleanup], for the view (see viewOf): the
 * developer's full view lists every workspace's; a scoped view lists only its
 * workspace's sessions and leftovers, and puts the rest of the machine in one
 * figure. Waiting launches are src/launchwaits.ts's.
 */
export function resourceItems(c: Ctx, client?: string): AttentionItem[] {
  const v = viewOf(c.db, client);
  const items: AttentionItem[] = [];
  const health = watcherHealth(c.db, v.client);
  const lock = lockItem(c.db, v.client === null);
  // A stuck holder is why no pass runs: the watcher may be running, waiting for it.
  if (lock) items.push(lock);
  else if (health.stale) {
    items.push({ key: `watcher:${health.lastPass ?? 'never'}`, kind: 'watcher', initiative: '-', task: '-', at: health.lastPass, text: watcherLine(health, v), action: watcherAction(health) });
  }
  const tmux = tmuxItem(c);
  if (tmux) items.push(tmux);
  // A workspace renamed whose folders have not all moved: nothing of it starts until they have.
  const renamed = pendingRename(c.db);
  if (renamed && (v.client === null || v.client === renamed.to)) {
    items.push({ key: `rename:${renamed.at}`, kind: 'rename', initiative: '-', task: '-', at: renamed.at, text: `${renameLeftText(renamed)}. Until it has, no session of ${renamed.to} starts, and commands that change anything are refused.`, action: RENAME_ACTION });
  }
  const t = viewThresholds(c.db, v);
  let m: Measured | null = null;
  const lowNow = (mm: Memory) => mm.available !== null && mm.available < t.minAvailable;
  const mem0 = readMemory();
  const sessions = sessionCount(c.db, v.client, { advisors: 'too' });
  if (lowNow(mem0) && sessions > 0) m = measure(c, v);
  if (m && lowNow(m.mem) && sessions > 0) {
    const since = getSetting(c.db, LOW_SINCE, '') || null;
    const own = m.tasks.reduce((s, x) => s + x.total, 0);
    const whose = v.client === null ? 'Callboard session' : `session of ${workspaceLabel(v)}`;
    items.push({
      key: `memory:${since ?? 'now'}`, kind: 'memory', initiative: '-', task: '-', at: since,
      text: `${fmt(m.mem.available)} of memory is available, below the ${fmt(t.minAvailable)} threshold (resources.min-available), while ${sessions} ${sessions === 1 ? whose : whose.replace('session', 'sessions')} ${sessions === 1 ? 'runs' : 'run'}${own ? ` holding ${fmt(own)}` : ''}. Largest consumers: ${consumersLine(v, m.tasks, m.tmpfs, m.mem)}. New launches wait until memory is available.`,
      action: [...freeingActions(m.tasks), `see everything: callboard resources${v.client && agentWorkspace(c.db) === undefined ? ` --workspace ${v.client}` : ''}`].join('; or '),
    });
  }
  // Ended tasks whose sessions have sat idle longer than idle-after.
  const idleMs = idleAfterMinutes(c.db) * 60_000;
  // Measured only when some session has been idle that long: attention runs on every pass.
  const quietBefore = new Date(nowMs() - idleMs).toISOString();
  const anyQuiet = !!one(c.db, `SELECT 1 FROM participants WHERE status IN ${LIVE_PARTS} AND state = 'idle' AND state_at < ?`, quietBefore);
  const ended = (m?.tasks ?? (anyQuiet ? byTask(sessionUses(c, v.client)) : [])).filter((x) => x.done && x.ended !== 'closed');
  for (const x of ended) {
    const quiet = x.uses.map((u) => u.p.state_at ?? '').sort().at(-1) ?? '';
    if (!quiet || nowMs() - Date.parse(quiet) < idleMs) continue;
    const ini = q.initiative(c.db, x.task.initiative_id)!;
    items.push({
      key: `cleanup:idle:${x.task.id}:${quiet}`, kind: 'cleanup', initiative: ini.name, task: x.task.id, at: quiet,
      text: `${x.task.id} is ${x.ended}, and its ${plural(x.uses.length, 'session')} ${x.uses.length === 1 ? 'has' : 'have'} been idle since ${clock(quiet)}, holding ${fmt(x.total)}.`,
      action: `if you are done with it: callboard close ${x.task.id}`,
    });
  }
  // The sweep's findings: all of them for the developer; for a scoped view, only those known to be its workspace's.
  const findings = v.client === null
    ? all<FindingRow>(c.db, 'SELECT * FROM cleanup_findings ORDER BY size DESC')
    : all<FindingRow>(c.db, 'SELECT * FROM cleanup_findings WHERE client = ? ORDER BY size DESC', v.client);
  for (const f of findings) {
    const size = f.size === null ? 'size unknown' : f.kind === 'session' ? `${fmt(f.size)} resident` : f.kind === 'tests' ? `${fmt(f.size)} in all` : `${fmt(f.size)} on disk`;
    const action = f.kind === 'session' ? `if it is not yours to keep: callboard cleanup session ${f.subject}`
      : f.kind === 'tests' ? 'callboard cleanup tests (removes test directories untouched for an hour, and their tmux sessions)'
      : `if you do not need it: callboard cleanup temp ${f.subject}`;
    items.push({ key: `cleanup:${f.key}`, kind: 'cleanup', initiative: '-', task: '-', at: f.found_at, text: `${f.subject}: ${f.detail} (${size}).`, action });
  }
  return items;
}

// ---------------------------------------------------------------- report

/**
 * callboard resources: the machine's memory, and Callboard's share. The
 * developer's full view breaks Callboard's sessions down by workspace and task,
 * with tmpfs and test temp space. A scoped view shows its workspace's sessions
 * and everything else on the machine as one figure.
 */
export function resourcesText(c: Ctx, client?: string): string {
  const v = viewOf(c.db, client);
  const out: string[] = [];
  const t = viewThresholds(c.db, v);
  const m = measure(c, v);
  const mem = m.mem;
  const pad = (s: string) => s.padEnd(11);
  if (mem.unknown && mem.available === null) {
    out.push(`${pad('Memory')}unknown: ${mem.unknown}. Launches are never held for memory.`);
  } else {
    out.push(`${pad('Memory')}${fmt(mem.available)} available of ${fmt(mem.total)}; a launch waits below ${fmt(t.minAvailable)} (resources.min-available)`);
    out.push(`${pad('Swap')}${mem.swapTotal ? `${fmt((mem.swapTotal ?? 0) - (mem.swapFree ?? 0))} used of ${fmt(mem.swapTotal)}` : mem.swapTotal === 0 ? 'none' : 'unknown'}`);
    out.push(`${pad('Pressure')}${mem.pressure === null ? `unknown (${mem.unknown ?? 'no PSI'})` : `${mem.pressure}% (some avg10)`}; a launch waits above ${t.maxPressure}% (resources.max-pressure)`);
  }
  const sessions = sessionCount(c.db, v.client);
  const advisors = sessionCount(c.db, v.client, { advisors: 'only' });
  const limit = (t.maxSessions === null ? 'no limit (resources.max-sessions)' : `session limit: a launch waits its turn at ${t.maxSessions} per workspace (${SESSION_LIMIT})`) +
    (advisors ? `; and ${plural(advisors, 'advisor or writer session')}, which it does not count: advisor.max-sessions limits the advisors, and a workspace has one writer` : '');
  const own = m.tasks.reduce((s, x) => s + x.total, 0);
  if (v.client === null) {
    out.push(`${pad('Sessions')}${plural(sessions, 'Callboard session')} running; ${limit}`);
    out.push(`${pad('tmpfs')}${m.tmpfs.length ? m.tmpfs.map((f) => `${f.mount} ${fmt(f.used)} of ${fmt(f.size)}`).join(', ') : 'none in use'}`);
    const byWorkspace = new Map<string, { n: number; bytes: number }>();
    for (const x of m.tasks) for (const u of x.uses) {
      const b = byWorkspace.get(u.client) ?? { n: 0, bytes: 0 };
      b.n++;
      b.bytes += u.rss ?? 0;
      byWorkspace.set(u.client, b);
    }
    const clients = [...byWorkspace].sort((a, b) => b[1].bytes - a[1].bytes).map(([cl, b]) => `${cl} ${fmt(b.bytes)} (${plural(b.n, 'session')})`);
    out.push(`${pad('Callboard')}sessions ${fmt(own)}${clients.length ? `; by workspace: ${clients.join(', ')}` : ''}`);
    const reserves = all<{ scope: string; value: string }>(c.db, "SELECT scope, value FROM prefs WHERE layer = 'client' AND key = 'resources.reserve' ORDER BY scope");
    if (reserves.length) out.push(`${pad('Reserved')}${reserves.map((r) => `${r.value} for workspace ${r.scope}`).join(', ')} (resources.reserve); other workspaces' launches leave it free`);
  } else {
    out.push(`${pad('Sessions')}${sessions} ${sessions === 1 ? 'session' : 'sessions'} of ${workspaceLabel(v)} running; ${limit}`);
    out.push(`${pad('Callboard')}${workspaceLabel(v)}'s sessions ${fmt(own)}`);
  }
  if (m.tasks.length) out.push(`${pad('')}by task, those done and idle first:`);
  for (const x of m.tasks) out.push(`${pad('')}  ${taskUseText(x)}${x.done ? ` → ${closeCommand(x)}` : ''}`);
  if (v.client === null) {
    const tt = testTemp(c.db);
    out.push(`${pad('')}test temp space ${tt ? `${fmt(tt.bytes)} in ${dirs(tt.count)} under ${tt.roots.join(', ')} (${tt.memory ? `${fmt(tt.memory)} of it in memory; ` : ''}as of ${clock(tt.at)})` : 'not measured yet (the watcher measures it)'}`);
  }
  const rest = everythingElse(mem, own);
  if (rest !== null) out.push(`${pad('')}${ELSE}: ${fmt(rest)}`);
  for (const h of heldLaunches(c.db, mem).filter((x) => v.client === null || x.client === v.client)) {
    out.push(`${pad('Waiting')}${h.p.id} since ${clock(h.w.since)} (${h.w.via}): ${deferring(h.task) ? `${h.task.id} is parked, so it starts once it is resumed` : waitText([h])}`);
  }
  const h = watcherHealth(c.db, v.client);
  const stuck = stuckHolder(c.db);
  // A stuck holder, not a stopped watcher, is why no pass runs: the watcher may be running, waiting for it.
  if (stuck) out.push(`${pad('Tick lock')}${stuckLine(stuck, v.client === null)} To ${stuckAction(stuck)}`);
  else out.push(`${pad('Watcher')}${h.stale ? `${watcherLine(h, v)} ${watcherAdvice(h)}` : `last pass ${ago(h.lastPass)}`}`);
  return out.join('\n');
}

/** The console status bar's line: available memory, swap, pressure, Callboard's sessions (or the view workspace's), and everything else. */
export function resourceSummary(c: Ctx, client?: string): { text: string; tone: 'go' | 'hold' | 'bad' | 'dim' } {
  const v = viewOf(c.db, client);
  const mem = readMemory();
  if (mem.available === null) return { text: 'memory unknown', tone: 'dim' };
  const t = viewThresholds(c.db, v);
  const own = byTask(sessionUses(c, v.client)).reduce((s, x) => s + x.total, 0);
  const swap = mem.swapTotal ? ` · swap ${fmt(mem.swapTotal - (mem.swapFree ?? 0))}/${fmt(mem.swapTotal)}` : '';
  const psi = mem.pressure === null ? '' : ` · psi ${mem.pressure}%`;
  const tt = v.client === null ? testTemp(c.db) : null;
  const tests = tt && tt.bytes >= 64 * 1024 * 1024 ? ` · tests ${fmt(tt.bytes)}` : '';
  const rest = everythingElse(mem, own);
  const low = mem.available < t.minAvailable || (mem.pressure ?? 0) > t.maxPressure;
  const mine = v.client === null ? `callboard ${fmt(own)}` : `${v.client || 'this workspace'} ${fmt(own)}`;
  return { text: `mem ${fmt(mem.available)} free${swap}${psi} · ${mine}${tests}${rest === null ? '' : ` · everything else ${fmt(rest)}`}`, tone: low ? 'bad' : 'dim' };
}
