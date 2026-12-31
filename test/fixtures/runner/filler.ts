// A test file for test/runner-place.test.ts: it writes 6 MiB into a test
// directory of the run, says it did, and keeps running until it is stopped.
// Its name does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

test('fills its directory', async () => {
  const root = process.env['CALLBOARD_TEST_TMP']!;
  mkdirSync(join(root, 'cb-test-small'));
  writeFileSync(join(root, 'cb-test-small', 'a'), Buffer.alloc(64 * 1024, 1));
  // Written beside the root and moved in whole, so any look at the root finds none of it or all of it.
  const beside = join(dirname(root), `filling-${basename(root)}`);
  mkdirSync(join(beside, 'logs'), { recursive: true });
  writeFileSync(join(beside, 'logs', 'big'), Buffer.alloc(6 * 1024 * 1024, 1));
  renameSync(beside, join(root, 'cb-test-runaway'));
  await new Promise((r) => setTimeout(r, 60_000));
});
