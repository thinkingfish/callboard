// The advisor: one standing session per client that reads each converged
// change cold and briefs the developer before the author drafts the PR body
// (docs/journal/2026-11-30-advisor-core.md). Its participant lives in a task
// of its own, in an initiative of its own (lifecycle 'advisor'), so it
// launches, reports hooks, counts usage, and keeps to its client's lane like
// every session, while the views of active work leave it out. Each briefing
// starts it fresh, with only its memory and that task's case: the change's
// details never carry over from one briefing to the next.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { type HandoffRow, type LaunchRow, type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import { deliverable, eventState, type Ctx } from './engine.ts';
import { launchParticipant, ensureExclude, repoRoot, resolveProfile, type StartResult } from './launch.ts';
import { prefsFor, prefsForTask } from './prefs.ts';
import { valueOf } from './core/prefs.ts';
import { callboardHome } from './paths.ts';
import { forkPoint } from './privacy.ts';
import { readThread } from './core/thread.ts';
import { dropWait, waitOf } from './gate.ts';
import { ago, plural } from './view.ts';
import {
  ANSWER_LIMIT, BRIEFING_LIMIT, MEMORY_KINDS, NOTE_LIMIT, QUESTION_LIMIT, SECTIONS, TOPIC_LIMIT,
  advisorAnswerPrompt, advisorBriefing, advisorQuestionPrompt, isMemoryKind, missingSections, renderMemory,
  sectionOf, sectionText, type BriefingNote, type CaseCtx, type MemoryKind, type Note, type SectionKey,
} from './core/advisor.ts';
import type { HarnessName } from './adapters/harness.ts';

/** An advisor initiative's lifecycle: never 'active', so no view of active work lists it. */
export const ADVISOR_LIFECYCLE = 'advisor';

export interface BriefingRow {
  id: number;
  task_id: string;
  round: number;
  commit_sha: string;
  client: string;
  status: 'queued' | 'briefing' | 'written' | 'failed' | 'off' | 'unchanged';
  reason: string | null;
  advisor: string | null;
  launch_id: number | null;
  case_dir: string | null;
  checkout: string | null;
  text: string | null;
  created_at: string;
  started_at: string | null;
  written_at: string | null;
  done_at: string | null;
  read_at: string | null;
  deleted_at: string | null;
}

export interface AdvisorQuestionRow {
  id: number;
  briefing_id: number;
  task_id: string;
  section: SectionKey;
  text: string;
  asked_by: string;
  asked_at: string;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
}

interface NoteRow extends Note {
  client: string;
  created_at: string;
  updated_at: string;
  removed_at: string | null;
}

/** The advisor's own initiative, task, and participant IDs for a client. */
export function advisorIds(client: string): { initiative: string; task: string; participant: string } {
  const id = `advisor-${client}`;
  return { initiative: id, task: id, participant: `${id}.advisor` };
}

/** The advisor's own directory: its working directory between briefings, and where it drafts each briefing. */
export function advisorHome(client: string): string {
  return join(callboardHome(), 'advisors', client);
}

/** The client's advisor participant, if one was ever set up. */
export function advisorOf(db: DB, client: string): ParticipantRow | undefined {
  const p = q.participant(db, advisorIds(client).participant);
  return p?.role === 'advisor' ? p : undefined;
}

/** The client an advisor participant advises, or null for any other participant. */
export function advisorClient(db: DB, p: ParticipantRow | undefined): string | null {
  if (!p || p.role !== 'advisor') return null;
  const ini = one<{ client: string; lifecycle: string }>(db,
    'SELECT i.client, i.lifecycle FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', p.task_id);
  return ini?.lifecycle === ADVISOR_LIFECYCLE ? ini.client : null;
}

export function clientOfTask(db: DB, taskId: string): string | null {
  return one<{ client: string }>(db, 'SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.id = ?', taskId)?.client ?? null;
}

/** The harness and model the client's advisor runs on: advisor.harness and advisor.model, on the client's layer or globally. */
export function advisorSettings(db: DB, client: string): { harness: HarnessName; model: string } {
  const eff = prefsFor(db, { client });
  return { harness: (valueOf(eff, 'advisor.harness') ?? 'codex') as HarnessName, model: valueOf(eff, 'advisor.model') ?? '' };
}

/** Whether the advisor briefs on this task: the advisor preference, by client, initiative, or globally. */
export function advisorOn(db: DB, task: TaskRow): boolean {
  return valueOf(prefsForTask(db, task), 'advisor') !== 'off';
}

const LIVE = ['requested', 'started', 'confirmed', 'unconfirmed', 'ambiguous'];

/**
 * Sets up the client's advisor (its initiative, task, and participant) the
 * first time a briefing needs it, and brings its harness, model, and
 * profile up to date while it has no live session. Throws when the client
 * cannot run one: no profile bound for its harness.
 */
export function ensureAdvisor(db: DB, client: string): ParticipantRow {
  const s = advisorSettings(db, client);
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) throw new Error(prof.problem!);
  const ids = advisorIds(client);
  const home = advisorHome(client);
  const ini = q.initiative(db, ids.initiative);
  if (ini && ini.lifecycle !== ADVISOR_LIFECYCLE) throw new Error(`initiative ${ids.initiative} exists and is not the advisor's; rename it to give client ${client} an advisor`);
  tx(db, () => {
    if (!ini) {
      run(db, 'INSERT INTO initiatives (id, name, client, goal, lifecycle, delivery, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)',
        ids.initiative, `Advisor for ${client}`, client, 'Brief the developer on each converged change', ADVISOR_LIFECYCLE, now());
      run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, ?, ?, 'advisor', '', ?, ?)",
        ids.task, ids.initiative, home, `Advisor for client ${client}`, now());
      logEvent(db, 'advisor', `advisor set up for client ${client}`, { task: ids.task });
    }
    const p = q.participant(db, ids.participant);
    const live = p && LIVE.includes(q.latestLaunch(db, p.id)?.status ?? '');
    if (!p) {
      run(db, `INSERT INTO participants (id, task_id, role, harness, model, permission_mode, worktree, agent_name, profile, context_json, status)
               VALUES (?, ?, 'advisor', ?, ?, '', ?, ?, ?, '[]', 'planned')`,
        ids.participant, ids.task, s.harness, s.model, home, `${s.harness}-advisor`, prof.profile);
    } else if (!live && (p.harness !== s.harness || p.model !== s.model || p.profile !== prof.profile)) {
      run(db, 'UPDATE participants SET harness = ?, model = ?, agent_name = ?, profile = ? WHERE id = ?', s.harness, s.model, `${s.harness}-advisor`, prof.profile, p.id);
      logEvent(db, 'advisor', `advisor for ${client} now runs on ${s.harness}${s.model ? ` (model ${s.model})` : ''} under ${prof.profile}`, { task: ids.task, participant: p.id });
    }
  });
  return q.participant(db, ids.participant)!;
}

// ---------------------------------------------------------------- briefings

export function briefingOf(db: DB, taskId: string, round: number): BriefingRow | undefined {
  return one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? AND round = ?', taskId, round);
}

/** The task's latest briefing. */
export function latestBriefing(db: DB, taskId: string): BriefingRow | undefined {
  return one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', taskId);
}

export function questionsOf(db: DB, briefingId: number): AdvisorQuestionRow[] {
  return all<AdvisorQuestionRow>(db, 'SELECT * FROM advisor_questions WHERE briefing_id = ? ORDER BY id', briefingId);
}

function setBriefing(db: DB, b: BriefingRow, status: BriefingRow['status'], reason: string | null, extra: Partial<BriefingRow> = {}): void {
  const cols = Object.keys(extra);
  run(db, `UPDATE briefings SET status = ?, reason = ?${cols.map((k) => `, ${k} = ?`).join('')} WHERE id = ?`,
    status, reason, ...cols.map((k) => (extra as Record<string, string | number | null>)[k]!), b.id);
  if (status !== b.status) logEvent(db, `briefing-${status}`, `briefing B${b.id} on round ${b.round}${reason ? `: ${reason}` : ''}`, { task: b.task_id });
}

/**
 * Where the briefing on this convergence stands, for the author's PR-body
 * prompt: 'wait' while the advisor works on it, else what to tell the
 * author. The first call records the briefing as due; every call moves the
 * client's advisor along, so a briefing that cannot start says so in the
 * same pass.
 */
export function briefingGate(c: Ctx, task: TaskRow, round: { n: number; commit: string }): BriefingNote | 'wait' {
  let b = briefingOf(c.db, task.id, round.n);
  if (!b) {
    const client = clientOfTask(c.db, task.id)!;
    const on = advisorOn(c.db, task);
    const same = on ? journalOnlySince(c.db, task, round.commit) : null;
    const [status, reason] = !on ? ['off', 'the advisor is turned off for this work'] : same ? ['unchanged', same] : ['queued', null];
    run(c.db, 'INSERT OR IGNORE INTO briefings (task_id, round, commit_sha, client, status, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      task.id, round.n, round.commit, client, status, reason, now());
    logEvent(c.db, `briefing-${status}`, `${status === 'queued' ? 'briefing due' : 'no briefing'} on round ${round.n} (${round.commit.slice(0, 10)})${reason ? `: ${reason}` : ''}`, { task: task.id });
    b = briefingOf(c.db, task.id, round.n)!;
  }
  if (b.status === 'queued' || b.status === 'briefing') {
    driveAdvisor(c, b.client);
    b = briefingOf(c.db, task.id, round.n)!;
  }
  return noteOf(b);
}

/**
 * Why a convergence needs no briefing of its own: everything it changed
 * since the task's last written briefing is in the engineering journal,
 * such as the PR number added after the PR opened. Null when there is no
 * earlier briefing, or anything else changed.
 */
function journalOnlySince(db: DB, task: TaskRow, commit: string): string | null {
  const prev = one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' ORDER BY round DESC LIMIT 1", task.id);
  if (!prev) return null;
  let files: string[];
  try {
    files = git(task.repo, ['diff', '--name-only', prev.commit_sha, commit]).split('\n').filter(Boolean);
  } catch {
    return null;
  }
  if (!files.every((f) => f.startsWith('docs/journal/'))) return null;
  return `only the engineering journal changed since the briefing on round ${prev.round}${files.length ? '' : ' (nothing changed)'}`;
}

/** A briefing's state as the author's prompt tells it, or 'wait' while it is coming. */
export function noteOf(b: BriefingRow): BriefingNote | 'wait' {
  if (b.status === 'written') return { kind: 'ready', collaborators: b.text ? sectionText(b.text, 'collaborators') : null };
  if (b.status === 'failed' || b.status === 'off' || b.status === 'unchanged') return { kind: 'none', reason: b.reason ?? b.status };
  return 'wait';
}

/** Every client with a briefing still to start, write, or finish: the watcher moves each one's advisor along. */
export function advise(c: Ctx): void {
  const clients = all<{ client: string }>(c.db,
    "SELECT DISTINCT client FROM briefings WHERE status IN ('queued', 'briefing') OR (status = 'written' AND done_at IS NULL AND deleted_at IS NULL) ORDER BY client");
  for (const { client } of clients) {
    try {
      driveAdvisor(c, client);
    } catch (e) {
      logEvent(c.db, 'error', `advisor for ${client}: ${(e as Error).message}`);
      c.out(`error in the advisor for ${client}: ${(e as Error).message}`);
    }
  }
}

/** The launch serving a briefing: the advisor's first launch since the briefing started. */
function launchFor(db: DB, b: BriefingRow): LaunchRow | undefined {
  if (!b.advisor || !b.started_at) return undefined;
  if (b.launch_id) return one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', b.launch_id);
  return one<LaunchRow>(db, 'SELECT * FROM launches WHERE participant_id = ? AND requested_at >= ? ORDER BY id LIMIT 1', b.advisor, b.started_at);
}

/**
 * One client's advisor works on one briefing at a time, in the order they
 * came due. The one in progress fails when its session does; a written one
 * holds the advisor until its turn ends, which is when its memory updates
 * are in; then the next due briefing starts a fresh session.
 */
export function driveAdvisor(c: Ctx, client: string): void {
  const db = c.db;
  const cur = one<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id LIMIT 1", client);
  if (cur) {
    if (!checkInProgress(c, cur)) return;
  }
  const written = one<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'written' AND done_at IS NULL AND deleted_at IS NULL ORDER BY id LIMIT 1", client);
  if (written && !memoryDone(c, written)) return;
  for (;;) {
    const next = one<BriefingRow>(db, "SELECT * FROM briefings WHERE client = ? AND status = 'queued' ORDER BY id LIMIT 1", client);
    if (!next) return;
    // A briefing that could not start fails at once, and the next one gets its turn.
    if (startBriefing(c, next) !== 'failed') return;
  }
}

/** Whether the advisor is free of the briefing in progress: it failed, or it was written. */
function checkInProgress(c: Ctx, b: BriefingRow): boolean {
  const db = c.db;
  const task = q.task(db, b.task_id);
  if (!task || task.closed_at) {
    setBriefing(db, b, 'failed', 'the task closed');
    return true;
  }
  const p = b.advisor ? q.participant(db, b.advisor) : undefined;
  if (!p) {
    setBriefing(db, b, 'failed', 'the advisor is gone');
    return true;
  }
  const launch = launchFor(db, b);
  if (!launch) {
    if (waitOf(db, p.id)) return false; // Its launch waits for memory; the watcher starts it.
    setBriefing(db, b, 'failed', `the advisor's session never started${p.status === 'failed' ? '' : ` (it is ${p.status})`}`);
    return true;
  }
  if (!b.launch_id) run(db, 'UPDATE briefings SET launch_id = ?, reason = NULL WHERE id = ?', launch.id, b.id);
  if (['failed', 'superseded', 'ended'].includes(launch.status)) {
    setBriefing(db, b, 'failed', `the advisor's session L${launch.id} ${launch.status === 'failed' ? 'failed' : launch.status === 'ended' ? 'was ended' : 'was abandoned'}${launch.cause ? `: ${launch.cause}` : ''}`);
    return true;
  }
  if (launch.status === 'confirmed' && q.latestLaunch(db, p.id)?.id === launch.id && p.status === 'offline') {
    setBriefing(db, b, 'failed', `the advisor's session L${launch.id} exited before it wrote the briefing`);
    return true;
  }
  return false;
}

/**
 * The written briefing's session ended its turn after writing it, so its
 * memory updates for it are in, or the session is gone and can add none.
 */
function memoryDone(c: Ctx, b: BriefingRow): boolean {
  const p = b.advisor ? q.participant(c.db, b.advisor) : undefined;
  const launch = launchFor(c.db, b);
  const latest = p ? q.latestLaunch(c.db, p.id) : undefined;
  // A session still starting may already have written it: only a session that is gone is done.
  let done = !p || !launch || latest?.id !== launch.id || !LIVE.includes(launch.status) || ['offline', 'failed', 'ended'].includes(p.status);
  if (!done) {
    const ev = eventState(c.db, p!);
    done = ev.state === 'idle' && !!ev.at && ev.at >= (b.written_at ?? '');
  }
  if (done) {
    run(c.db, 'UPDATE briefings SET done_at = ? WHERE id = ?', now(), b.id);
    logEvent(c.db, 'briefing-done', `briefing B${b.id}: the advisor's turn ended after writing it`, { task: b.task_id });
  }
  return done;
}

/** Starts a fresh advisor session for a due briefing, or says why it cannot. */
function startBriefing(c: Ctx, b: BriefingRow): 'started' | 'waiting' | 'failed' {
  const db = c.db;
  const task = q.task(db, b.task_id);
  if (!task || task.closed_at) {
    setBriefing(db, b, 'failed', 'the task closed');
    return 'failed';
  }
  if (!advisorOn(db, task)) {
    setBriefing(db, b, 'off', 'the advisor was turned off for this work');
    return 'failed';
  }
  let p: ParticipantRow;
  try {
    p = ensureAdvisor(db, b.client);
  } catch (e) {
    setBriefing(db, b, 'failed', `the advisor cannot start: ${(e as Error).message}`);
    return 'failed';
  }
  // The advisor may be busy: the developer talking to it, or someone typed into it.
  const latest = q.latestLaunch(db, p.id);
  if (latest && LIVE.includes(latest.status) && c.adapter.inspect(latest.adapter_ref)?.alive) {
    const d = deliverable(c, p);
    if (!d.ok) {
      const why = `waiting for the advisor to be free: ${d.why}`;
      if (b.reason !== why) run(db, 'UPDATE briefings SET reason = ? WHERE id = ?', why, b.id);
      return 'waiting';
    }
  }
  let made: { caseDir: string; checkout: string };
  try {
    made = prepareCase(db, task, b);
  } catch (e) {
    setBriefing(db, b, 'failed', `Callboard could not prepare its case: ${(e as Error).message.split('\n')[0]}`);
    return 'failed';
  }
  if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, `replaced by a fresh session for the briefing on ${task.id}`);
  dropWait(db, p.id);
  // Planned again: a launch that waits for memory is started by the watcher, which starts only planned, failed, or offline roles.
  run(db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", made.checkout, p.id);
  const at = now();
  setBriefing(db, b, 'briefing', null, { advisor: p.id, case_dir: made.caseDir, checkout: made.checkout, started_at: at, launch_id: null });
  const r = launchParticipant(db, c.adapter, q.participant(db, p.id)!, { via: 'watcher', by: { by: 'callboard' } });
  return afterLaunch(c, briefingOf(db, b.task_id, b.round)!, r);
}

function afterLaunch(c: Ctx, b: BriefingRow, r: StartResult): 'started' | 'waiting' | 'failed' {
  if (r.outcome.startsWith('started')) {
    run(c.db, 'UPDATE briefings SET launch_id = ? WHERE id = ?', r.launch, b.id);
    c.out(`${b.task_id}: the advisor is briefing round ${b.round} (${r.outcome})`);
    return 'started';
  }
  if (r.outcome.startsWith('waiting:')) {
    run(c.db, 'UPDATE briefings SET reason = ? WHERE id = ?', `its session ${r.outcome}`, b.id);
    return 'waiting';
  }
  setBriefing(c.db, b, 'failed', `the advisor's launch was ${r.outcome}`);
  return 'failed';
}

/** Ends the advisor's current session at once: it is idle (or the developer said restart), so nothing is lost. */
function endAdvisorSession(c: Ctx, p: ParticipantRow, launch: LaunchRow, why: string): void {
  const info = launch.adapter_ref ? c.adapter.inspect(launch.adapter_ref) : null;
  if (info && info.launchId === launch.id) c.adapter.kill(launch.adapter_ref);
  tx(c.db, () => {
    run(c.db, "UPDATE launches SET status = 'ended', cause = ?, resolved_at = ? WHERE id = ?", why, now(), launch.id);
    run(c.db, "UPDATE participants SET status = 'ended', state = 'exited', verified = 0, state_at = ? WHERE id = ?", now(), p.id);
    logEvent(c.db, 'session-ended', `L${launch.id} advisor ${p.harness} ${launch.adapter_ref}: ${why}`, { task: p.task_id, participant: p.id });
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

/** Where the advisor reads a task's change: a detached worktree of its converged commit. */
export function checkoutPath(task: TaskRow): string {
  return join(repoRoot(task.repo), '.callboard-worktrees', `${task.branch.replaceAll('/', '-')}-advisor`);
}

export function caseDirOf(taskId: string): string {
  return join(callboardHome(), 'cases', taskId);
}

/**
 * Writes the case the advisor reads for one briefing, and checks out the
 * converged commit for it: case.md (the task, its brief, the developer's
 * questions and answers, the journal entries the branch changes),
 * diff.patch (the change since the branch left its base), and thread.md
 * (every round).
 */
function prepareCase(db: DB, task: TaskRow, b: BriefingRow): { caseDir: string; checkout: string } {
  const root = repoRoot(task.repo);
  const checkout = checkoutPath(task);
  if (existsSync(checkout)) {
    const top = git(checkout, ['rev-parse', '--show-toplevel']).trim();
    if (realpathSync(top) !== realpathSync(checkout) || repoRoot(checkout) !== root) throw new Error(`${checkout} exists and is not this repository's worktree`);
    git(checkout, ['checkout', '-q', '--detach', '--force', b.commit_sha]);
  } else {
    ensureExclude(root);
    git(task.repo, ['worktree', 'add', '-q', '--detach', checkout, b.commit_sha]);
  }
  const dir = caseDirOf(task.id);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const fork = forkPoint(task.repo, task.base, b.commit_sha) ?? task.base;
  writeFileSync(join(dir, 'diff.patch'), git(task.repo, ['diff', fork, b.commit_sha]));
  const rounds = readThread(task.repo, task.branch).filter((r) => r.n <= b.round);
  writeFileSync(join(dir, 'thread.md'), rounds.map((r) =>
    `# Round ${r.n}: ${r.agent} (${r.role})${r.verdict ? `, verdict ${r.verdict}` : ''}${r.repliesTo ? `, replying to round ${r.repliesTo}` : ''}\n` +
    `commit ${r.commit}, written ${r.written}\n\n${r.body.trim()}\n`).join('\n'));
  const journal = git(task.repo, ['diff', '--name-only', '--diff-filter=AMR', fork, b.commit_sha, '--', 'docs/journal'])
    .split('\n').filter((f) => f.endsWith('.md') && !f.endsWith('/README.md'));
  const ini = q.initiative(db, task.initiative_id)!;
  const qs = all<{ id: number; text: string; status: string; answer: string | null; kind: string | null }>(db,
    'SELECT id, text, status, answer, kind FROM questions WHERE task_id = ? ORDER BY id', task.id);
  const lines = [
    `# Task ${task.id}: ${task.title || task.branch}`,
    '',
    `Initiative ${ini.name}${ini.goal ? `: ${ini.goal}` : ''}`,
    `Branch ${task.branch}, base ${task.base}. Converged at round ${b.round}, commit ${b.commit_sha}.`,
    `The change is checked out at ${checkout}.`,
    '',
    '## The brief',
    '',
    task.brief.trim() || '(no brief)',
    '',
    "## The developer's questions and answers on this task",
    '',
    ...(qs.length
      ? qs.map((x) => `Q${x.id}${x.kind ? ` (${x.kind})` : ''}: ${x.text}\nAnswer: ${x.status === 'answered' ? (x.answer ?? '(answered in the terminal)') : '(not answered yet)'}\n`)
      : ['None: the developer was not asked anything on this task.', '']),
    '## Journal entries the branch changes',
    '',
    ...(journal.length ? journal.map((f) => `- ${join(checkout, f)}`) : ['None.']),
    '',
  ];
  writeFileSync(join(dir, 'case.md'), lines.join('\n'));
  return { caseDir: dir, checkout };
}

/**
 * The advisor's first prompt, for launchParticipant: its notes, and the
 * briefing it starts for, if one is in progress.
 */
export function advisorLaunchText(db: DB, p: ParticipantRow): string {
  const client = advisorClient(db, p)!;
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  const task = b ? q.task(db, b.task_id) : undefined;
  let k: CaseCtx | null = null;
  if (b && task && b.case_dir && b.checkout) {
    const ini = q.initiative(db, task.initiative_id)!;
    const parts = q.participantsOf(db, task.id);
    const round = readThread(task.repo, task.branch).find((r) => r.n === b.round);
    k = {
      taskId: task.id, title: task.title, initiative: ini.name, goal: ini.goal, branch: task.branch, base: task.base,
      round: b.round, commit: b.commit_sha, author: parts.find((x) => x.role === 'author')?.agent_name ?? 'the author',
      reviewer: round?.agent ?? parts.find((x) => x.role === 'reviewer')?.agent_name ?? 'the reviewer',
      checkout: b.checkout, caseDir: b.case_dir, draft: draftPath(b.case_dir),
    };
  }
  mkdirSync(advisorHome(client), { recursive: true });
  return advisorBriefing({ client, agentName: p.agent_name, worktree: p.worktree, memory: notesOf(db, client), case: k });
}

/**
 * Where the advisor drafts a briefing: in its case, which its launch may
 * write (advisorDirs) and close removes, so the draft goes with the
 * briefing.
 */
export function draftPath(caseDir: string): string {
  return join(caseDir, 'briefing.md');
}

/** The directories outside its checkout an advisor's launch reads and writes: the case of the briefing it starts for. */
export function advisorDirs(db: DB, p: ParticipantRow): string[] {
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE advisor = ? AND status = 'briefing' ORDER BY id LIMIT 1", p.id);
  return b?.case_dir ? [b.case_dir] : [];
}

/** The working directory a launch of the advisor trusts as its repository root. */
export function advisorRoot(p: ParticipantRow): string {
  try {
    return repoRoot(p.worktree);
  } catch {
    return p.worktree;
  }
}

// ---------------------------------------------------------------- handoffs

/** The handoff kinds between the advisor and an author, which no turn of the review supersedes. */
export const ADVISOR_KINDS = new Set(['advisor-question', 'advisor-answer']);

/**
 * Each question the advisor asked goes to the task's author, and each
 * answer back to the advisor, as handoffs of the task, delivered like any
 * other. Once the briefing is no longer in progress, those still pending
 * are cancelled: nobody waits for them.
 */
export function ensureAdvisorHandoffs(c: Ctx, task: TaskRow, rounds: number): void {
  const db = c.db;
  const author = q.participantsOf(db, task.id).find((p) => p.role === 'author');
  for (const x of all<AdvisorQuestionRow & { status: string }>(db,
    'SELECT a.*, b.status FROM advisor_questions a JOIN briefings b ON b.id = a.briefing_id WHERE a.task_id = ? ORDER BY a.id', task.id)) {
    if (x.status !== 'briefing') continue;
    const advisor = q.participant(db, x.asked_by);
    if (author && !x.answered_at) {
      createHandoff(db, task, `advisor-question:A${x.id}`, 'advisor-question', author, rounds,
        (id) => advisorQuestionPrompt({ id, qid: x.id, taskId: task.id, advisor: advisor?.agent_name ?? 'the advisor', section: x.section, question: x.text }));
    }
    if (advisor && x.answered_at && x.answer !== null) {
      createHandoff(db, task, `advisor-answer:A${x.id}`, 'advisor-answer', advisor, rounds,
        (id) => advisorAnswerPrompt({ id, qid: x.id, taskId: task.id, author: x.answered_by === 'developer' ? 'The developer' : author?.agent_name ?? 'the author', question: x.text, answer: x.answer! }));
    }
  }
  const stale = all<HandoffRow>(db, `SELECT h.* FROM handoffs h WHERE h.task_id = ? AND h.status = 'pending' AND h.kind IN ('advisor-question', 'advisor-answer')`, task.id)
    .filter((h) => {
      const qid = Number(/:A(\d+)$/.exec(h.trigger_key)?.[1]);
      const x = one<{ status: string; answered_at: string | null }>(db, 'SELECT b.status, a.answered_at FROM advisor_questions a JOIN briefings b ON b.id = a.briefing_id WHERE a.id = ?', qid);
      return !x || x.status !== 'briefing' || (h.kind === 'advisor-question' && !!x.answered_at);
    });
  for (const h of stale) {
    run(db, "UPDATE handoffs SET status = 'cancelled', hold_reason = ? WHERE id = ?", 'superseded: the briefing no longer waits for it', h.id);
    logEvent(db, 'handoff-cancelled', `H${h.id} cancelled; the briefing no longer waits for it`, { task: task.id });
  }
}

function createHandoff(db: DB, task: TaskRow, key: string, kind: string, to: ParticipantRow, rounds: number, compose: (id: number) => string): void {
  if (one(db, 'SELECT 1 FROM handoffs WHERE task_id = ? AND trigger_key = ?', task.id, key)) return;
  tx(db, () => {
    const r = run(db,
      `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, round, base_round, prompt, status, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, '', 'pending', ?)`, task.id, key, kind, to.id, task.branch, rounds, now());
    run(db, 'UPDATE handoffs SET prompt = ? WHERE id = ?', compose(r.lastId), r.lastId);
    logEvent(db, 'handoff-created', `H${r.lastId} ${kind} to ${to.agent_name} (${key})`, { task: task.id, participant: to.id });
  });
}

// ---------------------------------------------------------------- signals

/** The briefing the advisor is writing for this task, or an error saying why it sends nothing for it. */
function inProgressFor(db: DB, p: ParticipantRow | undefined, taskId: string, what: string): { b: BriefingRow; client: string } {
  const client = advisorClient(db, p);
  if (!p || !client) throw new Error(`${what} comes only from a client's advisor; ${p ? p.id : 'this session'} is not one`);
  if (clientOfTask(db, taskId) !== client) throw new Error(`${what} for ${taskId}: the advisor for ${client} briefs only its own client's tasks`);
  const b = one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'briefing' ORDER BY id DESC LIMIT 1", taskId);
  if (!b || b.advisor !== p.id) throw new Error(`${what} for ${taskId}: no briefing on it is in progress`);
  return { b, client };
}

export function ingestAdvisorAsk(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const { b } = inProgressFor(c.db, p, taskId, 'advisor ask');
  const section = String(d['section'] ?? '');
  if (!sectionOf(section)) throw new Error(`advisor ask: --section is one of ${SECTIONS.map((s) => s.key).join(', ')}, not "${section}"`);
  const text = String(d['text'] ?? '').trim();
  if (!text || text.length > QUESTION_LIMIT) throw new Error(`advisor ask: the question is empty or longer than ${QUESTION_LIMIT} characters`);
  if (!q.participantsOf(c.db, taskId).some((x) => x.role === 'author')) throw new Error(`advisor ask: ${taskId} has no author to ask`);
  const r = run(c.db, 'INSERT INTO advisor_questions (briefing_id, task_id, section, text, asked_by, asked_at) VALUES (?, ?, ?, ?, ?, ?)',
    b.id, taskId, section, text, p!.id, String(d['at'] ?? now()));
  logEvent(c.db, 'advisor-asked', `A${r.lastId} for the briefing's ${section} section`, { task: taskId, participant: p!.id });
}

export function ingestAdvisorAnswer(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const pid = d['participant'] ? String(d['participant']) : null;
  const p = pid ? q.participant(c.db, pid) : undefined;
  if (pid && (!p || p.task_id !== taskId || p.role !== 'author')) throw new Error(`advisor answer for ${taskId}: only its author answers the advisor's questions`);
  const qid = Number(/^A?(\d+)$/.exec(String(d['question'] ?? ''))?.[1]);
  const x = one<AdvisorQuestionRow>(c.db, 'SELECT * FROM advisor_questions WHERE id = ? AND task_id = ?', qid || -1, taskId);
  if (!x) throw new Error(`advisor answer: ${taskId} has no advisor question ${String(d['question'] ?? '')}`);
  if (x.answered_at) throw new Error(`advisor answer: A${x.id} was answered at ${x.answered_at}`);
  const text = String(d['text'] ?? '').trim();
  if (!text || text.length > ANSWER_LIMIT) throw new Error(`advisor answer: the answer is empty or longer than ${ANSWER_LIMIT / 1024} KiB`);
  run(c.db, 'UPDATE advisor_questions SET answer = ?, answered_by = ?, answered_at = ? WHERE id = ?', text, p ? p.id : 'developer', String(d['at'] ?? now()), x.id);
  logEvent(c.db, 'advisor-answered', `A${x.id} answered by ${p ? p.agent_name : 'the developer'}`, { task: taskId, participant: p?.id ?? null });
}

export function ingestBriefing(c: Ctx, d: Record<string, unknown>): void {
  const taskId = String(d['task'] ?? '');
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const { b } = inProgressFor(c.db, p, taskId, 'briefing submit');
  const text = String(d['text'] ?? '').trim();
  if (!text || Buffer.byteLength(text) > BRIEFING_LIMIT) throw new Error(`briefing submit: the briefing is empty or larger than ${BRIEFING_LIMIT / 1024} KiB`);
  const missing = missingSections(text);
  if (missing.length) throw new Error(`briefing submit: the briefing has no ## heading for ${missing.join(', ')}`);
  const launch = q.latestLaunch(c.db, p!.id);
  setBriefing(c.db, b, 'written', null, { text, written_at: String(d['at'] ?? now()), launch_id: launch?.id ?? b.launch_id });
  c.out(`${taskId}: the advisor wrote its briefing (callboard briefing show ${taskId})`);
}

export function ingestMemory(c: Ctx, d: Record<string, unknown>): void {
  const p = q.participant(c.db, String(d['participant'] ?? ''));
  const client = advisorClient(c.db, p);
  if (!p || !client) throw new Error("advisor remember and forget come only from a client's advisor");
  const action = String(d['action'] ?? '');
  const because = String(d['because'] ?? '').trim();
  if (!because) throw new Error('advisor memory: --because says what prompted the change');
  const taskId = d['task'] ? String(d['task']) : null;
  if (taskId && clientOfTask(c.db, taskId) !== client) throw new Error(`advisor memory: ${taskId} is not a task of client ${client}`);
  const at = String(d['at'] ?? now());
  const launch = q.latestLaunch(c.db, p.id)?.id ?? null;
  const replaces = d['replaces'] ? Number(/^N?(\d+)$/.exec(String(d['replaces']))?.[1]) : null;
  const old = replaces ? one<NoteRow>(c.db, 'SELECT * FROM advisor_notes WHERE id = ? AND client = ? AND removed_at IS NULL', replaces, client) : undefined;
  if (replaces && !old) throw new Error(`advisor memory: client ${client} has no note N${String(d['replaces']).replace(/^N/, '')}`);
  const log = (noteId: number, act: string, before: string | null, after: string | null) =>
    run(c.db, 'INSERT INTO advisor_memory_log (client, note_id, action, before, after, prompted_by, task_id, launch_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      client, noteId, act, before, after, because, taskId, launch, at);
  const show = (n: { kind: string; topic: string; text: string }) => `${n.kind} [${n.topic}] ${n.text}`;
  if (action === 'forget') {
    if (!old) throw new Error('advisor forget names the note to remove');
    tx(c.db, () => {
      run(c.db, 'UPDATE advisor_notes SET removed_at = ?, updated_at = ? WHERE id = ?', at, at, old.id);
      log(old.id, 'remove', show(old), null);
    });
    logEvent(c.db, 'advisor-memory', `N${old.id} removed: ${because}`, { task: taskId, participant: p.id });
    return;
  }
  if (action !== 'remember') throw new Error(`unknown advisor memory action "${action}"`);
  const kind = String(d['note_kind'] ?? '');
  if (!isMemoryKind(kind)) throw new Error(`advisor remember: --kind is one of ${MEMORY_KINDS.join(', ')}, not "${kind}"`);
  const topic = String(d['topic'] ?? '').trim();
  const text = String(d['text'] ?? '').trim();
  if (!topic || topic.length > TOPIC_LIMIT || topic.includes('\n')) throw new Error(`advisor remember: --topic is one line of at most ${TOPIC_LIMIT} characters`);
  if (!text || text.length > NOTE_LIMIT) throw new Error(`advisor remember: a note is at most ${NOTE_LIMIT} characters: one distilled fact, not a change's details`);
  const after = show({ kind, topic, text });
  if (old) {
    tx(c.db, () => {
      run(c.db, 'UPDATE advisor_notes SET kind = ?, topic = ?, text = ?, updated_at = ? WHERE id = ?', kind, topic, text, at, old.id);
      log(old.id, 'change', show(old), after);
    });
    logEvent(c.db, 'advisor-memory', `N${old.id} changed: ${because}`, { task: taskId, participant: p.id });
    return;
  }
  tx(c.db, () => {
    const r = run(c.db, 'INSERT INTO advisor_notes (client, kind, topic, text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', client, kind, topic, text, at, at);
    log(r.lastId, 'add', null, after);
  });
  logEvent(c.db, 'advisor-memory', `note added (${kind} [${topic}]): ${because}`, { task: taskId, participant: p.id });
}

/** Whether a participant may send this advisor signal at all: the CLI's first check, which ingest repeats. */
export function advisorSignalProblem(db: DB, participant: string | undefined, taskId: string | null): string | null {
  if (!participant) return null;
  const p = q.participant(db, participant);
  const client = advisorClient(db, p);
  if (!client) return "only a client's advisor sends this; it is not yours to run";
  if (taskId && clientOfTask(db, taskId) !== client) return `you advise client ${client}; ${taskId} is not one of its tasks`;
  return null;
}

// ---------------------------------------------------------------- memory

export function notesOf(db: DB, client: string): Note[] {
  return all<NoteRow>(db, 'SELECT * FROM advisor_notes WHERE client = ? AND removed_at IS NULL ORDER BY kind, id', client)
    .map((n) => ({ id: n.id, kind: n.kind as MemoryKind, topic: n.topic, text: n.text }));
}

export function memoryText(db: DB, client: string, log: boolean): string {
  const out = [`What the advisor for ${client} remembers (it changes this itself; tell it what is wrong by talking to it):`, '', renderMemory(notesOf(db, client))];
  if (log) {
    const rows = all<{ note_id: number; action: string; before: string | null; after: string | null; prompted_by: string; task_id: string | null; at: string }>(db,
      'SELECT * FROM advisor_memory_log WHERE client = ? ORDER BY id', client);
    out.push('', `Changes (${rows.length}):`);
    for (const r of rows) {
      out.push(`${r.at.slice(0, 16).replace('T', ' ')}  N${r.note_id} ${r.action}${r.task_id ? ` (${r.task_id})` : ''}: ${r.after ?? r.before}`);
      if (r.action === 'change') out.push(`    was: ${r.before}`);
      out.push(`    because: ${r.prompted_by}`);
    }
    if (!rows.length) out.push('None yet.');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- views and the developer's commands

/** How a briefing stands, in one line, for status and attention. */
export function briefingLine(db: DB, b: BriefingRow): string {
  const n = questionsOf(db, b.id).length;
  const asked = n ? `; it asked the author ${plural(n, 'question')}` : '';
  switch (b.status) {
    case 'written': return `briefing ready${asked}${b.read_at ? `; you read it ${ago(b.read_at)}` : ''}: callboard briefing show ${b.task_id}`;
    case 'briefing': return `the advisor is writing your briefing (since ${ago(b.started_at)}${asked})${b.reason ? `; ${b.reason}` : ''}. To go on without it: callboard briefing skip ${b.task_id}`;
    case 'queued': return `your briefing is due${b.reason ? `, and waits for ${b.reason.replace(/^waiting for /, '')}` : '; the advisor starts it next'}. To go on without it: callboard briefing skip ${b.task_id}`;
    case 'off': return 'no briefing: the advisor is off for this work';
    case 'unchanged': return `no new briefing: ${b.reason ?? 'nothing changed'}; that one stands: callboard briefing show ${b.task_id}`;
    default: return `no briefing: ${b.reason ?? 'it failed'}`;
  }
}

/** The briefing as the developer reads it. The first read is recorded. */
export function showBriefing(db: DB, taskId: string, opts: { developer: boolean }): string {
  const task = q.task(db, taskId);
  if (!task) throw new Error(`no task ${taskId}`);
  const latest = latestBriefing(db, taskId);
  if (!latest) throw new Error(`${taskId} has no briefing: the advisor briefs a pair task once its review converges`);
  // A convergence that changed only the journal has no briefing of its own: the one before it stands.
  const b = latest.status === 'unchanged'
    ? one<BriefingRow>(db, "SELECT * FROM briefings WHERE task_id = ? AND status = 'written' ORDER BY round DESC LIMIT 1", taskId) ?? latest
    : latest;
  if (b.deleted_at) throw new Error(`${taskId}'s briefing was deleted when the task closed`);
  if (b.status !== 'written' || !b.text) return `${taskId}: ${briefingLine(db, b)}`;
  if (opts.developer && !b.read_at) {
    run(db, 'UPDATE briefings SET read_at = ? WHERE id = ?', now(), b.id);
    logEvent(db, 'briefing-read', `briefing B${b.id} read by the developer`, { task: taskId });
  }
  const qs = questionsOf(db, b.id);
  const p = b.advisor ? q.participant(db, b.advisor) : undefined;
  const bySection = SECTIONS.map((s) => [s.title, qs.filter((x) => x.section === s.key).length] as const).filter(([, n]) => n);
  return [
    `Briefing on ${taskId} "${task.title || task.branch}", round ${b.round} (commit ${b.commit_sha.slice(0, 10)}), written ${ago(b.written_at)} by ${p?.agent_name ?? 'the advisor'}.`,
    `It asked the author ${plural(qs.length, 'question')}${bySection.length ? ` (${bySection.map(([t, n]) => `${t}: ${n}`).join('; ')})` : ''}.`,
    '',
    b.text,
  ].join('\n');
}

/** The developer goes on without the briefing: the PR-body prompt says so and goes out. */
export function skipBriefing(db: DB, taskId: string): string {
  const b = latestBriefing(db, taskId);
  if (!b || !['queued', 'briefing'].includes(b.status)) throw new Error(`${taskId} has no briefing waiting to be written`);
  setBriefing(db, b, 'failed', 'the developer went on without it');
  return `${taskId}: the PR-body prompt goes out without a briefing on the next pass`;
}

export function statusLines(c: Ctx, client: string): string[] {
  const db = c.db;
  const s = advisorSettings(db, client);
  const off = valueOf(prefsFor(db, { client }), 'advisor') === 'off';
  const p = advisorOf(db, client);
  const out = [`Advisor for client ${client}: ${s.harness}-advisor on ${s.harness}${s.model ? ` (model ${s.model})` : ''}${off ? '; turned off for this client (callboard pref set --client ' + client + ' advisor on)' : ''}`];
  const prof = resolveProfile(db, client, s.harness);
  if (!prof.ok) out.push(`  cannot start: ${prof.problem}`);
  const launch = p ? q.latestLaunch(db, p.id) : undefined;
  if (!p || !launch || !LIVE.includes(launch.status)) {
    out.push(`  session: none${launch ? ` (last: L${launch.id} ${launch.status}${launch.cause ? `, ${launch.cause}` : ''})` : ''}; one starts when the next briefing is due, or with callboard advisor restart --client ${client}`);
  } else {
    const working = one<{ task_id: string }>(db, "SELECT task_id FROM briefings WHERE advisor = ? AND launch_id = ? ORDER BY id DESC LIMIT 1", p.id, launch.id);
    out.push(`  session: L${launch.id} ${launch.status}, ${p.state} (${launch.adapter_ref}); ${working ? `started for the briefing on ${working.task_id}` : 'started between briefings'}; attach: ${c.adapter.attachCommand(launch.adapter_ref)}`);
  }
  const notes = notesOf(db, client).length;
  const changes = one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM advisor_memory_log WHERE client = ?', client)!.n;
  out.push(`  memory: ${plural(notes, 'note')}, ${plural(changes, 'change')} (callboard advisor memory --client ${client} [--log])`);
  const open = all<BriefingRow>(db, `SELECT b.* FROM briefings b JOIN tasks t ON t.id = b.task_id WHERE b.client = ? AND t.closed_at IS NULL
    AND b.id = (SELECT MAX(id) FROM briefings WHERE task_id = b.task_id) ORDER BY b.id`, client);
  out.push(open.length ? '  briefings on open tasks:' : '  briefings on open tasks: none');
  for (const b of open) out.push(`    ${b.task_id} round ${b.round}: ${briefingLine(db, b)}`);
  const done = one<{ n: number; read: number; asked: number }>(db, `SELECT COUNT(*) AS n, COUNT(read_at) AS read,
    (SELECT COUNT(*) FROM advisor_questions a JOIN briefings x ON x.id = a.briefing_id WHERE x.client = ? AND x.written_at IS NOT NULL) AS asked
    FROM briefings WHERE client = ? AND written_at IS NOT NULL`, client, client)!;
  if (done.n) out.push(`  so far: ${plural(done.n, 'briefing')} written, ${done.read} read by you, ${plural(done.asked, 'question')} to authors`);
  return out;
}

/** Ends the advisor's session and starts a fresh one: for the briefing in progress, if there is one, else with its notes only. */
export function restartAdvisor(c: Ctx, client: string): string {
  const p = ensureAdvisor(c.db, client);
  const latest = q.latestLaunch(c.db, p.id);
  if (latest && LIVE.includes(latest.status)) endAdvisorSession(c, p, latest, 'restarted by the developer');
  dropWait(c.db, p.id);
  const b = one<BriefingRow>(c.db, "SELECT * FROM briefings WHERE client = ? AND status = 'briefing' ORDER BY id LIMIT 1", client);
  const dir = b?.checkout && existsSync(b.checkout) ? b.checkout : advisorHome(client);
  mkdirSync(dir, { recursive: true });
  run(c.db, "UPDATE participants SET worktree = ?, status = 'planned' WHERE id = ?", dir, p.id);
  if (b) run(c.db, 'UPDATE briefings SET started_at = ?, launch_id = NULL WHERE id = ?', now(), b.id);
  const r = launchParticipant(c.db, c.adapter, q.participant(c.db, p.id)!, { via: 'start' });
  if (b) afterLaunch(c, briefingOf(c.db, b.task_id, b.round)!, r);
  return `${p.id}: ${r.outcome}${b ? ` (for the briefing on ${b.task_id})` : ' (with its notes only; no briefing is in progress)'}`;
}

/**
 * At close: the task's briefings are deleted (their rows stay, without
 * text), the advisor's session ends if it works in this task's checkout,
 * and the checkout and the case go.
 */
export function briefingsOnClose(c: Ctx, task: TaskRow): string[] {
  const db = c.db;
  const lines: string[] = [];
  const rows = all<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY id', task.id);
  if (!rows.length) return lines;
  const deleted = run(db, 'UPDATE briefings SET text = NULL, deleted_at = ? WHERE task_id = ? AND deleted_at IS NULL', now(), task.id).changes;
  for (const b of rows.filter((x) => x.status === 'queued' || x.status === 'briefing')) setBriefing(db, b, 'failed', 'the task closed');
  if (deleted) {
    logEvent(db, 'briefing-deleted', `${plural(deleted, 'briefing')} deleted at close`, { task: task.id });
    lines.push(`briefing: deleted (${plural(deleted, 'briefing')})`);
  }
  const checkout = rows.map((b) => b.checkout).find((x): x is string => !!x);
  const p = advisorOf(db, rows[0]!.client);
  const launch = p ? q.latestLaunch(db, p.id) : undefined;
  if (p && launch && LIVE.includes(launch.status) && checkout && resolve(p.worktree) === resolve(checkout)) {
    endAdvisorSession(c, p, launch, `its briefing's task ${task.id} closed`);
    run(db, 'UPDATE participants SET worktree = ? WHERE id = ?', advisorHome(rows[0]!.client), p.id);
    lines.push(`${p.id}: session ended; it was in ${task.id}'s checkout. A fresh one starts at the next briefing`);
  }
  if (checkout && existsSync(checkout) && !(p && resolve(p.worktree) === resolve(checkout) && LIVE.includes(q.latestLaunch(db, p.id)?.status ?? ''))) {
    try {
      git(repoRoot(task.repo), ['worktree', 'remove', '--force', checkout]);
      lines.push(`worktree ${checkout}: removed (the advisor's read-only checkout)`);
    } catch (e) {
      lines.push(`worktree ${checkout}: kept; git worktree remove failed: ${(e as Error).message.split('\n')[0]}`);
    }
  }
  rmSync(caseDirOf(task.id), { recursive: true, force: true });
  return lines;
}
