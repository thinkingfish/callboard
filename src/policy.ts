// What Callboard knows of a repository (public or private, how long its CI
// and its full check here usually take), shown beside its preferences, and
// the policies (NEEDS_REASON) attention asks the developer to look at again.
// The facts come from what Callboard reads anyway: PR polls, and the recorded
// check runs. Only visibility is read for this, at most once a day for a
// repository with preferences, by a pass (readVisibilities).
import { availableParallelism } from 'node:os';
import { type DB, getSetting, now, setSetting } from './db.ts';
import { nowMs } from './clock.ts';
import { allChecks, commonGitDir } from './check.ts';
import { duration } from './core/check.ts';
import { ciRunTime } from './core/ci.ts';
import { type Basis, changes, clearChanges, localDay, median } from './core/policy.ts';
import { type Layer, maskedValue, NEEDS_REASON, type PrefNote, type PrefRow } from './core/prefs.ts';
import { GithubPending, githubStep } from './github.ts';
import { shellWord, whereText } from './prefs.ts';
import { githubSlug, visibilityOf } from './privacy.ts';
import { ciJobs } from './prwatch.ts';
import { prRemote } from './publishing/publish.ts';
import { foldersOf } from './repository.ts';
import { readCpu, readMemory } from './resources.ts';
import { all, type PrRow } from './store.ts';

type At = { layer: Layer; client: string; scope: string };

/** The most runs a usual time is taken over. */
const RUNS = 10;
const READ_EVERY_MS = 24 * 3600_000;

/** How long runs usually took: the median of the latest, how many those were, and when the newest ended. */
interface Usual {
  ms: number;
  runs: number;
  at: string;
}

export interface RepoFacts {
  /** On GitHub, what gh last said, and when; null before it was read, and undefined where Callboard cannot ask. */
  visibility: { value: string; at: string } | null | undefined;
  ci: Usual | null;
  check: Usual | null;
}

function usual(runs: { ms: number; at: string }[]): Usual | null {
  const latest = [...runs].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, RUNS);
  const ms = median(latest.map((r) => r.ms));
  return ms === null ? null : { ms, runs: latest.length, at: latest[0]!.at };
}

/** What Callboard has read of one workspace's repository, by the address (or folder) its preferences are stored under. It asks GitHub nothing. */
export function factsOf(db: DB, client: string, scope: string): RepoFacts {
  const slug = githubSlug(scope);
  const [value, at] = slug ? getSetting(db, `visibility:${slug}`, '').split(' ') : [];
  // A PR says which repository it is on, whatever its task's folder is now.
  const ci = all<PrRow>(db, 'SELECT p.* FROM prs p JOIN tasks t ON t.id = p.task_id JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ? AND p.ci_json IS NOT NULL', client)
    .filter((p) => prRemote(p) === scope).map((p) => ciRunTime(ciJobs(p))).filter((r) => r !== null);
  // A check run does not, so those from before a folder became this repository are left out. Several folders may share one git directory: the latest of them says since when.
  const commons = new Map<string, string>();
  for (const f of foldersOf(db, client, scope)) {
    const dir = commonGitDir(f.path);
    if (dir !== null && (f.since ?? '') >= (commons.get(dir) ?? '')) commons.set(dir, f.since ?? '');
  }
  // Another workspace's tasks may share the folder: their runs are not this one's to show.
  const known = new Set(all<{ id: string }>(db, 'SELECT t.id FROM tasks t JOIN initiatives i ON i.id = t.initiative_id WHERE i.client = ?', client).map((t) => t.id));
  const check = [...commons].flatMap(([dir, since]) => allChecks(dir).filter((r) => r.started_at >= since))
    .filter((r) => r.result === 'pass' && !r.partial && (r.scope?.kind ?? 'full') === 'full' && (r.task === null || known.has(r.task)))
    .map((r) => ({ ms: r.duration_ms, at: r.finished_at }));
  return { visibility: slug ? (value && at ? { value, at } : null) : undefined, ci: usual(ci), check: usual(check) };
}

/** What Callboard knows now that a policy on this layer may rest on. */
export function basisOf(db: DB, at: At): Basis {
  const f = at.layer === 'repo' ? factsOf(db, at.client, at.scope) : null;
  return { ...machine(), ...(f?.visibility ? { visibility: f.visibility.value } : {}), ...(f?.ci ? { ci: f.ci.ms } : {}), ...(f?.check ? { check: f.check.ms } : {}) };
}

function machine(): Basis {
  const memory = readMemory().total;
  return { cores: readCpu()?.cpus || availableParallelism(), ...(memory !== null ? { memory } : {}) };
}

/** The facts as pref show lists them, each with its age. ago: how long since a time, in words. */
export function factsText(f: RepoFacts, ago: (iso: string) => string): string[] {
  const time = (u: Usual | null, none: string, more = '') => (u ? `about ${duration(u.ms)}${more} (${u.runs} passing run${u.runs === 1 ? '' : 's'}, ${u.runs === 1 ? 'which' : 'the latest of which'} ended ${ago(u.at)})` : none);
  return [
    `Visibility        ${f.visibility === undefined ? 'unknown: its origin is not on GitHub' : f.visibility === null ? 'not read yet: the watcher reads it once a day for a repository with preferences' : `${f.visibility.value} (read ${ago(f.visibility.at)})`}`,
    `CI                ${time(f.ci, 'no passing run of its check recorded')}`,
    `Local full check  ${time(f.check, 'no passing run recorded', ', with any wait for room')}`,
  ];
}

/** A pass's part: reads whether each repository with preferences is public, when that was last tried a day ago. A failed read waits a day too. */
export function readVisibilities(db: DB): void {
  for (const { scope } of all<{ scope: string }>(db, "SELECT DISTINCT scope FROM prefs WHERE layer = 'repo' AND client != '' AND scope LIKE 'github.com/%'")) {
    const slug = githubSlug(scope);
    if (!slug) continue;
    const tried = getSetting(db, `visibility-tried:${slug}`, '');
    const read = getSetting(db, `visibility:${slug}`, '').split(' ')[1] ?? '';
    const last = tried > read ? tried : read;
    if (last && nowMs() - Date.parse(last) < READ_EVERY_MS) continue;
    try {
      githubStep(`visibility:${slug}`, { what: 'reading whether a repository is public' }, () => visibilityOf(scope, db));
    } catch (e) {
      if (e instanceof GithubPending) continue;
      throw e;
    }
    setSetting(db, `visibility-tried:${slug}`, now());
  }
}

/** The flags that name a layer to pref set, keep, and unset: a repository's by a folder that is it now, or, with none, by words the shell refuses, never by a folder that has become another. Origin is read again: a kept answer misses a change to git's settings for every repository, and pref set confirms the folder it names. */
function flags(db: DB, at: At): string {
  if (at.layer === 'client') return `--workspace ${shellWord(at.scope)}`;
  if (at.layer === 'initiative') return `--initiative ${shellWord(at.scope)}`;
  return `--workspace ${shellWord(at.client)} --repo ${at.scope.startsWith('/') ? shellWord(at.scope) : (([f]) => (f ? shellWord(f.path) : `<a clone of ${at.scope}>`))(foldersOf(db, at.client, at.scope, { fresh: true }))}`;
}

/**
 * The policies to look at again: due, or before that when something they
 * rest on clearly changed; one the developer said never to ask about has no
 * date, and is neither. Never pushed, and nothing waits on one. The reason is
 * the developer's alone, so a session's own view leaves it out.
 */
export function policyItems(db: DB, client?: string): { key: string; kind: string; initiative: string; task: string; at: string | null; text: string; action: string; noPush: true }[] {
  if (!NEEDS_REASON.size) return [];
  const session = !!process.env['CALLBOARD_PARTICIPANT'];
  const rows = all<PrefRow & PrefNote & { client: string }>(db, "SELECT * FROM prefs WHERE revisit_at IS NOT NULL AND layer != 'global' ORDER BY revisit_at").filter((r) => NEEDS_REASON.has(r.key));
  return rows.flatMap((r) => {
    const workspace = r.layer === 'repo' ? r.client : r.layer === 'client' ? r.scope : all<{ client: string }>(db, 'SELECT client FROM initiatives WHERE id = ?', r.scope)[0]?.client;
    if (client && workspace !== client) return [];
    const due = nowMs() >= Date.parse(r.revisit_at!);
    const was = JSON.parse(r.basis_json ?? '{}') as Basis;
    // Until it is due, only what is cheap to read is compared: not every recorded check run, on every view.
    const slug = r.layer === 'repo' ? githubSlug(r.scope) : null;
    const seen = slug ? getSetting(db, `visibility:${slug}`, '').split(' ')[0] : '';
    const early = due ? [] : clearChanges(was, { ...machine(), ...(seen ? { visibility: seen } : {}) });
    if (!due && !early.length) return [];
    // Set on a folder with no origin, which is gone, so it applies nowhere, or is held at its first address, so the developer first says whose preferences apply (pref show).
    if (r.layer === 'repo' && r.scope.startsWith('/') && !foldersOf(db, r.client, r.scope, { fresh: true }).length) return [];
    const diff = due ? changes(was, basisOf(db, r)) : early;
    const since = r.kept_at ?? r.set_at;
    const at = flags(db, r);
    return [{
      key: `policy:${r.layer}:${r.client}:${r.scope}:${r.key}:${since}`, kind: 'policy', initiative: `Preferences of ${workspace ?? r.scope}`, task: '-', at: due ? r.revisit_at : null, noPush: true as const,
      text: `${r.key} is ${maskedValue(r.key, r.value).replace(/\n/g, ' ')} on ${whereText(r)}, ${r.kept_at ? 'kept' : 'set'} ${localDay(since)}${r.because && !session ? ` because: ${r.because}` : ''}. ` +
        `${due ? 'It is time to look at that again' : 'Something it may rest on changed, so look at it before its date'}: ${diff.length ? diff.join('; ') : 'nothing Callboard reads has changed since'}.`,
      action: `keep it: callboard pref keep ${at} ${r.key} (add --revisit none to never be asked again); or change it: callboard pref set ${at} ${r.key} <value> --because "<why>"`,
    }];
  });
}
