// Making tasks from the CLI with less to type, and changing them before
// they start: task add's default repository and branch, a missing
// initiative named with the ones there are, initiative list, task brief,
// task title, and task discard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { basicInitiative, rows, setup, tempDir } from './helpers.ts';

test('task add without --repo uses the initiative\'s repository, and is refused, saying why, when it has none or several', (t) => {
  const e = setup(t);
  e.cb('client', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--client', 'acme', '--name', 'Demo', '--repo', e.repo);
  const out = e.cb('task', 'add', 'demo', '--branch', 'feat/x', '--title', 'Adds x');
  assert.match(out, new RegExp(`task demo\\.1 added in ${e.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(branch feat/x; review bridge v3\\)`));
  assert.equal(rows<{ repo: string }>(e, "SELECT repo FROM tasks WHERE id = 'demo.1'")[0]!.repo, e.repo);

  e.cb('initiative', 'add', 'bare', '--client', 'acme', '--name', 'No repository');
  const none = e.cbRaw({}, 'task', 'add', 'bare', '--branch', 'feat/y');
  assert.equal(none.status, 2);
  assert.match(none.out, /initiative bare has no repository, so name one: callboard task add bare --repo PATH/);

  // A second repository makes the default ambiguous.
  const other = tempDir(t);
  execFileSync('git', ['init', '-q', '-b', 'main', other]);
  e.cb('task', 'add', 'demo', '--repo', other, '--branch', 'feat/z');
  const two = e.cbRaw({}, 'task', 'add', 'demo', '--branch', 'feat/w');
  assert.equal(two.status, 2);
  assert.match(two.out, /initiative demo has 2 repositories \(.*\), so name the one this task works in with --repo PATH/);
});

test('task add without --branch names a new branch from the title, or the task ID, and never reuses one that exists here or on origin', (t) => {
  const e = setup(t);
  e.cb('client', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--client', 'acme', '--name', 'Demo', '--repo', e.repo);
  // An origin that has a branch this checkout does not.
  const origin = tempDir(t);
  execFileSync('git', ['init', '-q', '--bare', origin]);
  e.git('remote', 'add', 'origin', origin);
  e.git('push', '-q', 'origin', 'main:main', 'main:refs/heads/fixes-the-gate');

  const fromTitle = e.cb('task', 'add', 'demo', '--title', 'Mentions journal entries only to the reader');
  assert.match(fromTitle, /\(branch mentions-journal-entries \(new, named from the title\);/);
  const fromId = e.cb('task', 'add', 'demo');
  assert.match(fromId, /task demo\.2 added .*\(branch demo-2 \(new, named from the task ID\);/);

  // Taken here: the name gets a suffix.
  e.git('branch', 'adds-the-form');
  const here = e.cb('task', 'add', 'demo', '--title', 'Adds the form to the console');
  assert.match(here, /\(branch adds-the-form-2 \(new: adds-the-form already exists here\);/);
  // Taken on origin only.
  const remote = e.cb('task', 'add', 'demo', '--title', 'Fixes the gate');
  assert.match(remote, /\(branch fixes-the-gate-2 \(new: fixes-the-gate already exists on origin\);/);
  // A task with that branch already, and the suffixed name taken here too.
  e.git('branch', 'adds-the-form-2');
  assert.match(e.cb('task', 'add', 'demo', '--title', 'Adds the form again'), /\(branch adds-the-form-3 /);

  // A queued task holds its branch before git has it: the next one gets a suffix, not a clash.
  assert.match(e.cb('task', 'add', 'demo', '--title', 'Adds a feature'), /\(branch adds-a-feature \(new, named from the title\);/);
  assert.match(e.cb('task', 'add', 'demo', '--title', 'Adds a feature again'), /\(branch adds-a-feature-2 \(new: adds-a-feature already exists as demo\.6's branch\);/);
  // Closed, and its branch deleted: still that task's.
  e.cb('close', 'demo.6', '--abandon', '--reason', 'superseded');
  assert.match(e.cb('task', 'add', 'demo', '--title', 'Adds a feature once more'), /\(branch adds-a-feature-3 /);
  // A named branch another task has is refused with the task, not a database error.
  const held = e.cbRaw({}, 'task', 'add', 'demo', '--branch', 'adds-a-feature');
  assert.equal(held.status, 2);
  assert.match(held.out, /demo\.6 already has branch adds-a-feature in .*; name another branch, or leave out --branch for a new one/);

  // --branch keeps today's behavior: an existing branch is continued, and plan says so.
  e.cb('task', 'add', 'demo', '--branch', 'adds-the-form', '--title', 'Continues the form');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  assert.match(e.cb('plan', 'demo.9', '--template', 'fakepair'), /Branch adds-the-form in .*: exists here, so the session continues it/);
  assert.match(e.cb('plan', 'demo.1', '--template', 'fakepair'), /Branch mentions-journal-entries in .*: new, made from main when the session starts/);
  e.cb('task', 'add', 'demo', '--branch', 'fixes-the-gate', '--title', 'Continues the gate');
  assert.match(e.cb('plan', 'demo.10', '--template', 'fakepair'), /Branch fixes-the-gate in .*: exists on origin only\. The session would start a new branch from main; to continue origin's, first run: git -C .* fetch origin fixes-the-gate:fixes-the-gate/);
});

test('a missing initiative or task is named, with the active initiatives, rather than folded into the usage line', (t) => {
  const e = setup(t);
  const none = e.cbRaw({}, 'task', 'add', 'hub.0', '--repo', e.repo, '--branch', 'x');
  assert.equal(none.status, 2);
  assert.equal(none.out.trim(), 'callboard: no initiative hub.0, and no initiative is active. Add one first: callboard initiative add <id> --client C --name N [--repo PATH]');
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'other', '--client', 'globex', '--name', 'Other');
  const some = e.cbRaw({}, 'task', 'add', 'hub.0', '--repo', e.repo, '--branch', 'x');
  assert.equal(some.out.trim(), 'callboard: no initiative hub.0. The active initiatives: demo, other (callboard initiative list shows each one\'s client)');
  assert.match(e.cbRaw({}, 'delivery', 'on', 'hub.0').out, /^callboard: no initiative hub\.0\. The active initiatives: demo, other/);
  assert.match(e.cbRaw({}, 'initiative', 'progress', 'hub.0', 'x').out, /^callboard: no initiative hub\.0\./);
  // The same for a missing task.
  for (const argv of [['start', 'nope.9'], ['cap', 'nope.9', '3'], ['verdict', 'nope.9', '1', 'converged'], ['pr', 'seen', 'nope.9'], ['private-name', 'dismiss', 'nope.9'],
    ['relay', 'show', 'nope.9'], ['relay', 'done', 'nope.9', 'submission:1'], ['assign', 'nope.9', '--role', 'author', '--agent', 'a', '--harness', 'fake', '--profile', '/x']]) {
    const r = e.cbRaw({}, ...argv);
    assert.equal(r.status, 2, argv.join(' '));
    assert.equal(r.out.trim(), 'callboard: no task nope.9', argv.join(' '));
  }
  // A real usage error still prints the usage.
  assert.match(e.cbRaw({}, 'start').out, /^callboard: usage: start <task>/);
});

test('initiative list shows each active initiative with its client, delivery, and open tasks; a session sees only its own client\'s', (t) => {
  const e = setup(t);
  assert.match(e.cb('initiative', 'list'), /^No active initiatives\. Add one: callboard initiative add/);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'other', '--client', 'globex', '--name', 'Other work');
  e.cb('delivery', 'on', 'other');
  assert.equal(e.cb('initiative', 'list'), [
    'demo   Initiative demo  acme    shadow       1 open task',
    'other  Other work       globex  delivery on  0 open tasks',
    '',
  ].join('\n'));
  assert.equal(e.cb('initiative', 'list', '--client', 'globex').trim(), 'other  Other work  globex  delivery on  0 open tasks');
  // From a session Callboard launched: its own client's only, and never another's.
  e.cb('plan', task, '--template', 'fakepair');
  const as = { CALLBOARD_PARTICIPANT: `${task}.author` };
  assert.equal(e.cbRaw(as, 'initiative', 'list').out.trim(), 'demo  Initiative demo  acme  shadow  1 open task');
  const refused = e.cbRaw(as, 'initiative', 'list', '--client', 'globex');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /you can read only your own client's work \(client acme\)/);
  // A missing initiative names only the ones the session may see; the rest of initiative is the developer's.
  assert.match(e.cbRaw(as, 'initiative', 'add', 'x', '--client', 'acme').out, /this is the developer's action/);
});

test('a new initiative is delivered unless delivery.default says shadow; --delivery overrides it; initiatives already added keep theirs', (t) => {
  const e = setup(t);
  e.cb('client', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  const delivery = (id: string) => rows<{ delivery: number }>(e, 'SELECT delivery FROM initiatives WHERE id = ?', id)[0]!.delivery;

  // No preference: delivered, and the output says how to turn it off.
  assert.equal(e.cb('initiative', 'add', 'one', '--client', 'acme', '--name', 'One').trim().split('\n')[0],
    'initiative one added, delivery on (the default; callboard delivery off one keeps prompts for you to paste)');
  assert.equal(delivery('one'), 1);
  assert.match(e.cb('pref', 'show'), /delivery\.default\s+on\s+\(default\)/);

  // A client's shadow reaches only that client's new initiatives.
  e.cb('pref', 'set', '--client', 'acme', 'delivery.default', 'shadow');
  assert.match(e.cb('initiative', 'add', 'two', '--client', 'acme', '--name', 'Two'),
    /^initiative two added, delivery off: Callboard predicts and you paste its prompts \(delivery\.default for client acme; callboard delivery on two turns delivery on\)/);
  assert.equal(delivery('two'), 0);
  e.cb('initiative', 'add', 'three', '--client', 'globex', '--name', 'Three');
  assert.equal(delivery('three'), 1);

  // Set globally, it reaches every client without its own.
  e.cb('pref', 'set', 'delivery.default', 'shadow');
  assert.match(e.cb('initiative', 'add', 'four', '--client', 'globex', '--name', 'Four'), /delivery off: .*\(delivery\.default, set globally;/);
  assert.equal(delivery('four'), 0);

  // --delivery decides for that initiative, over either layer.
  assert.match(e.cb('initiative', 'add', 'five', '--client', 'acme', '--name', 'Five', '--delivery', 'on'), /^initiative five added, delivery on \(--delivery on; /);
  assert.equal(delivery('five'), 1);
  e.cb('pref', 'unset', 'delivery.default');
  e.cb('pref', 'unset', '--client', 'acme', 'delivery.default');
  assert.match(e.cb('initiative', 'add', 'six', '--client', 'acme', '--name', 'Six', '--delivery', 'off'), /delivery off: .*\(--delivery off; /);
  assert.equal(delivery('six'), 0);
  const bad = e.cbRaw({}, 'initiative', 'add', 'seven', '--client', 'acme', '--delivery', 'shadow');
  assert.equal(bad.status, 2);
  assert.match(bad.out, /--delivery is on or off, not "shadow"/);
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE id = 'seven'").length, 0);

  // Changing the preference never changes an initiative already added.
  e.cb('pref', 'set', 'delivery.default', 'shadow');
  e.cb('pref', 'set', '--client', 'globex', 'delivery.default', 'on');
  assert.deepEqual(['one', 'two', 'three', 'four', 'five', 'six'].map(delivery), [1, 0, 1, 0, 1, 0]);
  // The event log records the delivery each started with, and why.
  assert.ok(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'delivery'").some((r) => r.detail === 'delivery off for two when it was added (delivery.default, client acme)'));

  // It is read when an initiative is added, so it is yours or a client's, never an initiative's or a repository's; and only on or shadow.
  const layer = e.cbRaw({}, 'pref', 'set', '--initiative', 'one', 'delivery.default', 'shadow');
  assert.equal(layer.status, 2);
  assert.match(layer.out, /delivery\.default is set only on a global or client layer/);
  assert.match(e.cbRaw({}, 'pref', 'set', 'delivery.default', 'off').out, /delivery\.default is on or shadow, not "off"/);
});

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
  assert.match(e.cb('plan', 'show', task), /client profile .*profile-acme/, 'plan still shows the account a launch binds to');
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

test('task add --name and task name give a task a short name, shown beside its ID in status, attention, and log; without one, the title\'s first words', (t) => {
  const e = setup(t);
  e.cb('client', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--client', 'acme', '--name', 'Demo', '--repo', e.repo);
  // The branch is named from the name when one is given.
  const named = e.cb('task', 'add', 'demo', '--name', 'advisor  console', '--title', 'Runs one standing session per client that briefs you on each change.');
  assert.match(named, /^task demo\.1 added in .* \(branch advisor-console \(new, named from the name\);.*\ndemo\.1 shows as "advisor console" beside its ID\n/);
  const plain = e.cb('task', 'add', 'demo', '--title', "Runs each client's sessions in a bubblewrap namespace, so no agent reads another's files.");
  assert.match(plain, /^task demo\.2 added .*\(branch runs-each-client \(new, named from the title\);.*\ndemo\.2 shows as "Runs each client's sessions…" beside its ID; to name it: callboard task name demo\.2 "<two to four words>"\n/);
  const long = e.cbRaw({}, 'task', 'add', 'demo', '--name', 'a name far longer than any pane header has room for');
  assert.equal(long.status, 2);
  assert.match(long.out, /--name: the name is 51 characters; keep it to two to four words, at most 32 characters/);

  const st = e.cb('status');
  assert.match(st, /▸ demo\.1 {2}advisor console {2}\(.*branch advisor-console.*\)\n {4}Title {3}Runs one standing session per client that briefs you on each change\.\n/);
  assert.match(st, /▸ demo\.2 {2}Runs each client's sessions… {2}\(/);
  // Attention's headers: a queued task is [ready].
  assert.match(e.cb('attention'), /\[ready\] Demo · demo\.1 advisor console/);

  // task name sets, changes, and clears it, at any time; the branch keeps its name.
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes').trim(), 'demo.2 is now named lanes');
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes').trim(), "demo.2's name is unchanged: lanes");
  assert.match(e.cb('attention'), /\[ready\] Demo · demo\.2 lanes/);
  assert.match(e.cb('log', 'demo.2'), /^demo\.2 lanes: Runs each client's sessions in a bubblewrap namespace, so no agent reads another's files\.\n.*name {16} name set to "lanes" by the developer/s);
  assert.equal(e.cb('task', 'name', 'demo.2', '--clear').trim(), "demo.2's name is cleared; it shows as Runs each client's sessions…");
  assert.match(e.cbRaw({}, 'task', 'name', 'demo.2', 'x'.repeat(40)).out, /the name is 40 characters/);
  assert.match(e.cbRaw({}, 'task', 'name', 'demo.9', 'lanes').out, /no task demo\.9/);
  assert.equal(rows<{ branch: string; name: string }>(e, "SELECT branch, name FROM tasks WHERE id = 'demo.2'")[0]!.branch, 'runs-each-client');

  // A delegate whose delegation covers the task may name it; one with none is refused.
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes', '--as', 'claude-lead').trim(), 'demo.2 is now named lanes');
  assert.match(e.cb('log', 'demo.2'), /name set to "lanes" by claude-lead under delegation \(ready\)/);
  const stranger = e.cbRaw({}, 'task', 'name', 'demo.2', 'other', '--as', 'claude-other');
  assert.equal(stranger.status, 2);
  assert.equal(rows<{ name: string }>(e, "SELECT name FROM tasks WHERE id = 'demo.2'")[0]!.name, 'lanes');
});
