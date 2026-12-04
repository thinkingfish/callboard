// A project for the quick check in test/runner.test.ts: CALLBOARD_TEST_PROJECT
// points test/run.ts here. Each test file records that it ran in the probe
// directory the runner test names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function ran(name: string): void {
  const probe = process.env['RUNNER_PROBE'];
  if (probe) writeFileSync(join(probe, `ran-${name}`), String(process.pid));
}

/** A test that records it ran, and fails when the variable named is 1 (the runner's test sets it). */
export function failingWhen(title: string, name: string, variable: string): void {
  test(title, () => {
    ran(name);
    if (process.env[variable] === '1') assert.fail(`this test fails when ${variable}=1`);
  });
}
