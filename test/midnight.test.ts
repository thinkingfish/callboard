// CALLBOARD_TEST_MIDNIGHT=1 starts every test home's clock a minute before
// the next local midnight (startOffset in test/helpers.ts), so that a run of
// the suite finds the tests that fail when a run crosses midnight.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { nowMs } from '../src/clock.ts';
import { advance, clockNow, frozenClock, setup, tempDir } from './helpers.ts';

/** Sets the option, as the runner's environment would, for one test. */
function option(t: TestContext, value: string | undefined): void {
  const before = process.env['CALLBOARD_TEST_MIDNIGHT'];
  const put = (v: string | undefined) => {
    if (v === undefined) delete process.env['CALLBOARD_TEST_MIDNIGHT'];
    else process.env['CALLBOARD_TEST_MIDNIGHT'] = v;
  };
  put(value);
  t.after(() => put(before));
}

/** How long before the next local midnight a time is, in milliseconds. */
function toMidnight(ms: number): number {
  return new Date(ms).setHours(24, 0, 0, 0) - ms;
}

test('with the option, a test home\'s clock starts within the last minute of the day, and crosses midnight when the test moves it on', (t) => {
  option(t, '1');
  const e = setup(t);
  const at = clockNow(e);
  assert.ok(toMidnight(at) <= 60_000, new Date(at).toString());
  advance(e, 60_000);
  assert.notEqual(new Date(clockNow(e)).getDate(), new Date(at).getDate());
});

test('with the option, a frozen clock starts there too', (t) => {
  option(t, '1');
  const dir = tempDir(t);
  const home = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  t.after(() => {
    if (home === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = home;
  });
  frozenClock(t, dir);
  assert.ok(toMidnight(nowMs()) <= 60_000, new Date(nowMs()).toString());
});

test('without it, a test home\'s clock is the real one', (t) => {
  option(t, undefined);
  const e = setup(t);
  assert.ok(Math.abs(clockNow(e) - Date.now()) < 60_000);
});
