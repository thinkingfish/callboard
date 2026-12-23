// Test cleanup never ends a real Callboard session, even when a test home's
// tag equals a real home's (test/tmux-server.ts). This file runs with a
// scratch default tmux server: TMUX is unset and TMUX_TMPDIR is a directory
// of its own, so `tmux` without -L, which the code under test uses for the
// default server, reaches the scratch server and never the developer's. It
// also keeps a run registry of its own (CALLBOARD_TEST_TMP), so the homes it
// makes are never recorded in, or swept by, the run that runs it.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from '../src/spawn.ts';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const outer = process.env['CALLBOARD_TEST_TMP'];
const scratch = mkdtempSync(join(outer || '/tmp', 'cb-test-tmux-'));
/**
 * Ends the scratch server and removes the scratch directory: after the
 * file's tests, when its process exits, or when loading the file fails,
 * which ends the process with no exit event or hook (see fileTempDir in
 * test/helpers.ts).
 */
const dropScratch = () => {
  spawnSync('tmux', ['-S', join(scratch, `tmux-${process.getuid?.() ?? 0}`, 'default'), 'kill-server'], { stdio: 'ignore' });
  rmSync(scratch, { recursive: true, force: true });
};
process.once('exit', dropScratch);
let loading = true;
process.once('uncaughtExceptionMonitor', () => {
  if (loading) dropScratch();
});
beforeEach(() => {
  loading = false;
});
delete process.env['TMUX'];
process.env['TMUX_TMPDIR'] = scratch;
process.env['CALLBOARD_TEST_TMP'] = scratch;
const socketDir = join(scratch, `tmux-${process.getuid?.() ?? 0}`);
mkdirSync(socketDir, { mode: 0o700 });
/** The scratch default server's socket, named explicitly wherever this file starts or ends a session itself. */
const socket = join(socketDir, 'default');
// A real home, as the developer's CALLBOARD_HOME would name it; read when test/tmux-server.ts loads.
const realHome = join(scratch, 'real-home');
process.env['CALLBOARD_HOME'] = realHome;

const { claimHolder, claimTag, defaultSessions, defaultSocket, killSessions, ownSharedSessions, realHomeTags, releaseTag, serverRunning, sessionsOn, sweepRun, tagOf, takenTags, testServer } = await import('./tmux-server.ts');
const { busyFactor, freeHomeDir, setup, sleep, tempDir } = await import('./helpers.ts');
const { homeTagOf } = await import('../src/gate.ts');
const { defaultHome } = await import('../src/paths.ts');

/** Starts a session on the scratch default server, working in cwd; the test's end kills it if it is still there. */
function startDefault(t: { after: (fn: () => void) => void }, name: string, cwd: string): string {
  const id = execFileSync('tmux', ['-S', socket, 'new-session', '-d', '-P', '-F', '#{session_id}', '-s', name, '-c', cwd, 'sleep', '300'], { encoding: 'utf8' }).trim();
  t.after(() => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', id], { stdio: 'ignore' }));
  return id;
}

/**
 * Waits for a process to exit; throws if it is still there after 10 s,
 * stretched on a busy machine. One that has exited counts though nothing
 * has reaped it yet (a zombie, state Z): a daemon that exits under a
 * subreaper that does not reap it, as some container inits do, stays one.
 */
function waitGone(pid: number): void {
  const end = Date.now() + 10_000 * busyFactor();
  for (;;) {
    let stat: string;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    } catch {
      return;
    }
    // The state follows the command, which is in parentheses and may hold any character.
    if (stat.slice(stat.lastIndexOf(')') + 2).startsWith('Z')) return;
    if (Date.now() > end) throw new Error(`process ${pid} still runs`);
    sleep(5);
  }
}

const onDefault = () => defaultSessions().map((s) => s.name).sort();

/** Runs this test with its homes' sessions on the default server (shared) or on servers of their own. */
function mode(t: { after: (fn: () => void) => void }, shared: boolean): void {
  const was = process.env['CALLBOARD_TEST_SHARED_TMUX'];
  if (shared) process.env['CALLBOARD_TEST_SHARED_TMUX'] = '1';
  else delete process.env['CALLBOARD_TEST_SHARED_TMUX'];
  t.after(() => {
    if (was === undefined) delete process.env['CALLBOARD_TEST_SHARED_TMUX'];
    else process.env['CALLBOARD_TEST_SHARED_TMUX'] = was;
  });
}

/** Tags for made-up homes, which no real home has. */
function madeUpTags(count: number): string[] {
  const real = realHomeTags();
  const tags: string[] = [];
  for (let n = 0x0f0f; tags.length < count; n++) {
    const tag = `cb${n.toString(16).padStart(4, '0')}-`;
    if (!real.has(tag)) tags.push(tag);
  }
  return tags;
}

/** A tag for a made-up home, which no real home has. */
function madeUpTag(): string {
  return madeUpTags(1)[0]!;
}

before(() => {
  // Not the developer's server: nothing runs on the scratch one yet.
  assert.equal(defaultSocket(), socket);
  assert.deepEqual(defaultSessions(), [], 'the scratch default server starts empty');
});

after(dropScratch);

test('the tests name a home\'s sessions with the tag Callboard gives it', () => {
  for (const h of [realHome, '/tmp/cb-e2e-x/home', defaultHome()]) assert.equal(tagOf(h), homeTagOf(h));
});

test('a new test home takes no tag of a real home or of a session on the default server', (t) => {
  startDefault(t, 'cbabcd-demo-1-author-L1', tempDir(t));
  const taken = takenTags();
  for (const tag of [tagOf(realHome), tagOf(defaultHome()), 'cbabcd-']) assert.ok(taken.has(tag), `${tag} is taken`);

  // A directory whose home would take a taken tag is removed, and another made.
  const first = tempDir(t);
  let second = tempDir(t);
  while (tagOf(join(second, 'home')) === tagOf(join(first, 'home'))) second = tempDir(t);
  const made = [first, second];
  const got = freeHomeDir(new Set([tagOf(join(first, 'home'))]), () => made.shift()!);
  t.after(() => releaseTag(got.tag, got.dir));
  assert.equal(got.dir, second);
  assert.equal(claimHolder(got.tag), second, 'the tag is claimed for the directory');
  assert.equal(got.tag, tagOf(join(second, 'home')));
  assert.ok(!existsSync(first), 'the colliding directory is gone');
});

test('a test\'s cleanup ends its own server and leaves a real session with its tag alone', (t) => {
  mode(t, false);
  const e = setup(t);
  assert.ok(e.server, 'the test has a server of its own');
  const name = `${e.tag}demo-1-author-L1`;
  e.tmux('new-session', '-d', '-s', name, '-c', e.repo, 'sleep', '300');
  // A real home's session with the same tag and name, as on 2026-12-02.
  startDefault(t, name, tempDir(t));
  e.cleanup();
  assert.ok(!serverRunning(e.server), 'the test\'s server is gone');
  assert.deepEqual(onDefault(), [name], 'the real session survives');
});

test('a run\'s sweep ends its homes\' servers and never touches the default server unless a home shared it', (t) => {
  const root = join(tempDir(t), 'cb-run-x');
  mkdirSync(root);
  const tag = madeUpTag();
  const name = `${tag}demo-1-author-L1`;
  writeFileSync(join(root, 'tags.txt'), `${tag}\n`);
  execFileSync('tmux', ['-L', testServer(tag), 'new-session', '-d', '-s', name, '-c', root, 'sleep', '300']);
  // Same tag and name, and even working inside the run's root: still not the run's to end.
  startDefault(t, name, root);
  sweepRun(root);
  assert.ok(!serverRunning(testServer(tag)), 'the home\'s server is gone');
  assert.deepEqual(onDefault(), [name], 'the default server\'s session survives');
  assert.ok(!existsSync(root), 'the root is gone');
});

test('a run\'s sweep leaves a server whose tag another run\'s home has claimed since, and lets go of its own homes\' claims', (t) => {
  const root = join(tempDir(t), 'cb-run-x');
  const other = tempDir(t);
  mkdirSync(join(root, 'cb-e2e-a'), { recursive: true });
  const [reused = '', kept = ''] = madeUpTags(2);
  writeFileSync(join(root, 'tags.txt'), `${reused}\n${kept}\n`);
  // One tag a home of the run let go of, which a home of another run has claimed since and runs its server for ...
  assert.ok(claimTag(reused, other));
  t.after(() => releaseTag(reused, other));
  execFileSync('tmux', ['-L', testServer(reused), 'new-session', '-d', '-s', `${reused}demo-1-author-L1`, '-c', other, 'sleep', '300']);
  t.after(() => spawnSync('tmux', ['-L', testServer(reused), 'kill-server'], { stdio: 'ignore' }));
  // ... and one a home of the run still claims, whose server outlived it (a run killed outright).
  assert.ok(claimTag(kept, join(root, 'cb-e2e-a')));
  execFileSync('tmux', ['-L', testServer(kept), 'new-session', '-d', '-s', `${kept}demo-1-author-L1`, '-c', root, 'sleep', '300']);
  sweepRun(root);
  assert.ok(serverRunning(testServer(reused)), 'the other run\'s server runs on');
  assert.equal(claimHolder(reused), other, 'and its claim stands');
  assert.ok(!serverRunning(testServer(kept)), 'the run\'s own server is gone');
  assert.equal(claimHolder(kept), null, 'and its claim with it');
});

test('on a shared default server, a test\'s cleanup ends its sessions in its directory and not a real one that took a launch\'s name', (t) => {
  mode(t, true);
  const e = setup(t);
  assert.equal(e.server, '');
  const own = `${e.tag}x-1-author-L1`;
  const ended = `${e.tag}x-2-author-L2`;
  const real = `${e.tag}demo-1-author-L1`;
  // The test home launched `ended`, which has since exited ... Cleanup reads only the ref,
  // so a table of refs alone stands in for the one setup made.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.exec('DROP TABLE launches; CREATE TABLE launches (adapter_ref TEXT)');
  db.prepare('INSERT INTO launches VALUES (?)').run(ended);
  db.close();
  const elsewhere = tempDir(t);
  startDefault(t, own, e.repo);
  startDefault(t, real, elsewhere);
  const gone = startDefault(t, ended, e.repo);
  execFileSync('tmux', ['-S', socket, 'kill-session', '-t', gone]);
  // ... and a real home with the same tag started a session of that name elsewhere.
  startDefault(t, ended, elsewhere);
  e.cleanup();
  assert.deepEqual(onDefault(), [ended, real].sort(), 'only the test\'s own session went');
  // The home was recorded in this file's registry, with the scratch server's socket, and not in the run's.
  assert.ok(readFileSync(join(scratch, 'shared.txt'), 'utf8').includes(`${e.tag}\t${socket}\n`));
  if (outer) {
    const parent = existsSync(join(outer, 'shared.txt')) ? readFileSync(join(outer, 'shared.txt'), 'utf8') : '';
    assert.ok(!parent.includes(socket), 'the run that runs this file has no record of the scratch server');
  }
});

test('a run\'s sweep ends a shared home\'s sessions in the run\'s root, by the recorded socket, and none of a real home\'s tag', (t) => {
  const root = join(tempDir(t), 'cb-run-y');
  const work = join(root, 'cb-e2e-z', 'repo');
  mkdirSync(work, { recursive: true });
  const tag = madeUpTag();
  const realTag = [...realHomeTags()][0]!;
  // A run killed outright: its sessions still run.
  writeFileSync(join(root, 'tags.txt'), `${tag}\n${realTag}\n`);
  writeFileSync(join(root, 'shared.txt'), `${tag}\t${socket}\n${realTag}\t${socket}\n`);
  const names = { own: `${tag}x-1-author-L1`, elsewhere: `${tag}demo-1-author-L1`, realTag: `${realTag}x-1-author-L1` };
  startDefault(t, names.own, work);
  startDefault(t, names.elsewhere, tempDir(t));
  startDefault(t, names.realTag, work);
  sweepRun(root);
  assert.deepEqual(onDefault(), [names.elsewhere, names.realTag].sort(), 'the shared home\'s own session went; the others stayed');
});

test('a kill listed on one server never reaches a session of a server started since on the same socket', (t) => {
  // A socket of its own, so no other session keeps its server running.
  const sock = join(socketDir, 'restart');
  const on = (...a: string[]) => execFileSync('tmux', ['-S', sock, ...a], { encoding: 'utf8' }).trim();
  t.after(() => spawnSync('tmux', ['-S', sock, 'kill-server'], { stdio: 'ignore' }));
  const tag = madeUpTag();
  const dir = tempDir(t);
  const name = `${tag}x-1-author-L1`;
  on('new-session', '-d', '-s', name, '-c', dir, 'sleep', '300');
  const listed = ownSharedSessions(sock, tag, dir);
  assert.deepEqual(listed.map((s) => s.name), [name]);
  // The test's session exits, its server with it, and a real session starts a new server on the socket.
  // kill-server returns before the server has exited: a client that connects meanwhile reaches the
  // dying server, which exits under it ("server exited unexpectedly"). So the new one starts once it is gone.
  const old = Number(on('display-message', '-p', '#{pid}'));
  on('kill-server');
  waitGone(old);
  const real = on('new-session', '-d', '-P', '-F', '#{session_id}', '-s', name, '-c', tempDir(t), 'sleep', '300');
  assert.equal(real, listed[0]!.id, 'the new server gave the real session the listed id');
  killSessions(sock, listed);
  assert.deepEqual(sessionsOn(sock).map((s) => s.id), [real], 'the real session survives');
  // A listing of the live server still kills its own session.
  killSessions(sock, sessionsOn(sock));
  assert.deepEqual(sessionsOn(sock), []);
});
