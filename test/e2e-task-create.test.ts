// Changing tasks before they start: task brief and task title, until a
// session starts, and task discard. Making tasks from the CLI is in
// test/cli-task-create.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { basicInitiative, rows, setup } from './helpers.ts';

test('task brief changes a queued or planned task\'s brief, keeping the old text in an event, until a session starts; task title changes at any time', async (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme'), brief: 'First brief.' });
  const file = join(e.dir, 'brief.md');
  execFileSync('sh', ['-c', `printf 'Second brief.\\nWith two lines.\\n' > ${file}`]);
  assert.match(e.cb('task', 'brief', task, '--brief-file', file), /demo\.1's brief changed \(12 to 30 characters\); the previous text is in callboard log demo\.1/);
  e.cb('plan', task, '--template', 'fakepair');
  // The workstream summary names the harness and the state, not the profile.
  const st = e.cb('status');
  assert.match(st, /\n {4}author {3}fake-author · fake · planned\/unknown, seen never\n/);
  assert.doesNotMatch(st, /profile-acme/);
  assert.match(e.cb('plan', 'show', task), /workspace profile .*profile-acme/, 'plan still shows the account a launch binds to');
  const fromStdin = e.cbIn('Third brief, from stdin.', {}, 'task', 'brief', task, '--brief-file', '-');
  assert.equal(fromStdin.status, 0, fromStdin.out);
  assert.equal(rows<{ brief: string }>(e, 'SELECT brief FROM tasks WHERE id = ?', task)[0]!.brief, 'Third brief, from stdin.');
  const events = rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'brief' AND task_id = ? ORDER BY id", task).map((r) => r.detail);
  assert.deepEqual(events, [
    'brief changed (12 to 30 characters); the previous text:\nFirst brief.',
    'brief changed (30 to 24 characters); the previous text:\nSecond brief.\nWith two lines.\n',
  ]);
  assert.match(e.cbRaw({}, 'task', 'brief', task, '--brief', '  ').out, /the brief is empty/);

  assert.equal(e.cb('task', 'title', task, 'Writes', 'the', 'draft').trim(), 'demo.1\'s title is now "Writes the draft"');
  e.cb('start', task);
  await e.tickUntil('a session of the task running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", task).length > 0);
  const refused = e.cbRaw({}, 'task', 'brief', task, '--brief', 'Fourth.');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /demo\.1's brief can no longer change: demo\.1\.author has started \(L1 \w+\), so the brief belongs to the running exchange\. Tell the author what changed instead/);
  // A title is only shown, so it changes at any time.
  assert.match(e.cb('task', 'title', task, 'Drafts the guide'), /title is now "Drafts the guide"/);
  assert.deepEqual(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'title' ORDER BY id").map((r) => r.detail),
    ['title changed from "Task of demo" to "Writes the draft"', 'title changed from "Writes the draft" to "Drafts the guide"']);
  assert.match(e.cb('status'), /▸ demo\.1 {2}Drafts the guide /);
});

test('task discard removes a task no session has worked on, and its ID is never used again', async (t) => {
  const e = setup(t);
  const first = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--title', 'Second', '--after', first);
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  // Another task waits for the first.
  const waits = e.cbRaw({}, 'task', 'discard', first);
  assert.equal(waits.status, 2);
  assert.match(waits.out, /demo\.2 waits for demo\.1; first: callboard task after demo\.2 --clear demo\.1/);
  assert.match(e.cb('task', 'discard', 'demo.2'), /^demo\.2 discarded: nothing had started, and its plan is gone\. Branch second was not touched/);
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id = 'demo.2'").length, 0);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE task_id = 'demo.2'").length, 0);
  assert.equal(rows(e, "SELECT 1 FROM task_after WHERE task_id = 'demo.2'").length, 0);
  // The next task does not take demo.2 again.
  assert.match(e.cb('task', 'add', 'demo', '--title', 'Third'), /^task demo\.3 added/);
  assert.match(e.cb('log', 'demo.2'), /discard.*demo\.2 discarded before any session started/);
  // Once a session has started, discard is refused.
  e.cb('plan', first, '--template', 'fakepair');
  e.cb('start', first);
  await e.tickUntil('a session of the first task running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", first).length > 0);
  const started = e.cbRaw({}, 'task', 'discard', first);
  assert.equal(started.status, 2);
  assert.match(started.out, /demo\.1 cannot be discarded: demo\.1\.author has started .*\. Close it instead: callboard close demo\.1 --abandon --reason "<why>"/);
});
