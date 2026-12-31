// What a workspace's rename changes, as pure rules: which columns of the
// database hold its name, an ID made from it, or a path under its folders,
// and how each value reads under the new name. src/rename.ts applies them;
// test/workspace-rename.test.ts fails for a column no list names.

/**
 * How a column holds a workspace's name:
 * - name: the name itself.
 * - scope: the name, in the rows whose layer is client (a preference's or a delegation's).
 * - id: an ID, which may be one of the workspace's standing ones (advisor-<name>, writer-<name>, and what is made from them).
 * - key: a key made of parts joined by colons, one of which may be the name or a standing ID.
 * - path: a path, which may lie in the workspace's advisor or writer folder.
 * - title: a name Callboard made for a standing initiative or task.
 * - unsent: a prompt, which still counts only while it waits to be sent.
 */
export type Form = 'name' | 'scope' | 'id' | 'key' | 'path' | 'title' | 'unsent';

const NAME = { client: 'name' } as const;

export const RENAME_COLUMNS: Record<string, Record<string, Form>> = {
  acks: { task_id: 'id' },
  advisor_checks: { ...NAME, task_id: 'id', advisor: 'id' },
  advisor_consults: { ...NAME, task_id: 'id', advisor: 'id' },
  advisor_memory_log: { ...NAME, task_id: 'id' },
  advisor_notes: { ...NAME },
  advisor_proposals: { ...NAME, proposed_by: 'id', task_id: 'id' },
  advisor_questions: { task_id: 'id', asked_by: 'id', answered_by: 'id' },
  advisor_sessions: { ...NAME, participant: 'id', task_id: 'id', case_dir: 'path' },
  background_cpu: { participant_id: 'id' },
  briefings: { ...NAME, task_id: 'id', advisor: 'id', case_dir: 'path' },
  ci_runs: { task_id: 'id', after_task: 'id' },
  cleanup_findings: { ...NAME },
  clients: { name: 'name' },
  delegate_handoffs: { ...NAME },
  delegate_notes: { task_id: 'id' },
  delegations: { ...NAME, scope: 'scope' },
  derivations: { source_task: 'id', by_participant: 'id', task_id: 'id' },
  digest_cuts: { ...NAME },
  digest_tasks: { task_id: 'id' },
  digests: { ...NAME },
  docs_checked: { task_id: 'id' },
  docs_checks: { task_id: 'id' },
  docs_converged: { task_id: 'id' },
  docs_decisions: { task_id: 'id' },
  docs_reads: { task_id: 'id' },
  draft_prs: { task_id: 'id' },
  events: { task_id: 'id', participant_id: 'id' },
  former_workspaces: { ...NAME },
  github_calls: { task_id: 'id' },
  handoff_notes: { task_id: 'id', participant_id: 'id' },
  handoffs: { task_id: 'id', to_participant: 'id', prompt: 'unsent' },
  hook_events: { participant_id: 'id' },
  ideas: { ...NAME, initiative: 'id', blocker_ref: 'id', proposed_by: 'id' },
  initiatives: { id: 'id', name: 'title', ...NAME },
  launch_waits: { participant_id: 'id' },
  launches: { participant_id: 'id' },
  messages: { task_id: 'id', from_participant: 'id', to_participant: 'id' },
  notified: { key: 'key', task_id: 'id' },
  participants: { id: 'id', task_id: 'id', worktree: 'path' },
  predictions: { task_id: 'id' },
  prefs: { ...NAME, scope: 'scope' },
  private_checks: { task_id: 'id' },
  prs: { task_id: 'id', recorded_by: 'id' },
  publishes: { task_id: 'id' },
  questions: { ...NAME, task_id: 'id', raised_by: 'id' },
  readers: { task_id: 'id' },
  rejected_signals: { ...NAME, spool_name: 'key', task_id: 'id', participant_id: 'id' },
  relays: { task_id: 'id' },
  repo_folders: { ...NAME },
  reports: { task_id: 'id', by_participant: 'id' },
  repos: { initiative_id: 'id' },
  round_change_acks: { task_id: 'id' },
  rounds: { task_id: 'id' },
  says: { participant_id: 'id' },
  schedule_runs: { task_id: 'id' },
  schedules: { initiative_id: 'id' },
  scope: { initiative_id: 'id' },
  session_logs: { task_id: 'id' },
  settings: { key: 'key' },
  skill_uses: { participant_id: 'id' },
  standing: { ...NAME },
  standing_log: { ...NAME },
  standing_uses: { task_id: 'id' },
  submissions: { task_id: 'id', by_participant: 'id' },
  take_backs: { item_key: 'key', task_id: 'id' },
  task_after: { task_id: 'id', after: 'id' },
  tasks: { id: 'id', initiative_id: 'id', repo: 'path', title: 'title', derived_from: 'id' },
  tracked: { task_id: 'id' },
  tracked_worktrees: { participant_id: 'id' },
  typing_claims: { participant_id: 'id' },
  usage_models: { ...NAME },
  verdict_overrides: { task_id: 'id' },
  worknotes: { ...NAME, task_id: 'id' },
  writer_inputs: { ...NAME, task_id: 'id' },
  writer_memory_log: { ...NAME },
  writer_notes: { ...NAME },
  writer_repos: { ...NAME, task_id: 'id' },
};

/** The names a rename may give: the workspace's folders, its standing tasks' IDs, and its tmux sessions are named for it. */
export const NEW_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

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

/** A key under the workspace's new name: the name where that kind of key holds it, and any part that is one of its standing IDs. */
export function renameKey(key: string, from: string, to: string, ids: ReadonlyMap<string, string>): string {
  for (const before of NAMED_KEYS) {
    const old = before + from;
    if (key === old || key.startsWith(`${old}:`)) return before + to + key.slice(old.length);
  }
  return key.split(':').map((part) => ids.get(part) ?? part).join(':');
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
