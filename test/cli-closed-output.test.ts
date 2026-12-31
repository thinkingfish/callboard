// A command whose output's reader has gone, as with `| head` or a pager that
// was quit: it ends quietly, with what it does done and its own exit status.
// Standard output here is a pipe with no reader from the first byte, so
// every write of the command fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, constants, openSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { basicInitiative, ROOT, rows, seededPair, setup, type Env } from './helpers.ts';

const BIN = join(ROOT, 'bin', 'callboard');

/** The write end of a pipe nobody reads. */
function deadPipe(e: Env): number {
  const path = join(e.dir, `pipe-${process.hrtime.bigint()}`);
  execFileSync('mkfifo', [path]);
  const reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(path, constants.O_WRONLY);
  closeSync(reader);
  return writer;
}

/** Runs a command with nobody reading its output, or with both, its errors either. */
function unread(e: Env, args: string[], both = false): Promise<{ status: number | null; err: string }> {
  const out = deadPipe(e);
  const child = spawn(BIN, args, { cwd: e.repo, env: e.env, stdio: ['ignore', out, both ? out : 'pipe'] });
  closeSync(out);
  e.stopFirst(() => child.kill('SIGKILL'));
  let err = '';
  child.stderr?.on('data', (d) => (err += d));
  return new Promise((r) => child.on('close', (status) => r({ status, err })));
}

test('a command whose reader has gone ends quietly, with its work done and its own exit status', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // A review request to list.
  const s = seededPair(e, task);
  s.commit('draft.md', 'draft\n');
  s.submit();
  e.cb('tick');
  assert.match(e.cb('handoff', 'list', task), /H1/);
  const quiet = { status: 0, err: '' };
  const [help, status, handoffs, add, failed, both] = await Promise.all([
    unread(e, ['help']),
    unread(e, ['status', '--all']),
    unread(e, ['handoff', 'list', task]),
    unread(e, ['idea', 'add', 'Kept', '--workspace', 'acme']),
    unread(e, ['status', 'demo.99']),
    unread(e, ['status', 'demo.99'], true),
  ]);
  assert.deepEqual({ help, status, handoffs, add }, { help: quiet, status: quiet, handoffs: quiet, add: quiet });
  assert.equal(rows(e, "SELECT 1 FROM ideas WHERE title = 'Kept'").length, 1);
  assert.equal(failed.status, 2);
  assert.match(failed.err, /^callboard: no task demo\.99/);
  assert.equal(both.status, 2);
});

test('callboard watch stops once nobody reads it', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  assert.deepEqual(await unread(e, ['watch', '--interval', '1']), { status: 0, err: '' });
});

test('callboard check whose reader has gone runs to its end and records the result', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // It writes again after its first line's failed write has reached Callboard.
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ scripts: { check: 'echo one; sleep 0.5; echo two; sleep 0.5; echo three' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Declare a check');
  assert.deepEqual(await unread(e, ['check', '--task', task]), { status: 0, err: '' });
  const dir = join(e.repo, '.git', 'callboard-checks', e.git('rev-parse', 'HEAD'));
  const file = (end: string) => readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith(end))!), 'utf8');
  assert.equal(JSON.parse(file('.json')).result, 'pass');
  assert.match(file('.log'), /one[\s\S]*two[\s\S]*three/);
});
