// How a test home's cleanup removes its directory (removeHomeDir in
// test/helpers.ts) when a process its scans cannot see writes into the home
// as it goes: a late hook writing its spool entry, which twice left a test
// directory holding only home/spool/<entry> in a full check. Node's rmSync
// stops, with ENOTEMPTY, at the first directory it already emptied that is
// no longer empty when it removes it; the cleanup then stopped too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { processesOf, removeHomeDir, ROOT, rows, savedHome, sessionsOver, setup, tempDir, waitFor } from './helpers.ts';

/** A test's directory as setup leaves it, in short: a repository and a home with its spool. */
function testDir(root: string): { dir: string; home: string } {
  const dir = join(root, 'cb-e2e-x');
  mkdirSync(join(dir, 'repo', '.git'), { recursive: true });
  writeFileSync(join(dir, 'repo', 'README.md'), 'x');
  const home = join(dir, 'home');
  mkdirSync(join(home, 'spool'), { recursive: true });
  writeFileSync(join(home, 'callboard.db'), '');
  return { dir, home };
}

/** What a hook writes, as writeSpool does: the spool made with its parents, a temp file, a rename. */
function hookWrites(home: string): void {
  const spool = join(home, 'spool');
  mkdirSync(spool, { recursive: true });
  writeFileSync(join(spool, '.001-hook-x.json.tmp'), '{"kind":"hook"}');
  renameSync(join(spool, '.001-hook-x.json.tmp'), join(spool, '001-hook-x.json'));
}

/** ENOTEMPTY as rmSync throws it. */
const notEmpty = (dir: string) => Object.assign(new Error(`ENOTEMPTY: directory not empty, rmdir '${dir}'`), { code: 'ENOTEMPTY' });

test('a write into the home while its directory goes stops rmSync partway; the cleanup removes it again', (t) => {
  const { dir, home } = testDir(tempDir(t));
  let calls = 0;
  removeHomeDir(dir, home, {
    remove: (d) => {
      calls++;
      rmSync(d, { recursive: true, force: true });
      if (calls > 1) return;
      // The hook's write landed after rmSync had emptied the home: it leaves what rmSync had not reached yet.
      hookWrites(home);
      throw notEmpty(d);
    },
  });
  assert.equal(existsSync(dir), false, 'the directory is gone');
  assert.equal(calls, 2);
});

test('a write that brings the directory back once it has gone is removed too', (t) => {
  const { dir, home } = testDir(tempDir(t));
  let calls = 0;
  removeHomeDir(dir, home, {
    remove: (d) => {
      calls++;
      rmSync(d, { recursive: true, force: true });
      if (calls === 1) hookWrites(home);
    },
  });
  assert.equal(existsSync(dir), false);
  assert.equal(calls, 2);
});

test('a directory that keeps coming back fails the cleanup at its deadline, with what stopped it', (t) => {
  const { dir, home } = testDir(tempDir(t));
  assert.throws(() => removeHomeDir(dir, home, {
    budgetMs: 300,
    remove: (d) => {
      rmSync(d, { recursive: true, force: true });
      hookWrites(home);
      throw notEmpty(d);
    },
  }), { code: 'ENOTEMPTY' });
  assert.throws(() => removeHomeDir(dir, home, {
    budgetMs: 300,
    remove: (d) => {
      rmSync(d, { recursive: true, force: true });
      hookWrites(home);
    },
  }), /came back after its removal until the deadline/);
});

test('savedHome puts the home, its repository, and its environment back as they were, each time it is asked', (t) => {
  const e = setup(t);
  writeFileSync(join(e.repo, 'a.txt'), 'kept\n');
  e.git('add', 'a.txt');
  e.git('commit', '-qm', 'Keep');
  const head = e.git('rev-parse', 'HEAD');
  const digest = () => rows<{ value: string }>(e, "SELECT value FROM prefs WHERE key = 'digest.at'").map((r) => r.value);
  const before = digest();
  const back = savedHome(t, e);
  for (let i = 0; i < 2; i++) {
    e.git('rm', '-q', 'a.txt');
    e.git('commit', '-qm', 'Drop');
    writeFileSync(join(e.dir, 'new.txt'), '');
    e.cb('pref', 'set', 'digest.at', '09:00');
    assert.notDeepEqual(digest(), before);
    e.env['EXTRA'] = '1';
    back();
    assert.equal(e.git('rev-parse', 'HEAD'), head);
    assert.equal(e.git('status', '--porcelain'), '');
    assert.equal(readFileSync(join(e.repo, 'a.txt'), 'utf8'), 'kept\n');
    assert.equal(existsSync(join(e.dir, 'new.txt')), false);
    assert.deepEqual(digest(), before);
    assert.equal(e.env['EXTRA'], undefined);
  }
});

test('sessions are over only once a hook of theirs that still runs has written its signal, and a pass took it in', async (t) => {
  const e = setup(t);
  // It reads its event from its input, so it writes nothing until that ends: a signal held back, with no session left.
  const hook = spawn(join(ROOT, 'bin', 'callboard'), ['hook', 'fake', '--launch', '1'], { env: e.env, stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => hook.kill());
  await waitFor('the hook to run', () => processesOf(e.home).some((p) => / hook fake /.test(p.cmd)));
  let over = false;
  const wait = sessionsOver(e).then(() => { over = true; });
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(over, false, 'its signal is still to come');
  hook.stdin.end(JSON.stringify({ hook_event_name: 'Stop', session_id: 's' }));
  await wait;
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE event = 'Stop' UNION ALL SELECT 1 FROM rejected_signals").length, 1, 'taken in, or refused, but no longer waiting');
});
