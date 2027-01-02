// What runs on this machine: tick, watch, resources, cleanup, and tests.
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { logEvent, setSetting } from '../db.ts';
import { nowMs, sleep, sleepSync } from '../clock.ts';
import { one, q, run } from '../store.ts';
import { type Ctx, tick } from '../engine.ts';
import { plural } from '../view.ts';
import { notifyPass } from '../notify.ts';
import { startConsole } from '../console.ts';
import {
  SESSION_NAME, WATCH_INTERVAL, agentWorkspace, cleanupSize, dirs, fmt, holderText, homeTagOf, insideTempRoot, liveTempAt, passesOf, resourcesText, stuckAction, stuckLine, sweep,
  testDirsIn, testRoots, testTmpRoot, watcherRefusal, watcherWaitLine,
} from '../gate.ts';
import { WATCH_LOCK, acquireForPass, acquireWaiting, olderHolder, progress } from '../ticklock.ts';
import { diskUsage } from '../resources.ts';
import { moveFirst, testQueueView, testsText, waitingRunTask } from '../testqueue.ts';
import { type Acting, byWhom, logDelegated } from '../delegate.ts';
import { LOCK_WAIT_S, acting, args, die, notTaken, say, tickLock } from './common.ts';
import { consoleOpts } from './views.ts';

/** Removes test temp directories last touched more than this long ago. */
export const TEST_DIR_IDLE_MS = 60 * 60 * 1000;

/** callboard cleanup: removes only what the developer names, and only what Callboard does not track. */
export function cleanupCommand(c: Ctx, rest: string[], say: (s: string) => void): void {
  const [sub, x] = rest;
  const drop = (key: string) => run(c.db, 'DELETE FROM cleanup_findings WHERE key = ?', key);
  if (sub === 'session' && x) {
    if (!SESSION_NAME.test(x)) die(`${x} is not named like a Callboard session (cb<tag>-<task>-<role>-L<n>); Callboard removes only its own kind`);
    const l = one<{ participant_id: string; status: string }>(c.db, 'SELECT participant_id, status FROM launches WHERE adapter_ref = ? ORDER BY id DESC LIMIT 1', x);
    if (l) {
      const p = q.participant(c.db, l.participant_id)!;
      die(`${x} is ${p.id}'s session (launch ${l.status}); end it with its task: callboard close ${p.task_id}`);
    }
    if (!c.adapter.sessions().has(x)) {
      drop(`session:${x}`);
      die(`no tmux session ${x}; it has already gone`);
    }
    c.adapter.kill(x);
    drop(`session:${x}`);
    logEvent(c.db, 'cleanup', `tmux session ${x} killed by the developer`);
    say(`killed tmux session ${x}`);
    return;
  }
  if (sub === 'temp' && x) {
    const path = resolve(x);
    if (!existsSync(path)) {
      drop(`temp:${path}`);
      die(`${path} does not exist; it has already gone`);
    }
    if (!insideTempRoot(path)) die(`${path} is not inside a temp directory (${[...new Set([tmpdir(), testTmpRoot()])].join(', ')}); Callboard removes nothing else`);
    const live = liveTempAt(c.db, path);
    if (live) die(`${path} ${live.how === 'is' ? 'holds' : `${live.how} ${live.dir},`} the temp files of ${live.whose}, a running Callboard session; close its task first`);
    const size = diskUsage([path]).get(path) ?? null;
    rmSync(path, { recursive: true, force: true });
    drop(`temp:${path}`);
    logEvent(c.db, 'cleanup', `${path} (${fmt(size)}) removed ${byWhom(acting)}`);
    if (acting) logDelegated(c.db, acting, `cleanup of ${path}`, null);
    say(`removed ${path} (${fmt(size)})`);
    return;
  }
  if (sub === 'tests') {
    const roots = testRoots();
    const sessions = c.adapter.sessions();
    let removed = 0;
    let kept = 0;
    let bytes = 0;
    let killed = 0;
    for (const root of roots) {
      for (const dir of testDirsIn(root)) {
        // A run still going touches its home's database every tick.
        const homes = [dir, join(dir, 'home'), ...safeDirs(dir).map((d) => join(dir, d, 'home'))];
        const touched = Math.max(...[dir, ...homes, ...homes.map((h) => join(h, 'callboard.db'))].map(mtimeMs));
        if (nowMs() - touched < TEST_DIR_IDLE_MS) {
          kept++;
          continue;
        }
        for (const h of homes) {
          const tag = homeTagOf(h);
          for (const name of sessions.keys()) if (name.startsWith(tag)) { c.adapter.kill(name); killed++; }
        }
        bytes += diskUsage([dir]).get(dir) ?? 0;
        rmSync(dir, { recursive: true, force: true });
        removed++;
      }
    }
    drop('tests');
    logEvent(c.db, 'cleanup', `test temp: ${removed} directories (${fmt(bytes)}) and ${killed} tmux sessions removed by the developer`);
    say(`removed ${dirs(removed, 'test')} (${fmt(bytes)}) and ${plural(killed, 'tmux session')}${kept ? `; kept ${kept} touched in the last hour (a test run may be using them)` : ''}`);
    sweep(c, true);
    return;
  }
  die(`usage: cleanup session <name> | cleanup temp <path> | cleanup tests (anything over ${fmt(cleanupSize(c.db))} is listed under [cleanup] in callboard attention)`);
}

export function safeDirs(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
}

export function mtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** callboard resources. */
export function resourcesCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { workspace: { type: 'string' } });
  // Refused before the workspace is looked up, so the answer says nothing about which workspaces exist.
  const own = agentWorkspace(db);
  if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) {
    die("a session Callboard launched sees only its own workspace's resources; run callboard resources without --workspace");
  }
  if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  say(resourcesText(c, a.values.workspace));
  return;
}

/** callboard cleanup. */
export function cleanupCmd(c: Ctx, rest: string[]): void {
  cleanupCommand(c, rest, say);
  return;
}

/** callboard tests. */
export function testsCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  if (rest[0] === 'first') {
    const a = args(rest.slice(1), { undo: { type: 'boolean' } });
    const ref = a.positionals[0];
    if (!ref || a.positionals.length !== 1) die('usage: tests first <task>|<pid> [--undo]');
    let done = '';
    // A delegate's, once the gate allowed it (the narrowing in main does not see the gate set it).
    const by = acting as Acting | null;
    try {
      done = moveFirst(db, ref, by?.agent ?? 'developer', { undo: a.values.undo });
    } catch (e) {
      die((e as Error).message);
    }
    const task = /^\d+$/.test(ref) ? waitingRunTask(db, Number(ref)).task : ref;
    logEvent(db, 'tests-first', `${a.values.undo ? 'undo: ' : ''}${done} ${byWhom(by)}`, { task });
    if (by) logDelegated(db, by, `tests first ${a.values.undo ? '--undo ' : ''}${ref}`, task);
    say(done);
    return;
  }
  if (rest[0] !== undefined && !rest[0].startsWith('-')) die('usage: tests [--workspace W] [--json] | tests first <task>|<pid> [--undo]');
  const a = args(rest, { workspace: { type: 'string' }, json: { type: 'boolean' } });
  const own = agentWorkspace(db);
  if (own !== undefined && a.values.workspace !== undefined && a.values.workspace !== own) die("a session Callboard launched sees only its own workspace's test runs; run callboard tests without --workspace");
  if (a.values.workspace !== undefined && !q.client(db, a.values.workspace)) die(`no workspace ${a.values.workspace}`);
  const view = testQueueView(db, { client: a.values.workspace ?? null });
  say(a.values.json ? JSON.stringify(view, null, 2) : testsText(view));
  return;
}

/** callboard tick. */
export function tickCmd(c: Ctx): void {
  const { db } = c;
  const lock = tickLock(db, 'callboard tick', say);
  if ('heldBy' in lock) die(`no pass ran. ${notTaken(db, lock.heldBy)}`);
  try {
    tick(c);
    progress('sending notifications');
    notifyPass(c);
  } finally {
    lock.release();
  }
  return;
}

/** callboard watch. */
export function watchCmd(c: Ctx, rest: string[]): void {
  const { db } = c;
  const a = args(rest, { interval: { type: 'string' }, console: { type: 'boolean' }, port: { type: 'string' }, workspace: { type: 'string' }, 'new-token': { type: 'boolean' } });
  if (!a.values.console && (a.values.port !== undefined || a.values.workspace !== undefined || a.values['new-token'])) die('--port, --workspace, and --new-token go with --console');
  const ms = Number(a.values.interval ?? '3') * 1000;
  const o = a.values.console ? consoleOpts(db, a.values) : null;
  if (!(ms > 0)) die(`--interval is a number of seconds, not ${a.values.interval}`);
  // One watcher at a time, for its whole life. A watcher restarted in
  // place (tmux respawn-pane -k) starts while the old one is still exiting.
  const watching = acquireWaiting(WATCH_LOCK, 'callboard watch', LOCK_WAIT_S, { onWait: (h) => say(watcherWaitLine(h, LOCK_WAIT_S)) });
  if ('heldBy' in watching) die(watcherRefusal(watching.heldBy, LOCK_WAIT_S));
  // A watcher from before per-pass locks takes no watcher lock: it holds
  // the tick lock, without saying what for, for its whole life. Wait for
  // it as for any watcher; an older command's hold lets go in seconds.
  const end = nowMs() + LOCK_WAIT_S * 1000;
  for (let told = false; olderHolder() && nowMs() < end; told = true) {
    if (!told) say(`waiting up to ${LOCK_WAIT_S}s for callboard process ${olderHolder()?.pid}, a Callboard from before per-pass locks that holds the tick lock (its watcher holds it for its whole life), to exit`);
    sleepSync(500);
  }
  const older = olderHolder();
  if (older) {
    watching.release();
    die(`callboard process ${older.pid}, a Callboard from before per-pass locks, still holds the tick lock after ${LOCK_WAIT_S}s; it is most likely a watcher, which holds it for its whole life. If it is a watcher you meant to replace, stop it (kill ${older.pid}) and run callboard watch again; if it is a watcher you want, leave it running`);
  }
  setSetting(db, WATCH_INTERVAL, String(ms / 1000));
  logEvent(db, 'watch-started', `pid ${process.pid}, every ${ms / 1000}s`);
  say(`watching every ${ms / 1000}s (Ctrl-C to stop)`);
  // An event loop rather than a blocking wait, so the console can serve between passes.
  void (async () => {
    if (o) {
      try {
        say(`Callboard console: ${(await startConsole(o)).url}`);
      } catch (e) {
        die(`console: ${(e as Error).message}`);
      }
    }
    // The tick lock is held only while a pass runs, so say, park, close,
    // and tick take it between passes; one that is waiting goes first.
    for (;;) {
      const release = await acquireForPass({
        onStuck: (h) => {
          say(`${stuckLine(h)} To ${stuckAction(h)}`);
          logEvent(db, 'tick-lock', `held by ${holderText(h)}; no pass has run for ${Math.round((nowMs() - h.stuckSince) / 1000)}s; the watcher's passes wait`);
        },
        passes: () => passesOf(db),
      });
      try {
        tick(c);
        progress('sending notifications');
        notifyPass(c);
      } finally {
        release();
      }
      await sleep(ms);
    }
  })();
  return;
}
