// Derived tasks. When work has to continue in another repo or branch, the
// author hands it off to a new task with its own sessions instead of moving
// its session: each session keeps the worktree and permissions it started
// with. The handoff note and the named inputs are copied at request time and
// are all the new author receives.
//
// Callboard starts a derived task itself only when the target repo is in the
// initiative's scope and delivery is on. Anything else waits for the
// developer, who can approve it and widen the scope in one step.
import { claimBranch, directoryTask, nextTaskId, sharesDirectories } from './tasks.ts';
import { conflictWith, workspaceOfTask } from './rejected.ts';
import { isWorkspaceRepo, otherWorkspacesRepo } from './lanes.ts';
import { execFileSync } from './spawn.ts';
import { type DB, getSetting, logEvent, now, tx } from './db.ts';
import { type DerivationRow, type ParticipantRow, type Requester, type TaskRow, all, one, q, run } from './store.ts';
import { planTask, repoRoot, startTask } from './launch.ts';
import { derivedBrief } from './core/prompts.ts';
import type { TmuxAdapter } from './adapters/tmux.ts';

/** Upper bound for the handoff note plus inputs, in bytes. */
export const HANDOFF_LIMIT = 64 * 1024;

export interface DerivedInput {
  path: string;
  text: string;
}

interface Ctx {
  db: DB;
  adapter: TmuxAdapter;
  out: (line: string) => void;
}

/** host/owner/name for a git remote URL, or null when it is not one. */
export function normalizeRemote(url: string): string | null {
  const u = url.trim().replace(/\/+$/, '').replace(/\.git$/, '');
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(.+)$/.exec(u);
  if (scp) return `${scp[1]}/${scp[2]}`.toLowerCase();
  const url_ = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([\w.-]+)(?::\d+)?\/(.+)$/.exec(u);
  if (url_) return `${url_[1]}/${url_[2]}`.toLowerCase();
  return null;
}

/** Accepts "github.com/owner", "github.com/owner/repo", or a remote URL. */
export function normalizePattern(p: string): string | null {
  const fromUrl = normalizeRemote(p);
  if (fromUrl) return fromUrl;
  const plain = p.trim().replace(/\/+$/, '').replace(/\.git$/, '').toLowerCase();
  return /^[\w-]+(\.[\w-]+)+(\/[\w.-]+){1,2}$/.test(plain) ? plain : null;
}

export function remoteOf(repo: string): string | null {
  try {
    const url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    return normalizeRemote(url);
  } catch {
    return null;
  }
}

export function ownerOf(remote: string): string {
  return remote.split('/').slice(0, 2).join('/');
}

export function scopeOf(db: DB, initiative: string): string[] {
  return all<{ pattern: string }>(db, 'SELECT pattern FROM scope WHERE initiative_id = ? ORDER BY pattern', initiative).map((r) => r.pattern);
}

export function addScope(db: DB, initiative: string, pattern: string): void {
  run(db, 'INSERT OR IGNORE INTO scope (initiative_id, pattern) VALUES (?, ?)', initiative, pattern);
  logEvent(db, 'scope', `${pattern} added to the scope of ${initiative}`);
}

/** The rule that puts a repo in scope, or null when none does. */
export function scopeMatch(db: DB, initiative: string, repo: string, remote: string | null): string | null {
  if (one(db, 'SELECT 1 FROM repos WHERE initiative_id = ? AND path = ?', initiative, repo)) return `${repo} is one of the initiative's repos`;
  if (!remote) return null;
  for (const p of scopeOf(db, initiative)) {
    if (remote === p || remote.startsWith(`${p}/`)) return `${remote} matches ${p}`;
  }
  return null;
}

function resolves(repo: string, ref: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

/**
 * Validates an author's handoff request and records it. Starts the derived
 * task when the repo is in scope, delivery is on, and the source task is under
 * its limit; otherwise leaves it proposed for the developer.
 */
export function proposeDerivation(c: Ctx, source: TaskRow, by: ParticipantRow | null, d: Record<string, unknown>, from: { lane?: string } = {}): DerivationRow {
  if (!by || by.task_id !== source.id || by.role !== 'author') {
    throw new Error(`derive for ${source.id} must come from that task's author${by ? `, not ${by.id}` : ' (pass --as <name>)'}`);
  }
  const note = String(d['note'] ?? '');
  if (!note.trim()) throw new Error('derive has no handoff note');
  const inputs = (d['inputs'] as DerivedInput[] | undefined) ?? [];
  const size = Buffer.byteLength(note) + inputs.reduce((n, i) => n + Buffer.byteLength(i.text), 0);
  if (size > HANDOFF_LIMIT) throw new Error(`handoff note and inputs are ${size} bytes; the limit is ${HANDOFF_LIMIT}`);

  let repo: string;
  try {
    repo = repoRoot(String(d['repo'] ?? ''));
  } catch {
    throw new Error(`derive target ${d['repo']} is not a git repository`);
  }
  const branch = String(d['branch'] ?? '');
  try {
    execFileSync('git', ['check-ref-format', '--branch', branch], { cwd: repo, stdio: 'ignore' });
  } catch {
    throw new Error(`"${branch}" is not a valid branch name`);
  }
  const base = String(d['base'] || 'main');
  if (!resolves(repo, branch) && !resolves(repo, base)) throw new Error(`neither ${branch} nor base ${base} exists in ${repo}`);
  const existing = one<TaskRow>(c.db, 'SELECT * FROM tasks WHERE repo = ? AND branch = ?', repo, branch);
  if (existing) throw conflictWith(c.db, workspaceOfTask(c.db, source.id), existing.id, `${branch} in ${repo} is already task ${existing.id}`);
  const shares = directoryTask(c.db, repo, branch);
  if (shares) throw conflictWith(c.db, workspaceOfTask(c.db, source.id), shares.id, sharesDirectories(branch, shares));

  const remote = remoteOf(repo);
  const ini = q.initiative(c.db, source.initiative_id)!;
  const match = scopeMatch(c.db, ini.id, repo, remote);
  const limit = Number(getSetting(c.db, 'derive_limit', '2'));
  const started = one<{ n: number }>(c.db, "SELECT COUNT(*) AS n FROM derivations WHERE source_task = ? AND status = 'started'", source.id)!.n;
  // From a lane, a repository that is not yet the workspace's would be bound into its lane once the task starts.
  const other = from.lane ? otherWorkspacesRepo(c.db, from.lane, repo) : null;
  const reason = other
    ? `this derive came from workspace ${from.lane}'s lane, and ${other}: starting it would bind that repository into the lane`
    : from.lane && !isWorkspaceRepo(c.db, from.lane, repo)
    ? `this derive came from workspace ${from.lane}'s lane, and ${repo} is not one of workspace ${from.lane}'s repositories: starting it would bind ${repo} into the lane`
    : !match
    ? `${remote ?? repo} is outside the scope of ${ini.id}`
    : !ini.delivery
      ? `${ini.id} is in shadow mode; Callboard starts derived tasks only when delivery is on`
      : started >= limit
        ? `${source.id} has already started ${started} derived task(s) (limit ${limit})`
        : null;

  const id = run(c.db,
    `INSERT INTO derivations (at, source_task, by_participant, repo, remote, branch, base, title, note, inputs_json, status, reason)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?)`,
    now(), source.id, by.id, repo, remote, branch, base, String(d['title'] ?? ''), note, JSON.stringify(inputs), reason).lastId;
  logEvent(c.db, 'derive-requested', `D${id}: ${by.agent_name} hands off to ${branch} in ${remote ?? repo}${match ? ` (${match})` : ''}`, { task: source.id, participant: by.id });
  if (reason) {
    logEvent(c.db, 'derive-held', `D${id} waits for the developer: ${reason}`, { task: source.id });
    return one<DerivationRow>(c.db, 'SELECT * FROM derivations WHERE id = ?', id)!;
  }
  return startDerivation(c, id, { by: 'callboard' });
}

/**
 * Creates the derived task, plans it from the derive template, and starts
 * it, as asked by the developer (an approval) or by Callboard (in scope).
 */
export function startDerivation(c: Ctx, id: number, requester: Requester): DerivationRow {
  const dv = one<DerivationRow>(c.db, 'SELECT * FROM derivations WHERE id = ?', id);
  if (!dv) throw new Error(`no derivation D${id}`);
  if (dv.status !== 'proposed') throw new Error(`D${id} is already ${dv.status}`);
  const source = q.task(c.db, dv.source_task)!;
  const by = dv.by_participant ? q.participant(c.db, dv.by_participant) : undefined;
  const brief = derivedBrief(
    { taskId: source.id, repo: source.repo, branch: source.branch, by: by?.agent_name ?? 'its author' },
    dv.note,
    JSON.parse(dv.inputs_json) as DerivedInput[],
  );
  const taskId = tx(c.db, () => {
    // Looked at again where nothing else can write: another task may have been added since the request.
    claimBranch(c.db, dv.repo, dv.branch);
    const t = nextTaskId(c.db, source.initiative_id);
    run(c.db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, origin, brief, derived_from, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      t, source.initiative_id, dv.repo, dv.branch, dv.base, dv.title, `derived from ${source.id} (D${id})`, brief, source.id, now());
    run(c.db, 'INSERT OR IGNORE INTO repos (initiative_id, path) VALUES (?, ?)', source.initiative_id, dv.repo);
    run(c.db, "UPDATE derivations SET status = 'started', task_id = ?, resolved_at = ? WHERE id = ?", t, now(), id);
    return t;
  });
  planTask(c.db, taskId, { template: getSetting(c.db, 'derive_template', 'pair') });
  const results = startTask(c.db, c.adapter, taskId, undefined, { via: 'derive', by: requester });
  logEvent(c.db, 'derive-started', `D${id} became ${taskId}: ${results.map((r) => `${r.participant}: ${r.outcome}`).join('; ')}`, { task: source.id });
  for (const r of results) c.out(`${r.participant}: ${r.outcome}`);
  return one<DerivationRow>(c.db, 'SELECT * FROM derivations WHERE id = ?', id)!;
}

/** The developer's approval; optionally widens the scope so the next one starts by itself. */
export function acceptDerivation(c: Ctx, id: number, widen?: 'owner' | 'repo'): DerivationRow {
  const dv = one<DerivationRow>(c.db, 'SELECT * FROM derivations WHERE id = ?', id);
  if (!dv) throw new Error(`no derivation D${id}`);
  if (dv.status !== 'proposed') throw new Error(`D${id} is already ${dv.status}`);
  const ini = q.task(c.db, dv.source_task)!.initiative_id;
  // Before the scope changes, so that a refused approval changes nothing.
  claimBranch(c.db, dv.repo, dv.branch);
  if (widen) {
    if (!dv.remote) throw new Error(`${dv.repo} has no origin remote to add to the scope`);
    const pattern = widen === 'owner' ? ownerOf(dv.remote) : dv.remote;
    addScope(c.db, ini, pattern);
    c.out(`${pattern} added to the scope of ${ini}`);
  }
  logEvent(c.db, 'derive-accepted', `D${id} approved by the developer`, { task: dv.source_task });
  return startDerivation(c, id, { by: 'developer' });
}

export function rejectDerivation(db: DB, id: number, why: string): void {
  const dv = one<DerivationRow>(db, 'SELECT * FROM derivations WHERE id = ?', id);
  if (!dv) throw new Error(`no derivation D${id}`);
  if (dv.status !== 'proposed') throw new Error(`D${id} is already ${dv.status}`);
  run(db, "UPDATE derivations SET status = 'rejected', reason = ?, resolved_at = ? WHERE id = ?", why || 'rejected by the developer', now(), id);
  logEvent(db, 'derive-rejected', `D${id} rejected${why ? `: ${why}` : ''}`, { task: dv.source_task });
}
