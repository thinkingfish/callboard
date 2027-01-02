// Launch plans, the explicit Start, and single-role retry.
import { addMove, startPoint, waitsOpen } from './stackwork.ts';
import { deferring, markResumed, owedOnRelaunch, requeueOwed, resumeFor } from './park.ts';
import { clearDeadPane } from './close.ts';
import { execFileSync } from './spawn.ts';
import { GithubPending, githubRead, letPending } from './github.ts';
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { type DB, getSetting, homeId, logEvent, now, setSetting, tx } from './db.ts';
import { type ParticipantRow, type Requester, type WaitRow, type TaskRow, type LaunchRow, all, one, q, requesterOf, requesterText, run } from './store.ts';
import { agyProfile, askCodexSkillServers, buildLaunch, profileSelection, roleHarnessProblem, type HarnessName } from './adapters/harness.ts';
import { TmuxTimeout, type TmuxAdapter, unlessStuck } from './adapters/tmux.ts';
import type { LaunchCommand } from './adapters/types.ts';
import { briefing, INLINE_BRIEFING_MAX } from './core/prompts.ts';
import { renderPrefs } from './core/prefs.ts';
import { type CodexSkillServer, codexServersProblem, harnessSwitchProblem, needsCodexServers, parseSwitches, switchesText } from './core/switches.ts';
import { checkSkills, DOCS_CHARTER, DOCS_SKILLS, type SkillEntry } from './core/docs.ts';
import { docsPreview, missingReaders, pinTracked, prepareTracked } from './docs.ts';
import { partCtx, taskCtx } from './engine.ts';
import { previousReport } from './schedule.ts';
import { briefingFile, callboardBin, callboardHome, expandHome } from './paths.ts';
import { checksDirFor } from './check.ts';
import { crashPoint, pausePoint } from './faults.ts';
import { processMark, processRuns } from './ticklock.ts';
import { pendingRename, RENAME_ACTION, renameHolds, renameLeftText } from './renamemoves.ts';
import { tmpdir } from 'node:os';
import { sessionTempDir } from './adapters/harness.ts';
import { FETCH_WAIT, TMUX_WAIT, dropWait, forceCommand, heldLaunch, holdLaunch, isStanding, launchGate, onlyPolicy, placesTaken, startsOnce, trackShortages, waitOf, waitText, waitsUntil, workspaceOfTask, pausing } from './gate.ts';
import { agyLaneFor, bwrapStatus, harnessLaned, inLane, keyringStatus, type LaneCommand, laneFor, laneOn, makeScratch, removeScratch, scratchDir, scratchProblem, shownCommand } from './lanes.ts';
import { credentialsNote } from './core/lanes.ts';
import type { Ctx } from './engine.ts';
import { advisorDirs, advisorLaunchText, advisorRoot } from './advisor.ts';
import { noteWriterLaunch, writerLaunchText, writerReadDirs } from './writer.ts';
import { leftRunning, stopLeftRunning, stoppedText } from './background.ts';
import { settleRemoved } from './message.ts';
import { pauseStart } from './startagain.ts';

export interface RoleSpec {
  harness: HarnessName;
  model: string;
  permission: string;
}

/** The roles a template plans. */
export type TemplateRole = 'author' | 'reviewer' | 'worker';
/** Every participant's role: a template's, or the workspace's standing advisor (src/advisor.ts) or writer (src/writer.ts), which no template plans. */
export type Role = TemplateRole | 'advisor' | 'writer';

/**
 * A template declares its roles. A pair template has an author and a
 * reviewer, who exchange review rounds; a solo template has one worker, who
 * does a chore with no review. A task's shape follows from the roles it was
 * planned with.
 *
 * The other fields are optional, and a template without them behaves as
 * before they existed. labels names a role for the developer (the docs
 * template's reviewer is the editor); the store and the review exchange keep
 * the role. charter is added to every briefing of a task planned with the
 * template. skills lists, per role, the skills it uses (see SkillEntry).
 * docs makes its tasks docs tasks: they name their readers, and every
 * submission is checked to change only documentation and comments.
 */
export interface Template {
  author?: RoleSpec;
  reviewer?: RoleSpec;
  worker?: RoleSpec;
  labels?: Partial<Record<Role, string>>;
  charter?: string;
  skills?: Partial<Record<Role, SkillEntry[]>>;
  docs?: boolean;
}

export type Shape = 'pair' | 'solo';

export const SHAPE_ROLES: Record<Shape, TemplateRole[]> = { pair: ['author', 'reviewer'], solo: ['worker'] };

const ROLES: TemplateRole[] = ['author', 'reviewer', 'worker'];

export const BUILTIN_TEMPLATES: Record<string, Template> = {
  pair: {
    author: { harness: 'claude', model: '', permission: '' },
    reviewer: { harness: 'codex', model: '', permission: '' },
  },
  solo: {
    worker: { harness: 'claude', model: '', permission: '' },
  },
  docs: {
    author: { harness: 'codex', model: '', permission: '' },
    reviewer: { harness: 'claude', model: '', permission: '' },
    labels: { reviewer: 'editor' },
    charter: DOCS_CHARTER,
    skills: DOCS_SKILLS,
    docs: true,
  },
};

export function shapeOf(t: Template): Shape {
  return t.worker ? 'solo' : 'pair';
}

/** The name the developer sees for a role of a template: its label, or the role. */
export function roleLabel(t: Template | null | undefined, role: Role): string {
  return t?.labels?.[role] ?? role;
}

export function getTemplate(db: DB, name: string): Template {
  const raw = getSetting(db, `template:${name}`, '');
  if (!raw) {
    const builtin = BUILTIN_TEMPLATES[name];
    if (builtin) return builtin;
    throw new Error(`no template named ${name}`);
  }
  return JSON.parse(raw) as Template;
}

/** The template by name, or null when there is none by that name (a saved one since removed). */
export function templateOrNull(db: DB, name: string): Template | null {
  try {
    return getTemplate(db, name);
  } catch {
    return null;
  }
}

/**
 * Saves a template. Saved over a built-in one, it keeps the built-in
 * template's labels, charter, skills, and docs setting unless it sets its
 * own: template set changes harnesses, not what the template is for.
 */
export function saveTemplate(db: DB, name: string, given: Template): void {
  const builtin = BUILTIN_TEMPLATES[name];
  const t: Template = { ...given };
  if (builtin) {
    for (const k of ['labels', 'charter', 'skills', 'docs'] as const) if (t[k] === undefined && builtin[k] !== undefined) (t as Record<string, unknown>)[k] = builtin[k];
  }
  const shape = shapeOf(t);
  const roles = SHAPE_ROLES[shape];
  const has = ROLES.filter((r) => t[r]);
  const extra = has.filter((r) => !roles.includes(r));
  if (extra.length) throw new Error(`a template has either a worker, or an author and a reviewer; not ${has.join(' and ')}`);
  checkSkills(t.skills);
  for (const r of roles) {
    const spec = t[r];
    if (!spec) throw new Error(`a ${shape} template needs a ${r}`);
    const problem = roleHarnessProblem(spec.harness);
    if (problem) throw new Error(problem);
  }
  if (builtin && shapeOf(builtin) !== shape) {
    throw new Error(`template ${name} is built in as a ${shapeOf(builtin)} template; give a ${shape} template another name`);
  }
  setSetting(db, `template:${name}`, JSON.stringify(t));
}

/** Every template: the built-in ones (as saved over, if they were) and the saved ones, by name. */
export function listTemplates(db: DB): { name: string; template: Template; builtin: boolean; saved: boolean }[] {
  const saved = new Map(all<{ key: string; value: string }>(db, "SELECT key, value FROM settings WHERE key LIKE 'template:%'")
    .map((r) => [r.key.slice('template:'.length), JSON.parse(r.value) as Template] as const));
  const names = [...new Set([...Object.keys(BUILTIN_TEMPLATES), ...[...saved.keys()].sort()])];
  return names.map((name) => ({
    name, template: saved.get(name) ?? BUILTIN_TEMPLATES[name]!, builtin: name in BUILTIN_TEMPLATES, saved: saved.has(name),
  }));
}

/** One line per role: "author claude, reviewer codex (model m)"; a labeled role shows its label: "editor (reviewer) claude". */
export function describeTemplate(t: Template): string {
  const roles = SHAPE_ROLES[shapeOf(t)].map((r) => {
    const s = t[r]!;
    const extra = [s.model && `model ${s.model}`, s.permission && `permission ${s.permission}`].filter(Boolean);
    const name = roleLabel(t, r) === r ? r : `${roleLabel(t, r)} (${r})`;
    return `${name} ${s.harness}${extra.length ? ` (${extra.join(', ')})` : ''}`;
  }).join(', ');
  const more = [t.docs && 'docs task: readers named, behavior-change check', t.charter && 'charter', t.skills && Object.keys(t.skills).length && 'skills'].filter(Boolean);
  return more.length ? `${roles}; ${more.join(', ')}` : roles;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

const gitOk = (cwd: string, args: string[]): string | null => {
  try {
    return git(cwd, args) || null;
  } catch {
    return null;
  }
};

/** How long a start waits for origin to answer a fetch before it uses what it has. */
const FETCH_TIMEOUT_MS = 60_000;

/** Whether the repository has a remote named origin. */
export const hasOrigin = (repo: string) => gitOk(repo, ['remote', 'get-url', 'origin']) !== null;

/** Fetches origin's base; returns what to say when it could not ('' when it did, or there is nothing to fetch). Throws GithubPending under the tick lock when origin is slow. */
export function fetchBase(repo: string, base: string): string {
  if (!hasOrigin(repo) || !isRefName(repo, base)) return '';
  try {
    githubRead({
      // --refmap= keeps origin's configured fetch mapping out: only the ref named here is written, never a local branch it maps to.
      file: 'git', args: ['fetch', '--quiet', '--no-tags', '--refmap=', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], cwd: repo, limitMs: FETCH_TIMEOUT_MS,
      // Never a prompt for credentials: a start may run in the watcher, with nobody to answer it.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return '';
  } catch (e) {
    letPending(e);
    return `; Callboard could not fetch origin (${(e as Error).message.replace(/[()]/g, '')})`;
  }
}

/** Where a new task branch starts, and the line that says so. */
export interface BranchStart {
  commit: string;
  /** "origin/main at 0123456789; local main is 2 commits behind it": what the plan and the start line say after the branch's name. */
  text: string;
}

/**
 * Where a new branch from base starts: origin's tip of base when the local
 * base is behind it, the same, or missing, so a branch never starts from code
 * a stale checkout of the base still has; else the local base (it has
 * commits origin lacks, or origin has no such branch). With fetch, origin's
 * base is fetched first; a fetch that fails is said, and what origin was
 * last fetched at stands in. The local base branch is never moved, and no
 * checkout is touched: the fetch writes only refs/remotes/origin/<base>.
 * With fetched, the caller fetched it already, and that is what fetchBase
 * said. Null when base names no commit at all.
 */
export function branchStart(repo: string, base: string, o: { fetch: boolean; fetched?: string }): BranchStart | null {
  const origin = hasOrigin(repo);
  const fetchNote = o.fetch ? o.fetched ?? fetchBase(repo, base) : '';
  const sha = (ref: string) => gitOk(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  const local = sha(`refs/heads/${base}`);
  const remote = origin ? sha(`refs/remotes/origin/${base}`) : null;
  const at = (c: string) => c.slice(0, 10);
  const lastFetched = o.fetch ? '' : ', as origin was last fetched';
  if (remote && (!local || local === remote || isAncestor(repo, local, remote))) {
    const behind = local && local !== remote ? Number(gitOk(repo, ['rev-list', '--count', `${local}..${remote}`]) ?? 0) : 0;
    const lag = behind ? `; local ${base} is ${behind} commit${behind === 1 ? '' : 's'} behind it${o.fetch ? ' and was left as it is' : ''}` : '';
    return { commit: remote, text: `origin/${base} at ${at(remote)}${lastFetched}${lag}${fetchNote}` };
  }
  const own = local ?? sha(base);
  if (!own) return null;
  const why = local && remote ? `; ${base} has commits origin/${base} lacks, so the branch starts from ${base}` : '';
  return { commit: own, text: `${base} at ${at(own)}${fetchNote}${why}` };
}

/** Whether a git command succeeds: for those that answer by exit status alone. */
function gitSucceeds(repo: string, args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const isAncestor = (repo: string, a: string, b: string) => gitSucceeds(repo, ['merge-base', '--is-ancestor', a, b]);
/** A base that can be a branch name: only then is origin's branch of that name fetched. */
const isRefName = (repo: string, base: string) => gitSucceeds(repo, ['check-ref-format', `refs/heads/${base}`]);

function worktreeForBranch(repo: string, branch: string): string | null {
  const out = git(repo, ['worktree', 'list', '--porcelain']);
  let path: string | null = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('worktree ')) path = line.slice(9);
    if (line === `branch refs/heads/${branch}` && path) return path;
  }
  return null;
}

export function repoRoot(path: string): string {
  const common = git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return resolve(common, '..');
}

export interface ProfileCheck {
  profile: string;
  ok: boolean;
  problem: string | null;
  describe: string;
}

/** Resolve the workspace's binding for a harness. Never falls back. */
export function resolveProfile(db: DB, client: string, harness: HarnessName): ProfileCheck {
  const c = q.client(db, client);
  if (!c) return { profile: '', ok: false, problem: `workspace ${client} is not configured`, describe: '' };
  // agy has no profile to bind: it always reads ~/.gemini.
  if (harness === 'agy') {
    const profile = agyProfile();
    if (!existsSync(profile)) return { profile, ok: false, problem: `agy's profile ${profile} does not exist; install agy and sign in by running it once: agy`, describe: profile };
    return { profile, ok: true, problem: null, describe: `${profile} (agy's only profile)` };
  }
  const raw = harness === 'claude' ? c.claude_profile : harness === 'codex' ? c.codex_profile : c.fake_profile;
  if (!raw) return { profile: '', ok: false, problem: `workspace ${client} has no ${harness} profile binding`, describe: '' };
  const profile = resolve(expandHome(raw));
  if (!existsSync(profile)) {
    return { profile, ok: false, problem: `profile directory ${profile} for workspace ${client} does not exist`, describe: profile };
  }
  return { profile, ok: true, problem: null, describe: profileSelection(harness, profile).describe };
}

export function checkProfile(db: DB, p: ParticipantRow): ProfileCheck {
  const task = q.task(db, p.task_id)!;
  const ini = q.initiative(db, task.initiative_id)!;
  const r = resolveProfile(db, ini.client, p.harness);
  if (r.ok && r.profile !== resolve(p.profile)) {
    return { ...r, ok: false, problem: `plan names profile ${p.profile} but workspace ${ini.client} is bound to ${r.profile}` };
  }
  return r;
}

export interface PlanOpts {
  template?: string;
  swap?: boolean;
  models?: Partial<Record<TemplateRole, string>>;
  permissions?: Partial<Record<TemplateRole, string>>;
  harness?: Partial<Record<TemplateRole, HarnessName>>;
  context?: Partial<Record<TemplateRole, string[]>>;
  authorWorktree?: string;
  /** Plan only these roles; the others are left as they are, or absent. */
  roles?: TemplateRole[];
}

/** Creates or updates planned participants. Starts zero sessions. */
export function planTask(db: DB, taskId: string, o: PlanOpts): ParticipantRow[] {
  const task = q.task(db, taskId);
  if (!task) throw new Error(`no task ${taskId}`);
  const ini = q.initiative(db, task.initiative_id)!;
  // A task added with --template keeps it until planned with another.
  const name = o.template ?? task.template ?? 'pair';
  const t = getTemplate(db, name);
  const shape = shapeOf(t);
  const shapeRoles = SHAPE_ROLES[shape];
  if (o.swap && shape !== 'pair') throw new Error(`--swap exchanges the author and the reviewer; template ${name} has only a worker`);
  for (const r of o.roles ?? []) {
    if (!shapeRoles.includes(r)) throw new Error(`template ${name} has no ${r}; its roles: ${shapeRoles.join(', ')}`);
  }
  const roles: Partial<Record<TemplateRole, RoleSpec>> = o.swap
    ? { author: { ...t.reviewer! }, reviewer: { ...t.author! } }
    : Object.fromEntries(shapeRoles.map((r) => [r, { ...t[r]! }]));
  // Participants of the other shape: replaced while none has a session (or a report), refused after.
  // The advisor's and the writer's participants are never a template's: each lives in a task of its own.
  const others = q.participantsOf(db, task.id).filter((p) => p.role !== 'advisor' && p.role !== 'writer' && !shapeRoles.includes(p.role));
  const started = others.filter((p) => p.status === 'external' || q.latestLaunch(db, p.id) || one(db, 'SELECT 1 FROM reports WHERE by_participant = ?', p.id));
  if (started.length) {
    throw new Error(`${task.id} already has ${started.map((p) => `${p.id} (${p.status})`).join(', ')}, which a ${shape} template has no role for; ` +
      `a task keeps its shape once a session has started. Plan it with a ${shape === 'solo' ? 'pair' : 'solo'} template, or close it and add a new task`);
  }
  // A role planned with a harness that cannot start with the task's switches is refused, before anything changes.
  const switches = parseSwitches(task);
  for (const role of o.roles ?? shapeRoles) {
    const existing = q.participant(db, `${task.id}.${role}`);
    if (existing && !['planned', 'failed'].includes(existing.status)) continue;
    const problem = harnessSwitchProblem(o.harness?.[role] ?? roles[role]!.harness, switches);
    if (problem) throw new Error(`${problem}: plan the ${role} with Claude (--${role}-harness claude), or clear the task's plugins: callboard task plugins-off ${task.id} --clear`);
  }
  const slug = task.branch.replaceAll('/', '-');
  const root = repoRoot(task.repo);
  // Tracked repositories are pinned once, at the first plan: every session reads the same commit.
  pinTracked(db, task);
  tx(db, () => {
    settleRemoved(db, others.map((p) => p.id), (p) => `${p} was removed from the plan before it started`);
    for (const p of others) {
      run(db, 'DELETE FROM handoffs WHERE to_participant = ?', p.id);
      run(db, 'DELETE FROM participants WHERE id = ?', p.id);
      logEvent(db, 'unplan', `${p.id} removed: template ${name} is ${shape}`, { task: task.id });
    }
    for (const role of o.roles ?? shapeRoles) {
      const id = `${task.id}.${role}`;
      const existing = q.participant(db, id);
      // Keep a live, pending, or external participant as it is.
      if (existing && !['planned', 'failed'].includes(existing.status)) continue;
      const spec = roles[role]!;
      if (o.harness?.[role]) spec.harness = o.harness[role]!;
      if (o.models?.[role] !== undefined) spec.model = o.models[role]!;
      if (o.permissions?.[role] !== undefined) spec.permission = o.permissions[role]!;
      const prof = resolveProfile(db, ini.client, spec.harness);
      let worktree = join(root, '.callboard-worktrees', `${slug}-${role}`);
      if (role === 'author') worktree = o.authorWorktree ? resolve(o.authorWorktree) : (worktreeForBranch(task.repo, task.branch) ?? worktree);
      // A worker always works in a worktree of its own: never in a checkout that already has the branch.
      const context = JSON.stringify((o.context?.[role] ?? (existing ? (JSON.parse(existing.context_json) as string[]) : [])).map((p) => resolve(p)));
      const agent = `${spec.harness}-${role}`;
      if (existing) {
        // A new worktree path drops the record of who created the old one.
        run(db, `UPDATE participants SET harness = ?, model = ?, permission_mode = ?, worktree = ?, agent_name = ?, profile = ?, context_json = ?, status = 'planned',
                 worktree_created = CASE WHEN worktree = ? THEN worktree_created ELSE NULL END WHERE id = ?`,
          spec.harness, spec.model, spec.permission, worktree, agent, prof.profile, context, worktree, id);
      } else {
        run(db, `INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, context_json, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned')`,
          id, task.id, role, spec.harness, spec.model, spec.permission, worktree, agent, prof.profile, context);
      }
    }
    run(db, 'UPDATE tasks SET template = ? WHERE id = ?', name, task.id);
    const only = o.roles ? ` for the ${o.roles.join(' and ')} only` : '';
    logEvent(db, 'plan', `launch plan${only} ${o.swap ? 'with roles swapped ' : ''}from template ${name} (${shape})`, { task: task.id });
  });
  return q.participantsOf(db, task.id);
}

function profileDefault(p: ParticipantRow, what: 'model' | 'permission'): string {
  try {
    if (p.harness === 'claude') {
      const s = JSON.parse(readFileSync(join(p.profile, 'settings.json'), 'utf8')) as { model?: string; permissions?: { defaultMode?: string } };
      return (what === 'model' ? s.model : s.permissions?.defaultMode) ?? 'harness default';
    }
    if (p.harness === 'codex') {
      const s = readFileSync(join(p.profile, 'config.toml'), 'utf8');
      const key = what === 'model' ? /^model\s*=\s*"([^"]+)"/m : /^(?:sandbox_mode|approvals_reviewer)\s*=\s*"([^"]+)"/m;
      return key.exec(s)?.[1] ?? 'harness default';
    }
  } catch {
    /* unreadable profile: shown as unknown */
  }
  return 'unknown';
}

export function previewParticipant(db: DB, p: ParticipantRow): string[] {
  if (p.status === 'external') {
    return [
      `${p.role.toUpperCase()}  ${p.id}  [external]`,
      `  session          ${p.agent_name} (${p.harness}, profile ${p.profile}), recorded with callboard assign`,
      '  Callboard does not launch or deliver to it.',
    ];
  }
  const chk = checkProfile(db, p);
  const task = q.task(db, p.task_id)!;
  const servers = chk.ok ? codexServersFor(p, parseSwitches(task), repoRoot(task.repo)) : null;
  const label = roleLabel(task.template ? templateOrNull(db, task.template) : null, p.role);
  const lines = [
    `${label === p.role ? p.role.toUpperCase() : `${label.toUpperCase()} (${p.role})`}  ${p.id}  [${p.status}]`,
    `  harness          ${p.harness}`,
    `  model            ${p.model || `(profile default: ${profileDefault(p, 'model')})`}`,
    `  permission mode  ${p.permission_mode || `(profile default: ${profileDefault(p, 'permission')})`}`,
    `  worktree         ${p.worktree}${p.role === 'reviewer' ? ` (detached; bridge uses --branch ${task.branch})` : ''}`,
    `  agent name       ${p.agent_name}  (--as ${p.agent_name})`,
    `  workspace profile   ${chk.ok ? chk.describe : `BLOCKED: ${chk.problem}`}`,
    `  context          ${(JSON.parse(p.context_json) as string[]).join(', ') || '(none beyond the task brief)'}`,
    ...switchesPreview(p, parseSwitches(task), servers),
    ...docsPreview(db, task, p),
  ];
  if (chk.ok) {
    const cmd = buildLaunch({
      launchId: 0, participantId: p.id, taskId: p.task_id, harness: p.harness, model: p.model, permissionMode: p.permission_mode,
      worktree: p.worktree, repoRoot: repoRoot(task.repo), profile: p.profile, sessionId: p.harness === 'codex' ? null : '<new uuid>',
      briefing: '<briefing>', briefingFile: null, callboardBin: callboardBin(), callboardHome: callboardHome(), homeId: homeId(db), tmpDir: tmpdir(),
      checkBase: task.base,
      // The check records it may write, as the launch names them.
      writableDirs: [checksDirFor(repoRoot(task.repo), { make: false })].filter((d): d is string => d !== null),
      // The harness's flags as the launch sets them: in a lane, its own sandbox is off.
      lane: harnessLaned(db, q.initiative(db, task.initiative_id)!.client, p.harness),
      switches: parseSwitches(task), codexServers: Array.isArray(servers) ? servers : [],
    });
    const shown = cmd.argv.map((a) => (a.startsWith('{"hooks"') ? `'${settingsShown(a)}'` : a.includes('[callboard launch') ? "'<briefing>'" : /\s|"/.test(a) ? `'${a}'` : a));
    lines.push(`  command          ${Object.entries(cmd.env).filter(([k]) => k === 'CLAUDE_CONFIG_DIR' || k === 'CODEX_HOME' || k === 'FAKE_PROFILE').map(([k, v]) => `${k}=${v} `).join('')}${shown.join(' ')}`);
    lines.push(...lanePreview(db, task, cmd));
  }
  return lines;
}

/** Claude Code's flag settings as plan shows them: elided, except that its sandbox is off in a lane, and that skills or plugins are off. */
function settingsShown(json: string): string {
  const s = JSON.parse(json) as { sandbox?: { enabled?: boolean }; skillOverrides?: unknown; enabledPlugins?: unknown };
  const notes = [s.sandbox?.enabled === false ? 'sandbox off' : '', s.skillOverrides || s.enabledPlugins ? 'skills and plugins off' : ''].filter(Boolean);
  return `<hook settings${notes.map((n) => `; ${n}`).join('')}>`;
}

/** plan's line for the task's switches: what the session starts with turned off, or why its harness cannot. None without switches. */
function switchesPreview(p: ParticipantRow, sw: ReturnType<typeof parseSwitches>, servers: CodexServers): string[] {
  const text = switchesText(sw);
  if (!text) return [];
  const problem = harnessSwitchProblem(p.harness, sw) ?? (servers ? codexServersProblem(sw, servers) : null);
  return [`  turned off       ${problem ? `BLOCKED: ${problem}` : `${text} (this task's sessions only)`}`];
}

/** Why a launch cannot start for want of bubblewrap (or, for agy, its keyring proxy), and what the developer can do. */
function laneBlocked(client: string, problem: string, harness?: HarnessName): string {
  if (harness === 'agy') return `agy runs only in a lane of its own, with its permission checks off, but ${problem}. Fix that, or run the advisor on another harness: callboard pref set --workspace ${client} advisor.harness codex`;
  return `workspace ${client}'s sessions start in a lane (lanes.enabled on), but ${problem}. Fix that, or turn the lane off: callboard pref unset --workspace ${client} lanes.enabled`;
}

/**
 * plan's lines for a session that starts in its workspace's lane: the bwrap
 * command it runs, and what the lane cannot do. None when the lane is off.
 */
function lanePreview(db: DB, task: TaskRow, cmd: LaunchCommand): string[] {
  const client = q.initiative(db, task.initiative_id)!.client;
  const agy = cmd.keyring === true;
  if (!agy && !laneOn(db, client)) return [];
  const bw = bwrapStatus();
  if ('problem' in bw) return [`  lane             BLOCKED: ${laneBlocked(client, bw.problem, agy ? 'agy' : undefined)}`];
  const kr = agy ? keyringStatus() : null;
  if (kr && 'problem' in kr) return [`  lane             BLOCKED: ${laneBlocked(client, kr.problem, 'agy')}`];
  const lane = agy ? agyLaneFor(db, client, { repos: [repoRoot(task.repo)] }) : laneFor(db, client, { repos: [repoRoot(task.repo)] });
  const harness = cmd.argv.map((a) => (a.startsWith('{"hooks"') ? settingsShown(a) : a.includes('[callboard launch') ? '<briefing>' : a));
  const lines = [
    `  lane             workspace ${client}'s bubblewrap lane; every path it binds: callboard lanes show ${client}`,
    `  lane command     ${shownCommand(lane, { ...cmd, argv: harness }, bw.path)}`,
  ];
  if (!lane.binds.some((b) => b.source === 'client')) lines.push(`  lane cannot      ${credentialsNote(client)}`);
  for (const w of lane.warnings) lines.push(`  lane warning     ${w}`);
  return lines;
}

export function ensureExclude(root: string): void {
  const f = join(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']), 'info', 'exclude');
  const cur = existsSync(f) ? readFileSync(f, 'utf8') : '';
  if (!cur.split('\n').includes('.callboard-worktrees/')) appendFileSync(f, `${cur.endsWith('\n') || !cur ? '' : '\n'}.callboard-worktrees/\n`);
}

/**
 * What is at this path: whether it is a worktree of the repository, and the
 * branch checked out there, null when detached. Git goes on listing a
 * worktree whose directory something else has taken the place of, so what
 * counts is what git says from inside it. Where that fails, it is none.
 */
function checkedOutAt(repo: string, path: string): { listed: boolean; branch: string | null } {
  const none = { listed: false, branch: null };
  const real = realpathSync(path);
  const common = (cwd: string) => realpathSync(git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const listed = git(repo, ['worktree', 'list', '--porcelain']).split('\n')
    .some((l) => l.startsWith('worktree ') && existsSync(l.slice(9)) && realpathSync(l.slice(9)) === real);
  if (!listed) return none;
  try {
    // An empty directory is part of the checkout around it; another repository has a directory of its own.
    if (realpathSync(git(real, ['rev-parse', '--show-toplevel'])) !== real || common(real) !== common(repo)) return none;
    const head = git(real, ['rev-parse', '--symbolic-full-name', 'HEAD']);
    return { listed, branch: head.startsWith('refs/heads/') ? head.slice('refs/heads/'.length) : null };
  } catch {
    return none;
  }
}

/**
 * The first time a pair's author or reviewer starts at a path that exists
 * already, it must be a worktree of the task's repo on the task branch, or
 * detached for a reviewer: not another task's checkout, nor a directory of
 * something else. Later starts take it as the session left it, as in the
 * middle of a rebase.
 */
function checkPairWorktree(task: TaskRow, p: ParticipantRow): void {
  const { listed, branch } = checkedOutAt(task.repo, p.worktree);
  const refuse = (what: string) => {
    throw new Error(`the path already exists and ${what}; the ${p.role} works only in a worktree of its task's branch. Move it away, or finish the task that uses it, then start again`);
  };
  if (!listed) refuse(`is not a worktree of ${task.repo}`);
  if (branch === task.branch || (branch === null && p.role === 'reviewer')) return;
  refuse(branch ? `has branch ${branch} checked out, not ${task.branch}` : `has a detached HEAD, not branch ${task.branch}`);
}

/**
 * An existing path is a solo worker's own worktree only if an earlier launch
 * of this worker created it (recorded on the participant) and it is still a
 * worktree of the task's repo with the task branch checked out. Another
 * task's checkout (two branches can map to the same path, such as chore/x
 * and chore-x), a checkout the developer made there, even on the task
 * branch, or anything else is refused, with what is there instead.
 */
function checkWorkerWorktree(task: TaskRow, p: ParticipantRow): void {
  const { listed, branch } = checkedOutAt(task.repo, p.worktree);
  const refuse = (what: string) => {
    throw new Error(`the path already exists and ${what}; a worker works only in a worktree of its own on ${task.branch}. Move it away, or finish the task that uses it, then start again`);
  };
  if (!listed) refuse(`is not a worktree of ${task.repo}`);
  if (branch !== task.branch) refuse(branch ? `has branch ${branch} checked out, not ${task.branch}` : `has a detached HEAD, not branch ${task.branch}`);
  if (p.worktree_created !== 1) refuse(`has ${task.branch} checked out, but Callboard did not create it for ${p.id}`);
}

/**
 * Creates the participant's worktree if it is missing, and records whether
 * Callboard created it: callboard close removes only worktrees it created.
 */
export function prepareWorktree(db: DB, task: TaskRow, p: ParticipantRow, fetched?: string): string | null {
  if (existsSync(p.worktree)) {
    // A worker works only in its own worktree: never in whatever else sits at its path.
    if (p.role === 'worker') checkWorkerWorktree(task, p);
    else if (p.worktree_created === null) checkPairWorktree(task, p);
    // Present before this launch. A record from an earlier launch stands.
    run(db, 'UPDATE participants SET worktree_created = COALESCE(worktree_created, 0) WHERE id = ?', p.id);
    return null;
  }
  const root = repoRoot(task.repo);
  if (p.worktree.startsWith(join(root, '.callboard-worktrees'))) ensureExclude(root);
  const hasBranch = branchThere(task);
  // A new branch starts from the base as origin has it, fetched now (branchStart); given as a commit, so it tracks nothing.
  const below = hasBranch ? null : startPoint(db, task);
  const start = () => {
    if (below) return below;
    const at = branchStart(task.repo, task.base, { fetch: true, fetched });
    if (!at) throw new Error(`the base ${task.base} names no commit in ${task.repo}`);
    return at;
  };
  let note: string | null = null;
  if (p.role !== 'reviewer') {
    if (hasBranch) git(task.repo, ['worktree', 'add', p.worktree, task.branch]);
    else {
      const at = start();
      git(task.repo, ['worktree', 'add', '-b', task.branch, p.worktree, at.commit]);
      // One that starts before a task it is to build on moves onto its branch later.
      if (below) addMove(db, task.id, below.on, below.commit);
      else if (waitsOpen(db, task)) addMove(db, task.id, null, at.commit, true);
      note = `branch ${task.branch} started from ${at.text}`;
      logEvent(db, 'branch-started', `${task.branch} started from ${at.text}`, { task: task.id, participant: p.id });
    }
  } else {
    git(task.repo, ['worktree', 'add', '--detach', p.worktree, hasBranch ? task.branch : start().commit]);
  }
  run(db, 'UPDATE participants SET worktree_created = 1 WHERE id = ?', p.id);
  return note;
}

/** Distinguishes session names from different Callboard homes (launch IDs restart per home). */
function homeTag(): string {
  return createHash('sha256').update(resolve(callboardHome())).digest('hex').slice(0, 4);
}

const LIVE = ['requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous'];

export interface StartResult {
  participant: string;
  launch: number | null;
  outcome: string;
  /** The outcome without the command it ends with, which starts this role again: for work that has a command of its own to try it again. */
  why?: string;
  /** It waits, and only for a policy (the session limit): nothing is short, so launches the policy does not count may start. */
  waitsOnPolicy?: boolean;
}

export interface LaunchOpts {
  /** Start even when the machine is short of memory or at the session limit. */
  force?: boolean;
  /** What asked for the launch, as a waiting launch records it. */
  via?: 'start' | 'retry' | 'derive' | 'watcher';
  /**
   * Who asked for it. Omitted: whoever asked for the launch that waited,
   * when one did (the watcher starting it), else the developer.
   */
  by?: Requester;
}

/** A launch refused before it started anything; nothing it did is kept. */
class Refused extends Error {}
/** A launch its task's switches refuse (switchRefusal). */
class SwitchRefused extends Error {}
/** A launch whose workspace was renamed after it read it. */
class WorkspaceRenamed extends Error {}

/** Why a participant's harness cannot start with the task's switches, with what to do; null when it can. */
function switchRefusal(p: ParticipantRow, switches: ReturnType<typeof parseSwitches>, servers: CodexServers | 'not asked yet'): string | null {
  const problem = harnessSwitchProblem(p.harness, switches);
  if (problem) return `${problem}. Plan the ${p.role} with Claude: callboard plan ${p.task_id} --role ${p.role} --${p.role}-harness claude`;
  if (servers === 'not asked yet' || p.harness !== 'codex' || !needsCodexServers(switches)) return null;
  // The skills off changed between asking Codex and recording the launch: ask again.
  if (!servers) return `${p.task_id}'s skills off changed as the ${p.role} started; start it again: ${p.status === 'planned' ? `callboard start ${p.task_id} --role ${p.role}` : `callboard retry ${p.id}`}`;
  return codexServersProblem(switches, servers);
}

/** What Codex reported of its skills servers for a session (askCodexSkillServers), or null when it was not asked. */
type CodexServers = CodexSkillServer[] | { problem: string } | null;

/** Codex's skills servers for a participant's session, asked only when a skill off is one a server would serve. */
function codexServersFor(p: ParticipantRow, switches: ReturnType<typeof parseSwitches>, root: string): CodexServers {
  return p.harness === 'codex' && needsCodexServers(switches) ? askCodexSkillServers(p.profile, root, p.worktree) : null;
}

/**
 * The explicit Start: launches every planned role of the task, author first,
 * or only the named roles. A role that is not planned is reported, not
 * launched; retry relaunches a failed one. A role whose launch waits is
 * launched again, at once with --force.
 */
export function startTask(db: DB, adapter: TmuxAdapter, taskId: string, roles?: Role[], o: LaunchOpts = {}): StartResult[] {
  const out: StartResult[] = [];
  const closed = closedRefusal(db, taskId);
  if (closed) return [{ participant: taskId, launch: null, outcome: closed }];
  const parts = q.participantsOf(db, taskId);
  for (const role of roles ?? []) {
    if (!parts.some((p) => p.role === role)) out.push({ participant: `${taskId}.${role}`, launch: null, outcome: `not planned; run: callboard plan ${taskId} --role ${role}` });
  }
  for (const p of parts) {
    if (roles && !roles.includes(p.role)) continue;
    if (p.role === 'advisor') {
      out.push({ participant: p.id, launch: null, outcome: 'the advisor starts when a briefing is due; to start it now: callboard advisor restart' });
      continue;
    }
    if (p.role === 'writer') {
      out.push({ participant: p.id, launch: null, outcome: 'the writer starts when an input waits for it; to start it over: callboard writer restart' });
      continue;
    }
    if (p.status === 'external') out.push({ participant: p.id, launch: null, outcome: roles ? EXTERNAL : 'kept existing external participant' });
    else if (p.status !== 'planned' && !waitOf(db, p.id)) out.push({ participant: p.id, launch: null, outcome: `kept existing ${p.status} participant` });
    else out.push(launchParticipant(db, adapter, p, { via: 'start', ...o }));
  }
  return out;
}

const EXTERNAL = 'refused: external session recorded with callboard assign; Callboard does not launch it';

function closedRefusal(db: DB, taskId: string): string | null {
  const t = q.task(db, taskId);
  return t?.closed_at ? `refused: task ${taskId} is closed (${t.outcome}); reopen it first: callboard reopen ${taskId}` : null;
}

/** Why a workspace whose folders a rename has still to move starts nothing, or null. */
function renameLeft(db: DB, p: ParticipantRow): string | null {
  const r = pendingRename(db);
  return r && workspaceOfTask(db, q.task(db, p.task_id)!) === r.to ? `refused: ${renameLeftText(r)}. First ${RENAME_ACTION}` : null;
}

/** Whether the task's branch exists in its repository. */
const branchThere = (task: TaskRow) => gitOk(task.repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${task.branch}`]) !== null;

export function launchParticipant(db: DB, adapter: TmuxAdapter, p: ParticipantRow, o: LaunchOpts = {}): StartResult {
  if (p.status === 'external') return { participant: p.id, launch: null, outcome: EXTERNAL };
  // Before anything changes, so a launch that waits goes on waiting.
  const left = renameLeft(db, p);
  if (left) return { participant: p.id, launch: null, outcome: left };
  const closed = closedRefusal(db, p.task_id);
  if (closed) {
    dropWait(db, p.id);
    return { participant: p.id, launch: null, outcome: closed };
  }
  // Asked for by hand: the pause after a failed start is over, and so is its count.
  if (o.via !== 'watcher' && (waitOf(db, p.id)?.failures ?? 0) > 0) dropWait(db, p.id);
  const last = q.latestLaunch(db, p.id);
  const lost = last?.status === 'confirmed' && p.status === 'offline';
  /** A launch that does not go on, and would not on a later pass either: a wait left behind would be tried first on each pass, ahead of the rest. */
  const stop = (outcome: string, launch: number | null = null): StartResult => {
    dropWait(db, p.id);
    return { participant: p.id, launch, outcome };
  };
  if (last && !lost && LIVE.includes(last.status)) return stop(`refused: launch L${last.id} is ${last.status}; resolve it first`, last.id);
  // Before anything changes, and with --force too: while tmux cannot be asked, the role's last session may still run in
  // the worktree, and a launch would start a new tmux server beside its own. A later pass starts it.
  try {
    adapter.sessions();
    // What is recorded of that session may be older than tmux's answer: offline or failed, and still at work.
    const was = last?.adapter_ref ? adapter.status(last.adapter_ref) : null;
    if (last && was?.alive && was.launchId === last.id) {
      const then = lost ? "Callboard records that on the watcher's next pass" : `to end it, so that another can start: callboard launch abandon L${last.id}`;
      return stop(`refused: L${last.id}'s session ${last.adapter_ref} still runs; ${then}`, last.id);
    }
  } catch (e) {
    if (!(e instanceof TmuxTimeout)) throw e;
    const before = waitOf(db, p.id);
    const w = holdLaunch(db, p, before?.via ?? o.via ?? 'start', [`${TMUX_WAIT}${e.message}`], o.by ?? (before && requesterOf(before)) ?? { by: 'developer' });
    if (!before) logEvent(db, 'launch-waiting', `${p.role} waits to start: ${w.reason}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, launch: null, outcome: `waiting: ${w.reason}. Callboard starts it by itself once tmux answers, unless its session still runs` };
  }
  // The first launch since callboard resume carries its predecessor's note and unfinished prompts; read before that session is superseded.
  const resume = resumeFor({ db, adapter, out: () => {} }, p);
  // Any other relaunch: what the previous session took in and never finished is sent again to the new one.
  const owed = resume ? [] : owedOnRelaunch(db, p);
  if (last && lost) {
    // The confirmed session has exited; a new launch replaces it, and the empty tmux session it left goes.
    clearDeadPane({ db, adapter, out: () => {} }, last);
    run(db, "UPDATE launches SET status = 'superseded', resolved_at = ? WHERE id = ?", now(), last.id);
  }
  const failures = waitOf(db, p.id)?.failures ?? 0;
  // Nothing else ends the empty session a failed start left, once another launch replaces it.
  if (last && failures) clearDeadPane({ db, adapter, out: () => {} }, last);
  const chk = checkProfile(db, p);
  if (!chk.ok) {
    logEvent(db, 'launch-blocked', `${p.role}: ${chk.problem}`, { task: p.task_id, participant: p.id });
    return stop(`blocked: ${chk.problem}`);
  }
  const task = q.task(db, p.task_id)!;
  // Refused before the worktree is made; checked again, on the switches the launch takes, as it is recorded.
  const unswitchable = switchRefusal(p, parseSwitches(task), 'not asked yet');
  if (unswitchable) {
    logEvent(db, 'launch-blocked', `${p.role}: ${unswitchable}`, { task: p.task_id, participant: p.id });
    return stop(`blocked: ${unswitchable}`);
  }
  const pending = waitOf(db, p.id);
  const by: Requester = o.by ?? (pending && requesterOf(pending)) ?? { by: 'developer' };
  if (!o.force) {
    const g = launchGate(db, task);
    if (!g.ok) {
      const before = waitOf(db, p.id);
      const w = holdLaunch(db, p, before?.via ?? o.via ?? 'start', g.reasons.map((r) => r.text), by);
      if (!before) logEvent(db, 'launch-waiting', `${p.role} waits to start: ${w.reason}`, { task: p.task_id, participant: p.id });
      trackShortages(db);
      // As it stands in line, which the row just recorded gives it.
      const held = heldLaunch(db, p.id);
      return {
        participant: p.id, launch: null, waitsOnPolicy: onlyPolicy(g.reasons),
        outcome: `waiting: ${held && !held.gate.ok ? waitText([held]) : w.reason}. Callboard starts it by itself once ${startsOnce({ gate: g, until: null })} (the watcher must be running); to start it now: ${forceCommand(p)}`,
      };
    }
    // The watcher goes by the line itself (startWaiting); any other start joins it behind the launches that waited longer.
    const taken = o.via === 'watcher' ? null : placesTaken(db, p, task, g);
    if (taken) {
      const before = waitOf(db, p.id);
      holdLaunch(db, p, before?.via ?? o.via ?? 'start', [taken], by);
      if (!before) logEvent(db, 'launch-waiting', `${p.role} waits to start: ${taken}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: null, outcome: `waiting: ${taken}. Callboard starts it by itself once a place is free (the watcher must be running); to start it now: ${forceCommand(p)}` };
    }
  }
  // A new branch starts from origin's base, fetched first. Under the tick lock a slow origin holds only this launch: it waits, and a later pass starts it.
  let fetched: string | undefined;
  if (p.role !== 'advisor' && p.role !== 'writer' && !existsSync(p.worktree) && !branchThere(task)) {
    try {
      fetched = fetchBase(task.repo, task.base);
    } catch (e) {
      if (!(e instanceof GithubPending)) throw e;
      const before = waitOf(db, p.id);
      const w = holdLaunch(db, p, before?.via ?? o.via ?? 'start', [`${FETCH_WAIT}${task.base}, which has not answered yet`], by);
      if (!before) logEvent(db, 'launch-waiting', `${p.role} waits to start: ${w.reason}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: null, outcome: `waiting: ${w.reason}. Callboard starts it by itself once the fetch ends` };
    }
  }
  const waited = waitOf(db, p.id);
  if (waited) {
    dropWait(db, p.id);
    logEvent(db, 'launch-unwaited', `${p.role} waited since ${waited.since}; ${o.force ? 'started with --force' : waitsUntil(waited) ? `it waited until ${waitsUntil(waited)}` : waited.not_before ? 'its pause after a failed start is over' : 'there is room for it now'}`, { task: p.task_id, participant: p.id });
  }
  const readers = missingReaders(db, task);
  if (readers) {
    logEvent(db, 'launch-blocked', `${p.role}: ${readers}`, { task: p.task_id, participant: p.id });
    return { participant: p.id, launch: null, outcome: `blocked: ${readers}` };
  }
  const client = q.initiative(db, task.initiative_id)!.client;
  const laned = harnessLaned(db, client, p.harness);
  const agy = p.harness === 'agy';
  let bwrap = '';
  let keyring: { proxy: string; bus: string } | undefined;
  if (laned) {
    const bw = bwrapStatus();
    // agy reads its login from the keyring, which its lane reaches only through a proxy.
    const kr = agy ? keyringStatus() : null;
    const problem = 'problem' in bw ? bw.problem : kr && 'problem' in kr ? kr.problem : null;
    if (problem) {
      const why = laneBlocked(client, problem, p.harness);
      logEvent(db, 'launch-blocked', `${p.role}: ${why}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: null, outcome: `blocked: ${why}` };
    }
    if ('path' in bw) bwrap = bw.path;
    if (kr && 'proxy' in kr) keyring = kr;
    const why = scratchProblem(db, client);
    if (why) {
      logEvent(db, 'launch-blocked', `${p.role}: ${why}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: null, outcome: `blocked: ${why}` };
    }
  }
  // The advisor's directory is its own, or a checkout its briefing already made (src/advisor.ts); the writer's is its own (src/writer.ts).
  const advisor = p.role === 'advisor';
  const writer = p.role === 'writer';
  // What the start line says of a branch this launch created: where it started.
  let branchNote: string | null = null;
  try {
    if (advisor || writer) mkdirSync(p.worktree, { recursive: true });
    else branchNote = prepareWorktree(db, task, p, fetched);
  } catch (e) {
    return { participant: p.id, launch: null, outcome: `blocked: worktree ${p.worktree}: ${(e as Error).message.split('\n')[0]}` };
  }
  const r = launchIn(db, adapter, p, task, { laned, client, bwrap, keyring, by, resume, owed, failures });
  return branchNote ? { ...r, outcome: `${r.outcome}; ${branchNote}` } : r;
}

/** The rest of a launch, once its worktree is there: what launchParticipant returns after it made it. */
function launchIn(
  db: DB, adapter: TmuxAdapter, p: ParticipantRow, task: TaskRow,
  o: { laned: boolean; client: string; bwrap: string; keyring: { proxy: string; bus: string } | undefined; by: Requester; resume: ReturnType<typeof resumeFor>; owed: ReturnType<typeof owedOnRelaunch>; failures: number },
): StartResult {
  const { laned, client, bwrap, keyring, by, resume, owed, failures } = o;
  const agy = p.harness === 'agy';
  const advisor = p.role === 'advisor';
  const writer = p.role === 'writer';
  try {
    prepareTracked(db, task, p);
  } catch (e) {
    return { participant: p.id, launch: null, outcome: `blocked: tracked repository: ${(e as Error).message.split('\n')[0]}` };
  }
  // Codex and agy name their own sessions.
  const sessionId = p.harness === 'codex' || agy ? null : randomUUID();
  const tctx = taskCtx(db, task);
  const tmp = tmpdir();
  const text = advisor ? advisorLaunchText(db, p) : writer ? writerLaunchText(db, p) : briefing({ ...tctx, lane: laned ? { client } : null }, partCtx(p), resume?.ctx);
  const root = advisor || writer ? advisorRoot(p) : repoRoot(task.repo);
  // A scheduled run whose brief shows only the start of the last run's report reads the whole of it in a file.
  const previous = previousReport(db, task.id);
  // Asked before the transaction that records the launch, which then judges the switches it reads against the answer.
  const servers = codexServersFor(p, parseSwitches(task), root);
  // A briefing too long for the command line goes in a file the first prompt names.
  const inline = Buffer.byteLength(text) <= INLINE_BRIEFING_MAX;
  // Record intent before asking the adapter, so a restart can reconcile. A
  // command tmux could not send is refused here, and nothing is recorded.
  let made: { launchId: number; cmd: LaunchCommand; file: string | null; scratch: string | null };
  pausePoint('launch-prepared');
  try {
    made = tx(db, () => {
      // callboard start takes no tick lock, so a rename may have committed since this launch read its workspace and its lane.
      const as = one<{ client: string }>(db, 'SELECT i.client FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE p.id = ?', p.id);
      if (as?.client !== client) throw new WorkspaceRenamed(`workspace ${client} was renamed${as ? ` to ${as.client}` : ''} while this started, so nothing was started`);
      // Or it committed just before this read the workspace, and its folders are not all moved.
      if (renameHolds(db, client)) throw new WorkspaceRenamed(`${renameLeftText(pendingRename(db)!)}, so nothing was started`);
      // The switches are read in the transaction that records the launch, so a change either lands before it
      // and reaches this launch, or finds the launch recorded and is refused (setSwitches).
      const switches = parseSwitches(q.task(db, p.task_id)!);
      const refusal = switchRefusal(p, switches, servers);
      if (refusal) throw new SwitchRefused(refusal);
      const r = run(db, `INSERT INTO launches (participant_id, status, adapter_ref, harness_session, prefs, temp_dir, requested_by, requested_agent, requested_at, launcher, start_failures)
                         VALUES (?, 'requested', '', ?, ?, ?, ?, ?, ?, ?, ?)`,
        // A lane's temp files are in its scratch, recorded below once the session has its name.
        p.id, sessionId, renderPrefs(tctx.prefs, tctx), laned ? null : sessionTempDir(p.harness, tmp, p.worktree, sessionId), by.by, by.by === 'delegate' ? by.agent : null, now(), processMark(), failures);
      const ref = `cb${homeTag()}-${p.task_id.replaceAll('.', '-')}-${p.role}-L${r.lastId}`;
      // A task's session may write its repository's check records (callboard check); outside a lane, its harness's sandbox is told so.
      const checks = advisor || writer ? null : checksDirFor(root);
      const writableDirs = advisor ? advisorDirs(db, p) : checks ? [checks] : [];
      const readableDirs = writer ? writerReadDirs(db, p) : [];
      const readableFiles = previous ? [previous.file] : [];
      // In a lane, the advisor's directory or checkout and its case are bound like a worktree; its home is no repository.
      const extra = advisor
        ? { worktrees: [p.worktree], writable: writableDirs, repos: root === p.worktree ? [] : [root], session: ref }
        // The writer writes only its directory: the workspace's repositories and worktrees, and their git metadata, are read-only.
        : writer ? { worktrees: [p.worktree], repos: readableDirs, readOnly: true, session: ref }
        : { repos: [root], session: ref, readableFiles };
      // A laned session's /tmp and home: a directory of its own on disk, removed when the session ends.
      const scratch = laned ? scratchDir(db, client, ref) : null;
      const build = (f: string | null) => {
        const c = buildLaunch({
          launchId: r.lastId, participantId: p.id, taskId: p.task_id, harness: p.harness, model: p.model, permissionMode: p.permission_mode,
          worktree: p.worktree, repoRoot: root, profile: p.profile, sessionId,
          briefing: text, briefingFile: f, callboardBin: callboardBin(), callboardHome: callboardHome(), homeId: homeId(db), tmpDir: tmp, lane: laned, writableDirs, readableDirs, readableFiles,
          ...(advisor || writer ? {} : { checkBase: task.base }), switches, codexServers: Array.isArray(servers) ? servers : [],
        });
        if (!laned) return c;
        return inLane((agy ? agyLaneFor : laneFor)(db, client, { briefingFile: f, ...extra }), c, bwrap, keyring);
      };
      let file = inline ? null : briefingFile(r.lastId);
      let cmd = build(file);
      let problem = adapter.commandProblem(ref, cmd);
      // A lane's shell and arguments file lengthen the command a little: a briefing that just fit inline outside one goes in a file instead.
      if (problem && laned && !file) {
        file = briefingFile(r.lastId);
        cmd = build(file);
        problem = adapter.commandProblem(ref, cmd);
      }
      if (problem) throw new Refused(problem);
      run(db, 'UPDATE launches SET adapter_ref = ?, temp_dir = COALESCE(?, temp_dir) WHERE id = ?', ref, scratch, r.lastId);
      run(db, "UPDATE participants SET status = 'launching', verified = 0, adapter_ref = ?, harness_session = NULL, state = 'unknown' WHERE id = ?", ref, p.id);
      // The writer's session is its input's from the launch on, whether it starts now or after waiting for memory.
      if (writer) noteWriterLaunch(db, p, r.lastId);
      const how = file ? `; briefing (${Buffer.byteLength(text)} bytes) in ${file}` : '';
      const where = laned ? ` in workspace ${client}'s lane` : '';
      const off = switchesText(switches);
      const offText = off ? ` with ${off} off` : '';
      logEvent(db, 'launch-requested', `L${r.lastId} ${p.role} ${p.harness} under ${p.profile}${where}${offText} as ${ref}, requested by ${requesterText(by)}${how}`, { task: p.task_id, participant: p.id });
      if (resume) markResumed(db, p, r.lastId, resume);
      else if (owed.length) requeueOwed(db, p, r.lastId, owed);
      return { launchId: r.lastId, cmd, file, scratch };
    });
  } catch (e) {
    if (e instanceof WorkspaceRenamed) {
      // A standing seat has another ID now, and starts by itself.
      const task = q.task(db, p.task_id);
      return { participant: p.id, launch: null, why: `refused: ${e.message}`, outcome: `refused: ${e.message}${task ? `. Run it again: ${p.status === 'planned' ? `callboard start ${p.task_id} --role ${p.role}` : `callboard retry ${p.id}`}` : ''}` };
    }
    if (e instanceof SwitchRefused) {
      logEvent(db, 'launch-blocked', `${p.role}: ${e.message}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: null, outcome: `blocked: ${e.message}` };
    }
    if (!(e instanceof Refused)) throw e;
    const again = p.status === 'planned' ? `callboard start ${p.task_id} --role ${p.role}` : `callboard retry ${p.id}`;
    logEvent(db, 'launch-blocked', `${p.role}: ${e.message}`, { task: p.task_id, participant: p.id });
    const briefed = inline && !laned ? '' : ' (the briefing already goes in a file)';
    const why = `blocked: ${e.message}. Shorten those${briefed}`;
    return { participant: p.id, launch: null, why, outcome: `${why}, then run: ${again}` };
  }
  launching.add(made.launchId);
  try {
    return askForSession(db, adapter, p, text, made, previous);
  } finally {
    launching.delete(made.launchId);
  }
}

/** The launches this process has recorded and not yet had an answer on. */
const launching = new Set<number>();

/**
 * Whether the process that recorded a launch is still asking tmux for its
 * session. Until it has its answer, that there is no session says nothing.
 * This process's own marks are told by `launching`: its pid lives on after a
 * launch that ended.
 */
export function launcherRuns(l: LaunchRow): boolean {
  if (!l.launcher) return false;
  return parseInt(l.launcher, 10) === process.pid ? launching.has(l.id) : processRuns(l.launcher, Date.parse(l.requested_at));
}

/** Puts a whole new file in the place of one that another session of the task may be reading, which keeps the one it opened. */
function replaceFile(file: string, text: string, launchId: number): void {
  const tmp = `${file}.L${launchId}.tmp`;
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** Asks the adapter for a recorded launch's session, and records how that went. */
function askForSession(db: DB, adapter: TmuxAdapter, p: ParticipantRow, text: string, made: { launchId: number; cmd: LaunchCommand; file: string | null; scratch: string | null }, previous: { file: string; text: string } | null): StartResult {
  const { launchId, cmd, file, scratch } = made;
  const launch = one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', launchId)!;
  let tag: string;
  pausePoint('launch-recorded');
  try {
    if (file) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, text);
    }
    if (previous) replaceFile(previous.file, previous.text, launchId);
    if (scratch) makeScratch(cmd as LaneCommand);
    tag = adapter.launch(launch.adapter_ref, launchId, cmd);
  } catch (e) {
    const cause = (e as Error).message.split('\n')[0] ?? 'adapter error';
    if (e instanceof TmuxTimeout) {
      // It may be coming up, and would read its briefing file and write its scratch: the launch stays requested, which
      // refuses another, until a pass tmux answers finds the session or records that none started (reconcileLaunches).
      run(db, 'UPDATE launches SET launcher = NULL WHERE id = ?', launchId);
      logEvent(db, 'launch-unanswered', `L${launchId} ${p.role}: ${cause}; the next pass that tmux answers looks for ${launch.adapter_ref}`, { task: p.task_id, participant: p.id });
      return { participant: p.id, launch: launchId, outcome: `started ${launch.adapter_ref}, perhaps: ${cause}. Callboard looks for the session once tmux answers; do not start it again meanwhile` };
    }
    // The session never started, so nothing will read the briefing file or write its scratch.
    if (file) rmSync(file, { force: true });
    if (scratch) removeScratch(scratch);
    tx(db, () => {
      run(db, "UPDATE launches SET status = 'failed', cause = ?, resolved_at = ? WHERE id = ?", cause, now(), launchId);
      run(db, "UPDATE participants SET status = 'failed' WHERE id = ?", p.id);
      logEvent(db, 'launch-failed', `L${launchId} ${p.role}: ${cause}`, { task: p.task_id, participant: p.id });
      pauseStart(db, launchId);
    });
    return { participant: p.id, launch: launchId, outcome: `failed: ${cause}` };
  }
  crashPoint('after-launch', p.role);
  // Kept from the start: a watcher that looks for sessions at another place would take this one for gone.
  const place = unlessStuck(() => adapter.status(launch.adapter_ref)?.place, undefined) ?? null;
  tx(db, () => {
    run(db, "UPDATE launches SET status = 'started', started_at = ?, place = ? WHERE id = ?", now(), place, launchId);
    run(db, 'UPDATE participants SET adapter_tag = ? WHERE id = ?', tag, p.id);
  });
  return { participant: p.id, launch: launchId, outcome: `started ${launch.adapter_ref}; awaiting startup confirmation` };
}

/** Relaunch one role whose last launch failed. */
export function retryParticipant(db: DB, adapter: TmuxAdapter, participantId: string, o: LaunchOpts = {}): StartResult {
  const p = q.participant(db, participantId);
  if (!p) throw new Error(`no participant ${participantId}`);
  if (p.status === 'running') return { participant: p.id, launch: null, outcome: 'refused: participant is running' };
  return launchParticipant(db, adapter, p, { via: 'retry', ...o });
}

/**
 * The watcher's part: starts the oldest waiting launch once its thresholds
 * are met. One per pass, and none while another launch is still starting,
 * so the memory a new session takes shows before the next one is judged.
 * A shortage of the oldest holds them all; a session limit holds only the
 * launches it counts, its workspace's (heldLaunches gives the same order).
 * It never stops or closes anything to make room.
 */
export function startWaiting(c: Ctx): void {
  const waits = all<WaitRow>(c.db, 'SELECT * FROM launch_waits ORDER BY since, participant_id');
  if (!waits.length) return;
  if (one(c.db, "SELECT 1 FROM launches WHERE status IN ('requested', 'started')")) return;
  const full = new Set<string>();
  for (const w of waits) {
    const p = q.participant(c.db, w.participant_id);
    const task = p && q.task(c.db, p.task_id);
    // A role launched another way since, or a task closed: nothing waits any more.
    if (!p || !task || task.closed_at || p.status === 'external' || !['planned', 'failed', 'offline'].includes(p.status)) {
      dropWait(c.db, w.participant_id);
      continue;
    }
    // A parked task's roles keep their place in the queue, and start once it is resumed or the park is called off.
    if (deferring(task) || pausing(w)) continue;
    const client = workspaceOfTask(c.db, task);
    if (full.has(client) && !isStanding(c.db, task)) continue;
    if (renameHolds(c.db, client)) continue; // It keeps its place; the other workspaces' go on.
    const r = launchParticipant(c.db, c.adapter, p, { via: 'watcher' });
    if (r.waitsOnPolicy) {
      full.add(client);
      continue;
    }
    if (r.outcome.startsWith('waiting:')) return; // Oldest first: the rest wait behind it.
    logEvent(c.db, 'launch-resumed', `${p.role}: ${r.outcome}`, { task: p.task_id, participant: p.id });
    c.out(`${p.id}: ${r.outcome}`);
    return;
  }
}

/**
 * Stop a launch the developer, or the delegate that asked for it, has
 * judged bad, so the role can be retried. Only the role's latest launch:
 * an earlier one is already replaced, and abandoning it would mark the
 * role failed while its current session runs.
 */
export function abandonLaunch(db: DB, adapter: TmuxAdapter, launchId: number, by: Requester = { by: 'developer' }): string {
  const l = one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', launchId);
  if (!l) throw new Error(`no launch L${launchId}`);
  const latest = q.latestLaunch(db, l.participant_id)!;
  if (latest.id !== l.id) {
    throw new Error(`L${launchId} is not ${l.participant_id}'s current launch: L${latest.id} (${latest.status}) replaced it, so there is nothing to abandon. To give up L${latest.id}: callboard launch abandon L${latest.id}`);
  }
  const info = adapter.inspect(l.adapter_ref);
  const ours = !!info && info.launchId === launchId;
  // What the session left running in the background is stopped once it is killed (I104).
  const left = ours && info.alive ? leftRunning(adapter.sessions().get(l.adapter_ref)?.pid) : [];
  if (ours) adapter.kill(l.adapter_ref);
  const stopped = stopLeftRunning(left);
  const also = stopped.length ? `; ${stoppedText(stopped)}` : '';
  tx(db, () => {
    run(db, "UPDATE launches SET status = 'superseded', resolved_at = ? WHERE id = ?", now(), launchId);
    run(db, "UPDATE participants SET status = 'failed', verified = 0 WHERE id = ?", l.participant_id);
    dropWait(db, l.participant_id);
    const p = q.participant(db, l.participant_id)!;
    logEvent(db, 'launch-abandoned', `L${launchId} abandoned by ${requesterText(by)}${info ? '; session stopped' : ''}${also}`, { task: p.task_id, participant: p.id });
  });
  return `L${launchId} abandoned${also}`;
}

export function liveLaunches(db: DB): LaunchRow[] {
  return all<LaunchRow>(db, `SELECT * FROM launches WHERE status IN (${LIVE.map(() => '?').join(',')})`, ...LIVE);
}
