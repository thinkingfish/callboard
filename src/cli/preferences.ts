// Workspaces and their settings: workspace, pref, and config.
import { resolve } from 'node:path';
import { type DB, getSetting, logEvent, setSetting, tx } from '../db.ts';
import { callboardHome, expandHome } from '../paths.ts';
import { all, one, q, run } from '../store.ts';
import { TMUX_SERVER_ENV, TMUX_SERVER_NAME, TMUX_SERVER_SETTING } from '../adapters/tmux.ts';
import { type Ctx, prefsReceived, prefsSection } from '../engine.ts';
import { CLOSE_GRACE_SETTING, closeGrace } from '../close.ts';
import { getTemplate, repoRoot } from '../launch.ts';
import { ago, plural, waitingAfterMinutes } from '../view.ts';
import { LOST_GRACE_SETTING, PARK_TIMEOUT_SETTING, lostGrace, parkTimeout } from '../park.ts';
import { GUIDED, type PrefNote, maskedValue, prefKey, winningRow } from '../core/prefs.ts';
import { factsOf, factsText } from '../policy.ts';
import { localDay } from '../core/policy.ts';
import { confirmFolder, placeOf, workspacesOf } from '../repository.ts';
import { assignColors, workspaceColors } from '../colors.ts';
import {
  type Chain as PrefChain, type Scope as PrefScope, chainForTask, changeNames, heldText, keepPref, namesAt, namesNotIn, prefsFor, rowsFor, setPref, shellWord, storedAt, unsetPref, whereText,
} from '../prefs.ts';
import { NOTIFY_TIMEOUT_SETTING, notifyCommand, notifyTimeout, setNotifyCommand } from '../notify.ts';
import { priceText, prices, pricesText, setPrice, unsetPrice } from '../usage.ts';
import { parsePrice, priceFor } from '../core/usage.ts';
import { STOPPED_SETTING, stoppedAfterMinutes } from '../speakers.ts';
import { STALE_SETTING, staleAfterMinutes } from '../delegate.ts';
import { type PendingRename, RENAME_ACTION, finishRename, formerNames, pendingRename, renameLeftText, workspaceNow } from '../renamemoves.ts';
import { RenameRefused, briefsNaming, newWorkspaceProblem, renameWorkspace } from '../rename.ts';
import { checkPastPrs } from '../pastprs.ts';
import { crashPoint, pausePoint } from '../faults.ts';
import { args, die, freshen, notTaken, say, tickLock } from './common.ts';
import { commandWords, laneOf, onlyReads } from './access.ts';

/** What pref show adds under a value: why it was chosen, and when attention asks about it again. A session reads only that there is a reason. */
export function prefNote(r: PrefNote, session: boolean): string | null {
  if (session) return r.because ? '(a reason is recorded; only the developer sees it)' : null;
  const dates = [`set ${localDay(r.set_at)}`, ...(r.kept_at ? [`kept ${localDay(r.kept_at)}`] : []), ...(r.basis_json ? [r.revisit_at ? `to look at again ${localDay(r.revisit_at)}` : 'not to be asked about again'] : [])].join(', ');
  return r.because ? `because: ${r.because} (${dates})` : r.basis_json ? `(${dates})` : null;
}

/** The workspace a repository's preferences are for when --workspace names none: the only one with work there, or the only one there is. */
export function repoWorkspace(db: DB, repo: string): string {
  const using = workspacesOf(db, repo);
  const every = all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name').map((c) => c.name);
  const found = using.length ? using : every;
  if (found.length === 1) return found[0]!;
  die(!found.length ? "a repository's preferences belong to a workspace, and there is none yet: callboard workspace set <name>"
    : `${using.length ? `${found.slice(0, -1).join(', ')} and ${found.at(-1)} ${found.length === 2 ? 'both' : 'all'} use ${repo}` : `no workspace works in ${repo} yet`}: say whose preference this is with --workspace (${found.join(', ')})`);
}

/** callboard workspace rename, under the tick lock from its first check to its last move, so no pass sees the state between. */
export function renameCommand(c: Ctx, from: string, to: string, say: (s: string) => void): void {
  const lock = tickLock(c.db, 'callboard workspace rename', say);
  if ('heldBy' in lock) die(`nothing was renamed. ${notTaken(c.db, lock.heldBy)}`);
  try {
    freshen(c);
    const lines = renameWorkspace(c, from, to);
    crashPoint('rename-after-commit');
    const left = finishRename(c.db);
    for (const l of lines) say(l);
    if (left) die(`${renameLeftText(left)}. ${RENAME_ACTION[0]!.toUpperCase()}${RENAME_ACTION.slice(1)}`);
  } catch (e) {
    if (e instanceof RenameRefused) die(e.message);
    throw e;
  } finally {
    lock.release();
  }
}

/** Finishes a rename that a crash cut short before a command that changes anything runs, or refuses the command while a folder cannot move. */
export function finishRenameFirst(db: DB, argv: string[]): void {
  if (!pendingRename(db) || laneOf(argv)?.spec.lane === 'read' || onlyReads(argv) || ['tick', 'watch', 'console'].includes(argv[0]!)) return;
  // One still running holds the lock: this waits for it.
  const lock = tickLock(db, `callboard ${commandWords(argv)}`, (s) => process.stderr.write(`${s}\n`));
  if ('heldBy' in lock) die(notTaken(db, lock.heldBy));
  let left: PendingRename | null;
  try {
    left = finishRename(db);
  } finally {
    lock.release();
  }
  if (left) die(`${renameLeftText(left)}. Until then only commands that read work. ${RENAME_ACTION[0]!.toUpperCase()}${RENAME_ACTION.slice(1)}`);
}

/** callboard workspace. */
export function workspaceCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, name] = rest;
  if (sub === 'list') {
    for (const r of all<Record<string, string | null>>(db, 'SELECT * FROM clients ORDER BY name')) {
      const former = formerNames(db, r['name']!);
      say(`${r['name']}: claude=${r['claude_profile'] ?? '-'} codex=${r['codex_profile'] ?? '-'}${r['fake_profile'] ? ` fake=${r['fake_profile']}` : ''}${former.length ? ` (formerly ${former.join(', ')})` : ''}`);
    }
    return;
  }
  if (sub === 'rename') {
    const a = args(rest.slice(1), {});
    const [from, to, extra] = a.positionals;
    if (!from || to === undefined || extra !== undefined) die('usage: workspace rename <old> <new>');
    renameCommand(c, from, to, say);
    return;
  }
  if (sub === 'forget') {
    const a = args(rest.slice(1), {});
    const [old, extra] = a.positionals;
    if (!old || extra !== undefined) die('usage: workspace forget <old name>');
    const now = workspaceNow(db, old);
    if (!now) die(q.client(db, old) ? `${old} is a workspace, not a former name of one` : `${old} is not a former name of a workspace`);
    run(db, 'DELETE FROM former_workspaces WHERE name = ?', old);
    logEvent(db, 'workspace-forgotten', `${old} no longer names workspace ${now}`);
    say(`the name ${old} is free: --workspace ${shellWord(old)} no longer goes to ${now}, and a workspace may take it`);
    for (const l of briefsNaming(db, now, old)) say(l);
    return;
  }
  if (sub !== 'set' || !name) die('usage: workspace set <name> [--claude DIR] [--codex DIR] [--fake DIR] | workspace rename <old> <new> | workspace forget <old> | workspace list');
  const a = args(rest.slice(2), { claude: { type: 'string' }, codex: { type: 'string' }, fake: { type: 'string' } });
  const norm = (v: string | undefined) => (v ? resolve(expandHome(v)) : null);
  // A script that still has the old name would make a second workspace, empty, and fill it. Looked at and saved in one
  // transaction: a rename that came between would leave the name free of both.
  const refused = tx(db, () => {
    const nowCalled = workspaceNow(db, name);
    if (nowCalled) return `${name} was renamed to ${nowCalled}: use callboard workspace set ${shellWord(nowCalled)}. To make a new workspace ${name}, free the name first: callboard workspace forget ${shellWord(name)}`;
    // One that exists keeps its name, however odd.
    const problem = q.client(db, name) ? null : newWorkspaceProblem(db, name);
    if (problem) return problem;
    pausePoint('workspace-checked');
    run(db, `INSERT INTO clients (name, claude_profile, codex_profile, fake_profile) VALUES (?, ?, ?, ?)
                 ON CONFLICT(name) DO UPDATE SET claude_profile = COALESCE(excluded.claude_profile, claude_profile),
                 codex_profile = COALESCE(excluded.codex_profile, codex_profile), fake_profile = COALESCE(excluded.fake_profile, fake_profile)`,
      name, norm(a.values.claude), norm(a.values.codex), norm(a.values.fake));
    return null;
  });
  if (refused) die(refused);
  assignColors(db);
  say(`workspace ${name} saved`);
  return;
}

/** Says what the PRs that no poll reads any more show of names just marked private. */
function lookBack(db: DB, scope: PrefScope, names: string[]): void {
  for (const l of checkPastPrs(db, scope.layer === 'client' ? scope.scope : null, names)) say(l);
}

/** callboard pref. */
export function prefCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, ...more] = rest;
  if (sub !== 'set' && sub !== 'unset' && sub !== 'add' && sub !== 'remove' && sub !== 'show' && sub !== 'keep' && sub !== 'confirm') die('usage: pref set|unset|add|remove|keep|confirm|show (see callboard help)');
  const a = args(more, { workspace: { type: 'string' }, initiative: { type: 'string' }, repo: { type: 'string' }, for: { type: 'string' }, because: { type: 'string' }, revisit: { type: 'string' } });
  const v = a.values;
  // A repository's preferences are a workspace's own, so --workspace goes with --repo and names no layer then.
  const layers = (['workspace', 'initiative', 'repo'] as const).filter((k) => v[k] !== undefined && !(k === 'workspace' && v.repo !== undefined));
  if (layers.length + (v.for !== undefined ? 1 : 0) > 1) die('name one of --workspace, --initiative, --repo, or --for');
  if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
  const ini = v.initiative !== undefined ? q.initiative(db, v.initiative) : undefined;
  if (v.initiative !== undefined && !ini) die(`no initiative ${v.initiative}`);
  let repo: string | undefined;
  if (v.repo !== undefined) {
    try {
      repo = repoRoot(resolve(expandHome(v.repo)));
    } catch {
      die(`${v.repo} is not a git repository`);
    }
  }
  const scope: PrefScope = repo !== undefined ? { layer: 'repo', scope: repo, client: v.workspace ?? repoWorkspace(db, repo) }
    : v.workspace !== undefined ? { layer: 'client', scope: v.workspace }
    : ini ? { layer: 'initiative', scope: ini.id }
    : { layer: 'global', scope: '' };
  if (sub !== 'set' && sub !== 'keep' && (v.because !== undefined || v.revisit !== undefined)) die('--because and --revisit go with pref set and pref keep');
  const reason = { because: v.because, revisit: v.revisit };
  if (sub === 'confirm') {
    if (repo === undefined || a.positionals.length) die('usage: pref confirm --repo PATH [--workspace W]');
    const held = confirmFolder(db, scope.client!, repo);
    say(held ? `${repo} is ${held.is ?? 'a repository with no origin'} in workspace ${scope.client} from now on. What applies there: callboard pref show --workspace ${shellWord(scope.client!)} --repo ${shellWord(repo)}` : `${repo}'s origin has not changed; nothing to confirm`);
    return;
  }
  if (sub === 'keep') {
    const [key, ...extra] = a.positionals;
    if (!key || extra.length || v.for !== undefined) die('usage: pref keep [--workspace W | --initiative I | --repo PATH] <key> [--because "<why>"] [--revisit <date>|30d|2w|6m|none]');
    try {
      const next = keepPref(db, scope, key, reason);
      say(`${key} stays as it is on ${whereText(storedAt(db, scope))}. ${next ? `Attention asks you to look at it again on ${localDay(next)}, or sooner if what it rests on clearly changes.` : 'Attention does not ask about it again.'}`);
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'add' || sub === 'remove') {
    const [key, ...words] = a.positionals;
    if (!key || !words.length || v.for !== undefined) die(`usage: pref ${sub} [--workspace W] privacy.names <name>[,<name>...]`);
    if (key !== 'privacy.names') die(`pref add and pref remove are for privacy.names, the one key that holds a list of names; for ${key}, use callboard pref set`);
    try {
      say(`${changeNames(db, scope, sub, words.join(' '))} (shown only in callboard pref show with no scope)`);
      // Those on the list already too: to look again where GitHub did not answer.
      if (sub === 'add') lookBack(db, scope, prefKey(key).check(words.join(' ')).split('\n'));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'set' || sub === 'unset') {
    if (v.for !== undefined) die('--for goes with pref show');
    const [key, ...words] = a.positionals;
    if (!key) die(`usage: pref ${sub} [--workspace W | --initiative I | --repo PATH] <key>${sub === 'set' ? ' <value>' : ''}`);
    if (sub === 'set' && !words.length) die(`pref set ${key} needs a value; to remove it, use callboard pref unset`);
    if (sub !== 'set' && words.length) die('pref unset takes a key and no value');
    try {
      if (sub === 'set') {
        const had = key === 'privacy.names' ? namesAt(db, scope) : [];
        const set = setPref(db, scope, key, words.join(' '), reason);
        const value = maskedValue(key, set);
        const where = whereText(storedAt(db, scope));
        say(`${key} set on ${where}:${value.includes('\n') ? '\n' : ' '}${value}`);
        const dropped = key === 'privacy.names' ? namesNotIn(had, set.split('\n')).length : 0;
        if (dropped) say(`${plural(dropped, 'name')} that ${dropped === 1 ? 'was' : 'were'} on it ${dropped === 1 ? 'is' : 'are'} not any more. To change one name and keep the rest: callboard pref add or pref remove`);
        const fresh = key === 'privacy.names' ? namesNotIn(set.split('\n'), had) : [];
        if (fresh.length) lookBack(db, scope, fresh);
      } else {
        const where = whereText(storedAt(db, scope));
        if (!unsetPref(db, scope, key)) {
          say(`${key} was not set on ${where}; nothing changed`);
          return;
        }
        say(`${key} unset on ${where}`);
      }
    } catch (e) {
      die((e as Error).message);
    }
    if (key.startsWith('lanes.')) {
      say(`New sessions start ${key === 'lanes.enabled' ? 'in the lane, or out of it, as now set' : 'in a lane with the change'}; a session already running keeps the lane it started in until it is relaunched.`);
      say(`What the lane binds now: callboard lanes show${scope.layer === 'client' ? ` ${scope.scope}` : ''}`);
      return;
    }
    if (key === 'workspace.color') {
      const colors = workspaceColors(db);
      const mine = colors.get(scope.scope);
      say(`The console shows workspace ${scope.scope} in ${mine} from its next refresh.`);
      if ([...colors].some(([w, x]) => w !== scope.scope && x === mine)) say(`Another workspace is ${mine} too: callboard pref set --workspace ${shellWord(scope.scope)} workspace.color <color> tells them apart.`);
      return;
    }
    if (['advisor.harness', 'advisor.model'].includes(key)) {
      say(`Each advisor session, and the memory-maker, that starts from now on runs on it; one already running keeps the ${key === 'advisor.harness' ? 'harness' : 'model'} it started with. To start them all again: callboard advisor restart --workspace ${scope.layer === 'client' ? shellWord(scope.scope) : '<workspace>'}`);
      return;
    }
    if (GUIDED[key]) say(`What to weigh, and when to look again: ${GUIDED[key]}.`);
    say(key === 'review.max-rounds'
      ? 'Callboard applies it on its next pass to every task it reaches that has no cap of its own (callboard cap).'
      : 'New sessions get the change in their briefing; a session already running gets it with its next handoff prompt.');
    return;
  }
  if (a.positionals.length) die('usage: pref show [--workspace W | --initiative I | --repo PATH | --for <task>]');
  let chain: PrefChain = {};
  let header = 'Global preferences';
  let task: ReturnType<typeof q.task>;
  if (v.for !== undefined) {
    task = q.task(db, v.for);
    if (!task) die(`no task ${v.for}`);
    chain = chainForTask(db, task);
    header = `Preferences in effect for ${task.id} (workspace ${chain.client}, initiative ${chain.initiative}, repo ${placeOf(db, chain.client!, chain.repo!).scope})`;
  } else if (scope.layer === 'client') {
    chain = { client: scope.scope };
    header = `Preferences in effect for workspace ${scope.scope}`;
  } else if (ini) {
    chain = { client: ini.client, initiative: ini.id };
    header = `Preferences in effect for initiative ${ini.id} (workspace ${ini.client})`;
  } else if (repo !== undefined) {
    chain = { client: scope.client, repo };
    header = `Preferences in effect for repo ${placeOf(db, scope.client!, repo).scope} in workspace ${scope.client}; a task also gets its initiative's (see --for)`;
  }
  const eff = prefsFor(db, chain);
  const stored = rowsFor(db, chain);
  say(`${header}:`);
  const held = chain.repo !== undefined ? placeOf(db, chain.client!, chain.repo).held : null;
  if (held) say(`  ${heldText(chain.client!, chain.repo!, held)}.`);
  const width = Math.max(...eff.map((e) => e.key.length));
  // privacy.names is shown only in the developer's unscoped view.
  const unscoped = v.for === undefined && layers.length === 0 && !process.env['CALLBOARD_PARTICIPANT'];
  for (const e of eff) {
    // lanes.env may hold tokens: its values are shown only to the developer, for one workspace.
    const raw = unscoped || (e.key === 'lanes.env' && scope.layer === 'client' && !process.env['CALLBOARD_PARTICIPANT']);
    const [first, ...cont] = (e.value === null ? '-' : raw ? e.value : maskedValue(e.key, e.value)).split('\n');
    // The color picked for a workspace that has none set, once the view is of one workspace.
    const auto = e.key === 'workspace.color' && e.value === null && chain.client !== undefined ? workspaceColors(db).get(chain.client) : undefined;
    say(`  ${e.key.padEnd(width)}  ${auto ?? first}${auto ? '  (picked automatically)' : e.from ? `  (${e.from})` : ''}`);
    for (const l of cont) say(`  ${''.padEnd(width)}  ${l}`);
    const row = e.from?.startsWith('held: ') ? undefined : winningRow(stored, e.key);
    if (!row) continue;
    const note = prefNote(row, !!process.env['CALLBOARD_PARTICIPANT']);
    if (note) say(`  ${''.padEnd(width)}  ${note}`);
    if (GUIDED[e.key]) say(`  ${''.padEnd(width)}  what to weigh: ${GUIDED[e.key]}`);
  }
  // A workspace's own names show in no view of that workspace, so the developer reads them here.
  if (unscoped) {
    for (const { name } of all<{ name: string }>(db, 'SELECT name FROM clients ORDER BY name')) {
      const names = namesAt(db, { layer: 'client', scope: name });
      if (names.length) say(`  privacy.names of workspace ${name}: ${names.join(', ')}`);
    }
  }
  if (chain.repo !== undefined && !process.env['CALLBOARD_PARTICIPANT']) {
    say(`What Callboard knows of ${placeOf(db, chain.client!, chain.repo).scope}:`);
    for (const l of factsText(factsOf(db, chain.client!, placeOf(db, chain.client!, chain.repo).scope), ago)) say(`  ${l}`);
  }
  say('New sessions get these in their briefing. A change reaches a session already running only through its next handoff prompt.');
  if (task) {
    const section = prefsSection(db, task);
    for (const p of q.participantsOf(db, task.id)) {
      if (p.status === 'planned' || p.status === 'ended') continue;
      if (p.status === 'external') {
        say(`  ${p.agent_name} (${p.role}) was started outside Callboard; callboard relay show appends these to the prompt you relay.`);
        continue;
      }
      say(prefsReceived(db, p) === section
        ? `  ${p.agent_name} (${p.role}) has these.`
        : `  ${p.agent_name} (${p.role}) has ${prefsReceived(db, p) === null ? 'none from Callboard' : 'older ones'}; its next handoff prompt carries these.`);
    }
  }
  return;
}

/** callboard config. */
export function configCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, key, value] = rest;
  if (sub === 'set' && key === 'launch-timeout' && value && Number(value) > 0) {
    setSetting(db, 'launch_timeout_s', String(Number(value)));
    say(`launch timeout ${value}s`);
    return;
  }
  if (sub === 'set' && key === 'receipt-timeout' && value && Number(value) > 0) {
    setSetting(db, 'receipt_timeout_s', String(Number(value)));
    say(`attention lists a prompt typed into a session ${value}s ago with no sign it arrived`);
    return;
  }
  if (sub === 'set' && key === 'derive-limit' && value && Number.isInteger(Number(value)) && Number(value) >= 0) {
    setSetting(db, 'derive_limit', value);
    say(`each task may start ${value} derived task(s) without asking`);
    return;
  }
  if (sub === 'set' && key === 'pr-poll' && value && Number.isInteger(Number(value)) && Number(value) >= 0) {
    setSetting(db, 'pr_poll_s', String(Number(value)));
    say(`each task's PR is polled with gh at most every ${value}s, and right after the task pushes`);
    return;
  }
  if (sub === 'set' && key === 'idle-after' && value && Number(value) > 0) {
    setSetting(db, 'idle_after_min', String(Number(value)));
    say(`a turn with no new round for more than ${value} min is listed in attention, as an idle turn`);
    return;
  }
  if (sub === 'set' && key === 'waiting-after' && value && Number(value) > 0) {
    setSetting(db, 'waiting_after_min', String(Number(value)));
    say(`a session idle on its turn that waits on work it started, still making progress, shows as waiting for up to ${value} min; after that it is listed in attention, as an idle turn`);
    return;
  }
  if (sub === 'set' && key === 'stopped-after' && value && Number(value) > 0) {
    setSetting(db, STOPPED_SETTING, String(Number(value)));
    say(`a session that stops on its turn without a signal is listed in attention after ${value} min`);
    return;
  }
  if (sub === 'set' && key === 'delegate-stale' && value && Number(value) > 0) {
    setSetting(db, STALE_SETTING, String(Number(value)));
    say(`a delegated item with no status update for more than ${value} min is listed as yours again`);
    return;
  }
  if (sub === 'set' && key === 'notify-command' && value !== undefined) {
    // Quoted or not: everything after the key is the command.
    const command = rest.slice(2).join(' ').trim();
    const seeded = setNotifyCommand(c, command);
    say(command
      ? `notify-command set: each new attention item runs it once. ${seeded} item(s) listed now were recorded as already notified.`
      : 'notify-command off: nothing is pushed');
    return;
  }
  if (sub === 'set' && key === 'notify-timeout' && value && Number(value) > 0) {
    setSetting(db, NOTIFY_TIMEOUT_SETTING, String(Number(value)));
    say(`a notify-command run is killed after ${value}s`);
    return;
  }
  if (sub === 'set' && key === 'close-grace' && value && Number(value) > 0) {
    setSetting(db, CLOSE_GRACE_SETTING, String(Number(value)));
    say(`close waits up to ${value}s for a session to exit after /exit`);
    return;
  }
  if (sub === 'set' && key === 'park-timeout' && value && Number(value) > 0) {
    setSetting(db, PARK_TIMEOUT_SETTING, String(Number(value)));
    say(`park waits up to ${value}s for the sessions' handoff notes, then ends them without the rest`);
    return;
  }
  if (sub === 'set' && key === 'lost-grace' && value && Number(value) >= 0) {
    setSetting(db, LOST_GRACE_SETTING, String(Number(value)));
    say(`a task whose sessions all ended without park is parked ${value}s after the last one ended`);
    return;
  }
  if (sub === 'set' && key === 'derive-template' && value) {
    getTemplate(db, value);
    setSetting(db, 'derive_template', value);
    say(`derived tasks are planned from template ${value}`);
    return;
  }
  if (sub === 'set' && key === 'tmux-server' && value) {
    const name = value === 'default' ? '' : value;
    if (name && !TMUX_SERVER_NAME.test(name)) die(`tmux-server: "${value}" is not a tmux socket name (letters, digits, '.', '_', '-'), or default`);
    // Sessions already running stay on the server they started on, where Callboard would no longer look.
    const live = one<{ n: number }>(db, "SELECT COUNT(*) AS n FROM launches WHERE status NOT IN ('failed', 'superseded', 'ended')")!.n;
    if (live && name !== getSetting(db, TMUX_SERVER_SETTING, '')) die(`tmux-server: ${plural(live, 'Callboard session')} still running on the current server would be lost to Callboard; close their tasks first`);
    setSetting(db, TMUX_SERVER_SETTING, name);
    const env = process.env[TMUX_SERVER_ENV];
    const overridden = env !== undefined && env !== name ? `; here ${TMUX_SERVER_ENV}=${env} overrides it` : '';
    say(`${name ? `sessions start on tmux server ${name} (tmux -L ${name})` : 'sessions start on your default tmux server'}${overridden}`);
    return;
  }
  if (sub === 'set' && key === 'price' && value) {
    try {
      const price = parsePrice(rest.slice(3));
      setPrice(db, value, price);
      say(`callboard usage estimates ${value} at ${priceText(price)}`);
    } catch (e) {
      die(`config set price: ${(e as Error).message}`);
    }
    return;
  }
  if (sub === 'unset' && key === 'price' && value) {
    if (!unsetPrice(db, value)) die(`no price of yours for ${value}: config show lists the prices`);
    const back = priceFor(prices(db), value);
    say(back ? `${value} is estimated at ${back.model}'s ${back.source}: ${priceText(back.price)}` : `${value} has no price: callboard usage shows its tokens with no cost`);
    return;
  }
  if (sub === 'show') {
    say(`launch-timeout ${getSetting(db, 'launch_timeout_s', '60')}s, receipt-timeout ${getSetting(db, 'receipt_timeout_s', '60')}s`);
    say(`derive-limit ${getSetting(db, 'derive_limit', '2')} per task, derive-template ${getSetting(db, 'derive_template', 'pair')}`);
    say(`idle-after ${getSetting(db, 'idle_after_min', '30')} min, waiting-after ${waitingAfterMinutes(db)} min, stopped-after ${stoppedAfterMinutes(db)} min, delegate-stale ${staleAfterMinutes(db)} min`);
    say(`pr-poll ${getSetting(db, 'pr_poll_s', '120')}s`);
    say(`notify-command ${notifyCommand(db) || '(off)'}, notify-timeout ${notifyTimeout(db)}s`);
    say(`close-grace ${closeGrace(db)}s, park-timeout ${parkTimeout(db)}s, lost-grace ${lostGrace(db)}s`);
    say(`tmux-server ${c.adapter.server || '(default)'}`);
    say(`home ${callboardHome()}`);
    for (const l of pricesText(db)) say(l);
    return;
  }
  die("usage: config set launch-timeout <seconds> | receipt-timeout <seconds> | derive-limit <n> | derive-template <name> | idle-after <minutes> | waiting-after <minutes> | stopped-after <minutes> | delegate-stale <minutes> | pr-poll <seconds> | notify-command '<command>' | notify-timeout <seconds> | close-grace <seconds> | park-timeout <seconds> | lost-grace <seconds> | tmux-server <name>|default | price <model> input=… output=… | config unset price <model> | config show");
}
