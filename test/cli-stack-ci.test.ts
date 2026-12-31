// callboard ci run --after within a stack: what is tested, and when the
// upper branch does not hold the version asked about (test/stack.ts sets the
// stack up).
import assert from 'node:assert/strict';
import { rows } from './helpers.ts';
import { logOf, merge, onTwo, rebase, runOnTwo, exec, type Two } from './stack.ts';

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
  assert.match(check(s, 'demo.2'), new RegExp(`CI passed on it merged with main at ${main.slice(0, 12)} with PR #7's ${s.cut.slice(0, 12)} in it .*which does not stand in for the check before merging`));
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

/** A PR as GitHub has it once its own run of CI passed, on the tip of the branch it merges into unless another commit is given. */
function passed(s: Two, n: number, headRef: string, baseRef: string, run: number, on = s.there(baseRef)!): void {
  const was = s.gh.view(n);
  const head = s.there(headRef)!;
  s.gh.pr(n, { head, headRef, baseRef, checks: 'passing', mergeable: 'MERGEABLE', ci: { run, checked: { head, base: on }, jobs: [{ id: run * 10, name: 'build', result: 'passed', minutes: 5 }] } });
  s.gh.set(n, { title: was.title, body: was.body, isDraft: was['isDraft'] ?? false });
}
const ticks = (s: Two, n = 4) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
const retests = (s: Two) => s.gh.asked().map((a) => [a.ref, a.inputs['base'], a.inputs['after'] ?? null]);
/** A commit on main that touches nothing of the stack. */
function mainMoves(s: Two): string {
  const git = (...a: string[]) => s.e.git('--git-dir', s.gh.remote, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a);
  const moved = git('commit-tree', '-p', 'main', '-m', 'Move', 'main^{tree}');
  git('update-ref', 'refs/heads/main', moved);
  return moved;
}

onTwo('CI tests the upper PR again by itself only once it is rebased onto the base of its task', (s) => {
  s.e.cb('answer', `Q${s.a.askPrBody().id}`, '--approve', '--ready');
  s.e.cb('answer', `Q${s.b.askPrBody().id}`, '--approve', '--ready');
  s.e.cb('pref', 'set', '--repo', s.e.repo, 'check.full', 'ci', '--because', 'CI is free here');
  passed(s, 7, 'feat/demo', 'main', 1);
  passed(s, 8, 'feat/two', 'feat/demo', 2);
  // As someone who marks it ready on GitHub: only where it merges keeps it back.
  s.gh.set(8, { isDraft: false });
  ticks(s);
  const moved = mainMoves(s);
  ticks(s);
  assert.deepEqual(retests(s), [['feat/demo', moved, null]], 'the lower one alone, and no second after it');
  // Not even where its own run tested an older commit of the branch below.
  passed(s, 8, 'feat/two', 'feat/demo', 3, s.e.git('rev-parse', `${s.cut}~1`));
  ticks(s);
  assert.equal(retests(s).length, 1);
  assert.match(check(s, 'demo.2'), /does not have CI test it again by itself while it merges into feat\/demo, not main/);

  const squash = merge(s, 7, 'feat/demo');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.deepEqual(retests(s).slice(1), [], 'none before the rebase');
  rebase(s, s.b, squash, s.cut);
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  assert.deepEqual(retests(s).slice(1), [], 'none while the new head has no run of its own yet');
  passed(s, 8, 'feat/two', 'main', 4);
  ticks(s);
  const again = mainMoves(s);
  ticks(s);
  assert.deepEqual(retests(s).slice(1), [['feat/two', again, null]]);
});

for (const branch of ['feat/two', 'feat/demo']) {
  onTwo(`${branch} is pushed over while a run within the stack is asked for: the request names what was checked, and is dropped`, (s) => {
    s.e.cb('tick');
    const [two, one] = [s.there('feat/two'), s.there('feat/demo')];
    // A commit that holds nothing of the stack.
    const other = mainMoves(s);
    s.gh.moveAfterRead(branch, other);
    const before = s.gh.calls().length;
    s.e.cb('ci', 'run', 'demo.2', '--after', 'demo.1');
    const reads = s.gh.calls().slice(before).filter((c) => /git\/ref\/heads\//.test(c));
    assert.equal(reads.length, 3, `each of feat/two, feat/demo and main once: ${reads.join('; ')}`);
    assert.equal(s.there(branch), other);
    const runs = () => rows<{ head: string; after_commit: string; after_head: string; outcome: string | null; why: string | null }>(s.e, 'SELECT head, after_commit, after_head, outcome, why FROM ci_runs');
    assert.deepEqual(runs().map((r) => [r.head, r.after_commit, r.after_head]), [[two, one, one]]);
    ticks(s, 2);
    assert.match(runs()[0]!.why ?? '', new RegExp(`${branch} moved`));
    assert.equal(runs()[0]!.outcome, 'cancelled');
  });
}

onTwo('a PR whose branch on GitHub is not its task\'s takes no run within the stack', (s) => {
  s.e.cb('tick');
  exec(s.e, "UPDATE prs SET head_ref = 'feat/other' WHERE task_id = 'demo.2'");
  const refused = s.e.cbRaw({}, 'ci', 'run', 'demo.2', '--after', 'demo.1');
  assert.notEqual(refused.status, 0);
  assert.match(refused.out, /PR #8 is from feat\/other, not demo\.2's branch feat\/two/);
});

runOnTwo();
