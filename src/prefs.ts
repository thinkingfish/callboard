// The developer's preferences in SQLite: set and unset on one layer, and the
// values in effect for a task or a scope. Only the developer's CLI writes
// them; no agent signal reads or changes this table.
import { logEvent, now, tx, type DB } from './db.ts';
import { DEFAULT_MAX_ROUNDS, draftsAtConvergence, layerLabel, layerName, maskedValue, ONLY_ON, prefKey, resolvePrefs, winningRow, type Effective, type Layer, type PrefRow } from './core/prefs.ts';
import { all, q, run, type TaskRow } from './store.ts';
import { lanePathsRefusal, scratchExposure } from './lanes.ts';

export interface Scope {
  layer: Layer;
  /** '' for global; the workspace name, initiative id, or repo root otherwise. */
  scope: string;
}

/**
 * The layers that apply, least specific first. A workspace's layer applies only
 * through that workspace or one of its initiatives, so a workspace preference never
 * reaches another workspace's tasks.
 */
export interface Chain {
  client?: string;
  initiative?: string;
  repo?: string;
}

export function setPref(db: DB, s: Scope, key: string, raw: string): string {
  const value = prefKey(key).check(raw);
  const only = ONLY_ON[key];
  if (only && !only.layers.includes(s.layer)) throw new Error(`${key} is set only on a ${only.layers.map(layerName).join(' or ')} layer: ${only.why}`);
  if (key === 'lanes.shared' || key === 'lanes.paths') {
    const why = lanePathsRefusal(db, key, value, s.layer === 'client' ? s.scope : null);
    if (why) throw new Error(why);
  }
  if (key === 'lanes.scratch') {
    const why = scratchExposure(db, value);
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

/** The layer that has Callboard open a draft PR when the task's review converges ('workspace acme'), or null when none does. */
export function draftAtConvergence(db: DB, t: TaskRow): { from: string } | null {
  const eff = prefsForTask(db, t);
  return draftsAtConvergence(eff) ? { from: eff.find((e) => e.key === 'pr.draft-at-convergence')!.from! } : null;
}

/**
 * The delivery a new initiative of this workspace starts with when initiative
 * add names none: delivery.default on the workspace's layer, else the global
 * one, else its default (on). from is 'default', 'global', or 'workspace C'.
 */
export function deliveryDefault(db: DB, client: string): { on: boolean; from: string } {
  const e = prefsFor(db, { client }).find((x) => x.key === 'delivery.default')!;
  return { on: e.value !== 'shadow', from: e.from ?? 'default' };
}

/** The reviewer-round cap in effect for a task, and where it came from. */
export type RoundCap =
  | { cap: number; from: 'task' }
  | { cap: number; from: 'default' }
  | { cap: number; from: 'pref'; layer: Layer; scope: string };

/**
 * The task's own cap (callboard cap), else review.max-rounds on the most
 * specific layer that sets it, else that preference's default.
 */
export function roundCapFor(db: DB, t: TaskRow): RoundCap {
  if (t.cap !== null) return { cap: t.cap, from: 'task' };
  const best = winningRow(rowsFor(db, chainForTask(db, t)), 'review.max-rounds');
  return best ? { cap: Number(best.value), from: 'pref', layer: best.layer, scope: best.scope } : { cap: DEFAULT_MAX_ROUNDS, from: 'default' };
}

/** Where a cap came from, in words: "set for this task with callboard cap", "review.max-rounds on initiative I". */
export function roundCapSource(rc: RoundCap): string {
  if (rc.from === 'task') return 'set for this task with callboard cap';
  if (rc.from === 'default') return 'the default of review.max-rounds';
  return rc.layer === 'global' ? 'review.max-rounds, set globally' : `review.max-rounds on ${layerLabel(rc.layer, rc.scope)}`;
}

/**
 * The command that sets review.max-rounds on the layer this task's value
 * came from, and the tasks that layer reaches. For a task with its own cap
 * or the default, the global layer's.
 */
export function maxRoundsCommand(rc: RoundCap): { command: string; reaches: string } {
  const set = (flag: string) => `callboard pref set ${flag}review.max-rounds <reviewer rounds>`;
  if (rc.from !== 'pref' || rc.layer === 'global') return { command: set(''), reaches: 'every task' };
  const arg = shellWord(rc.scope);
  if (rc.layer === 'client') return { command: set(`--workspace ${arg} `), reaches: `workspace ${rc.scope}'s tasks` };
  if (rc.layer === 'initiative') return { command: set(`--initiative ${arg} `), reaches: `initiative ${rc.scope}'s tasks` };
  return { command: set(`--repo ${arg} `), reaches: `the tasks in ${rc.scope}` };
}

/** One shell word that stands for s: s itself when the shell would not split or expand it, else single-quoted. */
export function shellWord(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
