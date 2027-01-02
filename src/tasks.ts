// Making and changing tasks before they start: the default repository and
// branch of `task add`, a queued task's brief and title, holding a task back,
// and discarding a task no session has worked on. The CLI runs these; the console's new-task form
// runs the CLI, so both follow one rule.
import { execFile } from 'node:child_process';
import { execFileSync } from './spawn.ts';
import { type DB, logEvent, now, tx } from './db.ts';
import { githubRead, gotNoAnswer, letPending } from './github.ts';
import { all, one, q, run } from './store.ts';
import { isTaskHeld, toStart } from './queue.ts';
import { nameProblem, nameText, taskName } from './core/names.ts';
import { type Switches, harnessSwitchProblem, parseSwitches, pluginKeyProblem, skillNameProblem, switchesText } from './core/switches.ts';
import { settleRemoved } from './message.ts';

// Never wait for a password or a host key: a remote that asks is treated as unreachable.
const gitEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env['GIT_SSH_COMMAND'] ?? 'ssh -o BatchMode=yes' });

function git(cwd: string, args: string[], timeout = 15_000): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout, env: gitEnv() }).trim();
}

/** git, without blocking: the console asks origin this way while it keeps serving. */
function gitAsync(cwd: string, args: string[], timeout = 15_000): Promise<string> {
  return new Promise((ok, fail) => {
    execFile('git', args, { cwd, encoding: 'utf8', timeout, env: gitEnv() }, (err, stdout) => (err ? fail(err) : ok(String(stdout).trim())));
  });
}

/** The task ID after every ID the initiative has used, its discarded tasks' included, so no ID is used twice. */
export function nextTaskId(db: DB, initiative: string): string {
  const prefix = `${initiative}.`;
  const used = [
    ...all<{ id: string }>(db, 'SELECT id FROM tasks WHERE initiative_id = ?', initiative).map((r) => r.id),
    ...all<{ id: string }>(db, 'SELECT DISTINCT task_id AS id FROM events WHERE task_id LIKE ? ESCAPE \'\\\'', `${prefix.replace(/[\\%_]/g, '\\$&')}%`).map((r) => r.id),
  ];
  let n = 0;
  for (const id of used) {
    const m = /^(\d+)$/.exec(id.slice(prefix.length));
    if (id.startsWith(prefix) && m) n = Math.max(n, Number(m[1]));
  }
  return `${prefix}${n + 1}`;
}

/** The initiative's repositories, in the order they were added: the one given to initiative add comes first. */
export function initiativeRepos(db: DB, initiative: string): string[] {
  return all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ? ORDER BY rowid', initiative).map((r) => r.path);
}

/** "Mentions journal entries only to…" → "mentions-journal-entries": the first few words, lowercase, joined by hyphens. */
export function branchSlug(title: string, words = 3): string {
  return title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/).filter(Boolean).slice(0, words).join('-').slice(0, 48).replace(/-+$/, '');
}

/**
 * The branch a task gets when --branch is left out: from its name ("advisor
 * console" gives advisor-console), else its title's first words, else its ID ("hub-3").
 */
export function branchFor(t: { name?: string; title: string }, taskId: string): string {
  return branchSlug(t.name ?? '', 4) || branchSlug(t.title) || taskId.replace(/[^A-Za-z0-9_-]+/g, '-');
}

/** What branchFor named the branch from: "name", "title", or "task ID". */
export function branchSource(t: { name?: string; title: string }): string {
  return branchSlug(t.name ?? '', 4) ? 'name' : branchSlug(t.title) ? 'title' : 'task ID';
}

/** Whether git takes the name as a branch name. */
export function validBranch(repo: string, name: string): boolean {
  try {
    git(repo, ['check-ref-format', '--branch', name]);
    return !name.startsWith('-');
  } catch {
    return false;
  }
}

export interface BranchUse {
  local: boolean;
  remote: boolean;
  /** False when origin could not be asked: remote then says only whether a fetched copy of origin has it. */
  remoteChecked: boolean;
  /** Origin gave no answer, for this reason, so whether it has the branch is not known; unset when it answered, if only with an error. */
  unanswered?: string;
}

function hasRef(repo: string, ref: string): boolean {
  try {
    git(repo, ['rev-parse', '--verify', '--quiet', ref]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a branch exists in the repository: locally, or on origin. Origin is
 * asked with git ls-remote; when that fails, its last fetched branches stand in.
 */
export function branchUse(repo: string, name: string): BranchUse {
  const local = hasRef(repo, `refs/heads/${name}`);
  let remote = hasRef(repo, `refs/remotes/origin/${name}`);
  let remoteChecked = true;
  let unanswered: string | undefined;
  if (hasOrigin(repo)) {
    try {
      remote = remote || githubRead({ file: 'git', args: ['ls-remote', '--heads', 'origin', `refs/heads/${name}`], cwd: repo, env: gitEnv(), limitMs: 15_000 }).trim().length > 0;
    } catch (e) {
      letPending(e);
      remoteChecked = false;
      if (gotNoAnswer(e)) unanswered = (e as Error).message;
    }
  }
  return { local, remote, remoteChecked, unanswered };
}

function hasOrigin(repo: string): boolean {
  try {
    return git(repo, ['remote']).split('\n').includes('origin');
  } catch {
    return false;
  }
}

/** branchUse, asking origin without blocking. */
export async function branchUseAsync(repo: string, name: string): Promise<BranchUse> {
  const local = hasRef(repo, `refs/heads/${name}`);
  let remote = hasRef(repo, `refs/remotes/origin/${name}`);
  let remoteChecked = true;
  if (hasOrigin(repo)) {
    try {
      remote = remote || (await gitAsync(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${name}`])).length > 0;
    } catch {
      remoteChecked = false;
    }
  }
  return { local, remote, remoteChecked };
}

/** freeBranch, asking origin without blocking. */
export async function freeBranchAsync(db: DB, repo: string, name: string): Promise<string> {
  for (let i = 1; i < 100; i++) {
    const b = i === 1 ? name : `${name}-${i}`;
    if (!branchTask(db, repo, b) && !directoryTask(db, repo, b) && !branchWhere(await branchUseAsync(repo, b))) return b;
  }
  throw new Error(`${name} and ${name}-2 to ${name}-99 are all taken in ${repo}; name another branch`);
}

/** Where a branch already is, as text: "here and on origin", "on origin", or null when it is free. */
export function branchWhere(u: BranchUse): string | null {
  return u.local && u.remote ? 'here and on origin' : u.local ? 'here' : u.remote ? 'on origin' : null;
}

/**
 * The task that has this branch in this repository, open or closed, or null.
 * A queued task holds its branch before git has it, and one task per branch
 * is all the tasks table takes.
 */
export function branchTask(db: DB, repo: string, name: string): string | null {
  return one<{ id: string }>(db, 'SELECT id FROM tasks WHERE repo = ? AND branch = ?', repo, name)?.id ?? null;
}

/** Why a new task cannot have this branch, after "already exists": "here", "on origin", "as demo.3's branch"; null when it can. */
export function branchTaken(db: DB, repo: string, name: string, u: BranchUse): string | null {
  const task = branchTask(db, repo, name);
  return task ? `as ${task}'s branch` : branchWhere(u);
}

/**
 * Another task whose sessions' worktrees have the same directories as this
 * branch's would, or null: planning names them by the branch with each /
 * made -, so docs/x and docs-x share them.
 */
export function directoryTask(db: DB, repo: string, name: string): { id: string; branch: string } | null {
  return one<{ id: string; branch: string }>(db, "SELECT id, branch FROM tasks WHERE repo = ? AND branch != ? AND replace(branch, '/', '-') = ? ORDER BY created_at, id", repo, name, name.replaceAll('/', '-')) ?? null;
}

/** Why a branch whose worktree directories another task has (directoryTask) is refused, up to what to do about it. */
export function sharesDirectories(name: string, other: { id: string; branch: string }): string {
  return `branch ${name} would share its worktree directories with ${other.id}, whose branch is ${other.branch}: both are named ${name.replaceAll('/', '-')}-<role>; name another branch`;
}

/** A branch, or its worktree directories, that another task got since it was found free. */
export class BranchClaimed extends Error {}

/** Throws BranchClaimed when a task has the branch or its worktree directories. Call it in the transaction that adds a task. */
export function claimBranch(db: DB, repo: string, name: string): void {
  const same = branchTask(db, repo, name);
  const other = same ? { id: same, branch: name } : directoryTask(db, repo, name);
  if (other) throw new BranchClaimed(`${other.id}, whose branch is ${other.branch}, was added meanwhile`);
}

/** branchTaken, and whether another task's worktrees would have the branch's directories: "as the name of demo.3's worktree directories". */
export function branchOrDirectoryTaken(db: DB, repo: string, name: string, u: BranchUse): string | null {
  const taken = branchTaken(db, repo, name, u);
  if (taken) return taken;
  const other = directoryTask(db, repo, name);
  return other ? `as the name of ${other.id}'s worktree directories` : null;
}

/** name, or name-2, name-3, ...: the first that no task has, whose worktree directories no task has, and that exists neither locally nor on origin. */
export function freeBranch(db: DB, repo: string, name: string): string {
  for (let i = 1; i < 100; i++) {
    const b = i === 1 ? name : `${name}-${i}`;
    if (!branchTask(db, repo, b) && !directoryTask(db, repo, b) && !branchWhere(branchUse(repo, b))) return b;
  }
  throw new Error(`${name} and ${name}-2 to ${name}-99 are all taken in ${repo}; pass --branch`);
}

/** The repository's default branch: origin's HEAD, else main or master if present, else the checked-out branch, else main. */
export function defaultBranch(repo: string): string {
  try {
    return git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
  } catch {
    /* no origin HEAD: look at the local branches */
  }
  for (const b of ['main', 'master']) if (hasRef(repo, `refs/heads/${b}`)) return b;
  try {
    return git(repo, ['branch', '--show-current']) || 'main';
  } catch {
    return 'main';
  }
}

/**
 * Why the task's brief now belongs to its exchange, or null while it does
 * not: once a session has started (or was recorded with assign), or the task
 * has a submission or a report, the developer talks to the author instead.
 */
export function startedReason(db: DB, taskId: string): string | null {
  for (const p of q.participantsOf(db, taskId)) {
    if (p.status === 'external') return `${p.id} was recorded with callboard assign`;
    const l = q.latestLaunch(db, p.id);
    if (l) return `${p.id} has started (L${l.id} ${l.status})`;
  }
  if (one(db, 'SELECT 1 FROM submissions WHERE task_id = ?', taskId)) return `${taskId} has a submission`;
  if (one(db, 'SELECT 1 FROM reports WHERE task_id = ?', taskId)) return `${taskId} has a report`;
  return null;
}

/** Replaces a task's brief while no session has started; the event keeps the previous text. */
export function setBrief(db: DB, taskId: string, text: string): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  if (t.closed_at) throw new Error(`${taskId} is closed (${t.outcome}); its brief stays as it was`);
  const why = startedReason(db, taskId);
  if (why) throw new Error(`${taskId}'s brief can no longer change: ${why}, so the brief belongs to the running exchange. Tell the author what changed instead`);
  if (!text.trim()) throw new Error('the brief is empty; a task needs one to start');
  if (text === t.brief) return `${taskId}'s brief is unchanged`;
  tx(db, () => {
    run(db, 'UPDATE tasks SET brief = ? WHERE id = ?', text, taskId);
    logEvent(db, 'brief', `brief changed (${t.brief.length} to ${text.length} characters); the previous text:\n${t.brief}`, { task: taskId });
  });
  return `${taskId}'s brief changed (${t.brief.length} to ${text.length} characters); the previous text is in callboard log ${taskId}`;
}

/** Holds a task back, or releases it, before any session of it starts. Returns what to tell the developer; throws on a refusal. */
export function setHeld(db: DB, taskId: string, hold: boolean): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  if (t.closed_at) throw new Error(`${taskId} is closed (${t.outcome})`);
  const started = startedReason(db, taskId);
  if (started) throw new Error(`${taskId} cannot be ${hold ? 'held' : 'released'}: ${started}. A hold only keeps a task from starting`);
  if (isTaskHeld(t) === hold) return hold ? `${taskId} is already held` : `${taskId} is not held`;
  run(db, 'UPDATE tasks SET held_at = ? WHERE id = ?', hold ? now() : null, taskId);
  logEvent(db, 'task-hold', hold ? `${taskId} held back by the developer` : `${taskId} released by the developer`, { task: taskId });
  if (hold) return `${taskId} is held: it is not [ready], and a delegate does not start it, until you release it with callboard task unhold ${taskId}`;
  const { waits } = toStart(db, taskId);
  return waits ? `${taskId} is released; it still waits ${waits}, then it is [ready]` : `${taskId} is released and [ready]`;
}

/** Why the names cannot be switched off, as the flag that gave them: the first that is not a skill's or a plugin's name. */
export function switchNamesProblem(kind: 'skills' | 'plugins', names: string[]): string | null {
  for (const n of names) {
    const problem = kind === 'skills' ? skillNameProblem(n) : pluginKeyProblem(n);
    if (problem) return problem;
  }
  return null;
}

/** What a task's sessions start with, for the developer: "its sessions start with skills a off". */
export function switchesSaid(s: Switches): string {
  const text = switchesText(s);
  return text ? `its sessions start with ${text} off` : 'its sessions start with every skill and plugin their profile has';
}

/**
 * Replaces the skills or the plugins a task's sessions start with turned
 * off, until a session of it starts: an arm of an A/B test keeps the
 * switches it started with, through retry, park, and resume. Refused for a
 * plugin while a role is planned with Codex, which cannot turn one off.
 */
export function setSwitches(db: DB, taskId: string, kind: 'skills' | 'plugins', names: string[]): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  if (t.closed_at) throw new Error(`${taskId} is closed (${t.outcome})`);
  const problem = switchNamesProblem(kind, names);
  if (problem) throw new Error(problem);
  // Checked and changed in one transaction, which a launch records itself in too: a change either reaches
  // the first launch or is refused once it is recorded (launchParticipant).
  return tx(db, () => {
    const why = startedReason(db, taskId);
    if (why) throw new Error(`${taskId}'s switches can no longer change: ${why}: its sessions keep the switches they started with. To run with others, add a task`);
    const was = parseSwitches(q.task(db, taskId)!);
    const next: Switches = { ...was, [kind]: [...new Set(names)] };
    for (const p of q.participantsOf(db, taskId)) {
      const refusal = harnessSwitchProblem(p.harness, next);
      if (refusal) throw new Error(`${refusal}: ${p.id} is planned with Codex. Plan it with Claude first: callboard plan ${taskId} --role ${p.role} --${p.role}-harness claude`);
    }
    if (next[kind].join('\n') === was[kind].join('\n')) return `${taskId}'s ${kind} off are unchanged: ${switchesSaid(next)}`;
    run(db, `UPDATE tasks SET ${kind === 'skills' ? 'skills_off' : 'plugins_off'} = ? WHERE id = ?`, JSON.stringify(next[kind]), taskId);
    logEvent(db, 'switches', `${kind} off set to ${next[kind].join(', ') || '(none)'} (was ${was[kind].join(', ') || 'none'})`, { task: taskId });
    return `${taskId}'s ${switchesSaid(next).replace(/^its /, '')}`;
  });
}

/** Replaces a task's title, at any time: it is only shown. The event keeps both texts. */
export function setTitle(db: DB, taskId: string, text: string): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  const title = text.replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('the title is empty: give a one-sentence tagline of what the task does');
  if (title.length > 200) throw new Error(`the title is ${title.length} characters; keep it to one sentence of at most 200`);
  if (title === t.title) return `${taskId}'s title is unchanged`;
  tx(db, () => {
    run(db, 'UPDATE tasks SET title = ? WHERE id = ?', title, taskId);
    logEvent(db, 'title', `title changed from "${t.title}" to "${title}"`, { task: taskId });
  });
  return `${taskId}'s title is now "${title}"`;
}

/**
 * Sets a task's short name, at any time: it is only shown. An empty text
 * clears it, and the task shows its title's first words again. The event
 * keeps both names.
 */
export function setName(db: DB, taskId: string, text: string, by = 'the developer'): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  const name = nameText(text);
  if (name) {
    const problem = nameProblem(name);
    if (problem) throw new Error(problem);
  }
  if (name === t.name) return name ? `${taskId}'s name is unchanged: ${name}` : `${taskId} has no name of its own; it shows as ${taskName(t)}`;
  tx(db, () => {
    run(db, 'UPDATE tasks SET name = ? WHERE id = ?', name, taskId);
    const what = !name ? `name "${t.name}" cleared` : t.name ? `name changed from "${t.name}" to "${name}"` : `name set to "${name}"`;
    logEvent(db, 'name', `${what} ${by}`, { task: taskId });
  });
  return name ? `${taskId} is now named ${name}` : `${taskId}'s name is cleared; it shows as ${taskName({ ...t, name: '' })}`;
}

/** Changes an initiative's name, its goal, or both; an empty goal clears it. The event keeps the old text. Its ID never changes. */
export function editInitiative(db: DB, id: string, o: { name?: string; goal?: string }): string {
  const ini = q.initiative(db, id)!;
  const clean = (x: string) => x.replace(/\s+/g, ' ').trim();
  const name = o.name === undefined ? ini.name : clean(o.name);
  const goal = o.goal === undefined ? ini.goal : clean(o.goal);
  if (!name) throw new Error('the name is empty: an initiative needs one');
  const did = [
    ...(name !== ini.name ? [{ log: `name changed from "${ini.name}" to "${name}"`, say: `${id} is now named "${name}"` }] : []),
    ...(goal !== ini.goal ? [{ log: `goal changed from "${ini.goal}" to "${goal}"`, say: goal ? `${id}'s goal is now "${goal}"` : `${id}'s goal is cleared` }] : []),
  ];
  if (!did.length) return `${id}'s name and goal are unchanged`;
  tx(db, () => {
    run(db, 'UPDATE initiatives SET name = ?, goal = ? WHERE id = ?', name, goal, id);
    logEvent(db, 'initiative', `initiative ${id}: ${did.map((d) => d.log).join('; ')}`);
  });
  return did.map((d) => d.say).join('\n');
}

/** Every table with the column, which a discarded task's rows are removed from; the event log keeps its history. */
function tablesWith(db: DB, column: string): string[] {
  return all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .map((r) => r.name)
    .filter((name) => name !== 'events' && all<{ name: string }>(db, `PRAGMA table_info(${JSON.stringify(name)})`).some((c) => c.name === column));
}

/**
 * Removes a task no session has worked on, with its plan. The ID is not used
 * again (nextTaskId), and the event log keeps its history. Refused once a
 * session has started, and while another task waits for it.
 */
export function discardTask(db: DB, taskId: string): string {
  const t = q.task(db, taskId);
  if (!t) throw new Error(`no task ${taskId}`);
  const why = startedReason(db, taskId);
  if (why) throw new Error(`${taskId} cannot be discarded: ${why}. Close it instead: callboard close ${taskId} --abandon --reason "<why>"`);
  if (t.derived_from) throw new Error(`${taskId} was derived from ${t.derived_from}; close it instead, which keeps the record of the handoff: callboard close ${taskId} --abandon --reason "<why>"`);
  const waiting = all<{ task_id: string }>(db, 'SELECT task_id FROM task_after WHERE after = ?', taskId).map((r) => r.task_id);
  if (waiting.length) {
    throw new Error(`${waiting.join(', ')} ${waiting.length === 1 ? 'waits' : 'wait'} for ${taskId}; first: ${waiting.map((w) => `callboard task after ${w} --clear ${taskId}`).join('; ')}`);
  }
  if (one(db, 'SELECT 1 FROM tasks WHERE derived_from = ?', taskId)) throw new Error(`a task was derived from ${taskId}; close it instead: callboard close ${taskId} --abandon --reason "<why>"`);
  const parts = q.participantsOf(db, taskId).map((p) => p.id);
  tx(db, () => {
    db.exec('PRAGMA defer_foreign_keys = ON');
    settleRemoved(db, parts, () => `${taskId} was discarded before its sessions started`);
    for (const p of parts) {
      run(db, 'DELETE FROM handoffs WHERE to_participant = ?', p);
      // A launch waiting for memory, which has not started.
      for (const table of tablesWith(db, 'participant_id')) run(db, `DELETE FROM ${JSON.stringify(table)} WHERE participant_id = ?`, p);
    }
    // A schedule's run keeps its due time, so it is not queued again: it failed, and the next run covers its window.
    run(db, "UPDATE schedule_runs SET task_id = NULL, status = 'failed', reason = ?, settled_at = ? WHERE task_id = ?", `${taskId} was discarded`, now(), taskId);
    for (const table of tablesWith(db, 'task_id')) run(db, `DELETE FROM ${JSON.stringify(table)} WHERE task_id = ?`, taskId);
    run(db, 'DELETE FROM tasks WHERE id = ?', taskId);
    logEvent(db, 'discard', `${taskId} discarded before any session started (branch ${t.branch}${t.title ? `, "${t.title}"` : ''})`, { task: taskId });
  });
  return `${taskId} discarded: nothing had started, and its plan is gone. Branch ${t.branch} was not touched`;
}
