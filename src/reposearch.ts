// The console's repository search: every repository Callboard knows (the
// repos table and every task's repository) and the git repositories under
// the developer's roots (the repos.roots preference), matched by name and
// path. Under --workspace it keeps to that workspace: a repository another
// workspace's initiatives use is left out entirely.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { DB } from './db.ts';
import { all } from './store.ts';
import { expandHome } from './paths.ts';
import { prefsFor } from './prefs.ts';
import { valueOf } from './core/prefs.ts';

export interface RepoHit {
  path: string;
  name: string;
  /** The initiatives that use it, with each one's workspace; archived ones are marked. */
  initiatives: { id: string; client: string; active: boolean }[];
  /** Callboard knows it (an initiative or a task uses it), rather than only finding it under a root. */
  known: boolean;
}

const real = (p: string): string => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** The roots in effect: the workspace's repos.roots, else the global one. */
export function rootsFor(db: DB, client?: string): string[] {
  const v = valueOf(prefsFor(db, client ? { client } : {}), 'repos.roots');
  return v ? v.split(',').map((r) => expandHome(r.trim())).filter(Boolean) : [];
}

const SKIP = new Set(['node_modules', 'target', 'vendor', 'dist', 'build']);

/** Git repositories at most `depth` levels under each root (the root itself is level 0); a repository's own subdirectories are not searched. */
export function scanRoots(roots: string[], depth = 2): string[] {
  const out = new Set<string>();
  const walk = (dir: string, level: number) => {
    if (existsSync(join(dir, '.git'))) {
      out.add(real(dir));
      return;
    }
    if (level >= depth) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of entries) {
      if (!d.isDirectory() || d.name.startsWith('.') || SKIP.has(d.name)) continue;
      walk(join(dir, d.name), level + 1);
    }
  };
  for (const r of roots) walk(r, 0);
  return [...out].sort();
}

/** Every repository Callboard knows, with the initiatives that use it. */
function knownRepos(db: DB): Map<string, RepoHit> {
  const rows = all<{ path: string; id: string; client: string; lifecycle: string }>(db,
    `SELECT r.path, i.id, i.client, i.lifecycle FROM repos r JOIN initiatives i ON i.id = r.initiative_id
     UNION SELECT t.repo AS path, i.id, i.client, i.lifecycle FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.lifecycle NOT IN ('advisor', 'writer')`);
  const out = new Map<string, RepoHit>();
  for (const r of rows) {
    const key = real(r.path);
    const hit = out.get(key) ?? { path: r.path, name: basename(r.path), initiatives: [], known: true };
    if (!hit.initiatives.some((i) => i.id === r.id)) hit.initiatives.push({ id: r.id, client: r.client, active: r.lifecycle === 'active' });
    out.set(key, hit);
  }
  for (const h of out.values()) h.initiatives.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

/** Whether the console under this workspace may show the repository: never one another workspace's initiatives use. */
export function repoInScope(hit: Pick<RepoHit, 'initiatives'>, client?: string): boolean {
  return !client || hit.initiatives.every((i) => i.client === client);
}

/** The repository at this path as the search knows it, or null when it is neither known nor under a root. */
export function repoAt(db: DB, path: string, found: string[]): RepoHit | null {
  const key = real(path);
  const known = knownRepos(db).get(key);
  if (known) return known;
  return found.includes(key) ? { path: key, name: basename(key), initiatives: [], known: false } : null;
}

/**
 * The repositories whose name or path contains every word of the query, any
 * case: names that start with it first, then names that contain it, then
 * paths. found: what scanRoots found under the roots.
 */
export function searchRepos(db: DB, query: string, found: string[], client?: string, limit = 30): RepoHit[] {
  const hits = knownRepos(db);
  for (const p of found) if (!hits.has(p)) hits.set(p, { path: p, name: basename(p), initiatives: [], known: false });
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const q = words.join(' ');
  const rank = (h: RepoHit) => {
    const name = h.name.toLowerCase();
    return !q ? 0 : name.startsWith(q) ? 0 : name.includes(q) ? 1 : 2;
  };
  return [...hits.values()]
    .filter((h) => repoInScope(h, client))
    .filter((h) => words.every((w) => h.name.toLowerCase().includes(w) || h.path.toLowerCase().includes(w)))
    .sort((a, b) => rank(a) - rank(b) || Number(b.known) - Number(a.known) || a.name.localeCompare(b.name) || a.path.localeCompare(b.path))
    .slice(0, limit);
}
