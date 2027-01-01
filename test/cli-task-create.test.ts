// Making tasks from the CLI with less to type: task add's default repository
// and branch, a missing initiative named with the ones there are, initiative
// list, initiative delivery, and task names. Changing a task before it
// starts is in test/e2e-task-create.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import { prepareWorktree } from '../src/launch.ts';
import { q } from '../src/store.ts';
import { basicInitiative, beforeStatement, BIN, cbHere, rows, setup, tempDir } from './helpers.ts';

test('task add without --repo uses the initiative\'s repository, and is refused, saying why, when it has none or several', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Demo', '--repo', e.repo);
  const out = e.cb('task', 'add', 'demo', '--branch', 'feat/x', '--title', 'Adds x');
  assert.match(out, new RegExp(`task demo\\.1 added in ${e.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(branch feat/x; review bridge v4\\)`));
  assert.equal(rows<{ repo: string }>(e, "SELECT repo FROM tasks WHERE id = 'demo.1'")[0]!.repo, e.repo);

  e.cb('initiative', 'add', 'bare', '--workspace', 'acme', '--name', 'No repository');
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
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Demo', '--repo', e.repo);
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
  assert.match(e.cb('plan', 'demo.1', '--template', 'fakepair'), /Branch mentions-journal-entries in .*: new: starts from origin\/main at [0-9a-f]{10}, as origin was last fetched\. Callboard fetches origin first when it starts\n/);
  e.cb('task', 'add', 'demo', '--branch', 'fixes-the-gate', '--title', 'Continues the gate');
  assert.match(e.cb('plan', 'demo.10', '--template', 'fakepair'), /Branch fixes-the-gate in .*: exists on origin only\. The session would start a new branch from origin\/main at [0-9a-f]{10}, as origin was last fetched \(Callboard fetches origin first\); to continue origin's, first run: git -C .* fetch origin fixes-the-gate:fixes-the-gate/);
});

test('a missing initiative or task is named, with the active initiatives, rather than folded into the usage line', (t) => {
  const e = setup(t);
  const none = e.cbRaw({}, 'task', 'add', 'hub.0', '--repo', e.repo, '--branch', 'x');
  assert.equal(none.status, 2);
  assert.equal(none.out.trim(), 'callboard: no initiative hub.0, and no initiative is active. Add one first: callboard initiative add <id> --workspace W --name N [--repo PATH]');
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'other', '--workspace', 'globex', '--name', 'Other');
  const some = e.cbRaw({}, 'task', 'add', 'hub.0', '--repo', e.repo, '--branch', 'x');
  assert.equal(some.out.trim(), 'callboard: no initiative hub.0. The active initiatives: demo, other (callboard initiative list shows each one\'s workspace)');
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

test('initiative list shows each active initiative with its workspace, delivery, and open tasks; a session sees only its own workspace\'s', (t) => {
  const e = setup(t);
  assert.match(e.cb('initiative', 'list'), /^No active initiatives\. Add one: callboard initiative add/);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'other', '--workspace', 'globex', '--name', 'Other work');
  e.cb('delivery', 'on', 'other');
  assert.equal(e.cb('initiative', 'list'), [
    'demo   Initiative demo  acme    shadow       1 open task',
    'other  Other work       globex  delivery on  0 open tasks',
    '',
  ].join('\n'));
  assert.equal(e.cb('initiative', 'list', '--workspace', 'globex').trim(), 'other  Other work  globex  delivery on  0 open tasks');
  // From a session Callboard launched: its own workspace's only, and never another's.
  e.cb('plan', task, '--template', 'fakepair');
  const as = { CALLBOARD_PARTICIPANT: `${task}.author` };
  assert.equal(e.cbRaw(as, 'initiative', 'list').out.trim(), 'demo  Initiative demo  acme  shadow  1 open task');
  const refused = e.cbRaw(as, 'initiative', 'list', '--workspace', 'globex');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /you can read only your own workspace's work \(workspace acme\)/);
  // A missing initiative names only the ones the session may see; the rest of initiative is the developer's.
  assert.match(e.cbRaw(as, 'initiative', 'add', 'x', '--workspace', 'acme').out, /this is the developer's action/);
});

test('a new initiative is delivered unless delivery.default says shadow; --delivery overrides it; initiatives already added keep theirs', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  const delivery = (id: string) => rows<{ delivery: number }>(e, 'SELECT delivery FROM initiatives WHERE id = ?', id)[0]!.delivery;

  // No preference: delivered, and the output says how to turn it off.
  assert.equal(e.cb('initiative', 'add', 'one', '--workspace', 'acme', '--name', 'One').trim().split('\n')[0],
    'initiative one added, delivery on (the default; callboard delivery off one keeps prompts for you to paste)');
  assert.equal(delivery('one'), 1);
  assert.match(e.cb('pref', 'show'), /delivery\.default\s+on\s+\(default\)/);

  // A workspace's shadow reaches only that workspace's new initiatives.
  e.cb('pref', 'set', '--workspace', 'acme', 'delivery.default', 'shadow');
  assert.match(e.cb('initiative', 'add', 'two', '--workspace', 'acme', '--name', 'Two'),
    /^initiative two added, delivery off: Callboard predicts and you paste its prompts \(delivery\.default for workspace acme; callboard delivery on two turns delivery on\)/);
  assert.equal(delivery('two'), 0);
  e.cb('initiative', 'add', 'three', '--workspace', 'globex', '--name', 'Three');
  assert.equal(delivery('three'), 1);

  // Set globally, it reaches every workspace without its own.
  e.cb('pref', 'set', 'delivery.default', 'shadow');
  assert.match(e.cb('initiative', 'add', 'four', '--workspace', 'globex', '--name', 'Four'), /delivery off: .*\(delivery\.default, set globally;/);
  assert.equal(delivery('four'), 0);

  // --delivery decides for that initiative, over either layer.
  assert.match(e.cb('initiative', 'add', 'five', '--workspace', 'acme', '--name', 'Five', '--delivery', 'on'), /^initiative five added, delivery on \(--delivery on; /);
  assert.equal(delivery('five'), 1);
  e.cb('pref', 'unset', 'delivery.default');
  e.cb('pref', 'unset', '--workspace', 'acme', 'delivery.default');
  assert.match(e.cb('initiative', 'add', 'six', '--workspace', 'acme', '--name', 'Six', '--delivery', 'off'), /delivery off: .*\(--delivery off; /);
  assert.equal(delivery('six'), 0);
  const bad = e.cbRaw({}, 'initiative', 'add', 'seven', '--workspace', 'acme', '--delivery', 'shadow');
  assert.equal(bad.status, 2);
  assert.match(bad.out, /--delivery is on or off, not "shadow"/);
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE id = 'seven'").length, 0);

  // Changing the preference never changes an initiative already added.
  e.cb('pref', 'set', 'delivery.default', 'shadow');
  e.cb('pref', 'set', '--workspace', 'globex', 'delivery.default', 'on');
  assert.deepEqual(['one', 'two', 'three', 'four', 'five', 'six'].map(delivery), [1, 0, 1, 0, 1, 0]);
  // The event log records the delivery each started with, and why.
  assert.ok(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'delivery'").some((r) => r.detail === 'delivery off for two when it was added (delivery.default, workspace acme)'));

  // It is read when an initiative is added, so it is yours or a workspace's, never an initiative's or a repository's; and only on or shadow.
  const layer = e.cbRaw({}, 'pref', 'set', '--initiative', 'one', 'delivery.default', 'shadow');
  assert.equal(layer.status, 2);
  assert.match(layer.out, /delivery\.default is set only on a global or workspace layer/);
  assert.match(e.cbRaw({}, 'pref', 'set', 'delivery.default', 'off').out, /delivery\.default is on or shadow, not "off"/);
});

test('task add --name and task name give a task a short name, shown beside its ID in status, attention, and log; without one, the title\'s first words', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'acme', '--fake', e.profile('acme'));
  e.cb('initiative', 'add', 'demo', '--workspace', 'acme', '--name', 'Demo', '--repo', e.repo);
  // The branch is named from the name when one is given.
  const named = e.cb('task', 'add', 'demo', '--name', 'advisor  console', '--title', 'Runs one standing session per workspace that briefs you on each change.');
  assert.match(named, /^task demo\.1 added in .* \(branch advisor-console \(new, named from the name\);.*\ndemo\.1 shows as "advisor console" beside its ID\n/);
  const plain = e.cb('task', 'add', 'demo', '--title', "Runs each workspace's sessions in a bubblewrap namespace, so no agent reads another's files.");
  assert.match(plain, /^task demo\.2 added .*\(branch runs-each-workspace \(new, named from the title\);.*\ndemo\.2 shows as "Runs each workspace's sessions…" beside its ID; to name it: callboard task name demo\.2 "<two to four words>"\n/);
  const long = e.cbRaw({}, 'task', 'add', 'demo', '--name', 'a name far longer than any pane header has room for');
  assert.equal(long.status, 2);
  assert.match(long.out, /--name: the name is 51 characters; keep it to two to four words, at most 32 characters/);

  const st = e.cb('status');
  assert.match(st, /▸ demo\.1 {2}advisor console {2}\(.*branch advisor-console.*\)\n {4}Title {3}Runs one standing session per workspace that briefs you on each change\.\n/);
  assert.match(st, /▸ demo\.2 {2}Runs each workspace's sessions… {2}\(/);
  // Attention's headers: a queued task is [ready].
  assert.match(e.cb('attention'), /\[ready\] Demo · demo\.1 advisor console/);

  // task name sets, changes, and clears it, at any time; the branch keeps its name.
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes').trim(), 'demo.2 is now named lanes');
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes').trim(), "demo.2's name is unchanged: lanes");
  assert.match(e.cb('attention'), /\[ready\] Demo · demo\.2 lanes/);
  assert.match(e.cb('log', 'demo.2'), /^demo\.2 lanes: Runs each workspace's sessions in a bubblewrap namespace, so no agent reads another's files\.\n.*name {16} name set to "lanes" by the developer/s);
  assert.equal(e.cb('task', 'name', 'demo.2', '--clear').trim(), "demo.2's name is cleared; it shows as Runs each workspace's sessions…");
  assert.match(e.cbRaw({}, 'task', 'name', 'demo.2', 'x'.repeat(40)).out, /the name is 40 characters/);
  assert.match(e.cbRaw({}, 'task', 'name', 'demo.9', 'lanes').out, /no task demo\.9/);
  assert.equal(rows<{ branch: string; name: string }>(e, "SELECT branch, name FROM tasks WHERE id = 'demo.2'")[0]!.branch, 'runs-each-workspace');

  // A delegate whose delegation covers the task may name it; one with none is refused.
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  assert.equal(e.cb('task', 'name', 'demo.2', 'lanes', '--as', 'claude-lead').trim(), 'demo.2 is now named lanes');
  assert.match(e.cb('log', 'demo.2'), /name set to "lanes" by claude-lead under delegation \(ready\)/);
  const stranger = e.cbRaw({}, 'task', 'name', 'demo.2', 'other', '--as', 'claude-other');
  assert.equal(stranger.status, 2);
  assert.equal(rows<{ name: string }>(e, "SELECT name FROM tasks WHERE id = 'demo.2'")[0]!.name, 'lanes');
});

test("a branch whose worktree directories another task's branch has, as docs-x with docs/x, is refused by name and never picked (I57)", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--branch', 'docs/the-setup');
  const shared = e.cbRaw({}, 'task', 'add', 'demo', '--branch', 'docs-the-setup');
  assert.equal(shared.status, 2, shared.out);
  assert.match(shared.out, /branch docs-the-setup would share its worktree directories with demo\.2, whose branch is docs\/the-setup: both are named docs-the-setup-<role>; name another branch, or leave out --branch for a new one/);
  assert.match(e.cb('task', 'add', 'demo', '--name', 'docs the setup'), /\(branch docs-the-setup-2 \(new: docs-the-setup already exists as the name of demo\.2's worktree directories\);/);
  assert.deepEqual(rows<{ branch: string }>(e, 'SELECT branch FROM tasks ORDER BY created_at, id').map((r) => r.branch), ['feat/demo', 'docs/the-setup', 'docs-the-setup-2']);
});

test("an author or a reviewer does not start in a directory that is not its own: another branch's checkout, or no worktree of the repository (I57)", (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  const at = (role: string) => join(e.repo, '.callboard-worktrees', `feat-demo-${role}`);
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  const prepare = (role: string) => prepareWorktree(db, q.task(db, 'demo.1')!, q.participant(db, `demo.1.${role}`)!);
  const created = (role: string) => q.participant(db, `demo.1.${role}`)!.worktree_created;
  const clear = () => { for (const r of ['author', 'reviewer']) { try { e.git('worktree', 'remove', '--force', at(r)); } catch { execFileSync('rm', ['-rf', at(r)]); } } };

  for (const role of ['author', 'reviewer']) {
    e.git('worktree', 'add', '-q', '-b', `else-${role}`, at(role));
    assert.throws(() => prepare(role), { message: `the path already exists and has branch else-${role} checked out, not feat/demo; the ${role} works only in a worktree of its task's branch. Move it away, or finish the task that uses it, then start again` });
    clear();
    mkdirSync(at(role), { recursive: true });
    assert.throws(() => prepare(role), /^Error: the path already exists and is not a worktree of /);
    clear();
  }
  // A directory made anew where a worktree was: git lists the worktree there still, but a command run in it works on the checkout around it.
  for (const role of ['author', 'reviewer']) {
    e.git('worktree', 'add', '-q', ...(role === 'author' ? ['-b', 'feat/demo'] : ['--detach']), at(role));
    renameSync(at(role), `${at(role)}-aside`);
    mkdirSync(at(role));
    assert.throws(() => prepare(role), /^Error: the path already exists and is not a worktree of /, role);
    // So it does where another repository is there now, whatever its branch is called, or detached.
    for (const made of [['-b', 'unrelated'], ['-b', 'feat/demo'], ['-b', 'feat/demo', 'detached']]) {
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args], { cwd: at(role) });
      git('init', '-q', ...made.slice(0, 2));
      git('commit', '-q', '--allow-empty', '-m', 'x');
      if (made[2]) git('checkout', '-q', '--detach');
      assert.throws(() => prepare(role), /^Error: the path already exists and is not a worktree of /, `${role}, ${made.join(' ')}`);
      execFileSync('rm', ['-rf', join(at(role), '.git')]);
    }
    assert.equal(created(role), null);
    execFileSync('rm', ['-rf', at(role), `${at(role)}-aside`]);
    e.git('worktree', 'prune');
  }
  e.git('branch', '-D', 'feat/demo');
  // Detached, as a reviewer's is: the reviewer's own, and not an author's first one.
  for (const role of ['author', 'reviewer']) e.git('worktree', 'add', '-q', '--detach', at(role));
  assert.throws(() => prepare('author'), /has a detached HEAD, not branch feat\/demo/);
  assert.equal(prepare('reviewer'), null);
  clear();
  // One made for the task's branch is taken as it is, and stays the author's on a later start, whatever it has checked out, as in a rebase.
  e.git('worktree', 'add', '-q', '-b', 'feat/demo', at('author'));
  assert.equal(prepare('author'), null);
  assert.equal(created('author'), 0);
  execFileSync('git', ['checkout', '-q', '--detach'], { cwd: at('author') });
  assert.equal(prepare('author'), null);
});

test('two tasks added at the same time never share worktree directories, whether the branch is named or picked (I57)', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  basicInitiative(e, { id: 'other', profileDir: e.profile('acme') });
  for (const [mine, theirs] of [[['--branch', 'docs-one'], 'docs/one'], [['--name', 'docs two'], 'docs/two']] as const) {
    // The other command adds its task once this one has looked, and before it writes.
    const begin = DatabaseSync.prototype.exec;
    beforeStatement(t, "replace(branch, '/', '-')", () => {
      DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
        if (sql === 'BEGIN IMMEDIATE') {
          DatabaseSync.prototype.exec = begin;
          execFileSync(BIN, ['task', 'add', 'other', '--repo', e.repo, '--branch', theirs], { cwd: e.repo, env: e.env });
        }
        return begin.call(this, sql);
      };
    });
    const r = cbHere(e, 'task', 'add', 'demo', ...mine);
    DatabaseSync.prototype.exec = begin;
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, new RegExp(`other\\.\\d+, whose branch is ${theirs}, was added meanwhile: nothing was added. Run it again`));
  }
  assert.deepEqual(rows<{ branch: string }>(e, "SELECT branch FROM tasks WHERE branch LIKE 'docs%' ORDER BY branch").map((r) => r.branch), ['docs/one', 'docs/two']);
});
