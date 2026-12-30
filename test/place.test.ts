// Where the tests' files go (test/place.ts): in memory by default on Linux,
// on the disk where that cannot be, and never more there than the limit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, statfsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { meminfo, ROOT, tempDir } from './base.ts';
import { largest, limitWatch, MEMORY_LIMIT, memoryLimit, placeEnv, placeFiles, TMPFS_MAGIC } from './place.ts';

const MiB = 1024 ** 2;
const GiB = 1024 ** 3;

/** An environment whose /dev/shm is `dir`, on a machine with this much memory available. */
function env(dir: string, shm: string, available = 24): NodeJS.ProcessEnv {
  writeFileSync(join(dir, 'meminfo'), meminfo({ available }));
  return { CALLBOARD_SHM: shm, CALLBOARD_MEMINFO: join(dir, 'meminfo') };
}
/** A tmpfs with this much room, as statfs reports it. */
const tmpfs = (free: number) => () => ({ type: TMPFS_MAGIC, free });
const RULES = { limit: GiB, minAvailable: 4 * GiB };

test('the tests\' files go in memory when it is a tmpfs with room, and CALLBOARD_TEST_TMP goes before it', (t) => {
  const dir = tempDir(t);
  const e = env(dir, dir);
  assert.deepEqual(placeFiles(e, { ...RULES, statfs: tmpfs(8 * GiB) }), { base: dir, memory: true, why: null });
  assert.deepEqual(placeFiles({ ...e, CALLBOARD_TEST_TMP: '/chosen' }, { ...RULES, statfs: () => ({ type: 0xef53, free: 8 * GiB }) }), { base: '/chosen', memory: false, why: null });
  // Chosen on a tmpfs, they are in memory too: counted, and limited, as such.
  assert.deepEqual(placeFiles({ ...e, CALLBOARD_TEST_TMP: '/chosen' }, { ...RULES, statfs: tmpfs(1) }), { base: '/chosen', memory: true, why: null });
});

test('each reason memory cannot hold the files sends them to the disk, and is said', { skip: process.getuid?.() === 0 && 'root writes through permissions' }, (t) => {
  const dir = tempDir(t);
  const shm = join(dir, 'shm');
  mkdirSync(shm);
  const place = (o: { shm?: string; available?: number; free?: number; type?: number } = {}) =>
    placeFiles(env(dir, o.shm ?? shm, o.available), { ...RULES, statfs: () => ({ type: o.type ?? TMPFS_MAGIC, free: o.free ?? 8 * GiB }) });
  const why = (o: Parameters<typeof place>[0], re: RegExp) => {
    const p = place(o);
    assert.equal(p.base, tmpdir());
    assert.match(p.why!, re);
  };
  assert.equal(place().base, shm);
  why({ shm: join(dir, 'none') }, /none does not exist$/);
  why({ type: 0xef53 }, /shm is not a tmpfs$/);
  why({ free: 700 * MiB }, /shm has 700 MiB free, and a run may keep 1 GiB there$/);
  why({ available: 4.5 }, /^4\.5 GiB of memory is available, and a run that may keep 1 GiB of files there needs 5 GiB \(1 GiB above resources\.min-available\)$/);
  chmodSync(shm, 0o555);
  try {
    why({}, /shm cannot hold the tests' files: .*EACCES/);
  } finally {
    chmodSync(shm, 0o755);
  }
});

test('a system without /dev/shm runs as before, and says nothing', () => {
  const p = placeFiles({}, { ...RULES, platform: 'darwin' });
  assert.equal(p.base, tmpdir());
  assert.equal(p.why, null);
});

test('the limit is CALLBOARD_TEST_MEMORY_LIMIT when set', () => {
  assert.equal(memoryLimit({}), MEMORY_LIMIT);
  assert.equal(memoryLimit({ CALLBOARD_TEST_MEMORY_LIMIT: '300MiB' }), 300 * MiB);
  assert.throws(() => memoryLimit({ CALLBOARD_TEST_MEMORY_LIMIT: 'lots' }), /CALLBOARD_TEST_MEMORY_LIMIT is a size/);
});

test('a run is measured only once the whole file system has grown enough to have passed its limit', () => {
  let used = 5 * GiB; // others' files
  let size = 10 * MiB;
  let measured = 0;
  const over = limitWatch(GiB, () => used, () => (measured++, size));
  assert.equal(over(), null);
  assert.equal(measured, 1, 'once, to begin from');
  used += 500 * MiB;
  assert.equal(over(), null);
  assert.equal(measured, 1, 'it cannot have passed 1 GiB');
  used += 600 * MiB; // another run's
  assert.equal(over(), null);
  assert.equal(measured, 2);
  [used, size] = [used + 2 * GiB, 2 * GiB];
  assert.equal(over(), 2 * GiB);
});

test('files another run removes meanwhile do not hide this run\'s growth for long', () => {
  let used = 5 * GiB;
  let size = 0;
  const over = limitWatch(GiB, () => used, () => size);
  assert.equal(over(), null);
  [used, size] = [4 * GiB, 2 * GiB]; // ours grew by 2 GiB while others' shrank by 3
  let looks = 0;
  while (over() === null) assert.ok(++looks < 60, 'seen within 60 looks');
});

test('the largest directory is named down to where its files are', (t) => {
  const dir = tempDir(t);
  mkdirSync(join(dir, 'cb-e2e-a', 'home', 'logs'), { recursive: true });
  mkdirSync(join(dir, 'cb-e2e-b'));
  writeFileSync(join(dir, 'cb-e2e-a', 'home', 'logs', 'x'), Buffer.alloc(3 * MiB, 1));
  writeFileSync(join(dir, 'cb-e2e-b', 'y'), Buffer.alloc(MiB, 1));
  const l = largest(dir)!;
  assert.equal(l.path, join(dir, 'cb-e2e-a', 'home', 'logs'));
  assert.ok(l.bytes >= 3 * MiB && l.bytes < 4 * MiB, String(l.bytes));
});

/** Whether a directory is in memory. */
const inMemory = (dir: string) => process.platform === 'linux' && statfsSync(dir).type === TMPFS_MAGIC;

test('a test file run on its own keeps its files in memory too, in a root the next run would sweep, and removes it', (t) => {
  const shm = tempDir(t);
  if (!inMemory(shm)) return t.skip('the tests\' files are not in memory here');
  const file = join(shm, 'alone.ts');
  writeFileSync(file, `import { test } from 'node:test'; import { existsSync } from 'node:fs'; import { dirname, join } from 'node:path';
    import { tempDir } from ${JSON.stringify(join(ROOT, 'test', 'base.ts'))};
    test('x', (t) => { const d = tempDir(t); console.log('DIR ' + d + ' ' + existsSync(join(dirname(d), 'runner.owner'))); });\n`);
  const e: NodeJS.ProcessEnv = { ...process.env, ...env(shm, shm) };
  for (const k of ['CALLBOARD_TEST_TMP', 'NODE_TEST_CONTEXT']) delete e[k];
  const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', file], { env: e, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [, d, owned] = /DIR (\S+) (\w+)/.exec(r.stdout)!;
  assert.match(d!, new RegExp(`^${shm}/cb-run-\\w+/cb-test-\\w+$`));
  assert.equal(owned, 'true');
  assert.equal(existsSync(join(d!, '..')), false, 'its root went with it');
});

test('a run\'s processes share one directory of stripped sources: in its root, or the outer run\'s when a test starts the run', () => {
  assert.equal(placeEnv('/x/cb-run-inner', {}).CALLBOARD_CODE_DIR, '/x/cb-run-inner/code');
  assert.equal(placeEnv('/x/cb-run-inner', { CALLBOARD_CODE_DIR: '/x/cb-run-outer/code' }).CALLBOARD_CODE_DIR, '/x/cb-run-outer/code');
  // One outside any run's directory is not used (src/copies.cjs), so it is not passed on.
  assert.equal(placeEnv('/x/cb-run-inner', { CALLBOARD_CODE_DIR: '/home/x/code' }).CALLBOARD_CODE_DIR, '/x/cb-run-inner/code');
});
