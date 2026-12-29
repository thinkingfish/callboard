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

/** Holds the real time at a local time of one day, for one test: no assertion here depends on when, or how fast, the test runs. */
function at(t: TestContext, h: number, m: number, s: number, ms: number): number {
  const now = new Date(2026, 11, 15, h, m, s, ms).getTime();
  t.mock.timers.enable({ apis: ['Date'], now });
  return now;
}
const MINUTE_BEFORE = new Date(2026, 11, 15, 23, 59).getTime();

test('with the option, a test home\'s clock starts a minute before midnight, and crosses it when the test moves it on', (t) => {
  option(t, '1');
  at(t, 12, 0, 0, 0);
  const e = setup(t);
  assert.equal(clockNow(e), MINUTE_BEFORE);
  advance(e, 60_000);
  assert.equal(clockNow(e), new Date(2026, 11, 16).getTime());
});

test('with the option, in the last minute of a day the clock starts at the real time, never behind it or a day ahead', (t) => {
  option(t, '1');
  const now = at(t, 23, 59, 59, 999);
  assert.equal(clockNow(setup(t)), now);
});

test('with the option, a frozen clock starts a minute before midnight too', (t) => {
  option(t, '1');
  at(t, 0, 0, 0, 0);
  const dir = tempDir(t);
  const home = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  t.after(() => {
    if (home === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = home;
  });
  frozenClock(t, dir);
  assert.equal(nowMs(), MINUTE_BEFORE);
});

test('without it, a test home\'s clock is the real one', (t) => {
  option(t, undefined);
  const now = at(t, 12, 0, 0, 0);
  assert.equal(clockNow(setup(t)), now);
});
