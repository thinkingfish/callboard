// The writer: one standing docs session per workspace that keeps the workspace's
// documentation current (docs/journal/2026-12-02-writer.md). It is organized
// like the advisor (src/advisor.ts): its participant lives in a task and an
// initiative of its own, whose lifecycle is 'writer', so it launches, reports
// hooks, counts usage, and keeps to its workspace's lane like every session,
// while the views of active work leave it out. Unlike the advisor it is never
// a pool: one participant per workspace, and at most one session.
//
// Its inputs wait in one queue, oldest first: ideas labeled docs in its
// workspace; drift, when a repository it tracks merges changes that docs cite;
// and the developer's requests (callboard writer ask). Each input gets a
// fresh session with only the writer's notes. For each, the writer either
// starts a docs task (Callboard files the idea, adds the task from it, plans
// it from the docs template, and starts it under the ready delegation's
// rules), or closes the input with the reason. It never edits docs itself.
// Once its turn ends after the decision, its notes are in: the session ends,
// and the next input starts a fresh one.
import { type Asked, askedItem } from './core/attention.ts';
import { execFileSync } from './spawn.ts';
import { closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import { TmuxTimeout } from './adapters/tmux.ts';
import { ensureAnswerHandoffs, eventState, sendHandoff, settleHandoffs, tookPrompt, typedHold, type Ctx } from './engine.ts';
import { launchParticipant, planTask, repoRoot, resolveProfile, startTask } from './launch.ts';
import { prefsFor } from './prefs.ts';
import { valueOf } from './core/prefs.ts';
import { callboardHome, expandHome } from './paths.ts';
import { dropWait, heldLaunch, waitOf, waitText } from './gate.ts';
import { laneOn, otherWorkspacesRepo, realPath } from './lanes.ts';
import { clearDeadPane } from './close.ts';
import { inWorkspace, renameHolds } from './renamemoves.ts';
import { within } from './core/lanes.ts';
import { ago, plural } from './view.ts';
import { addTracked, setReaders } from './docs.ts';
import { parseTrack } from './core/docs.ts';
import { getIdea, insertProposal, labelsOf, localTime } from './ideas.ts';
import { blockerText, ideaId } from './core/ideas.ts';
import { DOCS_LABEL } from './core/advisor.ts';
import { GithubUnanswered, githubStep } from './github.ts';
import { conflictWith, dropStaleNotices, noticeWaits, signalWaiting } from './rejected.ts';
import { SIGNAL_REJECTED } from './core/prompts.ts';
import { type BranchUse, branchFor, branchTaken, branchTask, branchUse, defaultBranch, nextTaskId } from './tasks.ts';
import { isTaskHeld, notReadyReason } from './queue.ts';
import { prSummary } from './prwatch.ts';
import { nameProblem, nameText, taskName } from './core/names.ts';
import {
  BRIEF_LIMIT, DOC_GLOBS, NOTE_LIMIT, REASON_LIMIT, REQUEST_LIMIT, TOPIC_LIMIT, WRITER_KINDS, WRITER_KIND_HEADING,
  citeNeedles, driftText, inputId, inputLine, isDocPath, isWriterKind, parseInputId, renderWriterMemory, writerBriefing,
  type Cite, type InputKind, type InputStatus, type WriterKind, type WriterNote,
} from './core/writer.ts';
import type { HarnessName } from './adapters/harness.ts';

/** A writer initiative's lifecycle: never 'active', so no view of active work lists it. */
export const WRITER_LIFECYCLE = 'writer';

/** How often each tracked repository is checked for drift. Callboard never fetches: it reads the refs as they are. */
export const DRIFT_EVERY_MS = 5 * 60_000;

/** How long an input may wait, or a session work on it, before attention flags it. */
export const WRITER_FLAG_AFTER_MS = 30 * 60_000;

/**
 * The wait after each session that failed to start: after the first, second,
 * and third. The fourth failure asks the developer. A start mostly fails on
 * what passes by itself, such as the network, and has decided nothing yet.
 */
export const START_BACKOFF_MS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];

const LIVE = ['requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous'];

export interface InputRow {
  id: number;
  client: string;
  kind: InputKind;
  idea_id: number | null;
  repo: string | null;
  from_rev: string | null;
  to_rev: string | null;
  text: string;
  status: InputStatus;
  reason: string | null;
  task_id: string | null;
  launch_id: number | null;
  created_at: string;
  started_at: string | null;
  decided_at: string | null;
  done_at: string | null;
  reopens: number;
  cancelled: number;
  start_failures: number;
  retry_at: string | null;
}

export interface WriterRepoRow {
  client: string;
  repo: string;
  why: 'merged' | 'added';
  task_id: string | null;
  since: string;
  checked_rev: string | null;
  checked_at: string | null;
  result: string | null;
  untracked_at: string | null;
}

interface NoteRow extends WriterNote {
  client: string;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
}

/** The workspace's writer initiative, task, and participant. */
export function writerIds(client: string): { initiative: string; task: string; participant: string } {
  const id = `writer-${client}`;
  return { initiative: id, task: id, participant: `${id}.writer` };
}

/** The writer's own directory: its working directory, where it drafts each docs task's brief. */
export function writerHome(client: string): string {
  return join(callboardHome(), 'writers', client);
}

/** The workspace's writer, if one was ever set up. */
export function writerOf(db: DB, client: string): ParticipantRow | undefined {
  const p = q.participant(db, writerIds(client).participant);
  return p?.role === 'writer' ? p : undefined;
}

/** The workspace a writer participant writes for, or null for any other participant. */
export function writerWorkspace(db: DB, p: ParticipantRow | undefined): string | null {
  if (!p || p.role !== 'writer') return null;
  const ini = one<{ client: string; lifecycle: string }>(db,
    'SELECT i.client, i.lifecycle FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', p.task_id);
  return ini?.lifecycle === WRITER_LIFECYCLE ? ini.client : null;
}

/** Whether the workspace has a writer: the writer preference, on the workspace's layer or globally. Off by default. */
export function writerOn(db: DB, client: string): boolean {
  return valueOf(prefsFor(db, { client }), 'writer') === 'on';
}

/** The harness and model the workspace's writer runs on: writer.harness and writer.model. */
export function writerSettings(db: DB, client: string): { harness: HarnessName; model: string } {
  const eff = prefsFor(db, { client });
  return { harness: (valueOf(eff, 'writer.harness') ?? 'codex') as HarnessName, model: valueOf(eff, 'writer.model') ?? '' };
}

/**
 * Sets up the workspace's writer (its initiative, task, and participant) the
 * first time it is needed, and brings its harness, model, and profile up to
 * date while it has no live session. Throws when the workspace cannot run one.
 */
export function ensureWriter(db: DB, client: string): ParticipantRow {
  const s = writerSettings(db, client);
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) throw new Error(prof.problem!);
  const ids = writerIds(client);
  const home = writerHome(client);
  const ini = q.initiative(db, ids.initiative);
  if (ini && ini.lifecycle !== WRITER_LIFECYCLE) throw new Error(`initiative ${ids.initiative} exists and is not the writer's; rename it to give workspace ${client} a writer`);
  const task = q.task(db, ids.task);
  if (task && task.initiative_id !== ids.initiative) throw new Error(`task ${ids.task} exists and is not the writer's; rename it to give workspace ${client} a writer`);
  const name = `${s.harness}-writer`;
  tx(db, () => {
    if (!ini) {
      run(db, 'INSERT INTO initiatives (id, name, client, goal, lifecycle, delivery, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        ids.initiative, `Writer for ${client}`, client, "Keep the workspace's documentation current", WRITER_LIFECYCLE, now());
      logEvent(db, 'writer', `writer set up for workspace ${client}`, { task: ids.task });
    }
    if (!task) {
      run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, 'writer', '', ?, ?)",
        ids.task, ids.initiative, home, `Writer for workspace ${client}`, now());
    }
    const p = q.participant(db, ids.participant);
    const live = !!liveLaunch(db, p);
    if (!p) {
      run(db, `INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, context_json, status)
               VALUES (?, ?, 'writer', ?, ?, '', ?, ?, ?, '[]', 'planned')`,
        ids.participant, ids.task, s.harness, s.model, home, name, prof.profile);
    } else if (!live && (p.harness !== s.harness || p.model !== s.model || p.profile !== prof.profile)) {
      run(db, 'UPDATE participants SET harness = ?, model = ?, agent_name = ?, profile = ? WHERE id = ?', s.harness, s.model, name, prof.profile, p.id);
      logEvent(db, 'writer', `writer ${p.id} now runs on ${s.harness}${s.model ? ` (model ${s.model})` : ''} under ${prof.profile}`, { task: ids.task, participant: p.id });
    }
  });
  return q.participant(db, ids.participant)!;
}

/**
 * The writer's session, while it runs. One that exited by itself (its launch
 * confirmed, the participant found offline) is not: it frees its place, so
 * a hold typed into it holds nothing and the next input's session replaces
 * it, as an exited advisor session does.
 */
function liveLaunch(db: DB, p: ParticipantRow | undefined): LaunchRow | undefined {
  const l = p ? q.latestLaunch(db, p.id) : undefined;
  if (!l || !LIVE.includes(l.status)) return undefined;
  return l.status === 'confirmed' && q.participant(db, p!.id)?.status === 'offline' ? undefined : l;
}

// ---------------------------------------------------------------- inputs

export function inputOf(db: DB, id: number): InputRow | undefined {
  return one<InputRow>(db, 'SELECT * FROM writer_inputs WHERE id = ?', id);
}

export function inputsOf(db: DB, client: string): InputRow[] {
  return all<InputRow>(db, 'SELECT * FROM writer_inputs WHERE client = ? ORDER BY id', client);
}

function addInput(db: DB, client: string, f: { kind: InputKind; text: string; idea?: number | null; repo?: string | null; from?: string | null; to?: string | null }): number {
  const r = run(db, "INSERT INTO writer_inputs (client, kind, idea_id, repo, from_rev, to_rev, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', ?)",
    client, f.kind, f.idea ?? null, f.repo ?? null, f.from ?? null, f.to ?? null, f.text, now());
  logEvent(db, 'writer-input', `${inputId(r.lastId)} for the writer of ${client}: ${f.kind === 'idea' ? `idea ${ideaId(f.idea!)}` : f.kind === 'drift' ? `drift in ${f.repo}` : 'your request'}`,
    { task: writerIds(client).task });
  return r.lastId;
}

function setInput(db: DB, i: InputRow, status: InputStatus, reason: string | null, extra: Partial<InputRow> = {}): void {
  const cols = Object.keys(extra);
  run(db, `UPDATE writer_inputs SET status = ?, reason = ?${cols.map((k) => `, ${k} = ?`).join('')} WHERE id = ?`,
    status, reason, ...cols.map((k) => (extra as Record<string, string | number | null>)[k]!), i.id);
  if (status !== i.status) logEvent(db, `writer-${status}`, `${inputId(i.id)}${reason ? `: ${reason}` : ''}`, { task: writerIds(i.client).task });
}

/** The developer's request to the writer: the next input, after those already waiting. */
export function requestDocs(db: DB, client: string, text: string): string {
  if (!q.client(db, client)) throw new Error(`no workspace ${client}`);
  const t = text.trim();
  if (!t) throw new Error('say what you want documented: callboard writer ask "<request>"');
  if (t.length > REQUEST_LIMIT) throw new Error(`the request is ${t.length} characters; keep it to ${REQUEST_LIMIT}, or make it an idea labeled ${DOCS_LABEL} with a brief`);
  const n = inWorkspace(db, { client }, () => addInput(db, client, { kind: 'request', text: t }));
  const ahead = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM writer_inputs WHERE client = ? AND status IN ('waiting', 'working') AND id < ?", client, n)!.n;
  const off = writerOn(db, client) ? '' : ` The writer is off for ${client}, so it waits until you turn it on: callboard pref set --workspace ${client} writer on`;
  return `${inputId(n)} queued for the writer of ${client}${ahead ? `, after ${plural(ahead, 'input')} ahead of it` : ''}. callboard writer status shows what it decides.${off}`;
}

// ---------------------------------------------------------------- what the writer tracks

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function gitOr(cwd: string, args: string[]): string | null {
  try {
    return git(cwd, args).trim() || null;
  } catch {
    return null;
  }
}

/**
 * The tip of a repository's default branch, as its refs show it now: the
 * local branch or origin's copy, whichever is ahead (origin's when they have
 * diverged). Callboard never fetches, so a merge shows once it is pulled or
 * fetched, as for merged tasks (src/merged.ts mergedInto).
 */
export function defaultTip(repo: string): { branch: string; sha: string } | null {
  const branch = defaultBranch(repo);
  const local = gitOr(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`]);
  const remote = gitOr(repo, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}^{commit}`]);
  if (!local && !remote) return null;
  if (!local || !remote || local === remote) return { branch, sha: (remote ?? local)! };
  return { branch, sha: isAncestor(repo, remote, local) ? local : remote };
}

function isAncestor(repo: string, a: string, b: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: repo, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function trackedOf(db: DB, client: string, withUntracked = false): WriterRepoRow[] {
  return all<WriterRepoRow>(db, `SELECT * FROM writer_repos WHERE client = ?${withUntracked ? '' : ' AND untracked_at IS NULL'} ORDER BY since, repo`, client);
}

/**
 * Tracks each repository of the workspace where a task's PR merged, from the
 * first such merge on: its baseline is the merge's first parent when the
 * repository has that commit, else its default branch's tip now. A
 * repository the developer untracked stays untracked.
 */
export function trackMerged(db: DB, client: string): string[] {
  const rows = all<{ id: string; repo: string; merge_commit: string | null; merged_at: string | null }>(db,
    `SELECT t.id, t.repo, p.merge_commit, COALESCE(p.merged_at, p.state_at, p.recorded_at) AS merged_at FROM prs p JOIN tasks t ON t.id = p.task_id
     JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? AND i.lifecycle NOT IN ('advisor', 'writer') AND p.state = 'MERGED'
     ORDER BY merged_at, t.id`, client);
  const added: string[] = [];
  for (const r of rows) {
    if (one(db, 'SELECT 1 FROM writer_repos WHERE client = ? AND repo = ?', client, r.repo)) continue;
    const parent = r.merge_commit ? gitOr(r.repo, ['rev-parse', '--verify', '--quiet', `${r.merge_commit}^1^{commit}`]) : null;
    const tip = defaultTip(r.repo);
    const base = parent ?? tip?.sha ?? null;
    run(db, "INSERT INTO writer_repos (client, repo, why, task_id, since, checked_rev, result) VALUES (?, ?, 'merged', ?, ?, ?, ?)",
      client, r.repo, r.id, r.merged_at ?? now(), base,
      parent ? `tracked from ${r.id}'s merge (checked from ${parent.slice(0, 10)}, before it)` : `tracked from ${r.id}'s merge (checked from ${base ? base.slice(0, 10) : 'its first commit found'})`);
    logEvent(db, 'writer-track', `${r.repo}: tracked for drift since ${r.id}'s PR merged there`, { task: writerIds(client).task });
    added.push(r.repo);
  }
  return added;
}

/** How a tracked repository's result starts while another workspace claims it. */
const CONFLICT_PREFIX = 'not checked: ';

/** The repositories that are the workspace's own: its initiatives' and its tasks'. */
function ownRepos(db: DB, client: string): string[] {
  return all<{ path: string }>(db,
    `SELECT r.path FROM repos r JOIN initiatives i ON i.id = r.initiative_id WHERE i.client = ?1 AND i.lifecycle NOT IN ('advisor', 'writer')
     UNION SELECT t.repo FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ?1 AND i.lifecycle NOT IN ('advisor', 'writer')`, client).map((r) => r.path);
}

/**
 * Why the writer of `workspace` may not read `repo`, a repository it tracks or
 * would: it is another workspace's (one of its initiatives' or tasks', or one
 * that workspace's writer tracks) and not one of this workspace's own. Null when
 * it may. Checked when tracking, and again at each use, since a repository
 * can be given to another workspace later.
 */
export function repoConflict(db: DB, client: string, repo: string): string | null {
  const real = realPath(repo);
  const canon = (x: string) => realPath(resolve(expandHome(x)));
  // Only the very repository is the workspace's own: a directory holding one of its checkouts can hold another workspace's too.
  if (ownRepos(db, client).some((x) => canon(x) === real)) return null;
  const lane = otherWorkspacesRepo(db, client, repo);
  if (lane) return lane;
  const overlaps = (x: string) => {
    const r = canon(x);
    return within(real, r) || within(r, real);
  };
  for (const { name } of all<{ name: string }>(db, 'SELECT name FROM clients WHERE name != ? ORDER BY name', client)) {
    const theirs = ownRepos(db, name).find(overlaps);
    if (theirs) return canon(theirs) === real ? `${repo} is workspace ${name}'s repository` : `${repo} overlaps workspace ${name}'s repository ${theirs}`;
    const t = all<{ repo: string }>(db, 'SELECT repo FROM writer_repos WHERE client = ? AND untracked_at IS NULL', name).find((x) => overlaps(x.repo));
    if (t) return canon(t.repo) === real ? `${repo} is tracked by workspace ${name}'s writer` : `${repo} overlaps ${t.repo}, which workspace ${name}'s writer tracks`;
  }
  return null;
}

/** The repositories the workspace's writer tracks that no other workspace claims: the ones it reads, and its lane binds. */
function liveTracked(db: DB, client: string): WriterRepoRow[] {
  return trackedOf(db, client).filter((r) => !repoConflict(db, client, r.repo));
}

/** The repositories that are the workspace's: its initiatives', its tasks', and those its writer tracks that no other workspace claims. */
export function workspaceRepos(db: DB, client: string): Set<string> {
  return new Set([...ownRepos(db, client), ...liveTracked(db, client).map((r) => r.repo)]);
}

function rootOf(path: string): string {
  return repoRoot(resolve(expandHome(path)));
}

/** callboard writer track <repo>: the developer adds a repository no task has changed. */
export function trackRepo(db: DB, client: string, path: string): string {
  if (!q.client(db, client)) throw new Error(`no workspace ${client}`);
  let repo: string;
  try {
    repo = rootOf(path);
  } catch {
    throw new Error(`${path} is not a git repository`);
  }
  // The writer reads only its workspace's repositories, and its lane binds each one it tracks.
  const other = repoConflict(db, client, repo);
  if (other) throw new Error(`${other}: workspace ${client}'s writer tracks only its own workspace's repositories`);
  const was = one<WriterRepoRow>(db, 'SELECT * FROM writer_repos WHERE client = ? AND repo = ?', client, repo);
  if (was && !was.untracked_at) return `${repo} is tracked already (${was.why === 'merged' ? `since ${was.task_id}'s PR merged there` : 'you added it'})`;
  const tip = defaultTip(repo);
  if (!tip) throw new Error(`${repo} has no default branch to check: no main, master, or origin HEAD`);
  inWorkspace(db, { client }, () => {
    run(db, `INSERT INTO writer_repos (client, repo, why, since, checked_rev, checked_at, result) VALUES (?, ?, 'added', ?, ?, ?, ?)
             ON CONFLICT(client, repo) DO UPDATE SET why = 'added', task_id = NULL, since = excluded.since, checked_rev = excluded.checked_rev,
             checked_at = excluded.checked_at, result = excluded.result, untracked_at = NULL`,
      client, repo, now(), tip.sha, now(), `tracked by you from ${tip.branch} at ${tip.sha.slice(0, 10)}`);
    logEvent(db, 'writer-track', `${repo}: tracked for drift by the developer, from ${tip.sha.slice(0, 10)}`, { task: writerIds(client).task });
  });
  return `${repo} is tracked for drift from ${tip.branch} at ${tip.sha.slice(0, 10)}: a change merged there that docs cite goes to the writer`;
}

/** callboard writer untrack <repo>: the developer stops the drift check there; a later merge does not track it again. */
export function untrackRepo(db: DB, client: string, path: string): string {
  let repo = resolve(expandHome(path));
  try {
    repo = rootOf(path);
  } catch {
    /* a repository that is gone can still be untracked by its path */
  }
  const was = one<WriterRepoRow>(db, 'SELECT * FROM writer_repos WHERE client = ? AND repo = ?', client, repo);
  if (!was || was.untracked_at) throw new Error(`the writer of ${client} does not track ${repo}; callboard writer status lists what it tracks`);
  const waiting = inWorkspace(db, { client }, () => {
    run(db, 'UPDATE writer_repos SET untracked_at = ? WHERE client = ? AND repo = ?', now(), client, repo);
    logEvent(db, 'writer-untrack', `${repo}: no longer tracked for drift, by the developer`, { task: writerIds(client).task });
    return run(db, "UPDATE writer_inputs SET status = 'closed', reason = 'you stopped tracking its repository', decided_at = ? WHERE client = ? AND kind = 'drift' AND repo = ? AND status = 'waiting'",
      now(), client, repo).changes;
  });
  return `${repo} is no longer tracked for drift; a later merge there does not track it again (callboard writer track ${repo} does)${waiting ? `. Its drift waiting for the writer is closed` : ''}`;
}

// ---------------------------------------------------------------- drift

/**
 * The docs among the workspace's tracked repositories that name a changed
 * file: by its path, or its distinctive file name. The changed repository is
 * read at its new tip, the others at their default branch's tip.
 */
function citingDocs(db: DB, client: string, repo: string, tip: string, changed: string[]): Cite[] {
  const needles = new Map<string, string[]>();
  for (const p of changed) for (const n of citeNeedles(p)) needles.set(n, [...(needles.get(n) ?? []), p]);
  if (!needles.size) return [];
  // Every changed path counts: git grep takes the names in batches, and only what the writer is shown is cut short (driftText).
  const keys = [...needles.keys()];
  const batches: string[][] = [];
  for (let k = 0; k < keys.length; k += GREP_BATCH) batches.push(keys.slice(k, k + GREP_BATCH));
  // Another workspace's repository is not read for this one, even as a place a doc could cite the change from.
  const where = [{ repo, rev: tip }, ...liveTracked(db, client).filter((r) => r.repo !== repo).map((r) => ({ repo: r.repo, rev: defaultTip(r.repo)?.sha ?? null }))];
  const out: Cite[] = [];
  for (const w of where) {
    if (!w.rev) continue;
    let hits = '';
    for (const b of batches) {
      try {
        hits += git(w.repo, ['grep', '-I', '-o', '-F', ...b.flatMap((n) => ['-e', n]), w.rev, '--', ...DOC_GLOBS]);
      } catch {
        /* git grep exits 1 when nothing matches */
      }
    }
    const byDoc = new Map<string, Set<string>>();
    for (const line of hits.split('\n')) {
      if (!line.startsWith(`${w.rev}:`)) continue;
      const rest = line.slice(w.rev.length + 1);
      const at = rest.indexOf(':');
      if (at < 0) continue;
      const doc = rest.slice(0, at);
      const hit = rest.slice(at + 1);
      for (const p of needles.get(hit) ?? []) byDoc.set(doc, (byDoc.get(doc) ?? new Set()).add(p));
    }
    for (const [doc, ps] of [...byDoc].sort(([a], [b]) => (a < b ? -1 : 1))) out.push({ repo: w.repo, doc, paths: [...ps].sort() });
  }
  return out;
}

/** How many file names one git grep looks for. */
const GREP_BATCH = 200;

/**
 * The paths a range changed, a rename as both its old and its new path: a doc
 * that names the old path is the one a rename leaves wrong.
 */
function changedPaths(repo: string, from: string, to: string): string[] {
  return [...new Set((gitOr(repo, ['diff', '--name-only', '--no-renames', from, to]) ?? '').split('\n').filter(Boolean))];
}

/**
 * Checks one tracked repository for drift: when its default branch moved,
 * and the change touches files that docs cite, the writer gets a drift input
 * (or the one waiting for the repository grows to the new tip). A change to
 * docs only, or to files no doc names, is checked and passed.
 */
export function checkDrift(db: DB, client: string, r: WriterRepoRow, force = false): string {
  const done = (result: string, rev: string | null = r.checked_rev) => {
    run(db, 'UPDATE writer_repos SET checked_rev = ?, checked_at = ?, result = ? WHERE client = ? AND repo = ?', rev, now(), result, client, r.repo);
    return result;
  };
  // Another workspace's repository now: Callboard reads nothing there for this writer, and says so until the developer settles it.
  const conflict = repoConflict(db, client, r.repo);
  if (conflict) {
    const result = `${CONFLICT_PREFIX}${conflict}`;
    return r.result === result ? result : done(result);
  }
  if (!force && r.checked_at && nowMs() - Date.parse(r.checked_at) < DRIFT_EVERY_MS && !r.result?.startsWith(CONFLICT_PREFIX)) return r.result ?? '';
  const tip = defaultTip(r.repo);
  if (!tip) return done('cannot check: it has no default branch (main, master, or origin HEAD)');
  if (!r.checked_rev) return done(`checked from ${tip.branch} at ${tip.sha.slice(0, 10)}`, tip.sha);
  // A result that said it could not check, or that another workspace claimed it, gives way once it is checked.
  const stale = !r.result || r.result.startsWith('cannot') || r.result.startsWith(CONFLICT_PREFIX);
  if (tip.sha === r.checked_rev) return done(stale ? `checked to ${tip.sha.slice(0, 10)}: nothing new` : r.result!);
  if (!gitOr(r.repo, ['rev-parse', '--verify', '--quiet', `${r.checked_rev}^{commit}`])) {
    return done(`checked from ${tip.sha.slice(0, 10)}: the commit last checked, ${r.checked_rev.slice(0, 10)}, is gone from the repository`, tip.sha);
  }
  const waiting = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND kind = 'drift' AND repo = ? AND status = 'waiting' ORDER BY id DESC LIMIT 1", client, r.repo);
  const from = waiting?.from_rev ?? r.checked_rev;
  const changed = changedPaths(r.repo, r.checked_rev, tip.sha);
  const code = changed.filter((p) => !isDocPath(p));
  if (!code.length) return done(`checked to ${tip.sha.slice(0, 10)}: only docs changed`, tip.sha);
  const cites = citingDocs(db, client, r.repo, tip.sha, code);
  if (!cites.length) return done(`checked to ${tip.sha.slice(0, 10)}: ${plural(code.length, 'file')} changed, and no doc names them`, tip.sha);
  // The text covers the whole range the writer is asked about: a waiting input's, grown to the new tip.
  const all = waiting ? changedPaths(r.repo, from, tip.sha).filter((p) => !isDocPath(p)) : code;
  const commits = (gitOr(r.repo, ['log', '--first-parent', '--format=%h %s', `${from}..${tip.sha}`]) ?? '').split('\n').filter(Boolean);
  const text = driftText({ repo: r.repo, branch: tip.branch, from, to: tip.sha, commits, changed: all, cites: waiting ? citingDocs(db, client, r.repo, tip.sha, all) : cites });
  if (waiting) {
    run(db, 'UPDATE writer_inputs SET to_rev = ?, text = ? WHERE id = ?', tip.sha, text, waiting.id);
    logEvent(db, 'writer-drift', `${inputId(waiting.id)} grows to ${tip.sha.slice(0, 10)} in ${r.repo}`, { task: writerIds(client).task });
    return done(`checked to ${tip.sha.slice(0, 10)}: drift, added to ${inputId(waiting.id)}`, tip.sha);
  }
  const n = addInput(db, client, { kind: 'drift', text, repo: r.repo, from, to: tip.sha });
  return done(`checked to ${tip.sha.slice(0, 10)}: drift, ${plural(cites.length, 'doc')} cite what changed (${inputId(n)})`, tip.sha);
}

// ---------------------------------------------------------------- the queue

/**
 * Each docs idea of the workspace the writer has not taken yet enters its
 * queue: labeled docs, proposed or open, needing nothing from the developer,
 * and with no task queued from it.
 */
export function collectIdeas(db: DB, client: string): number[] {
  const rows = all<{ id: number; title: string }>(db,
    `SELECT x.id, x.title FROM ideas x JOIN idea_labels l ON l.idea_id = x.id AND l.label = ?
     WHERE x.client = ? AND x.status IN ('proposed', 'open') AND x.blocker_kind = 'none'
       AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.idea = x.id)
       AND NOT EXISTS (SELECT 1 FROM writer_inputs w WHERE w.idea_id = x.id AND NOT (w.status = 'closed' AND w.reopens = 1))
     ORDER BY x.created_at, x.id`, DOCS_LABEL, client);
  return rows.map((x) => addInput(db, client, { kind: 'idea', idea: x.id, text: x.title }));
}

/**
 * Why an idea input no longer stands, or null while it does. The developer
 * took the idea elsewhere (queued a task from it, dropped it, marked it
 * done): the input is over. Or it stopped qualifying for now (the docs label
 * came off, or it needs something first): the input closes, and the idea
 * enters the queue again once it qualifies (reopens).
 */
export function ideaStop(db: DB, i: InputRow): { why: string; reopens: boolean } | null {
  if (i.kind !== 'idea' || !i.idea_id) return null;
  const x = getIdea(db, i.idea_id);
  if (!x) return { why: 'the idea is gone', reopens: false };
  const n = ideaId(x.id);
  const t = one<{ id: string }>(db, 'SELECT id FROM tasks WHERE idea = ? ORDER BY created_at LIMIT 1', x.id);
  if (t) return { why: `you queued ${t.id} from ${n}`, reopens: false };
  if (x.status === 'dropped') return { why: `you dropped ${n}`, reopens: false };
  if (x.status === 'done') return { why: `you marked ${n} done`, reopens: false };
  if (!labelsOf(db, x.id).includes(DOCS_LABEL)) return { why: `you took the ${DOCS_LABEL} label off ${n}; it comes back if you label it again`, reopens: true };
  if (x.blocker_kind !== 'none') return { why: `${n} ${blockerText(x.blocker_kind, x.blocker_ref, x.blocker)}; it comes back when it no longer does`, reopens: true };
  return null;
}

/** An idea input waiting or in progress closes when its idea no longer stands, saying why; the session on it learns at its next signal. */
function settleIdeas(db: DB, client: string): void {
  for (const i of all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND kind = 'idea' AND status IN ('waiting', 'working')", client)) {
    const stop = ideaStop(db, i);
    if (!stop) continue;
    if (i.status === 'working') cancelWorking(db, i, stop.why, stop.reopens);
    else setInput(db, i, 'closed', stop.why, { decided_at: now(), reopens: stop.reopens ? 1 : 0 });
  }
}

/**
 * Closes an input in progress that the writer did not decide (its idea no
 * longer stands). A session not started yet is called off. One that started
 * and has already ended its turn adds no more notes, so the input is done at
 * once and the queue moves on (a session the developer typed into stays
 * theirs: driveWriter starts nothing while it does); one still in its turn
 * holds the queue until the turn ends, as after a decision.
 */
function cancelWorking(db: DB, i: InputRow, why: string, reopens: boolean): void {
  const p = writerOf(db, i.client);
  const launch = launchFor(db, i);
  if (!launch && p) dropWait(db, p.id);
  const idle = !launch || !p || eventState(db, p).state === 'idle';
  setInput(db, i, 'closed', why, { decided_at: now(), reopens: reopens ? 1 : 0, cancelled: 1, ...(idle ? { done_at: now() } : {}) });
}

/**
 * The writer decided on an input whose idea no longer stands (the developer
 * took it elsewhere, or it stopped qualifying, before the decision was
 * read): the developer's reason and requeue rule win, by the same
 * cancellation the watcher makes. True when it was cancelled.
 */
function cancelIfStopped(c: Ctx, i: InputRow, what: string): boolean {
  const stop = ideaStop(c.db, i);
  if (!stop) return false;
  cancelWorking(c.db, i, stop.why, stop.reopens);
  c.out(`the writer of ${i.client} ${what} for ${inputId(i.id)}, and Callboard closed it instead: ${stop.why}`);
  return true;
}

/** Records that a session of the writer was given an input: kept after a restart gives the input to another. */
function servedBy(db: DB, launch: number, input: number): void {
  run(db, 'INSERT OR IGNORE INTO writer_sessions (launch_id, input_id) VALUES (?, ?)', launch, input);
}

/** The input a session of the writer was given, or null. */
export function inputOfLaunch(db: DB, launch: number): number | null {
  return one<{ input_id: number }>(db, 'SELECT input_id FROM writer_sessions WHERE launch_id = ?', launch)?.input_id ?? null;
}

/**
 * A launch of the writer is created (at once, or later when memory allows):
 * the input in progress is its session's from the start, so a question or a
 * note it sends before the next pass already belongs to that input.
 */
export function noteWriterLaunch(db: DB, p: ParticipantRow, launch: number): void {
  const client = writerWorkspace(db, p);
  if (!client) return;
  const i = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id LIMIT 1", client);
  if (!i) return;
  run(db, 'UPDATE writer_inputs SET launch_id = ?, reason = NULL WHERE id = ?', launch, i.id);
  servedBy(db, launch, i.id);
}

/**
 * A question the writer raised belongs to the input its session was given:
 * a fresh session for that input reads it and its answer, and a session for
 * another input does not.
 */
export function noteWriterQuestion(db: DB, p: ParticipantRow, questionId: number, launch: number | null): void {
  if (!writerWorkspace(db, p)) return;
  const l = launch ?? q.latestLaunch(db, p.id)?.id ?? null;
  const input = l === null ? null : inputOfLaunch(db, l);
  if (input !== null) run(db, 'INSERT OR IGNORE INTO writer_questions (question_id, input_id) VALUES (?, ?)', questionId, input);
}

/** The launch serving an input: the one recorded, or the writer's first since the input started. */
function launchFor(db: DB, i: InputRow): LaunchRow | undefined {
  if (i.launch_id) return one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', i.launch_id);
  if (!i.started_at) return undefined;
  return one<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? AND requested_at >= ? ORDER BY id LIMIT 1', writerIds(i.client).participant, i.started_at);
}

/**
 * Whether a launch failed before its session took its first prompt: nothing
 * was decided, noted, or asked in it. What it sent Callboard counts by
 * itself, whatever the harness's own records say.
 */
function neverStarted(db: DB, launch: LaunchRow): boolean {
  if (launch.status !== 'failed' || tookPrompt(db, launch)) return false;
  return !one(db, 'SELECT 1 FROM writer_memory_log WHERE launch_id = ?', launch.id)
    && !one(db, `SELECT 1 FROM writer_questions w JOIN questions x ON x.id = w.question_id JOIN writer_sessions s ON s.input_id = w.input_id
      WHERE s.launch_id = ? AND x.created_at >= ?`, launch.id, launch.requested_at);
}

/**
 * The input's session failed to start: the input waits, and a pass starts it
 * again once a growing pause is over; after the last pause it fails, which
 * asks the developer. The empty session the failed start left goes first:
 * nothing else ends it once another launch replaces it.
 */
function startFailed(c: Ctx, i: InputRow, launch: LaunchRow): void {
  const db = c.db;
  clearDeadPane(c, launch);
  const cause = launch.cause ?? 'no cause recorded';
  const wait = START_BACKOFF_MS[i.start_failures];
  if (wait === undefined) {
    return setInput(db, i, 'failed', `the writer's session L${launch.id} failed to start, as ${i.start_failures} before it did: ${cause}`, { decided_at: now() });
  }
  const at = new Date(nowMs() + wait).toISOString();
  setInput(db, i, 'waiting', `its session L${launch.id} failed to start: ${cause}; Callboard tries again at ${localTime(at)}, or now with callboard writer retry ${inputId(i.id)}`,
    { start_failures: i.start_failures + 1, retry_at: at, launch_id: null, started_at: null });
}

/** An input in progress fails when its session failed or exited before the writer decided; one whose session never started is tried again first. */
function checkWorking(c: Ctx, i: InputRow): void {
  const db = c.db;
  const p = writerOf(db, i.client);
  if (!p) return setInput(db, i, 'failed', 'the writer is gone');
  // It decided: its docs task waits for origin to answer (ingestSpool), whatever became of its session since.
  if (signalWaiting(db, p.id)) return;
  const launch = launchFor(db, i);
  if (!launch) {
    if (waitOf(db, p.id)) return; // Its launch waits for memory; the watcher starts it.
    return setInput(db, i, 'failed', `the writer's session never started${p.status === 'failed' ? '' : ` (it is ${p.status})`}`);
  }
  if (!i.launch_id) {
    run(db, 'UPDATE writer_inputs SET launch_id = ?, reason = NULL WHERE id = ?', launch.id, i.id);
    servedBy(db, launch.id, i.id);
  }
  if (neverStarted(db, launch)) return startFailed(c, i, launch);
  if (['failed', 'superseded', 'ended'].includes(launch.status)) {
    return setInput(db, i, 'failed', `the writer's session L${launch.id} ${launch.status === 'failed' ? 'failed' : launch.status === 'ended' ? 'was ended' : 'was abandoned'} before it decided${launch.cause ? `: ${launch.cause}` : ''}`);
  }
  if (launch.status === 'confirmed' && q.latestLaunch(db, p.id)?.id === launch.id && p.status === 'offline') {
    return setInput(db, i, 'failed', `the writer's session L${launch.id} exited before it decided`);
  }
  // Its turn ended with no decision and nothing asked of the developer: say so, and leave the session for them.
  const ev = eventState(db, p);
  const asked = one(db, "SELECT 1 FROM questions WHERE task_id = ? AND status = 'open'", p.task_id);
  // Not while it is still to be told that Callboard refused its decision: it gets another turn for that.
  const why = ev.state === 'idle' && !asked && !noticeWaits(db, p) && i.started_at && (ev.at ?? '') > i.started_at
    ? `it ended its turn without deciding; read it (attach) and tell it to decide, or start it over: callboard writer restart --workspace ${i.client}`
    : null;
  if ((i.reason ?? null) !== why) run(db, 'UPDATE writer_inputs SET reason = ? WHERE id = ?', why, i.id);
}

/** The decided input's session ended its turn after deciding, so its notes are in; or it is gone and can add none. */
function memoryDone(c: Ctx, i: InputRow): boolean {
  const p = writerOf(c.db, i.client);
  const launch = launchFor(c.db, i);
  const latest = p ? q.latestLaunch(c.db, p.id) : undefined;
  let done = !p || !launch || latest?.id !== launch.id || !LIVE.includes(launch.status) || ['offline', 'failed', 'ended'].includes(p.status);
  if (!done) {
    const ev = eventState(c.db, p!);
    // A decision is complete at the turn end after it. A cancellation is Callboard's, made at its own time, so a
    // turn end recorded with an earlier time (a hook ingested after it) is as good: the session is idle either way.
    done = ev.state === 'idle' && !!ev.at && (i.cancelled === 1 || ev.at >= (i.decided_at ?? ''));
  }
  if (done) {
    run(c.db, 'UPDATE writer_inputs SET done_at = ? WHERE id = ?', now(), i.id);
    logEvent(c.db, 'writer-done', `${inputId(i.id)}: the writer's turn ended after its decision`, { task: writerIds(i.client).task });
  }
  return done;
}

/** Ends the writer's current session at once: it is idle, or the developer said restart, so nothing is lost. */
function endSession(c: Ctx, p: ParticipantRow, launch: LaunchRow, why: string): void {
  const info = launch.adapter_ref ? c.adapter.inspect(launch.adapter_ref) : null;
  if (info && info.launchId === launch.id) c.adapter.kill(launch.adapter_ref);
  tx(c.db, () => {
    run(c.db, "UPDATE launches SET status = 'ended', cause = ?, resolved_at = ? WHERE id = ?", why, now(), launch.id);
    run(c.db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ?", now(), p.id);
    logEvent(c.db, 'session-ended', `L${launch.id} writer ${p.harness} ${launch.adapter_ref}: ${why}`, { task: p.task_id, participant: p.id });
  });
}

/**
 * With the writer turned off, an input whose session has not started yet
 * (it waits for memory) waits again, and its launch is called off; one whose
 * session started finishes.
 */
function holdUnstarted(db: DB, client: string): void {
  const p = writerOf(db, client);
  for (const i of all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id", client)) {
    if (launchFor(db, i)) continue;
    if (p) dropWait(db, p.id);
    setInput(db, i, 'waiting', `the writer is off for ${client}; it waits until you turn it on`, { started_at: null, launch_id: null });
  }
}

/** Starts a fresh session for the input: the old one, if any, ends first. One writer per workspace, so one session. */
function startFor(c: Ctx, client: string, i: InputRow): void {
  const db = c.db;
  // The old session ends before the writer's settings are brought up to date, which waits for no live session.
  const old = writerOf(db, client);
  const live = liveLaunch(db, old);
  if (old && live) endSession(c, old, live, `replaced by a fresh session for ${inputId(i.id)}`);
  // A session that exited by itself is retired here, as a relaunch retires it, before replanning takes away the sign that it exited.
  const last = old ? q.latestLaunch(db, old.id) : undefined;
  if (old && last && last.status === 'confirmed' && old.status === 'offline') {
    clearDeadPane(c, last);
    tx(db, () => {
      run(db, "UPDATE launches SET status = 'superseded', cause = ?, resolved_at = ? WHERE id = ?", `it had exited; replaced by a fresh session for ${inputId(i.id)}`, now(), last.id);
      logEvent(db, 'session-ended', `L${last.id} writer ${old.harness}: it had exited; replaced by a fresh session for ${inputId(i.id)}`, { task: old.task_id, participant: old.id });
    });
  }
  let p: ParticipantRow;
  try {
    p = ensureWriter(db, client);
  } catch (e) {
    return setInput(db, i, 'failed', `the writer cannot start: ${(e as Error).message}`, { decided_at: now() });
  }
  dropWait(db, p.id);
  const home = writerHome(client);
  mkdirSync(home, { recursive: true });
  const at = now();
  tx(db, () => {
    // Planned again: a launch that waits for memory is started by the watcher, which starts only planned, failed, or offline roles.
    run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", home, p.id);
    setInput(db, i, 'working', null, { started_at: at, launch_id: null, retry_at: null });
  });
  const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'watcher', by: { by: 'callboard' } });
  if (r.outcome.startsWith('started')) {
    run(db, 'UPDATE writer_inputs SET launch_id = ? WHERE id = ?', r.launch, i.id);
    if (r.launch) servedBy(db, r.launch, i.id);
    c.out(`the writer of ${client} takes ${inputId(i.id)} (${r.outcome})`);
    return;
  }
  if (r.outcome.startsWith('waiting:')) {
    run(db, 'UPDATE writer_inputs SET reason = ? WHERE id = ?', `its session ${r.outcome}`, i.id);
    return;
  }
  // tmux refused the session: as passing as a harness that exits at once. Any other outcome started nothing and does not pass by itself:
  // blocked by a setting, or refused while the last session still runs (r.launch is then that older launch).
  const failed = r.outcome.startsWith('failed:') && r.launch ? one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', r.launch) : undefined;
  if (failed && neverStarted(db, failed)) return startFailed(c, inputOf(db, i.id)!, failed);
  setInput(db, inputOf(db, i.id)!, 'failed', `the writer's launch was ${r.outcome}`, { decided_at: now() });
}

/** Types the developer's answers to the writer's questions into its session, when it is free; and records their receipts. */
function deliverAnswers(c: Ctx, client: string): void {
  const p = writerOf(c.db, client);
  const task = p ? q.task(c.db, p.task_id) : undefined;
  if (!p || !task) return;
  ensureAnswerHandoffs(c, task, []);
  settleHandoffs(c, task);
  dropStaleNotices(c.db, p);
  const live = liveLaunch(c.db, p);
  const served = live ? inputOfLaunch(c.db, live.id) : null;
  for (const h of all<HandoffRow>(c.db, "SELECT * FROM handoffs WHERE task_id = ? AND status = 'pending' ORDER BY id", task.id)) {
    // An answer goes only to the session on the input its question was asked for. Any other session
    // never gets it; a later session for that input reads it in its first prompt (writerLaunchText).
    const qid = h.kind === 'answer' ? Number(/^answer:Q(\d+)$/.exec(h.trigger_key)?.[1] ?? 0) : 0;
    const of = qid ? one<{ input_id: number }>(c.db, 'SELECT input_id FROM writer_questions WHERE question_id = ?', qid)?.input_id ?? null : null;
    if (of !== null && of !== served) {
      run(c.db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?",
        `superseded: Q${qid} was asked for ${inputId(of)}, which this session is not on; a session for ${inputId(of)} reads the answer in its first prompt`, h.id);
      logEvent(c.db, 'handoff-cancelled', `H${h.id}: the answer to Q${qid} is for ${inputId(of)}, not the writer's current session`, { task: task.id, participant: p.id });
      continue;
    }
    sendHandoff(c, task, h);
  }
}

/**
 * Moves one workspace's writer along. With the writer on: tracks the
 * repositories its tasks merged into, takes in docs ideas, and checks the
 * tracked repositories for drift. Then: an input in progress fails when its
 * session does; a decided one holds the session until its turn ends; with
 * none in progress, the oldest waiting input starts a fresh session, or holds
 * the queue while it pauses after a failed start, since the next would fail
 * the same way; and with nothing left, an idle session ends.
 */
export function driveWriter(c: Ctx, client: string): void {
  const db = c.db;
  const on = writerOn(db, client);
  if (on) {
    trackMerged(db, client);
    collectIdeas(db, client);
    for (const r of trackedOf(db, client)) {
      try {
        checkDrift(db, client, r);
      } catch (e) {
        run(db, 'UPDATE writer_repos SET checked_at = ?, result = ? WHERE client = ? AND repo = ?', now(), `cannot check: ${(e as Error).message.split('\n')[0]}`, client, r.repo);
      }
    }
  }
  settleIdeas(db, client);
  if (!on) holdUnstarted(db, client);
  for (const i of all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id", client)) checkWorking(c, i);
  for (const i of all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status IN ('tasked', 'closed') AND decided_at IS NOT NULL AND done_at IS NULL AND started_at IS NOT NULL ORDER BY id", client)) memoryDone(c, i);
  deliverAnswers(c, client);
  const busy = one<InputRow>(db, `SELECT * FROM writer_inputs WHERE client = ? AND (status = 'working'
    OR (status IN ('tasked', 'closed') AND started_at IS NOT NULL AND done_at IS NULL)) ORDER BY id LIMIT 1`, client);
  if (busy) return;
  const next = on ? one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'waiting' ORDER BY id LIMIT 1", client) : undefined;
  if (next?.retry_at && next.retry_at > now()) return;
  const p = writerOf(db, client);
  if (next) {
    // A session the developer is typing into stays theirs until they release it.
    const held = p && liveLaunch(db, p) ? typedHold(db, p) : null;
    if (held) {
      const why = `the writer's session is yours since ${held.at}; release it to hand it back: callboard release ${p!.id}`;
      if (next.reason !== why) run(db, 'UPDATE writer_inputs SET reason = ? WHERE id = ?', why, next.id);
      return;
    }
    // Nor is one replaced that is still to be told of a refused signal, or works on that: only it can send it again.
    if (p && liveLaunch(db, p) && (noticeWaits(db, p) || tellsRefusal(db, p))) return;
    startFor(c, client, next);
    return;
  }
  // Nothing left: an idle session ends, unless the developer is talking to it or it waits on them.
  const live = liveLaunch(db, p);
  if (!p || !live || live.status !== 'confirmed') return;
  if (typedHold(db, p) || q.openQuestions(db, p.task_id).length) return;
  if (one(db, "SELECT 1 FROM handoffs WHERE task_id = ? AND (status IN ('pending', 'sending', 'uncertain') OR (status = 'sent' AND received_at IS NULL))", p.task_id)) return;
  if (eventState(db, p).state !== 'idle') return;
  endSession(c, p, live, 'idle: no input waits');
}

/** Whether the last prompt the writer's session got is a refused signal's notice, and its turn on it goes on. */
function tellsRefusal(db: DB, p: ParticipantRow): boolean {
  const last = one<{ kind: string }>(db, "SELECT kind FROM handoffs WHERE to_participant = ? AND status IN ('sent', 'uncertain') AND launch_id = ? ORDER BY sending_at DESC, id DESC LIMIT 1", p.id, q.latestLaunch(db, p.id)?.id ?? 0);
  return last?.kind === SIGNAL_REJECTED && eventState(db, p).state !== 'idle';
}

/** Every workspace with a writer on, or with writer work still to finish: the watcher moves each one along. */
export function writers(c: Ctx): void {
  const clients = all<{ name: string }>(c.db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name)
    .filter((cl) => writerOn(c.db, cl) || !!one(c.db, `SELECT 1 FROM writer_inputs WHERE client = ? AND (status = 'working' OR (started_at IS NOT NULL AND done_at IS NULL AND status IN ('tasked', 'closed')))`, cl)
      || !!liveLaunch(c.db, writerOf(c.db, cl)));
  for (const client of clients) {
    if (renameHolds(c.db, client)) continue; // Its folder has still to move: a session now would make another.
    try {
      driveWriter(c, client);
    } catch (e) {
      if (e instanceof TmuxTimeout) throw e; // The pass stops here for sessions, and says so once.
      logEvent(c.db, 'error', `writer for ${client}: ${(e as Error).message}`);
      c.out(`error in the writer for ${client}: ${(e as Error).message}`);
    }
  }
}

// ---------------------------------------------------------------- signals

/** The launch a writer signal came from (CALLBOARD_LAUNCH in its session), or null when it does not say. */
export function launchOf(d: Record<string, unknown>): number | null {
  const v = d['launch'];
  if (v === undefined || v === null || v === '') return null;
  const n = Number(String(v).replace(/^L/, ''));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * The input the writer names, which this session serves: its workspace's, in
 * progress, and given to this session. A signal from a session that has
 * since ended (the developer restarted the writer, or a fresh session
 * replaced it) decides nothing, even for an input given again to the same
 * participant.
 */
function servedInput(db: DB, p: ParticipantRow | undefined, ref: unknown, what: string, launch: number | null = null): { i: InputRow; client: string } {
  const client = writerWorkspace(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a workspace's writer; ${p ? p.id : 'this session'} is not one`);
  const n = parseInputId(typeof ref === 'string' ? ref : undefined);
  const i = n === null ? undefined : inputOf(db, n);
  if (!i || i.client !== client) throw new Error(`${what}: the writer of ${client} has no input ${String(ref ?? '')}; callboard writer status lists them`);
  if (i.status !== 'working') throw new Error(`${what}: ${inputId(i.id)} is ${i.status}${i.task_id ? ` (${i.task_id})` : ''}${i.reason ? `: ${i.reason}` : ''}; it takes no decision now`);
  const latest = q.latestLaunch(db, p.id);
  if (launch !== null) {
    const l = one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ? AND participant_id = ?', launch, p.id);
    if (!l || !LIVE.includes(l.status) || latest?.id !== l.id) {
      throw new Error(`${what}: it came from the writer's session L${launch}, which has ended; ${inputId(i.id)} is another session's now`);
    }
    if (i.launch_id !== null && i.launch_id !== launch) throw new Error(`${what}: ${inputId(i.id)} belongs to another session of the writer`);
  } else if (i.launch_id && latest && i.launch_id !== latest.id) {
    throw new Error(`${what}: ${inputId(i.id)} belongs to an earlier session of the writer`);
  }
  return { i, client };
}

export interface TaskAsk {
  input: string;
  brief: string;
  repo: string;
  tracks: string[];
  readers: string[];
  initiative: string | null;
  title: string | null;
  name: string | null;
  branch: string | null;
}

interface Checked {
  i: InputRow;
  client: string;
  repo: string;
  tracks: { repo: string; rev: string | null; paths: string[] }[];
  readers: string[];
  initiative: string;
  title: string;
  name: string;
  brief: string;
  branch: string | null;
}

/** The writer's docs task as asked, checked against its workspace's lane: an error says what to fix. Run by the CLI first, and again at ingest. GithubUnanswered, thrown last, says that only origin is left to ask. */
export function checkTaskAsk(db: DB, p: ParticipantRow | undefined, a: TaskAsk, launch: number | null = null): Checked {
  const { i, client } = servedInput(db, p, a.input, 'writer task', launch);
  const stop = ideaStop(db, i);
  if (stop) throw new Error(`writer task: ${stop.why}, so ${inputId(i.id)} starts no docs task; Callboard closes it`);
  const brief = a.brief.trim();
  if (!brief) throw new Error('writer task: the brief is empty');
  if (Buffer.byteLength(brief) > BRIEF_LIMIT) throw new Error(`writer task: the brief is larger than ${BRIEF_LIMIT / 1024} KiB`);
  const readers = a.readers.map((r) => r.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (!readers.length) throw new Error('writer task: name each reader and what they want to do with --reader "<reader and goal>"; a docs task cannot start without one');
  const mine = workspaceRepos(db, client);
  const own = (path: string, flag: string) => {
    let root: string;
    try {
      root = rootOf(path);
    } catch {
      throw new Error(`writer task: ${flag} ${path} is not a git repository`);
    }
    if (!mine.has(root)) {
      throw new Error(`writer task: ${flag} ${path} is not one of workspace ${client}'s repositories. Ask the developer to add it: callboard ask --task ${writerIds(client).task} "may I track ${root}?" (they run callboard writer track ${root})`);
    }
    return root;
  };
  const repo = own(a.repo, '--repo');
  const tracks = a.tracks.map((spec) => {
    const t = parseTrack(spec);
    return { ...t, repo: own(t.repo, '--track') };
  });
  const idea = i.kind === 'idea' && i.idea_id ? getIdea(db, i.idea_id) : undefined;
  const actives = all<{ id: string }>(db, "SELECT id FROM initiatives WHERE client = ? AND lifecycle = 'active' ORDER BY created_at, id", client).map((r) => r.id);
  let initiative = a.initiative ?? null;
  if (initiative !== null && !actives.includes(initiative)) {
    throw new Error(`writer task: --initiative ${initiative} is not an active initiative of workspace ${client}; ${actives.length ? `one of ${actives.join(', ')}` : 'it has none'}`);
  }
  if (initiative === null && idea?.initiative && actives.includes(idea.initiative)) initiative = idea.initiative;
  if (initiative === null && actives.length === 1) initiative = actives[0]!;
  if (initiative === null) {
    throw new Error(`writer task: name the initiative the docs task belongs to with --initiative: ${actives.length ? `one of ${actives.join(', ')}` : `workspace ${client} has no active initiative; ask the developer which to use`}`);
  }
  const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(brief)?.[1] ?? '';
  const title = (a.title ?? idea?.title ?? heading).replace(/\s+/g, ' ').trim();
  if (!title) throw new Error('writer task: give the task a title with --title "<one line>", or start the brief with "# <title>"');
  if (title.length > 200) throw new Error('writer task: the title is one line of at most 200 characters');
  const name = nameText(a.name ?? '');
  if (a.name) {
    const problem = nameProblem(name);
    if (problem) throw new Error(`writer task: --name: ${problem}`);
  }
  // A docs task gets a branch of its own: never one a checkout, origin, or another task has, such as the default branch.
  let branch: string | null = null;
  if (a.branch !== null) {
    branch = a.branch.trim();
    if (!branch || gitOr(repo, ['check-ref-format', '--branch', branch]) === null) throw new Error(`writer task: --branch ${a.branch} is not a branch name`);
    const use = branchUse(repo, branch);
    const taken = branchTaken(db, repo, branch, use);
    if (taken) {
      const why = `writer task: --branch ${branch} exists already (${taken}); a docs task needs a new branch: leave out --branch, and Callboard picks a free one`;
      const task = branchTask(db, repo, branch);
      throw task ? conflictWith(db, client, task, why) : new Error(why);
    }
    const checkout = checkoutTaken(db, repo, branch);
    if (checkout) {
      const why = `writer task: --branch ${branch} would share a checkout: ${checkout.why}. Leave out --branch, and Callboard picks a free one`;
      throw checkout.task ? conflictWith(db, client, checkout.task, why) : new Error(why);
    }
    waitForOrigin(use, branch);
  }
  return { i, client, repo, tracks, readers, initiative, title, name, brief, branch };
}

/**
 * The writer starts a docs task for its input. Callboard files an idea
 * labeled docs for a drift or a request (an idea input is its own, accepted
 * if proposed), adds the task from it with the writer's brief, readers, and
 * tracked repositories, plans it from the docs template, and starts it when
 * it is [ready] and the memory gate allows, as a delegate with ready would.
 */
export function ingestWriterTask(c: Ctx, d: Record<string, unknown>): void {
  const db = c.db;
  const p = q.participant(db, String(d['participant'] ?? ''));
  const ask: TaskAsk = {
    input: String(d['input'] ?? ''), brief: String(d['brief'] ?? ''), repo: String(d['repo'] ?? ''),
    tracks: Array.isArray(d['tracks']) ? d['tracks'].map(String) : [], readers: Array.isArray(d['readers']) ? d['readers'].map(String) : [],
    initiative: d['initiative'] ? String(d['initiative']) : null, title: d['title'] ? String(d['title']) : null,
    name: d['name'] ? String(d['name']) : null, branch: d['branch'] ? String(d['branch']) : null,
  };
  const launch = launchOf(d);
  // The developer may have taken the idea elsewhere while the writer read it: the input closes, saying why, and nothing starts.
  const closeStopped = (i: InputRow): boolean => cancelIfStopped(c, i, 'asked for a docs task');
  const served = servedInput(db, p, ask.input, 'writer task', launch);
  if (closeStopped(served.i)) return;
  // Before anything is written: while origin has not said which branches it has, this throws GithubPending, and a later
  // pass takes the signal up again. One step, so that the names already asked about are not asked about again.
  const { k, id, branch } = githubStep(`writer-task:${inputId(served.i.id)}`, { what: `asking origin for a branch name for ${inputId(served.i.id)}'s docs task` }, () => {
    const k = checkTaskAsk(db, p, ask, launch);
    const id = nextTaskId(db, k.initiative);
    return { k, id, branch: k.branch ?? freeDocsBranch(db, k.repo, branchFor({ name: k.name, title: k.title }, id)) };
  });
  const by = p!.agent_name;
  const base = defaultBranch(k.repo);
  const what = k.i.kind === 'drift' ? `drift in ${k.i.repo}` : k.i.kind === 'request' ? 'your request' : 'its idea';
  const idea = tx(db, () => {
    // Checked again where nothing else can write: the input still in progress and this session's, its idea still standing.
    const now0 = servedInput(db, p, ask.input, 'writer task', launch).i;
    if (closeStopped(now0)) return null;
    let n = k.i.kind === 'idea' ? k.i.idea_id! : null;
    if (n !== null) {
      const x = getIdea(db, n);
      if (x?.status === 'proposed') {
        run(db, "UPDATE ideas SET status = 'open', updated_at = ? WHERE id = ?", now(), n);
        logEvent(db, 'idea', `${ideaId(n)} accepted by the writer ${by}, which queues a docs task from it`);
      }
    } else {
      n = insertProposal(db, k.client, { title: k.title, initiative: k.initiative, brief: k.brief, source: `filed by ${by} (writer, from ${inputId(k.i.id)}: ${what})` }, by, [DOCS_LABEL]);
      run(db, "UPDATE ideas SET status = 'open', updated_at = ? WHERE id = ?", now(), n);
      run(db, 'UPDATE writer_inputs SET idea_id = ? WHERE id = ?', n, k.i.id);
    }
    run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, base, title, name, origin, brief, created_at, template, idea, held_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'docs', ?, NULL)`, id, k.initiative, k.repo, branch, base, k.title, k.name, k.brief, now(), n);
    run(db, 'INSERT OR IGNORE INTO repos (initiative_id, path) VALUES (?, ?)', k.initiative, k.repo);
    addTracked(db, id, k.tracks);
    setReaders(db, id, k.readers);
    logEvent(db, 'idea', `${id} queued from ${ideaId(n)} by the writer ${by}`, { task: id });
    logEvent(db, 'writer-task', `${id} added by the writer ${by} for ${inputId(k.i.id)} (${what})`, { task: id });
    setInput(db, k.i, 'tasked', null, { task_id: id, decided_at: String(d['at'] ?? now()) });
    return n;
  });
  if (idea === null) return;
  const start = startDocsTask(c, id, by);
  logEvent(db, 'writer-task', `${id}: ${start}`, { task: id });
  c.out(`the writer of ${k.client} started docs task ${id} "${k.title}" from ${ideaId(idea)} for ${inputId(k.i.id)}: ${start}`);
}

/**
 * Why a new task on this branch would not get checkouts of its own, or null.
 * Planning names a session's worktree by the branch with each / made -, so
 * docs/x and docs-x share one; and a directory already there is used as it
 * is. The docs template's author and reviewer each need theirs.
 */
function checkoutTaken(db: DB, repo: string, branch: string): { task: string | null; why: string } | null {
  const slug = branch.replaceAll('/', '-');
  const other = all<{ id: string; branch: string }>(db, 'SELECT id, branch FROM tasks WHERE repo = ?', repo)
    .find((t) => t.branch !== branch && t.branch.replaceAll('/', '-') === slug);
  if (other) return { task: other.id, why: `${other.id}'s branch ${other.branch} has the same worktree directories` };
  let root: string;
  try {
    root = repoRoot(repo);
  } catch {
    return null;
  }
  for (const role of ['author', 'reviewer']) {
    const path = join(root, '.callboard-worktrees', `${slug}-${role}`);
    if (existsSync(path)) return { task: null, why: `${path} exists already` };
  }
  return null;
}

/** Throws GithubUnanswered for a branch nothing here has taken when origin gave no answer: only it knows of one never fetched here. */
function waitForOrigin(use: BranchUse, branch: string): void {
  if (use.unanswered) throw new GithubUnanswered(`whether origin has a branch ${branch} (${use.unanswered})`);
}

/** name, or name-2, name-3, ...: the first that no task, checkout, or origin has, and whose worktrees are free. */
function freeDocsBranch(db: DB, repo: string, name: string): string {
  for (let n = 1; n < 100; n++) {
    const b = n === 1 ? name : `${name}-${n}`;
    const use = branchUse(repo, b);
    if (branchTaken(db, repo, b, use) || checkoutTaken(db, repo, b)) continue;
    waitForOrigin(use, b);
    return b;
  }
  throw new Error(`writer task: ${name} and ${name}-2 to ${name}-99 are all taken in ${repo}; name a branch with --branch`);
}

/** Plans the docs task and starts it under the ready delegation's rules: only a [ready] task, and never past the memory gate. */
function startDocsTask(c: Ctx, taskId: string, by: string): string {
  try {
    planTask(c.db, taskId, { template: 'docs' });
  } catch (e) {
    return `queued, not planned: ${(e as Error).message.split('\n')[0]}. The developer plans it: callboard plan ${taskId}`;
  }
  const t = q.task(c.db, taskId)!;
  const why = notReadyReason(c.db, t);
  if (why) return `planned, not started: ${why}`;
  const results = startTask(c.db, c.adapter, taskId, undefined, { via: 'start', by: { by: 'delegate', agent: by } });
  return results.map((r) => `${r.participant}: ${r.outcome}`).join('; ');
}

/** The writer closes an input: nothing needs to change, for the reason it gives the developer. */
export function ingestWriterClose(c: Ctx, d: Record<string, unknown>): void {
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const because = String(d['because'] ?? '').replace(/\s+/g, ' ').trim();
  if (!because || because.length > REASON_LIMIT) throw new Error(`writer close: --because says why nothing needs to change, in one line of at most ${REASON_LIMIT} characters`);
  // Checked where nothing else can write, so a restart cannot give the input to another session in between.
  const i = tx(c.db, () => {
    const { i } = servedInput(c.db, p, d['input'], 'writer close', launchOf(d));
    if (cancelIfStopped(c, i, 'closed the input')) return null;
    setInput(c.db, i, 'closed', because, { decided_at: String(d['at'] ?? now()) });
    return i;
  });
  if (!i) return;
  c.out(`the writer of ${i.client} closed ${inputId(i.id)}: ${because}`);
}

export function ingestWriterMemory(c: Ctx, d: Record<string, unknown>): void {
  const db = c.db;
  const p = q.participant(db, String(d['participant'] ?? ''));
  const client = writerWorkspace(db, p);
  if (!p || !client) throw new Error("writer remember and forget come only from a workspace's writer");
  const because = String(d['because'] ?? '').trim();
  if (!because) throw new Error('writer memory: --because says what prompted the change');
  const at = String(d['at'] ?? now());
  // The input it was on: the one the sending session served, even after a restart gave the input to another.
  const launch = launchOf(d) ?? q.latestLaunch(db, p.id)?.id ?? null;
  const input = launch === null ? null : inputOfLaunch(db, launch);
  const replaces = d['replaces'] ? Number(/^N?(\d+)$/.exec(String(d['replaces']))?.[1]) : null;
  const old = replaces ? one<NoteRow>(db, 'SELECT * FROM writer_notes WHERE id = ? AND client = ? AND removed_at IS NULL', replaces, client) : undefined;
  if (replaces && !old) throw new Error(`writer memory: the writer of ${client} has no note N${String(d['replaces']).replace(/^N/, '')}`);
  const log = (noteId: number, act: string, before: string | null, after: string | null) =>
    run(db, 'INSERT INTO writer_memory_log (client, note_id, action, before, after, prompted_by, input_id, launch_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      client, noteId, act, before, after, because, input, launch, at);
  const show = (n: { kind: string; topic: string; text: string }) => `${n.kind} [${n.topic}] ${n.text}`;
  const action = String(d['action'] ?? '');
  if (action === 'forget') {
    if (!old) throw new Error('writer forget names the note to remove');
    tx(db, () => {
      run(db, 'UPDATE writer_notes SET removed_at = ?, updated_at = ? WHERE id = ?', at, at, old.id);
      log(old.id, 'remove', show(old), null);
    });
    logEvent(db, 'writer-memory', `N${old.id} removed: ${because}`, { task: p.task_id, participant: p.id });
    return;
  }
  if (action !== 'remember') throw new Error(`unknown writer memory action "${action}"`);
  const kind = String(d['note_kind'] ?? '');
  if (!isWriterKind(kind)) throw new Error(`writer remember: --kind is one of ${WRITER_KINDS.join(', ')}, not "${kind}"`);
  const topic = String(d['topic'] ?? '').trim();
  const text = String(d['text'] ?? '').trim();
  if (!topic || topic.length > TOPIC_LIMIT || topic.includes('\n')) throw new Error(`writer remember: --topic is one line of at most ${TOPIC_LIMIT} characters`);
  if (!text || text.length > NOTE_LIMIT) throw new Error(`writer remember: a note is at most ${NOTE_LIMIT} characters: one distilled fact about the docs, not a change's details`);
  const after = show({ kind, topic, text });
  if (old) {
    tx(db, () => {
      run(db, 'UPDATE writer_notes SET kind = ?, topic = ?, text = ?, updated_at = ? WHERE id = ?', kind, topic, text, at, old.id);
      log(old.id, 'change', show(old), after);
    });
    logEvent(db, 'writer-memory', `N${old.id} changed: ${because}`, { task: p.task_id, participant: p.id });
    return;
  }
  tx(db, () => {
    const r = run(db, 'INSERT INTO writer_notes (client, kind, topic, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', client, kind, topic, text, at, at);
    log(r.lastId, 'add', null, after);
  });
  logEvent(db, 'writer-memory', `note added (${kind} [${topic}]): ${because}`, { task: p.task_id, participant: p.id });
}

/** Whether a participant may send this writer signal at all: the CLI's first check, which ingest repeats. */
export function writerSignalProblem(db: DB, participant: string | undefined): string | null {
  if (!participant) return "only a workspace's writer runs this. To change what the writer does, tell it in its session, or: callboard writer ask \"<request>\"";
  return writerWorkspace(db, q.participant(db, participant)) ? null : "only a workspace's writer sends this; it is not yours to run";
}

// ---------------------------------------------------------------- memory

export function writerNotes(db: DB, client: string): WriterNote[] {
  return all<NoteRow>(db, 'SELECT * FROM writer_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client)
    .map((n) => ({ id: n.id, kind: n.kind as WriterKind, topic: n.topic, text: n.text }));
}

interface LogRow { id: number; note_id: number; action: string; before: string | null; after: string | null; prompted_by: string; input_id: number | null; at: string }

export function writerMemoryText(db: DB, client: string, log: boolean): string {
  const out = [`What the writer for ${client} remembers of its docs (it changes this itself; tell it what is wrong by talking to it):`, '', renderWriterMemory(writerNotes(db, client))];
  if (log) {
    const rows = all<LogRow>(db, 'SELECT * FROM writer_memory_log WHERE client = ? ORDER BY id', client);
    out.push('', `Changes (${rows.length}):`);
    for (const r of rows) {
      out.push(`${r.at.slice(0, 16).replace('T', ' ')}  N${r.note_id} ${r.action}${r.input_id ? ` (${inputId(r.input_id)})` : ''}: ${r.after ?? r.before}`);
      if (r.action === 'change') out.push(`    was: ${r.before}`);
      out.push(`    because: ${r.prompted_by}`);
    }
    if (!rows.length) out.push('None yet.');
  }
  return out.join('\n');
}

/** The memory and its log, for the console: newest change first. */
export function writerMemoryView(db: DB, client: string): {
  client: string; notes: { id: number; kind: WriterKind; heading: string; topic: string; text: string; updated: string }[];
  log: { id: number; note: number; action: string; before: string | null; after: string | null; because: string; input: string | null; at: string }[];
} {
  const notes = all<NoteRow>(db, 'SELECT * FROM writer_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client);
  return {
    client,
    notes: WRITER_KINDS.flatMap((k) => notes.filter((n) => n.kind === k).map((n) => ({ id: n.id, kind: k, heading: WRITER_KIND_HEADING[k], topic: n.topic, text: n.text, updated: n.updated_at }))),
    log: all<LogRow>(db, 'SELECT * FROM writer_memory_log WHERE client = ? ORDER BY id DESC', client).map((r) => ({
      id: r.id, note: r.note_id, action: r.action, before: r.before, after: r.after, because: r.prompted_by, input: r.input_id ? inputId(r.input_id) : null, at: r.at,
    })),
  };
}

// ---------------------------------------------------------------- the writer's first prompt

/** Where the docs task's brief is drafted for an input: in the writer's own directory. */
export function briefFile(client: string, n: number): string {
  return join(writerHome(client), `${inputId(n)}-brief.md`);
}

/** Where a docs task the writer started stands, in a few words. */
export function taskStage(db: DB, taskId: string): string {
  const t = q.task(db, taskId);
  if (!t) return 'deleted';
  const pr = q.pr(db, t.id);
  if (pr) return prSummary(db, pr)!;
  if (t.closed_at) return `closed${t.outcome ? ` (${t.outcome})` : ''}`;
  const parts = q.participantsOf(db, t.id);
  const wait = parts.map((p) => heldLaunch(db, p.id)).find(Boolean);
  if (wait) return `waiting to start: ${waitText([wait])}`;
  if (parts.some((p) => q.latestLaunch(db, p.id))) {
    const pred = q.lastPrediction(db, t.id);
    return pred ? `running: ${pred.reason}` : 'running';
  }
  if (isTaskHeld(t)) return `held by you (callboard task unhold ${t.id})`;
  const why = notReadyReason(db, t);
  if (why) return `not started: ${why.replace(`${t.id} is not [ready]: `, '')}`;
  return parts.length ? `planned, not started: callboard start ${t.id}` : `queued: callboard plan ${t.id}, then callboard start ${t.id}`;
}

/** The writer's first prompt, for launchParticipant: its notes, and the input this session decides. */
export function writerLaunchText(db: DB, p: ParticipantRow): string {
  const client = writerWorkspace(db, p)!;
  const i = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id LIMIT 1", client);
  const initiatives = all<{ id: string; name: string }>(db, "SELECT id, name FROM initiatives WHERE client = ? AND lifecycle = 'active' ORDER BY created_at, id", client)
    .map((x) => ({ ...x, repos: all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ? ORDER BY path', x.id).map((r) => r.path) }));
  const started = all<{ task_id: string }>(db, "SELECT task_id FROM writer_inputs WHERE client = ? AND task_id IS NOT NULL ORDER BY id DESC LIMIT 10", client)
    .map((r) => ({ task: r.task_id, title: q.task(db, r.task_id)?.title ?? '', stage: taskStage(db, r.task_id) }));
  let input = null;
  let asked: { id: number; question: string; answer: string | null }[] = [];
  if (i) {
    const x = i.idea_id && i.kind === 'idea' ? getIdea(db, i.idea_id) : undefined;
    input = {
      id: i.id, kind: i.kind, text: i.text, created: i.created_at, repo: i.repo,
      idea: x ? {
        id: ideaId(x.id), title: x.title, status: x.status, brief: x.brief, briefPath: x.brief_path, briefDoc: x.brief_path ? readBriefDoc(x.brief_path) : null,
        source: x.source, initiative: x.initiative,
        answers: all<{ question: string | null; answer: string }>(db, 'SELECT question, answer FROM idea_answers WHERE idea_id = ? ORDER BY at, id', x.id),
      } : null,
    };
    asked = all<{ id: number; text: string; answer: string | null; status: string }>(db,
      'SELECT x.id, x.text, x.answer, x.status FROM questions x JOIN writer_questions w ON w.question_id = x.id WHERE w.input_id = ? ORDER BY x.id', i.id)
      .map((x) => ({ id: x.id, question: x.text, answer: x.status === 'answered' ? (x.answer ?? '(answered in the terminal)') : null }));
  }
  const waiting = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM writer_inputs WHERE client = ? AND status = 'waiting'", client)!.n;
  mkdirSync(writerHome(client), { recursive: true });
  return writerBriefing({
    client, agentName: p.agent_name, worktree: p.worktree, ownTask: p.task_id, memory: writerNotes(db, client), input,
    briefFile: briefFile(client, i?.id ?? 0), initiatives, tracked: liveTracked(db, client).map((r) => ({ repo: r.repo, why: r.why === 'merged' ? `since ${r.task_id}'s PR merged there` : 'the developer added it' })),
    started, asked, waiting, lane: laneOn(db, client),
  });
}

/** The most of an idea's brief document the writer's prompt carries. */
const BRIEF_DOC_LIMIT = 64 * 1024;

/** An idea's brief document, read here for the writer, whose lane may not bind it. */
function readBriefDoc(path: string): { text: string; cut: boolean } | { problem: string } {
  let fd: number | null = null;
  try {
    // At most the limit and one byte more, so a large document costs the watcher no more than that.
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(BRIEF_DOC_LIMIT + 1);
    let n = 0;
    for (let got = -1; got !== 0 && n < buf.length; n += got) got = readSync(fd, buf, n, buf.length - n, n);
    if (n <= BRIEF_DOC_LIMIT) return { text: buf.subarray(0, n).toString('utf8'), cut: false };
    // Cut before a character the limit splits: the byte after the cut must not continue one.
    let end = BRIEF_DOC_LIMIT;
    while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
    return { text: buf.subarray(0, end).toString('utf8'), cut: true };
  } catch (e) {
    return { problem: (e as Error).message.split('\n')[0]! };
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** The repositories the writer's launch reads without asking: its workspace's. Codex reads them anyway; Claude Code gets Read rules. */
export function writerReadDirs(db: DB, p: ParticipantRow): string[] {
  const client = writerWorkspace(db, p);
  return client ? [...workspaceRepos(db, client)].sort() : [];
}

// ---------------------------------------------------------------- the developer's view and commands

/** Where an input stands, as status and the console show it. */
export function inputView(db: DB, i: InputRow): { id: string; kind: InputKind; status: InputStatus; line: string; idea: string | null; task: string | null; stage: string | null; reason: string | null; at: string } {
  const stage = i.task_id ? taskStage(db, i.task_id) : null;
  const idea = i.idea_id ? ideaId(i.idea_id) : null;
  return {
    id: inputId(i.id), kind: i.kind, status: i.status, idea, task: i.task_id, stage, reason: i.reason, at: localTime(i.created_at),
    line: inputLine({ id: i.id, kind: i.kind, status: i.status, text: i.text, idea, repo: i.repo, reason: i.reason, task: i.task_id, stage, at: localTime(i.created_at) }),
  };
}

/** Whether an input is finished: closed, failed, dismissed, or its docs task closed or has its PR. */
function finished(db: DB, i: InputRow): boolean {
  if (i.status === 'closed' || i.status === 'failed' || i.status === 'dismissed') return true;
  if (i.status !== 'tasked' || !i.task_id) return false;
  const t = q.task(db, i.task_id);
  return !t || !!t.closed_at || one<{ state: string | null }>(db, 'SELECT state FROM prs WHERE task_id = ?', t.id)?.state === 'MERGED';
}

/** The writer's session in a line: its state and what it serves. */
function sessionLine(c: Ctx, client: string): string {
  const db = c.db;
  const p = writerOf(db, client);
  if (!p) return 'no session yet: one starts when an input waits';
  const live = liveLaunch(db, p);
  if (!live) {
    const l = q.latestLaunch(db, p.id);
    return `${p.agent_name}: no session${l ? ` (last: L${l.id} ${l.status}${l.cause ? `, ${l.cause}` : ''})` : ''}; one starts when an input waits`;
  }
  const i = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND (status = 'working' OR (started_at IS NOT NULL AND done_at IS NULL AND status IN ('tasked', 'closed'))) ORDER BY id LIMIT 1", client);
  const what = i ? (i.status === 'working' ? `on ${inputId(i.id)}` : `updating its notes after ${inputId(i.id)}`) : 'with no input';
  const held = typedHold(db, p);
  return `${p.agent_name} (${p.id}): L${live.id} ${live.status}, ${p.state}, ${what}${held ? `; you typed into it at ${held.at} (callboard release ${p.id})` : ''}; attach: ${c.adapter.attachCommand(live.adapter_ref)}`;
}

/** callboard writer status: the session, the queue, the memory, what it tracks, and the tasks it started. */
export function writerStatusLines(c: Ctx, client: string): string[] {
  const db = c.db;
  const s = writerSettings(db, client);
  const on = writerOn(db, client);
  const out = [`Writer for workspace ${client}: ${s.harness}-writer on ${s.harness}${s.model ? ` (model ${s.model})` : ''}, one session at most; ` +
    (on ? 'on' : `off (to turn it on: callboard pref set --workspace ${client} writer on)`)];
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) out.push(`  cannot start: ${prof.problem}`);
  out.push(`  session: ${sessionLine(c, client)}`);
  const rows = inputsOf(db, client);
  const open = rows.filter((i) => !finished(db, i));
  const waiting = open.filter((i) => i.status === 'waiting').length;
  out.push(open.length ? `  queue (${plural(waiting, 'input')} waiting, oldest first; then what it decided and is following to the PR):` : '  queue: empty. Ask for docs: callboard writer ask "<request>"');
  for (const i of open) out.push(`    ${inputView(db, i).line}`);
  const done = rows.filter((i) => finished(db, i)).slice(-10);
  if (done.length) {
    out.push(`  decided (the last ${done.length} of ${rows.length - open.length}):`);
    for (const i of done) out.push(`    ${inputView(db, i).line}`);
  }
  const notes = writerNotes(db, client).length;
  const changes = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM writer_memory_log WHERE client = ?', client)!.n;
  out.push(`  memory: ${plural(notes, 'note')}, ${plural(changes, 'change')} (callboard writer memory --workspace ${client} [--log])`);
  const tracked = trackedOf(db, client, true);
  out.push(tracked.length ? '  tracks for drift:' : '  tracks for drift: nothing yet; each repository where a task of this workspace merges is tracked from then on (or: callboard writer track <repo>)');
  for (const r of tracked) {
    const why = r.untracked_at ? `untracked by you ${ago(r.untracked_at)} (callboard writer track ${r.repo} to track it again)`
      : r.why === 'merged' ? `since ${r.task_id}'s PR merged there` : 'you added it';
    out.push(`    ${r.repo}: ${why}${r.untracked_at ? '' : `; ${r.result ?? 'not checked yet'}${r.checked_at ? `, ${ago(r.checked_at)}` : ''}`}`);
  }
  return out;
}

/** The writer's part of the board: its session, queue, and what it tracks, for the console. */
export function writerView(c: Ctx, client: string): {
  client: string; on: boolean; agent: string; session: string; live: boolean;
  queue: ReturnType<typeof inputView>[]; decided: ReturnType<typeof inputView>[];
  /** Every input it started a docs task for, oldest first: decided ones too, however long ago. */
  started: ReturnType<typeof inputView>[];
  tracked: { repo: string; why: string; result: string | null; untracked: boolean }[]; notes: number;
} | null {
  const db = c.db;
  const on = writerOn(db, client);
  const rows = inputsOf(db, client);
  if (!on && !rows.length && !writerOf(db, client)) return null;
  const p = writerOf(db, client);
  return {
    client, on, agent: p?.agent_name ?? `${writerSettings(db, client).harness}-writer`, session: sessionLine(c, client), live: !!liveLaunch(db, p),
    queue: rows.filter((i) => !finished(db, i)).map((i) => inputView(db, i)),
    decided: rows.filter((i) => finished(db, i)).slice(-10).reverse().map((i) => inputView(db, i)),
    started: rows.filter((i) => i.task_id).map((i) => inputView(db, i)),
    tracked: trackedOf(db, client, true).map((r) => ({ repo: r.repo, why: r.why === 'merged' ? `since ${r.task_id}'s PR merged there` : 'you added it', result: r.result, untracked: !!r.untracked_at })),
    notes: writerNotes(db, client).length,
  };
}

/** The writer's input for an idea, if it took one: for the ideas view. */
export function inputForIdea(db: DB, n: number): ReturnType<typeof inputView> | null {
  const i = one<InputRow>(db, 'SELECT * FROM writer_inputs WHERE idea_id = ? ORDER BY id DESC LIMIT 1', n);
  return i ? inputView(db, i) : null;
}

/**
 * callboard writer restart: ends the writer's session. An input in progress
 * goes back to wait, oldest first, and starts again in a fresh session on
 * the next pass; so does one that failed, with retry. One paused after a
 * failed start starts at once.
 */
export function restartWriter(c: Ctx, client: string): string {
  const db = c.db;
  const p = writerOf(db, client);
  const live = liveLaunch(db, p);
  if (p && live) endSession(c, p, live, 'restarted by the developer');
  if (p) dropWait(db, p.id);
  const back = all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working'", client);
  for (const i of back) setInput(db, i, 'waiting', 'you restarted the writer; it starts again in a fresh session', { launch_id: null, started_at: null, start_failures: 0 });
  run(db, "UPDATE writer_inputs SET retry_at = NULL, start_failures = 0, reason = NULL WHERE client = ? AND status = 'waiting' AND retry_at IS NOT NULL", client);
  // A decided input whose notes may be missing: the session that would add them is gone.
  run(db, "UPDATE writer_inputs SET done_at = ? WHERE client = ? AND started_at IS NOT NULL AND done_at IS NULL AND status IN ('tasked', 'closed')", now(), client);
  driveWriter(c, client);
  const now2 = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id LIMIT 1", client);
  return [
    live ? `the writer's session L${live.id} ended` : 'the writer had no session',
    back.length ? `${back.map((i) => inputId(i.id)).join(', ')} went back to wait` : '',
    now2 ? `a fresh session takes ${inputId(now2.id)}` : writerOn(db, client) ? 'no input waits, so no session starts' : `the writer is off for ${client}, so no session starts`,
  ].filter(Boolean).join('; ');
}

function namedInput(db: DB, ref: string): InputRow {
  const n = parseInputId(ref);
  const i = n === null ? undefined : inputOf(db, n);
  if (!i) throw new Error(`no writer input ${ref}; callboard writer status lists them`);
  return i;
}

/** callboard writer retry W<n>: a failed input waits again, in its place by number; one paused after a failed start waits no longer. */
export function retryInput(db: DB, ref: string): string {
  const i = namedInput(db, ref);
  if (i.status !== 'failed' && !(i.status === 'waiting' && i.retry_at)) throw new Error(`${inputId(i.id)} is ${i.status}; only a failed input is retried`);
  setInput(db, i, 'waiting', null, { launch_id: null, started_at: null, decided_at: null, done_at: null, start_failures: 0, retry_at: null });
  return `${inputId(i.id)} waits for the writer again; it starts on the next pass when no other input is in progress`;
}

/** callboard writer dismiss W<n>: the developer leaves a failed input for good. The status and its event record the choice; nothing takes the input up again. */
export function dismissInput(db: DB, ref: string): string {
  const i = namedInput(db, ref);
  if (i.status !== 'failed') throw new Error(`${inputId(i.id)} is ${i.status}; only a failed input is dismissed`);
  setInput(db, i, 'dismissed', i.reason, { decided_at: now() });
  return `${inputId(i.id)} dismissed: the writer will not take it, and attention no longer lists it`;
}

/** Writer work that needs the developer, for attention: its questions, failed inputs, and an input that has stalled. */
export function writerItems(c: Ctx, client?: string): { key: string; kind: string; initiative: string; task: string; at: string | null; participant?: string; text: string; asks?: Asked; action: string; brief?: string }[] {
  const db = c.db;
  const out: ReturnType<typeof writerItems> = [];
  const clients = all<{ client: string }>(db, `SELECT DISTINCT client FROM writer_inputs UNION SELECT client FROM writer_repos UNION SELECT i.client FROM initiatives i WHERE i.lifecycle = 'writer'`)
    .map((r) => r.client).filter((cl) => !client || cl === client);
  for (const cl of clients) {
    const ids = writerIds(cl);
    const ini = `Writer for ${cl}`;
    const p = writerOf(db, cl);
    for (const qn of p ? q.openQuestions(db, p.task_id) : []) {
      const where = p!.adapter_ref ? `, or reply in ${c.adapter.attachCommand(p!.adapter_ref)} then: callboard answered Q${qn.id}` : '';
      out.push({
        key: `decision:Q${qn.id}`, kind: 'decision', initiative: ini, task: ids.task, at: qn.created_at, participant: p!.id,
        ...askedItem(`Q${qn.id} from the writer ${p!.agent_name} for workspace ${cl}, about the docs`, qn), brief: `Q${qn.id} from the writer of ${cl}; the question is in callboard attention`,
        action: `callboard answer Q${qn.id} "<answer>"${where}`,
      });
    }
    for (const i of all<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'failed' ORDER BY id", cl)) {
      out.push({
        key: `writer-failed:${inputId(i.id)}`, kind: 'writer-failed', initiative: ini, task: ids.task, at: i.decided_at ?? i.created_at, participant: p?.id,
        text: `The writer of ${cl} could not decide ${inputView(db, i).line.replace(/: failed: .*$/, '')}: ${i.reason}.`,
        action: `callboard writer retry ${inputId(i.id)}; or, if it needs no docs now: callboard writer dismiss ${inputId(i.id)}`,
      });
    }
    for (const r of all<WriterRepoRow>(db, 'SELECT * FROM writer_repos WHERE client = ? AND untracked_at IS NULL AND result LIKE ? ORDER BY repo', cl, `${CONFLICT_PREFIX}%`)) {
      out.push({
        key: `writer-repo:${cl}:${r.repo}`, kind: 'writer-repo', initiative: ini, task: ids.task, at: r.checked_at, participant: p?.id,
        text: `The writer of ${cl} tracks ${r.repo}, but ${r.result!.slice(CONFLICT_PREFIX.length)}: Callboard checks nothing there for it, and its session does not read it.`,
        action: `callboard writer untrack ${r.repo} --workspace ${cl}; or, if it is ${cl}'s, take it out of the other workspace's work`,
      });
    }
    const w = one<InputRow>(db, "SELECT * FROM writer_inputs WHERE client = ? AND status = 'working' ORDER BY id LIMIT 1", cl);
    if (w && (w.reason || (w.started_at && nowMs() - Date.parse(w.started_at) > WRITER_FLAG_AFTER_MS)) && !(p && q.openQuestions(db, p.task_id).length)) {
      out.push({
        key: `writer-waiting:${inputId(w.id)}`, kind: 'writer-waiting', initiative: ini, task: ids.task, at: w.started_at, participant: p?.id,
        text: `The writer of ${cl} has worked on ${inputId(w.id)} since ${ago(w.started_at)}${w.reason ? `: ${w.reason}` : ''}.`,
        action: `see it: callboard writer status --workspace ${cl}; to start it over: callboard writer restart --workspace ${cl}`,
      });
    }
  }
  return out;
}
