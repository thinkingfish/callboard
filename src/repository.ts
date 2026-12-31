// Which repository a folder is, for the preferences set on it: its origin's
// address, or, with no origin, the folder itself. So a moved folder and a
// second clone get the same preferences, and each workspace has its own
// (prefs.client). repo_folders keeps, per workspace, the address a folder
// had when Callboard first saw it. When its origin names another address,
// the folder is that repository from then on, with that one's preferences,
// and is held: no preference on any layer lets anything be pushed or opened
// from it early until the developer confirms the address, or sets a
// preference there. A repository renamed on GitHub is another address too.
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { type DB, logEvent, now, tx } from './db.ts';
import { addressOf, asksSsh, parseRemote, parseSshHost, type SshHost } from './core/repository.ts';
import { execFileSync } from './spawn.ts';
import { all, one, run } from './store.ts';
import { inWorkspace } from './renamemoves.ts';

/** How long an address read from git is used, while the repository's config file stays as it was. */
const ADDRESS_MS = 10 * 60_000;

/** What this machine's SSH settings make of a host. It connects to nothing. Its answer is kept only as part of a folder's address, so a fresh read asks again. */
function sshHost(host: string): SshHost | null {
  try {
    return parseSshHost(execFileSync('ssh', ['-G', host], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }));
  } catch {
    // No ssh here: the host as the URL names it.
    return null;
  }
}

const known = new Map<string, { config: string; at: number; address: string | null }>();

/** The address of the repository in a folder, from origin's URL as git gives it, or null without one. fresh reads git, and ssh's settings, again, for a decision to publish. */
export function addressAt(path: string, o: { fresh?: boolean } = {}): string | null {
  let config = '';
  try {
    const s = statSync(join(path, '.git', 'config'));
    config = `${s.ino} ${s.mtimeMs} ${s.size}`;
  } catch {
    /* not a repository with a config file of its own there: read each time */
  }
  const had = known.get(path);
  if (!o.fresh && config && had?.config === config && performance.now() - had.at < ADDRESS_MS) return had.address;
  let address: string | null = null;
  try {
    const r = parseRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { cwd: path, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    address = r && addressOf(r, asksSsh(r) ? sshHost(r.host) : null);
  } catch {
    /* no origin, or no repository there */
  }
  known.set(path, { config, at: performance.now(), address });
  return address;
}

export interface Place {
  /** What the workspace's preferences for this repository are stored under: its address, or the folder's path. */
  scope: string;
  /** Set when the folder's origin is not the one recorded for it: nothing is allowed early there. was: the address recorded; is: the one it has now, null for none. */
  held: { was: string; is: string | null } | null;
}

const recorded = (db: DB, client: string, path: string) =>
  one<{ address: string }>(db, 'SELECT address FROM repo_folders WHERE client = ? AND path = ?', client, path)?.address ?? null;
const hasPrefs = (db: DB, client: string, scope: string) => !!one(db, "SELECT 1 FROM prefs WHERE layer = 'repo' AND client = ? AND scope = ?", client, scope);

/** Which repository a folder is to a workspace now. It writes nothing, so views may ask. */
export function placeOf(db: DB, client: string, path: string, o: { fresh?: boolean } = {}): Place {
  const was = recorded(db, client, path);
  // A folder that is gone (its tasks remain) is what it was.
  const is = existsSync(path) ? addressAt(path, o) : was;
  // Recorded as itself (recordFolder): its own preferences apply until the developer confirms the address.
  if (was === path) return { scope: path, held: is === null || is === path ? null : { was, is } };
  if (was !== null) return { scope: is ?? path, held: is === was ? null : { was, is } };
  // Not recorded: what was set while the folder had no origin goes with it to its first address, unless that has preferences already: then its own apply, held, until the developer confirms the address.
  if (is === null || !hasPrefs(db, client, path)) return { scope: is ?? path, held: null };
  return { scope: path, held: hasPrefs(db, client, is) ? { was: path, is } : null };
}

/**
 * Records the address of a folder seen for the first time, and moves to it
 * what was set while the folder had none. Where the address has preferences
 * already, the folder is recorded as itself (its path for its address): it
 * is held from then on, whatever preferences either loses later, until the
 * developer confirms it.
 */
export function recordFolder(db: DB, client: string, path: string): void {
  if (recorded(db, client, path) !== null || !existsSync(path)) return;
  const { held } = placeOf(db, client, path);
  const address = held ? path : addressAt(path);
  if (address === null) return;
  tx(db, () => {
    if (!one(db, 'SELECT 1 FROM clients WHERE name = ?', client)) return; // Renamed since: the folder is recorded for its new name when next seen.
    run(db, "UPDATE prefs SET scope = ? WHERE layer = 'repo' AND client = ? AND scope = ?", address, client, path);
    run(db, 'INSERT OR IGNORE INTO repo_folders (client, path, address) VALUES (?, ?, ?)', client, path, address);
  });
}

/** The developer says the folder's origin is meant (pref confirm, or a preference set there): it is that repository from now on. Returns what it was held for, or null. */
export function confirmFolder(db: DB, client: string, path: string): Place['held'] {
  const { held } = placeOf(db, client, path, { fresh: true });
  if (!held) {
    recordFolder(db, client, path);
    return null;
  }
  inWorkspace(db, { client }, () => {
    if (held.is === null) run(db, 'DELETE FROM repo_folders WHERE client = ? AND path = ?', client, path);
    else {
      run(db, 'INSERT INTO repo_folders (client, path, address, confirmed_at) VALUES (?, ?, ?, ?) ON CONFLICT (client, path) DO UPDATE SET address = excluded.address, confirmed_at = excluded.confirmed_at', client, path, held.is, held.was === path ? null : now());
    }
    logEvent(db, 'repo-confirmed', `${path} in workspace ${client} is ${held.is ?? 'a repository with no origin'} now, ${held.was === path ? 'and had no origin before' : `no longer ${held.was}`}`);
  });
  return held;
}

/** The workspaces with work in a folder's repository: a task or an initiative in the folder, or in another folder of the same address. */
export function workspacesOf(db: DB, path: string): string[] {
  const address = addressAt(path);
  return all<{ client: string }>(db, `SELECT i.client FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.repo = ?1
    UNION SELECT i.client FROM repos r JOIN initiatives i ON i.id = r.initiative_id WHERE r.path = ?1
    UNION SELECT client FROM repo_folders WHERE path = ?1 OR address = ?2 ORDER BY client`, path, address ?? '').map((r) => r.client);
}

/** The folders where a workspace has a repository now, by what its preferences are stored under: those that are gone, or whose origin changed, are left out. fresh: read each origin again. since: when a folder became it, null if it was no other before. */
export function foldersOf(db: DB, client: string, scope: string, o: { fresh?: boolean } = {}): { path: string; since: string | null }[] {
  const found = scope.startsWith('/') ? [{ path: scope, since: null }]
    : all<{ path: string; since: string | null }>(db, 'SELECT path, confirmed_at AS since FROM repo_folders WHERE client = ? AND address = ? ORDER BY path', client, scope);
  return found.filter((f) => {
    if (!existsSync(f.path)) return false;
    const at = placeOf(db, client, f.path, o);
    return at.scope === scope && !at.held;
  });
}

/** Records the folders where each workspace works, its open tasks' and its initiatives', and those with preferences set while they had no origin. */
export function recordFolders(db: DB): void {
  for (const r of all<{ client: string; path: string }>(db, `SELECT i.client, t.repo AS path FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE t.closed_at IS NULL
    UNION SELECT i.client, r.path FROM repos r JOIN initiatives i ON i.id = r.initiative_id
    UNION SELECT client, scope FROM prefs WHERE layer = 'repo' AND client != '' AND scope LIKE '/%'`)) recordFolder(db, r.client, r.path);
}
