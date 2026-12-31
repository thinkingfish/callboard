// callboard ack and close on several tasks at once and with --all, and the
// "already happened" replies of ack, answer, answered, release, and verdict.
// Tasks converge through a reviewer recorded with callboard assign, so no
// session starts; close --all over live sessions is in
// test/e2e-ack-close-all.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, ini: string, branch: string, converge = true): string {
  const out = e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  e.cb('assign', id, '--role', 'reviewer', '--agent', `rev-${ini}`, '--harness', 'codex', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', `rev-${ini}`, '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

/** Workspace acme with initiative demo (demo.1 left unconverged), and workspace beta with initiative other. */
function twoWorkspaces(e: Env): void {
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Initiative other', '--repo', e.repo);
}

// A recorded time: the clock time today, with its date once the run has crossed midnight since.
const HHMM = '(?:\\d{4}-\\d\\d-\\d\\d )?\\d\\d:\\d\\d';

test('ack and close several tasks: an ineligible one gets its own error line and the rest go through', (t) => {
  const e = setup(t);
  twoWorkspaces(e);
  e.git('branch', 'feat/demo');
  const two = addTask(e, 'demo', 'feat/two');
  const three = addTask(e, 'demo', 'feat/three');
  assert.deepEqual([two, three], ['demo.2', 'demo.3']);

  const r = e.cbRaw({}, 'ack', 'demo.2', 'demo.1', 'nosuch.9', 'demo.3', 'demo.2');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /demo\.2: convergence at round 1 acknowledged/);
  assert.match(r.out, /demo\.3: convergence at round 1 acknowledged/);
  assert.match(r.out, /callboard: demo\.1 has not converged \(.*\); nothing to acknowledge/);
  assert.match(r.out, /callboard: no task nosuch\.9/);
  assert.match(r.out, /acknowledged 2 tasks; 2 failed \(demo\.1, nosuch\.9\)/);
  assert.equal((r.out.match(/demo\.2: convergence/g) ?? []).length, 1, 'a task named twice is handled once');
  assert.deepEqual(rows<{ task_id: string; via: string }>(e, 'SELECT task_id, via FROM acks ORDER BY task_id').map((x) => `${x.task_id} ${x.via}`), ['demo.2 ack', 'demo.3 ack']);

  // Repeating it says what already happened, and when.
  const again = e.cbRaw({}, 'ack', 'demo.2');
  assert.equal(again.status, 0);
  assert.match(again.out, new RegExp(`demo\\.2: round 1 was already acknowledged at ${HHMM} by callboard ack`));
  assert.doesNotMatch(again.out, /acknowledged \d+ task/, 'one task named: no total');

  // close: the unconverged task is refused on its own; the others close.
  assert.match(e.cbRaw({}, 'close', 'demo.2', 'demo.3', '--abandon', '--reason', 'x').out, /--abandon closes one task at a time/);
  assert.match(e.cbRaw({}, 'close', '--all', '--abandon', '--reason', 'x').out, /close --all closes only converged or finished tasks/);
  assert.match(e.cbRaw({}, 'close', 'demo.2', '--workspace', 'acme').out, /--workspace and --initiative go with --all/);
  assert.match(e.cbRaw({}, 'close', 'demo.2', '--all').out, /name tasks or pass --all, not both/);
  const c = e.cbRaw({}, 'close', 'demo.2', 'demo.1', 'demo.3');
  assert.equal(c.status, 2, c.out);
  assert.match(c.out, /demo\.2 closed as converged/);
  assert.match(c.out, /demo\.3 closed as converged/);
  assert.match(c.out, /refused: demo\.1 has not converged/);
  assert.match(c.out, /callboard: demo\.1 not closed; nothing was changed/);
  assert.match(c.out, /closed 2 tasks; 1 failed \(demo\.1\)/);
  assert.deepEqual(rows<{ id: string }>(e, 'SELECT id FROM tasks WHERE closed_at IS NULL').map((x) => x.id), ['demo.1']);

  // The ack close records says which command made it.
  const four = addTask(e, 'demo', 'feat/four');
  e.cb('close', four);
  assert.match(e.cb('ack', four), new RegExp(`demo\\.4: round 1 was already acknowledged at ${HHMM} by callboard close`));
});

test('--all with --workspace and --initiative across two workspaces; attention suggests ack --all', (t) => {
  const e = setup(t);
  twoWorkspaces(e);
  addTask(e, 'demo', 'feat/two');
  addTask(e, 'demo', 'feat/three');
  const o1 = addTask(e, 'other', 'feat/o1');
  addTask(e, 'other', 'feat/o2', false);
  e.cb('tick');

  const att = e.cb('attention');
  assert.equal((att.match(/\[converged\]/g) ?? []).length, 3);
  assert.match(att, /→ callboard ack demo\.2\n {5}or all 3 at once: callboard ack --all\n/);
  assert.match(e.cb('attention', '--workspace', 'acme'), /→ callboard ack demo\.3\n {5}or all 2 at once: callboard ack --all --workspace acme\n/);
  const beta = e.cb('attention', '--workspace', 'beta');
  assert.match(beta, /→ callboard ack other\.1\n/);
  assert.doesNotMatch(beta, /--all/, 'one [converged] item: no --all suggestion');

  const acked = e.cb('ack', '--all', '--workspace', 'acme');
  assert.match(acked, /demo\.2: convergence at round 1 acknowledged/);
  assert.match(acked, /demo\.3: convergence at round 1 acknowledged/);
  assert.match(acked, /acknowledged 2 tasks\n$/);
  assert.doesNotMatch(acked, /other\./);
  assert.deepEqual(rows<{ task_id: string }>(e, 'SELECT task_id FROM acks ORDER BY task_id').map((x) => x.task_id), ['demo.2', 'demo.3']);
  const none = e.cbRaw({}, 'ack', '--all', '--workspace', 'acme');
  assert.equal(none.status, 0);
  assert.match(none.out, /nothing to acknowledge: no converged or finished task in workspace acme is waiting for an ack/);
  assert.match(e.cbRaw({}, 'ack', '--all', '--initiative', 'nosuch').out, /no initiative nosuch/);
  assert.match(e.cb('ack', '--all', '--initiative', 'other'), /other\.1: convergence at round 1 acknowledged\nacknowledged 1 task\n$/);
  assert.doesNotMatch(e.cb('attention'), /\[converged\]/);

  // close --all --workspace beta closes only beta's converged task, never its unconverged one.
  const closed = e.cb('close', '--all', '--workspace', 'beta', '--yes');
  assert.match(closed, /close --all would close 1 task in workspace beta:\n  other\.1  Task on feat\/o1: converged at round 1 \(commit [0-9a-f]{10}\)\n    other\.1\.reviewer \(rev-other, codex\): external session; left alone/);
  assert.match(closed, /other\.1 closed as converged \(round 1 acknowledged\)\n/);
  assert.match(closed, /closed 1 task\n$/);
  assert.deepEqual(rows<{ id: string }>(e, 'SELECT id FROM tasks WHERE closed_at IS NOT NULL').map((x) => x.id), [o1]);
  assert.match(e.cb('close', '--all', '--workspace', 'beta', '--yes'), /nothing to close: no open task in workspace beta has converged or finished/);
});

test('repeating answer, answered, release, or verdict says what already happened and when', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.git('branch', 'feat/demo');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);

  e.cb('ask', '--task', task, 'Alias or not?');
  e.cb('tick');
  assert.match(e.cb('answer', 'Q1', 'no', 'alias'), /Q1 answered/);
  const same = e.cbRaw({}, 'answer', 'Q1', 'no alias');
  assert.equal(same.status, 0, same.out);
  assert.match(same.out, new RegExp(`Q1 was already answered at ${HHMM} through Callboard: 'no alias'\\n$`));
  const other = e.cbRaw({}, 'answer', 'Q1', 'alias after all');
  assert.equal(other.status, 2);
  assert.match(other.out, new RegExp(`Q1 was already answered at ${HHMM} through Callboard: 'no alias'\\. Your new answer was not recorded\\.`));
  assert.match(e.cb('answered', 'Q1'), /Q1 was already answered at .* through Callboard: 'no alias'/);
  assert.equal(rows<{ answer: string }>(e, 'SELECT answer FROM questions WHERE id = 1')[0]!.answer, 'no alias');

  e.cb('ask', '--task', task, 'Second?');
  e.cb('tick');
  e.cb('answered', 'Q2', '--note', 'said yes on the phone');
  assert.match(e.cb('answered', 'Q2'), new RegExp(`Q2 was already answered at ${HHMM} in the terminal: 'said yes on the phone'`));

  assert.match(e.cb('release', `${task}.reviewer`), /demo\.1\.reviewer released; it was not held/);
  assert.match(e.cb('release', `${task}.reviewer`), new RegExp(`demo\\.1\\.reviewer was already released at ${HHMM}, and nothing typed into it since holds it`));

  // A reviewer round with no verdict, then one that carries its own.
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--branch', 'feat/demo', '-m', 'Findings\n1. x');
  assert.match(e.cb('verdict', task, '1', 'findings'), /round 1 of demo\.1: verdict findings \(from you\)\n$/);
  assert.match(e.cb('verdict', task, '1', 'findings'), new RegExp(`round 1 of demo\\.1 already has verdict findings from you, set at ${HHMM}`));
  assert.match(e.cb('verdict', task, '1', 'converged'), new RegExp(`round 1 of demo\\.1: verdict converged \\(from you\\); it was findings, set at ${HHMM}`));
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  assert.match(e.cb('verdict', task, '2', 'converged'), new RegExp(`round 2 of demo\\.1 already carries verdict converged from their-reviewer, written at ${HHMM}; nothing to record`));
  const conflict = e.cbRaw({}, 'verdict', task, '2', 'findings');
  assert.equal(conflict.status, 2);
  assert.match(conflict.out, /already carries verdict converged from their-reviewer.*Your verdict findings was not recorded/);
  assert.equal(rows(e, 'SELECT 1 FROM verdict_overrides WHERE n = 2').length, 0);
});
