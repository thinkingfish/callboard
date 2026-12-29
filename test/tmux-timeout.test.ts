// A tmux server that does not answer, and a client with no UTF-8 locale. A
// real tmux server of each test's own, stopped with SIGSTOP: what the
// adapter then says, how long it takes, and what the server does with the
// commands it had been sent once it goes on. No answer is never an answer:
// not that a session is gone, nor that a prompt was refused.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { spawnSync } from '../src/spawn.ts';
import { TmuxAdapter, TmuxTimeout } from '../src/adapters/tmux.ts';
import { useClockSource } from '../src/clock.ts';
import { sleep, tempDir, waitFor } from './helpers.ts';
import { noSockets } from './sockets.ts';
import { killServer } from './tmux-server.ts';

const LIMIT_MS = 400;
/** A stopped server goes on by itself after this, so an adapter that waits for it fails a test and never hangs it. */
const BACKSTOP_S = 4;

interface Stuck {
  a: TmuxAdapter;
  ref: string;
  dir: string;
  /** Moves Callboard's clock, past the adapter's pause after a timeout. */
  advance: (ms: number) => void;
  stop: () => void;
  go: () => void;
  screen: (ref: string) => string;
  names: () => string[];
}

let n = 0;

/** An adapter on a server of the test's own, with one session that echoes what is typed into it. */
function server(t: TestContext): Stuck {
  const name = `cb-test-stuck-${process.pid}-${++n}`;
  const dir = tempDir(t);
  // Callboard's clock, moved only by the test.
  let at = Date.now();
  useClockSource({ nowMs: () => at, sleep: (ms) => void (at += ms) });
  t.after(() => useClockSource(null));
  const advance = (ms: number) => void (at += ms);
  const tm = (...args: string[]) => spawnSync('tmux', ['-u', '-L', name, ...args], { encoding: 'utf8' }).stdout;
  const a = new TmuxAdapter(name, LIMIT_MS);
  const ref = `cbunit-${process.pid}-author-L1`;
  a.launch(ref, 1, { argv: ['cat'], env: {}, unset: [], cwd: dir, pace: { settleMs: 20, pasteMs: 20 } });
  const pid = Number(tm('display-message', '-p', '#{pid}'));
  assert.ok(pid > 0);
  const go = () => {
    try {
      process.kill(pid, 'SIGCONT');
    } catch { /* it has exited */ }
  };
  let backstop: ReturnType<typeof spawn> | null = null;
  t.after(() => {
    backstop?.kill();
    go();
    killServer(name);
  });
  return {
    a, ref, dir, advance, go,
    stop: () => {
      process.kill(pid, 'SIGSTOP');
      backstop?.kill();
      backstop = spawn('sh', ['-c', `sleep ${BACKSTOP_S}; kill -CONT ${pid}`], { stdio: 'ignore' });
    },
    screen: (r) => tm('capture-pane', '-p', '-t', `=${r}:`),
    names: () => tm('list-sessions', '-F', '#{session_name}').split('\n').filter(Boolean),
  };
}

for (const what of ['inspect', 'status', 'settledIdle', 'sessions', 'kill'] as const) {
  test(`${what} on a tmux that does not answer throws TmuxTimeout within the limit`, (t) => {
    if (noSockets(t)) return;
    const s = server(t);
    s.stop();
    const t0 = performance.now();
    assert.throws(() => (what === 'sessions' ? s.a.sessions() : s.a[what](s.ref)), TmuxTimeout);
    assert.ok(performance.now() - t0 < BACKSTOP_S * 1000 - 500, 'it did not wait for the server to go on');
  });
}

test('a session on a tmux that does not answer is not absent', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.stop();
  assert.equal(s.a.absent(s.ref), false);
  assert.equal(s.a.absent('cbunit-no-such-L9'), false, 'nor is one that never was: tmux has not said');
});

test("the console's inspectAsync rejects when tmux does not answer, and does not take the session for gone", async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.stop();
  await assert.rejects(s.a.inspectAsync(s.ref, LIMIT_MS), TmuxTimeout);
});

test('after a timeout the adapter fails at once for a while, then asks again', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.stop();
  assert.throws(() => s.a.inspect(s.ref), TmuxTimeout);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) assert.throws(() => s.a.inspect(s.ref), TmuxTimeout);
  assert.ok(performance.now() - t0 < LIMIT_MS, 'twenty more calls took less than one timeout');
  s.go();
  assert.throws(() => s.a.inspect(s.ref), TmuxTimeout, 'still within the pause');
  s.advance(11_000);
  assert.equal(s.a.inspect(s.ref)?.launchId, 1);
});

test('a prompt that could not be loaded was not typed; one whose paste went unanswered may have been, and arrives once', async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.stop();
  const first = s.a.deliver(s.ref, 'never typed');
  assert.equal(first.accepted, false);
  assert.ok(!first.unsure, 'nothing was pasted, so there is nothing to be unsure of');
  s.go();
  s.advance(11_000);
  // The server stops between the load and the paste.
  const real = s.a as unknown as { tmux: (args: string[], input?: string) => string };
  const tmux = real.tmux.bind(s.a);
  real.tmux = (args, input) => {
    if (args[0] === 'paste-buffer') s.stop();
    return tmux(args, input);
  };
  const second = s.a.deliver(s.ref, 'pasted late');
  assert.equal(second.accepted, false);
  assert.equal(second.unsure, true);
  s.go();
  await waitFor('the server to run the paste it had been sent', () => s.screen(s.ref).includes('pasted late'));
  assert.ok(!s.screen(s.ref).includes('never typed'));
});

test('an Enter that went unanswered leaves the prompt unsure too', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  const real = s.a as unknown as { tmux: (args: string[], input?: string) => string };
  const tmux = real.tmux.bind(s.a);
  real.tmux = (args, input) => {
    if (args[0] === 'send-keys') s.stop();
    return tmux(args, input);
  };
  const r = s.a.deliver(s.ref, 'hello');
  assert.deepEqual([r.accepted, r.unsure], [false, true]);
});

test('a launch that went unanswered leaves its session to come up: the next look finds it, once', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  const ref = `cbunit-${process.pid}-reviewer-L2`;
  s.stop();
  assert.throws(() => s.a.launch(ref, 2, { argv: ['cat'], env: {}, unset: [], cwd: s.dir }), TmuxTimeout);
  s.go();
  s.advance(11_000);
  assert.equal(s.a.inspect(ref)?.launchId, 2, 'the session it asked for, with its launch');
  sleep(200);
  assert.deepEqual(s.names().filter((x) => x === ref), [ref], 'and nothing killed it meanwhile');
});

test("without a UTF-8 locale the adapter still reads a session's tag, launch, and path", (t) => {
  if (noSockets(t)) return;
  // tmux takes a client inside tmux for UTF-8 whatever its locale says, so $TMUX goes too.
  const keys = ['LANG', 'LC_ALL', 'LC_CTYPE', 'TMUX'];
  const saved = keys.map((k) => [k, process.env[k]] as const);
  t.after(() => {
    for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  });
  for (const k of keys) delete process.env[k];
  const s = server(t);
  const info = s.a.inspect(s.ref);
  assert.match(info?.tag ?? '', /^\d+$/);
  assert.equal(info?.launchId, 1);
  assert.deepEqual(info?.pace, { settleMs: 20, pasteMs: 20 });
  assert.equal(s.a.status(s.ref)?.launchId, 1);
  assert.equal(s.a.sessions().get(s.ref)?.path, s.dir);
});
