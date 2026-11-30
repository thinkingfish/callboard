// A test file for test/runner.test.ts: it records its pid, then keeps
// writing into the run's directory, as a slow end-to-end test would, until
// it is stopped. Its name does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('keeps running', async () => {
  writeFileSync(join(process.env['RUNNER_PROBE']!, 'pid'), String(process.pid));
  const end = Date.now() + 60_000;
  while (Date.now() < end) {
    writeFileSync(join(process.env['CALLBOARD_TEST_TMP']!, 'cb-test-still-running'), String(Date.now()));
    await new Promise((r) => setTimeout(r, 100));
  }
});
