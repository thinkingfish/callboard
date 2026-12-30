// A project for the quick check in test/runner.test.ts: CALLBOARD_TEST_PROJECT
// points test/run.ts here. Each test file records that it ran in the probe
// directory the runner test names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Records that the file ran, and adds its name to the order the run's files
 * ran in (order: one at a time, the order they started in). With RUNNER_OVERLAP_MS, it also says it runs
 * (running-<name>) and waits that long for another file of the run to say
 * so, recording overlap-<name> when one does: whether files ran at once.
 * With RUNNER_HOLD=1, it then keeps running until the test writes a "release"
 * file into the probe directory, or ends and removes that, for a minute at
 * most.
 */
export async function ran(name: string): Promise<void> {
  const probe = process.env['RUNNER_PROBE'];
  if (!probe) return;
  writeFileSync(join(probe, `ran-${name}`), String(process.pid));
  appendFileSync(join(probe, 'order'), `${name}\n`);
  if (process.env['RUNNER_HOLD'] === '1') {
    const end = Date.now() + 60_000;
    while (Date.now() < end && existsSync(probe) && !existsSync(join(probe, 'release'))) await new Promise((r) => setTimeout(r, 50));
  }
  const ms = Number(process.env['RUNNER_OVERLAP_MS']);
  if (!ms) return;
  const mine = join(probe, `running-${name}`);
  writeFileSync(mine, '');
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (readdirSync(probe).some((n) => n.startsWith('running-') && n !== `running-${name}`)) {
      writeFileSync(join(probe, `overlap-${name}`), '');
      break;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  // The other file may still be looking: it sees this one until it ends.
  if (existsSync(join(probe, `overlap-${name}`))) await new Promise((r) => setTimeout(r, 500));
  rmSync(mine, { force: true });
}

/** A test that records it ran, and fails when the variable named is 1 (the runner's test sets it). */
export function failingWhen(title: string, name: string, variable: string): void {
  test(title, async () => {
    await ran(name);
    if (process.env[variable] === '1') assert.fail(`this test fails when ${variable}=1`);
  });
}
