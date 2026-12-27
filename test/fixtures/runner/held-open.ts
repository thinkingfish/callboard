// A test file for test/runner-budget.test.ts whose tests all pass, but which
// a live handle keeps running: a child that ends only when it is killed,
// whose output it reads, and which holds none of the file's own output, so
// node --test ends as soon as the file does. With RUNNER_STUBBORN=1 the child ignores SIGTERM;
// without, the file exits 0 at SIGTERM, as if it had passed. It records its pid and the child's in the probe directory. Its name
// does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('passes, and leaves a child running', async () => {
  const probe = process.env['RUNNER_PROBE']!;
  const ignore = process.env['RUNNER_STUBBORN'] === '1' ? "process.on('SIGTERM', () => {});" : '';
  if (!ignore) process.once('SIGTERM', () => process.exit(0));
  const child = spawn(process.execPath, ['-e', `${ignore} setInterval(() => {}, 1000); console.log('up')`, 'stray-child'], { stdio: ['ignore', 'pipe', 'ignore'] });
  await once(child.stdout, 'data');
  writeFileSync(join(probe, 'held-pids'), `${process.pid} ${child.pid}`);
});
