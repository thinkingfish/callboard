// A project for the quick check in test/runner.test.ts: CALLBOARD_TEST_PROJECT
// points test/run.ts here. Each test file records that it ran in the probe
// directory the runner test names.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function ran(name: string): void {
  const probe = process.env['RUNNER_PROBE'];
  if (probe) writeFileSync(join(probe, `ran-${name}`), String(process.pid));
}
