// The commands that plan and start sessions: plan, start, retry, launch,
// assign, probe, template, and lanes.
import { spawnSync } from '../spawn.ts';
import { resolve } from 'node:path';
import { logEvent } from '../db.ts';
import { bwrapStatus, inLane, laneFor, lanesShowText, makeScratch, removeScratch, scratchProblem } from '../lanes.ts';
import { callboardHome, expandHome } from '../paths.ts';
import { startPoint } from '../stackwork.ts';
import { one, q, run } from '../store.ts';
import { type HarnessName, roleHarnessProblem } from '../adapters/harness.ts';
import { type Ctx, deliverable, eventState, isSolo } from '../engine.ts';
import {
  type Template, abandonLaunch, branchStart, describeTemplate, getTemplate, hasOrigin, listTemplates, planTask, previewParticipant, retryParticipant, saveTemplate, shapeOf,
  startTask,
} from '../launch.ts';
import { bridgeVersion } from '../core/thread.ts';
import { isTaskHeld, nextInQueue, queueOf, waited } from '../queue.ts';
import { homeTagOf } from '../gate.ts';
import { logDelegated } from '../delegate.ts';
import { branchUse } from '../tasks.ts';
import { taskName } from '../core/names.ts';
import { acting, args, calledNow, die, idNum, requester, roleOpt, say } from './common.ts';

/** callboard template. */
export function templateCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, name] = rest;
  if (sub === 'list') {
    for (const t of listTemplates(db)) {
      say(`${t.name.padEnd(12)} ${shapeOf(t.template).padEnd(5)} ${describeTemplate(t.template)}${t.builtin ? (t.saved ? '  (built in, saved over)' : '  (built in)') : ''}`);
    }
    return;
  }
  if (sub !== 'set' || !name) die('usage: template set <name> --author H --reviewer H ... | template set <name> --worker H ... | template list');
  const a = args(rest.slice(2), {
    author: { type: 'string' }, reviewer: { type: 'string' }, worker: { type: 'string' },
    'author-model': { type: 'string' }, 'reviewer-model': { type: 'string' }, 'worker-model': { type: 'string' },
    'author-permission': { type: 'string' }, 'reviewer-permission': { type: 'string' }, 'worker-permission': { type: 'string' },
  });
  const v = a.values;
  const pairFlags = Object.keys(v).filter((k) => k.startsWith('author') || k.startsWith('reviewer'));
  const soloFlags = Object.keys(v).filter((k) => k.startsWith('worker'));
  if (pairFlags.length && soloFlags.length) die(`a template has either a worker or an author and a reviewer: --${soloFlags[0]} does not go with --${pairFlags[0]}`);
  if (soloFlags.length && !v.worker) die('a solo template needs --worker <harness>');
  for (const h of [v.author, v.reviewer, v.worker]) if (h && roleHarnessProblem(h)) die(roleHarnessProblem(h)!);
  const t: Template = soloFlags.length
    ? { worker: { harness: v.worker as HarnessName, model: v['worker-model'] ?? '', permission: v['worker-permission'] ?? '' } }
    : {
      author: { harness: (v.author ?? 'claude') as HarnessName, model: v['author-model'] ?? '', permission: v['author-permission'] ?? '' },
      reviewer: { harness: (v.reviewer ?? 'codex') as HarnessName, model: v['reviewer-model'] ?? '', permission: v['reviewer-permission'] ?? '' },
    };
  try {
    saveTemplate(db, name, t);
  } catch (e) {
    die((e as Error).message);
  }
  say(`template ${name} saved (${shapeOf(t)}): ${describeTemplate(getTemplate(db, name))}`);
  return;
}

/** callboard plan. */
export function planCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] === 'show') {
    const parts = q.participantsOf(db, rest[1] ?? '');
    if (!parts.length) die(`no plan for ${rest[1]}`);
    for (const p of parts) say(previewParticipant(db, p).join('\n'));
    return;
  }
  const task = rest[0];
  if (!task) die('usage: plan <task> [...]');
  const a = args(rest.slice(1), {
    template: { type: 'string' }, swap: { type: 'boolean' },
    'author-model': { type: 'string' }, 'reviewer-model': { type: 'string' }, 'worker-model': { type: 'string' },
    'author-permission': { type: 'string' }, 'reviewer-permission': { type: 'string' }, 'worker-permission': { type: 'string' },
    'author-harness': { type: 'string' }, 'reviewer-harness': { type: 'string' }, 'worker-harness': { type: 'string' },
    'author-context': { type: 'string', multiple: true }, 'reviewer-context': { type: 'string', multiple: true }, 'worker-context': { type: 'string', multiple: true },
    'author-worktree': { type: 'string' }, role: { type: 'string' },
  });
  const v = a.values;
  for (const h of [v['author-harness'], v['reviewer-harness'], v['worker-harness']]) if (h && roleHarnessProblem(h)) die(roleHarnessProblem(h)!);
  const roles = roleOpt(v.role);
  const failed = new Set(q.participantsOf(db, task).filter((p) => p.status === 'failed').map((p) => p.id));
  let parts;
  try {
    parts = planTask(db, task, {
      template: v.template, swap: v.swap,
      models: { author: v['author-model'], reviewer: v['reviewer-model'], worker: v['worker-model'] },
      permissions: { author: v['author-permission'], reviewer: v['reviewer-permission'], worker: v['worker-permission'] },
      harness: { author: v['author-harness'] as HarnessName | undefined, reviewer: v['reviewer-harness'] as HarnessName | undefined, worker: v['worker-harness'] as HarnessName | undefined },
      context: { author: v['author-context'], reviewer: v['reviewer-context'], worker: v['worker-context'] },
      authorWorktree: v['author-worktree'],
      roles,
    });
  } catch (e) {
    die((e as Error).message);
  }
  if (acting) logDelegated(db, acting, `plan of ${task} (${parts.map((p) => `${p.role} ${p.harness}`).join(', ')})`, task);
  say(`Launch plan for ${task} (no sessions started; run: callboard start ${task})\n`);
  // Planned again after it failed: start would start the task's other planned roles too.
  for (const p of parts) if (failed.has(p.id) && p.status === 'planned') say(`${p.id} had failed. To start only it: callboard retry ${p.id}\n`);
  const t = q.task(db, task)!;
  const use = branchUse(t.repo, t.branch);
  // Where a new branch would start, as origin was last fetched: the start fetches it again (branchStart).
  const from = (fetched: string) => {
    const below = startPoint(db, t);
    if (below) return below.text;
    const at = branchStart(t.repo, t.base, { fetch: false });
    if (!at) return `${t.base}, which names no commit here yet`;
    return `${at.text}${hasOrigin(t.repo) ? fetched : ''}`;
  };
  say(`Branch ${t.branch} in ${t.repo}: ${use.local ? 'exists here, so the session continues it'
    : use.remote ? `exists on origin only. The session would start a new branch from ${from(' (Callboard fetches origin first)')}; to continue origin's, first run: git -C ${t.repo} fetch origin ${t.branch}:${t.branch}`
    : `new: starts from ${from('. Callboard fetches origin first when it starts')}`}\n`);
  if (parts.some((p) => p.role === 'reviewer') && !bridgeVersion(t.repo)) {
    say(`warning: ${t.repo} has no review bridge, and this plan has a reviewer. Install it (bridge/install.sh), or plan the task with a solo template.\n`);
  }
  for (const p of parts) say(previewParticipant(db, p).join('\n') + '\n');
  return;
}

/** callboard start. */
export function startCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const task = rest[0];
  if (!task) die('usage: start <task> [--role author|reviewer|worker] [--force]');
  if (!q.task(db, task)) die(`no task ${task}`);
  const a = args(rest.slice(1), { role: { type: 'string' }, force: { type: 'boolean' } });
  const open = waited(db, task).filter((w) => !w.done).map((w) => w.id);
  const row = q.task(db, task)!;
  const held = isTaskHeld(row);
  if (!row.closed_at && !q.participantsOf(db, task).length) die(`${task} has no roles planned, so nothing was started. First run: callboard plan ${task}`);
  // The queue as it stood: a task started for the first time leaves it.
  const iq = queueOf(c, row.initiative_id);
  const next = iq.members.some((m) => m.id === task && !m.started) ? nextInQueue(db, iq) : null;
  const results = startTask(db, c.adapter, task, roleOpt(a.values.role), { force: a.values.force, by: requester() });
  for (const r of results) say(`${r.participant}: ${r.outcome}`);
  if (acting && results.length) logDelegated(db, acting, `start of ${task} (${results.map((r) => `${r.participant}: ${r.outcome}`).join('; ')})`, task);
  // A launch held for memory has started too: the task left its queue.
  const left = results.some((r) => r.outcome.startsWith('started') || r.outcome.startsWith('waiting:'));
  if (open.length && left) say(`note: ${task} was waiting for ${open.join(', ')}, which ${open.length === 1 ? 'is' : 'are'} still open`);
  if (next && next !== task && left) say(`note: ${next} ${taskName(q.task(db, next)!)} is next in the queue of ${row.initiative_id}`);
  // Only the developer starts a held task, and starting it ends the hold.
  if (held && left) {
    run(db, 'UPDATE tasks SET held_at = NULL WHERE id = ?', task);
    logEvent(db, 'task-hold', `${task} released by the developer's start`, { task });
    say(`note: ${task} was held; starting it released the hold`);
  }
  return;
}

/** callboard retry. */
export function retryCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { force: { type: 'boolean' } });
  const r = retryParticipant(db, c.adapter, a.positionals[0] ?? '', { force: a.values.force, by: requester() });
  say(`${r.participant}: ${r.outcome}`);
  if (acting) logDelegated(db, acting, `retry of ${r.participant} (${r.outcome})`, q.participant(db, r.participant)?.task_id ?? null, r.participant);
  return;
}

/** callboard lanes. */
export function lanesCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const [sub, ...more] = rest;
  if (sub === 'show') {
    const [given, extra] = more;
    const client = given === undefined ? undefined : calledNow(given);
    if (extra !== undefined) die('usage: lanes show [<workspace>]');
    if (client !== undefined && !q.client(db, client)) die(`no workspace ${client}`);
    say(lanesShowText(db, client));
    return;
  }
  if (sub === 'run') {
    // As the developer, in a terminal: what the workspace's sessions would see. Its exit status is the command's.
    const dash = more.indexOf('--');
    const a = args(dash < 0 ? more : more.slice(0, dash), { cwd: { type: 'string' } });
    const [given] = a.positionals;
    const client = given === undefined ? undefined : calledNow(given);
    const cmd = dash < 0 ? [] : more.slice(dash + 1);
    if (!client || a.positionals.length > 1 || !cmd.length) die('usage: lanes run <workspace> [--cwd DIR] -- <command> [args...]');
    if (!q.client(db, client)) die(`no workspace ${client}`);
    const bw = bwrapStatus();
    if ('problem' in bw) die(bw.problem);
    const cwd = resolve(expandHome(a.values.cwd ?? process.cwd()));
    const scratchWhy = scratchProblem(db, client);
    if (scratchWhy) die(scratchWhy);
    // Its scratch is named for this process, so a pass that runs meanwhile leaves it while the run lasts.
    const lane = laneFor(db, client, { session: `${homeTagOf(callboardHome())}run-${process.pid}` });
    const launch = inLane(lane, { argv: cmd, env: {}, unset: [], cwd }, bw.path);
    makeScratch(launch);
    let r: ReturnType<typeof spawnSync>;
    try {
      r = spawnSync(launch.argv[0]!, launch.argv.slice(1), { cwd, stdio: 'inherit' });
    } finally {
      removeScratch(lane.scratch);
    }
    if (r.error) die(`lanes run: ${r.error.message}`);
    process.exitCode = r.status ?? 1;
    return;
  }
  die('usage: lanes show [<workspace>] | lanes run <workspace> [--cwd DIR] -- <command> [args...]');
}

/** callboard launch. */
export function launchCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] !== 'abandon') die('usage: launch abandon L<id>');
  const id = idNum(rest[1], 'L');
  try {
    say(abandonLaunch(db, c.adapter, id, requester()));
  } catch (e) {
    die((e as Error).message);
  }
  const p = q.participant(db, one<{ participant_id: string }>(db, 'SELECT participant_id FROM launches WHERE id = ?', id)?.participant_id ?? '');
  if (acting) logDelegated(db, acting, `abandon of L${id}`, p?.task_id ?? null, p?.id ?? null);
  return;
}

/** callboard assign. */
export function assignCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const task = rest[0];
  const a = args(rest.slice(1), { role: { type: 'string' }, agent: { type: 'string' }, harness: { type: 'string' }, profile: { type: 'string' } });
  const t = q.task(db, task ?? '');
  if (!task || !a.values.role || !a.values.agent || !a.values.harness || !a.values.profile) die('usage: assign <task> --role R --agent NAME --harness H --profile DIR');
  if (!t) die(`no task ${task}`);
  if (a.values.role !== 'author' && a.values.role !== 'reviewer') die('role must be author or reviewer');
  if (isSolo(db, t.id)) die(`${t.id} is a solo task: it has a worker, and no ${a.values.role}`);
  const id = `${t.id}.${a.values.role}`;
  const existing = q.participant(db, id);
  if (existing && existing.status !== 'external' && existing.status !== 'planned') die(`${id} is a Callboard-launched participant (${existing.status})`);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES (?, ?, ?, ?, ?, ?, ?, 'external')
               ON CONFLICT(id) DO UPDATE SET harness = excluded.harness, agent_name = excluded.agent_name, profile = excluded.profile, status = 'external'`,
    id, t.id, a.values.role, a.values.harness, t.repo, a.values.agent, resolve(expandHome(a.values.profile)));
  say(`${id} recorded as external ${a.values.harness} session ${a.values.agent} (Callboard never delivers to external sessions)`);
  return;
}

/** callboard probe. */
export function probeCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  // Read-only: would Callboard deliver to this participant right now?
  const p = q.participant(db, rest[0] ?? '');
  if (!p) die(`no participant ${rest[0] ?? ''}`);
  const d = deliverable(c, p);
  const ev = eventState(db, p);
  say(`${p.id}: status ${p.status}, verified ${p.verified ? 'yes' : 'no'}, session ${p.harness_session ?? '-'}, hook state ${ev.state} (${ev.at ?? 'no events'})`);
  say(`deliverable now: ${d.ok ? 'yes' : 'no'} (${d.why})`);
  if (p.adapter_ref) say(`open it: ${c.adapter.attachCommand(p.adapter_ref)}`);
  return;
}
