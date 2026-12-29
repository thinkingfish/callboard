// A test file for test/runner.test.ts that is stopped as it starts: it
// records its pid, then holds its process for half a second, so the signal
// comes before node:test sends the file's first report, which it does once
// the first test has begun. While a file starts, node:test ends the process
// (exit code 7) on an error no test caught, such as that of a report nobody
// reads any more, and no handler of a signal runs then. On SIGTERM it writes
// a "cleaned" file into the probe directory and exits. Its name does not end
// in .test.ts, so the suite skips it.
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

test('is stopped as it starts', async () => {
  const probe = process.env['RUNNER_PROBE']!;
  process.once('SIGTERM', () => {
    writeFileSync(join(probe, 'cleaned'), '');
    process.exit(0);
  });
  writeFileSync(join(probe, 'pid'), String(process.pid));
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
  await new Promise((r) => setTimeout(r, 60_000));
});
