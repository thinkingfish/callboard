// Stopping what a session left running when it ended (I104), against real
// processes: the commands under a process are read as the views read them,
// and each one still running as read, with every process under it, is
// stopped, a process under it whose shell has already exited included; a
// recorded command whose pid now names another process is left alone. The
// test's own process stands in for the harness, and only the commands it
// started are ever stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { leftRunning, stopLeftRunning, stoppedText } from '../src/background.ts';
import { cmdline, processTable, treeOf } from '../src/resources.ts';
import { spawnSync } from '../src/spawn.ts';
import { flockHeld } from '../src/testqueue.ts';
import { tempDir, waitFor } from './helpers.ts';

/** Whether a process runs: it exists and is not a zombie waiting to be reaped. */
function running(pid: number): boolean {
  try {
    return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

/** A command as a harness runs one: a shell running a script, as a direct child, with no terminal; its tail is a process under it. */
function command(t: { after: (fn: () => void) => void }) {
  const child = spawn('sh', ['-c', 'tail -f /dev/null; true'], { stdio: 'ignore' });
  t.after(() => {
    for (const pid of treeOf(processTable()!, child.pid!).reverse()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
  return child;
}

test('a command left running is stopped with every process under it, and named', async (t) => {
  const child = command(t);
  await waitFor('the command and the process under it', () => treeOf(processTable()!, child.pid!).length === 2);
  const tree = treeOf(processTable()!, child.pid!);
  const mine = leftRunning(process.pid).filter((c) => c.pid === child.pid);
  assert.equal(mine.length, 1);
  assert.equal(mine[0]!.command, 'tail -f /dev/null; true');
  assert.equal(mine[0]!.queued, false);
  const stopped = stopLeftRunning(mine);
  assert.deepEqual(stopped.map((c) => c.pid), [child.pid]);
  assert.equal(stoppedText(stopped), 'stopped the background work it left running: "tail -f /dev/null; true"');
  await waitFor('the command and the process under it ended', () => tree.every((pid) => !running(pid)));
});

test('a recorded command whose pid now names another process is left alone', async (t) => {
  const child = command(t);
  await waitFor('the command', () => leftRunning(process.pid).some((c) => c.pid === child.pid));
  const [was] = leftRunning(process.pid).filter((c) => c.pid === child.pid);
  // The same pids with other start times: the processes they named ended, and the pids were given to new ones.
  const moved = { ...was!, started: was!.started + 1, tree: was!.tree.map((p) => ({ ...p, started: p.started + 1 })) };
  assert.deepEqual(stopLeftRunning([moved]), []);
  assert.ok(running(child.pid!), 'never signalled');
  assert.deepEqual(stopLeftRunning([]), []);
  assert.deepEqual(leftRunning(null), []);
});

test('a process under a command is stopped though its shell exited as the session ended, and its lock is released', async (t) => {
  // A test run that holds its place in the queue with flock, under the shell the harness ran it in, in a process group of its own.
  const ticket = join(tempDir(t), 'ticket');
  writeFileSync(ticket, '');
  // Something else has the lock as the run first tries for it, as a reader of the queue that tries each lock (flockHeld, below) can.
  const reader = openSync(ticket, 'r');
  t.after(() => closeSync(reader));
  assert.equal(spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', reader] }).status, 0);
  const child = spawn('sh', ['-c', `flock ${ticket} -c 'tail -f /dev/null'; true`], { stdio: 'ignore', detached: true });
  t.after(() => {
    if (Number.isInteger(child.pid) && child.pid! > 1) {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
  await waitFor('the run still trying for the lock', () => {
    const table = processTable()!;
    return treeOf(table, child.pid!).some((pid) => cmdline(table, pid)?.[0] === 'flock');
  });
  spawnSync('flock', ['-u', '3'], { stdio: ['ignore', 'ignore', 'ignore', reader] });
  await waitFor('the lock held', () => flockHeld(ticket));
  const mine = leftRunning(process.pid).filter((c) => c.pid === child.pid);
  assert.equal(mine.length, 1);
  // The harness ends, and the shell with it, but not what runs under it.
  process.kill(child.pid!, 'SIGTERM');
  await waitFor('the shell ended', () => !running(child.pid!));
  assert.ok(flockHeld(ticket), 'the lock outlives the shell');
  assert.deepEqual(stopLeftRunning(mine).map((c) => c.pid), [child.pid]);
  await waitFor('the lock released', () => !flockHeld(ticket));
});
