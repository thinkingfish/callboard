// What the developer looks at: status, attention, delegated, log, and the
// console.
import type { DB } from '../db.ts';
import { all, q } from '../store.ts';
import type { Ctx } from '../engine.ts';
import { attention, attentionText, statusText } from '../view.ts';
import { startConsole } from '../console.ts';
import { takeBack } from '../delegate.ts';
import { taskLabel, titleBeyond } from '../core/names.ts';
import { args, die, knownWorkspace, say, viewArgs } from './common.ts';
import { STATUS_OPTIONS } from './access.ts';

/** Console options from --port and --workspace. */
export function consoleOpts(db: DB, v: { port?: string; workspace?: string; 'new-token'?: boolean }): { port: number; client?: string; newToken: boolean } {
  const port = Number(v.port ?? '0');
  if (!Number.isInteger(port) || port < 0 || port > 65535) die(`--port must be a port number, not ${v.port}`);
  if (v.workspace !== undefined && !q.client(db, v.workspace)) die(`no workspace ${v.workspace}`);
  return { port, client: v.workspace, newToken: v['new-token'] === true };
}

/** callboard status. */
export function statusCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = viewArgs('status', rest, STATUS_OPTIONS, 'One task: callboard status <task>. One workspace: callboard status --workspace W', Infinity);
  const [id, ...more] = a.positionals;
  const ws = knownWorkspace(db, a.values.workspace);
  if (id === undefined) {
    say(statusText(c, { all: a.values.all, client: ws }));
    return;
  }
  if (more.length) die(`status shows one task at a time, not ${a.positionals.join(', ')}; for all of a workspace's: callboard status --workspace W`);
  if (a.values.all) die(`status ${id} shows the task whether it is open or closed: leave out --all`);
  const t = q.task(db, id);
  const ini = t && q.initiative(db, t.initiative_id);
  if (!t || !ini || (ws !== undefined && ini.client !== ws)) {
    die(ws === undefined ? `no task ${id}; callboard status --all lists every task` : `no task ${id} in workspace ${ws}; callboard status --all --workspace ${ws} lists its tasks`);
  }
  // The advisor's and the writer's own tasks only hold their sessions; status lists neither.
  if (ini.lifecycle === 'advisor' || ini.lifecycle === 'writer') die(`${id} is where the ${ini.lifecycle}'s session lives, not a task status shows: callboard ${ini.lifecycle} status --workspace ${ini.client}`);
  say(statusText(c, { task: t }));
  return;
}

/** callboard attention. */
export function attentionCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = viewArgs('attention', rest, { workspace: { type: 'string' }, delegated: { type: 'boolean' } }, 'One task: callboard status <task>. One workspace\'s items: callboard attention --workspace W');
  say(attentionText(c, knownWorkspace(db, a.values.workspace), { delegated: a.values.delegated }));
  return;
}

/** callboard delegated. */
export function delegatedCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] === 'take') {
    // A developer action (LANES; never delegated): the item is the developer's until its delegate posts again.
    const ref = rest[1];
    if (!ref || rest.length !== 2) die('usage: delegated take <task>|<item>; callboard delegated lists each item with what to pass');
    const r = takeBack(db, attention(c), ref);
    if (!r.ok) die(r.lines.join('\n'));
    r.lines.forEach((l) => say(l));
    return;
  }
  const a = viewArgs('delegated', rest, { workspace: { type: 'string' } }, 'One task: callboard status <task>. One workspace\'s items: callboard delegated --workspace W');
  say(attentionText(c, knownWorkspace(db, a.values.workspace), { delegated: true }));
  return;
}

/** callboard log. */
export function logCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { n: { type: 'string', short: 'n' } });
  const task = a.positionals[0];
  if (!task) die('usage: log <task>');
  const rows = all<{ at: string; kind: string; detail: string; participant_id: string | null }>(db,
    'SELECT * FROM (SELECT * FROM events WHERE task_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id', task, Number(a.values.n ?? 40));
  // A discarded task's events stay, without its row: the header is then its ID alone.
  const t = q.task(db, task);
  say(t ? `${taskLabel(t)}${titleBeyond(t) ? `: ${titleBeyond(t)}` : ''}` : task);
  for (const r of rows) say(`${r.at}  ${r.kind.padEnd(20)} ${r.detail}`);
  return;
}

/** callboard console. */
export function consoleCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { port: { type: 'string' }, workspace: { type: 'string' }, 'new-token': { type: 'boolean' } });
  const o = consoleOpts(db, a.values);
  // No tick lock: the console only reads, and runs beside a watcher.
  startConsole(o).then((h) => {
    say(`Callboard console: ${h.url}`);
    say('Open it in a browser on this machine. It reads Callboard state and never takes the tick lock; run callboard watch for the reconciliation passes. Ctrl-C to stop.');
    say(o.newToken
      ? 'This is a new token: pages opened with the old URL no longer connect.'
      : 'The URL stays the same when you restart the console, so an open page reconnects by itself. callboard console --new-token replaces it.');
  }, (e: Error) => die(`console: ${e.message}`));
  return;
}
