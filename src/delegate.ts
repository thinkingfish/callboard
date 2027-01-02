// Delegations: the developer lets a named agent take some developer actions,
// and attention moves the items those actions answer out of the developer's
// own list. Only the developer's shell sets or removes a delegation. An agent
// names itself with --as, or, in a session Callboard launched, by its agent
// name. That records who acted; it is not authentication, since every session
// runs as the same Unix user (see "Delegations" in docs/design-m1.md).
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import type { Move } from './core/mergeline.ts';
import { planFirst } from './mergeline.ts';
import { stackHold } from './stackwork.ts';
import { type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, requesterOf, requesterText, run } from './store.ts';
import { holdingQuestions, releaseHold, taskSnapshot, typedHold, type Ctx } from './engine.ts';
import { notReadyReason, readyItem } from './queue.ts';
import { resourceItems } from './gate.ts';
import { waitingRunTask } from './testqueue.ts';
import { inWorkspace } from './renamemoves.ts';
import { CI_RUN_USAGE, ciRunArgs } from './cirun.ts';
import { type AttentionItem, blockedByQuestion } from './view.ts';
import { messageOf, parseMessageRef, type MessageRow } from './message.ts';

/** What a delegation can cover. The list is fixed. */
export const DELEGATION_KINDS = ['converged', 'ready', 'own-holds', 'cleanup', 'park', 'tests', 'messages'] as const;
export type DelegationKind = (typeof DELEGATION_KINDS)[number];

export function isDelegationKind(s: string): s is DelegationKind {
  return (DELEGATION_KINDS as readonly string[]).includes(s);
}

/** Each kind: what it lets the delegate do, in the developer's words. */
export const KIND_HELP: Record<DelegationKind, string> = {
  converged: "a pair task's follow-up after convergence: reminding the author of the journal entry and the PR's text, the merge under your merge policy, a run of CI asked for on the PR (callboard ci run), moving the PR to the front of the merge line, past PRs it covers too and you did not move there (callboard merge first), and closing the task (callboard ack, callboard close). The author writes the PR's text and you approve it. Callboard pushes the branch and opens the PR: once you approve the text, or, where pr.draft-at-convergence is on, at convergence, before you approve, as a draft with placeholder text. Covers [converged] and [merged]",
  ready: 'planning and starting a task once it is [ready] (not held, and nothing left to wait for: no task, or only tasks that have closed or merged), subject to the memory gate (callboard plan, callboard start, never --force), and retrying or abandoning a launch the delegate itself started (callboard retry, callboard launch abandon). Covers [ready], and the launch problems of launches it started',
  'own-holds': 'typing a message into a session with callboard say, which starts it with the delegate\'s tag and holds delivery to the session, and releasing that hold (callboard release). A hold you caused stays yours. Covers those [typed] items, and [stopped]: a session that went quiet with work still owed, whose reply the delegate reads and answers',
  cleanup: "cleaning up what Callboard created: an ended task's idle sessions (callboard close), and the temp files of a Callboard session of the delegation's workspace (callboard cleanup temp). Covers those [cleanup] items",
  park: "parking a task while its work waits (callboard park: each session writes a handoff note, then ends), and resuming it (callboard resume, never --force), subject to the memory gate. Covers [parked]",
  tests: "moving a task's test run, waiting or next, to the head of its lane of the test queue, and putting it back (callboard tests first <task>|<pid> [--undo]). A run that belongs to no task stays yours to move",
  messages: "delivering a message one task's session asks to have passed to another's, edited or not, or declining it (callboard message deliver, decline), when this delegation covers both tasks and the delegate did not send it. Both sessions are told who decided. A message you approved stays yours to withdraw. Covers [message]",
};

/**
 * Commands no delegation covers, whatever kinds it names: they stay the
 * developer's. Matched on the command, and the subcommand where given.
 */
export const NEVER_DELEGATED: { cmd: string; sub?: string; what: string }[] = [
  { cmd: 'delivery', what: 'turning delivery on or off' },
  { cmd: 'workspace', what: 'workspace and profile settings' },
  { cmd: 'pref', sub: 'set', what: 'preferences' },
  { cmd: 'pref', sub: 'unset', what: 'preferences' },
  { cmd: 'pref', sub: 'add', what: 'preferences' },
  { cmd: 'pref', sub: 'remove', what: 'preferences' },
  { cmd: 'pref', sub: 'keep', what: 'preferences' },
  { cmd: 'pref', sub: 'confirm', what: 'preferences' },
  { cmd: 'answer', what: "answering a task's question" },
  { cmd: 'answered', what: "answering a task's question" },
  { cmd: 'verdict', what: 'the verdict on a round that has none' },
  { cmd: 'docs', sub: 'helped', what: 'your read of a docs task' },
  { cmd: 'digest', sub: 'helped', what: 'your read of the docs tasks in a digest' },
  { cmd: 'digest', sub: 'skip', what: 'skipping your digest' },
  { cmd: 'digest', sub: 'read', what: 'your read of a digest' },
  { cmd: 'docs', sub: 'readers', what: "a docs task's readers" },
  { cmd: 'private-name', what: 'deciding that a name you marked private may be published' },
  { cmd: 'price', what: 'leaving a model with no price' },
  { cmd: 'pr', sub: 'seen', what: 'your read of review on a PR, or of a PR closed without merging' },
  { cmd: 'pr', sub: 'ready', what: 'whether a PR is ready for review' },
  { cmd: 'pr', sub: 'restore', what: 'the PR body you approved' },
  { cmd: 'pr', sub: 'keep', what: 'the PR body you approved' },
  { cmd: 'delegate', sub: 'add', what: 'setting delegations' },
  { cmd: 'delegate', sub: 'rm', what: 'setting delegations' },
  { cmd: 'delegated', sub: 'take', what: 'taking a delegated item back' },
  { cmd: 'briefing', what: "reading the advisor's briefing, asking for one, or calling it off: the briefing is yours" },
  { cmd: 'advisor', sub: 'restart', what: 'restarting the advisor' },
  { cmd: 'writer', sub: 'track', what: 'what the writer tracks for drift' },
  { cmd: 'writer', sub: 'untrack', what: 'what the writer tracks for drift' },
  { cmd: 'writer', sub: 'restart', what: 'restarting the writer' },
  { cmd: 'writer', sub: 'dismiss', what: 'dismissing an input the writer could not decide' },
];

export function neverDelegated(argv: string[]): string | null {
  const hit = NEVER_DELEGATED.find((n) => n.cmd === argv[0] && (n.sub === undefined || n.sub === argv[1]));
  return hit ? hit.what : null;
}

/** Minutes a delegated item may go without a status update before it is the developer's again. */
export const STALE_SETTING = 'delegate_stale_min';
export function staleAfterMinutes(db: DB): number {
  return Number(getSetting(db, STALE_SETTING, '30'));
}

/** How long after a delegate's callboard typing what is typed is still taken for the delegate's. */
export const CLAIM_WINDOW_MS = 10 * 60_000;

/**
 * How long after a release the announced prompt may still be stamped: the
 * harness starts its prompt hook when it takes the prompt, and a release
 * sent right after Enter can run before it.
 */
export const RELEASE_GRACE_MS = 30_000;

export interface DelegationRow {
  id: number;
  agent: string;
  kind: DelegationKind;
  layer: 'client' | 'initiative' | 'repo';
  scope: string;
  client: string;
  set_at: string;
}

export interface NoteRow {
  id: number;
  task_id: string;
  agent: string;
  text: string;
  at: string;
  /** note --until: the items it was posted on are held until then. */
  good_until: string | null;
}

/** Where a delegation applies: a workspace, an initiative, or a repository within one workspace. */
export interface DelegationScope {
  layer: DelegationRow['layer'];
  scope: string;
  client: string;
}

export function scopeLabel(d: { layer: string; scope: string; client: string }): string {
  return d.layer === 'client' ? `workspace ${d.client}` : d.layer === 'initiative' ? `initiative ${d.scope}` : `repository ${d.scope} (workspace ${d.client})`;
}

/**
 * The scope a delegate add or rm names. A repository can hold tasks of more
 * than one workspace; then --workspace says whose, since a delegation never
 * reaches another workspace's work unless it names that workspace.
 */
export function scopeOf(db: DB, f: { workspace?: string; initiative?: string; repo?: string }): DelegationScope {
  const named = [f.initiative !== undefined, f.repo !== undefined].filter(Boolean).length;
  if (named > 1) throw new Error('name one of --workspace, --initiative, or --repo (--workspace may go with --repo)');
  if (f.initiative !== undefined) {
    if (f.workspace !== undefined) throw new Error('--initiative already names its workspace; leave out --workspace');
    const ini = q.initiative(db, f.initiative);
    if (!ini) throw new Error(`no initiative ${f.initiative}`);
    return { layer: 'initiative', scope: ini.id, client: ini.client };
  }
  if (f.repo !== undefined) {
    const repo = f.repo;
    const clients = all<{ client: string }>(db,
      `SELECT DISTINCT i.client FROM initiatives i WHERE i.id IN (SELECT initiative_id FROM repos WHERE path = ? UNION SELECT initiative_id FROM tasks WHERE repo = ?) ORDER BY i.client`,
      repo, repo).map((r) => r.client);
    if (f.workspace !== undefined) {
      if (!q.client(db, f.workspace)) throw new Error(`no workspace ${f.workspace}`);
      return { layer: 'repo', scope: repo, client: f.workspace };
    }
    if (clients.length === 1) return { layer: 'repo', scope: repo, client: clients[0]! };
    if (!clients.length) throw new Error(`no initiative or task uses ${repo}; add --workspace to say whose work there it covers`);
    throw new Error(`${repo} holds work of workspaces ${clients.join(', ')}; add --workspace to name the one this covers`);
  }
  if (f.workspace !== undefined) {
    if (!q.client(db, f.workspace)) throw new Error(`no workspace ${f.workspace}`);
    return { layer: 'client', scope: f.workspace, client: f.workspace };
  }
  throw new Error('name what it covers: --workspace W, --initiative I, or --repo PATH. A delegation never covers every workspace at once');
}

/** What a delegation covers, which must still have its name when it is written. */
const placed = (s: DelegationScope) => ({ client: s.client, initiative: s.layer === 'initiative' ? s.scope : undefined });

export function addDelegation(db: DB, agent: string, kinds: DelegationKind[], s: DelegationScope): string {
  const added = inWorkspace(db, placed(s), () => {
    const at = now();
    const fresh = kinds.filter((k) => run(db, 'INSERT OR IGNORE INTO delegations (agent, kind, layer, scope, client, set_at) VALUES (?, ?, ?, ?, ?, ?)', agent, k, s.layer, s.scope, s.client, at).changes);
    if (fresh.length) logEvent(db, 'delegation', `developer delegated ${fresh.join(', ')} to ${agent} for ${scopeLabel(s)}`);
    return fresh;
  });
  if (!added.length) return `${agent} already holds ${kinds.join(', ')} for ${scopeLabel(s)}`;
  const had = kinds.filter((k) => !added.includes(k));
  return `${agent} now handles ${added.join(', ')} for ${scopeLabel(s)}${had.length ? ` (already held: ${had.join(', ')})` : ''}`;
}

export function removeDelegation(db: DB, agent: string, kinds: DelegationKind[] | null, s: DelegationScope | null): string {
  const rows = inWorkspace(db, s ? placed(s) : {}, () => {
    const found = all<DelegationRow>(db, 'SELECT * FROM delegations WHERE agent = ? ORDER BY id', agent)
      .filter((d) => (!kinds || kinds.includes(d.kind)) && (!s || (d.layer === s.layer && d.scope === s.scope && d.client === s.client)));
    for (const d of found) {
      run(db, 'DELETE FROM delegations WHERE id = ?', d.id);
      logEvent(db, 'delegation', `developer removed ${d.kind} from ${agent} for ${scopeLabel(d)}`);
    }
    return found;
  });
  if (!rows.length) return `${agent} holds no such delegation; nothing changed`;
  return `removed ${rows.map((d) => `${d.kind} for ${scopeLabel(d)}`).join('; ')} from ${agent}`;
}

export function delegations(db: DB, client?: string): DelegationRow[] {
  return all<DelegationRow>(db, 'SELECT * FROM delegations ORDER BY agent, client, layer, scope, id').filter((d) => client === undefined || d.client === client);
}

export function delegationsText(db: DB, client?: string): string {
  const rows = delegations(db, client);
  if (!rows.length) return `No delegations${client ? ` for workspace ${client}` : ''}. Add one with: callboard delegate add <agent> --what <kind>[,<kind>...] --workspace W | --initiative I | --repo PATH`;
  const groups = new Map<string, DelegationRow[]>();
  for (const d of rows) {
    const k = `${d.agent}\t${scopeLabel(d)}`;
    groups.set(k, [...(groups.get(k) ?? []), d]);
  }
  const out = [...groups.values()].map((g) => `${g[0]!.agent}  ${scopeLabel(g[0]!)}: ${g.map((d) => d.kind).join(', ')} (since ${g.map((d) => d.set_at).sort()[0]})`);
  out.push(`A delegated item that has no status update for ${staleAfterMinutes(db)} min is listed as yours again (callboard config set delegate-stale <minutes>), unless it waits on something else, such as a resume or your merge.`);
  return out.join('\n');
}

type TaskScope = Pick<TaskRow, 'id' | 'initiative_id' | 'repo'> & { client: string };

export function taskScope(db: DB, taskId: string): TaskScope | null {
  return one<TaskScope>(db, 'SELECT t.id, t.initiative_id, t.repo, i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', taskId) ?? null;
}

export function covers(d: DelegationRow, t: TaskScope): boolean {
  if (d.client !== t.client) return false;
  return d.layer === 'client' || (d.layer === 'initiative' && d.scope === t.initiative_id) || (d.layer === 'repo' && d.scope === t.repo);
}

/** The delegations of a kind that cover a task, oldest first; narrowed to one agent when given. */
export function coveringTask(db: DB, kind: DelegationKind, taskId: string, agent?: string): DelegationRow[] {
  const t = taskScope(db, taskId);
  if (!t) return [];
  return all<DelegationRow>(db, 'SELECT * FROM delegations WHERE kind = ? ORDER BY set_at, id', kind)
    .filter((d) => covers(d, t) && (agent === undefined || d.agent === agent));
}

/** The task a message goes to, or null once its planned target is gone. */
const targetTask = (db: DB, m: MessageRow): string | null => q.participant(db, m.to_participant)?.task_id ?? null;

/**
 * The delegations a message may be decided under, oldest first: each covers
 * both its tasks by itself, since two that cover one task each do not say the
 * two may talk; and none is its sender's, by the agent name delegations go by.
 */
function coveringMessage(db: DB, m: MessageRow): DelegationRow[] {
  const to = targetTask(db, m);
  if (to === null) return [];
  const from = q.participant(db, m.from_participant)?.agent_name;
  const there = new Set(coveringTask(db, 'messages', to).map((d) => d.id));
  return coveringTask(db, 'messages', m.task_id).filter((d) => there.has(d.id) && d.agent !== from);
}

/** Why a delegate may not deliver or decline a message, or null. */
export function messageRefusal(db: DB, m: MessageRow, agent: string): string | null {
  if (coveringMessage(db, m).some((d) => d.agent === agent)) return null;
  if (q.participant(db, m.from_participant)?.agent_name === agent) return `${agent} sent X${m.id}, and nobody delivers or declines a message of its own`;
  return `no one delegation of ${agent}'s covers both ${m.task_id} and ${targetTask(db, m) ?? m.to_participant}, X${m.id}'s two tasks`;
}

/** Every agent with any delegation covering a task, and its kinds. */
export function delegatesOf(db: DB, taskId: string): { agent: string; kinds: DelegationKind[] }[] {
  const t = taskScope(db, taskId);
  if (!t) return [];
  const out = new Map<string, DelegationKind[]>();
  for (const d of all<DelegationRow>(db, 'SELECT * FROM delegations ORDER BY set_at, id')) {
    if (covers(d, t)) out.set(d.agent, [...new Set([...(out.get(d.agent) ?? []), d.kind])]);
  }
  return [...out].map(([agent, kinds]) => ({ agent, kinds }));
}

// ---------------------------------------------------------------- notes and claims

export function addNote(db: DB, taskId: string, agent: string, text: string, until: string | null = null): void {
  run(db, 'INSERT INTO delegate_notes (task_id, agent, text, at, good_until) VALUES (?, ?, ?, ?, ?)', taskId, agent, text, now(), until);
}

export const UNTIL_USAGE = '--until takes a time ahead: how long from now (90m, 4h, 2d) or a date and time (2026-12-07T09:00)';

/**
 * A status's horizon as the delegate writes it (note --until): how long
 * from now (90m, 4h, 2d, 1w), or a date and time, which must be ahead. A
 * bare date is the start of that day, local time. Null when it is neither.
 */
export function parseUntil(s: string, nowAt: number): string | null {
  const rel = /^(\d+(?:\.\d+)?)(m|h|d|w)$/.exec(s);
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const ms = rel ? nowAt + Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[rel[2] as 'm' | 'h' | 'd' | 'w']
    : day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime()
    : /^\d{4}-\d{2}-\d{2}T/.test(s) ? Date.parse(s) : NaN;
  return Number.isFinite(ms) && ms > nowAt ? new Date(ms).toISOString() : null;
}

export function latestNote(db: DB, taskId: string, agent?: string): NoteRow | null {
  return agent === undefined
    ? one<NoteRow>(db, 'SELECT * FROM delegate_notes WHERE task_id = ? ORDER BY id DESC LIMIT 1', taskId) ?? null
    : one<NoteRow>(db, 'SELECT * FROM delegate_notes WHERE task_id = ? AND agent = ? ORDER BY id DESC LIMIT 1', taskId, agent) ?? null;
}

export function notesOf(db: DB, taskId: string): NoteRow[] {
  return all<NoteRow>(db, 'SELECT * FROM delegate_notes WHERE task_id = ? ORDER BY id', taskId);
}

/** A delegate is about to type into a session: the hold that typing causes is the delegate's. */
export function claimTyping(db: DB, p: ParticipantRow, agent: string, at = now()): void {
  run(db, 'INSERT INTO typing_claims (participant_id, agent, at) VALUES (?, ?, ?)', p.id, agent, at);
  logEvent(db, 'typing-claim', `${agent} is about to type into ${p.agent_name} (${p.id}) under delegation (own-holds)`, { task: p.task_id, participant: p.id });
}

interface ClaimRow {
  id: number;
  agent: string;
  at: string;
  released_at: string | null;
}

/**
 * Whether Callboard has recorded a prompt typed into a participant's
 * session, or a delegate's callboard say, from one time up to, not
 * including, another. Another thread of the launch (a subagent's, Codex's
 * title generation) is not the session; until the launch is confirmed, a
 * thread not known to be a subagent's counts, as it does for the hold.
 */
function heardBetween(db: DB, participantId: string, from: string, to: string): boolean {
  return all<{ at: string; event: string; payload: string }>(db,
    `SELECT e.at, e.event, e.payload FROM hook_events e LEFT JOIN launches l ON l.id = e.launch_id WHERE e.participant_id = ? AND e.at >= ?
       AND (e.event = 'said' OR (json_extract(e.payload, '$.typed') = 1 AND COALESCE(json_extract(e.payload, '$.source'), '') <> 'subagent'
         AND (e.session_id IS NULL OR l.harness_session IS NULL OR e.session_id = l.harness_session)))`, participantId, from)
    .some((e) => ((JSON.parse(e.payload) as { typed_times?: string[] }).typed_times ?? [e.at]).some((x) => x >= from && x < to));
}

/**
 * Whose a prompt typed into a session at `at` is, by the delegates'
 * announcements: the delegate whose callboard typing came last, at most
 * CLAIM_WINDOW_MS before. Null makes it the developer's. `released`: the
 * session was released after it, so it never holds.
 *
 * A release ends the announcement. A prompt after it is the developer's when
 * the announced one has been seen. When it has not, its report may still be
 * on the way: within RELEASE_GRACE_MS the prompt is taken for it, and later
 * it holds, as the delegate's, since the developer may have typed it.
 */
export function claimOf(db: DB, p: ParticipantRow, at: string): { agent: string; released: boolean } | null {
  const claim = one<ClaimRow>(db, 'SELECT * FROM typing_claims WHERE participant_id = ? AND at <= ? ORDER BY at DESC, id DESC LIMIT 1', p.id, at);
  if (!claim || Date.parse(at) - Date.parse(claim.at) > CLAIM_WINDOW_MS) return null;
  if (claim.released_at && at <= claim.released_at) return { agent: claim.agent, released: true };
  const ended = claim.released_at ?? (p.released_at && claim.at < p.released_at ? p.released_at : null);
  if (ended && heardBetween(db, p.id, claim.at, at)) return null;
  return { agent: claim.agent, released: !!claim.released_at && Date.parse(at) - Date.parse(claim.released_at) <= RELEASE_GRACE_MS };
}

/**
 * Who caused the typed hold in force on a participant, as far as Callboard
 * knows: the delegate whose announcement covers the typing that began it
 * (claimOf). Null when none does, which makes the hold the developer's.
 */
export function holdCausedBy(db: DB, p: ParticipantRow): string | null {
  if (!typedHold(db, p)) return null;
  return claimOf(db, p, p.hold_since ?? p.typed_at!)?.agent ?? null;
}

/** The command that releases a participant, as whoever caused the hold in force on it runs it. */
export function releaseCommand(db: DB, p: ParticipantRow): string {
  const by = holdCausedBy(db, p);
  return `callboard release ${p.id}${by ? ` --as ${by}` : ''}`;
}

/** A delegate's latest announcement on a participant that no release has ended: what it typed may not be recorded yet. */
function openClaim(db: DB, p: ParticipantRow, agent: string): ClaimRow | null {
  const claim = one<ClaimRow>(db, 'SELECT * FROM typing_claims WHERE participant_id = ? AND agent = ? AND released_at IS NULL ORDER BY at DESC, id DESC LIMIT 1', p.id, agent);
  if (!claim) return null;
  return p.released_at && heardBetween(db, p.id, claim.at, p.released_at) ? null : claim;
}

/** Why a delegate may not release a participant, or null: the hold in force is not its own, or nothing it announced waits. */
function releaseRefusal(db: DB, p: ParticipantRow, agent: string): string | null {
  if (!typedHold(db, p)) return openClaim(db, p, agent) ? null : `release: ${p.id} is not held; there is nothing to release`;
  return holdCausedBy(db, p) === agent ? null
    : `release: the hold on ${p.id} is not one ${agent} caused (with callboard say ${p.id} --as ${agent}, or announced with callboard typing before typing), so it stays the developer's to release`;
}

/**
 * A delegate releases a session it typed into: the hold it caused, or, when
 * no pass has recorded one yet, its announcement, so the pass that hears of
 * the typing does not hold. Judged again here, since a pass may have
 * recorded a hold since the command was allowed.
 */
export function releaseOwn(db: DB, id: string, acting: Acting): { was: { at: string } } | { announced: string } | { refuse: string } {
  return tx(db, () => {
    const p = q.participant(db, id)!;
    const refuse = releaseRefusal(db, p, acting.agent);
    if (refuse) return { refuse };
    if (typedHold(db, p)) return { was: releaseHold(db, p, byWhom(acting), acting.agent)! };
    const claim = openClaim(db, p, acting.agent)!;
    endClaims(db, p.id, now(), acting.agent);
    logEvent(db, 'released', `${p.agent_name} released ${byWhom(acting)} before a pass recorded its typing, announced at ${claim.at}: that typing will not hold`, { task: p.task_id, participant: p.id });
    return { announced: claim.at };
  });
}

/** A release ends the announcements on a participant: one delegate's when it released, or every one. */
export function endClaims(db: DB, participantId: string, at: string, agent?: string): void {
  run(db, 'UPDATE typing_claims SET released_at = ? WHERE participant_id = ? AND released_at IS NULL AND agent = COALESCE(?, agent)', at, participantId, agent ?? null);
}

// ---------------------------------------------------------------- attention

/** How an attention item is delegated: to whom, under which kind, and the delegate's latest status. */
export interface Delegated {
  agent: string;
  kind: DelegationKind;
  note: string | null;
  noteAt: string | null;
  /** Minutes since the latest status update, or since the item was delegated. */
  quietMin: number;
  /** What the item waits on, when its next step is no delegate's (AttentionItem.waitsOn): it never goes stale then. */
  waits: string | null;
  /** The latest status's horizon (note --until), when it holds this item: delegate-stale counts from it. */
  until: string | null;
  /** No update for longer than delegate-stale: the item is the developer's again. */
  stale: boolean;
  /** Minutes until the item comes back to the developer as stale; 0 once stale. */
  leftMin: number;
  /** It comes back to the developer soon (nearStaleMinutes). */
  near: boolean;
  /** The Callboard command the delegate would run for it. */
  command: string;
}

/** Within this many minutes of going stale, a delegated item is near: the delegated tab's title shows a sign. */
export function nearStaleMinutes(limit: number): number {
  return Math.min(5, Math.max(1, Math.floor(limit / 3)));
}

/**
 * How a delegate asks the developer: with --as from the developer's shell; a
 * session Callboard launched asks on its own task, and ask --as is refused
 * there. Several sessions of one name each know their own.
 */
function askAs(db: DB, i: AttentionItem, agent: string): string {
  const own = all<{ task_id: string }>(db, `SELECT DISTINCT p.task_id FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives n ON n.id = t.initiative_id
    WHERE p.agent_name = ? AND p.status IN ('launching', 'running') AND t.closed_at IS NULL
      AND n.client = (SELECT n2.client FROM tasks t2 JOIN initiatives n2 ON n2.id = t2.initiative_id WHERE t2.id = ?)`, agent, i.task);
  return own.length === 0 ? `--as ${agent}` : own.length === 1 ? `--task ${own[0]!.task_id}` : '--task <your own task>';
}

/** The Callboard command a delegate runs for an item it holds, as the delegate would type it. */
export function delegateCommand(db: DB, i: AttentionItem, agent: string): string {
  const as = `--as ${agent}`;
  switch (i.kind) {
    case 'converged':
      return `callboard ack ${i.task} ${as}, once the follow-up is done; callboard close ${i.task} ${as} after the PR merges`;
    case 'merged':
      return `callboard close ${i.task} ${as}`;
    case 'ready':
      return `callboard plan ${i.task} ${as}, then callboard start ${i.task} ${as}`;
    case 'typed':
      return `callboard release ${i.key.split(':')[1]} ${as}`;
    case 'stopped':
      return `${i.read}, then answer it: callboard say ${i.participant} ${as} "<answer>"; or, if it waits on purpose, say on what: callboard note ${i.task} "<what it waits for>" --until <time> ${as}; `
        + `a question only the developer can answer: callboard ask ${askAs(db, i, agent)} "<question>"`;
    case 'launch-failed': {
      const l = launchOfItem(db, i);
      return l ? `callboard retry ${l.participant_id} ${as}` : i.action;
    }
    case 'launch-unconfirmed':
    case 'launch-ambiguous': {
      const l = launchOfItem(db, i);
      return l ? `callboard launch abandon L${l.id} ${as}, then callboard retry ${l.participant_id} ${as}` : i.action;
    }
    case 'parked':
      return i.key.startsWith('parking:') ? i.action : `callboard resume ${i.task} ${as}`;
    case 'session-ended':
      return `callboard resume ${i.task} ${as}`;
    case 'message': {
      const m = messageOfItem(db, i);
      if (!m) return i.action;
      const to = targetTask(db, m);
      const decline = `callboard message decline X${m.id} ${as} [--reason "<why>"]`;
      return to && !q.task(db, to)!.closed_at ? `callboard message deliver X${m.id} ${as} [--file <your edited copy>]; or ${decline}` : decline;
    }
    case 'cleanup': {
      if (i.key.startsWith('cleanup:idle:')) return `callboard close ${i.task} ${as}`;
      const f = cleanupFinding(db, i.key.slice('cleanup:'.length));
      return f ? `callboard cleanup temp ${f.subject} ${as}` : i.action;
    }
    default:
      if (i.kind.startsWith('waiting: ')) {
        return i.delegateCloses?.length ? `callboard close ${i.delegateCloses.join(' ')} ${as}`
          : `callboard note ${i.task} "<what you do about it>" ${as}; Callboard starts it once there is room, and starting it sooner is the developer's`;
      }
      return i.action;
  }
}

/** The kind and agent covering one item, or null when it stays the developer's. */
function coverOf(db: DB, i: AttentionItem): DelegationRow | null {
  if (i.kind === 'converged') {
    return coveringTask(db, 'converged', i.task)[0] ?? null;
  }
  // A merged PR's item asks only for closing the task, which is the converged follow-up's last step.
  // While a question is open the close is refused, and only the developer answers it, so the item is theirs.
  if (i.kind === 'merged') return holdingQuestions(db, i.task).length ? null : coveringTask(db, 'converged', i.task)[0] ?? null;
  if (i.kind === 'ready') return coveringTask(db, 'ready', i.task)[0] ?? null;
  if (i.kind === 'parked' || i.kind === 'session-ended') return coveringTask(db, 'park', i.task)[0] ?? null;
  // A launch problem is the delegate's when the delegate asked for that launch; any other stays the developer's.
  if (i.kind.startsWith('launch-')) {
    const l = launchOfItem(db, i);
    const by = l ? requesterOf(l) : null;
    return by?.by === 'delegate' ? coveringTask(db, 'ready', i.task, by.agent)[0] ?? null : null;
  }
  // So is a launch that waits, except where only the developer's own work can free a place.
  if (i.kind.startsWith('waiting: ') && i.kind !== 'waiting: you') {
    const agent = waitDelegate(db, i.task);
    return agent ? coveringTask(db, 'ready', i.task, agent)[0]! : null;
  }
  if (i.kind === 'typed') {
    const p = q.participant(db, i.key.split(':')[1] ?? '');
    const by = p ? holdCausedBy(db, p) : null;
    return by ? coveringTask(db, 'own-holds', i.task, by)[0] ?? null : null;
  }
  if (i.kind === 'stopped') return stoppedCover(db, i);
  if (i.kind === 'message') {
    const m = messageOfItem(db, i);
    return m ? coveringMessage(db, m)[0] ?? null : null;
  }
  if (i.kind === 'cleanup') {
    if (i.key.startsWith('cleanup:idle:')) return coveringTask(db, 'cleanup', i.task)[0] ?? null;
    const f = cleanupFinding(db, i.key.slice('cleanup:'.length));
    if (!f) return null;
    return all<DelegationRow>(db, "SELECT * FROM delegations WHERE kind = 'cleanup' AND layer = 'client' AND client = ? ORDER BY set_at, id", f.client)[0] ?? null;
  }
  return null;
}

/**
 * The delegate a [stopped] session goes to: one that can answer it with
 * callboard say. While a hold is on the session only the delegate that
 * caused it can, so with that one's delegation gone the item is the
 * developer's until the release. With no hold, the one whose message was the
 * session's last goes before the one delegated first.
 */
function stoppedCover(db: DB, i: AttentionItem): DelegationRow | null {
  const p = q.participant(db, i.participant ?? '');
  if (!p) return null;
  if (typedHold(db, p)) {
    const by = holdCausedBy(db, p);
    return by ? coveringTask(db, 'own-holds', i.task, by)[0] ?? null : null;
  }
  const by = coveringTask(db, 'own-holds', i.task);
  const last = one<{ agent: string }>(db, 'SELECT agent FROM says WHERE participant_id = ? ORDER BY id DESC LIMIT 1', p.id)?.agent;
  return by.find((d) => d.agent === last) ?? by[0] ?? null;
}

/** The delegate a waiting task's [waiting: ...] item goes to: the one that asked for all its waiting launches, while its ready delegation covers the task. */
export function waitDelegate(db: DB, task: string): string | null {
  const by = all<{ requested_by: string | null; requested_agent: string | null }>(db,
    'SELECT w.requested_by, w.requested_agent FROM launch_waits w JOIN participants p ON p.id = w.participant_id WHERE p.task_id = ?', task).map(requesterOf);
  const agent = by[0]?.by === 'delegate' ? by[0].agent : null;
  return agent && by.every((b) => b?.by === 'delegate' && b.agent === agent) && coveringTask(db, 'ready', task, agent).length ? agent : null;
}

/** The message a [message] item (message:X<id>) is about. */
function messageOfItem(db: DB, i: AttentionItem): MessageRow | null {
  const id = parseMessageRef(i.key.split(':')[1]);
  return id === null ? null : messageOf(db, id) ?? null;
}

/** The launch a launch-problem item (launch-failed:L<id>, ...) is about. */
function launchOfItem(db: DB, i: AttentionItem): LaunchRow | null {
  const id = /:L(\d+)$/.exec(i.key)?.[1];
  return id ? one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', Number(id)) ?? null : null;
}

/**
 * Whether agent may act on a launch under its ready delegation: the launch
 * is one the agent asked for, of a task the delegation covers. A launch the
 * developer asked for, or one from before Callboard recorded who asked,
 * stays the developer's.
 */
function ownLaunch(l: LaunchRow, agent: string): string | null {
  const by = requesterOf(l);
  if (by?.by === 'delegate' && by.agent === agent) return null;
  return by ? `L${l.id} was started by ${requesterText(by)}, so it stays ${by.by === 'delegate' ? `${by.agent}'s` : "the developer's"}`
    : `Callboard has no record of who started L${l.id}, so it stays the developer's`;
}

/**
 * A sweep finding a cleanup delegation may act on: the temp files of a
 * Callboard session whose workspace is known. Sessions and test directories
 * belong to no workspace, so they stay the developer's.
 */
export function cleanupFinding(db: DB, key: string): { subject: string; client: string } | null {
  const f = one<{ kind: string; subject: string; client: string | null }>(db, 'SELECT kind, subject, client FROM cleanup_findings WHERE key = ?', key);
  return f && f.kind === 'temp' && f.client ? { subject: f.subject, client: f.client } : null;
}

/** Marks each item a delegation covers. Items it does not cover are left as they are. */
export function markDelegated(db: DB, items: AttentionItem[]): void {
  if (!one(db, 'SELECT 1 FROM delegations LIMIT 1')) return;
  const limit = staleAfterMinutes(db);
  for (const i of items) {
    // A question is the developer's own decision, whoever asked it: a pr-body question from the
    // author stays theirs even when a delegation covers the task's converged follow-up.
    if (i.kind === 'decision') continue;
    const d = coverOf(db, i);
    if (!d) continue;
    const note = i.task === '-' ? null : latestNote(db, i.task, d.agent);
    // Taken back: the developer's until the delegate posts a status on the task again.
    const took = takenBack(db, i.key, d.agent);
    if (took && (!note || note.at <= took.at)) {
      i.takenBack = { agent: d.agent, at: took.at };
      continue;
    }
    // Quiet since the latest of the delegate's note, the event that raised the item (or the end of its wait on the developer), and the delegation.
    const since = [note?.at, i.at, i.waitEnded, d.set_at].filter((x): x is string => !!x).sort().at(-1)!;
    const quietMs = nowMs() - Date.parse(since);
    // A note's horizon holds the items it was posted on, not one raised after it: that is news the note did not answer.
    const until = note?.good_until && (!i.at || i.at <= note.at) ? note.good_until : null;
    const waits = i.waitsOn ?? null;
    const leftMs = waits ? limit * 60_000 : limit * 60_000 - (nowMs() - Math.max(Date.parse(since), until ? Date.parse(until) : 0));
    i.delegated = {
      agent: d.agent, kind: d.kind, note: note?.text ?? null, noteAt: note?.at ?? null,
      quietMin: Math.max(0, Math.floor(quietMs / 60_000)), waits, until, stale: leftMs < 0,
      leftMin: Math.max(0, Math.ceil(leftMs / 60_000)), near: !waits && leftMs >= 0 && leftMs <= nearStaleMinutes(limit) * 60_000,
      command: delegateCommand(db, i, d.agent),
    };
  }
}

/** The developer's latest take-back of an item from an agent, if any. */
function takenBack(db: DB, key: string, agent: string): { at: string } | null {
  return one<{ at: string }>(db, 'SELECT at FROM take_backs WHERE item_key = ? AND agent = ? ORDER BY id DESC LIMIT 1', key, agent) ?? null;
}

/** Whether an item is held by a delegate now: delegated and not gone stale. */
export function isHeld(i: AttentionItem): boolean {
  return !!i.delegated && !i.delegated.stale;
}

/**
 * The developer takes back the delegated items a reference names: one item
 * by its key, or every item of a task. Each is the developer's until its
 * delegate posts a status on the task again. Logged as a developer action.
 */
export function takeBack(db: DB, items: AttentionItem[], ref: string): { ok: boolean; lines: string[] } {
  const named = items.filter((i) => i.key === ref || (i.task !== '-' && i.task === ref));
  const held = named.filter(isHeld);
  if (!held.length) {
    if (named.some((i) => i.takenBack)) return { ok: false, lines: [`${ref}: already yours; you took it back, and it stays yours until its delegate posts a status on the task`] };
    if (named.some((i) => i.delegated?.stale)) return { ok: false, lines: [`${ref}: already yours; its delegate has posted no status for ${staleAfterMinutes(db)} min`] };
    return { ok: false, lines: [`${ref}: no delegated item; callboard delegated lists them, each with what to pass here`] };
  }
  const at = now();
  const lines: string[] = [];
  for (const i of held) {
    const agent = i.delegated!.agent;
    run(db, 'INSERT INTO take_backs (item_key, task_id, agent, at) VALUES (?, ?, ?, ?)', i.key, i.task, agent, at);
    logEvent(db, 'take-back', `developer took back [${i.kind}] from ${agent}`, { task: i.task === '-' ? null : i.task });
    const again = i.task === '-' ? '' : `, until ${agent} posts a status on ${i.task} again`;
    lines.push(`[${i.kind}] ${i.task === '-' ? i.text : i.task}: taken back from ${agent}; attention lists it as yours${again}`);
  }
  return { ok: true, lines };
}

/**
 * The one line attention keeps for delegated items: "4 delegated to
 * claude-lead", by delegate. A session of a delegated task that waits on
 * work it started counts for each agent a delegation of its task names.
 */
export function delegatedSummary(items: AttentionItem[], waiting: { delegates: string[] }[] = []): string | null {
  const held = items.filter(isHeld);
  const by = new Map<string, number>();
  for (const i of held) by.set(i.delegated!.agent, (by.get(i.delegated!.agent) ?? 0) + 1);
  for (const agent of waiting.flatMap((w) => w.delegates)) by.set(agent, (by.get(agent) ?? 0) + 1);
  if (!by.size) return null;
  const parts = [...by].sort((a, b) => a[0].localeCompare(b[0])).map(([agent, n], k) => (k ? `${n} to ${agent}` : `${n} delegated to ${agent}`));
  const near = held.filter((i) => i.delegated!.near);
  const soon = near.length ? ` (${near.length} ${near.length === 1 ? 'comes' : 'come'} back to you within ${Math.max(...near.map((i) => i.delegated!.leftMin))} min)` : '';
  return `${parts.join(', ')}${soon}`;
}

/** Whether an item is the developer's: not delegated, or delegated and gone quiet. */
export function isYours(i: AttentionItem): boolean {
  return !isHeld(i);
}

/** The label an item carries: "delegated to claude-lead", with how long it has gone quiet once stale. */
export function delegatedLabel(d: Delegated): string {
  return d.stale ? `delegated to ${d.agent}, no update for ${d.quietMin} min` : `delegated to ${d.agent}`;
}

/** The label of an item the developer holds: delegated and gone quiet, or taken back. Null for any other. */
export function yoursLabel(i: AttentionItem): string | null {
  if (i.delegated) return delegatedLabel(i.delegated);
  if (i.takenBack) return `you took it back from ${i.takenBack.agent}`;
  return null;
}

// ---------------------------------------------------------------- actions

/** A developer action taken by a delegate: who, under which kind, and the tasks it touches. */
export interface Acting {
  agent: string;
  kind: DelegationKind;
  tasks: string[];
  participant?: string;
}

const positionals = (tokens: string[]) => tokens.filter((t) => !t.startsWith('-'));
const hasFlag = (tokens: string[], ...names: string[]) => tokens.some((t) => names.some((n) => t === `--${n}` || t.startsWith(`--${n}=`)));

const COVERED = 'the kinds are converged (ack, close, ci run, merge first), ready (plan, start, and retry and launch abandon of its own launches), own-holds (say, typing, release), cleanup (close, cleanup temp), park (park, resume), tests (tests first), and messages (message deliver, message decline); every delegate may post status with note, and name a task it covers with task name';

/**
 * What a move in the merge line would do that is not the delegate's to do, or
 * null. Asked by the gate, and again under the lock the move is written
 * under (mergeFirst): the line, the delegation, or whom the developer wants
 * first may have changed between. client: the workspace of a launched session.
 */
export function beyondMerge(db: DB, move: Move, agent: string, client?: string): string | null {
  const inLane = (t: string) => client === undefined || taskScope(db, t)?.client === client;
  const mine = (t: string) => inLane(t) && coveringTask(db, 'converged', t, agent).length > 0;
  const named = (ids: string[]) => {
    const seen = ids.filter(inLane);
    return [seen.join(', '), ids.length > seen.length && `${seen.length ? 'and ' : ''}${ids.length - seen.length} of another workspace`].filter(Boolean).join(' ');
  };
  // One out of the line for now has a place in it still, which a delegate takes no more than another's.
  const past = [...move.passed, ...move.out];
  const others = [...move.moved, ...past].filter((t) => !mine(t));
  if (others.length) return `it would move or pass the PR of ${named(others)}, for which ${agent} holds no converged delegation`;
  const yours = past.filter((t) => q.task(db, t)!.merge_place_by === 'developer');
  return yours.length ? `it would pass the PR of ${named(yours)}, which the developer moved to the front` : null;
}

/**
 * Whether a delegation lets agent take the action argv names (without
 * --as), and under which kind. A launched session passes its workspace, and
 * acts only within it.
 */
export function checkDelegated(c: Ctx, argv: string[], agent: string, client?: string): Acting | { refuse: string } {
  const db = c.db;
  const [cmd, ...rest] = argv;
  const words = [cmd, /^[a-z][a-z-]*$/.test(rest[0] ?? '') ? rest[0] : null].filter(Boolean).join(' ');
  const never = neverDelegated(argv);
  if (never) return { refuse: `${words}: ${never} stays the developer's; no delegation covers it, whatever kinds it names` };
  const inLane = (taskId: string) => client === undefined || taskScope(db, taskId)?.client === client;
  const mine = (kind: DelegationKind, taskId: string) => inLane(taskId) && coveringTask(db, kind, taskId, agent).length > 0;
  const none = (what: string) => ({ refuse: `${words}: ${what}. No delegation of ${agent}'s covers it; ${COVERED}` });
  const prediction = (taskId: string) => {
    const t = q.task(db, taskId);
    if (!t || t.closed_at) return null;
    try {
      const snap = taskSnapshot(c, t);
      return { t, p: snap.prediction, snap };
    } catch {
      return null;
    }
  };

  switch (cmd) {
    case 'note': {
      const task = rest[0];
      if (!task || !taskScope(db, task)) return { refuse: `note: no task ${task ?? ''}` };
      if (!inLane(task) || !DELEGATION_KINDS.some((k) => mine(k, task))) return none(`${agent} holds no delegation for ${task}`);
      const k = DELEGATION_KINDS.find((x) => mine(x, task))!;
      return { agent, kind: k, tasks: [task] };
    }
    case 'task': {
      // A name is only shown: a delegate covering the task may set it, as it posts a note.
      if (rest[0] !== 'name') return none(`${words} is not an action a delegation covers; of task, only task name is`);
      const task = positionals(rest.slice(1))[0];
      if (!task || !taskScope(db, task)) return { refuse: `task name: no task ${task ?? ''}` };
      const k = DELEGATION_KINDS.find((x) => mine(x, task));
      if (!k) return none(`${agent} holds no delegation for ${task}`);
      return { agent, kind: k, tasks: [task] };
    }
    case 'say':
    case 'typing':
    case 'release': {
      const p = q.participant(db, rest[0] ?? '');
      if (!p) return { refuse: `${cmd}: no participant ${rest[0] ?? ''}` };
      if (!mine('own-holds', p.task_id)) return none(`${agent} holds no own-holds delegation for ${p.task_id}`);
      if (cmd === 'release') {
        const refuse = releaseRefusal(db, p, agent);
        if (refuse) return { refuse };
      }
      return { agent, kind: 'own-holds', tasks: [p.task_id], participant: p.id };
    }
    case 'ack':
    case 'close': {
      if (hasFlag(rest, 'all', 'workspace', 'client', 'initiative', 'yes')) return { refuse: `${cmd}: a delegate names each task; --all stays the developer's` };
      if (hasFlag(rest, 'abandon', 'reason', 'force')) return { refuse: `${cmd}: --abandon and --force stay the developer's` };
      const tasks = positionals(rest);
      if (!tasks.length) return { refuse: `usage: ${cmd} <task>... --as ${agent}` };
      let kind: DelegationKind = 'converged';
      for (const id of tasks) {
        const s = prediction(id);
        if (!s) return { refuse: `${cmd}: ${id} is not an open task whose thread Callboard can read` };
        const pr = q.pr(db, id);
        const below = pr && pr.state !== 'MERGED' && pr.state !== 'CLOSED' ? stackHold(db, q.task(db, id)!) : null;
        if (below && mine('converged', id)) return { refuse: `${cmd}: ${id} is not done: its PR #${pr!.number} ${below.replace(/^it /, '')}` };
        if (s.p.next === 'converged' && mine('converged', id)) continue;
        // cleanup closes an ended task only while attention lists its sessions as sitting idle.
        if (cmd === 'close' && (s.p.next === 'converged' || s.p.next === 'finished') && mine('cleanup', id)
          && resourceItems(c, client).some((i) => i.key.startsWith(`cleanup:idle:${id}:`))) {
          kind = 'cleanup';
          continue;
        }
        const blocked = mine('converged', id) || mine('cleanup', id) ? blockedByQuestion(db, id, s.snap, 'delegate') : null;
        if (blocked) return { refuse: `${cmd}: ${blocked}` };
        return none(s.p.next === 'converged' || s.p.next === 'finished' ? `${agent} holds no delegation to ${cmd} ${id}` : `${id} has not converged`);
      }
      return { agent, kind, tasks };
    }
    case 'ci': {
      const named = ciRunArgs(rest);
      if (!named) return { refuse: `usage: ${CI_RUN_USAGE} --as ${agent}` };
      const tasks = [named.task, ...(named.after === null ? [] : [named.after])];
      for (const id of tasks) {
        if (!taskScope(db, id)) return { refuse: `ci run: no task ${id}` };
        if (!mine('converged', id)) return none(`${agent} holds no converged delegation for ${id}`);
      }
      return { agent, kind: 'converged', tasks };
    }
    case 'merge': {
      if (rest[0] !== 'first') return none('of merge, only merge first is a delegate\'s; merge alone is a read: run it without --as');
      const [id, ...more] = positionals(rest.slice(1));
      if (!id || more.length) return { refuse: `usage: merge first <task> --as ${agent}` };
      if (!inLane(id) || !taskScope(db, id)) return { refuse: `merge first: no task ${id}` };
      if (!mine('converged', id)) return none(`${agent} holds no converged delegation for ${id}`);
      const plan = planFirst(c, id, client);
      if ('refuse' in plan) return { refuse: `merge first: ${plan.refuse}` };
      const beyond = beyondMerge(db, plan, agent, client);
      if (beyond) return none(beyond);
      return { agent, kind: 'converged', tasks: plan.moved };
    }
    case 'plan':
    case 'start': {
      if (cmd === 'start' && hasFlag(rest, 'force')) return { refuse: 'start --force: starting past the memory gate stays the developer\'s' };
      const id = cmd === 'plan' && rest[0] === 'show' ? rest[1] : rest[0];
      if (!id) return { refuse: `usage: ${cmd} <task> --as ${agent}` };
      const s = prediction(id);
      if (!s) return { refuse: `${cmd}: ${id} is not an open task whose thread Callboard can read` };
      const ini = q.initiative(db, s.t.initiative_id);
      if (!readyItem(db, { ...s.t, ini_name: ini?.name ?? '' }, s.p)) {
        return none(notReadyReason(db, s.t, client) ?? `${id} is not [ready]: it has started, so there is nothing for a delegate to plan or start`);
      }
      if (!mine('ready', id)) return none(`${agent} holds no ready delegation for ${id}`);
      return { agent, kind: 'ready', tasks: [id] };
    }
    case 'retry': {
      if (hasFlag(rest, 'force')) return { refuse: "retry --force: starting past the memory gate stays the developer's" };
      const p = q.participant(db, positionals(rest)[0] ?? '');
      if (!p) return { refuse: `retry: no participant ${positionals(rest)[0] ?? ''}` };
      if (!mine('ready', p.task_id)) return none(`${agent} holds no ready delegation for ${p.task_id}`);
      const l = q.latestLaunch(db, p.id);
      if (!l) return none(`${p.id} has never been launched; a delegate retries only a launch it started`);
      const other = ownLaunch(l, agent);
      if (other) return none(`${p.id}'s ${other} to retry`);
      if (p.status !== 'failed') return { refuse: `retry: ${p.id} is ${p.status}, and its launch L${l.id} is ${l.status}; a delegate retries only a failed launch (callboard launch abandon L${l.id} --as ${agent} gives one up)` };
      return { agent, kind: 'ready', tasks: [p.task_id], participant: p.id };
    }
    case 'park':
    case 'resume': {
      if (cmd === 'resume' && hasFlag(rest, 'force')) return { refuse: "resume --force: starting past the memory gate stays the developer's" };
      if (cmd === 'park' && rest[0] === 'show') return none('park show is a read; run it without --as');
      const id = positionals(rest)[0];
      if (!id || !q.task(db, id)) return { refuse: `usage: ${cmd} <task> --as ${agent}${id ? `; no task ${id}` : ''}` };
      if (!mine('park', id)) return none(`${agent} holds no park delegation for ${id}`);
      return { agent, kind: 'park', tasks: [id] };
    }
    case 'launch': {
      if (rest[0] !== 'abandon') return none('only launch abandon is a delegate\'s');
      const id = /^L?(\d+)$/.exec(rest[1] ?? '')?.[1];
      const l = id ? one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', Number(id)) : undefined;
      if (!l) return { refuse: `launch abandon: no launch ${rest[1] ?? ''}` };
      const p = q.participant(db, l.participant_id)!;
      if (!mine('ready', p.task_id)) return none(`${agent} holds no ready delegation for ${p.task_id}`);
      const other = ownLaunch(l, agent);
      if (other) return none(`${other} to abandon`);
      return { agent, kind: 'ready', tasks: [p.task_id], participant: p.id };
    }
    case 'cleanup': {
      if (rest[0] !== 'temp' || !rest[1]) return none('only the temp files of a Callboard session are a delegate\'s to remove');
      const f = all<{ key: string; subject: string; client: string | null }>(db, "SELECT key, subject, client FROM cleanup_findings WHERE kind = 'temp'")
        .find((x) => x.subject === rest[1] || x.key === `temp:${rest[1]}`);
      const found = f ? cleanupFinding(db, f.key) : null;
      if (!found) return none(`${rest[1]} is not a listed temp directory of a Callboard session`);
      if (client !== undefined && found.client !== client) return none(`${rest[1]} is another workspace's`);
      const d = one(db, "SELECT 1 FROM delegations WHERE agent = ? AND kind = 'cleanup' AND layer = 'client' AND client = ?", agent, found.client);
      if (!d) return none(`${agent} holds no cleanup delegation for workspace ${found.client}`);
      return { agent, kind: 'cleanup', tasks: [] };
    }
    case 'message': {
      const id = parseMessageRef(rest[1]);
      if ((rest[0] !== 'deliver' && rest[0] !== 'decline') || id === null) return { refuse: `usage: message deliver|decline X<n> --as ${agent}` };
      const m = messageOf(db, id);
      // To a launched session, another workspace's message reads as none at all.
      if (!m || !inLane(m.task_id)) return { refuse: `${words}: no message X${id}` };
      const refuse = messageRefusal(db, m, agent);
      if (refuse) return none(refuse);
      return { agent, kind: 'messages', tasks: [m.task_id, targetTask(db, m)!], participant: m.to_participant };
    }
    case 'gc':
      return { refuse: `gc: deleting session logs stays the developer's; a delegate only lists the logs: callboard gc --dry-run --as ${agent}` };
    case 'tests': {
      if (rest[0] !== 'first') return none('of tests, only tests first is a delegate\'s; tests alone is a read: run it without --as');
      const ref = positionals(rest.slice(1))[0];
      if (!ref) return { refuse: `usage: tests first <task>|<pid> --as ${agent}` };
      let task: string | null = ref;
      if (/^\d+$/.test(ref)) {
        const r = waitingRunTask(db, Number(ref));
        if (!r.found) return { refuse: `tests first: no test run with pid ${ref} is waiting; callboard tests lists those that are` };
        if (!r.task) return none(`the run with pid ${ref} belongs to no task (no session of one started it, and it tests no task's worktree), so moving it stays the developer's`);
        task = r.task;
      } else if (!taskScope(db, ref)) return { refuse: `tests first: no task ${ref}` };
      if (!mine('tests', task)) return none(`${agent} holds no tests delegation for ${task}`);
      return { agent, kind: 'tests', tasks: [task] };
    }
    default:
      return none(`${words} is not an action a delegation covers`);
  }
}

/** "by claude-lead under delegation (converged)", or "by the developer". */
export function byWhom(a: Acting | null): string {
  return a ? `by ${a.agent} under delegation (${a.kind})` : 'by the developer';
}

/** Records a delegate's action on each task it touched, for status, the console, and callboard log. */
export function logDelegated(db: DB, a: Acting, what: string, task: string | null, participant?: string | null): void {
  logEvent(db, 'delegated', `${what} ${byWhom(a)}`, { task, participant: participant ?? null });
}

/** The latest action a delegate took on a task, if any. */
export function lastDelegatedAction(db: DB, taskId: string): { at: string; detail: string } | null {
  return one<{ at: string; detail: string }>(db, "SELECT at, detail FROM events WHERE task_id = ? AND kind = 'delegated' ORDER BY id DESC LIMIT 1", taskId) ?? null;
}
