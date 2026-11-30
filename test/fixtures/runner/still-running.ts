// A test file for test/runner.test.ts: it records its pid, then keeps
// writing into the run's directory, as a slow end-to-end test would, until
// it is stopped, or passes once the test writes a "release" file into the
// probe directory. Its name does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('keeps running', async () => {
  const probe = process.env['RUNNER_PROBE']!;
  writeFileSync(join(probe, 'pid'), String(process.pid));
  const end = Date.now() + 60_000;
  while (Date.now() < end && !existsSync(join(probe, 'release'))) {
    writeFileSync(join(process.env['CALLBOARD_TEST_TMP']!, 'still-running.stamp'), String(Date.now()));
    await new Promise((r) => setTimeout(r, 100));
  }
});
