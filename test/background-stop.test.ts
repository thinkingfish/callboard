// Stopping what a session left running when it ended (I104), against real
// processes: the commands under a process are read as the views read them,
// and each one still running as read, with every process under it, is
// stopped; a recorded command whose pid now names another process is left
// alone. The test's own process stands in for the harness, and only the
// command it started is ever stopped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { leftRunning, stopLeftRunning, stoppedText } from '../src/background.ts';
import { processTable, treeOf } from '../src/resources.ts';
import { waitFor } from './helpers.ts';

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
  // The same pid with another start time: the command it named ended, and the pid was given to a new process.
  assert.deepEqual(stopLeftRunning([{ ...was!, started: was!.started + 1 }]), []);
  assert.ok(running(child.pid!), 'never signalled');
  assert.deepEqual(stopLeftRunning([]), []);
  assert.deepEqual(leftRunning(null), []);
});
