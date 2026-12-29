// Test files for test/runner-left-output.test.ts, by RUNNER_LEAVES. Each
// passes at once and leaves processes behind, whose pids it records in the
// probe directory (left-pids). Its name does not end in .test.ts, so the
// suite skips it.
//
// - group: a child that holds the file's output, in the run's process group;
// - detached: the same in a session of its own;
// - quiet: a child in a session of its own that holds none of the file's
//   output, as a tmux server does;
// - handoff: one that at SIGTERM starts another that holds the output, whose
//   pid it records (handed-pid), and ends, so the other has no parent of the
//   run's.
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('passes, and leaves a process running', () => {
  const how = process.env['RUNNER_LEAVES'] ?? '';
  const probe = process.env['RUNNER_PROBE']!;
  const command = how === 'handoff' ? `trap 'sleep 300 & echo $! > "${probe}/handed-pid"; exit 0' TERM; while :; do sleep 0.1; done` : 'exec sleep 300';
  const child = spawn('sh', ['-c', command], { detached: how !== 'group', stdio: how === 'quiet' ? 'ignore' : 'inherit' });
  child.unref();
  writeFileSync(join(probe, 'left-pids'), String(child.pid));
});
