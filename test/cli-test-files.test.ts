// The files test runs keep in memory, as callboard resources counts them and
// callboard cleanup tests removes them (src/gate.ts). CALLBOARD_SHM stands in
// for /dev/shm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lutimesSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clockNow, setup, tempDir } from './helpers.ts';
import { noSockets } from './sockets.ts';

test('test files a killed run left in memory are counted and removed, and nothing else in /dev/shm is listed or removed', (t) => {
  if (noSockets(t)) return; // the sweep and the cleanup list tmux's sessions
  const e = setup(t);
  const shm = join(e.dir, 'shm');
  mkdirSync(join(shm, 'cb-run-left', 'cb-e2e-x', 'home'), { recursive: true });
  writeFileSync(join(shm, 'cb-run-left', 'cb-e2e-x', 'big'), Buffer.alloc(2 * 1024 * 1024, 1));
  mkdirSync(join(shm, 'a-database'));
  writeFileSync(join(shm, 'a-database', 'segment'), Buffer.alloc(3 * 1024 * 1024, 1));
  // Named as a test directory, but another program's shared memory object, and a link out of there.
  const object = join(shm, 'cb-test-unrelated');
  const link = join(shm, 'cb-run-link');
  const outside = join(e.dir, 'outside');
  writeFileSync(object, Buffer.alloc(4 * 1024 * 1024, 1));
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept'), 'x');
  symlinkSync(outside, link);
  e.env['CALLBOARD_SHM'] = shm;
  e.cb('pref', 'set', 'resources.cleanup-size', '1MiB');
  e.cb('tick');
  assert.match(e.cb('resources'), new RegExp(`test temp space 2 MiB in 1 directory under [^\\n]*, ${shm} \\(2 MiB of it in memory; as of `));
  const att = e.cb('attention');
  assert.match(att, /1 test temp directory \(cb-e2e-\*, cb-test-\*, cb-run-\*\) left by test runs, 2 MiB of it in memory \(2 MiB in all\)\.\n {3}→ callboard cleanup tests/);
  assert.doesNotMatch(att, /a-database/);
  assert.match(e.cbRaw({}, 'cleanup', 'temp', join(shm, 'a-database')).out, /is not inside a temp directory/);
  assert.match(e.cb('cleanup', 'tests'), /removed 0 test directories .*kept 1 touched in the last hour/);
  const old = new Date(clockNow(e) - 3 * 3600_000);
  for (const d of ['cb-run-left/cb-e2e-x/home', 'cb-run-left/cb-e2e-x', 'cb-run-left']) utimesSync(join(shm, d), old, old);
  for (const p of [object, outside]) utimesSync(p, old, old);
  lutimesSync(link, old, old);
  assert.match(e.cb('cleanup', 'tests'), /removed 1 test directory \(2 MiB\)/);
  assert.ok(existsSync(object) && existsSync(join(link, 'kept')), 'neither is a test directory');
  assert.equal(existsSync(join(shm, 'cb-run-left')), false);
  assert.ok(existsSync(join(shm, 'a-database', 'segment')));
});

test('Callboard under test never sees the /dev/shm its test file was started with, whatever names its temp root', (t) => {
  if (noSockets(t)) return;
  // As a file run on its own with CALLBOARD_TEST_TMP set, beside other runs' files.
  const shm = join(tempDir(t), 'shm');
  const other = join(shm, 'cb-run-other');
  mkdirSync(other, { recursive: true });
  const was = process.env['CALLBOARD_SHM'];
  process.env['CALLBOARD_SHM'] = shm;
  let e;
  try {
    e = setup(t);
  } finally {
    if (was === undefined) delete process.env['CALLBOARD_SHM'];
    else process.env['CALLBOARD_SHM'] = was;
  }
  const old = new Date(clockNow(e) - 3 * 3600_000);
  utimesSync(other, old, old);
  assert.match(e.cb('cleanup', 'tests'), /removed 0 test directories/);
  assert.ok(existsSync(other));
});
