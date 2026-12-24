// A test file for test/runner.test.ts whose process takes a moment to end
// once it is signalled, as a test's cleanup may: it records its pid, keeps
// running, and on SIGTERM writes a "cleaning" file into the probe directory,
// goes on writing into the run's directory for 300 ms, then writes a
// "cleaned" file into the probe directory and exits.
// Its name does not end in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('takes a moment to stop', async () => {
  const probe = process.env['RUNNER_PROBE']!;
  const stamp = () => writeFileSync(join(process.env['CALLBOARD_TEST_TMP']!, 'slow-stop.stamp'), String(Date.now()));
  stamp();
  const stamping = setInterval(stamp, 20);
  process.once('SIGTERM', () => {
    writeFileSync(join(probe, 'cleaning'), '');
    setTimeout(() => {
      stamp(); // throws, and so writes no "cleaned", where the run's directory is gone already
      writeFileSync(join(probe, 'cleaned'), '');
      process.exit(0);
    }, 300);
  });
  // Last: the test signals the runner once it is there.
  writeFileSync(join(probe, 'pid'), String(process.pid));
  await new Promise((r) => setTimeout(r, 60_000));
  clearInterval(stamping);
});
