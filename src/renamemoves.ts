// What is left of a workspace's rename once the database has it
// (src/rename.ts commits it): its folders' moves, which a crash or a file in
// the way can leave undone, the hold on the workspace until they are done,
// and its former names, which go on working.
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type DB, getSetting, logEvent, setSetting, tx } from './db.ts';
import { all, one, q, run } from './store.ts';
import { callboardHome } from './paths.ts';
import { crashPoint, pausePoint } from './faults.ts';
import { laneDirName } from './core/lanes.ts';

export const RENAME_SETTING = 'workspace-rename';

export interface Move { from: string; to: string }

/** A committed rename whose folders are not all moved: `why` says what stopped each move at the last try. */
export interface PendingRename {
  from: string;
  to: string;
  at: string;
  moves: (Move & { why?: string })[];
}

/** Whether something is at a path. Only what is not there counts as absent: a path that cannot be looked at throws, so its folder is never taken for one that is gone. */
export function present(path: string, look: (p: string) => unknown = lstatSync): boolean {
  try {
    look(path);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return false;
    throw e;
  }
}

/** The rename whose folders are still to move, if any. There is at most one: no other starts before it is done. */
export function pendingRename(db: DB): PendingRename | null {
  const v = getSetting(db, RENAME_SETTING, '');
  return v ? (JSON.parse(v) as PendingRename) : null;
}

/** Whether nothing of this workspace may start, or make a folder of its own, until its rename is done: a folder made now would be in the way of the one that moves there. */
export function renameHolds(db: DB, client: string): boolean {
  return pendingRename(db)?.to === client;
}

/** What is still to move, why, and what to do about it. */
export function renameLeftText(r: PendingRename): string {
  const left = r.moves.map((m) => `${m.from} has to move to ${m.to}${m.why ? `, which failed: ${m.why}` : ''}`);
  return `workspace ${r.from} was renamed to ${r.to}, but ${left.join('; ')}`;
}

export const RENAME_ACTION = 'clear what is in the way, or fix the permissions; Callboard moves the folder by itself on its next pass, or with your next command, and the workspace goes on';

/** The console keeps its port under the new name. A file it cannot read or write only costs the console its old port. */
function movePort(from: string, to: string): void {
  const file = join(callboardHome(), 'console.json');
  try {
    const j = JSON.parse(readFileSync(file, 'utf8')) as { ports?: Record<string, number> };
    if (j.ports?.[from] === undefined) return;
    const { [from]: port, ...rest } = j.ports;
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ ...j, ports: { ...rest, [to]: port } }, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
  } catch {
    /* the console picks a port anew */
  }
}

/**
 * Moves the folders a committed rename still has to, under the tick lock.
 * Each move can be repeated: a folder that is gone from its old place has
 * moved. One replaces an empty folder and nothing else (rename(2)), and one
 * that fails stays listed with its reason. Returns what is left, or null.
 */
export function finishRename(db: DB): PendingRename | null {
  const r = pendingRename(db);
  if (!r) return null;
  movePort(r.from, r.to);
  const left: PendingRename['moves'] = [];
  for (const { from, to, why } of r.moves) {
    try {
      if (present(from)) {
        mkdirSync(dirname(to), { recursive: true });
        renameSync(from, to);
        crashPoint('rename-between-moves');
      }
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      const now = code === 'ENOTEMPTY' || code === 'EEXIST' ? `${to} is there already and is not empty` : (e as Error).message.split('\n')[0]!;
      if (now !== why) logEvent(db, 'error', `workspace ${r.to}: ${from} did not move: ${now}`);
      left.push({ from, to, why: now });
    }
  }
  if (left.length) {
    const next = { ...r, moves: left };
    setSetting(db, RENAME_SETTING, JSON.stringify(next));
    return next;
  }
  run(db, 'DELETE FROM settings WHERE key = ?', RENAME_SETTING);
  return null;
}

/** The workspace a former name now belongs to, or null: a name that is a workspace's now is never a former one. */
export function workspaceNow(db: DB, name: string): string | null {
  return one<{ client: string }>(db, 'SELECT client FROM former_workspaces WHERE name = ? AND name NOT IN (SELECT name FROM clients)', name)?.client ?? null;
}

/**
 * Writes for a workspace, or for one of its initiatives, in a transaction
 * that first looks whether it still has that name. A command finds its
 * workspace before it writes, and may then wait behind a rename: it would
 * leave a row under a name that is nobody's, or later another's. The tables
 * whose rows no foreign key ties to the workspace need this; the others
 * refuse such a row themselves.
 */
export function inWorkspace<T>(db: DB, of: { client?: string | undefined; initiative?: string | undefined }, write: () => T): T {
  pausePoint('workspace-write');
  return tx(db, () => {
    const { client, initiative } = of;
    if (client !== undefined && !q.client(db, client)) {
      const to = workspaceNow(db, client);
      throw new Error(to ? `workspace ${client} was renamed to ${to} just now, so nothing was saved; run the command again with ${to}` : `workspace ${client} is gone, so nothing was saved`);
    }
    if (initiative !== undefined && !q.initiative(db, initiative)) {
      throw new Error(`initiative ${initiative} is gone, as when its workspace is renamed, so nothing was saved; callboard initiative list shows what is there now`);
    }
    return write();
  });
}

/** A workspace's former names, oldest first. */
export function formerNames(db: DB, client: string): string[] {
  return all<{ name: string }>(db, 'SELECT name FROM former_workspaces WHERE client = ? ORDER BY renamed_at, name', client).map((r) => r.name);
}

/** Each workspace by its lanes' directory name: its own, and those of its former names, where a signal may still lie. */
export function workspacesByLaneDir(db: DB): Map<string, string> {
  return new Map([
    ...all<{ name: string; client: string }>(db, 'SELECT name, client FROM former_workspaces').map((r) => [laneDirName(r.name), r.client] as const),
    ...all<{ name: string }>(db, 'SELECT name FROM clients').map((r) => [laneDirName(r.name), r.name] as const),
  ]);
}
