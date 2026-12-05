// Callboard's one clock (src/clock.ts): no decision in src/ reads the time
// any other way, a test clock moves every reader at once, and it never
// applies to a home outside a test run's temp directory.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { advanceClock, clockText, nowIso, nowMs, parseClock, sleep, sleepSync, testClock } from '../src/clock.ts';
import { clock } from '../src/view.ts';
import { ROOT, tempDir } from './helpers.ts';

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? sources(join(dir, d.name)) : d.name.endsWith('.ts') ? [join(dir, d.name)] : []);
}

test('no file in src/ but src/clock.ts reads the time with Date.now() or new Date()', () => {
  const direct = /\bDate\.now\(\)|\bnew Date\(\s*\)/;
  const found: string[] = [];
  for (const f of sources(join(ROOT, 'src'))) {
    if (relative(ROOT, f) === join('src', 'clock.ts')) continue;
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (direct.test(line)) found.push(`${relative(ROOT, f)}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(found, [], 'read the time through src/clock.ts (nowMs, nowIso) so tests can advance it');
});

/** Sets the variables the clock reads for this test, and puts them back after. */
function withEnv(t: TestContext, vars: Record<string, string | undefined>): void {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const set = (v: Record<string, string | undefined>) => {
    for (const [k, x] of Object.entries(v)) if (x === undefined) delete process.env[k]; else process.env[k] = x;
  };
  set(vars);
  t.after(() => set(saved));
}

/** What the clock writes to stderr while fn runs. */
function stderrOf(fn: () => void): string {
  let out = '';
  const write = process.stderr.write;
  process.stderr.write = ((s: string) => ((out += s), true)) as typeof process.stderr.write;
  try {
    fn();
  } finally {
    process.stderr.write = write;
  }
  return out;
}

/** A test temp root with a home inside it and a clock file at offset 0. */
function testHome(t: TestContext): { root: string; home: string; clock: string } {
  const root = tempDir(t);
  const home = join(root, 'cb-e2e-x', 'home');
  mkdirSync(home, { recursive: true });
  const clock = join(root, 'clock');
  writeFileSync(clock, '0');
  return { root, home, clock };
}

test('without CALLBOARD_TEST_CLOCK the clock is the real one', (t) => {
  withEnv(t, { CALLBOARD_TEST_CLOCK: undefined });
  assert.equal(testClock(), null);
  const before = Date.now();
  const n = nowMs();
  assert.ok(n >= before && n <= Date.now());
  assert.ok(Math.abs(Date.parse(nowIso()) - Date.now()) < 1000);
});

test('a test clock adds the offset in its file, read on every call', (t) => {
  const { root, home, clock } = testHome(t);
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: clock });
  assert.equal(testClock(), clock);
  assert.ok(Math.abs(nowMs() - Date.now()) < 1000);
  writeFileSync(clock, String(3600_000));
  assert.ok(Math.abs(nowMs() - Date.now() - 3600_000) < 1000);
  assert.ok(Math.abs(Date.parse(nowIso()) - Date.now() - 3600_000) < 1000);
  // A missing or unreadable file is no offset.
  writeFileSync(clock, 'garbage');
  assert.ok(Math.abs(nowMs() - Date.now()) < 1000);
});

test("a home under a run's cb-run-* root takes the test clock with CALLBOARD_TEST_TMP unset, as the CLI under test sees it", (t) => {
  const root = tempDir(t);
  const home = join(root, 'cb-run-abc', 'cb-e2e-x', 'home');
  const clock = join(root, 'clock');
  writeFileSync(clock, '60000');
  withEnv(t, { CALLBOARD_TEST_TMP: undefined, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: clock });
  assert.equal(testClock(), clock);
  assert.ok(nowMs() - Date.now() >= 59_000);
});

test('the test clock is ignored, with a warning, for a home outside a test temp root or with no home set', (t) => {
  const { root, clock } = testHome(t);
  writeFileSync(clock, String(3600_000));
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: '/home/someone/.local/share/callboard', CALLBOARD_TEST_CLOCK: clock });
  let warned = stderrOf(() => {
    assert.equal(testClock(), null);
    assert.ok(Math.abs(nowMs() - Date.now()) < 1000);
  });
  assert.match(warned, /ignoring CALLBOARD_TEST_CLOCK: CALLBOARD_HOME \/home\/someone\/\.local\/share\/callboard is not inside a test run's temp directory/);
  // Warned once, not on every read.
  assert.equal(stderrOf(() => nowMs()), '');
  // (withEnv above restores CALLBOARD_HOME.)
  delete process.env['CALLBOARD_HOME'];
  warned = stderrOf(() => assert.equal(testClock(), null));
  assert.match(warned, /ignoring CALLBOARD_TEST_CLOCK: it applies only with CALLBOARD_HOME set/);
});

test('a wait on the clock ends as soon as another process advances it past the end', async (t) => {
  const { root, home, clock } = testHome(t);
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: clock });
  // Another process moves the clock an hour on after a short real delay.
  const advancer = (to: number) => {
    const c = spawn('sh', ['-c', `sleep 0.3; echo ${to} > '${clock}'`], { stdio: 'ignore' });
    return new Promise((r) => c.once('exit', r));
  };
  let t0 = Date.now();
  const a = advancer(3600_000);
  sleepSync(600_000);
  assert.ok(Date.now() - t0 < 10_000, `sleepSync took ${Date.now() - t0}ms of real time`);
  await a;

  t0 = Date.now();
  const b = advancer(7200_000);
  await sleep(600_000);
  assert.ok(Date.now() - t0 < 10_000, `sleep took ${Date.now() - t0}ms of real time`);
  await b;
});

test('without a test clock, a wait is a plain sleep of real time', async (t) => {
  withEnv(t, { CALLBOARD_TEST_CLOCK: undefined });
  let t0 = Date.now();
  sleepSync(150);
  assert.ok(Date.now() - t0 >= 140);
  t0 = Date.now();
  await sleep(150);
  assert.ok(Date.now() - t0 >= 140);
});

test("a recorded time is shown with its date once Callboard's clock has crossed midnight", (t) => {
  const { root, home, clock: file } = testHome(t);
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: file });
  // Recorded at 23:45 local time; the test clock is then advanced 31 minutes, to 00:16 the next day.
  const recorded = new Date(2026, 10, 29, 23, 45);
  writeFileSync(file, String(recorded.getTime() - Date.now()));
  assert.equal(clock(recorded.toISOString()), '23:45', 'the same day: the time alone');
  writeFileSync(file, String(recorded.getTime() + 31 * 60_000 - Date.now()));
  assert.equal(clock(recorded.toISOString()), '2026-11-29 23:45', 'the next day on the test clock: with its date');
});

test('a frozen test clock reads the same time however much real time passes, moves only by its offset and by waits, and survives an advance', async (t) => {
  const { root, home, clock } = testHome(t);
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: clock });
  const at = Date.parse('2026-12-04T10:00:00Z');
  writeFileSync(clock, clockText({ offset: 0, frozenAt: at }));
  assert.equal(nowMs(), at);
  // Real time passes: the frozen clock does not.
  const t0 = Date.now();
  while (Date.now() - t0 < 30) { /* spin */ }
  assert.equal(nowMs(), at);
  // A wait moves it by its own length and returns at once, sync or async.
  sleepSync(60_000);
  assert.equal(nowMs(), at + 60_000);
  await sleep(1000);
  assert.equal(nowMs(), at + 61_000);
  assert.deepEqual(parseClock(readFileSync(clock, 'utf8')), { offset: 61_000, frozenAt: at }, 'still frozen');
  // The text of a running clock is the offset alone; anything unreadable is no offset.
  assert.deepEqual(parseClock('5000'), { offset: 5000, frozenAt: null });
  assert.equal(clockText({ offset: 5000, frozenAt: null }), '5000');
  assert.deepEqual(parseClock('garbage'), { offset: 0, frozenAt: null });
});

test('moves of a frozen clock made at once by several processes all count: a wait in one, the test\'s advances in another', async (t) => {
  const { root, home, clock } = testHome(t);
  withEnv(t, { CALLBOARD_TEST_TMP: root, CALLBOARD_HOME: home, CALLBOARD_TEST_CLOCK: clock });
  const at = Date.parse('2026-12-04T10:00:00Z');
  writeFileSync(clock, clockText({ offset: 0, frozenAt: at }));
  const n = 2000;
  // Another process waits a millisecond at a time, as Callboard's waits do, while this one advances the clock a second at a time.
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e',
    `const c = await import(${JSON.stringify(join(ROOT, 'src', 'clock.ts'))}); process.stdout.write('go\\n'); for (let i = 0; i < ${n}; i++) c.sleepSync(1);`],
  { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
  const exited = new Promise<number | null>((r) => child.once('exit', r));
  await new Promise((r) => child.stdout.once('data', r));
  for (let i = 0; i < n; i++) advanceClock(clock, 1000);
  assert.equal(await exited, 0);
  assert.equal(nowMs(), at + n * 1000 + n * 1, 'no move undone by another');
});
