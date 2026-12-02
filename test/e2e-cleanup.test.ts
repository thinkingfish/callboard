// Test cleanup never ends a real Callboard session, even when a test home's
// tag equals a real home's (test/tmux-server.ts). This file runs with a
// scratch default tmux server: TMUX is unset and TMUX_TMPDIR is a directory
// of its own, so `tmux` without -L, which the code under test uses for the
// default server, reaches the scratch server and never the developer's.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const scratch = mkdtempSync(join(process.env['CALLBOARD_TEST_TMP'] || '/tmp', 'cb-test-tmux-'));
delete process.env['TMUX'];
process.env['TMUX_TMPDIR'] = scratch;
const socketDir = join(scratch, `tmux-${process.getuid?.() ?? 0}`);
mkdirSync(socketDir, { mode: 0o700 });
/** The scratch default server's socket, named explicitly wherever this file starts or ends a session itself. */
const socket = join(socketDir, 'default');
// A real home, as the developer's CALLBOARD_HOME would name it; read when test/tmux-server.ts loads.
const realHome = join(scratch, 'real-home');
process.env['CALLBOARD_HOME'] = realHome;

const { defaultSessions, ownSharedSessions, realHomeTags, serverRunning, sweepRun, tagOf, takenTags, testServer } = await import('./tmux-server.ts');
const { freeHomeDir, setup, tempDir } = await import('./helpers.ts');
const { homeTagOf } = await import('../src/gate.ts');
const { defaultHome } = await import('../src/paths.ts');

/** Starts a session on the scratch default server, working in cwd. */
function startDefault(name: string, cwd: string): void {
  execFileSync('tmux', ['-S', socket, 'new-session', '-d', '-s', name, '-c', cwd, 'sleep', '300']);
}

const onDefault = () => defaultSessions().map((s) => s.name).sort();

before(() => {
  // Not the developer's server: nothing runs on the scratch one yet.
  assert.deepEqual(defaultSessions(), [], 'the scratch default server starts empty');
});

after(() => {
  spawnSync('tmux', ['-S', socket, 'kill-server'], { stdio: 'ignore' });
  rmSync(scratch, { recursive: true, force: true });
});

/** Sets CALLBOARD_TEST_SHARED_TMUX=1 for this test only. */
function shareDefault(t: { after: (fn: () => void) => void }): void {
  process.env['CALLBOARD_TEST_SHARED_TMUX'] = '1';
  t.after(() => delete process.env['CALLBOARD_TEST_SHARED_TMUX']);
}

test('the tests name a home\'s sessions with the tag Callboard gives it', () => {
  for (const h of [realHome, '/tmp/cb-e2e-x/home', defaultHome()]) assert.equal(tagOf(h), homeTagOf(h));
});

test('a new test home takes no tag of a real home or of a session on the default server', (t) => {
  const real = tagOf(realHome);
  const elsewhere = tempDir(t);
  startDefault('cbabcd-demo-1-author-L1', elsewhere);
  t.after(() => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', '=cbabcd-demo-1-author-L1']));
  const taken = takenTags();
  for (const tag of [real, tagOf(defaultHome()), 'cbabcd-']) assert.ok(taken.has(tag), `${tag} is taken`);

  // A directory whose home would take a taken tag is removed, and another made.
  const first = tempDir(t);
  const second = tempDir(t);
  const made = [first, second];
  const got = freeHomeDir(new Set([tagOf(join(first, 'home'))]), () => made.shift()!);
  assert.equal(got.dir, second);
  assert.equal(got.tag, tagOf(join(second, 'home')));
  assert.ok(!existsSync(first), 'the colliding directory is gone');
});

test('a test\'s cleanup ends its own server and leaves a real session with its tag alone', (t) => {
  const e = setup(t);
  assert.ok(e.server, 'the test has a server of its own');
  e.tmux('new-session', '-d', '-s', `${e.tag}demo-1-author-L1`, '-c', e.repo, 'sleep', '300');
  // A real home's session with the same tag, as on 2026-12-02.
  const real = `${e.tag}demo-1-author-L1`;
  startDefault(real, tempDir(t));
  t.after(() => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', `=${real}`]));
  e.cleanup();
  assert.ok(!serverRunning(e.server), 'the test\'s server is gone');
  assert.deepEqual(onDefault(), [real], 'the real session survives');
});

test('a run\'s sweep ends its homes\' servers and never touches the default server unless a home shared it', (t) => {
  const root = join(tempDir(t), 'cb-run-x');
  mkdirSync(root);
  const tag = 'cb0f0f-';
  writeFileSync(join(root, 'tags.txt'), `${tag}\n`);
  execFileSync('tmux', ['-L', testServer(tag), 'new-session', '-d', '-s', `${tag}demo-1-author-L1`, 'sleep', '300']);
  const real = `${tag}demo-1-author-L1`;
  startDefault(real, tempDir(t));
  t.after(() => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', `=${real}`]));
  sweepRun(root);
  assert.ok(!serverRunning(testServer(tag)), 'the home\'s server is gone');
  assert.deepEqual(onDefault(), [real], 'the real session survives');
  assert.ok(!existsSync(root), 'the root is gone');
});

test('on a shared default server, a test\'s cleanup ends the sessions its home launched or that work in its directory, and no other', (t) => {
  shareDefault(t);
  const e = setup(t);
  assert.equal(e.server, '');
  // The test home's database names one session it launched, which works elsewhere.
  mkdirSync(e.home, { recursive: true });
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.exec('CREATE TABLE launches (adapter_ref TEXT)');
  db.prepare('INSERT INTO launches VALUES (?)').run(`${e.tag}x-2-author-L2`);
  db.close();
  const elsewhere = tempDir(t);
  const own = `${e.tag}x-1-author-L1`;
  const launched = `${e.tag}x-2-author-L2`;
  const real = `${e.tag}demo-1-author-L1`;
  startDefault(own, e.repo);
  startDefault(launched, elsewhere);
  startDefault(real, elsewhere);
  t.after(() => [own, launched, real].forEach((n) => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', `=${n}`])));
  assert.deepEqual(ownSharedSessions(e.tag, e.dir, e.home).sort(), [launched, own].sort());
  e.cleanup();
  assert.deepEqual(onDefault(), [real], 'only the real session is left');
});

test('a run\'s sweep ends a shared home\'s own sessions, and none of a real home\'s tag', (t) => {
  const root = join(tempDir(t), 'cb-run-y');
  mkdirSync(root);
  const dir = tempDir(t);
  const tag = 'cb1e1e-';
  const real = [...realHomeTags()][0]!;
  // A run killed outright: its shared homes' directories are still there.
  writeFileSync(join(root, 'tags.txt'), `${tag}\n${real}\n`);
  writeFileSync(join(root, 'shared.txt'), `${tag}\t${dir}\n${real}\t${dir}\n`);
  const elsewhere = tempDir(t);
  const names = { own: `${tag}x-1-author-L1`, other: `${tag}demo-1-author-L1`, realOwnLooking: `${real}x-1-author-L1` };
  startDefault(names.own, dir);
  startDefault(names.other, elsewhere);
  startDefault(names.realOwnLooking, dir);
  t.after(() => Object.values(names).forEach((n) => spawnSync('tmux', ['-S', socket, 'kill-session', '-t', `=${n}`])));
  sweepRun(root);
  assert.deepEqual(onDefault(), [names.other, names.realOwnLooking].sort(), 'the shared home\'s own session went; the others stayed');
});
