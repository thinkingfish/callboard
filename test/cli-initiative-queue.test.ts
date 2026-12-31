// The queue of an initiative through the CLI: the order of its tasks and
// moving one, waits turned into places, stacks in status and on the board,
// and an initiative's name and goal. Nothing here starts a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type Env, basicInitiative, rows, setup } from './helpers.ts';
import { now, openDb } from '../src/db.ts';
import { run } from '../src/store.ts';

/** demo.1 to demo.<n>, queued in that order. */
function queue(t: Parameters<typeof setup>[0], n: number): Env {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  for (let i = 2; i <= n; i++) e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', `b${i}`, '--title', `Title ${i}`, '--name', `name ${i}`);
  return e;
}
/** What a refused command says. */
function refusal(e: Env, ...a: string[]): string {
  const r = e.cbRaw({}, ...a);
  assert.notEqual(r.status, 0, r.out);
  return r.out;
}
/** The open tasks in the order status lists them. */
const listed = (e: Env) => [...e.cb('status').matchAll(/▸ (\S+)/g)].map((m) => m[1]!.replace('demo.', '')).join('');
const link = (e: Env, ...pairs: string[]) => pairs.forEach((p) => e.cb('task', 'after', `demo.${p[0]}`, `demo.${p[1]}`));

test('a new task goes to the end, whatever moved before, and task move places one', (t) => {
  const e = queue(t, 4);
  assert.equal(listed(e), '1234');
  assert.match(e.cb('task', 'move', 'demo.3', 'first'), /^demo\.3 is 1st in the queue of demo; next to start: demo\.3 name 3/);
  assert.equal(listed(e), '3124');
  e.cb('task', 'move', 'demo.3', 'behind', 'demo.1');
  assert.equal(listed(e), '1324');
  e.cb('task', 'move', 'demo.4', 'before', 'demo.3');
  assert.equal(listed(e), '1432');
  e.cb('task', 'move', 'demo.1', 'last');
  assert.equal(listed(e), '4321');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'b5', '--title', 'Title 5');
  // As a schedule, the writer, and a derived task insert theirs: with no place.
  const db = openDb(join(e.home, 'callboard.db'));
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.6', 'demo', ?, 'b6', ?)", e.repo, now());
  db.close();
  assert.equal(listed(e), '432156');
  assert.match(e.cb('log', 'demo.1'), /moved last in the queue of demo/);
});

test('status names the next task: the first not held and waiting for nothing', (t) => {
  const e = queue(t, 4);
  e.cb('task', 'hold', 'demo.1');
  link(e, '23');
  // demo.2 stands on demo.3, so they take the second place, demo.3 first to start.
  const st = e.cb('status');
  assert.match(st, /\n {2}Queue {5}3 places; next to start: demo\.3 name 3\n/);
  assert.match(st, /▸ demo\.3 [\s\S]*? {4}Queue {3}2nd in the queue, with its stack; next to start\n/);
  assert.match(st, /▸ demo\.1 [\s\S]*? {4}Queue {3}1st in the queue\n/);
  for (const x of ['demo.3', 'demo.4']) e.cb('task', 'hold', x);
  assert.match(e.cb('status'), /\n {2}Queue {5}3 places; none can start yet\n/);
});

test('[ready] items of an initiative are listed in its queue\'s order', (t) => {
  const e = queue(t, 3);
  e.cb('task', 'move', 'demo.3', 'first');
  assert.deepEqual([...e.cb('attention').matchAll(/\[ready\] .*? · (demo\.\d)/g)].map((m) => m[1]), ['demo.3', 'demo.1', 'demo.2']);
});

test('a stack is drawn with a line, the bottom task last, and other needs are said', (t) => {
  const e = queue(t, 5);
  link(e, '21', '32', '41', '54', '52');
  const st = e.cb('status');
  assert.equal(listed(e), '32154');
  assert.match(st, /\n {2}┌ ▸ demo\.3 .*\n(?: {2}│ {3}.*\n)+ {2}├ ▸ demo\.2 .*\n(?: {2}│ {3}.*\n)+ {2}└ ▸ demo\.1 .*\n(?: {6}.*\n)+ {2}┌ ▸ demo\.5 /);
  assert.match(st, /▸ demo\.4 [\s\S]*? Needs {3}demo\.1, in another stack\n/);
  assert.match(st, /▸ demo\.5 [\s\S]*? Needs {3}demo\.2, in another stack\n/);
  const one = e.cb('status', 'demo.2');
  assert.match(one, /\n {4}Stack {3}2nd of 3 from the bottom; above demo\.1, below demo\.3\n/);
  assert.doesNotMatch(one, /[┌├└│]/);
});

test('a move takes the whole stack, and says so; what cannot move is refused', (t) => {
  const e = queue(t, 4);
  link(e, '42');
  assert.match(e.cb('task', 'move', 'demo.4', 'first'), /^demo\.2 and demo\.4, a stack, are 1st in the queue of demo/);
  assert.equal(listed(e), '4213');
  assert.match(refusal(e, 'task', 'move', 'demo.4', 'before', 'demo.2'), /same stack/);
  assert.match(refusal(e, 'task', 'move', 'demo.4', 'after', 'demo.1'), /usage: task move/);
  assert.match(refusal(e, 'task', 'move', 'demo.4', 'first', 'demo.1'), /usage: task move/);
  assert.match(refusal(e, 'task', 'move', 'demo.4', 'behind', 'demo.9'), /no task demo\.9/);
  e.cb('close', 'demo.1', '--abandon', '--reason', 'x');
  assert.match(refusal(e, 'task', 'move', 'demo.1', 'first'), /demo\.1 is closed/);
  e.cb('initiative', 'add', 'side', '--workspace', 'acme', '--name', 'Side', '--repo', e.repo);
  e.cb('task', 'add', 'side', '--branch', 's1', '--title', 'Side');
  assert.match(refusal(e, 'task', 'move', 'demo.3', 'before', 'side.1'), /side\.1 is in initiative side/);
});

test('task later lists the waits, and turns them into places; what can start now is said', (t) => {
  const e = queue(t, 4);
  // The order is 2, 3, 1, 4; demo.3 waits for demo.2, and demo.2 for demo.1.
  e.cb('task', 'move', 'demo.1', 'behind', 'demo.3');
  link(e, '32', '21', '43', '41');
  const list = e.cb('task', 'later');
  assert.match(list, /demo\.2 name 2 waits for demo\.1 .*: callboard task later demo\.2\n/);
  assert.match(list, /demo\.4 name 4 waits for demo\.3 name 3: callboard task later demo\.4 --for demo\.3\n/);
  assert.match(list, /callboard task later <task> puts it behind the other in the queue\.\nAfter that .* can start at once/);
  assert.doesNotMatch(list, /--clear/, 'no wait here needs clearing');
  const said = e.cb('task', 'later', 'demo.3', 'demo.2');
  assert.match(said, /demo\.3 no longer waits for demo\.2/);
  assert.match(said, /demo\.2 no longer waits for demo\.1/);
  assert.match(said, /can start now: demo\.2, demo\.3\. A delegate with ready may start them; to keep one back: callboard task hold <task>/);
  // demo.4 still stands on demo.3, linked first.
  assert.equal(listed(e), '1243');
  assert.match(e.cb('log', 'demo.3'), /demo\.3 no longer waits for demo\.2: it is later in the queue/);
  e.cb('task', 'later', 'demo.4', '--for', 'demo.1');
  assert.deepEqual(rows<{ task_id: string; after: string }>(e, 'SELECT task_id, after FROM task_after').map((r) => ({ ...r })), [{ task_id: 'demo.4', after: 'demo.3' }]);
  assert.match(refusal(e, 'task', 'later', 'demo.4', 'demo.1'), /demo\.1 waits for no open task/);
  assert.equal(rows(e, 'SELECT 1 FROM task_after').length, 1, 'a refusal changes nothing');
  assert.match(refusal(e, 'task', 'later', 'demo.9'), /no task demo\.9/);
});

test('task later leaves a stack held by another link where it is, and refuses a second --for', (t) => {
  const e = queue(t, 3);
  // demo.3 keeps depending on demo.1; demo.2 is between them.
  link(e, '31', '32', '21');
  assert.match(refusal(e, 'task', 'later', 'demo.2', 'demo.3', '--for', 'demo.1', '--for', 'demo.2'), /usage: task later/);
  e.cb('task', 'later', 'demo.2');
  assert.equal(listed(e), '312');
  assert.match(refusal(e, 'task', 'later', 'demo.3', '--for', 'demo.9'), /demo\.3 does not wait for demo\.9/);
  assert.equal(rows(e, 'SELECT 1 FROM task_after').length, 2);
});

/** demo.1 to demo.3 in acme, side.1 in another initiative of acme, gx.1 in workspace globex. */
function acrossInitiatives(t: Parameters<typeof setup>[0]): Env {
  const e = queue(t, 3);
  e.cb('initiative', 'add', 'side', '--workspace', 'acme', '--name', 'Side', '--repo', e.repo);
  e.cb('task', 'add', 'side', '--branch', 's1', '--title', 'Side');
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'gx', '--workspace', 'globex', '--name', 'Gx', '--repo', e.repo);
  e.cb('task', 'add', 'gx', '--branch', 'g1', '--title', 'Hush');
  return e;
}

test('task later in one workspace never names another workspace\'s task, alone or beside other waits', (t) => {
  const e = acrossInitiatives(t);
  e.cb('task', 'after', 'demo.1', 'gx.1');
  const alone = e.cb('task', 'later', '--workspace', 'acme');
  assert.match(alone, /^demo\.1 .* waits for a task of another workspace: /);
  assert.doesNotMatch(alone, /gx|hush/i);
  e.cb('task', 'after', 'demo.1', 'demo.2');
  const mixed = e.cb('task', 'later', '--workspace', 'acme');
  assert.match(mixed, /demo\.1 .* waits for a task of another workspace: /);
  assert.match(mixed, /demo\.1 .* waits for demo\.2 name 2: callboard task later demo\.1 --for demo\.2\n/);
  assert.doesNotMatch(mixed, /gx|hush/i);
  assert.match(e.cb('task', 'later'), /demo\.1 .* waits for gx\.1 .*callboard task after demo\.1 --clear gx\.1/, "the developer's full view names it");
});

test('task later refuses a workspace that does not exist, rather than say that nothing waits', (t) => {
  const e = acrossInitiatives(t);
  e.cb('task', 'after', 'demo.1', 'demo.2');
  const said = refusal(e, 'task', 'later', '--workspace', 'acmee');
  assert.match(said, /no workspace acmee/);
  assert.doesNotMatch(said, /No task waits/);
});

test('task later refuses an empty workspace, rather than list every workspace\'s tasks', (t) => {
  const e = acrossInitiatives(t);
  e.cb('task', 'after', 'demo.1', 'gx.1');
  for (const empty of [['--workspace', ''], ['--workspace=']]) {
    const said = refusal(e, 'task', 'later', ...empty);
    assert.match(said, /no workspace/);
    assert.doesNotMatch(said, /demo\.1|gx|hush/i);
  }
});

test('a wait for another initiative\'s task has no place to become: not offered, and refused with its whole batch', (t) => {
  const e = acrossInitiatives(t);
  e.cb('task', 'after', 'demo.1', 'side.1');
  const alone = e.cb('task', 'later');
  assert.doesNotMatch(alone, /behind the other/, 'clearing promises no order');
  assert.match(alone, /\ncallboard task after <task> --clear <other> keeps no order between the two\.\nAfter that .* can start at once, even before the other\. To keep it back: callboard task hold <task>\n$/);
  link(e, '23');
  const list = e.cb('task', 'later');
  assert.match(list, /callboard task later <task> puts it behind the other in the queue\.\ncallboard task after <task> --clear <other> keeps no order between the two\.\n/, 'each command with its own effect');
  assert.match(list, /demo\.1 .* waits for side\.1 .*initiative side.*callboard task after demo\.1 --clear side\.1\n/);
  assert.doesNotMatch(list, /task later demo\.1/);
  const waits = () => rows<{ task_id: string; after: string }>(e, 'SELECT task_id, after FROM task_after ORDER BY task_id').map((r) => `${r.task_id}>${r.after}`);
  const before = listed(e);
  for (const batch of [['demo.2', 'demo.1'], ['demo.1', 'demo.2']]) {
    assert.match(refusal(e, 'task', 'later', ...batch), /demo\.1 waits for side\.1, of initiative side.*nothing keeps demo\.1 behind side\.1: callboard task after demo\.1 --clear side\.1/);
    assert.deepEqual(waits(), ['demo.1>side.1', 'demo.2>demo.3'], 'both waits survive');
    assert.equal(listed(e), before, 'and the order stays');
  }
  assert.match(e.cb('task', 'later', 'demo.2'), /demo\.2 no longer waits for demo\.3/, 'the one that can become a place still does');
});

test('starting a task ahead of the next one says which was next', (t) => {
  const e = queue(t, 3);
  for (const x of ['demo.1', 'demo.3']) e.cb('plan', x, '--template', 'fakepair');
  e.memory({ available: 1.5 });
  assert.match(e.cb('start', 'demo.3'), /note: demo\.1 .* is next in the queue of demo/);
  // Its launches wait, so it has left the queue, and moving tasks does not reach them.
  assert.equal(listed(e), '312');
  assert.match(refusal(e, 'task', 'move', 'demo.3', 'last'), /demo\.3 has started/);
  assert.doesNotMatch(e.cb('start', 'demo.1'), /is next in the queue/);
  assert.deepEqual(rows<{ participant_id: string }>(e, 'SELECT participant_id FROM launch_waits ORDER BY since, participant_id').map((r) => r.participant_id.slice(0, 6)),
    ['demo.3', 'demo.3', 'demo.1', 'demo.1']);
});

test('an initiative\'s name and goal change; with no goal, none is shown', (t) => {
  const e = queue(t, 1);
  assert.match(e.cb('initiative', 'edit', 'demo', '--name', 'Standing queue', '--goal', 'Ship  it'), /demo is now named "Standing queue"[\s\S]*goal is now "Ship it"/);
  assert.match(e.cb('status'), /■ Standing queue \[demo\][\s\S]*\n {2}Goal {6}Ship it\n/);
  assert.match(e.cb('initiative', 'edit', 'demo', '--goal', ''), /goal is cleared/);
  const st = e.cb('status');
  assert.doesNotMatch(st, /Goal|not set/);
  assert.match(e.cb('initiative', 'edit', 'demo', '--name', 'Standing queue'), /unchanged/);
  assert.match(refusal(e, 'initiative', 'edit', 'demo', '--name', ' '), /name is empty/);
  assert.match(refusal(e, 'initiative', 'edit', 'demo'), /usage: initiative edit/);
  assert.match(refusal(e, 'initiative', 'edit', 'nope', '--name', 'X'), /no initiative nope/);
  assert.deepEqual(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'initiative' ORDER BY id").map((r) => r.detail).slice(-2),
    ['initiative demo: name changed from "Initiative demo" to "Standing queue"; goal changed from "Goal of demo" to "Ship it"', 'initiative demo: goal changed from "Ship it" to ""']);
});
