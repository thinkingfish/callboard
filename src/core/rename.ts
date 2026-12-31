// What a workspace's rename changes, as pure rules: which columns of the
// database hold its name, an ID made from it, or a path under its folders,
// and how each value reads under the new name. src/rename.ts applies them;
// test/workspace-rename.test.ts fails for a column no list names.

/**
 * How a column holds a workspace's name:
 * - name: the name itself.
 * - scope: the name, in the rows whose layer is client (a preference's or a delegation's).
 * - initiative, task, participant: an ID of that table, which may be one of the workspace's standing ones (advisor-<name>, writer-<name>, and what is made from them).
 * - key: a key made of parts joined by colons, one of which may be the name or a standing ID.
 * - path: a path, which may lie in the workspace's advisor or writer folder.
 * - title: a name Callboard made for a standing initiative or task.
 * - unsent: a prompt, which still counts only while it waits to be sent.
 */
export type Form = 'name' | 'scope' | IdKind | 'key' | 'path' | 'title' | 'unsent';

/** The tables whose IDs a standing seat's rows have. Each has IDs of its own: an initiative may be called what another workspace's task is. */
export type IdKind = 'initiative' | 'task' | 'participant';
export const ID_KINDS: readonly IdKind[] = ['initiative', 'task', 'participant'];

const NAME = { client: 'name' } as const;

export const RENAME_COLUMNS: Record<string, Record<string, Form>> = {
  acks: { task_id: 'task' },
  advisor_checks: { ...NAME, task_id: 'task', advisor: 'participant' },
  advisor_consults: { ...NAME, task_id: 'task', advisor: 'participant' },
  advisor_memory_log: { ...NAME, task_id: 'task' },
  advisor_notes: { ...NAME },
  advisor_proposals: { ...NAME, proposed_by: 'participant', task_id: 'task' },
  advisor_questions: { task_id: 'task', asked_by: 'participant', answered_by: 'participant' },
  advisor_sessions: { ...NAME, participant: 'participant', task_id: 'task', case_dir: 'path' },
  background_cpu: { participant_id: 'participant' },
  briefings: { ...NAME, task_id: 'task', advisor: 'participant', case_dir: 'path' },
  ci_runs: { task_id: 'task', after_task: 'task' },
  cleanup_findings: { ...NAME },
  clients: { name: 'name' },
  delegate_handoffs: { ...NAME },
  delegate_notes: { task_id: 'task' },
  delegations: { ...NAME, scope: 'scope' },
  derivations: { source_task: 'task', by_participant: 'participant', task_id: 'task' },
  digest_cuts: { ...NAME },
  digest_tasks: { task_id: 'task' },
  digests: { ...NAME },
  docs_checked: { task_id: 'task' },
  docs_checks: { task_id: 'task' },
  docs_converged: { task_id: 'task' },
  docs_decisions: { task_id: 'task' },
  docs_reads: { task_id: 'task' },
  draft_prs: { task_id: 'task' },
  events: { task_id: 'task', participant_id: 'participant' },
  former_workspaces: { ...NAME },
  github_calls: { task_id: 'task' },
  handoff_notes: { task_id: 'task', participant_id: 'participant' },
  handoffs: { task_id: 'task', to_participant: 'participant', prompt: 'unsent' },
  hook_events: { participant_id: 'participant' },
  ideas: { ...NAME, initiative: 'initiative', blocker_ref: 'task', proposed_by: 'participant' },
  initiatives: { id: 'initiative', name: 'title', ...NAME },
  launch_waits: { participant_id: 'participant' },
  launches: { participant_id: 'participant' },
  messages: { task_id: 'task', from_participant: 'participant', to_participant: 'participant' },
  notified: { key: 'key', task_id: 'task' },
  participants: { id: 'participant', task_id: 'task', worktree: 'path' },
  predictions: { task_id: 'task' },
  prefs: { ...NAME, scope: 'scope' },
  private_checks: { task_id: 'task' },
  prs: { task_id: 'task', recorded_by: 'participant' },
  publishes: { task_id: 'task' },
  questions: { ...NAME, task_id: 'task', raised_by: 'participant' },
  readers: { task_id: 'task' },
  rejected_signals: { ...NAME, spool_name: 'key', task_id: 'task', participant_id: 'participant' },
  relays: { task_id: 'task' },
  repo_folders: { ...NAME },
  reports: { task_id: 'task', by_participant: 'participant' },
  repos: { initiative_id: 'initiative' },
  round_change_acks: { task_id: 'task' },
  rounds: { task_id: 'task' },
  says: { participant_id: 'participant' },
  schedule_runs: { task_id: 'task' },
  schedules: { initiative_id: 'initiative' },
  scope: { initiative_id: 'initiative' },
  session_logs: { task_id: 'task' },
  settings: { key: 'key' },
  skill_uses: { participant_id: 'participant' },
  standing: { ...NAME },
  standing_log: { ...NAME },
  standing_uses: { task_id: 'task' },
  submissions: { task_id: 'task', by_participant: 'participant' },
  take_backs: { item_key: 'key', task_id: 'task' },
  task_after: { task_id: 'task', after: 'task' },
  tasks: { id: 'task', initiative_id: 'initiative', repo: 'path', title: 'title', derived_from: 'task' },
  tracked: { task_id: 'task' },
  tracked_worktrees: { participant_id: 'participant' },
  typing_claims: { participant_id: 'participant' },
  usage_models: { ...NAME },
  verdict_overrides: { task_id: 'task' },
  worknotes: { ...NAME, task_id: 'task' },
  writer_inputs: { ...NAME, task_id: 'task' },
  writer_memory_log: { ...NAME },
  writer_notes: { ...NAME },
  writer_repos: { ...NAME, task_id: 'task' },
};

/** The names a rename may give: the workspace's folders, its standing tasks' IDs, and its tmux sessions are named for it. */
export const NEW_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** The longest such name. A folder's name may have 255 bytes, and a session's scratch folder is named by its tmux session, which adds the home's tag, the seat, and the launch. */
export const NEW_NAME_MAX = 64;

/**
 * A standing ID of workspace `from` under its new name. The caller passes
 * only IDs its own initiatives hold: advisor-acme-memory is acme's
 * memory-maker or acme-memory's first advisor, and the ID does not say which.
 */
export function standingId(id: string, from: string, to: string): string {
  for (const seat of ['advisor-', 'writer-']) {
    const old = seat + from;
    if (id === old || (id.startsWith(old) && '-.'.includes(id[old.length]!))) return seat + to + id.slice(old.length);
  }
  return id;
}

/** The standing IDs a rename changes, in an order that never gives a row an ID another still has (acme's advisor becomes advisor-acme-memory only once its memory-maker has moved on). */
export function standingIds(ids: readonly string[], from: string, to: string): [string, string][] {
  const left = new Map([...new Set(ids)].map((id) => [id, standingId(id, from, to)] as const).filter(([a, b]) => a !== b));
  const out: [string, string][] = [];
  while (left.size) {
    const next = [...left].find(([, b]) => !left.has(b));
    if (!next) throw new Error(`the standing IDs of ${from} cannot be renamed one at a time`);
    out.push(next);
    left.delete(next[0]);
  }
  return out;
}

/** The keys that hold a workspace's name at a fixed place, by what stands before it; what follows is the end or a colon. */
const NAMED_KEYS = ['advisor-full:', 'writer-repo:', 'memory_maker_problem:', 'policy:repo:', 'policy:client::'];

/** The one kind of key that names an initiative; the IDs in any other are a task's or a participant's. */
const INITIATIVE_KEY = 'policy:initiative:';

/** The new ID of each of the workspace's standing rows, by table. */
export type RenamedIds = Record<IdKind, ReadonlyMap<string, string>>;

/** A key under the workspace's new name: the name where that kind of key holds it, and any part that is one of its standing IDs. */
export function renameKey(key: string, from: string, to: string, ids: RenamedIds): string {
  for (const before of NAMED_KEYS) {
    const old = before + from;
    if (key === old || key.startsWith(`${old}:`)) return before + to + key.slice(old.length);
  }
  const at = (part: string) => (key.startsWith(INITIATIVE_KEY) ? ids.initiative.get(part) : ids.task.get(part) ?? ids.participant.get(part)) ?? part;
  return key.split(':').map(at).join(':');
}

/** A path under a folder that moves, at its new place; any other as it is. */
export function movedPath(path: string, moves: readonly { from: string; to: string }[]): string {
  for (const m of moves) if (path === m.from || path.startsWith(`${m.from}/`)) return m.to + path.slice(m.from.length);
  return path;
}

const quoted = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A prompt not sent yet, with the standing IDs and the moved folders it names as they are now. Other text that has the name is left alone. */
export function renamePrompt(text: string, ids: ReadonlyMap<string, string>, moves: readonly { from: string; to: string }[]): string {
  let out = text;
  for (const m of moves) out = out.replace(new RegExp(`${quoted(m.from)}(?![\\w-]|\\.\\w)`, 'g'), () => m.to);
  if (!ids.size) return out;
  // The longest first: a participant's ID begins with its task's.
  const any = [...ids.keys()].sort((a, b) => b.length - a.length).map(quoted).join('|');
  return out.replace(new RegExp(`(?<![\\w./-])(?:${any})(?![\\w-]|\\.\\w)`, 'g'), (id) => ids.get(id)!);
}

/** What Callboard called a standing initiative or task, under the new name; the developer's own title as it is. */
export function renameTitle(title: string, from: string, to: string): string {
  if (!title.endsWith(from)) return title;
  const before = title.slice(0, title.length - from.length);
  return /^((Advisor|Writer) for |(Advisor( \d+)?|Memory-maker|Writer) for workspace )$/.test(before) ? before + to : title;
}
