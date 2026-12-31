// What the leftovers check reports of a test directory a run left behind
// (leftIn in test/leftovers.ts): every path by name, a spool entry's text,
// and nothing a link points to; and the tmux servers it finds still running
// (tmuxListeners in test/tmux-server.ts), whether or not their socket files
// are there.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { leftIn, leftServers } from './leftovers.ts';
import { spawnSync } from '../src/spawn.ts';
import { tempDir } from './base.ts';
import { noSockets } from './sockets.ts';
import { serverSocket, testServer, tmuxListeners } from './tmux-server.ts';

/** Where this process's tmux keeps its sockets, as the file loads. */
const TMUX_DIR = process.env['TMUX_TMPDIR'];

/** Puts tmux's directory of sockets in dir until the test ends. */
function tmuxDir(t: TestContext, dir: string): void {
  process.env['TMUX_TMPDIR'] = dir;
  t.after(() => {
    if (TMUX_DIR === undefined) delete process.env['TMUX_TMPDIR'];
    else process.env['TMUX_TMPDIR'] = TMUX_DIR;
  });
}

/** The process ID a command that started a tmux server printed (-P -F '#{pid}'), once cleanup of just that process is registered with t. */
function serverPid(t: Pick<TestContext, 'after'>, stdout: string, said = ''): number {
  assert.match(stdout, /^[1-9]\d*\n$/, `no process ID printed: ${said.trim() || JSON.stringify(stdout)}`);
  const pid = Number(stdout);
  t.after(() => process.kill(pid, 'SIGKILL'));
  return pid;
}

test('a command that printed no process ID registers no kill, which would reach the whole process group of the test', () => {
  for (const out of ['', '\n', '0\n', '-12\n', 'no server\n']) {
    let registered = 0;
    assert.throws(() => serverPid({ after: () => void registered++ }, out), /no process ID/);
    assert.equal(registered, 0, JSON.stringify(out));
  }
});

test('a left directory is listed by name, with the text of its spool entries, cut at 2 KiB', (t) => {
  const dir = join(tempDir(t), 'cb-e2e-x');
  mkdirSync(join(dir, 'home', 'spool'), { recursive: true });
  writeFileSync(join(dir, 'home', 'spool', '001-hook-a.json'), '{"kind":"hook","event":"Stop","launch":"3"}');
  writeFileSync(join(dir, 'home', 'spool', '002-hook-b.json'), `{"pad":"${'x'.repeat(3000)}"}`);
  writeFileSync(join(dir, 'home', 'callboard.db'), 'not shown');
  assert.deepEqual(leftIn(dir), [
    'home',
    'home/callboard.db',
    'home/spool',
    'home/spool/001-hook-a.json "{\\"kind\\":\\"hook\\",\\"event\\":\\"Stop\\",\\"launch\\":\\"3\\"}"',
    `home/spool/002-hook-b.json ${JSON.stringify(`{"pad":"${'x'.repeat(2048 - 8)}`)}`,
  ]);
});

test('a link is listed by its name only: neither a file nor a directory it points to outside is read or listed', (t) => {
  const outside = tempDir(t);
  writeFileSync(join(outside, 'marker.json'), 'outside-marker');
  mkdirSync(join(outside, 'spool'));
  writeFileSync(join(outside, 'spool', 'inner.json'), 'inner-marker');
  const dir = join(tempDir(t), 'cb-test-demo');
  mkdirSync(join(dir, 'home', 'spool'), { recursive: true });
  symlinkSync(join(outside, 'marker.json'), join(dir, 'home', 'spool', 'link.json'));
  symlinkSync(join(outside, 'spool'), join(dir, 'dirlink'));
  const got = leftIn(dir);
  assert.deepEqual(got, ['dirlink', 'home', 'home/spool', 'home/spool/link.json']);
  assert.doesNotMatch(got.join(' '), /marker/);
});

test('a left entry that is itself a link is reported as one, and what it points to is neither listed nor read', (t) => {
  const outside = tempDir(t);
  mkdirSync(join(outside, 'home', 'spool'), { recursive: true });
  writeFileSync(join(outside, 'home', 'spool', '001-hook-a.json'), 'outside-marker');
  const root = tempDir(t);
  symlinkSync(outside, join(root, 'cb-test-link'));
  assert.deepEqual(leftIn(join(root, 'cb-test-link')), ['(a link, not followed)']);
});

test('at most 40 paths are listed', (t) => {
  const dir = join(tempDir(t), 'cb-e2e-y');
  mkdirSync(dir);
  for (let i = 0; i < 60; i++) writeFileSync(join(dir, `f${String(i).padStart(2, '0')}`), '');
  assert.equal(leftIn(dir).length, 40);
});

test('a tmux server that runs on is found by its socket path, with its process ID, once the socket file is gone, and not once it has ended', async (t) => {
  if (noSockets(t)) return;
  const dir = tempDir(t);
  const uid = process.getuid?.() ?? 0;
  const socket = join(dir, `tmux-${uid}`, 'cb-gone');
  const r = spawnSync('tmux', ['-L', 'cb-gone', 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { env: { ...process.env, TMUX_TMPDIR: dir }, encoding: 'utf8' });
  const pid = Number(r.stdout);
  assert.ok(pid > 0, r.stderr);
  const here = () => tmuxListeners((path) => path.startsWith(`${dir}/`));
  try {
    assert.deepEqual(here(), [{ path: socket, pid }]);
    rmSync(socket);
    assert.deepEqual(here(), [{ path: socket, pid }]);
  } finally {
    process.kill(pid, 'SIGKILL');
  }
  while (here().length) await new Promise((ok) => setTimeout(ok, 10));
});

test('the check fails for a server whose socket file is gone, a test home\'s or one in the run\'s root, and names each with its process ID', (t) => {
  if (noSockets(t)) return;
  const pids: number[] = [];
  t.after(() => pids.forEach((pid) => process.kill(pid, 'SIGKILL')));
  const [root, homes] = [tempDir(t), tempDir(t)];
  const uid = process.getuid?.() ?? 0;
  const start = (dir: string, name: string) => {
    const r = spawnSync('tmux', ['-L', name, 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { env: { ...process.env, TMUX_TMPDIR: dir }, encoding: 'utf8' });
    const pid = Number(r.stdout);
    assert.ok(pid > 0, r.stderr);
    pids.push(pid);
    const socket = join(dir, `tmux-${uid}`, name);
    rmSync(socket);
    return `${socket} (pid ${pid})`;
  };
  const tag = 'cb0f14-';
  const [own, home] = [start(root, 'cb-gone'), start(homes, testServer(tag))];
  writeFileSync(join(root, 'tags.txt'), `${tag}\n`);
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_TEST_TMP: root, TMUX_TMPDIR: homes };
  for (const k of ['NODE_TEST_CONTEXT', 'TMUX']) delete env[k];
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', '--test', '--test-reporter=tap', join(import.meta.dirname, 'leftovers.check.ts')], { env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /tmux servers \(tmux -L\) left by the suite/);
  for (const s of [own, home]) assert.ok(r.stdout.includes(s), `${s} in:\n${r.stdout}`);
});

test('a server just ended, which still listens at the first look, is not left: at a home\'s tag as in the run\'s root', async (t) => {
  if (noSockets(t)) return;
  const pids: number[] = [];
  const end = () => pids.splice(0).forEach((pid) => process.kill(pid, 'SIGKILL'));
  t.after(end);
  const [root, homes] = [tempDir(t), tempDir(t)];
  const tag = 'cb0f15-';
  for (const [dir, name] of [[root, 'cb-gone'], [homes, testServer(tag)]] as const) {
    tmuxDir(t, dir);
    const r = spawnSync('tmux', ['-L', name, 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { encoding: 'utf8' });
    assert.ok(Number(r.stdout) > 0, r.stderr);
    pids.push(Number(r.stdout));
    rmSync(serverSocket(name));
  }
  // They are gone before the first look returns. With no wait at all, that look has used it up, as one at many tags can: it is still not the last.
  const gone = () => {
    end();
    while (tmuxListeners((path) => path.startsWith(`${root}/`) || path.startsWith(`${homes}/`)).length) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  };
  assert.deepEqual(await leftServers(root, [tag], 0, gone), { servers: [], claims: [] });
});

test('a server at a tag\'s path in another mount namespace, as another lane\'s run has, is not this run\'s', async (t) => {
  if (noSockets(t)) return;
  const [root, homes] = [tempDir(t), tempDir(t)];
  const tag = 'cb0f16-';
  tmuxDir(t, homes);
  // The directory of sockets is this one's own, as each lane's /tmp is; the kernel's list names the socket alike.
  const r = spawnSync('bwrap', ['--dev-bind', '/', '/', '--tmpfs', homes, 'tmux', '-L', testServer(tag), 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { encoding: 'utf8' });
  if (r.status !== 0) return t.skip(`no mount namespace here: ${String(r.stderr ?? r.error?.message).trim()}`);
  const pid = serverPid(t, r.stdout, r.stderr);
  assert.deepEqual(tmuxListeners((path) => path === serverSocket(testServer(tag))).map((l) => l.pid), [pid], 'it listens at the path');
  assert.deepEqual(await leftServers(root, [tag], 0), { servers: [], claims: [] });
});

test('a server at a tag\'s path whose process this run cannot see is not its own; one in the run\'s root is', (t) => {
  if (noSockets(t)) return;
  const [root, homes] = [tempDir(t), tempDir(t)];
  const tag = 'cb0f17-';
  for (const [dir, name] of [[root, 'cb-gone'], [homes, testServer(tag)]] as const) {
    tmuxDir(t, dir);
    const r = spawnSync('tmux', ['-L', name, 'new-session', '-d', '-P', '-F', '#{pid}', 'cat'], { encoding: 'utf8' });
    serverPid(t, r.stdout, r.stderr);
    rmSync(serverSocket(name));
  }
  // The look, from a process namespace of its own, as a lane's is: the servers run outside it.
  const script = `const { leftServers } = await import(${JSON.stringify(join(import.meta.dirname, 'leftovers.ts'))});
process.stdout.write(JSON.stringify(await leftServers(${JSON.stringify(root)}, [${JSON.stringify(tag)}], 0)));`;
  const inside = (...argv: string[]) => spawnSync('bwrap', ['--dev-bind', '/', '/', '--unshare-pid', '--proc', '/proc', ...argv], { encoding: 'utf8' });
  const probe = inside('true');
  if (probe.status !== 0) return t.skip(`no process namespace here: ${String(probe.stderr ?? probe.error?.message).trim()}`);
  const r = inside(process.execPath, '--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { servers: [`${join(root, `tmux-${process.getuid?.() ?? 0}`, 'cb-gone')} (pid unknown)`], claims: [] });
});
