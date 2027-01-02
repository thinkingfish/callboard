// A workspace was called a client before. --client and the client command
// still work, and say the new form once; preferences and delegations saved
// under the old name keep applying, and read as a workspace's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { renamedCommand } from '../src/cli/access.ts';
import { homeId } from '../src/db.ts';
import { basicInitiative, rows, setup } from './helpers.ts';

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

test('--client in the words of an answer, a note, a title, or a progress line is left as written, and is the flag only where the command reads one', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--workspace', 'acme');
  const plain = (sql: string) => rows<Record<string, unknown>>(e, sql).map((r) => ({ ...r }));
  // The console passes an answer as one argument; a shell may split it.
  for (const [n, words] of [['--client=orchard'], ['--client', 'orchard'], ['use', '--client=orchard', 'here']].entries()) {
    const text = words.join(' ');
    const db = new DatabaseSync(join(e.home, 'callboard.db'));
    db.prepare("INSERT INTO questions (id, task_id, raised_by, text, status, created_at) VALUES (?, 'demo.1', 'demo.1.author', 'Which flag?', 'open', '2026-12-01T09:00:00.000Z')").run(n + 1);
    db.close();
    const said = [e.cb('answer', `Q${n + 1}`, ...words), e.cb('initiative', 'progress', 'demo', ...words), e.cb('task', 'title', 'demo.1', ...words), e.cb('note', 'demo.1', ...words, '--as', 'lead')];
    assert.deepEqual(plain(`SELECT answer FROM questions WHERE id = ${n + 1}`), [{ answer: text }]);
    assert.deepEqual(plain("SELECT progress FROM initiatives WHERE id = 'demo'"), [{ progress: text }]);
    assert.deepEqual(plain("SELECT title FROM tasks WHERE id = 'demo.1'"), [{ title: text }]);
    assert.deepEqual(plain('SELECT text FROM delegate_notes ORDER BY id DESC LIMIT 1'), [{ text }]);
    assert.doesNotMatch(said.join('\n'), /--client is now/);
  }
  // Where the command reads the flag too, words after -- are text.
  e.cb('idea', 'add', '--client=acme', '--', '--client=acme');
  assert.deepEqual(plain('SELECT client, title FROM ideas ORDER BY id DESC LIMIT 1'), [{ client: 'acme', title: '--client=acme' }]);
  // Alone after initiative, for a delegate's own record, and from a session, whose workspace is looked at before the command runs.
  assert.match(e.cb('initiative', '--client', 'acme'), /^demo /m);
  e.cb('worknote', 'add', '--client', 'acme', '--as', 'lead', 'Mine.');
  assert.match(e.cb('worknote', 'list', '--client=acme', '--as', 'lead'), /Mine\./);
  const session = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1' };
  for (const cmd of [['status'], ['pref', 'show'], ['idea', 'list']]) {
    const own = e.cbRaw(session, ...cmd, '--client', 'acme');
    assert.equal(own.status, 0, own.out);
    const other = e.cbRaw(session, ...cmd, '--client', 'globex');
    assert.notEqual(other.status, 0, other.out);
    assert.match(other.out, /only your own workspace's/);
  }
  // A delegate closes the tasks it names, and no workspace's, in either spelling.
  for (const flag of ['--workspace=acme', '--client=acme']) assert.match(e.cbRaw({}, 'close', 'demo.1', flag, '--as', 'lead').out, /a delegate names each task/);
  // A command that takes no workspace names the flag as it was typed.
  assert.match(e.cbRaw({}, 'retry', 'demo.1.author', '--client', 'acme').out, /Unknown option '--client'/);
});

test('renamedCommand renames the client command alone: a flag is left to the command that reads it', () => {
  assert.deepEqual(renamedCommand(['lanes', 'run', 'acme', '--', 'grep', '--client', 'x']),
    { argv: ['lanes', 'run', 'acme', '--', 'grep', '--client', 'x'], note: null });
  assert.deepEqual(renamedCommand(['status', '--client=acme']), { argv: ['status', '--client=acme'], note: null });
  assert.deepEqual(renamedCommand(['client', 'list']).argv, ['workspace', 'list']);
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

test('workspace set refuses a new name that is no plain folder name or whose folder another workspace has; one that exists under an odd name goes on working', (t) => {
  const e = setup(t);
  const set = (name: string) => e.cbRaw({}, 'workspace', 'set', name, '--fake', e.dir);
  const names = () => rows<{ name: string }>(e, 'SELECT name FROM clients ORDER BY name').map((r) => r.name);
  assert.equal(set('acme').status, 0);
  for (const bad of ['./acme', '..', '.', 'a/b', '/tmp/x', 'two words', '--fake']) {
    const r = set(bad);
    assert.deepEqual([r.status, r.out.includes(`${JSON.stringify(bad)} is not a name a workspace can take`)], [2, true], `${bad}: ${r.out}`);
  }
  assert.match(set('a'.repeat(65)).out, /has 65 characters; a name a workspace can take has at most 64/);
  assert.deepEqual(names(), ['acme']);

  // Made before names were checked: each is set again as before, and a new name that would have its folder is refused.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const odd of ['..', './globex', 'two words', 'north/east']) db.prepare('INSERT INTO clients (name) VALUES (?)').run(odd);
  db.close();
  for (const odd of ['..', './globex', 'two words', 'north/east']) assert.match(e.cb('workspace', 'set', odd, '--fake', e.dir), /^workspace .* saved$/m);
  assert.match(set('globex').out, /workspace globex would share \S+\/advisors\/globex with workspace \.\/globex; pick another name/);
  assert.match(set('north').out, /workspace north would share \S+\/advisors\/north with workspace north\/east/);
  // By a link, too.
  mkdirSync(join(e.home, 'writers', 'acme'), { recursive: true });
  symlinkSync('acme', join(e.home, 'writers', 'linked'));
  assert.match(set('linked').out, /workspace linked would share \S+\/writers\/acme with workspace acme/);
  assert.equal(set('initech').status, 0);
  assert.deepEqual(names(), ['..', './globex', 'acme', 'initech', 'north/east', 'two words']);
});

test('workspace set refuses a new name whose folder leads, by a link, into another workspace\'s', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.dir);
  mkdirSync(join(e.home, 'writers', 'acme', 'cases'), { recursive: true });
  symlinkSync('acme/cases', join(e.home, 'writers', 'inside'));
  const r = e.cbRaw({}, 'workspace', 'set', 'inside', '--fake', e.dir);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /workspace inside would share \S+\/writers\/acme\/cases with workspace acme/);
});

test('an old workspace whose name no folder can have keeps no new one from being made', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.dir);
  mkdirSync(join(e.home, 'advisors', 'acme'), { recursive: true });
  // One name is too long for a folder, and the other's folder is a link to itself.
  symlinkSync('loop', join(e.home, 'advisors', 'loop'));
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const odd of ['a'.repeat(256), './loop']) db.prepare('INSERT INTO clients (name) VALUES (?)').run(odd);
  db.close();
  const r = e.cbRaw({}, 'workspace', 'set', 'second', '--fake', e.dir);
  assert.equal(r.status, 0, r.out);
  // The others are still looked at.
  symlinkSync('acme', join(e.home, 'advisors', 'linked'));
  assert.match(e.cbRaw({}, 'workspace', 'set', 'linked', '--fake', e.dir).out, /would share \S+\/advisors\/acme with workspace acme/);
});
