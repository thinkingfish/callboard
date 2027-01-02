// callboard workspace rename: what refuses it, and the one transaction that
// is the rename. It changes every row that has the workspace's name, an ID
// made from it, or a path under its folders (src/core/rename.ts says which),
// and records the folders to move. The moves follow it, and any pass or
// command finishes them (src/renamemoves.ts).
import { readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { type DB, logEvent, now, setSetting, tx } from './db.ts';
import { type ParticipantRow, type TaskRow, all, one, q, run } from './store.ts';
import type { Ctx } from './engine.ts';
import { AmbiguousKey, ID_KINDS, type IdKind, type KeyNames, movedPath, NEW_NAME, NEW_NAME_MAX, RENAME_COLUMNS, renameKey, type RenamedIds, renamePrompt, renameTitle, standingId, standingIds } from './core/rename.ts';
import { laneDirName } from './core/lanes.ts';
import { callboardHome } from './paths.ts';
import { crashPoint } from './faults.ts';
import { ADVISOR_LIFECYCLE, advisorHome, advisorIds, isMemoryMaker, memoryMakerIds, poolSession, requeueUnsent, standbyWanted } from './advisor.ts';
import { WRITER_LIFECYCLE, writerHome, writerIds, writerOn } from './writer.ts';
import { closeInProgress } from './close.ts';
import { parkState } from './park.ts';
import { shellWord } from './prefs.ts';
import { originOf } from './rejected.ts';
import { schedulesOf } from './schedule.ts';
import { readSpool } from './spool.ts';
import { plural } from './view.ts';
import { type Move, pendingRename, present, RENAME_SETTING, renameLeftText, RENAME_ACTION, workspaceNow } from './renamemoves.ts';

/** The folders that take a workspace's name as it is, and the standing initiative each is for. */
const HOMES = [
  { dir: 'advisors', lifecycle: ADVISOR_LIFECYCLE, of: advisorHome, seat: 'advisor' },
  { dir: 'writers', lifecycle: WRITER_LIFECYCLE, of: writerHome, seat: 'writer' },
] as const;

/** Where a path leads, whether or not it is there: its nearest existing ancestor as it really is, and the rest of it. */
function realHome(path: string): string {
  let at = path;
  const rest: string[] = [];
  while (!present(at, statSync) && dirname(at) !== at) {
    rest.unshift(basename(at));
    at = dirname(at);
  }
  return join(realpathSync(at), ...rest);
}

const within = (p: string, dir: string): boolean => p.startsWith(dir.endsWith(sep) ? dir : dir + sep);
const overlap = (a: string, b: string): boolean => a === b || within(a, b) || within(b, a);

/** Whether the workspace ever had this standing seat, so its folder holds something of its own. */
const hadSeat = (db: DB, client: string, lifecycle: string): boolean => !!one(db, 'SELECT 1 FROM initiatives WHERE client = ? AND lifecycle = ?', client, lifecycle);

/** The folders the rename moves. An advisor's or writer's folder the workspace never used stays: with an odd name it may be another's. */
function movesFor(db: DB, from: string, to: string): Move[] {
  const homes = HOMES.filter((h) => hadSeat(db, from, h.lifecycle)).map((h) => ({ from: h.of(from), to: h.of(to) }));
  const lanes = ['spool', 'status', 'lanes'].map((d) => ({ from: join(callboardHome(), d, laneDirName(from)), to: join(callboardHome(), d, laneDirName(to)) }));
  return [...homes, ...lanes].filter((m) => m.from !== m.to);
}

/** The IDs of the workspace's own standing initiatives, their tasks, and their participants, by table: an ordinary initiative may have the ID of a standing task. */
function ownStandingIds(db: DB, client: string): Record<IdKind, string[]> {
  const ini = 'SELECT id FROM initiatives WHERE client = ? AND lifecycle IN (?, ?)';
  const task = `SELECT id FROM tasks WHERE initiative_id IN (${ini})`;
  const ids = (sql: string) => all<{ id: string }>(db, sql, client, ADVISOR_LIFECYCLE, WRITER_LIFECYCLE).map((r) => r.id);
  return { initiative: ids(ini), task: ids(task), participant: ids(`SELECT id FROM participants WHERE task_id IN (${task})`) };
}

/** The most advisor slots looked for under the new name: as many as a pool's slot numbers go. */
const MAX_SLOT = 64;

/** The IDs the new name would use that something else of the same table has. */
function takenIds(db: DB, from: string, to: string): string[] {
  const own = ownStandingIds(db, from);
  const seats = [writerIds(to), memoryMakerIds(to), ...Array.from({ length: MAX_SLOT }, (_, k) => advisorIds(to, k + 1))];
  return ID_KINDS.flatMap((kind) => {
    const wanted = new Set([...own[kind].map((id) => standingId(id, from, to)), ...seats.map((x) => x[kind])]);
    return [...wanted].filter((id) => !own[kind].includes(id) && !!one(db, `SELECT 1 FROM ${kind}s WHERE id = ?`, id));
  });
}

/** Where a folder leads, or null for a path no folder can have: one too long, or a link that leads back to itself. */
function usableHome(path: string): string | null {
  try {
    return realHome(path);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENAMETOOLONG' || code === 'ELOOP') return null;
    throw e;
  }
}

/** Why a name is none a workspace can take, whatever else there is; null when it is one. */
function badName(name: string): string | null {
  if (!NEW_NAME.test(name)) return `${JSON.stringify(name)} is not a name a workspace can take: use letters, digits, '.', '_', and '-', with a letter or a digit first. Folders and tmux sessions are named for it`;
  return name.length > NEW_NAME_MAX ? `${name} has ${name.length} characters; a name a workspace can take has at most ${NEW_NAME_MAX}` : null;
}

/**
 * Why a new workspace cannot have this name: it is no plain folder name, or
 * its advisor's or writer's folder would be, hold, or lie in another
 * workspace's. A name was any text once, so ./acme has acme's. A workspace
 * named .. has a folder around every other's; that alone refuses no name.
 */
export function newWorkspaceProblem(db: DB, name: string): string | null {
  const bad = badName(name);
  if (bad) return bad;
  const others = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  for (const h of HOMES) {
    const home = realHome(h.of(name));
    const root = realHome(join(callboardHome(), h.dir));
    const o = others.find((x) => {
      const its = usableHome(h.of(x));
      if (its === null) return false;
      const aroundAll = its === root || within(root, its);
      return its === home || within(its, home) || (!aroundAll && within(home, its));
    });
    if (o !== undefined) return `workspace ${name} would share ${home} with workspace ${o}; pick another name`;
  }
  return null;
}

/** Why the names or the folders do not allow it: these do not pass with time. */
function nameProblems(db: DB, from: string, to: string): string[] {
  const now = workspaceNow(db, from);
  if (!q.client(db, from)) return [now ? `workspace ${from} is ${now} now: callboard workspace rename ${shellWord(now)} <new>` : `no workspace ${from}`];
  if (from === to) return [`${from} is its name already`];
  const bad = badName(to);
  if (bad) return [bad];
  if (q.client(db, to)) return [`${to} is a workspace already; pick another name`];
  const holder = workspaceNow(db, to);
  if (holder && holder !== from) return [`${to} is a former name of workspace ${holder}, and still works for it. Pick another name, or free that one: callboard workspace forget ${shellWord(to)}`];
  const taken = takenIds(db, from, to);
  if (taken.length) return [`workspace ${to} would need the ID ${taken[0]} for its advisor or writer, which is in use; pick another name`];
  try {
    const full = movesFor(db, from, to).filter((m) => present(m.to) && !(readdirOrFile(m.to)?.length === 0));
    if (full.length) return full.map((m) => `${m.to} is there already and is not empty; look at what it holds, move it away, and try again`);
    // Whether each folder is there to move is asked now too, so one that cannot be looked at refuses the rename.
    for (const m of movesFor(db, from, to)) present(m.from);
    return homeProblems(db, from, to);
  } catch (e) {
    const { code, path } = e as NodeJS.ErrnoException;
    if (!code || !path) throw e;
    return [`Callboard cannot look at ${path} (${code}), so it cannot tell what has to move; fix that, and try again`];
  }
}

/** A folder's entries, or null for what is no folder. */
function readdirOrFile(path: string): string[] | null {
  try {
    return readdirSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOTDIR' && (e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    return null;
  }
}

/** A folder two workspaces would share, before the rename or after it. A name was any text once, so ./acme and acme have the same one. */
function homeProblems(db: DB, from: string, to: string): string[] {
  const out: string[] = [];
  const others = all<{ name: string }>(db, 'SELECT name FROM clients WHERE name != ? ORDER BY name', from).map((r) => r.name);
  for (const h of HOMES) {
    const sharing = (home: string) => others.filter((o) => overlap(realHome(h.of(o)), home));
    if (hadSeat(db, from, h.lifecycle)) {
      const home = realHome(h.of(from));
      if (!within(home, realHome(join(callboardHome(), h.dir)))) {
        out.push(`workspace ${from}'s ${h.seat} folder is ${home}, outside ${join(callboardHome(), h.dir)}, so Callboard does not move it`);
        continue;
      }
      const o = sharing(home);
      if (o.length) out.push(`workspaces ${from} and ${o.join(', ')} share ${home}, so Callboard cannot tell whose files are there. A workspace that never had ${h.seat === 'advisor' ? 'an advisor' : 'a writer'} can be renamed out of the way first`);
    }
    const next = realHome(h.of(to));
    const o = sharing(next);
    if (o.length) out.push(`workspace ${to} would share ${next} with workspace ${o.join(', ')}; pick another name, or rename ${o.length === 1 ? 'that one' : 'those'} first`);
  }
  return out;
}

/** A launch that may still bring a session up, whatever tmux shows. */
const COMING_UP = ['requested', 'started', 'unconfirmed', 'ambiguous'];

/** The workspace's live and launching sessions, and the parks and closes still under way, each with how to end it. */
function sessionProblems(c: Ctx, client: string): string[] {
  const db = c.db;
  const w = shellWord(client);
  const out: string[] = [];
  const later = new Set<string>();
  const unlessSet = new Set<string>();
  const quiet = (key: 'advisor.standby' | 'writer', value: string): string => {
    const set = one<{ value: string }>(db, "SELECT value FROM prefs WHERE layer = 'client' AND scope = ? AND key = ?", client, key)?.value;
    later.add(set === undefined ? `callboard pref unset --workspace <new> ${key}` : `callboard pref set --workspace <new> ${key} ${shellWord(set)}`);
    unlessSet.add(key);
    return `callboard pref set --workspace ${w} ${key} ${value}`;
  };
  // One question to tmux for all: it may run hundreds of other sessions, and most tasks here ended long ago.
  const up = c.adapter.sessions();
  const parts = all<ParticipantRow>(db, `SELECT p.* FROM participants p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id
    WHERE i.client = ? AND p.status != 'external' ORDER BY t.created_at, p.id`, client);
  const named = new Set<string>();
  for (const p of parts) {
    const l = q.latestLaunch(db, p.id);
    if (!l) continue;
    const alive = () => {
      if (!l.adapter_ref || !up.has(l.adapter_ref)) return false;
      const s = c.adapter.status(l.adapter_ref);
      return !!s?.alive && s.launchId === l.id;
    };
    if (!COMING_UP.includes(l.status) && !alive()) continue;
    const task = q.task(db, p.task_id)!;
    const who = `${p.id} (L${l.id}, ${COMING_UP.includes(l.status) ? 'starting' : 'running'})`;
    if (p.role === 'advisor') {
      if (isMemoryMaker(db, p)) {
        out.push(`${who}, the memory-maker: it ends by itself once the proposals that wait are settled; try again then; if it is stuck: callboard advisor restart --workspace ${w}, which ends the pool's sessions too, and a fresh one takes the proposals`);
        continue;
      }
      const s = poolSession(c, p);
      const off = standbyWanted(db, client) > 0 ? quiet('advisor.standby', '0') : null;
      if (s.state === 'busy') out.push(`${who}, an advisor: ${s.why}. Let it finish, then try again${off ? `; to keep the pool from starting another: ${off}` : ''}`);
      else if (s.state === 'standby') out.push(`${who}, an advisor on standby: ${off ?? 'the next pass ends it'}${off ? '; the next pass then ends it' : ''}`);
      else out.push(`${who}, an advisor with nothing to do: ${off ? `${off}, then ` : ''}callboard advisor free ${p.id}`);
      continue;
    }
    if (p.role === 'writer') {
      const off = writerOn(db, client) ? quiet('writer', 'off') : null;
      out.push(`${who}, the writer: ${off ? `${off}; it` : 'it'} finishes its input and ends by itself. Not to wait for that: callboard writer restart --workspace ${w}, ` +
        'which starts the input over later and loses the notes it has not sent yet');
      continue;
    }
    named.add(task.id);
    if (task.closed_at) out.push(`${who}: ${closeInProgress(db, task) ? `the close of ${task.id} is still ending it; try again in a minute` : `callboard close ${task.id}`}`);
    else if (parkState(task)?.kind === 'parking') out.push(`${who}: the park of ${task.id} waits for its note, and then ends it; try again then`);
    else out.push(`${who}: callboard park ${task.id}`);
  }
  // With no session up any more, a park or close may still have its last steps to take.
  for (const t of all<TaskRow>(db, 'SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? ORDER BY t.id', client)) {
    if (named.has(t.id)) continue;
    if (parkState(t)?.kind === 'parking') out.push(`the park of ${t.id} is not done; try again once callboard status says it is parked`);
    else if (closeInProgress(db, t)) out.push(`the close of ${t.id} is not done; try again in a minute`);
  }
  if (!out.length) return [];
  return [`workspace ${client} has sessions, which would go on under the old name. End each, then run this again:\n${out.map((l) => `  ${l}`).join('\n')}` +
    (later.size ? `\nAfterwards, to have ${unlessSet.size === 1 ? 'that preference' : 'those preferences'} as now:\n${[...later].map((l) => `  ${l}`).join('\n')}` : '')];
}

/** Signals of the workspace that the pass just before this left in the spool, as one that waits for GitHub. */
function signalProblems(db: DB, client: string): string[] {
  const n = readSpool().filter((s) => (s.lane === undefined ? originOf(db, s.data, undefined).client === client : s.lane === laneDirName(client))).length;
  return n ? [`${plural(n, 'signal')} from workspace ${client}'s sessions ${n === 1 ? 'waits' : 'wait'} to be taken in, for GitHub to answer or for the next pass; try again in a minute`] : [];
}

/** Why the workspace cannot be renamed now, with what to do about each reason; empty when it can. Call it with the tick lock held, after the spool was read. */
export function renameProblems(c: Ctx, from: string, to: string): string[] {
  const left = pendingRename(c.db);
  if (left) return [`${renameLeftText(left)}. First ${RENAME_ACTION}`];
  const name = nameProblems(c.db, from, to);
  if (name.length) return name;
  const sessions = sessionProblems(c, from);
  return sessions.length ? sessions : signalProblems(c.db, from);
}

/** Changes every row of the workspace to the new name. Rows of any other workspace stay as they are, whatever text they hold. */
function renameRows(db: DB, from: string, to: string, moves: readonly Move[]): void {
  const own = ownStandingIds(db, from);
  const ids = { initiative: standingIds(own.initiative, from, to), task: standingIds(own.task, from, to), participant: standingIds(own.participant, from, to) };
  const map: RenamedIds = { initiative: new Map(ids.initiative), task: new Map(ids.task), participant: new Map(ids.participant) };
  // The rows a function decides are read first and written one by one: few have a path, a key, or a title.
  const rewrite = (table: string, column: string, where: string, f: (v: string) => string, ...values: string[]) => {
    for (const r of all<{ id: number; v: string }>(db, `SELECT rowid AS id, ${column} AS v FROM ${table} WHERE ${column} IS NOT NULL AND ${where}`, ...values)) {
      const v = f(r.v);
      if (v !== r.v) run(db, `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, v, r.id);
    }
  };
  const column = (sql: string) => all<{ v: string }>(db, sql).map((r) => r.v);
  const names: KeyNames = {
    from, to, ids: map, names: column('SELECT name AS v FROM clients'),
    known: { initiative: new Set(column('SELECT id AS v FROM initiatives')), task: new Set(column('SELECT id AS v FROM tasks')), participant: new Set(column('SELECT id AS v FROM participants')) },
  };
  const rewriteKeys = (table: string, column: string, hasTask: boolean) => {
    const changed: { id: number; v: string }[] = [];
    for (const r of all<{ id: number; v: string; task: string | null }>(db, `SELECT rowid AS id, ${column} AS v, ${hasTask ? 'task_id' : 'NULL'} AS task FROM ${table} WHERE ${column} IS NOT NULL`)) {
      let v: string;
      try {
        v = renameKey(r.v, names, r.task);
      } catch (e) {
        if (e instanceof AmbiguousKey) throw new RenameRefused(`${e.message}. Callboard cannot tell whose it is, so it renames nothing`);
        throw e;
      }
      if (v !== r.v) changed.push({ id: r.id, v });
    }
    // Two steps, since one row's new key may be another's old one.
    for (const r of changed) run(db, `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, `workspace-rename:${r.id}`, r.id);
    for (const r of changed) run(db, `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, r.v, r.id);
  };
  for (const [table, columns] of Object.entries(RENAME_COLUMNS)) {
    for (const [column, form] of Object.entries(columns)) {
      if (form === 'name') run(db, `UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, to, from);
      else if (form === 'scope') {
        run(db, `UPDATE ${table} SET ${column} = ? WHERE ${column} = ? AND layer = 'client'`, to, from);
        for (const [a, b] of ids.initiative) run(db, `UPDATE ${table} SET ${column} = ? WHERE ${column} = ? AND layer = 'initiative'`, b, a);
      }
      else if (form === 'key') rewriteKeys(table, column, 'task_id' in columns);
      else if (form === 'path') rewrite(table, column, '1', (v) => movedPath(v, moves));
      else if (form === 'unsent') {
        // Another workspace's prompt that has such an ID means something else by it.
        const ours = "status = 'pending' AND task_id IN (SELECT t.id FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client IN (?, ?))";
        for (const h of all<{ id: number; kind: string; v: string }>(db, `SELECT id, kind, ${column} AS v FROM ${table} WHERE ${ours}`, from, to)) {
          const v = renamePrompt(h.kind, h.v, map);
          if (v !== h.v) run(db, `UPDATE ${table} SET ${column} = ? WHERE id = ?`, v, h.id);
        }
      }
      else if (form === 'title') {
        // Only a standing seat's own row: the developer may have given a task the same title.
        for (const [id] of ids[table === 'initiatives' ? 'initiative' : 'task']) {
          const v = one<{ v: string }>(db, `SELECT ${column} AS v FROM ${table} WHERE id = ?`, id)?.v;
          if (v !== undefined) run(db, `UPDATE ${table} SET ${column} = ? WHERE id = ?`, renameTitle(v, from, to), id);
        }
      }
    }
  }
  for (const kind of ID_KINDS) {
    for (const [a, b] of ids[kind]) {
      for (const [table, columns] of Object.entries(RENAME_COLUMNS)) {
        for (const [column, form] of Object.entries(columns)) if (form === kind) run(db, `UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, b, a);
      }
    }
  }
}

/**
 * For a workspace that was renamed: its schedules whose saved brief still has
 * the old name as a word, each with the command that edits it, one line each.
 * Callboard does not change the briefs: the word may mean something else there.
 */
export function briefsNaming(db: DB, client: string, old: string): string[] {
  const word = new RegExp(`(?<![\\p{L}\\p{N}_-])${old.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_-])`, 'u');
  const found = schedulesOf(db, client).filter((s) => word.test(s.brief));
  if (!found.length) return [];
  return [
    `${plural(found.length, 'schedule')} still ${found.length === 1 ? 'has' : 'have'} the name ${old} in the saved brief, which each run is given. Where it means the workspace, put ${client} there (callboard schedule show <name> prints the brief):`,
    ...found.map((s) => `  callboard schedule edit ${shellWord(s.name)} --workspace ${shellWord(client)} --brief-file <file>`),
  ];
}

/** What to restart, resume, and know once the rename is done. */
function renamedText(db: DB, from: string, to: string, folders: number): string[] {
  const n = (sql: string) => one<{ n: number }>(db, sql, to)!.n;
  const parked = all<TaskRow>(db, "SELECT t.* FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? AND t.closed_at IS NULL ORDER BY t.id", to).filter((t) => parkState(t)?.kind === 'parked');
  return [
    `workspace ${from} is now ${to}: ${plural(n("SELECT COUNT(*) AS n FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? AND i.lifecycle NOT IN ('advisor', 'writer')"), 'task')}, ${plural(n('SELECT COUNT(*) AS n FROM ideas WHERE client = ?'), 'idea')} kept${folders ? `; ${plural(folders, 'folder')} moved` : ''}`,
    `--workspace ${shellWord(from)} still works, and goes to ${to}. To free the name: callboard workspace forget ${shellWord(from)}`,
    ...briefsNaming(db, to, from),
    `Restart each console, or watch --console, started with --workspace ${shellWord(from)}: it shows an empty board until then. It keeps its port and its URL.`,
    'The watcher needs no restart, unless it has run since before this Callboard was installed.',
    ...(parked.length ? ['Parked tasks, to resume when you want:', ...parked.map((t) => `  callboard resume ${t.id}`)] : []),
  ];
}

/**
 * Renames the workspace: the transaction that changes the rows and records
 * the folders' moves. The caller holds the tick lock and then calls
 * finishRename. Throws, with nothing changed, when anything refuses it: all
 * is checked again inside the transaction, since callboard start takes no
 * tick lock and may have recorded a launch since.
 */
export function renameWorkspace(c: Ctx, from: string, to: string): string[] {
  const db = c.db;
  return tx(db, () => {
    const problems = renameProblems(c, from, to);
    if (problems.length) throw new RenameRefused(problems.join('\n'));
    // Parents and children change one after another; the commit checks every reference.
    db.exec('PRAGMA defer_foreign_keys = ON');
    const at = now();
    const moves = movesFor(db, from, to).filter((m) => present(m.from));
    requeueUnsent(db, from);
    renameRows(db, from, to, movesFor(db, from, to));
    run(db, 'DELETE FROM former_workspaces WHERE name = ?', to);
    run(db, 'INSERT INTO former_workspaces (name, client, renamed_at) VALUES (?, ?, ?)', from, to, at);
    setSetting(db, RENAME_SETTING, JSON.stringify({ from, to, at, moves }));
    logEvent(db, 'workspace-renamed', `workspace ${from} renamed to ${to}`);
    crashPoint('rename-before-commit');
    return renamedText(db, from, to, moves.length);
  });
}

export class RenameRefused extends Error {}
