// test/run.ts's two lanes: quick checks and other runs that cost little wait
// in the fast lane, the rest in the slow one. What each run costs comes from
// records the tests write, and the room from a fake machine, so nothing here
// depends on the machine that runs it. The order itself is in
// test/testlanes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive, ends, FULL, logLines, machine, pausedProbe, quick, said, testDir, until, world } from './runner-helpers.ts';
import { noSockets } from './sockets.ts';

test('two quick checks do not run at once, however idle the machine: the second waits, says so at once, and starts when the first ends', async (t) => {
  const { dir, start } = world(t);
  const a = start();
  await until('the first runs its files', a.ran);
  const b = start();
  await until('the second says why it waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false, 'the second waits');
  assert.match(b.out(), /1 run in progress, a quick run that costs more than 2 core-minutes is in progress, and those go one at a time/);
  assert.ok(existsSync(join(dir, `callboard-test-wait-${b.child.pid}.ticket`)), 'it holds a place in line');
  await ends(a);
  await until('the second runs', b.ran);
  await ends(b);
  const log = logLines(dir).filter((l) => / admitted /.test(l));
  assert.deepEqual(log.map((l) => / lane=(\w+) core-min=([\d.]+) /.exec(l)?.slice(1)), [['fast', '25.35'], ['fast', '25.35']]);
});

test('a quick check waits for room on the CPU, as a full run does', async (t) => {
  const { m, start } = world(t);
  const a = start(['test/cli-pass.test.ts'], 'full');
  await until('a run of one file runs', a.ran);
  m.set({ cpu: 14 });
  const b = start();
  await until('the quick check says why it waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false);
  assert.match(b.out(), /CPU 1[34]\.\d of 16 cores busy.* \(this run adds about 1, and starts while the total stays within 12\.8\)/);
  m.set({ cpu: 1 });
  await until('it runs once there is room', b.ran);
});

test('a run of one short file starts beside a quick check', async (t) => {
  const { dir, start } = world(t);
  const a = start();
  await until('the quick check runs', a.ran);
  const b = start(['test/cli-pass.test.ts'], 'full');
  await until('the run of one file starts', b.ran);
  assert.match(logLines(dir).at(-1)!, / in-progress=1 .* lane=fast core-min=0\.10 /);
});

test('a run of one short file starts though an earlier quick check waits for the quick place', async (t) => {
  const { start } = world(t);
  const a = start();
  await until('a quick check runs', a.ran);
  const b = start();
  await until('another waits', () => said(b));
  const one = start(['test/cli-pass.test.ts'], 'full');
  await until('the run of one file runs, or says why it waits', () => one.ran() || said(one));
  assert.equal(one.ran(), true, one.out());
  assert.equal(b.ran(), false);
});

test('a quick check goes before a full run that asked first, and once quick checks have passed it by twice the line, the full run goes first', async (t) => {
  if (noSockets(t)) return;
  const { dir, start } = world(t);
  const a = start();
  await until('the first quick check runs', a.ran);
  const full = start(FULL, 'full');
  await until('the full run waits', () => said(full));
  const b = start();
  await until('the second quick check waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false, 'the second waits for the first');
  await ends(a);
  await until('it goes before the full run', b.ran);
  assert.equal(full.ran(), false);
  const passed = () => (JSON.parse(readFileSync(join(dir, 'callboard-test-lanes.json'), 'utf8')) as { passed: number }).passed;
  assert.equal(passed().toFixed(2), '25.35', 'what the full run was passed by');
  const c = start();
  await until('the third waits', () => said(c));
  await ends(b);
  await until('it goes before the full run too', c.ran);
  assert.equal(passed().toFixed(2), '50.70');
  const d = start();
  await until('the fourth waits', () => said(d));
  await ends(c);
  await until('the full run goes: a third pass would make 76, and twice the line is 64', full.ran);
  assert.equal(d.ran(), false);
  assert.match(d.out(), /a run in the slow lane goes first: runs in the fast lane that cost 50\.7 core-minutes have passed it/);
  assert.equal(passed(), 0, 'the count starts again');
  await ends(full);
  await until('then the fourth', d.ran);
});

/**
 * A flock that forces the moment a quick check ends: its quick place stays held for 0.7 s after its run lock is free,
 * and whoever then finds the place held gets that answer only once it is free, so nothing names its holder any more.
 */
const ENDING_FLOCK = `#!/usr/bin/env bash
real=REAL
case "$*" in
  *quick-place.lock\\ true)
    "$real" "$@"; s=$?
    if [ $s = 75 ]; then until "$real" -n "\${@: -2:1}" true; do sleep 0.02; done; echo looked >>"$0.looked"; fi
    exit $s ;;
  *quick-place.lock\\ -c\\ *)
    exec 9<>"\${@: -3:1}"
    "$real" -w 2 -E 75 9 || exit 75
    trap 'sleep 0.7; exit' TERM
    echo held
    while kill -0 $PPID 2>/dev/null; do sleep 0.05 9<&-; done ;;
  *) exec "$real" "$@" ;;
esac
`;

test('a quick check that is just ending is not charged for as a sandboxed one: the next quick check still goes before the full run', async (t) => {
  if (noSockets(t)) return;
  const { dir, start } = world(t);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const real = execFileSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim();
  writeFileSync(join(bin, 'flock'), ENDING_FLOCK.replace('REAL', real), { mode: 0o755 });
  const env = { PATH: `${bin}:${process.env['PATH']}` };
  const a = start([], '--quick', { env });
  await until('the first quick check runs', a.ran);
  const full = start(FULL, 'full', { env });
  await until('the full run waits', () => said(full));
  const b = start([], '--quick', { env });
  await until('the second waits', () => said(b));
  await ends(a);
  await until('the second or the full run goes', () => b.ran() || full.ran());
  const c = start([], '--quick', { env });
  await until('the third waits, or runs', () => said(c) || c.ran());
  await ends(b);
  await until('the third or the full run goes', () => c.ran() || full.ran());
  assert.ok(existsSync(join(bin, 'flock.looked')), 'a run looked at the place just as it was freed');
  assert.equal(full.ran(), false, full.out());
  assert.equal((JSON.parse(readFileSync(join(dir, 'callboard-test-lanes.json'), 'utf8')) as { passed: number }).passed.toFixed(2), '50.70');
});

test('a reader looking at the free quick place is not charged for as a sandboxed run: the next quick check still goes before the full run', async (t) => {
  if (noSockets(t)) return;
  const { dir, m, start } = world(t);
  const one = start(['test/cli-pass.test.ts'], 'full');
  await until('a run of one file runs, so no run starts for being alone', one.ran);
  m.set({ cpu: 14 });
  const full = start(FULL, 'full');
  await until('the full run waits', () => said(full));
  const count = join(dir, 'callboard-test-lanes.json');
  writeFileSync(count, JSON.stringify({ passed: 30, charged: null }));
  const reader = await pausedProbe(t, join(dir, 'callboard-test-quick-place.lock'));
  const why = join(dir, `callboard-test-wait-${full.child.pid}.why`);
  const checkedAt = () => (JSON.parse(readFileSync(why, 'utf8')) as { at: number }).at;
  const from = Date.now();
  await until('the full run checks twice while the reader looks', () => checkedAt() > from + 400);
  assert.equal(reader.ended(), false);
  assert.equal((JSON.parse(readFileSync(count, 'utf8')) as { passed: number }).passed, 30);
  await reader.release();
  const b = start();
  await until('the quick check waits', () => said(b));
  m.set({ cpu: 0.5 });
  await until('the quick check goes, or yields', () => b.ran() || /slow lane goes first/.test(b.out()));
  assert.equal(b.ran(), true, b.out());
  assert.equal(full.ran(), false);
});

test('a quick check killed with kill -9 frees the quick place', async (t) => {
  const { start } = world(t);
  const a = start();
  await until('the first runs its files', a.ran);
  const b = start();
  await until('the second waits, or runs', () => said(b) || b.ran());
  assert.equal(b.ran(), false);
  const pid = Number(readFileSync(join(a.probe, 'ran-unit'), 'utf8'));
  a.child.kill('SIGKILL');
  a.release(); // its files, which outlive it
  await until('the second runs', b.ran);
  await until('the killed run\'s file has ended', () => !alive(pid));
});

test("a part of CI's tests, alone on its machine, waits in no queue: it starts at its first check, with no file on record and the machine busy", async (t) => {
  if (noSockets(t)) return;
  const dir = testDir(t);
  const m = machine(t, dir);
  m.set({ cpu: 15.5, disk: 95, pressure: 60, available: 1 });
  const times = join(dir, 'ci-times.json');
  writeFileSync(times, '{}');
  const q = await quick(t, dir, ['test/e2e-pass.test.ts'], { ...m.env, CI: 'true', CALLBOARD_TEST_TIMES: times }, 'full');
  assert.equal(q.code, 0, q.out);
  assert.doesNotMatch(q.out, /waiting/);
  assert.match(logLines(dir)[0]!, / admitted .* waited=[0-2]s by=alone /);
  assert.match(q.out, /^file time: test\/e2e-pass\.test\.ts \d+ ms$/m);
});
