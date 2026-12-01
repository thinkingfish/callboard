// The developer's preferences in SQLite: set and unset on one layer, and the
// values in effect for a task or a scope. Only the developer's CLI writes
// them; no agent signal reads or changes this table.
import { logEvent, now, tx, type DB } from './db.ts';
import { layerLabel, maskedValue, ONLY_ON, prefKey, resolvePrefs, type Effective, type Layer, type PrefRow } from './core/prefs.ts';
import { all, q, run, type TaskRow } from './store.ts';
import { lanePathsRefusal } from './lanes.ts';

export interface Scope {
  layer: Layer;
  /** '' for global; the client name, initiative id, or repo root otherwise. */
  scope: string;
}

/**
 * The layers that apply, least specific first. A client's layer applies only
 * through that client or one of its initiatives, so a client preference never
 * reaches another client's tasks.
 */
export interface Chain {
  client?: string;
  initiative?: string;
  repo?: string;
}

export function setPref(db: DB, s: Scope, key: string, raw: string): string {
  const value = prefKey(key).check(raw);
  const only = ONLY_ON[key];
  if (only && !only.layers.includes(s.layer)) throw new Error(`${key} is set only on a ${only.layers.join(' or ')} layer: ${only.why}`);
  if (key === 'lanes.shared' || key === 'lanes.paths') {
    const why = lanePathsRefusal(db, key, value, s.layer === 'client' ? s.scope : null);
    if (why) throw new Error(why);
  }
  tx(db, () => {
    run(db, `INSERT INTO prefs (layer, scope, key, value, set_at) VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(layer, scope, key) DO UPDATE SET value = excluded.value, set_at = excluded.set_at`,
      s.layer, s.scope, key, value, now());
    logEvent(db, 'pref-set', `${key} set on ${layerLabel(s.layer, s.scope)}: ${JSON.stringify(maskedValue(key, value))}`);
  });
  return value;
}

/** False when the layer had no value for the key. */
export function unsetPref(db: DB, s: Scope, key: string): boolean {
  prefKey(key);
  return tx(db, () => {
    const r = run(db, 'DELETE FROM prefs WHERE layer = ? AND scope = ? AND key = ?', s.layer, s.scope, key);
    if (r.changes) logEvent(db, 'pref-unset', `${key} unset on ${layerLabel(s.layer, s.scope)}`);
    return r.changes > 0;
  });
}

export function rowsFor(db: DB, c: Chain): PrefRow[] {
  const want: [Layer, string][] = [['global', '']];
  if (c.client !== undefined) want.push(['client', c.client]);
  if (c.initiative !== undefined) want.push(['initiative', c.initiative]);
  if (c.repo !== undefined) want.push(['repo', c.repo]);
  return want.flatMap(([layer, scope]) =>
    all<PrefRow>(db, 'SELECT layer, scope, key, value FROM prefs WHERE layer = ? AND scope = ?', layer, scope));
}

export function chainForTask(db: DB, t: TaskRow): Chain {
  const ini = q.initiative(db, t.initiative_id)!;
  return { client: ini.client, initiative: ini.id, repo: t.repo };
}

export function prefsFor(db: DB, c: Chain): Effective[] {
  return resolvePrefs(rowsFor(db, c));
}

export function prefsForTask(db: DB, t: TaskRow): Effective[] {
  return prefsFor(db, chainForTask(db, t));
}
