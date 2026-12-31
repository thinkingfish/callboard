// A stack's overview, kept with the stack: which tasks it covers, what an
// advisor is given to write it from and answers for, when an update is due,
// and how the developer reads it (docs/journal/2026-12-30-stack-briefings.md).
// The rules are pure, in src/core/overview.ts; src/advisor.ts gives the work to
// a session of its pool. Nothing waits for an overview.
//
// Only a pass reads git and the review threads here (syncOverviews), and keeps
// what it read; every view answers from the rows.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { nowMs } from './clock.ts';
import { execFileSync, spawnSync } from './spawn.ts';
import { callboardHome } from './paths.ts';
import { all, one, q, run, type TaskRow } from './store.ts';
import { forkPoint } from './privacy.ts';
import { lastConverged, measuredFrom } from './stackwork.ts';
import { taskName } from './core/names.ts';
import { ago } from './view.ts';
import type { Ctx } from './engine.ts';
import { clearDown } from './advisordown.ts';
import { advisorOn, advisorWorkspace, cancelOwn, isMemoryMaker, latestBriefing } from './advisor.ts';
import {
  type Change, type IndexMember, type StackMember, WHY_LIMIT,
  below, membership, namesHeld, orderTree, overviewChanges, overviewPage, overviewProblems, parseOverview, placeLine, stackIndex, stackPoints,
} from './core/overview.ts';

export interface OverviewRow {
  id: number;
  client: string;
  status: 'open' | 'replaced' | 'ended';
  replaced_by: number | null;
  created_at: string;
  ended_at: string | null;
  shape: string;
  shape_at: string;
  shape_from: string | null;
  taken_links: string | null;
  work: 'due' | 'given' | null;
  why: 'first' | 'changed' | 'asked' | 'briefing' | null;
  due_at: string | null;
  reason: string | null;
  advisor: string | null;
  launch_id: number | null;
  case_task: string | null;
  given_at: string | null;
  own_at: string | null;
  tries: number;
  read_version: number | null;
  read_at: string | null;
}

interface MemberRow {
  overview_id: number;
  task_id: string;
  place: number;
  seen: string | null;
  commit_sha: string | null;
  converged: number;
  change_id: string | null;
  plan_id: number | null;
  plan_agreed: number;
  taken_brief: string | null;
  taken_plan: number | null;
  taken_change: string | null;
  briefing_id: number | null;
  owes: number;
}

interface VersionRow {
  id: number;
  overview_id: number;
  n: number;
  text: string | null;
  svg: string | null;
  why: string;
  written_by: string;
  briefing_id: number | null;
  at: string;
}

interface ReadingRow {
  id: number;
  overview_id: number;
  version: number;
  participant: string;
  links: string;
  members: string;
  at: string;
}

/** What a reading holds of one member. whole: the index showed it, so its session answers for it. */
interface Given { id: string; brief: string; plan: number | null; change: string | null; whole: boolean }

/** How long a stack that changes must be still before an update is due by itself. */
export const QUIET_MS = 10 * 60_000;
/** How long it may keep changing before one is due all the same, and the least time between two sessions started for it alone. */
export const HOUR_MS = 60 * 60_000;

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 20);
const git = (repo: string, ...args: string[]): string => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });

const byId = (db: DB, id: number) => one<OverviewRow>(db, 'SELECT * FROM overviews WHERE id = ?', id);
const rowsOf = (db: DB, o: number) => all<MemberRow>(db, 'SELECT * FROM overview_tasks WHERE overview_id = ? ORDER BY place', o);
const latest = (db: DB, o: number) => one<VersionRow>(db, 'SELECT * FROM overview_versions WHERE overview_id = ? ORDER BY n DESC LIMIT 1', o);
const set = (db: DB, o: number, to: Partial<OverviewRow>): void => {
  const cols = Object.keys(to);
  run(db, `UPDATE overviews SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...cols.map((k) => (to as Record<string, string | number | null>)[k]!), o);
};

/** The open overview that covers a task. */
export const overviewOf = (db: DB, taskId: string): OverviewRow | undefined =>
  one<OverviewRow>(db, "SELECT o.* FROM overviews o JOIN overview_tasks m ON m.overview_id = o.id WHERE m.task_id = ? AND o.status = 'open'", taskId);

/** An overview by its name, O<n>, open or not. */
export const overviewNamed = (db: DB, ref: string): OverviewRow | undefined => byId(db, Number(/^O(\d+)$/i.exec(ref)?.[1] ?? -1));

// ---------------------------------------------------------------- a pass: members, what each is now, and what is due

/** Initiatives of work, not the advisor's (ADVISOR_LIFECYCLE) or the writer's (WRITER_LIFECYCLE): spelled out, since those modules load after this one. */
const WORK_INITIATIVES = "i.lifecycle NOT IN ('advisor', 'writer')";

/** The workspaces with a stack, or an overview still open. */
export const stackedWorkspaces = (db: DB): string[] => all<{ client: string }>(db, `
  SELECT client FROM overviews WHERE status = 'open'
  UNION SELECT i.client FROM task_after a JOIN tasks t ON t.id = a.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE t.closed_at IS NULL AND ${WORK_INITIATIVES}
  ORDER BY client`).map((r) => r.client);

/** One pass over a workspace's overviews. there: whether the session that wrote a briefing still serves its task. */
export function syncOverviews(c: Ctx, client: string, there: (participant: string, task: string) => boolean): void {
  const { db } = c;
  tx(db, () => syncMembers(db, client));
  for (const o of all<OverviewRow>(db, "SELECT * FROM overviews WHERE client = ? AND status = 'open' ORDER BY id", client)) {
    for (const m of rowsOf(db, o.id)) refresh(db, m);
    const members = rowsOf(db, o.id);
    const shape = shapeOf(db, o.id, members);
    if (shape !== o.shape) set(db, o.id, { shape, ...(o.shape ? { shape_at: now(), shape_from: o.shape_from ?? now() } : {}) });
    decide(db, byId(db, o.id)!, members, there);
  }
}

function syncMembers(db: DB, client: string): void {
  const links = all<{ task: string; after: string }>(db, `SELECT a.task_id AS task, a.after FROM task_after a
    JOIN tasks t ON t.id = a.task_id JOIN initiatives i ON i.id = t.initiative_id
    JOIN tasks b ON b.id = a.after JOIN initiatives j ON j.id = b.initiative_id
    WHERE i.client = ?1 AND j.client = ?1 AND ${WORK_INITIATIVES} AND ${WORK_INITIATIVES.replace('i.', 'j.')} ORDER BY a.at, a.task_id, a.after`, client);
  const known = all<{ id: number }>(db, "SELECT id FROM overviews WHERE client = ? AND status = 'open' ORDER BY id", client).map(({ id }) => ({ id, members: rowsOf(db, id).map((m) => m.task_id) }));
  const ids = new Set([...links.flatMap((l) => [l.task, l.after]), ...known.flatMap((k) => k.members)]);
  if (!ids.size) return;
  const tasks = all<{ id: string; closed_at: string | null }>(db, 'SELECT t.id, t.closed_at FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? ORDER BY t.created_at, t.rowid', client)
    .filter((t) => ids.has(t.id)).map((t) => ({ id: t.id, open: t.closed_at === null }));
  const { keep, end } = membership(tasks, links, known);
  for (const id of end) endOverview(db, id, 'ended', null);
  // Those that lost members first: a task is in one overview at a time.
  for (const k of keep) if (k.id !== null) for (const m of rowsOf(db, k.id)) if (!k.members.includes(m.task_id)) run(db, 'DELETE FROM overview_tasks WHERE overview_id = ? AND task_id = ?', k.id, m.task_id);
  for (const k of keep) {
    for (const old of k.replaced) endOverview(db, old, 'replaced', k.id);
    const id = k.id ?? run(db, 'INSERT INTO overviews (client, created_at, shape_at, shape_from) VALUES (?1, ?2, ?2, ?2)', client, now()).lastId;
    if (k.id === null) logEvent(db, 'overview', `overview O${id} covers ${k.members.join(', ')}`);
    k.members.forEach((task, i) => run(db, 'INSERT INTO overview_tasks (overview_id, task_id, place) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET place = excluded.place', id, task, i));
  }
}

function endOverview(db: DB, id: number, status: 'ended' | 'replaced', by: number | null): void {
  const o = byId(db, id)!;
  set(db, id, { status, replaced_by: by, ended_at: now(), ...(status === 'ended' || o.work !== 'given' ? { work: null } : {}) });
  run(db, 'UPDATE overview_versions SET text = NULL, svg = NULL WHERE overview_id = ?', id);
  run(db, 'UPDATE advisor_consults SET question = NULL, answer = NULL, deleted_at = ? WHERE item = ? AND deleted_at IS NULL', now(), `overview:O${id}`);
  // A session that still has the overview another took the place of answers from its reading, and is then told (ingestOverview).
  if (status === 'ended') {
    run(db, 'DELETE FROM overview_readings WHERE overview_id = ?1 OR overview_id IN (SELECT id FROM overviews WHERE replaced_by = ?1)', id);
    cancelOwn(db, `overview:O${id}`, 'its last open task closed');
  }
  rmSync(drawings(id), { recursive: true, force: true });
  logEvent(db, 'overview', status === 'ended' ? `overview O${id} ended with its last open task` : `overview O${id} was joined to O${by} by a link`);
}

/** Reads what a member is now, when its submissions or rounds changed since the last time. */
function refresh(db: DB, m: MemberRow): void {
  const t = q.task(db, m.task_id);
  if (!t) return;
  const seen = one<{ k: string }>(db, `SELECT (SELECT COALESCE(MAX(id), 0) FROM submissions WHERE task_id = ?1) || ':' || (SELECT COUNT(*) || ':' || COALESCE(MAX(n), 0) FROM rounds WHERE task_id = ?1)
    || ':' || (SELECT COUNT(*) FROM verdict_overrides WHERE task_id = ?1) AS k`, t.id)!.k;
  if (seen === m.seen) return;
  try {
    const plan = one<{ id: number; agreed: number }>(db, `SELECT s.id, EXISTS (SELECT 1 FROM rounds r WHERE r.task_id = s.task_id AND r.commit_sha = s.commit_sha AND r.verdict = 'converged') AS agreed
      FROM submissions s WHERE s.task_id = ? AND s.plan = 1 ORDER BY s.id DESC LIMIT 1`, t.id);
    const agreed = lastConverged(db, t);
    const commit = agreed ?? one<{ c: string }>(db, 'SELECT commit_sha AS c FROM submissions WHERE task_id = ? AND plan = 0 ORDER BY id DESC LIMIT 1', t.id)?.c ?? null;
    run(db, 'UPDATE overview_tasks SET seen = ?, commit_sha = ?, converged = ?, change_id = ?, plan_id = ?, plan_agreed = ? WHERE overview_id = ? AND task_id = ?',
      seen, commit, Number(agreed !== null), commit && changeOf(db, t, commit), plan?.id ?? null, plan?.agreed ?? 0, m.overview_id, t.id);
  } catch {
    /* The thread or the commit cannot be read now: the next pass tries again, and what was read stands. */
  }
}

/** Where a member's own change starts. */
const startOf = (db: DB, t: TaskRow, commit: string): string => forkPoint(t.repo, measuredFrom(db, t, commit), commit) ?? t.base;

/** A change by what it says, not where it stands: a rebase that leaves it the same gives the same. Null for none. */
function changeOf(db: DB, t: TaskRow, commit: string): string | null {
  const diff = git(t.repo, 'diff', '--no-color', '--no-ext-diff', startOf(db, t, commit), commit);
  return diff ? hash(diff.split('\n').filter((l) => !l.startsWith('index ')).map((l) => (l.startsWith('@@ ') ? '@@' : l)).join('\n')) : null;
}

const linksAmong = (db: DB, o: number) => all<{ task: string; after: string }>(db, `SELECT a.task_id AS task, a.after FROM task_after a
  JOIN overview_tasks m ON m.task_id = a.task_id AND m.overview_id = ?1 JOIN overview_tasks n ON n.task_id = a.after AND n.overview_id = ?1 ORDER BY a.at, a.task_id, a.after`, o);

const linksHash = (db: DB, o: number, members: readonly MemberRow[]): string =>
  hash(JSON.stringify([members.map((m) => m.task_id).sort(), linksAmong(db, o).map((l) => `${l.task}>${l.after}`).sort()]));

const briefOf = (db: DB, id: string): string => hash(q.task(db, id)?.brief ?? '');

/** What an update waits for to be still: the members, the links, the briefs, and the plans that converged. Not the queue's order. */
const shapeOf = (db: DB, o: number, members: readonly MemberRow[]): string =>
  hash(JSON.stringify([linksHash(db, o, members), ...members.map((m) => [m.task_id, briefOf(db, m.task_id), m.plan_agreed ? m.plan_id : null]).sort()]));

const since = (at: string | null) => (at ? nowMs() - Date.parse(at) : Infinity);

const hasStarted = (db: DB, id: string): boolean =>
  !!one(db, `SELECT 1 FROM tasks WHERE id = ?1 AND closed_at IS NOT NULL UNION SELECT 1 FROM submissions WHERE task_id = ?1
    UNION SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id = ?1`, id);

/** The open members whose advisor is on. */
const advised = (db: DB, members: readonly MemberRow[]): TaskRow[] =>
  members.flatMap((m) => q.task(db, m.task_id) ?? []).filter((t) => !t.closed_at && advisorOn(db, t));

/** Whether the task's question no longer waits for the advisor's points: its batch closed, and no look of its text is under way. */
const pointsClosed = (db: DB, taskId: string): boolean =>
  !!one(db, "SELECT 1 FROM questions WHERE task_id = ? AND kind = 'pr-body' AND (advice_closed IS NOT NULL OR status IN ('open', 'answered'))", taskId)
  && !one(db, "SELECT 1 FROM advisor_checks WHERE task_id = ? AND status = 'waiting'", taskId);

/** Makes an update due, by the rules: after a briefing, or for what changed. */
function decide(db: DB, o: OverviewRow, members: readonly MemberRow[], there: (participant: string, task: string) => boolean): void {
  if (o.work === 'given') return;
  let coming = false;
  for (const m of members) {
    const t = q.task(db, m.task_id);
    if (!t || t.closed_at) continue;
    const b = latestBriefing(db, t.id);
    if (!b || b.id <= (m.briefing_id ?? 0)) continue;
    if (b.status === 'briefing' || b.status === 'queued') coming = true;
    if (b.status !== 'written') continue;
    const here = !!b.advisor && there(b.advisor, t.id);
    if (here && pointsClosed(db, t.id)) {
      run(db, 'UPDATE overview_tasks SET briefing_id = ? WHERE overview_id = ? AND task_id = ?', b.id, o.id, t.id);
      return makeDue(db, o, 'briefing', t.id);
    }
    if (here && since(b.written_at) < HOUR_MS) coming = true;
    else {
      run(db, 'UPDATE overview_tasks SET briefing_id = ?, owes = ? WHERE overview_id = ? AND task_id = ?', b.id, Number(m.taken_change !== m.change_id), o.id, t.id);
      m.owes = Number(m.taken_change !== m.change_id);
    }
  }
  if (o.work || !advised(db, members).length) return;
  const first = !latest(db, o.id);
  const owed = first || o.taken_links !== linksHash(db, o.id, members)
    || members.some((m) => m.owes || m.taken_brief !== briefOf(db, m.task_id) || (m.plan_agreed && m.taken_plan !== m.plan_id));
  if (!owed || since(o.own_at) < HOUR_MS || (coming && !first)) return;
  if ((first && members.some((m) => hasStarted(db, m.task_id))) || since(o.shape_at) >= QUIET_MS || (o.shape_from && since(o.shape_from) >= HOUR_MS)) makeDue(db, o, first ? 'first' : 'changed', null);
}

function makeDue(db: DB, o: OverviewRow, why: NonNullable<OverviewRow['why']>, caseTask: string | null): void {
  set(db, o.id, { work: 'due', why, due_at: now(), reason: null, case_task: caseTask, tries: 0 });
  logEvent(db, 'overview-due', `overview O${o.id} is due: ${WHY_WORDS[why]}`, { task: caseTask });
}

const WHY_WORDS = {
  first: 'the stack has none yet', changed: 'its tasks, links, briefs, or plans changed', asked: 'the developer asked', briefing: 'a member was just read',
} as const;

// ---------------------------------------------------------------- the work, for src/advisor.ts

/** The updates a workspace's pool is to give to a session. */
export const dueOverviews = (db: DB, client: string): OverviewRow[] =>
  all<OverviewRow>(db, "SELECT * FROM overviews WHERE client = ? AND status = 'open' AND work = 'due' ORDER BY due_at, id", client);

/** Those a session has: another overview may have taken the place of one meanwhile. */
export const givenOverviews = (db: DB, where: 'client' | 'advisor' | 'case_task', id: string): OverviewRow[] =>
  all<OverviewRow>(db, `SELECT * FROM overviews WHERE ${where} = ? AND work = 'given' ORDER BY id`, id);

/** The member whose case a session reads for the overview: the one just briefed, else the highest with a converged change, whose branch holds those below it, else the lowest open one. */
export function caseTask(db: DB, o: OverviewRow): TaskRow | undefined {
  const members = rowsOf(db, o.id);
  const open = advised(db, members);
  if (o.why === 'briefing') return open.find((t) => t.id === o.case_task);
  const depth = new Map(open.map((t) => [t.id, below(stackMembers(db, o), t.id).length]));
  const changed = open.filter((t) => members.some((m) => m.task_id === t.id && m.converged));
  return changed.length ? changed.reduce((a, b) => (depth.get(b.id)! > depth.get(a.id)! ? b : a)) : open.length ? open.reduce((a, b) => (depth.get(b.id)! < depth.get(a.id)! ? b : a)) : undefined;
}

export function noteOverview(db: DB, o: OverviewRow, reason: string): void {
  if (o.reason !== reason) set(db, o.id, { reason });
}

/** Records that a session has the update. */
export function giveOverview(db: DB, o: OverviewRow, task: string, participant: string, launch: number | null): void {
  const b = o.why === 'briefing' ? latestBriefing(db, task) : undefined;
  set(db, o.id, { work: 'given', advisor: participant, launch_id: launch, case_task: task, given_at: now(), reason: null, shape_from: null, ...(b ? {} : { own_at: now() }) });
  logEvent(db, 'overview-given', `overview O${o.id} given to ${participant}, with the case of ${task}${b ? `, after its briefing B${b.id}` : ''}`, { task, participant });
}

/** Takes an update back from a session, to wait for another; or, after a briefing's own session, to be taken in later. */
export function takeBack(db: DB, o: OverviewRow, why: string, again: boolean): void {
  cancelOwn(db, `overview:O${o.id}`, why);
  cancelOwn(db, `case:O${o.id}`, why);
  if (o.why === 'briefing' && o.case_task) run(db, 'UPDATE overview_tasks SET owes = 1 WHERE overview_id = ? AND task_id = ? AND taken_change IS NOT change_id', o.id, o.case_task);
  const due = again && o.why !== 'briefing' && o.status === 'open';
  set(db, o.id, { work: due ? 'due' : null, advisor: null, launch_id: null, given_at: null, reason: why, ...(o.why === 'briefing' ? { case_task: null } : {}) });
  logEvent(db, 'overview-back', `overview O${o.id}: ${why}${due ? '; it waits for another session' : ''}`);
}

/** How many sessions may end on one update before it is left until something changes. */
const TRIES = 2;

/** A session ended, or stopped, without an answer. */
export function overviewLost(db: DB, o: OverviewRow, why: string): void {
  const tries = o.tries + 1;
  set(db, o.id, { tries });
  takeBack(db, o, why, tries < TRIES);
}

// ---------------------------------------------------------------- what a session is given

const OTHER_WORKSPACE = 'a task of another workspace';

/** The files one member changes, each with its line counts, at the commit kept for it. */
function filesOf(db: DB, t: TaskRow, m: MemberRow): { path: string; text: string }[] {
  if (!m.commit_sha) return [];
  try {
    return git(t.repo, 'diff', '--numstat', '--no-renames', startOf(db, t, m.commit_sha), m.commit_sha).split('\n').filter(Boolean).map((l) => {
      const [added, removed, path] = l.split('\t') as [string, string, string];
      return { path, text: `${path} (${added === '-' ? 'binary' : `+${added} -${removed}`})` };
    });
  } catch {
    return [];
  }
}

/** What of a member the overview has not taken in, in words; null for nothing, or while there is no overview. */
function freshOf(db: DB, m: MemberRow, written: boolean): string | null {
  if (!written) return null;
  if (m.taken_brief === null) return 'the task itself, which joined the stack since';
  const what = [
    m.taken_brief !== briefOf(db, m.task_id) ? 'its brief' : '', m.plan_id !== null && m.taken_plan !== m.plan_id ? 'its plan' : '',
    m.change_id !== null && m.taken_change !== m.change_id ? 'its change' : '',
  ].filter(Boolean);
  return what.length ? what.join(' and ') : null;
}

/**
 * Writes stack/ in a task's case: index.md, which a session reads whole, and
 * behind it the overview, every member, and each one's brief, plan, and change.
 * Returns what the index holds of each member; null for a task in no stack.
 */
export function writeStack(db: DB, taskId: string, caseDir: string, newFirst = false): { o: OverviewRow; given: Given[] } | null {
  const o = overviewOf(db, taskId);
  if (!o) return null;
  const dir = join(caseDir, 'stack');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const rows = rowsOf(db, o.id);
  const members = stackMembers(db, o);
  const v = latest(db, o.id);
  const page = v?.text ? parseOverview(v.text) : null;
  const files = new Map(rows.map((m) => [m.task_id, filesOf(db, q.task(db, m.task_id)!, m)]));
  const mine = new Set(files.get(taskId)!.map((f) => f.path));
  const far = distances(members, taskId);
  const elsewhere = new Set(all<{ id: string }>(db, `SELECT a.task_id AS id FROM task_after a JOIN overview_tasks m ON m.task_id = a.task_id AND m.overview_id = ?1
    JOIN tasks t ON t.id = a.after JOIN initiatives i ON i.id = t.initiative_id WHERE i.client != ?2
    UNION SELECT a.after FROM task_after a JOIN overview_tasks m ON m.task_id = a.after AND m.overview_id = ?1
    JOIN tasks t ON t.id = a.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE i.client != ?2`, o.id, o.client).map((r) => r.id));
  const index: IndexMember[] = rows.map((m) => {
    const s = members.find((x) => x.id === m.task_id)!;
    const t = q.task(db, m.task_id)!;
    writeMember(db, t, m, join(dir, t.id));
    return {
      id: t.id, label: s.label ?? s.title, entry: page?.entries.get(t.id)?.text ?? null, state: `${s.state}${elsewhere.has(t.id) ? `, linked to ${OTHER_WORKSPACE}` : ''}`,
      fresh: freshOf(db, m, !!page), distance: far.get(t.id) ?? rows.length, brief: t.brief, files: files.get(t.id)!.map((f) => f.text),
      both: t.id === taskId ? [] : files.get(t.id)!.map((f) => f.path).filter((f) => mine.has(f)), dir: join(dir, t.id),
    };
  });
  const [overviewFile, membersFile] = [join(dir, 'overview.md'), join(dir, 'members.md')];
  writeFileSync(overviewFile, v?.text ?? 'No overview is written yet.\n');
  if (v?.svg) writeFileSync(join(dir, 'design.svg'), v.svg);
  writeFileSync(membersFile, `${index.map((m) => `- ${m.id} (${m.label}): ${m.state}${m.fresh ? `; NEW since the overview: ${m.fresh}` : ''}`).join('\n')}\n`);
  const { text, shown } = stackIndex({
    me: taskId, place: placeLine({ members, me: taskId, open: null, written: !!v, changed: false }), purpose: page?.purpose ?? '', design: page?.design ?? '', members: index, diagram: page?.diagram ?? null,
    svg: v?.svg ? { path: join(dir, 'design.svg'), bytes: Buffer.byteLength(v.svg) } : null, overviewFile, membersFile, dir, newFirst,
  });
  writeFileSync(join(dir, 'index.md'), text);
  return { o, given: rows.map((m) => ({ id: m.task_id, brief: briefOf(db, m.task_id), plan: m.plan_id, change: m.change_id, whole: shown.has(m.task_id) })) };
}

/** How a submission's input in the repository is kept (src/engine.ts): "plan.md at <commit> (git show <commit>:plan.md)". */
const INPUT = /^(.+) at ([0-9a-f]+) \(git show \2:\1\)$/;

function writeMember(db: DB, t: TaskRow, m: MemberRow, dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'brief.md'), `${t.brief.trim() || '(no brief)'}\n`);
  const plan = m.plan_id === null ? undefined : one<{ commit_sha: string; inputs_json: string }>(db, 'SELECT commit_sha, inputs_json FROM submissions WHERE id = ?', m.plan_id);
  if (plan) {
    const files = (JSON.parse(plan.inputs_json) as string[]).map((f) => INPUT.exec(f)?.[1] ?? (f.startsWith('/') ? relative(worktreeOf(db, t), f) : f));
    writeFileSync(join(dir, 'plan.md'), `${files.map((f) => {
      try {
        return `<!-- ${f} at ${plan.commit_sha.slice(0, 10)} -->\n\n${git(t.repo, 'show', `${plan.commit_sha}:${f}`)}`;
      } catch {
        return `(${f} is not in commit ${plan.commit_sha.slice(0, 10)})`;
      }
    }).join('\n') || `(its submission named no file; its commit is ${plan.commit_sha})`}\n`);
  }
  const text = mergedText(db, t);
  if (text !== null) writeFileSync(join(dir, 'pr.md'), text);
  else if (m.commit_sha) {
    try {
      writeFileSync(join(dir, 'change.patch'), git(t.repo, 'diff', startOf(db, t, m.commit_sha), m.commit_sha));
    } catch (e) {
      writeFileSync(join(dir, 'change.patch'), `(git cannot show it: ${(e as Error).message.split('\n')[0]})\n`);
    }
  }
}

const worktreeOf = (db: DB, t: TaskRow): string => q.participantsOf(db, t.id).find((p) => p.role === 'author')?.worktree ?? t.repo;

/** The text the PR of a merged member went in with; null for any other. */
function mergedText(db: DB, t: TaskRow): string | null {
  if (q.pr(db, t.id)?.state !== 'MERGED') return null;
  return one<{ text: string }>(db, `SELECT d.text FROM questions x JOIN documents d ON d.id = x.approved_doc WHERE x.task_id = ? AND x.kind = 'pr-body' ORDER BY x.id DESC LIMIT 1`, t.id)?.text ?? null;
}

/** How many links lie between a member and each other one, whichever way they run. */
function distances(members: readonly StackMember[], from: string): Map<string, number> {
  const out = new Map([[from, 0]]);
  for (const queue = [from]; queue.length;) {
    const at = queue.shift()!;
    const me = members.find((m) => m.id === at)!;
    for (const m of members) {
      if (out.has(m.id) || !([me.parent, ...me.also].includes(m.id) || [m.parent, ...m.also].includes(at))) continue;
      out.set(m.id, out.get(at)! + 1);
      queue.push(m.id);
    }
  }
  return out;
}

/** Writes the stack's files anew for the session that has the update, and keeps what they hold: V<n>, and the version it starts from. */
export function takeReading(db: DB, taskId: string, caseDir: string, participant: string): { reading: number; version: number; o: OverviewRow; svg: boolean } {
  const w = writeStack(db, taskId, caseDir, true);
  if (!w) throw new Error(`${taskId} is in no stack any more`);
  const v = latest(db, w.o.id);
  const r = run(db, 'INSERT INTO overview_readings (overview_id, version, participant, links, members, at) VALUES (?, ?, ?, ?, ?, ?)',
    w.o.id, v?.n ?? 0, participant, linksHash(db, w.o.id, rowsOf(db, w.o.id)), JSON.stringify(w.given), now());
  return { reading: r.lastId, version: v?.n ?? 0, o: w.o, svg: !!v?.svg };
}

// ---------------------------------------------------------------- the session's answer

/** What is wrong with an answer, in words, or null: for the command, where it can read the database, and for the pass. */
export function answerProblem(db: DB, participant: string | undefined, ref: string, handed: { text: string; svg: string | null; why: string } | null): string | null {
  const p = participant ? q.participant(db, participant) : undefined;
  const client = advisorWorkspace(db, p);
  if (!p || !client || isMemoryMaker(db, p)) return "only a workspace's advisor sends this";
  const r = one<ReadingRow>(db, 'SELECT * FROM overview_readings WHERE id = ?', Number(/^V(\d+)$/i.exec(ref)?.[1] ?? -1));
  const o = r && byId(db, r.overview_id);
  if (!r || !o || r.participant !== p.id) return `${ref} names no reading of yours: it is in the prompt that gave you the overview`;
  if (o.work !== 'given' || o.advisor !== p.id) return `the overview O${o.id} is not waiting for you: you handed it in, or it was called off`;
  // Told in the pass, with a new reading to work from.
  if (outdated(db, o, r)) return null;
  const ids = (JSON.parse(r.members) as Given[]).map((m) => m.id);
  if (!handed) {
    // The version kept answers for the reading's members as a new one would: one that lacks a task that joined does not hold.
    const v = latest(db, o.id);
    if (!v?.text) return 'there is no overview yet to keep: hand one in with callboard stack submit';
    const lacks = overviewProblems(v.text, ids, v.svg);
    return lacks.length ? `version ${v.n} does not fit the stack any more: ${lacks.join(' ')} Hand in a new one with callboard stack submit` : null;
  }
  if (!handed.why.trim() || handed.why.length > WHY_LIMIT || handed.why.trim().includes('\n')) return `--why is one sentence, at most ${WHY_LIMIT} characters: what changed in the overview, and why`;
  const problems = overviewProblems(handed.text, ids, handed.svg);
  return problems.length ? problems.join(' ') : null;
}

/** Whether the overview moved on since a reading: a newer version, another overview in its place, or a later reading. */
const outdated = (db: DB, o: OverviewRow, r: ReadingRow): boolean =>
  o.status !== 'open' || (latest(db, o.id)?.n ?? 0) !== r.version || !!one(db, 'SELECT 1 FROM overview_readings WHERE overview_id = ? AND participant = ? AND id > ?', o.id, r.participant, r.id);

/**
 * callboard stack submit and stack same: the overview as its session leaves
 * it. again gives the session the overview anew, when what it read is not what
 * there is now.
 */
export function ingestOverview(c: Ctx, d: Record<string, unknown>, again: (o: OverviewRow, participant: string, why: string) => void): void {
  const { db } = c;
  const participant = String(d['participant'] ?? '');
  const same = d['same'] === true;
  const what = same ? 'stack same' : 'stack submit';
  const handed = same ? null : { text: String(d['text'] ?? ''), svg: typeof d['svg'] === 'string' ? d['svg'] : null, why: String(d['why'] ?? '') };
  const problem = answerProblem(db, participant, String(d['from'] ?? ''), handed);
  if (problem) throw new Error(`${what}: ${problem}`);
  const r = one<ReadingRow>(db, 'SELECT * FROM overview_readings WHERE id = ?', Number(String(d['from']).slice(1)))!;
  // A link made since the last pass may have joined this stack to another: its answer is then for less than the stack.
  tx(db, () => syncMembers(db, byId(db, r.overview_id)!.client));
  const o = byId(db, r.overview_id)!;
  if (outdated(db, o, r)) {
    const next = o.status === 'replaced' ? lastOf(db, o) : o.status === 'open' ? o : undefined;
    if (o.status !== 'open') set(db, o.id, { work: null, advisor: null });
    if (next && (next.id === o.id || next.work !== 'given')) again(next, participant, next.id === o.id ? 'a newer version was handed in since you read it' : 'a link joined this stack to another, whose overview covers both now');
    return;
  }
  const n = r.version + 1;
  tx(db, () => {
    if (handed) {
      run(db, 'INSERT INTO overview_versions (overview_id, n, text, svg, why, written_by, briefing_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', o.id, n, handed.text.trim(), handed.svg, handed.why.trim(), participant,
        o.why === 'briefing' && o.case_task ? latestBriefing(db, o.case_task)?.id ?? null : null, String(d['at'] ?? now()));
    }
    // Only what the reading held, and showed whole, counts as taken in.
    for (const m of JSON.parse(r.members) as Given[]) {
      if (m.whole) run(db, 'UPDATE overview_tasks SET taken_brief = ?1, taken_plan = ?2, taken_change = ?3, owes = CASE WHEN change_id IS ?3 THEN 0 ELSE owes END WHERE overview_id = ?4 AND task_id = ?5', m.brief, m.plan, m.change, o.id, m.id);
    }
    set(db, o.id, { taken_links: r.links, work: null, advisor: null, launch_id: null, given_at: null, reason: null, tries: 0 });
    logEvent(db, 'overview-answered', handed ? `overview O${o.id}, version ${n}: ${handed.why.trim()}` : `overview O${o.id}: version ${r.version} still holds`, { participant });
  });
  c.out(handed ? `overview O${o.id}: version ${n} is written` : `overview O${o.id}: its advisor read it again, and it still holds`);
}

/** The overview that took the place of one, through others. */
function lastOf(db: DB, o: OverviewRow): OverviewRow | undefined {
  const next = o.replaced_by === null ? undefined : byId(db, o.replaced_by);
  return next?.status === 'replaced' ? lastOf(db, next) : next?.status === 'open' ? next : undefined;
}

// ---------------------------------------------------------------- what the developer reads

/** How a member stands, for the order and for a place line. */
function stateOf(db: DB, t: TaskRow): { state: string; short: string } {
  const pr = q.pr(db, t.id);
  if (pr?.state === 'MERGED') return { state: `merged, PR #${pr.number}`, short: 'merged' };
  if (t.closed_at) return t.outcome === 'abandoned' || t.outcome === 'no-go' ? { state: 'dropped', short: 'dropped' } : { state: 'done', short: 'done' };
  if (pr && pr.state !== 'CLOSED') return { state: `PR #${pr.number} open`, short: `PR #${pr.number}` };
  const at = t.parked_at ? 'parked' : hasStarted(db, t.id) ? 'in progress' : 'not started';
  return { state: at, short: at };
}

/** The members, each with its label, what it builds on, and how it stands now. */
export function stackMembers(db: DB, o: OverviewRow): StackMember[] {
  const rows = rowsOf(db, o.id);
  const links = linksAmong(db, o.id);
  const text = latest(db, o.id)?.text;
  const entries = text ? parseOverview(text).entries : null;
  return rows.map((m) => {
    const t = q.task(db, m.task_id)!;
    const deps = links.filter((l) => l.task === t.id).map((l) => l.after);
    // Where it stood last, which a merge below does not change; before it stood anywhere, the first it was linked to.
    const on = one<{ on_task: string }>(db, 'SELECT on_task FROM stack_moves WHERE task_id = ? AND on_task IS NOT NULL ORDER BY id DESC LIMIT 1', t.id)?.on_task;
    const parent = on !== undefined && deps.includes(on) ? on : deps[0] ?? null;
    return {
      id: t.id, title: taskName(t), label: entries?.get(t.id)?.label ?? null, parent, also: deps.filter((d) => d !== parent), base: t.base, ...stateOf(db, t),
      planned: !!text && m.change_id !== null && m.taken_change !== m.change_id,
    };
  });
}

/** Whether an overview is written, or is to come: false where the advisor is off for all of it, so nothing says to wait for one. */
const toCome = (db: DB, o: OverviewRow): boolean => !!latest(db, o.id) || advised(db, rowsOf(db, o.id)).length > 0;

const unreadChange = (db: DB, o: OverviewRow): boolean => o.read_version !== null && (latest(db, o.id)?.n ?? 0) > o.read_version;

/** A task's place in its stack, in one line; null for a task in none. open: how to open the overview, a key or a command. */
export function stackLine(db: DB, taskId: string, open: string): string | null {
  const o = overviewOf(db, taskId);
  return o ? placeLine({ members: stackMembers(db, o), me: taskId, open: toCome(db, o) ? open : null, written: !!latest(db, o.id), changed: unreadChange(db, o) }) : null;
}

/** The same for the console, whose key s opens the overview beside the question; with the version and whether it changed since the developer read it. */
export function stackNote(db: DB, taskId: string): { id: string; place: string; version: number | null; changed: boolean; state: string } | null {
  const o = overviewOf(db, taskId);
  // state: every member as it stands, whether its entry is as planned too, and how an update stands, as a hash, so a page that shows them knows when to read them again.
  return o ? { state: hash(JSON.stringify([stackMembers(db, o), o.work, o.reason])), id: `O${o.id}`, place: stackLine(db, taskId, 's')!, version: latest(db, o.id)?.n ?? null, changed: unreadChange(db, o) } : null;
}

/** How an update of the overview stands; null when none is under way. */
function workLine(db: DB, o: OverviewRow): string | null {
  if (o.work === 'given') return `${q.participant(db, o.advisor!)?.agent_name ?? 'An advisor session'} is ${latest(db, o.id) ? 'going over it' : 'writing it'} since ${ago(o.given_at)}`;
  if (o.work === 'due') return `${latest(db, o.id) ? 'An update' : 'It'} is due${o.reason ? `: ${o.reason}` : '; an advisor session takes it next'}`;
  return latest(db, o.id) || !toCome(db, o) ? null : o.reason ? `The last session for it came to nothing: ${o.reason}` : 'It is written once the plan is still for ten minutes, or an hour after its first link';
}

export interface StackView {
  id: string;
  task: string;
  /** The task's place, in one line. */
  place: string;
  /** The order of the PRs, one line each, drawn from the links. */
  order: string[];
  /** The version shown; null before the first. */
  version: number | null;
  written: string;
  /** The page as Markdown, and its diagram when that is an SVG; null before the first version. */
  text: string | null;
  svg: string | null;
  /** How an update stands, in words; null for none. */
  work: string | null;
  /** What changed since a version: why, each time, and the lines; the diagram before, when it was another. */
  changed: { since: number; whys: string[]; changes: Change[]; svg: string | null; drawn: boolean } | null;
}

/** The overview as the developer reads it beside a task: with what changed since the version they read last, or since the one given. */
export function stackView(db: DB, taskId: string, since?: number): StackView {
  const o = overviewOf(db, taskId);
  if (!q.task(db, taskId)) throw new Error(`no task ${taskId}`);
  if (!o) throw new Error(`${taskId} is in no stack: no open task depends on it, and it depends on none (callboard task after)`);
  const members = stackMembers(db, o);
  const v = latest(db, o.id);
  const from = since ?? o.read_version ?? v?.n;
  const old = v && from !== undefined && from < v.n ? one<VersionRow>(db, 'SELECT * FROM overview_versions WHERE overview_id = ? AND n = ?', o.id, from) : undefined;
  if (since !== undefined && !one(db, 'SELECT 1 FROM overview_versions WHERE overview_id = ? AND n = ?', o.id, since)) throw new Error(`the overview O${o.id} has no version ${since}`);
  return {
    id: `O${o.id}`, task: taskId, place: placeLine({ members, me: taskId, open: null, written: !!v, changed: false }), order: orderTree(members, taskId),
    version: v?.n ?? null, written: v ? `${ago(v.at)} by ${q.participant(db, v.written_by)?.agent_name ?? v.written_by}` : '',
    text: v?.text ? overviewPage(v.text, members) : null, svg: v?.svg ?? null, work: workLine(db, o),
    changed: v && old ? {
      since: old.n, whys: all<{ why: string }>(db, 'SELECT why FROM overview_versions WHERE overview_id = ? AND n > ? ORDER BY n', o.id, old.n).map((x) => x.why),
      changes: overviewChanges(old.text ?? '', v.text ?? ''), svg: old.svg, drawn: old.svg !== v.svg,
    } : null,
  };
}

/** Records the developer's read of a version: the console's, which names the overview and version it showed, and stack show's. Another overview may have taken its place since, with the same version number. */
export function readStack(db: DB, taskId: string, ref: string, version: number): string {
  const o = overviewOf(db, taskId);
  if (o && ref.toUpperCase() !== `O${o.id}`) throw new Error(`${ref} is not the overview of ${taskId}'s stack now: that is O${o.id}. No read is recorded`);
  if (!o || !one(db, 'SELECT 1 FROM overview_versions WHERE overview_id = ? AND n = ?', o.id, version)) throw new Error(`${taskId}'s stack has no overview version ${version}`);
  if (version > (o.read_version ?? 0)) {
    set(db, o.id, { read_version: version, read_at: now() });
    logEvent(db, 'overview-read', `overview O${o.id}, version ${version}, read by the developer`, { task: taskId });
  }
  return `your read of the overview O${o.id} is recorded`;
}

/** Where the drawings of an overview are written for a program to open. */
const drawings = (id: number): string => join(callboardHome(), 'overviews', `O${id}`);

/** callboard stack show. terminal: the output is one, so timg may draw an SVG there. */
export function showStack(db: DB, taskId: string, o: { developer: boolean; since?: number; terminal: boolean; say: (s: string) => void }): void {
  const v = stackView(db, taskId, o.since);
  const draw = (svg: string, name: string, what: string) => {
    const dir = drawings(Number(v.id.slice(1)));
    mkdirSync(dir, { recursive: true });
    const path = join(dir, name);
    writeFileSync(path, svg);
    o.say(`${what} is an SVG: ${path}\nThe console shows it: :stack ${taskId}${consoleAt(overviewOf(db, taskId)!.client)}`);
    if (o.terminal) o.say(drawHere(path));
  };
  o.say([
    v.place, '', ...v.order, '',
    ...(v.version === null ? [`The overview is not written yet.${v.work ? ` ${v.work}.` : ''}`] : [`Overview ${v.id}, version ${v.version}, written ${v.written}.${v.work ? ` ${v.work}.` : ''} To ask about it: callboard advisor consult overview:${v.id} "<question>"`]),
  ].join('\n'));
  if (v.changed) {
    const x = v.changed;
    o.say(['', o.since === undefined ? 'What changed since you read it:' : `What changed since version ${x.since}:`, ...x.whys.map((w) => `  ${w}`),
      ...x.changes.flatMap((ch) => ['', `  ${ch.section}`, ...ch.lines.map((l) => `  ${l.sign} ${l.text}`)])].join('\n'));
    if (x.drawn && x.svg) draw(x.svg, `v${x.since}.svg`, 'The drawing before');
  }
  if (v.text) o.say(`\n${v.text}`);
  if (v.svg) draw(v.svg, `v${v.version}.svg`, 'The drawing');
  if (o.developer && v.version !== null) readStack(db, taskId, v.id, v.version);
}

/** Where the workspace's console was served last, to follow the words that name it. */
function consoleAt(client: string): string {
  const file = join(callboardHome(), 'console.json');
  try {
    const { ports } = JSON.parse(existsSync(file) ? readFileSync(file, 'utf8') : '{}') as { ports?: Record<string, number> };
    const port = ports?.[client] ?? ports?.['*'];
    return port ? ` (http://127.0.0.1:${port}, where one runs)` : '';
  } catch {
    return '';
  }
}

/** Draws an image in this terminal with timg, where it is installed; what to say after it. */
function drawHere(path: string): string {
  const r = spawnSync('timg', [path], { stdio: ['ignore', 'inherit', 'ignore'] });
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return 'With timg installed, it is drawn here too.';
  if (r.error || r.status !== 0) return 'timg could not draw it: open the file, or the console.';
  return process.env['TMUX'] ? 'In tmux, small text in it may not be readable: the console shows it in full.' : '';
}

/** callboard stack ask: an update now, whatever the limits. */
export function askStack(db: DB, taskId: string): string {
  const o = overviewOf(db, taskId);
  if (!o) throw new Error(q.task(db, taskId) ? `${taskId} is in no stack, so it has no overview` : `no task ${taskId}`);
  if (!advised(db, rowsOf(db, o.id)).length) throw new Error(`the advisor is off for this work: callboard pref set --initiative ${q.task(db, taskId)!.initiative_id} advisor on`);
  // They ask for it now: a session is tried now, whatever Callboard was waiting for.
  clearDown(db, o.client);
  if (o.work === 'given') return `overview O${o.id}: ${workLine(db, o)}`;
  if (o.work !== 'due') makeDue(db, o, 'asked', null);
  return `overview O${o.id}: an advisor session goes over it next; callboard stack show ${taskId}`;
}

/** callboard stack skip: the developer calls off the update under way. */
export function skipStack(db: DB, taskId: string): string {
  const o = overviewOf(db, taskId);
  if (!o) throw new Error(q.task(db, taskId) ? `${taskId} is in no stack, so it has no overview` : `no task ${taskId}`);
  if (!o.work) throw new Error(`no update of the overview O${o.id} is under way`);
  // Not again by itself for an hour, as after any session for it.
  set(db, o.id, { own_at: now() });
  takeBack(db, o, 'you called it off', false);
  return `overview O${o.id}: the update is called off. To have one later: callboard stack ask ${taskId}`;
}

/** What a consult about an overview is about: its text, its order, and the changes a session has not taken in. */
export function overviewItem(db: DB, ref: string): { o: OverviewRow; task: TaskRow; title: string; text: string } {
  const o = overviewNamed(db, ref);
  if (!o || o.status !== 'open') throw new Error(`no overview ${ref}: callboard stack show <task> names the one of a task's stack`);
  const task = caseTask(db, { ...o, why: null }) ?? q.task(db, rowsOf(db, o.id)[0]!.task_id)!;
  const v = latest(db, o.id);
  const order = ['The order, from the links:', '', ...orderTree(stackMembers(db, o), null)].join('\n');
  return { o, task, title: `Overview ${ref} of the stack of ${rowsOf(db, o.id).map((m) => m.task_id).join(', ')}${v ? `, version ${v.n}` : ''}`, text: `${order}\n\n${v?.text ?? 'No overview is written yet.'}${v?.svg ? `\n\nIts diagram, as SVG:\n\n${v.svg}` : ''}` };
}

/** What is wrong with a briefing for the stack its task is in, or for being in none; null for nothing. */
export function stackProblem(db: DB, taskId: string, text: string): string | null {
  if (!overviewOf(db, taskId)) return stackPoints(text).length ? `${taskId} is in no stack: leave out [stack], and say what the point is about.` : null;
  const names = namesHeld(text, membersHeld(db, taskId), remotesOf(db, taskId));
  return names.length ? `the briefing names ${names.join(', ')}, which has no PR yet, where the PR's readers would see it. Leave the name and the plan out there, or say it in a point that starts with [stack], which is never posted.` : null;
}

/** The names of the remotes that the repositories of a task's stack have. A repository that cannot be read here, as in a session's lane, gives none: the pass checks the briefing again. */
function remotesOf(db: DB, taskId: string): string[] {
  const repos = new Set(rowsOf(db, overviewOf(db, taskId)!.id).flatMap((m) => q.task(db, m.task_id)?.repo ?? []));
  return [...new Set([...repos].flatMap((repo) => {
    try {
      return git(repo, 'remote').split('\n').filter(Boolean);
    } catch {
      return [];
    }
  }))];
}

/** The members of a task's stack that have no PR of their own, besides the task: their names stay off GitHub. */
function membersHeld(db: DB, taskId: string): { id: string; branch: string; title: string; name: string }[] {
  const o = overviewOf(db, taskId);
  return o ? rowsOf(db, o.id).filter((m) => m.task_id !== taskId && !q.pr(db, m.task_id)).flatMap((m) => q.task(db, m.task_id) ?? []).map((t) => ({ id: t.id, branch: t.branch, title: t.title, name: t.name })) : [];
}
