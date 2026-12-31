// What a workspace's rename changes, as pure rules: which columns of the
// database hold its name, an ID made from it, or a path under its folders,
// and how each value reads under the new name. src/rename.ts applies them;
// test/workspace-rename.test.ts fails for a column no list names.

/**
 * How a column holds a workspace's name:
 * - name: the name itself.
 * - scope: the name in a row whose layer is client, and an initiative's ID in one whose layer is initiative (a preference's or a delegation's).
 * - initiative, task, participant: an ID of that table, which may be one of the workspace's standing ones (advisor-<name>, writer-<name>, and what is made from them).
 * - key: a key made of parts joined by colons, whose kind says which part is the name or an ID.
 * - path: a path, which may lie in the workspace's advisor or writer folder.
 * - title: a name Callboard made for a standing initiative or task.
 * - unsent: a prompt, which still counts only while it waits to be sent, and then only in the lines Callboard wrote.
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
  advisor_points: { task_id: 'task', answered_by: 'participant' },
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
  overview_readings: { participant: 'participant' },
  overview_tasks: { task_id: 'task' },
  overview_versions: { written_by: 'participant' },
  overviews: { ...NAME, advisor: 'participant', case_task: 'task' },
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
  stack_moves: { task_id: 'task', on_task: 'task' },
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

/** The new ID of each of the workspace's standing rows, by table. */
export type RenamedIds = Record<IdKind, ReadonlyMap<string, string>>;

const TASK_FIRST = ['behavior-change', 'ci', 'cleanup:idle', 'converged', 'docs-scope', 'finished', 'merged', 'no-go', 'parked', 'parked-ending', 'parking', 'pr-body-edited', 'pr-closed', 'pr-review', 'pr-watch',
  'private-check-owed', 'private-name', 'publish', 'ready', 'relay', 'schedule-merge', 'session-ended', 'skills', 'stack', 'waiting-limit', 'waiting-you'];
const PARTICIPANT_FIRST = ['close-left', 'lane', 'lane-own', 'permission', 'profile', 'refusals_dismissed:lane', 'refusals_dismissed:lane-own', 'stopped', 'typed'];

/**
 * The keys that hold an ID, by what stands before it: whose ID each part
 * after that is. What follows those listed (a reason, a time, a
 * repository) is never an ID, whatever it reads like, and nor is any part
 * of a key whose kind is not here. test/workspace-rename.test.ts fails for an
 * attention item's key that is missing.
 */
const KEY_FIELDS: ReadonlyMap<string, readonly IdKind[]> = new Map<string, readonly IdKind[]>([
  ...TASK_FIRST.map((k) => [k, ['task']] as const),
  ...PARTICIPANT_FIRST.map((k) => [k, ['participant']] as const),
  ['idle', ['task', 'participant']],
  ['waiting', ['task', 'participant']],
]);

/** Those that end with the ID: nothing may follow it. */
const WHOLE = new Set(['lane', 'lane-own', 'private-check-owed', 'ready', 'refusals_dismissed:lane', 'refusals_dismissed:lane-own']);

/** What a key is read against. A workspace's old name, and so an ID made from it, may hold colons, so where one ends is known only from those there are. */
export interface KeyNames {
  from: string;
  to: string;
  ids: RenamedIds;
  /** Every workspace's name. */
  names: readonly string[];
  /** Every ID of each table, of all workspaces. */
  known: Record<IdKind, ReadonlySet<string>>;
}

/** Thrown for a key that reads as the workspace's and as another's too. */
export class AmbiguousKey extends Error {}

/** How a repository starts in a key: a path, or an address (addressOf in repository.ts). */
const REPOSITORY = /^(?:\/|(?:[^@/:\s]+@)?[a-z0-9][\w.-]*(?::\d+)?\/)/i;

/** A policy item's key: its layer, what it is set on, then the preference and since when. */
const POLICY = /^policy:(client|initiative|repo):(.*)(:[a-z][\w.-]*:\d{4}.*)$/;

/** Each way `rest` starts with one of `ids` and ends there or goes on after a colon. */
function starts(rest: string, ids: ReadonlySet<string>): string[] {
  const out = ids.has(rest) ? [rest] : [];
  for (let i = rest.indexOf(':'); i >= 0; i = rest.indexOf(':', i + 1)) if (ids.has(rest.slice(0, i))) out.push(rest.slice(0, i));
  return out;
}

/**
 * A key under the workspace's new name: the name, and any of its standing
 * IDs, where that kind of key holds one. `task` is the task the key's row
 * names, which settles which of two tasks the key does. Throws AmbiguousKey
 * when the key may be the workspace's or another's.
 */
export function renameKey(key: string, n: KeyNames, task: string | null = null): string {
  for (const before of ['advisor-full:', 'advisor-waiting:memory:', 'advisor-waiting:down:', 'memory_maker_problem:', 'advisor_down:']) if (key === before + n.from) return before + n.to;

  // A name, then a repository: the names after which one follows.
  const named = (before: string, rest: string, after: string): string => {
    const may = n.names.filter((w) => rest.startsWith(`${w}:`) && REPOSITORY.test(rest.slice(w.length + 1)));
    if (!may.includes(n.from)) return key;
    if (may.length > 1) throw new AmbiguousKey(`${key} may be of workspace ${may.join(' or ')}`);
    return before + n.to + rest.slice(n.from.length) + after;
  };
  if (key.startsWith('writer-repo:')) return named('writer-repo:', key.slice('writer-repo:'.length), '');
  const policy = POLICY.exec(key);
  if (policy) {
    const [, layer, on, after] = policy as unknown as [string, string, string, string];
    if (layer === 'repo') return named('policy:repo:', on, after);
    const next = layer === 'client' ? (on === `:${n.from}` ? n.to : undefined) : n.ids.initiative.get(on.slice(1));
    return next === undefined ? key : `policy:${layer}::${next}${after}`;
  }

  const kind = [...KEY_FIELDS.keys()].filter((k) => key.startsWith(`${k}:`)).sort((a, b) => b.length - a.length)[0] ?? /^hold-[^:]+(?=:)/.exec(key)?.[0];
  if (!kind) return key;
  const read = (rest: string, fields: readonly IdKind[]): string[] => {
    const field = fields[0];
    if (!field) return [rest];
    let may = WHOLE.has(kind) ? (n.known[field].has(rest) ? [rest] : []) : starts(rest, n.known[field]);
    if (field === 'task' && task !== null && may.includes(task)) may = [task];
    if (!may.length) return [rest];
    return may.flatMap((id) => {
      const now = n.ids[field].get(id) ?? id;
      return id === rest ? [now] : read(rest.slice(id.length + 1), fields.slice(1)).map((r) => `${now}:${r}`);
    });
  };
  const ways = [...new Set(read(key.slice(kind.length + 1), KEY_FIELDS.get(kind) ?? ['task']))];
  if (ways.length > 1) throw new AmbiguousKey(`${key} may be of more than one task or session`);
  return `${kind}:${ways[0]}`;
}

/** A path under a folder that moves, at its new place; any other as it is. */
export function movedPath(path: string, moves: readonly { from: string; to: string }[]): string {
  for (const m of moves) if (path === m.from || path.startsWith(`${m.from}/`)) return m.to + path.slice(m.from.length);
  return path;
}

/**
 * The lines of a prompt not sent yet that Callboard wrote and that hold an ID
 * which may be a standing one, by the handoff's kind: which line (counted from
 * the end when negative), whose ID, and the words before and after it. The ID
 * is found whole between them, as one may hold spaces; `end` when they end
 * the line, so that a longer ID is not taken for it.
 */
const PROMPT_LINES: Record<string, readonly { line: number; id: IdKind; before: string; after: string; end?: true }[]> = {
  message: [
    { line: 1, id: 'task', before: ' on task ', after: ', relayed by ' },
    { line: -1, id: 'participant', before: ' --to ', after: ' "<text>"', end: true },
  ],
  answer: [{ line: 1, id: 'task', before: ' on task ', after: '.', end: true }],
};

/**
 * A prompt not sent yet, with the standing IDs as they are now in the lines
 * Callboard wrote. Every other line is as it was: it may be someone's own
 * words, which nobody may change, whatever they name. The prompts that name a
 * folder that moves are not changed but written anew (requeueUnsent in
 * src/advisor.ts).
 */
export function renamePrompt(kind: string, text: string, ids: RenamedIds): string {
  const lines = text.split('\n');
  for (const { line, id, before, after, end } of PROMPT_LINES[kind] ?? []) {
    const n = line < 0 ? lines.length + line : line;
    const was = lines[n];
    if (was === undefined) continue;
    for (const [a, b] of ids[id]) {
      const at = was.lastIndexOf(before + a + after);
      if (at < 0 || (end && at + before.length + a.length + after.length !== was.length)) continue;
      lines[n] = was.slice(0, at) + before + b + was.slice(at + before.length + a.length);
      break;
    }
  }
  return lines.join('\n');
}

/** What Callboard called a standing initiative or task, under the new name; the developer's own title as it is. */
export function renameTitle(title: string, from: string, to: string): string {
  if (!title.endsWith(from)) return title;
  const before = title.slice(0, title.length - from.length);
  return /^((Advisor|Writer) for |(Advisor( \d+)?|Memory-maker|Writer) for workspace )$/.test(before) ? before + to : title;
}
