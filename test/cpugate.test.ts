// The CPU gate's decisions (test/cpugate.ts), against a simulated CPU and
// clock: how many of a run's files start at once while the machine is busy
// or idle, and what the run's summary and callboard tests say of it. The
// runner's own use of it is in test/runner.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { type CpuTimes } from '../src/resources.ts';
import { controller, gateAddress, gateLine, gateWhy, GATE_MS, mayStart, openGate } from './cpugate.ts';
import { tempDir } from './helpers.ts';
import { noSockets } from './sockets.ts';

/** A machine of 16 cores whose busy cores the test sets, and a clock the test moves; the counters advance with it. */
function simulated(busy: number) {
  const m = { busy, at: 0, ticks: { busy: 0, total: 0 } };
  const read = (): CpuTimes => ({ busy: m.ticks.busy, total: m.ticks.total, cpus: 16 });
  const pass = (ms: number) => {
    m.at += ms;
    m.ticks.total += (16 * ms) / 10;
    m.ticks.busy += (m.busy * ms) / 10;
  };
  return { m, read, clock: () => m.at, pass };
}

/** A gate on the simulated machine, measured once, with files that record when they start. */
function gated(busy: number) {
  const s = simulated(busy);
  const c = controller({ read: s.read, clock: s.clock });
  s.pass(GATE_MS);
  c.tick();
  const started: number[] = [];
  const ask = (n: number) => Array.from({ length: n }, (_, i) => c.ask(() => started.push(i)));
  const window = () => {
    s.pass(GATE_MS);
    c.tick();
  };
  return { ...s, c, started, ask, window };
}

test('on a busy CPU a run starts one file at a time, and every file still runs', () => {
  const g = gated(15);
  const ends = g.ask(8);
  assert.deepEqual(g.started, [0], 'one file runs: none of the run was running');
  g.window();
  assert.deepEqual(g.started, [0], 'the CPU is still busy');
  for (let i = 0; i < 8; i++) {
    ends[i]!();
    assert.equal(g.started.length, Math.min(8, i + 2), `file ${i} ended: the next starts, alone`);
    assert.equal(g.c.now().running, i < 7 ? 1 : 0);
    g.window();
  }
  assert.deepEqual(g.started, [0, 1, 2, 3, 4, 5, 6, 7], 'in the order they asked');
  assert.deepEqual(g.c.stats(), { held: 7, heldMs: 7 * GATE_MS, fewest: 1 });
});

test('on an idle CPU a run starts as many files as ask, up to the ceiling', () => {
  const g = gated(0.5);
  g.ask(8);
  assert.equal(g.started.length, 8, 'all eight at once: 0.5 busy plus 8 stays within 12.8');
  assert.deepEqual(g.c.stats(), { held: 0, heldMs: 0, fewest: null });
  assert.equal(gateLine(g.c.stats()), null, 'the summary says nothing of a gate that held nothing back');
});

test('files the gate just started count before the CPU shows them, and the run returns to full speed when the load drops', () => {
  const g = gated(8);
  g.ask(8);
  // 8 busy: 8 + 1 + 1 + 1 + 1 = 12 ≤ 12.8, a fifth would make 13.
  assert.equal(g.started.length, 4);
  assert.equal(g.c.now().held, 4);
  // The next window shows them, and the machine's other load is gone.
  g.m.busy = 4;
  g.window();
  assert.equal(g.started.length, 8, '4 busy (the run\'s own), plus 4 more: 8');
  assert.deepEqual(g.c.stats(), { held: 4, heldMs: GATE_MS, fewest: 4 });
  assert.equal(gateLine(g.c.stats()), 'held back 4 files for CPU, 1 s in all; ran 4 files at once at the busiest');
});

test('a file that ended within the window no longer counts against the CPU: short files turning over do not hold the next one', () => {
  const g = gated(0);
  g.ask(1);
  // Eleven short files start and end before the next measurement.
  for (let i = 0; i < 11; i++) g.c.ask(() => {})();
  let started = false;
  g.c.ask(() => (started = true));
  assert.ok(started, 'two running files projected, at 0 busy: 2 of 12.8');
  assert.deepEqual(g.c.now(), { running: 2, held: 0, cpu: 0, cores: 16 });
  assert.equal(g.c.stats().held, 0);
});

test('before its first window the gate starts one file; an unreadable CPU never holds one', () => {
  const s = simulated(0);
  const c = controller({ read: s.read, clock: s.clock });
  const started: number[] = [];
  for (let i = 0; i < 3; i++) c.ask(() => started.push(i));
  assert.deepEqual(started, [0], 'not measured yet');
  s.pass(GATE_MS);
  c.tick();
  assert.deepEqual(started, [0, 1, 2]);

  const blind = controller({ read: () => null });
  let n = 0;
  for (let i = 0; i < 3; i++) blind.ask(() => n++);
  assert.equal(n, 3);
});

test('a file that ends while held leaves the queue, and the gate says what it does while it holds files', () => {
  const seen: (string | null)[] = [];
  const s = simulated(15);
  const c = controller({ read: s.read, clock: s.clock, changed: (n) => seen.push(gateWhy(n)) });
  s.pass(GATE_MS);
  c.tick();
  const [, second, third] = [c.ask(() => {}), c.ask(() => {}), c.ask(() => {})];
  assert.deepEqual(c.now(), { running: 1, held: 2, cpu: 15, cores: 16 });
  assert.equal(seen.at(-1), 'running 1 file at once; 2 held back for CPU (CPU 15.0 of 16 cores busy)');
  second!();
  third!();
  assert.deepEqual(c.now(), { running: 1, held: 0, cpu: 15, cores: 16 });
  assert.equal(seen.at(-1), null, 'held nothing back: callboard tests says nothing');
});

test('mayStart: the ceiling is 80 % of the cores, with the files just started and this one projected', () => {
  assert.equal(mayStart(11.8, 16, 3, 0), true);
  assert.equal(mayStart(11.9, 16, 3, 0), false);
  assert.equal(mayStart(10.8, 16, 3, 1), true);
  assert.equal(mayStart(16, 16, 0, 0), true, 'with none of the run running, a file starts');
  assert.equal(mayStart(null, 16, 3, 5), true, 'an unknown CPU holds nothing');
});

test('the gate grants a file over its socket, learns that it ended when its connection closes, and says how long it held each file', async (t) => {
  if (noSockets(t)) return;
  const dir = tempDir(t);
  // A machine whose counters move with real time, at 15 of 16 cores busy.
  const start = Date.now();
  const read = (): CpuTimes => {
    const ms = Date.now() - start + 1;
    return { busy: (15 * ms) / 10, total: (16 * ms) / 10, cpus: 16 };
  };
  const gate = await openGate(dir, undefined, read);
  assert.ok(gate);
  t.after(() => gate.close());
  assert.equal(gate.args[0], '--import');
  // A path in the test's directory, or an abstract @name where that path is too long (a long CALLBOARD_TEST_TMP).
  const address = gateAddress(gate.env['CALLBOARD_TEST_GATE']!);
  const said: string[] = [];
  const open = (name: string) => {
    const c = connect(address);
    // As the preload does: the file's path first.
    c.write(`/files/${name}.test.ts\n`);
    c.on('data', () => said.push(name));
    return c;
  };
  const a = open('a');
  const b = open('b');
  const until = async (ok: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  };
  await until(() => said.length >= 1);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(said.length, 1, `one file goes on a busy CPU: ${said.join(', ')}`);
  assert.deepEqual([...gate.waiting()], [`/files/${said[0] === 'a' ? 'b' : 'a'}.test.ts`], 'it says which file it holds');
  (said[0] === 'a' ? a : b).destroy();
  await until(() => said.length >= 2);
  assert.equal(said.length, 2, 'the other goes once the first ended');
  assert.deepEqual([...gate.waiting()], []);
  (said[0] === 'a' ? b : a).destroy();
  assert.deepEqual({ ...gate.stats(), heldMs: 0 }, { held: 1, heldMs: 0, fewest: 1 });
  // The first went at once; the second waited at least the 200 ms the first ran.
  const held = gate.held();
  assert.deepEqual([...held.keys()].sort(), ['/files/a.test.ts', '/files/b.test.ts']);
  const [first, second] = [held.get(`/files/${said[0]}.test.ts`)!, held.get(`/files/${said[1]}.test.ts`)!];
  assert.ok(second >= 200 && first < second, `held ${first} ms, then ${second} ms`);
});
