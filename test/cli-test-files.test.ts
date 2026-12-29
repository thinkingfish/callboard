// The files test runs keep in memory, as callboard resources counts them and
// callboard cleanup tests removes them (src/gate.ts). CALLBOARD_SHM stands in
// for /dev/shm.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { clockNow, setup } from './helpers.ts';

test('test files a killed run left in memory are counted and removed, and nothing else in /dev/shm is listed or removed', (t) => {
  const e = setup(t);
  const shm = join(e.dir, 'shm');
  mkdirSync(join(shm, 'cb-run-left', 'cb-e2e-x', 'home'), { recursive: true });
  writeFileSync(join(shm, 'cb-run-left', 'cb-e2e-x', 'big'), Buffer.alloc(2 * 1024 * 1024, 1));
  mkdirSync(join(shm, 'a-database'));
  writeFileSync(join(shm, 'a-database', 'segment'), Buffer.alloc(3 * 1024 * 1024, 1));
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
  assert.match(e.cb('cleanup', 'tests'), /removed 1 test directory \(2 MiB\)/);
  assert.equal(existsSync(join(shm, 'cb-run-left')), false);
  assert.ok(existsSync(join(shm, 'a-database', 'segment')));
});
