// A test file for test/runner-left-output.test.ts that starts a process whose
// parent ends at once and which holds the file's output, as a daemon a test
// started would, and runs on for some seconds: while the file runs, the
// process is the test's own, which it needs. Its name does not end in
// .test.ts, so the suite skips it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('its daemon runs until the test ends it', async () => {
  const pidFile = join(process.env['RUNNER_PROBE']!, 'left-pids');
  const parent = spawn('sh', ['-c', `sleep 300 & echo $! > '${pidFile}'`], { stdio: 'inherit' });
  await once(parent, 'exit');
  const pid = Number(readFileSync(pidFile, 'utf8'));
  await new Promise((r) => setTimeout(r, Number(process.env['RUNNER_RUNS_MS'])));
  assert.doesNotThrow(() => process.kill(pid, 0), 'the daemon still runs');
  process.kill(pid, 'SIGTERM');
  writeFileSync(join(process.env['RUNNER_PROBE']!, 'daemon-ran'), '');
});
