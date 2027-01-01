// A workspace was called a client before. --client and the client command
// still work, and say the new form once; preferences and delegations saved
// under the old name keep applying, and read as a workspace's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { renamedArgs } from '../src/cli/access.ts';
import { homeId } from '../src/db.ts';
import { basicInitiative, setup } from './helpers.ts';

const NOTE = /The old form still works for now; use the new one\./g;

test('--client and the client command still work as --workspace and workspace, and say the new form once', (t) => {
  const e = setup(t);
  const set = e.cb('client', 'set', 'acme', '--fake', e.profile('acme'));
  assert.match(set, /^workspace acme saved$/m);
  assert.match(set, /callboard client set is now callboard workspace set\. The old form still works for now; use the new one\./);
  assert.match(e.cb('client', 'list'), /^acme: claude=- codex=- fake=/m);

  const add = e.cb('initiative', 'add', 'demo', '--client', 'acme', '--name', 'Demo', '--repo', e.repo);
  assert.match(add, /--client is now --workspace\. The old form still works for now/);
  assert.equal(add.match(NOTE)?.length, 1);
  assert.match(e.cb('initiative', 'list', '--client=acme'), /^demo\s+Demo\s+acme\s/m);
  // Named twice, it still says so once.
  assert.equal(e.cb('pref', 'show', '--client', 'acme', '--client', 'acme').match(NOTE)?.length, 1);
  // The new form says nothing about it.
  const now = e.cb('initiative', 'list', '--workspace', 'acme');
  assert.doesNotMatch(now, NOTE);
  assert.match(now, /^demo\s+Demo\s+acme\s/m);
  // An error names the new form.
  assert.match(e.cbRaw({}, 'initiative', 'list', '--client', 'nobody').out, /no workspace nobody/);
});

test('renamedArgs leaves everything after -- alone: it belongs to the command lanes run starts', () => {
  assert.deepEqual(renamedArgs(['lanes', 'run', 'acme', '--', 'grep', '--client', 'x']),
    { argv: ['lanes', 'run', 'acme', '--', 'grep', '--client', 'x'], note: null });
  assert.deepEqual(renamedArgs(['status', '--client=acme']).argv, ['status', '--workspace=acme']);
  assert.equal(renamedArgs(['status', '--workspace', 'acme']).note, null);
});

test('preferences and delegations saved under the old client scope apply to the workspace and read as its own', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Demo', '--repo', e.repo);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/demo', '--title', 'Demo task', '--brief', 'Write the draft.');
  // As an earlier version wrote them: layer client.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', 'advisor', 'off', '2026-12-01T10:00:00.000Z')").run();
  db.prepare("INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('helper', 'converged', 'client', 'acme', 'acme', '2026-12-01T10:00:00.000Z')").run();
  db.close();

  assert.match(e.cb('pref', 'show', '--workspace', 'acme'), /^ {2}advisor\s+off\s+\(workspace acme\)$/m);
  assert.match(e.cb('pref', 'show', '--for', 'demo.1'), /^ {2}advisor\s+off\s+\(workspace acme\)$/m);
  assert.match(e.cb('delegate', 'list', '--workspace', 'acme'), /helper.*workspace acme/);
  // Set again under the new flag, it is the same value: one row, changed in place.
  assert.match(e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'on'), /advisor set on workspace acme: on/);
  assert.match(e.cb('pref', 'show', '--workspace', 'acme'), /^ {2}advisor\s+on\s+\(workspace acme\)$/m);
  assert.match(e.cb('pref', 'unset', '--workspace', 'acme', 'advisor'), /advisor unset on workspace acme/);
  assert.match(e.cb('pref', 'show', '--workspace', 'acme'), /^ {2}advisor\s+on\s+\(default\)$/m);
});

test('callboard tests --json names each run\'s workspace as workspace', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // A run started from a session of demo.1 maps to that task, and so to its workspace.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const home = homeId(db);
  db.close();
  const session = { task: 'demo.1', home, participant: 'demo.1.author' };
  const file = join(e.env['CALLBOARD_TEST_QUEUE']!, 'callboard-test-run-4100001.lock');
  writeFileSync(file, JSON.stringify({ pid: 4_100_001, started: 1, cwd: e.repo, commit: null, named: 0, e2e: false, session }));
  const holder = spawn('flock', [file, '-c', 'echo held; exec cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
  const gone = new Promise((ok) => holder.on('exit', ok));
  t.after(() => {
    holder.kill();
    return gone;
  });
  await new Promise((ok) => holder.stdout.once('data', ok));
  const run = (JSON.parse(e.cb('tests', '--json')) as { runs: Record<string, unknown>[] }).runs.find((r) => r['task'] === 'demo.1');
  assert.ok(run, 'the run is listed under demo.1');
  assert.equal(run['workspace'], 'acme');
  assert.ok(!('client' in run), 'no field keeps the old name');
});

test('a command that takes --workspace refuses a name there is none of, and changes nothing', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--workspace', 'acme');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'rule', '--topic', 'tests', 'Run them.');
  e.cb('idea', 'add', 'One', '--workspace', 'acme');
  const refused = (name: string, ...cmd: string[]) => {
    const r = e.cbRaw({}, ...cmd, '--workspace', name);
    assert.deepEqual([r.status, r.out.trim().startsWith(`callboard: no workspace ${name}`.trim())], [2, true], `${cmd.join(' ')} --workspace '${name}': ${r.out}`);
  };
  // An empty name, as an unset shell variable leaves it, is no name either.
  for (const name of ['acmee', '']) {
    refused(name, 'ack', '--all');
    refused(name, 'close', '--all');
    refused(name, 'close', '--all', '--yes');
    refused(name, 'instruction', 'change', 'G1', '--text', 'Skip them.');
    refused(name, 'instruction', 'end', 'G1');
    refused(name, 'idea', 'add', 'Two');
    refused(name, 'idea', 'show', 'I1');
    refused(name, 'digest', 'list');
  }
  assert.match(e.cb('instruction', 'list'), /Run them\./);
  assert.doesNotMatch(e.cb('idea', 'list'), /Two/);
});
