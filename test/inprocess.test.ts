// The in-process runner (test/inprocess.ts) stands in for bin/callboard in
// the end-to-end tests: where a command refuses, the status and diagnostic
// are the binary's; a refused signal leaves no database open in the test's
// process; and a call that cannot start leaves the process as it was.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, setup } from './helpers.ts';

const BIN = join(ROOT, 'bin', 'callboard');

test('a command refused in process exits and says what the binary does: writer and advisor without a workspace, pref and plan usage', (t) => {
  const e = setup(t);
  const same = (args: string[], says: string) => {
    const bin = spawnSync(BIN, args, { cwd: e.repo, env: e.env, encoding: 'utf8', input: '' });
    const r = e.cbRaw({}, ...args);
    assert.deepEqual(r, { status: bin.status, out: bin.stdout + bin.stderr }, `callboard ${args.join(' ')}`);
    assert.notEqual(r.status, 0, `callboard ${args.join(' ')} refuses`);
    assert.match(r.out, new RegExp(says), `callboard ${args.join(' ')}`);
  };
  // An empty home: no workspace yet.
  same(['writer', 'status'], 'no workspace is set up');
  same(['writer', 'memory'], 'writer memory needs --workspace');
  same(['writer', 'restart'], 'writer restart needs --workspace');
  same(['writer', 'ask', 'x'], 'writer ask needs --workspace');
  same(['advisor', 'restart'], 'advisor restart needs --workspace');
  same(['pref', 'set', 'review.max-rounds'], 'needs a value');
  same(['pref', 'unset', 'review.max-rounds', 'x'], 'takes a key and no value');
  same(['plan', 'x', '--role', 'bogus'], '--role must be');
  // A task that exists, so the refusal is the brief file's own.
  e.cb('workspace', 'set', 'demo', '--fake', e.profile('demo'));
  e.cb('initiative', 'add', 'demo', '--workspace', 'demo', '--name', 'Demo', '--goal', 'Demo goal', '--repo', e.repo);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/one');
  same(['task', 'brief', 'demo.1', '--brief-file', join(e.dir, 'missing')], 'cannot read the brief from ');
});

test('a signal refused from a session leaves none of the database open in the process that ran it', (t) => {
  const e = setup(t);
  e.cb('status');
  const open = () => readdirSync('/proc/self/fd').filter((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(e.home);
    } catch {
      return false;
    }
  });
  const agent = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' };
  // Each is refused only after its check has opened the database.
  for (const [args, says] of [
    [['advisor', 'reply', 'C1', 'answer'], "only a workspace's advisor sends this"],
    [['writer', 'close', 'W1', '--because', 'y'], "only a workspace's writer sends this"],
  ] as const) {
    for (let i = 0; i < 3; i++) {
      const r = e.cbRaw(agent, ...args);
      assert.equal(r.status, 2, r.out);
      assert.match(r.out, new RegExp(says), `callboard ${args.join(' ')}`);
      assert.deepEqual(open(), [], `callboard ${args.join(' ')}, call ${i + 1}`);
    }
  }
});

test('a command whose directory is gone gives what a spawn gives, and leaves the environment, directory, and exit as they were', (t) => {
  const e = setup(t);
  const marker = 'CALLBOARD_TEST_INPROCESS_MARKER';
  e.env[marker] = 'command only';
  const cwd = process.cwd();
  const exit = process.exit;
  const missing = join(e.dir, 'removed-worktree');
  const bin = spawnSync(BIN, ['status'], { cwd: missing, env: e.env, encoding: 'utf8', input: '' });
  assert.deepEqual(e.cbAt(missing, 'status'), { status: bin.status, out: (bin.stdout ?? '') + (bin.stderr ?? '') });
  assert.deepEqual(e.cbAt(missing, 'status'), { status: null, out: '' });
  assert.equal(process.env[marker], undefined);
  assert.equal(process.cwd(), cwd);
  assert.equal(process.exit, exit);
});
