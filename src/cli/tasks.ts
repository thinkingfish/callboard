// Initiatives, their tasks, and the journal: initiative, delivery, task, and
// journal.
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type DB, logEvent, now, openDbReadOnly, tx } from '../db.ts';
import { dbPath, expandHome } from '../paths.ts';
import { measuredFrom } from '../stackwork.ts';
import { type TaskRow, all, one, q, run } from '../store.ts';
import { type Ctx, describePrediction, taskSnapshot } from '../engine.ts';
import { closeRefusals } from '../close.ts';
import { type Template, getTemplate, repoRoot } from '../launch.ts';
import { plural } from '../view.ts';
import { recordFolder } from '../repository.ts';
import { journalCommand } from '../journal.ts';
import { branchEntries, commonDir } from '../followup.ts';
import { deliveryDefault } from '../prefs.ts';
import { bridgeVersion } from '../core/thread.ts';
import { addAfter, afterOf, clearAfter, makeLater, moveTask, waitsList } from '../queue.ts';
import type { Where as QueuePlace } from '../core/stacks.ts';
import { addTracked, setReaders } from '../docs.ts';
import { parseTrack } from '../core/docs.ts';
import { byWhom } from '../delegate.ts';
import {
  BranchClaimed, branchFor, branchOrDirectoryTaken, branchSource, branchTask, branchUse, claimBranch, directoryTask, discardTask, editInitiative, freeBranch, initiativeRepos, nextTaskId, setBrief, setHeld, setName, setSwitches,
  setTitle, switchNamesProblem, switchesSaid,
} from '../tasks.ts';
import { NAME_MAX, nameProblem, nameText, taskName } from '../core/names.ts';
import { type IdeaRow, ideaOf, labelsOf } from '../ideas.ts';
import { ideaId } from '../core/ideas.ts';
import { addScope, normalizePattern, ownerOf, remoteOf, scopeOf } from '../derive.ts';
import { ADVISOR_LIFECYCLE } from '../advisor.ts';
import { WRITER_LIFECYCLE } from '../writer.ts';
import { DOCS_LABEL } from '../core/advisor.ts';
import { acting, args, attempt, die, freshenSessions, knownWorkspace, noInitiative, readBrief, resolveCaller, say, visibleInitiatives } from './common.ts';
import { runClose } from './closing.ts';

/**
 * The PR Callboard recorded for each journal entry a task's branch changes,
 * by the entry's file name, for the repository's tasks. Read-only, and empty
 * when there is no database to read.
 */
export function recordedPrs(repo: string): Map<string, number> {
  const found = new Map<string, number>();
  const mine = commonDir(repo);
  if (!mine || !existsSync(dbPath())) return found;
  let rdb: DB;
  try {
    rdb = openDbReadOnly(dbPath());
  } catch {
    return found;
  }
  try {
    const rows = all<TaskRow & { number: number; head_oid: string | null }>(rdb,
      'SELECT t.*, p.number, p.head_oid FROM prs p JOIN tasks t ON t.id = p.task_id ORDER BY p.recorded_at');
    for (const x of rows) {
      if (commonDir(x.repo) !== mine) continue;
      // The branch as it is; once it is gone (merged and deleted), the PR's head as last polled.
      const entries = branchEntries(x.repo, measuredFrom(rdb, x, x.branch), x.branch);
      for (const f of entries.length || !x.head_oid ? entries : branchEntries(x.repo, measuredFrom(rdb, x, x.head_oid), x.head_oid)) found.set(f, x.number);
    }
  } catch {
    /* an older database without these tables: nothing recorded */
  } finally {
    rdb.close();
  }
  return found;
}

/** The idea a new task is queued from: open, and of the initiative's workspace. */
export function ideaForTask(db: DB, ref: string, ini: string): IdeaRow {
  const idea = attempt(() => ideaOf(db, ref));
  const client = q.initiative(db, ini)!.client;
  const id = ideaId(idea.id);
  if (idea.client !== client) die(`${id} is workspace ${idea.client}'s and initiative ${ini} is workspace ${client}'s: queue it in an initiative of ${idea.client}`);
  if (idea.status === 'proposed') die(`${id} is proposed: accept it first (callboard idea accept ${id}), then queue it`);
  if (idea.status !== 'open') die(`${id} is ${idea.status}: callboard idea reopen ${id} first, then queue it`);
  return idea;
}

/** An idea's brief as a task's: its text, or the text of the design document it names, read now. */
export function ideaBrief(idea: IdeaRow): string {
  if (idea.brief) return idea.brief;
  if (!idea.brief_path) return '';
  try {
    return readFileSync(idea.brief_path, 'utf8');
  } catch (e) {
    die(`cannot read ${ideaId(idea.id)}'s brief at ${idea.brief_path}: ${(e as Error).message}. Give the task its brief with --brief-file F, or fix the path: callboard idea edit ${ideaId(idea.id)} --brief-path P`);
  }
}

/**
 * task add <initiative> [options], and idea queue, which adds a task from an
 * idea: a new task, queued until the developer plans and starts it.
 */
export function taskAdd(db: DB, ini: string, argv: string[], say: (s: string) => void): string {
  if (!q.initiative(db, ini)) noInitiative(db, ini);
  const a = args(argv, {
    repo: { type: 'string' }, branch: { type: 'string' }, base: { type: 'string' }, title: { type: 'string' }, name: { type: 'string' }, origin: { type: 'string' }, brief: { type: 'string' }, 'brief-file': { type: 'string' },
    after: { type: 'string', multiple: true }, hold: { type: 'boolean' }, template: { type: 'string' }, track: { type: 'string', multiple: true }, reader: { type: 'string', multiple: true },
    idea: { type: 'string' }, 'skills-off': { type: 'string', multiple: true }, 'plugins-off': { type: 'string', multiple: true },
  });
  // The skills and plugins its sessions start with turned off: names only, checked before anything is added.
  const skillsOff = [...new Set(a.values['skills-off'] ?? [])];
  const pluginsOff = [...new Set(a.values['plugins-off'] ?? [])];
  for (const [flag, kind, names] of [['--skills-off', 'skills', skillsOff], ['--plugins-off', 'plugins', pluginsOff]] as const) {
    const problem = switchNamesProblem(kind, names);
    if (problem) die(`${flag}: ${problem}`);
  }
  // Queued from an idea: its title and brief are the defaults, and the task links to it.
  const idea = a.values.idea === undefined ? null : ideaForTask(db, a.values.idea, ini);
  // Left out, the repository is the initiative's own.
  let repoArg = a.values.repo;
  if (repoArg === undefined) {
    const repos = initiativeRepos(db, ini);
    if (!repos.length) die(`initiative ${ini} has no repository, so name one: callboard task add ${ini} --repo PATH. (callboard initiative add --repo records one with an initiative.)`);
    if (repos.length > 1) die(`initiative ${ini} has ${repos.length} repositories (${repos.join(', ')}), so name the one this task works in with --repo PATH`);
    repoArg = repos[0]!;
  }
  for (const x of a.values.after ?? []) if (!q.task(db, x)) die(`--after: no task ${x}`);
  const name = nameText(a.values.name ?? '');
  if (a.values.name !== undefined) {
    const problem = nameProblem(name);
    if (problem) die(`--name: ${problem}`);
  }
  if (a.values.brief !== undefined && a.values['brief-file'] !== undefined) die('pass --brief or --brief-file, not both');
  let tpl: Template | null = null;
  // An idea labeled docs, such as the advisor's note for the docs, is queued as a docs task unless --template says otherwise.
  const docsIdea = a.values.template === undefined && !!idea && labelsOf(db, idea.id).includes(DOCS_LABEL);
  const template = a.values.template ?? (docsIdea ? 'docs' : undefined);
  if (template !== undefined) {
    try {
      tpl = getTemplate(db, template);
    } catch (e) {
      die((e as Error).message);
    }
  }
  // A tracked repository is read, never changed: each is pinned when the task is first planned.
  const tracks = (a.values.track ?? []).map((spec) => {
    let t: ReturnType<typeof parseTrack>;
    try {
      t = parseTrack(spec);
    } catch (e) {
      die((e as Error).message);
    }
    let root: string;
    try {
      root = repoRoot(resolve(expandHome(t.repo)));
    } catch {
      die(`--track ${spec}: ${t.repo} is not a git repository`);
    }
    return { ...t, repo: root };
  });
  const readers = (a.values.reader ?? []).map((r) => r.trim()).filter(Boolean);
  let repo: string;
  try {
    repo = repoRoot(resolve(expandHome(repoArg)));
  } catch {
    die(`${repoArg} is not a git repository`);
  }
  const id = nextTaskId(db, ini);
  const brief = a.values['brief-file'] ? readBrief(a.values['brief-file']) : (a.values.brief ?? (idea ? ideaBrief(idea) : ''));
  const title = (a.values.title ?? idea?.title ?? '').replace(/\s+/g, ' ').trim();
  // Left out, the branch is new: named from the name, the title, or the task's ID, and never one that exists here or on origin.
  let branch = a.values.branch;
  let named = '';
  if (branch === undefined) {
    const wanted = branchFor({ name, title }, id);
    try {
      branch = freeBranch(db, repo, wanted);
    } catch (e) {
      die((e as Error).message);
    }
    named = branch === wanted ? ` (new, named from the ${branchSource({ name, title })})` : ` (new: ${wanted} already exists ${branchOrDirectoryTaken(db, repo, wanted, branchUse(repo, wanted)) ?? 'in the repository'})`;
  } else {
    // A named branch may be continued, but by one task at a time.
    const holder = branchTask(db, repo, branch);
    if (holder) die(`${holder} already has branch ${branch} in ${repo}; name another branch, or leave out --branch for a new one`);
    const shares = directoryTask(db, repo, branch);
    if (shares) die(`branch ${branch} would share its worktree directories with ${shares.id}, whose branch is ${shares.branch}: both are named ${branch.replaceAll('/', '-')}-<role>; name another branch, or leave out --branch for a new one`);
  }
  // Looked at again where nothing else can write: another task may have been added since.
  const addTask = (write: () => void): void => {
    try {
      tx(db, () => {
        claimBranch(db, repo, branch!);
        write();
      });
    } catch (e) {
      if (e instanceof BranchClaimed) die(`${e.message}: nothing was added. Run it again, or name another branch with --branch`);
      throw e;
    }
  };
  addTask(() => {
    const at = now();
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, base, title, name, origin, brief, created_at, template, idea, held_at, skills_off, plugins_off) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, ini, repo, branch!, a.values.base ?? 'main', title, name, a.values.origin ?? '', brief, at, template ?? null, idea?.id ?? null, a.values.hold ? at : null,
      JSON.stringify(skillsOff), JSON.stringify(pluginsOff));
    if (a.values.hold) logEvent(db, 'task-hold', `${id} held back by the developer`, { task: id });
    if (idea) logEvent(db, 'idea', `${id} queued from ${ideaId(idea.id)}`, { task: id });
    run(db, 'INSERT OR IGNORE INTO repos (initiative_id, path) VALUES (?, ?)', ini, repo);
    for (const x of a.values.after ?? []) addAfter(db, id, x);
    addTracked(db, id, tracks);
    setReaders(db, id, readers);
  });
  recordFolder(db, q.initiative(db, ini)!.client, repo);
  const v = bridgeVersion(repo);
  // Only a template with a reviewer needs the bridge; the task's template is chosen when it is planned.
  // "task <id> added" stays the first words: the console's form, and scripts, read the ID from them.
  say(`task ${id} added in ${repo} (branch ${branch}${named}; review bridge ${v ? `v${v}` : 'not installed, so plan it with a solo template, or install the bridge for a template with a reviewer'}${v && v < 3 ? '; reviewer rounds will lack verdicts and be held' : ''})`);
  say(`${id} shows as "${taskName({ name, title, branch: branch! })}" beside its ID${name ? '' : `; to name it: callboard task name ${id} "<two to four words>"`}`);
  if (idea) say(`${id} is linked to idea ${ideaId(idea.id)}: callboard idea show ${ideaId(idea.id)} lists its tasks`);
  if (skillsOff.length || pluginsOff.length) say(`${id}: ${switchesSaid({ skills: skillsOff, plugins: pluginsOff })}, on every start, retry, and resume`);
  if (tpl) say(`${id} is planned from template ${template}${docsIdea ? ` (its idea is labeled ${DOCS_LABEL}; --template names another)` : ''} when you run callboard plan ${id}`);
  for (const t of tracks) say(`${id} tracks ${t.repo}${t.rev ? ` at ${t.rev}` : ' at its default branch'}${t.paths.length ? ` (${t.paths.join(', ')})` : ''}, read-only; pinned when you plan it`);
  if (tpl?.docs && !readers.length) say(`${id} is a docs task and names no readers, so it cannot start yet. Add each reader and goal: callboard docs readers ${id} --reader "<reader and goal>"`);
  const after = afterOf(db, id);
  const waits = after.length ? `after ${after.join(', ')}` : '';
  say(a.values.hold
    ? `${id} is queued${waits ? ` ${waits}` : ''} and held: it is not [ready], and no delegate starts it, until you release it with callboard task unhold ${id}`
    : after.length
      ? `${id} is queued ${waits}; it is [ready] once ${after.length === 1 ? 'that task closes or merges' : 'those tasks close or merge'}`
      : `${id} is queued and [ready]: callboard plan ${id}, then callboard start ${id}. A delegate with ready may start it; to keep it back: callboard task hold ${id}`);
  return id;
}

/** callboard journal. */
export function journalCmd(rest: string[]): void {
  const a = args(rest, { status: { type: 'string' }, repo: { type: 'string' } });
  const repo = resolve(expandHome(a.values.repo ?? '.'));
  const r = journalCommand(repo, a.values.status, resolveCaller().kind === 'developer' ? recordedPrs(repo) : undefined);
  if (r.out) process.stdout.write(`${r.out}\n`);
  if (r.err) process.stderr.write(`${r.err}\n`);
  process.exitCode = r.code;
  return;
}

/** callboard initiative. */
export function initiativeCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, id] = rest;
  if (sub === 'list') {
    const a = args(rest.slice(1), { workspace: { type: 'string' } });
    if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
    const list = visibleInitiatives(db, a.values.workspace);
    if (!list.length) {
      say(`No active initiatives${a.values.workspace ? ` for workspace ${a.values.workspace}` : ''}. Add one: callboard initiative add <id> --workspace W --name N [--repo PATH]`);
      return;
    }
    const open = (ini: string) => one<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM tasks WHERE initiative_id = ? AND closed_at IS NULL', ini)!.n;
    const rows = list.map((i) => [i.id, i.name, i.client, i.delivery ? 'delivery on' : 'shadow', plural(open(i.id), 'open task')]);
    const w = [0, 1, 2, 3].map((k) => Math.max(...rows.map((r) => r[k]!.length)));
    for (const r of rows) say(r.map((x, k) => (k < 4 ? x.padEnd(w[k]!) : x)).join('  '));
    return;
  }
  if (!id) die('usage: initiative list [--workspace W] | initiative add|edit|archive|reopen|progress|scope <id> ...');
  if (sub === 'add') {
    const a = args(rest.slice(2), { workspace: { type: 'string' }, name: { type: 'string' }, goal: { type: 'string' }, repo: { type: 'string', multiple: true }, delivery: { type: 'string' } });
    if (!a.values.workspace || !q.client(db, a.values.workspace)) die(`initiative add needs --workspace naming a configured workspace`);
    if (q.initiative(db, id)) die(`initiative ${id} exists already; pick another id, or see it with callboard initiative list`);
    const flag = a.values.delivery;
    if (flag !== undefined && flag !== 'on' && flag !== 'off') die(`--delivery is on or off, not "${flag}"; leave it out to use delivery.default (callboard pref show --workspace ${a.values.workspace})`);
    // --delivery decides for this initiative; otherwise delivery.default, read now and never again.
    const chosen = flag !== undefined ? { on: flag === 'on', from: 'flag' } : deliveryDefault(db, a.values.workspace!);
    tx(db, () => {
      run(db, 'INSERT INTO initiatives (id, name, client, goal, delivery, created_at) VALUES (?, ?, ?, ?, ?, ?)', id, a.values.name ?? id, a.values.workspace!, a.values.goal ?? '', chosen.on ? 1 : 0, now());
      // The delivery it starts with, and why, in the event log beside each later delivery on|off.
      logEvent(db, 'delivery', `delivery ${chosen.on ? 'on' : 'off'} for ${id} when it was added (${chosen.from === 'flag' ? '--delivery' : `delivery.default, ${chosen.from}`})`);
      for (const r of a.values.repo ?? []) {
        const root = repoRoot(resolve(r));
        run(db, 'INSERT INTO repos (initiative_id, path) VALUES (?, ?)', id, root);
        // The owner of an initiative repo is in scope: its other repos are the same organization.
        const remote = remoteOf(root);
        if (remote) addScope(db, id, ownerOf(remote));
      }
    });
    const why = chosen.from === 'flag' ? `--delivery ${flag}`
      : chosen.from === 'default' ? 'the default'
      : chosen.from === 'global' ? 'delivery.default, set globally'
      : `delivery.default for ${chosen.from}`;
    say(chosen.on
      ? `initiative ${id} added, delivery on (${why}; callboard delivery off ${id} keeps prompts for you to paste)`
      : `initiative ${id} added, delivery off: Callboard predicts and you paste its prompts (${why}; callboard delivery on ${id} turns delivery on)`);
    const sc = scopeOf(db, id);
    say(`scope for derived tasks: ${sc.length ? sc.join(', ') : 'only the initiative repos'} (change with: callboard initiative scope ${id} add|rm ...)`);
    return;
  }
  // The advisor's own initiative is Callboard's: it is never archived, reopened, or given progress or scope.
  if (q.initiative(db, id)?.lifecycle === ADVISOR_LIFECYCLE) die(`${id} holds a workspace's advisor, not your work; see it with callboard advisor status`);
  if (q.initiative(db, id)?.lifecycle === WRITER_LIFECYCLE) die(`${id} holds a workspace's writer, not your work; see it with callboard writer status`);
  if (sub === 'edit') {
    const a = args(rest.slice(2), { name: { type: 'string' }, goal: { type: 'string' } });
    if (a.positionals.length || (a.values.name === undefined && a.values.goal === undefined)) die('usage: initiative edit <id> [--name N] [--goal G] (--goal "" clears the goal)');
    if (!q.initiative(db, id)) noInitiative(db, id);
    try {
      say(editInitiative(db, id, a.values));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'archive') {
    if (!q.initiative(db, id)) noInitiative(db, id);
    const a = args(rest.slice(2), { 'close-tasks': { type: 'boolean' }, force: { type: 'boolean' } });
    const open = q.tasksOf(db, id).filter((t) => !t.closed_at);
    if (open.length && !a.values['close-tasks']) {
      say(`refused: initiative ${id} has ${open.length} open task(s):`);
      for (const t of open) say(`  ${t.id}  ${t.title || t.branch}: ${describePrediction(taskSnapshot(c, t).prediction)}`);
      die(`close them with callboard close <task> [--abandon --reason TEXT], or pass --close-tasks`);
    }
    if (open.length) {
      freshenSessions(c);
      // The same refusals as callboard close, all checked before any task closes.
      const refused = open.flatMap((t) => closeRefusals(c, t, { force: a.values.force }));
      if (refused.length) {
        for (const x of refused) say(`refused: ${x}`);
        die(`initiative ${id} not archived; no task was closed`);
      }
      // A task can change while earlier ones shut down: each close is honored.
      const failed = open.filter((t) => !runClose(c, t.id, { force: a.values.force }, say)).map((t) => t.id);
      const still = q.tasksOf(db, id).filter((t) => !t.closed_at).map((t) => t.id);
      if (failed.length || still.length) {
        const closed = open.filter((t) => !still.includes(t.id)).map((t) => t.id);
        die(`initiative ${id} not archived; still open: ${[...new Set([...failed, ...still])].join(', ')}${closed.length ? `; closed: ${closed.join(', ')}` : ''}`);
      }
    }
    run(db, "UPDATE initiatives SET lifecycle = 'archived' WHERE id = ?", id);
    logEvent(db, 'archive', `initiative ${id} archived${open.length ? ` after closing ${open.map((t) => t.id).join(', ')}` : ''}`);
    say(`initiative ${id} archived`);
    return;
  }
  if (sub === 'reopen') {
    if (!q.initiative(db, id)) noInitiative(db, id);
    run(db, "UPDATE initiatives SET lifecycle = 'active' WHERE id = ?", id);
    say(`initiative ${id} reopened`);
    return;
  }
  if (sub === 'progress') {
    if (!q.initiative(db, id)) noInitiative(db, id);
    run(db, 'UPDATE initiatives SET progress = ?, progress_at = ? WHERE id = ?', rest.slice(2).join(' '), now(), id);
    say('progress noted');
    return;
  }
  if (sub === 'scope') {
    if (!q.initiative(db, id)) noInitiative(db, id);
    const [op, raw] = rest.slice(2);
    if (op === 'add' || op === 'rm') {
      const pattern = normalizePattern(raw ?? '');
      if (!pattern) die('scope entries look like github.com/<owner> or github.com/<owner>/<repo>');
      if (op === 'add') addScope(db, id, pattern);
      else {
        run(db, 'DELETE FROM scope WHERE initiative_id = ? AND pattern = ?', id, pattern);
        logEvent(db, 'scope', `${pattern} removed from the scope of ${id}`);
      }
    } else if (op) die('usage: initiative scope <id> [add|rm <owner-or-repo>]');
    const repos = all<{ path: string }>(db, 'SELECT path FROM repos WHERE initiative_id = ? ORDER BY path', id).map((r) => r.path);
    say(`scope of ${id}: ${[...scopeOf(db, id), ...repos].join(', ') || '(empty)'}`);
    return;
  }
  die('usage: initiative list [--workspace W] | initiative add|edit|archive|reopen|progress|scope <id> ...');
}

/** callboard delivery. */
export function deliveryCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [mode, id] = rest;
  if ((mode !== 'on' && mode !== 'off') || !id) die('usage: delivery on|off <initiative>');
  if (!q.initiative(db, id)) noInitiative(db, id);
  run(db, 'UPDATE initiatives SET delivery = ? WHERE id = ?', mode === 'on' ? 1 : 0, id);
  logEvent(db, 'delivery', `delivery turned ${mode} for ${id}`);
  say(`delivery ${mode} for ${id}`);
  return;
}

/** callboard task. */
export function taskCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, ini] = rest;
  if (sub === 'after') {
    const a = args(rest.slice(1), { clear: { type: 'boolean' } });
    const [id, other, ...extra] = a.positionals;
    if (!id || extra.length || (!a.values.clear && !other)) die('usage: task after <task> <other> | task after <task> --clear [<other>]');
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(a.values.clear ? clearAfter(db, id, other ?? null) : addAfter(db, id, other!));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'move') {
    const [id, at, other, ...extra] = rest.slice(1);
    const to: QueuePlace | null = at === 'first' || at === 'last' ? (other ? null : { at }) : (at === 'before' || at === 'behind') && other ? { at, other } : null;
    if (!id || !to || extra.length) die('usage: task move <task> first|last | task move <task> before|behind <other>');
    try {
      say(moveTask(c, id, to));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'later') {
    const a = args(rest.slice(1), { for: { type: 'string', multiple: true }, workspace: { type: 'string' } });
    const only = a.values.for ?? [];
    if (only.length > 1 || (a.positionals.length ? a.values.workspace !== undefined : only.length)) die('usage: task later [--workspace W] | task later <task>... [--for <other>]');
    const ws = knownWorkspace(db, a.values.workspace);
    try {
      for (const l of a.positionals.length ? makeLater(c, a.positionals, only[0]) : waitsList(db, ws)) say(l);
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'hold' || sub === 'unhold') {
    const [id, ...extra] = rest.slice(1);
    if (!id || extra.length) die(`usage: task ${sub} <task>`);
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(setHeld(db, id, sub === 'hold'));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'brief') {
    const a = args(rest.slice(1), { brief: { type: 'string' }, 'brief-file': { type: 'string' } });
    const [id, ...extra] = a.positionals;
    if (!id || extra.length || (a.values.brief === undefined) === (a.values['brief-file'] === undefined)) die('usage: task brief <task> --brief-file F (- reads stdin) | task brief <task> --brief TEXT');
    if (!q.task(db, id)) die(`no task ${id}`);
    // Read before the try: a brief that cannot be read exits with its own message.
    const brief = a.values.brief ?? readBrief(a.values['brief-file']!);
    try {
      say(setBrief(db, id, brief));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'title') {
    const [id, ...words] = rest.slice(1);
    if (!id || !words.length) die('usage: task title <task> "<one-sentence tagline of what the task does>"');
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(setTitle(db, id, words.join(' ')));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'name') {
    const a = args(rest.slice(1), { clear: { type: 'boolean' } });
    const [id, ...words] = a.positionals;
    if (!id || (a.values.clear ? words.length : !words.length)) die(`usage: task name <task> "<two to four words, at most ${NAME_MAX} characters>" | task name <task> --clear`);
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(setName(db, id, a.values.clear ? '' : words.join(' '), byWhom(acting)));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'skills-off' || sub === 'plugins-off') {
    const a = args(rest.slice(1), { clear: { type: 'boolean' } });
    const [id, ...names] = a.positionals;
    const what = sub === 'skills-off' ? '<skill>' : '<name@marketplace>';
    if (!id || (a.values.clear ? names.length : !names.length)) die(`usage: task ${sub} <task> ${what}... | task ${sub} <task> --clear`);
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(setSwitches(db, id, sub === 'skills-off' ? 'skills' : 'plugins', a.values.clear ? [] : names));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub === 'discard') {
    const [id, ...extra] = rest.slice(1);
    if (!id || extra.length) die('usage: task discard <task>');
    if (!q.task(db, id)) die(`no task ${id}`);
    try {
      say(discardTask(db, id));
    } catch (e) {
      die((e as Error).message);
    }
    return;
  }
  if (sub !== 'add' || !ini) die('usage: task add <initiative> [--repo PATH] [--branch B] ... | task after|move|later|hold|unhold|brief|title|name|skills-off|plugins-off|discard <task> ... (see callboard help)');
  taskAdd(db, ini, rest.slice(2), say);
  return;
}
