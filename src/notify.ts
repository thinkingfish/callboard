// Pushes each new attention item to the developer through a command they
// configure (callboard config set notify-command '<command>'). A pass records
// an item as notified before it starts the command, so a restarted watcher
// never pushes it twice, and starts the command in a detached runner, so a
// slow or failing command never holds up or breaks the pass.
import { spawn } from 'node:child_process';
import { spawnSync } from './spawn.ts';
import { spoolEntry, writeSpool } from './spool.ts';
import { join } from 'node:path';
import { type DB, getSetting, logEvent, now, openDb, setSetting, tx } from './db.ts';
import { dbPath } from './paths.ts';
import { run } from './store.ts';
import { attention, idleTurns, itemTask, type AttentionItem } from './view.ts';
import type { Ctx } from './engine.ts';
import { isYours } from './delegate.ts';
import { copiesArgs } from './copies.ts';

export const NOTIFY_SETTING = 'notify_command';
export const NOTIFY_TIMEOUT_SETTING = 'notify_timeout_s';
const MAX_SUMMARY = 240;

export function notifyCommand(db: DB): string {
  return getSetting(db, NOTIFY_SETTING, '');
}

export function notifyTimeout(db: DB): number {
  return Number(getSetting(db, NOTIFY_TIMEOUT_SETTING, '30'));
}

/** Everything `callboard attention` lists, across every workspace, idle turns included. */
function currentItems(c: Ctx): AttentionItem[] {
  // A delegated item is pushed only once it is the developer's again (no update for delegate-stale minutes).
  // A noPush item is one the developer's own action raised, so it is not pushed for that; once a
  // delegate holding it goes stale and it comes back, that is news, and it is pushed.
  return [...attention(c).filter((i) => isYours(i) && (!i.noPush || !!i.delegated?.stale)), ...idleTurns(c)];
}

/**
 * The one-line summary a push carries: the item's kind, its task with the
 * task's name ("[converged] callboard.48 lanes: …"), and its own text on one line. A question's words stay out of it (the item's brief); the
 * developer reads them in callboard attention.
 */
export function pushSummary(i: AttentionItem): string {
  const line = `[${i.kind}] ${i.task === '-' ? '' : `${itemTask(i)}: `}${(i.brief ?? i.text).replace(/\s+/g, ' ').trim()}`;
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1)}…` : line;
}

/**
 * Sets or clears the command. Setting it records every item attention lists
 * at that moment as already notified, so turning it on does not push the
 * backlog at once; only items that appear afterwards are pushed.
 */
export function setNotifyCommand(c: Ctx, command: string): number {
  if (!command) {
    setSetting(c.db, NOTIFY_SETTING, '');
    logEvent(c.db, 'notify-config', 'notify-command turned off');
    return 0;
  }
  const items = currentItems(c);
  let seeded = 0;
  tx(c.db, () => {
    for (const i of items) {
      seeded += run(c.db, "INSERT OR IGNORE INTO notified (key, kind, task_id, at, how) VALUES (?, ?, ?, ?, 'seeded')",
        i.key, i.kind, i.task === '-' ? null : i.task, now()).changes;
    }
    setSetting(c.db, NOTIFY_SETTING, command);
    logEvent(c.db, 'notify-config', `notify-command set; ${seeded} item(s) already listed were recorded as notified without a push`);
  });
  return seeded;
}

/** One watcher pass's pushes: one run of the command per item never notified before. Never throws. */
export function notifyPass(c: Ctx): void {
  try {
    pushNew(c);
  } catch (e) {
    try {
      logEvent(c.db, 'notify-failed', `notify pass failed: ${(e as Error).message}`);
    } catch {
      /* the next pass tries again */
    }
  }
}

function pushNew(c: Ctx): void {
  const command = notifyCommand(c.db);
  if (!command) return;
  const items = currentItems(c);
  for (const i of items) {
    const task = i.task === '-' ? null : i.task;
    // Recorded first: a crash after this loses one push rather than repeating it.
    const fresh = run(c.db, "INSERT OR IGNORE INTO notified (key, kind, task_id, at, how) VALUES (?, ?, ?, ?, 'pushed')", i.key, i.kind, task, now()).changes;
    if (!fresh) continue;
    const summary = pushSummary(i);
    try {
      startRunner(command, summary, i, notifyTimeout(c.db));
      logEvent(c.db, 'notify', `pushed ${i.key}: ${summary}`, { task });
      c.out(`notified: ${summary}`);
    } catch (e) {
      logEvent(c.db, 'notify-failed', `${i.key}: could not start notify-command: ${(e as Error).message}`, { task });
    }
  }
}

/**
 * Starts `callboard notify-run` in the background through sh, which exits at
 * once: the pass waits only for that, and no child of a long-lived watcher is
 * left unreaped. A runner that ends with a failure status never reported (it
 * could not start, or was stopped): the shell then spools that, with the
 * status, and the next pass logs it.
 */
function startRunner(command: string, summary: string, i: AttentionItem, timeoutS: number): void {
  const lost = spoolEntry('notify-failed', { key: i.key, task: i.task === '-' ? null : i.task, why: 'the background notify runner could not start or was stopped' });
  const script = 'tmp=$1 file=$2 entry=$3; shift 3; { "$@" || { printf \'%s,"exit":%d}\' "$entry" $? >"$tmp" && mv "$tmp" "$file"; }; } </dev/null >/dev/null 2>&1 &';
  const r = spawnSync('/bin/sh', ['-c', script, 'callboard-notify', lost.tmp, lost.file, lost.text.slice(0, -1),
    process.execPath, '--disable-warning=ExperimentalWarning', ...copiesArgs(), join(import.meta.dirname, 'cli.ts'), 'notify-run'], {
    stdio: 'ignore',
    timeout: 5000,
    env: {
      ...process.env,
      CALLBOARD_NOTIFY_COMMAND: command,
      CALLBOARD_NOTIFY_TEXT: summary,
      CALLBOARD_NOTIFY_KIND: i.kind,
      CALLBOARD_NOTIFY_KEY: i.key,
      CALLBOARD_NOTIFY_TASK: i.task === '-' ? '' : i.task,
      CALLBOARD_NOTIFY_TIMEOUT: String(timeoutS),
    },
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`sh exited with ${r.status ?? r.signal}`);
}

/**
 * The background runner (callboard notify-run): runs the command once with the
 * summary as its last argument, kills it at the timeout, and records a failure
 * as an event on the item's task. When the database cannot take it (locked
 * past the wait), the failure goes to the spool, and the next pass logs it.
 */
export function runNotify(): void {
  const env = process.env;
  const command = env['CALLBOARD_NOTIFY_COMMAND'] ?? '';
  const text = env['CALLBOARD_NOTIFY_TEXT'] ?? '';
  const key = env['CALLBOARD_NOTIFY_KEY'] ?? '';
  const task = env['CALLBOARD_NOTIFY_TASK'] || null;
  const timeoutS = Number(env['CALLBOARD_NOTIFY_TIMEOUT'] ?? '30') || 30;
  if (!command) return;
  const childEnv = { ...env };
  for (const k of ['CALLBOARD_NOTIFY_COMMAND', 'CALLBOARD_NOTIFY_KEY', 'CALLBOARD_NOTIFY_TASK', 'CALLBOARD_NOTIFY_TIMEOUT']) delete childEnv[k];
  const fail = (why: string) => {
    try {
      const db = openDb(dbPath());
      logEvent(db, 'notify-failed', `${key}: notify-command ${why}`, { task });
      db.close();
    } catch (e) {
      // If this throws too, the runner ends with a failure status, which its shell spools.
      writeSpool('notify-failed', { key, task, why: `notify-command ${why}`, unrecorded: (e as Error).message });
    }
    process.exit(0);
  };
  let stderr = '';
  let timedOut = false;
  // Its own process group, so the timeout also stops whatever it started,
  // including processes still running after the command's shell has exited.
  const child = spawn('/bin/sh', ['-c', `${command} "$@"`, 'callboard-notify', text], { env: childEnv, detached: true, stdio: ['ignore', 'ignore', 'pipe'] });
  const group = -child.pid!;
  child.stderr.on('data', (d: Buffer) => {
    if (stderr.length < 4000) stderr += d.toString();
  });
  const groupAlive = () => {
    try {
      process.kill(group, 0);
      return true;
    } catch {
      return false;
    }
  };
  let exit: { code: number | null; signal: string | null } | null = null;
  let poll: NodeJS.Timeout | undefined;
  const finish = () => {
    clearTimeout(timer);
    clearInterval(poll);
    // Let the last of stderr arrive, but never wait on a pipe a grandchild holds open.
    setTimeout(() => {
      const tail = stderr.trim().split('\n').at(-1)?.slice(0, 200) ?? '';
      if (timedOut) fail(`timed out after ${timeoutS}s; it and every process it started were killed`);
      else if (exit && exit.code !== 0) fail(`exited with ${exit.code ?? exit.signal}${tail ? `: ${tail}` : ''}`);
      else process.exit(0);
    }, 100);
  };
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      process.kill(group, 'SIGKILL');
    } catch {
      /* already gone */
    }
    if (exit) finish();
  }, timeoutS * 1000);
  child.on('error', (e) => {
    clearTimeout(timer);
    fail(`could not run: ${e.message}`);
  });
  child.on('exit', (code, signal) => {
    exit = { code, signal };
    if (timedOut || !groupAlive()) return finish();
    // The shell is done but something it started is still in its group:
    // supervise the group until it empties or the timeout kills it.
    poll = setInterval(() => {
      if (!groupAlive()) finish();
    }, 100);
  });
}
