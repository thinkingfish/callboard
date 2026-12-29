// A command that opens Callboard's database while another process holds its
// lock waits for the lock, up to the busy timeout, instead of failing at once
// with "database is locked". The other process here holds the file's
// exclusive lock, as a connection does while it checkpoints at its close
// (a notify runner recording its timeout and exiting, say).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, basicInitiative, rows, setup, waitFor, type Env } from './helpers.ts';

const BIN = join(ROOT, 'bin', 'callboard');

/** A process that holds the home's database locked until it is killed. */
async function dbLockHolder(e: Env): Promise<ChildProcess> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'db', join(e.home, 'callboard.db')], { env: e.env, stdio: ['ignore', 'pipe', 'inherit'] });
  e.stopFirst(() => p.kill('SIGKILL'));
  const [ready] = await once(p.stdout!, 'data');
  if (String(ready) !== 'ready\n') throw new Error(`the database lock holder did not take the lock: ${ready}`);
  return p;
}

/** Whether a process has the file open: /proc names it by its real path, so file must be one. */
function hasOpen(pid: number, file: string): boolean {
  try {
    return readdirSync(`/proc/${pid}/fd`).some((fd) => {
      try {
        return readlinkSync(`/proc/${pid}/fd/${fd}`) === file;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Runs a command while the database is locked: it must still be running
 * once it has the database open, and finish once the lock is let go.
 */
async function runWhileLocked(e: Env, args: string[]): Promise<{ status: number | null; out: string }> {
  const holder = await dbLockHolder(e);
  const child = spawn(BIN, args, { cwd: e.repo, env: e.env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  let ended = false;
  const done = new Promise<{ status: number | null; out: string }>((r) => child.on('close', (status) => {
    ended = true;
    r({ status, out });
  }));
  e.stopFirst(() => child.kill('SIGKILL'));
  // A test directory reached through a symlink (CALLBOARD_TEST_TMP may be one) is named by its real path in /proc.
  const file = realpathSync(join(e.home, 'callboard.db'));
  await waitFor(`${args.join(' ')} to open the database, or end`, () => ended || hasOpen(child.pid!, file));
  assert.equal(ended, false, `${args.join(' ')} waits for the lock, but it ended while the database was locked:\n${out}`);
  holder.kill('SIGKILL');
  return done;
}

test('a command that writes waits for the database lock another process holds, then does its work', async (t) => {
  const e = setup(t);
  e.cb('config', 'set', 'notify-timeout', '30');
  const r = await runWhileLocked(e, ['config', 'set', 'notify-timeout', '45']);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /database is locked/);
  assert.match(e.cb('config', 'show'), /notify-timeout 45s/);
});

test('a command that only reads waits for the database lock another process holds, then reads', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const r = await runWhileLocked(e, ['private-check', '--task', task]);
  assert.doesNotMatch(r.out, /database is locked|cannot read Callboard's database/);
  assert.equal(r.status, 0, r.out);
});

test('a command that only reads never reads past a lock held longer than its wait, though no -wal file exists', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  await dbLockHolder(e);
  // The last connection to close deletes the -wal file while it still holds the lock.
  const wal = join(e.home, 'callboard.db-wal');
  rmSync(wal, { force: true });
  const r = e.cbRaw({}, 'private-check', '--task', task);
  assert.ok(!existsSync(wal), 'the command met the lock with no -wal file there');
  assert.match(r.out, /cannot read Callboard's database to check for private names: database is locked/);
  assert.notEqual(r.status, 0, r.out);
});

test('a notify failure the runner cannot record while the database is locked is logged by the next pass', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const holder = await dbLockHolder(e);
  const r = e.cbRaw({ CALLBOARD_NOTIFY_COMMAND: 'echo boom >&2; exit 3; :', CALLBOARD_NOTIFY_TEXT: '[decision] x', CALLBOARD_NOTIFY_KIND: 'decision', CALLBOARD_NOTIFY_KEY: 'decision:Q2', CALLBOARD_NOTIFY_TASK: task }, 'notify-run');
  assert.equal(r.status, 0, r.out);
  const gone = once(holder, 'exit');
  holder.kill('SIGKILL');
  await gone;
  e.cb('tick');
  const found = rows<{ task_id: string; detail: string }>(e, "SELECT task_id, detail FROM events WHERE kind = 'notify-failed'");
  assert.equal(found.length, 1, 'the failure left one event');
  assert.equal(found[0]!.task_id, task);
  assert.match(found[0]!.detail, /^decision:Q2: notify-command exited with 3: boom \(at \S+; the runner could not record it then: database is locked\)$/);
});

test('every database connection in src waits for a lock from the moment it opens', () => {
  // A connection opened without a timeout fails at once on a lock taken by another process: each names one, as openDb does.
  const opens: string[] = [];
  for (const f of readdirSync(join(ROOT, 'src'), { recursive: true, encoding: 'utf8' }).filter((x) => x.endsWith('.ts'))) {
    const text = readFileSync(join(ROOT, 'src', f), 'utf8');
    for (const m of text.matchAll(/new DatabaseSync\(([^;]*?)\);/g)) if (!/\btimeout\b/.test(m[1]!)) opens.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(opens, []);
});
