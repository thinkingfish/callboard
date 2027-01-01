// The developer's preferences in SQLite: set and unset on one layer, and the
// values in effect for a task or a scope. Only the developer's CLI writes
// them; no agent signal reads or changes this table.
import { logEvent, now, type DB } from './db.ts';
import { DEFAULT_MAX_ROUNDS, draftsAtConvergence, layerLabel, layerName, maskedValue, NEEDS_REASON, ONLY_ON, prefKey, reasonText, resolvePrefs, winningRow, WITHHELD, type Effective, type Layer, type PrefNote, type PrefRow } from './core/prefs.ts';
import { confirmFolder, placeOf, recordFolders } from './repository.ts';
import { inWorkspace } from './renamemoves.ts';
import { basisOf } from './policy.ts';
import { localDay, revisitDate } from './core/policy.ts';
import { nowMs } from './clock.ts';
import { all, one, q, run, type TaskRow } from './store.ts';
import { lanePathsRefusal, scratchExposure } from './lanes.ts';

export interface Scope {
  layer: Layer;
  /** '' for global; the workspace name, initiative id, or repo root otherwise. */
  scope: string;
  /** repo: the workspace whose preference it is. */
  client?: string;
}

/** What a scope's values belong to, which must still have its name when they are written. */
const placed = (s: Scope) => ({
  client: s.layer === 'client' ? s.scope : s.layer === 'repo' ? s.client : undefined,
  initiative: s.layer === 'initiative' ? s.scope : undefined,
});

/** Where a scope's values are stored: a repository's under its address, for its workspace. */
export function storedAt(db: DB, s: Scope): { layer: Layer; client: string; scope: string } {
  if (s.layer !== 'repo') return { layer: s.layer, client: '', scope: s.scope };
  if (!s.client) throw new Error("a repository's preferences belong to a workspace: name it with --workspace");
  return { layer: 'repo', client: s.client, scope: s.scope.startsWith('/') ? placeOf(db, s.client, s.scope).scope : s.scope };
}

/**
 * The layers that apply, least specific first. A workspace's layer applies only
 * through that workspace or one of its initiatives, so a workspace preference never
 * reaches another workspace's tasks. A repository's layer is its workspace's
 * own too, so repo goes with client.
 */
export interface Chain {
  client?: string;
  initiative?: string;
  repo?: string;
}

const onlyOn = (key: string, only: { layers: readonly Layer[]; why: string }) => `${key} is set only on a ${only.layers.map(layerName).join(' or ')} layer: ${only.why}`;

/** because: why, kept with the value. revisit: when to look at a policy again (revisitDate), three months from now unless given. */
export function setPref(db: DB, s: Scope, key: string, raw: string, o: { because?: string; revisit?: string } = {}): string {
  const value = prefKey(key).check(raw);
  const policy = NEEDS_REASON.has(key);
  const only = ONLY_ON[key];
  if (only && !only.layers.includes(s.layer)) throw new Error(onlyOn(key, only));
  if (policy && s.layer === 'global') throw new Error(`${key} cannot be set globally: what it costs differs between repositories, so choose it where you know that, with --workspace, --initiative, or --repo`);
  if (key === 'lanes.shared' || key === 'lanes.paths') {
    const why = lanePathsRefusal(db, key, value, s.layer === 'client' ? s.scope : null);
    if (why) throw new Error(why);
  }
  if (key === 'lanes.scratch') {
    const why = scratchExposure(db, value);
    if (why) throw new Error(why);
  }
  if (policy && o.because === undefined) throw new Error(`${key} needs a reason: say why you chose it with --because "<why>", for when you look at it again`);
  if (key === 'check.full' && value === 'ci' && !draftsAtConvergence(prefsFor(db, { client: s.client, repo: s.scope }))) {
    throw new Error('check.full ci needs a draft PR at convergence, and none opens here, so CI would first run after you approve a PR body: turn on drafts at convergence first, ' +
      `callboard pref set --workspace ${shellWord(s.client!)} --repo ${shellWord(s.scope)} pr.draft-at-convergence on (the commits are then public before you approve the text)`);
  }
  if (!policy && o.revisit !== undefined) throw new Error(notPolicy(key));
  const because = o.because === undefined ? null : reasonText(o.because);
  const revisit = policy ? revisitDate(o.revisit, nowMs()) : null;
  // Setting a preference where the origin changed says that the change is meant.
  if (s.layer === 'repo') confirmFolder(db, storedAt(db, s).client, s.scope);
  const at = storedAt(db, s);
  const basis = policy ? JSON.stringify(basisOf(db, at)) : null;
  inWorkspace(db, placed(s), () => {
    // The reason was for the value: another value drops it, and the same one keeps it.
    run(db, `INSERT INTO prefs (layer, client, scope, key, value, set_at, because, revisit_at, basis_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(layer, client, scope, key) DO UPDATE SET because = COALESCE(excluded.because, CASE WHEN value = excluded.value THEN because END),
               value = excluded.value, set_at = excluded.set_at, kept_at = NULL, revisit_at = excluded.revisit_at, basis_json = excluded.basis_json`,
      at.layer, at.client, at.scope, key, value, now(), because, revisit, basis);
    // That there is a reason, never the reason: the log is shown in scoped views.
    logEvent(db, 'pref-set', `${key} set on ${whereText(at)}: ${JSON.stringify(maskedValue(key, value))}${because ? ', with a reason' : ''}`);
  });
  return value;
}

const notPolicy = (key: string) => `${key} is no policy to look at again: only a key that needs a reason has a date${NEEDS_REASON.size ? ` (${[...NEEDS_REASON].join(', ')})` : ''}`;

/** A layer in words, with the workspace a repository's belongs to. */
export function whereText(at: { layer: Layer; client: string; scope: string }): string {
  return `${layerLabel(at.layer, at.scope)}${at.client ? ` of workspace ${at.client}` : ''}`;
}

/** The developer looked at a policy and keeps it: the next date, and what is true now, are recorded. Returns that date, or null for never. */
export function keepPref(db: DB, s: Scope, key: string, o: { because?: string; revisit?: string } = {}): string | null {
  prefKey(key);
  if (!NEEDS_REASON.has(key)) throw new Error(notPolicy(key));
  // The folder may have become another repository since the command was given: that one's policy is not what was looked at.
  const held = s.layer === 'repo' && s.client ? placeOf(db, s.client, s.scope, { fresh: true }).held : null;
  if (held) throw new Error(heldText(s.client!, s.scope, held));
  const at = storedAt(db, s);
  const because = o.because === undefined ? null : reasonText(o.because);
  const revisit = revisitDate(o.revisit, nowMs());
  const basis = JSON.stringify(basisOf(db, at));
  return inWorkspace(db, placed(s), () => {
    const r = run(db, 'UPDATE prefs SET kept_at = ?, revisit_at = ?, basis_json = ?, because = COALESCE(?, because) WHERE layer = ? AND client = ? AND scope = ? AND key = ?',
      now(), revisit, basis, because, at.layer, at.client, at.scope, key);
    if (!r.changes) throw new Error(`${key} is not set on ${whereText(at)}, so there is nothing to keep`);
    logEvent(db, 'pref-kept', `${key} kept on ${whereText(at)}; ${revisit ? `to look at again on ${localDay(revisit)}` : 'not to be asked about again'}`);
    return revisit;
  });
}

/** False when the layer had no value for the key. */
export function unsetPref(db: DB, s: Scope, key: string): boolean {
  prefKey(key);
  // A folder is held while its first address has preferences of its own: see that before the last of them goes.
  if (s.layer === 'repo') recordFolders(db);
  const at = storedAt(db, s);
  return inWorkspace(db, placed(s), () => {
    const r = run(db, 'DELETE FROM prefs WHERE layer = ? AND client = ? AND scope = ? AND key = ?', at.layer, at.client, at.scope, key);
    if (r.changes) logEvent(db, 'pref-unset', `${key} unset on ${whereText(at)}`);
    return r.changes > 0;
  });
}

/** The private names set on one layer itself, never joined with another's. Its caller decides who may see them. */
export function namesAt(db: DB, at: { layer: Layer; scope: string }): string[] {
  const row = one<{ value: string }>(db, "SELECT value FROM prefs WHERE layer = ? AND client = '' AND scope = ? AND key = 'privacy.names'", at.layer, at.scope);
  return row ? row.value.split('\n') : [];
}

/** The names of a that b lacks, in any case, as the check finds them. */
export const namesNotIn = (a: readonly string[], b: readonly string[]): string[] =>
  a.filter((n) => !b.some((x) => x.toLowerCase() === n.toLowerCase()));

/**
 * Adds names to one layer's list of private names, or takes some off it, and
 * leaves the rest as it is. Returns what came of it in words, which give
 * counts and never a name. Removing one that is not there throws and changes
 * nothing: it may be misspelled, and the name meant would stay in force.
 */
export function changeNames(db: DB, s: Scope, change: 'add' | 'remove', raw: string): string {
  const key = 'privacy.names';
  const { check } = prefKey(key);
  const given = check(raw).split('\n').filter((n, i, all) => namesNotIn([n], all.slice(0, i)).length);
  const only = ONLY_ON[key]!;
  if (!only.layers.includes(s.layer)) throw new Error(onlyOn(key, only));
  const where = whereText(storedAt(db, s));
  const count = (n: number) => `${n} name${n === 1 ? '' : 's'}`;
  // Read and written in one transaction: two changes at once both count.
  return inWorkspace(db, placed(s), () => {
    const had = namesAt(db, s);
    if (change === 'add') {
      const fresh = namesNotIn(given, had);
      const there = given.length - fresh.length;
      if (fresh.length) {
        const value = check([...had, ...fresh].join('\n'));
        run(db, `INSERT INTO prefs (layer, client, scope, key, value, set_at) VALUES (?, '', ?, ?, ?, ?)
                 ON CONFLICT(layer, client, scope, key) DO UPDATE SET value = excluded.value, set_at = excluded.set_at`, s.layer, s.scope, key, value, now());
        logEvent(db, 'pref-set', `${key} on ${where}: ${count(fresh.length)} added`);
      }
      return `${key} on ${where}: ${count(fresh.length)} added${there ? `; ${there} ${there === 1 ? 'was' : 'were'} on it already` : ''}; it holds ${count(had.length + fresh.length)}`;
    }
    if (!had.length) throw new Error(`no names are marked private on ${where}, so nothing changed`);
    const missing = namesNotIn(given, had).length;
    if (missing) {
      throw new Error(`${given.length === 1 ? 'that name is' : `${missing} of these ${given.length} names ${missing === 1 ? 'is' : 'are'}`} not on the list of ${where}, so nothing changed; callboard pref show, with no scope, shows each list`);
    }
    const left = namesNotIn(had, given);
    if (left.length) run(db, 'UPDATE prefs SET value = ?, set_at = ? WHERE layer = ? AND scope = ? AND key = ?', left.join('\n'), now(), s.layer, s.scope, key);
    else run(db, 'DELETE FROM prefs WHERE layer = ? AND scope = ? AND key = ?', s.layer, s.scope, key);
    logEvent(db, left.length ? 'pref-set' : 'pref-unset', `${key} on ${where}: ${count(had.length - left.length)} removed`);
    return `${key} on ${where}: ${count(had.length - left.length)} removed; it holds ${left.length ? count(left.length) : 'none now'}`;
  });
}

export function rowsFor(db: DB, c: Chain): (PrefRow & PrefNote)[] {
  const want: [Layer, string, string][] = [['global', '', '']];
  if (c.client !== undefined) want.push(['client', '', c.client]);
  if (c.initiative !== undefined) want.push(['initiative', '', c.initiative]);
  if (c.repo !== undefined && c.client !== undefined) want.push(['repo', c.client, placeOf(db, c.client, c.repo).scope]);
  return want.flatMap(([layer, client, scope]) =>
    all<PrefRow & PrefNote>(db, 'SELECT layer, scope, key, value, set_at, because, kept_at, revisit_at, basis_json FROM prefs WHERE layer = ? AND client = ? AND scope = ?', layer, client, scope));
}

export function chainForTask(db: DB, t: TaskRow): Chain {
  const ini = q.initiative(db, t.initiative_id)!;
  return { client: ini.client, initiative: ini.id, repo: t.repo };
}

/** The values in effect. In a folder whose origin changed, no layer allows anything to be published early until the developer confirms it. fresh: read origin again. */
export function prefsFor(db: DB, c: Chain, o: { fresh?: boolean } = {}): Effective[] {
  const held = c.repo !== undefined && c.client !== undefined ? placeOf(db, c.client, c.repo, o).held : null;
  const eff = resolvePrefs(rowsFor(db, c));
  return held ? eff.map((e) => (WITHHELD[e.key] === undefined ? e : { ...e, value: WITHHELD[e.key]!, from: 'held: its origin changed' })) : eff;
}

/** What a folder's changed origin holds back, and the command that confirms it. */
export function heldText(client: string, path: string, held: { was: string; is: string | null }): string {
  const what = held.was === path
    ? `${path} had no origin and now has ${held.is ?? 'one'}, whose preferences were set apart from the folder's. Those set on the folder apply until you say, and nothing is pushed or opened early from it. To use the repository's instead`
    : `${path}'s origin was ${held.was} and is now ${held.is ?? 'none'}, so preferences set for ${held.was} do not apply there, and nothing is pushed or opened early from it. If that is meant`;
  return `${what}: callboard pref confirm --workspace ${shellWord(client)} --repo ${shellWord(path)}, or set a preference there`;
}

export function prefsForTask(db: DB, t: TaskRow): Effective[] {
  return prefsFor(db, chainForTask(db, t));
}

/** The layer that has Callboard open a draft PR when the task's review converges ('workspace acme'), or null when none does. */
export function draftAtConvergence(db: DB, t: TaskRow, o: { fresh?: boolean } = {}): { from: string } | null {
  const eff = prefsFor(db, chainForTask(db, t), o);
  return draftsAtConvergence(eff) ? { from: eff.find((e) => e.key === 'pr.draft-at-convergence')!.from! } : null;
}

/**
 * Who runs a task's full check (check.full): this machine, or CI, with the
 * layer that says so and since which day; or, where CI was chosen but no draft PR
 * opens at convergence for it to run on, this machine again, and why. The
 * developer's reason is not here: sessions read what this gives.
 */
export type CiChoice = { kind: 'local' } | { kind: 'ci'; from: string; since: string } | { kind: 'off'; from: string; why: string };

export function ciChoice(db: DB, t: TaskRow, o: { fresh?: boolean } = {}): CiChoice {
  const chain = chainForTask(db, t);
  const eff = prefsFor(db, chain, o);
  const full = eff.find((e) => e.key === 'check.full')!;
  if (full.value !== 'ci') return { kind: 'local' };
  const from = full.from!;
  if (!draftsAtConvergence(eff)) return { kind: 'off', from, why: 'pr.draft-at-convergence is off here, so no draft PR opens for CI to run on' };
  // With delivery off Callboard opens no draft; one that is open already still has CI's runs.
  const pr = q.pr(db, t.id);
  if (q.initiative(db, t.initiative_id)?.delivery !== 1 && (!pr || pr.state === 'CLOSED')) return { kind: 'off', from, why: 'delivery is off, so Callboard opens no draft PR for CI to run on' };
  return { kind: 'ci', from, since: localDay(winningRow(rowsFor(db, chain), 'check.full')!.set_at) };
}

/** Whether CI runs the task's full check, and its agents only the tests of what changed: what every caller asks. */
export function ciDecides(db: DB, t: TaskRow, o: { fresh?: boolean } = {}): boolean {
  return ciChoice(db, t, o).kind === 'ci';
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
  | { cap: number; from: 'pref'; layer: Layer; scope: string; repo?: { path: string; client: string } };

/**
 * The task's own cap (callboard cap), else review.max-rounds on the most
 * specific layer that sets it, else that preference's default.
 */
export function roundCapFor(db: DB, t: TaskRow): RoundCap {
  if (t.cap !== null) return { cap: t.cap, from: 'task' };
  const best = winningRow(rowsFor(db, chainForTask(db, t)), 'review.max-rounds');
  // The command that changes a repository's takes a folder, where the task works.
  return best ? { cap: Number(best.value), from: 'pref', layer: best.layer, scope: best.scope, ...(best.layer === 'repo' ? { repo: { path: t.repo, client: chainForTask(db, t).client! } } : {}) } : { cap: DEFAULT_MAX_ROUNDS, from: 'default' };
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
  return { command: set(`--workspace ${shellWord(rc.repo!.client)} --repo ${shellWord(rc.repo!.path)} `), reaches: `workspace ${rc.repo!.client}'s tasks in ${rc.scope}` };
}

/** One shell word that stands for s: s itself when the shell would not split or expand it, else single-quoted. */
export function shellWord(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}
