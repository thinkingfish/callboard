// A test file for test/runner-place.test.ts: it writes 6 MiB into a test
// directory of the run, says it did, and keeps running until it is stopped.
// Its name does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('fills its directory', async () => {
  const root = process.env['CALLBOARD_TEST_TMP']!;
  mkdirSync(join(root, 'cb-test-small'));
  writeFileSync(join(root, 'cb-test-small', 'a'), Buffer.alloc(64 * 1024, 1));
  mkdirSync(join(root, 'cb-test-runaway', 'logs'), { recursive: true });
  writeFileSync(join(root, 'cb-test-runaway', 'logs', 'big'), Buffer.alloc(6 * 1024 * 1024, 1));
  await new Promise((r) => setTimeout(r, 60_000));
});
