// A tmux server that runs but cannot be reached: its socket file was moved
// or removed, as a cleanup of /tmp does. tmux then fails at once, with the
// words it also uses when no server runs, and a new server can take the
// path and truthfully answer that it has no such session. Neither says that
// a session has gone. A server that did exit does. Real tmux servers of
// each test's own, in a socket directory of its own.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { TmuxAdapter, TmuxTimeout, TmuxUnreachable } from '../src/adapters/tmux.ts';
import { openDb, setSetting, type DB } from '../src/db.ts';
import { ctx } from '../src/cli/common.ts';
import { all, q, run } from '../src/store.ts';
import { reconcileLaunches, refreshParticipants, type Ctx } from '../src/engine.ts';
import { recordTmux, waitOf } from '../src/gate.ts';
import { launchParticipant, startWaiting } from '../src/launch.ts';
import { resumeTask } from '../src/park.ts';
import { attention } from '../src/view.ts';
import { ownHome, tempDir, waitFor } from './helpers.ts';
import { noSockets } from './sockets.ts';

const SERVER = 'cb-lost';
const REF = 'cbunit-1-author-L1';

interface Lost {
  a: TmuxAdapter;
  dir: string;
  tag: string;
  pid: number;
  tm: (...args: string[]) => ReturnType<typeof spawnSync>;
  /** Moves the socket file away, as its removal would leave the server. */
  lose: () => void;
  /** Puts it back. */
  find: () => void;
  /** Kills the server outright, as a reboot does, and waits until it has gone. */
  die: () => Promise<void>;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** A server with one session, launch 1, that echoes what is typed. */
function server(t: TestContext): Lost {
  // Before tempDir's own: hooks run in the order they are added, and a server is reached only while its socket's directory is there.
  let end = () => {};
  t.after(() => end());
  const dir = tempDir(t);
  const was = process.env['TMUX_TMPDIR'];
  process.env['TMUX_TMPDIR'] = dir;
  const tm = (...args: string[]) => spawnSync('tmux', ['-u', '-L', SERVER, ...args], { encoding: 'utf8' });
  const a = new TmuxAdapter(SERVER);
  const pids: number[] = [];
  end = () => {
    tm('kill-server');
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    if (was === undefined) delete process.env['TMUX_TMPDIR'];
    else process.env['TMUX_TMPDIR'] = was;
  };
  const tag = a.launch(REF, 1, { argv: ['cat'], env: {}, unset: [], cwd: dir, pace: { settleMs: 20, pasteMs: 20 } });
  const pid = Number(tm('display-message', '-p', '#{pid}').stdout);
  assert.ok(pid > 0);
  pids.push(pid);
  const socket = join(dir, `tmux-${process.getuid?.() ?? 0}`, SERVER);
  assert.ok(existsSync(socket));
  return {
    a, dir, tag, pid, tm,
    lose: () => renameSync(socket, `${socket}.moved`),
    find: () => renameSync(`${socket}.moved`, socket),
    die: async () => {
      process.kill(pid, 'SIGKILL');
      await waitFor('the tmux server to exit', () => !alive(pid));
    },
  };
}

/** demo.1 with an author on that session, its launch in the given state. */
function author(t: TestContext, s: Lost, launch: string, status: string): { db: DB; c: Ctx } {
  ownHome(t, s.dir);
  const db = openDb(join(s.dir, 'callboard.db'));
  t.after(() => db.close());
  const at = new Date().toISOString();
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at, delivery) VALUES ('demo', 'Demo', 'acme', ?, 1)", at);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/x', 'main', '', ?)", s.dir, at);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'claude-author', ?, ?, 1, 's1', ?)", s.dir, status, REF, s.tag);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'demo.1.author', ?, ?, ?, ?)", launch, REF, at, at);
  return { db, c: { db, adapter: s.a, out: () => {} } };
}

/** Runs a step of a pass as the pass does: an unreachable tmux ends the step, and nothing else may. */
function step(fn: () => void): void {
  try {
    fn();
  } catch (e) {
    if (!(e instanceof TmuxTimeout)) throw e;
  }
}

for (const what of ['inspect', 'status', 'settledIdle', 'kill', 'sessions'] as const) {
  test(`${what} on a server whose socket is gone says tmux cannot be reached, not that the session has gone`, (t) => {
    if (noSockets(t)) return;
    const s = server(t);
    const before = s.a.timeouts;
    s.lose();
    assert.throws(() => (what === 'sessions' ? s.a.sessions() : s.a[what](REF)), TmuxUnreachable);
    assert.ok(s.a.timeouts > before, 'a pass can tell');
    s.find();
    assert.equal(s.a.status(REF)?.launchId, 1, 'it runs all the while, and is found as soon as the socket is back');
  });
}

test("the console's inspectAsync rejects for a server whose socket is gone, and says null once the server has exited", async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.lose();
  await assert.rejects(s.a.inspectAsync(REF), TmuxUnreachable);
  await s.die();
  assert.equal(await s.a.inspectAsync(REF), null);
});

test('a session is gone once its server answers without it, or has exited', async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  assert.equal(s.a.inspect('cbunit-1-other-L9'), null);
  assert.equal(s.a.status('cbunit-1-other-L9'), null);
  s.a.kill('cbunit-1-other-L9');
  await s.die();
  assert.equal(s.a.inspect(REF), null);
  assert.equal(s.a.status(REF), null);
  assert.equal(s.a.sessions().size, 0);
  assert.equal(s.a.absent(REF), true);
  s.a.kill(REF);
});

test('a new server at the path does not speak for the one still running there', async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.lose();
  assert.equal(s.tm('new-session', '-d', '-s', 'other', 'cat').status, 0);
  assert.throws(() => s.a.inspect(REF), TmuxUnreachable);
  assert.throws(() => s.a.status(REF), TmuxUnreachable);
  assert.throws(() => s.a.sessions(), TmuxUnreachable);
  await assert.rejects(s.a.inspectAsync(REF), TmuxUnreachable);
  assert.equal(s.a.absent(REF), false);
  await s.die();
  assert.equal(s.a.inspect(REF), null, 'the old server has exited, so the new one speaks for the path');
  assert.deepEqual([...s.a.sessions().keys()], ['other']);
});

test('a server of another mount namespace, as in a lane with its own /tmp, is at another path of the same name', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  const laned = spawnSync('bwrap', ['--dev-bind', '/', '/', '--tmpfs', s.dir, 'sh', '-c', `tmux -L ${SERVER} new-session -d -s laned cat && tmux -L ${SERVER} display-message -p '#{pid}'`], { encoding: 'utf8' });
  if (laned.status !== 0) return t.skip(`no mount namespace here: ${String(laned.stderr ?? laned.error?.message).trim()}`);
  const pid = Number(laned.stdout);
  assert.ok(pid > 0, 'a process ID, or the kill would reach the test\'s own process group');
  t.after(() => process.kill(pid, 'SIGKILL'));
  assert.equal(s.a.status('cbunit-1-other-L9'), null);
  assert.ok(s.a.sessions().has(REF));
});

test('a pass leaves a running participant and a starting launch as they are while tmux cannot be reached, and records the loss once the server has exited', async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  const running = author(t, s, 'confirmed', 'running');
  s.lose();
  step(() => refreshParticipants(running.c));
  assert.equal(q.participant(running.db, 'demo.1.author')!.status, 'running');
  for (const status of ['requested', 'started', 'unconfirmed']) {
    run(running.db, 'UPDATE launches SET status = ? WHERE id = 1', status);
    step(() => reconcileLaunches(running.c));
    assert.equal(q.latestLaunch(running.db, 'demo.1.author')!.status, status);
  }
  run(running.db, "UPDATE launches SET status = 'confirmed' WHERE id = 1");
  await s.die();
  refreshParticipants(running.c);
  assert.equal(q.participant(running.db, 'demo.1.author')!.status, 'offline');
});

test("a kill tmux refuses is counted with tmux's own words, not an earlier call's", (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  s.lose();
  assert.throws(() => s.a.sessions(), TmuxUnreachable);
  s.find();
  // A tmux that refuses this one command, and does the rest.
  const bin = join(s.dir, 'bin');
  mkdirSync(bin);
  const real = spawnSync('sh', ['-c', 'command -v tmux'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(bin, 'tmux'), `#!/bin/sh\ncase " $* " in *" kill-session "*) echo 'not now' >&2; exit 1;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env['PATH'];
  process.env['PATH'] = `${bin}:${path}`;
  const before = s.a.timeouts;
  try {
    assert.throws(() => s.a.kill(REF), TmuxUnreachable);
  } finally {
    process.env['PATH'] = path;
  }
  assert.equal(s.a.timeouts, before + 1);
  assert.match(s.a.lastSilence, /\(not now\)$/);
});

test("the event for a tmux that does not answer keeps tmux's own words", (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  const { db, c } = author(t, s, 'confirmed', 'running');
  s.lose();
  step(() => refreshParticipants(c));
  recordTmux(c, false);
  const [e] = all<{ detail: string }>(db, "SELECT detail FROM events WHERE kind = 'tmux-stuck'");
  assert.match(e!.detail, /; nothing is typed, started, or ended until it does: tmux could not be reached, .*error connecting to \S+\/cb-lost \(No such file or directory\)/);
});

test('a prompt whose Enter could not reach tmux is unsure: its text is in the input box. In a session that has gone, it was not typed', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  let meanwhile = () => {};
  const a = new (class extends TmuxAdapter {
    protected override wait(ms: number): void {
      super.wait(ms);
      meanwhile();
    }
  })(SERVER);
  meanwhile = s.lose;
  const lost = a.deliver(REF, 'hello');
  assert.deepEqual([lost.accepted, lost.unsure], [false, true], lost.detail);
  assert.equal(a.timeouts, 1, 'the pass that typed it is told');
  s.find();
  assert.match(a.inspect(REF)!.screen, /hello/);
  meanwhile = () => s.tm('kill-session', '-t', `=${REF}`);
  const gone = a.deliver(REF, 'again');
  assert.deepEqual([gone.accepted, gone.unsure], [false, undefined], gone.detail);
});

test('nothing starts while tmux cannot be reached, and what was asked for does not start beside a session that ran on', (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  // As an earlier version left it: marked offline while its session ran on.
  const { db, c } = author(t, s, 'confirmed', 'offline');
  s.lose();
  const p = q.participant(db, 'demo.1.author')!;
  assert.throws(() => resumeTask(c, q.task(db, 'demo.1')!, { force: true }), TmuxUnreachable);
  assert.deepEqual(q.latestLaunch(db, p.id)!.status, 'confirmed', 'not superseded');
  assert.equal(q.task(db, 'demo.1')!.resumed_at, null);
  // A single role's start waits, with --force too, and the pass that finds its session running drops the wait.
  assert.match(launchParticipant(db, s.a, p, { force: true }).outcome, /^waiting: no answer to go by from tmux: .*once tmux answers/);
  assert.equal(q.latestLaunch(db, p.id)!.id, 1);
  assert.ok(!existsSync(join(s.dir, `tmux-${process.getuid?.() ?? 0}`, SERVER)), 'no new server took the path');
  s.find();
  refreshParticipants(c);
  startWaiting(c);
  assert.equal(q.participant(db, p.id)!.status, 'running');
  assert.equal(q.latestLaunch(db, p.id)!.id, 1, 'no second agent');
  assert.equal(waitOf(db, p.id), undefined);
});

test('a retry right after tmux answers again, before any pass, starts no second agent beside the session that ran on', async (t) => {
  if (noSockets(t)) return;
  const s = server(t);
  // Left offline, or failed, by an earlier version while its session ran on.
  const { db } = author(t, s, 'confirmed', 'offline');
  const p = () => q.participant(db, 'demo.1.author')!;
  s.lose();
  assert.match(launchParticipant(db, s.a, p(), { force: true }).outcome, /^waiting: /);
  s.find();
  for (const [launch, status] of [['confirmed', 'offline'], ['failed', 'failed']] as const) {
    run(db, 'UPDATE launches SET status = ? WHERE id = 1', launch);
    run(db, 'UPDATE participants SET status = ?', status);
    assert.match(launchParticipant(db, s.a, p(), { force: true }).outcome, /^refused: .*session cbunit-1-author-L1 still runs/);
    assert.equal(q.latestLaunch(db, p().id)!.id, 1);
    assert.equal(q.latestLaunch(db, p().id)!.status, launch, 'the launch stays as it was recorded');
    assert.equal(waitOf(db, p().id), undefined, 'and nothing waits to start');
  }
  assert.deepEqual([...s.a.sessions().keys()], [REF]);
});

/** Runs fn in a process that looks for tmux under another directory, as a watcher started with another TMUX_TMPDIR does. */
function elsewhere<T>(dir: string, fn: () => T): T {
  const was = process.env['TMUX_TMPDIR'];
  const other = join(dir, 'elsewhere');
  mkdirSync(other, { recursive: true });
  process.env['TMUX_TMPDIR'] = other;
  try {
    return fn();
  } finally {
    if (was === undefined) delete process.env['TMUX_TMPDIR'];
    else process.env['TMUX_TMPDIR'] = was;
  }
}

for (const answers of [false, true]) {
  test(`a watcher that looks for tmux at another path${answers ? ', where another server answers,' : ''} takes no session for ended while its own server runs (I385)`, async (t) => {
    if (noSockets(t)) return;
    const s = server(t);
    const { db } = author(t, s, 'confirmed', 'running');
    setSetting(db, 'tmux_server', SERVER);
    const c = ctx(db);
    const status = () => q.participant(db, 'demo.1.author')!.status;
    refreshParticipants(c);
    assert.equal(status(), 'running');
    if (answers) {
      assert.equal(elsewhere(s.dir, () => s.tm('new-session', '-d', '-s', 'other', 'cat')).status, 0);
      const pid = Number(elsewhere(s.dir, () => s.tm('display-message', '-p', '#{pid}')).stdout);
      assert.ok(pid > 0);
      t.after(() => process.kill(pid, 'SIGKILL'));
    }
    const before = c.adapter.timeouts;
    elsewhere(s.dir, () => step(() => refreshParticipants(c)));
    assert.equal(status(), 'running');
    assert.ok(c.adapter.timeouts > before, 'a pass can tell');
    // Nor does a pass, or a start of any role, which would start a server there, go on.
    elsewhere(s.dir, () => assert.throws(() => c.adapter.sessions(), TmuxUnreachable));
    for (const launch of ['started', 'unconfirmed']) {
      run(db, 'UPDATE launches SET status = ? WHERE id = 1', launch);
      elsewhere(s.dir, () => step(() => reconcileLaunches(c)));
      assert.equal(q.latestLaunch(db, 'demo.1.author')!.status, launch);
    }
    run(db, "UPDATE launches SET status = 'confirmed' WHERE id = 1");
    await elsewhere(s.dir, () => assert.rejects(c.adapter.inspectAsync(REF), TmuxUnreachable));
    // It says where the sessions are, and how to look there.
    elsewhere(s.dir, () => recordTmux(c, false));
    const item = attention(c).find((i) => i.kind === 'tmux')!;
    assert.match(item.text, new RegExp(`run on the tmux server at ${s.dir}/tmux-\\d+/${SERVER}, and the watcher looks for them at another place`));
    assert.match(item.action, new RegExp(`start it again with TMUX_TMPDIR=${s.dir}`));
    refreshParticipants(c);
    assert.equal(status(), 'running');
    // Once their server has exited, they have ended wherever Callboard looks.
    await s.die();
    elsewhere(s.dir, () => refreshParticipants(c));
    assert.equal(status(), 'offline');
  });
}
