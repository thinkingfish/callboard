// Where a linked task starts when the one it depends on is not out yet, or is
// in another repository (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, promptsOf, rebase, stack } from './stack.ts';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { prepareWorktree } from '../src/launch.ts';
import { q } from '../src/store.ts';
import { basicInitiative, rows } from './helpers.ts';

test('a task started before the one below is out starts from the base, and is asked to move onto the branch once its review converges', (t) => {
  const s = stack(t, 2);
  const b = s.start(2);
  const main = s.e.git('rev-parse', 'main');
  assert.equal(s.e.git('rev-parse', 'feat/two'), main);
  s.gh.createNumber(8);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.match(s.e.cb('status', 'demo.2'), /Not to merge yet: it waits for demo\.1, below it/);
  s.gh.createNumber(7);
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  s.e.cb('tick');
  const on = s.e.git('rev-parse', 'feat/demo');
  const [asked] = promptsOf(s.e, 'demo.2', 'restack');
  assert.match(asked!.prompt, /demo\.2 depends on demo\.1 and now builds on its branch feat\/demo/);
  assert.ok(asked!.prompt.includes(`git rebase --onto ${on} ${main}`), asked!.prompt);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  rebase(s, b, on, main);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.deepEqual(s.shown(8), ['two.md']);
});

test('a task whose lower neighbor is in another repository waits for its merge and starts from its own base', (t) => {
  const s = stack(t, 1);
  const other = `${s.e.dir}/other`;
  s.e.git('clone', '-q', s.e.repo, other);
  s.e.cb('task', 'add', 'demo', '--repo', other, '--branch', 'feat/two', '--title', 'Task 2', '--brief', 'Go on.', '--after', 'demo.1');
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  assert.ok(!s.ready().includes('demo.2'));
  assert.match(s.e.cb('status', 'demo.2'), /waits for demo\.1 to close or merge, since it is in another repository/);
  merge(s, 7, 'feat/demo');
  s.e.cb('tick');
  s.e.cb('tick');
  s.e.cb('close', 'demo.1', '--force');
  assert.ok(s.ready().includes('demo.2'));
});

test("the merge hold names no other workspace's task", (t) => {
  const s = stack(t, 1);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  basicInitiative(s.e, { id: 'secret', client: 'umbrella', profileDir: s.e.profile('umbrella') });
  s.e.cb('task', 'after', 'demo.1', 'secret.1');
  for (const out of [s.e.cb('status', '--workspace', 'acme'), s.e.cb('attention', '--workspace', 'acme')]) {
    assert.match(out, /waits for a task of another workspace, below it/);
    assert.doesNotMatch(out, /secret/i);
  }
});

test('a task planned as solo waits for the merge and starts from its base, since nobody would rebase it', (t) => {
  const s = stack(t, 2);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  assert.ok(s.ready().includes('demo.2'), 'queued, it may become a pair task');
  s.e.cb('plan', 'demo.2', '--template', 'solo');
  assert.match(s.e.cb('status', 'demo.2'), /waits for demo\.1 to close or merge/);
  assert.ok(!s.ready().includes('demo.2'));
  const db = openDb(join(s.e.home, 'callboard.db'));
  try {
    prepareWorktree(db, q.task(db, 'demo.2')!, q.participantsOf(db, 'demo.2')[0]!);
  } finally {
    db.close();
  }
  assert.equal(s.e.git('rev-parse', 'feat/two'), s.e.git('rev-parse', 'main'));
  assert.deepEqual(rows(s.e, "SELECT * FROM stack_moves WHERE task_id = 'demo.2'"), []);
});

test('a task added with a solo template, a saved one too, is not offered before the merge, planned or not', (t) => {
  const s = stack(t, 1);
  s.e.cb('template', 'set', 'chore', '--worker', 'claude');
  for (const name of ['solo', 'chore']) s.e.cb('task', 'add', 'demo', '--branch', `feat/${name}`, '--repo', s.e.repo, '--title', name, '--brief', 'A chore.', '--template', name, '--after', 'demo.1');
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  for (const id of ['demo.2', 'demo.3']) {
    assert.ok(!s.ready().includes(id), id);
    assert.match(s.e.cb('status', id), /waits for demo\.1 to close or merge/);
  }
  merge(s, 7, 'feat/demo');
  s.e.cb('tick');
  s.e.cb('tick');
  for (const id of ['demo.2', 'demo.3']) assert.ok(s.ready().includes(id), id);
});
