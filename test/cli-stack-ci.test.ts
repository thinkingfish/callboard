// callboard ci run --after within a stack: what is tested, and when the
// upper branch does not hold the version asked about (test/stack.ts sets the
// stack up).
import assert from 'node:assert/strict';
import { logOf, onTwo, rebase, runOnTwo, exec, type Two } from './stack.ts';

const check = (s: Two, task: string) => /Check +(.*)/.exec(s.e.cb('status', task))?.[1] ?? '';

onTwo('a run after the task below tests the upper branch on the base alone, and never decides a merge', (s) => {
  s.e.cb('tick');
  const main = s.e.git('--git-dir', s.gh.remote, 'rev-parse', 'main');
  s.e.cb('ci', 'run', 'demo.2', '--after', 'demo.1');
  s.e.cb('tick');
  const [asked] = s.gh.asked();
  assert.equal(asked!.ref, 'feat/two');
  // The branch holds the other's commits already: nothing is merged first.
  assert.deepEqual({ ...asked!.inputs, request: '' }, { base: main, request: '' });
  const head = s.there('feat/two')!;
  s.gh.run({ run: asked!.id, checked: { head, base: main }, jobs: [{ id: 10, name: 'build', result: 'passed', minutes: 5 }] });
  s.e.cb('tick');
  assert.match(check(s, 'demo.2'), new RegExp(`CI passed on it merged with main at ${main.slice(0, 12)} with demo\\.1's ${s.cut.slice(0, 12)} in it .*which does not stand in for the check before merging`));
});

onTwo('with a third task on top, the run is refused until the one in between holds what is asked about', (s) => {
  s.e.cb('task', 'add', 'demo', '--repo', s.e.repo, '--branch', 'feat/three', '--title', 'Task 3', '--brief', 'Go on.', '--after', 'demo.2');
  s.gh.createNumber(9);
  s.start(3).converge({ files: [{ file: 'three.md', text: '3\n' }] });
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  s.e.cb('tick');
  const refused = s.e.cbRaw({}, 'ci', 'run', 'demo.3', '--after', 'demo.1');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, new RegExp(`feat/three does not hold demo\\.1's ${next.slice(0, 12)} yet: demo\\.2 has to be rebased and pushed first`));
  assert.equal(s.gh.asked().length, 0);
  rebase(s, s.b, next, s.cut);
  s.e.cb('tick');
  s.e.cb('tick');
  assert.match(s.e.cbRaw({}, 'ci', 'run', 'demo.3', '--after', 'demo.1').out, /demo\.3 has to be rebased and pushed first/);
});

onTwo('what only Callboard checked below, as a journal close, does not stop the run, which names what it left out', (s) => {
  // As a journal's close carries over: the last commit below, checked by Callboard and not by a reviewer.
  const close = s.a.commit('one.md', '1, closed\n', 'Close the entry');
  s.a.submit();
  s.a.review('converged');
  exec(s.e, `UPDATE submissions SET carry = 'journal' WHERE commit_sha = '${close}'`);
  exec(s.e, "DELETE FROM stack_moves WHERE id = (SELECT MAX(id) FROM stack_moves WHERE task_id = 'demo.2') AND (SELECT COUNT(*) FROM stack_moves WHERE task_id = 'demo.2') > 1");
  s.e.cb('tick');
  assert.equal(s.there('feat/demo'), close);
  const said = s.e.cb('ci', 'run', 'demo.2', '--after', 'demo.1');
  assert.match(said, new RegExp(`with demo\\.1's ${s.cut.slice(0, 12)} in it, and without ${close.slice(0, 12)}, which only Callboard checked`));
  assert.doesNotMatch(logOf(s.e, 'demo.2'), new RegExp(`stand on demo\\.1's branch at ${close.slice(0, 10)}.*\\n.*stand on`));
});

runOnTwo();
