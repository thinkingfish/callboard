// callboard ci run: a run of CI asked for on a PR's branch, against its base
// as it is now or after another PR (src/cirun.ts), with fake gh and no
// session: what is sent, how a lost answer is settled, what counts as a pass,
// and that nothing starts a run by itself.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, clockNow, fakeGh, rows, setup, type Env, type FakeCiRun, type FakeGh } from './helpers.ts';

const MIN = 60_000;
interface Home { e: Env; gh: FakeGh; main: string; head: string; second: string; third: string }

/** demo.1, demo.2 and demo.3, each with a branch on GitHub and an open PR into main: #1, #2, #3. */
function home(t: TestContext, o: { here?: boolean; undeclared?: boolean } = {}): Home {
  const e = setup(t);
  if (!o.undeclared) {
    writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'true' } }));
    e.git('add', '.');
    e.git('commit', '-qm', 'Declare the check');
  }
  const gh = fakeGh(e, { here: o.here ?? true });
  const prof = e.profile('acme', {});
  basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '0');
  e.git('push', '-q', 'origin', 'main');
  const main = e.git('rev-parse', 'main');
  const heads = ['feat/demo', 'feat/two', 'feat/three'].map((branch, i) => {
    if (i) e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', branch, '--title', branch, '--brief', 'x');
    e.cb('assign', `demo.${i + 1}`, '--role', 'author', '--agent', `author-${i + 1}`, '--harness', 'fake', '--profile', prof);
    const head = e.git('commit-tree', '-p', main, '-m', branch, `${main}^{tree}`);
    e.git('push', '-q', 'origin', `${head}:refs/heads/${branch}`);
    e.git('branch', branch, head);
    e.cb('pr', '--task', `demo.${i + 1}`, '--url', `https://github.com/acme/demo/pull/${i + 1}`, '--as', `author-${i + 1}`);
    gh.pr(i + 1, { head, headRef: branch });
    return head;
  });
  e.cb('tick');
  return { e, gh, main, head: heads[0]!, second: heads[1]!, third: heads[2]! };
}

const checkLine = (e: Env, task = 'demo.1') => new RegExp(`▸ ${task.replace('.', '\\.')}[^▸]*?\\n {4}Check {3}(.*)$`, 'm').exec(e.cb('status'))?.[1] ?? '';
const outcomes = (e: Env) => rows<{ o: string | null }>(e, 'SELECT outcome AS o FROM ci_runs ORDER BY id').map((r) => r.o);
const dispatches = (gh: FakeGh) => gh.calls().filter((c) => /\/dispatches /.test(c)).length;
/** Main moves on GitHub to a new commit on top of it. */
function mainMoves(e: Env): string {
  const moved = e.git('commit-tree', '-p', 'main', '-m', `main moves on ${Math.random()}`, 'main^{tree}');
  e.git('push', '-q', 'origin', `+${moved}:refs/heads/main`);
  return moved;
}
/** Ends an asked run, its one job named and noticed so. */
const end = (gh: FakeGh, run: number, checked: FakeCiRun['checked'], result: 'passed' | 'failed' | 'cancelled' = 'passed') =>
  gh.run({ run, checked, jobs: [{ id: run * 10, name: 'build', result, minutes: 5 }] });
const T = 'f'.repeat(40);

test('after main moves, a run asked for tests the PR on the new main, and its pass stands in for the check before merging; nothing is pushed', (t) => {
  const { e, gh, main, head } = home(t);
  gh.pr(1, { head, headRef: 'feat/demo', ci: { run: 77, checked: { head, base: main }, jobs: [{ id: 5, name: 'build', result: 'passed', minutes: 5 }] } });
  const moved = mainMoves(e);
  e.cb('tick');
  assert.match(checkLine(e), /not on its base as polled, main at [0-9a-f]{12}, so it does not stand in .*; CI runs again on the PR's next push, merged with its base then, or now if you ask: callboard ci run <task>\.$/);
  const said = e.cb('ci', 'run', 'demo.1');
  assert.match(said, new RegExp(`demo\\.1: Callboard asks CI on its next pass to test ${head.slice(0, 12)} merged with main at ${moved.slice(0, 12)}`));
  assert.equal(dispatches(gh), 0, 'the watcher sends it');
  assert.match(checkLine(e), /CI is to run on it merged with main at [0-9a-f]{12}, as asked for at .*; Callboard has not sent the request yet\.$/);
  e.cb('tick');
  const [asked] = gh.asked();
  assert.equal(asked!.ref, 'feat/demo');
  assert.deepEqual({ ...asked!.inputs, request: '' }, { base: moved, request: '' });
  assert.match(asked!.inputs['request']!, /^cb-[0-9a-f]{16}$/);
  assert.match(checkLine(e), new RegExp(`CI is running on it merged with main at ${moved.slice(0, 12)} \\(run 9501, asked for at `));
  end(gh, 9501, { head, base: moved });
  e.cb('tick');
  assert.deepEqual(outcomes(e), ['passed']);
  assert.match(checkLine(e), new RegExp(`CI passed on it merged with main at ${moved.slice(0, 12)} \\(run 9501, asked for at [^:]+:[^:]+:[^:]+: build passed in 5m 00s\\), so it stands in for the check before merging if both still hold when you merge: .* must show ${moved}\\.$`));
  assert.doesNotMatch(checkLine(e), /run 77/, 'the older run no longer decides');
  assert.equal(gh.calls().filter((c) => /^(pr (create|edit|merge|ready))/.test(c)).length, 0);
  assert.equal(e.git('--git-dir', gh.remote, 'rev-parse', 'refs/heads/feat/demo'), head);
  assert.match(e.cb('log', 'demo.1'), /run 9501 of CI, asked for by the developer, passed on [0-9a-f]{12} merged with main at [0-9a-f]{12}/);
  // Main moves again: the pass is of another base.
  mainMoves(e);
  e.cb('tick');
  assert.doesNotMatch(checkLine(e), /so it stands in/);
});

test('where CI does not run the full check, nothing starts a run by itself: not a moved main, not a failed, cancelled, or lost request', (t) => {
  const { e, gh, main, head } = home(t);
  for (let i = 0; i < 3; i++) { mainMoves(e); e.cb('tick'); advance(e, 30 * MIN); }
  assert.equal(dispatches(gh), 0);
  e.git('push', '-q', 'origin', `+${main}:refs/heads/main`);
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  end(gh, 9501, undefined, 'failed');
  for (let i = 0; i < 4; i++) { e.cb('tick'); advance(e, 30 * MIN); }
  assert.deepEqual(outcomes(e), ['failed'], 'a merge that fails names no commits, and is a failure');
  assert.match(checkLine(e), /CI failed on it merged with main .*gh run view 9501 --repo acme\/demo --log-failed shows why/);
  assert.equal(dispatches(gh), 1);
  // Asked again, it is a new run, and the latest decides: a pass after the failure, then a failure after the pass.
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  end(gh, 9502, { head, base: main });
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it .*\(run 9502, .*so it stands in/);
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  assert.match(checkLine(e), /CI is running on it .*\(run 9503/);
  end(gh, 9503, { head, base: main }, 'failed');
  e.cb('tick');
  assert.match(checkLine(e), /CI failed on it .*\(run 9503/);
  assert.doesNotMatch(checkLine(e), /stands in/);
});

test('a run GitHub refuses never was: an earlier pass stands, and the line gives GitHub\'s reason', (t) => {
  const { e, gh, main, head } = home(t);
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  end(gh, 9501, { head, base: main });
  e.cb('tick');
  gh.failDispatch("gh: Workflow does not have 'workflow_dispatch' trigger (HTTP 422)");
  e.cb('ci', 'run', 'demo.1');
  for (let i = 0; i < 2; i++) { e.cb('tick'); advance(e, 10 * MIN); }
  assert.deepEqual(outcomes(e), ['passed', 'refused']);
  assert.match(checkLine(e), /CI passed on it .*\(run 9501, .*so it stands in.* GitHub refused to start the run of CI asked for at .*: gh: Workflow does not have 'workflow_dispatch' trigger \(HTTP 422\)\.$/);
  assert.equal(dispatches(gh), 2);
});

test('a pass counts only for the commits asked for: jobs that name another head, base, or commit before it make the run unreadable', (t) => {
  const { e, gh, main, head, second, third } = home(t);
  const ask = (...after: string[]) => { e.cb('ci', 'run', 'demo.1', ...after); e.cb('tick'); return gh.asked().at(-1)!.id; };
  end(gh, ask(), { head: third, base: main });
  e.cb('tick');
  end(gh, ask(), { head, base: third });
  e.cb('tick');
  end(gh, ask(), { head, base: main, after: second, tree: T });
  e.cb('tick');
  end(gh, ask('--after', 'demo.2'), { head, base: main });
  e.cb('tick');
  end(gh, ask('--after', 'demo.2'), { head, base: main, after: third, tree: T });
  e.cb('tick');
  assert.deepEqual(outcomes(e), Array(5).fill('unreadable'));
  assert.doesNotMatch(checkLine(e), /so it stands in/);
  assert.match(checkLine(e), /checked other commits than those asked for \(build\), so it does not stand in/);
});

test('the latest run decides by which run is newer, or when a rerun began, and not by when a job of it started', (t) => {
  const { e, gh, main, head, second } = home(t);
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  end(gh, 9501, { head, base: main }, 'failed');
  const at = (min: number) => new Date(clockNow(e) + min * MIN).toISOString();
  const [before, after, later] = [at(-10), at(3), at(20)];
  type Job = FakeCiRun['jobs'][number];
  const own = (run: number, jobs: Job[], o: Partial<FakeCiRun> = {}) => {
    gh.pr(1, { head, headRef: 'feat/demo', ci: { run, checked: { head, base: main }, attemptAt: before, jobs, ...o } });
    e.cb('tick');
  };
  const passed = (id: number, startedAt: string, o: Partial<Job> = {}): Job => ({ id, name: `job ${id % 10}`, result: 'passed', startedAt, ...o });
  // An older run, one of whose jobs waited for a runner until after the request's run failed.
  own(9400, [passed(1, before), passed(2, after)]);
  assert.match(checkLine(e), /CI failed on it .*\(run 9501, /);
  assert.doesNotMatch(checkLine(e), /stands in/);
  // The whole of that run tried again after the request: while it runs, and once it passed.
  own(9400, [passed(1, before), passed(2, after), { ...passed(11, later), result: 'running', attempt: 2 }, { ...passed(12, later), result: 'running', attempt: 2 }]);
  assert.match(checkLine(e), /CI is running on this head \(run 9400: /);
  own(9400, [passed(11, later, { attempt: 2 }), passed(12, later, { attempt: 2 })], { attemptAt: later });
  assert.match(checkLine(e), /CI passed on it .*\(run 9400: .*so it stands in/);
  // A newer run of the PR's own decides, unless it tested another base.
  own(9600, [{ ...passed(21, later), result: 'failed' }], { attemptAt: later });
  assert.match(checkLine(e), /CI failed on it .*\(run 9600: /);
  own(9601, [passed(31, later)], { attemptAt: later, checked: { head, base: second } });
  assert.match(checkLine(e), /CI failed on it .*\(run 9501, /, 'a newer run of another base says nothing of this one');
});

test('a run asked for that was started again before Callboard read it is ordered by its latest attempt, while it runs and once it ended', (t) => {
  const { e, gh, main, head } = home(t);
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  const at = (min: number) => new Date(clockNow(e) + min * MIN).toISOString();
  const [first, second, last] = [at(1), at(4), at(8)];
  const own = (run: number, job: number, attemptAt: string, attempt: number) =>
    gh.pr(1, { head, headRef: 'feat/demo', ci: { run, checked: { head, base: main }, attemptAt, jobs: [{ id: job, name: 'build', result: 'passed', startedAt: attemptAt, attempt }] } });
  const asked = (result: 'running' | 'failed') => gh.run({ run: 9501, checked: { head, base: main }, attemptAt: second, jobs: [{ id: 95012, name: 'build', result, startedAt: second, attempt: 2 }] });
  // The PR's own run was started again and passed; then the one asked for was started again.
  own(9400, 2, first, 2);
  asked('running');
  e.cb('tick');
  assert.match(checkLine(e), /CI is running on it .*\(run 9501, /);
  asked('failed');
  e.cb('tick');
  assert.match(checkLine(e), /CI failed on it .*\(run 9501, /);
  // A run of the PR's own with a larger id, but begun before that attempt; and one begun after it.
  own(9600, 3, first, 1);
  e.cb('tick');
  assert.match(checkLine(e), /CI failed on it .*\(run 9501, /);
  own(9601, 4, last, 1);
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it .*\(run 9601: /);
});

test('a schedule\'s solo task shows the run asked for on its PR, though it has no Check line otherwise', (t) => {
  const { e, gh, main } = home(t);
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Do the chore.\n');
  e.cb('schedule', 'add', 'chore', '--initiative', 'demo', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--pr', 'auto-merge');
  advance(e, 25 * 60 * MIN);
  e.cb('tick');
  const { id, branch } = rows<{ id: string; branch: string }>(e, "SELECT id, branch FROM tasks WHERE id NOT IN ('demo.1', 'demo.2', 'demo.3')")[0]!;
  const head = e.git('commit-tree', '-p', main, '-m', 'solo', `${main}^{tree}`);
  e.git('push', '-q', 'origin', `${head}:refs/heads/${branch}`);
  e.cb('pr', '--task', id, '--url', 'https://github.com/acme/demo/pull/4', '--as', 'fake-worker');
  gh.pr(4, { head, headRef: branch });
  e.cb('tick');
  assert.equal(checkLine(e, id), '');
  e.cb('ci', 'run', id);
  e.cb('tick');
  assert.match(checkLine(e, id), /CI is running on it merged with main at [0-9a-f]{12} \(run 9501, /);
  end(gh, 9501, { head, base: main });
  e.cb('tick');
  assert.match(checkLine(e, id), /CI passed on it merged with main at [0-9a-f]{12} \(run 9501, .*so it stands in/);
});

test('a run whose answer was lost is found behind more than a page of newer ones', (t) => {
  const { e, gh } = home(t);
  gh.failDispatch('gh: Server Error (HTTP 502)', { after: true });
  gh.failRuns('gh: Server Error (HTTP 502)');
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  gh.addAsked(120, 'feat/demo');
  gh.failRuns(null);
  advance(e, 6 * MIN);
  e.cb('tick');
  assert.deepEqual(rows<{ run: string | null }>(e, 'SELECT run FROM ci_runs').map((r) => r.run), ['9501']);
  assert.equal(dispatches(gh), 1);
});

test('a stacked run merges the other PR\'s head first, and its pass is only reported', (t) => {
  const { e, gh, main, head, second } = home(t);
  e.cb('ci', 'run', 'demo.1', '--after', 'demo.2');
  e.cb('tick');
  assert.deepEqual({ ...gh.asked()[0]!.inputs, request: '' }, { base: main, after: second, request: '' });
  end(gh, 9501, { head, base: main, after: second, tree: T });
  e.cb('tick');
  assert.deepEqual(rows<{ t: string }>(e, 'SELECT after_tree AS t FROM ci_runs').map((r) => r.t), [T]);
  assert.deepEqual(outcomes(e), ['passed']);
  assert.match(checkLine(e), new RegExp(`CI passed on it merged with main at ${main.slice(0, 12)} after PR #2's ${second.slice(0, 12)} \\(run 9501`));
  assert.match(checkLine(e), /which does not stand in for the check before merging\.$/);
  assert.doesNotMatch(checkLine(e), /so it stands in/);
});

test('an answer that is lost is settled by the request\'s ID, and an ordinary and a stacked run on one head are never taken for each other', (t) => {
  const { e, gh, main, head, second } = home(t);
  gh.failDispatch('gh: Server Error (HTTP 502)', { after: true });
  e.cb('ci', 'run', 'demo.1');
  e.cb('ci', 'run', 'demo.1', '--after', 'demo.2');
  e.cb('tick');
  gh.failDispatch(null);
  e.cb('tick');
  const found = rows<{ request: string; run: string; after_commit: string | null }>(e, 'SELECT request, run, after_commit FROM ci_runs ORDER BY id');
  assert.deepEqual(found.map((r) => gh.asked().find((a) => a.inputs['request'] === r.request)!.id), found.map((r) => Number(r.run)));
  assert.deepEqual(found.map((r) => r.after_commit), [null, second]);
  assert.equal(dispatches(gh), 2, 'neither is asked for again');
  end(gh, Number(found[1]!.run), { head, base: main, after: second, tree: T });
  end(gh, Number(found[0]!.run), { head, base: main }, 'failed');
  e.cb('tick');
  assert.deepEqual(outcomes(e), ['failed', 'passed']);
  assert.match(checkLine(e), /^.*CI failed on it merged with main at [0-9a-f]{12} \(/);
});

test('a request whose watcher and call died is found by its ID', async (t) => {
  const { e, gh } = home(t, { here: false });
  gh.lose('dispatch');
  e.cb('ci', 'run', 'demo.1');
  await e.tickUntil('the run to be found', () => rows(e, 'SELECT 1 FROM ci_runs WHERE run IS NOT NULL').length === 1);
  assert.deepEqual(rows<{ run: string }>(e, 'SELECT run FROM ci_runs').map((r) => r.run), ['9501']);
  assert.equal(dispatches(gh), 1);
});

test('a request with no run listed after 5 minutes is made once more under a new ID, and then given up as lost', (t) => {
  const { e, gh } = home(t);
  gh.failDispatch('error connecting to api.github.com');
  e.cb('ci', 'run', 'demo.1');
  e.cb('tick');
  advance(e, 4 * MIN);
  e.cb('tick');
  assert.equal(dispatches(gh), 1, 'not before 5 minutes');
  // A list GitHub does not give says nothing of the run.
  gh.failRuns('gh: Server Error (HTTP 502)');
  advance(e, 2 * MIN);
  e.cb('tick');
  assert.equal(dispatches(gh), 1);
  assert.match(checkLine(e), /gh cannot say: gh: Server Error/);
  gh.failRuns(null);
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(outcomes(e), ['lost', null]);
  assert.equal(dispatches(gh), 2);
  const ids = rows<{ request: string }>(e, 'SELECT request FROM ci_runs ORDER BY id').map((r) => r.request);
  assert.notEqual(ids[0], ids[1]);
  for (let i = 0; i < 4; i++) { advance(e, 6 * MIN); e.cb('tick'); }
  assert.deepEqual(outcomes(e), ['lost', 'lost']);
  assert.equal(dispatches(gh), 2, 'never a third');
  assert.match(checkLine(e), /The run of CI asked for at .* could not be found on GitHub, .*so it does not stand in .*; to ask again: callboard ci run demo\.1\.$/);
});

test('a run asked for shows on the Check line of a repository that declares no check command, which has none otherwise', (t) => {
  const { e } = home(t, { undeclared: true });
  assert.equal(checkLine(e), '');
  e.cb('ci', 'run', 'demo.1');
  assert.match(checkLine(e), /CI is to run on it merged with main/);
});

test('at most two of Callboard\'s runs are in progress in a repository', (t) => {
  const { e, gh, main, head } = home(t);
  for (const n of [1, 2, 3]) e.cb('ci', 'run', `demo.${n}`);
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(gh.asked().map((a) => a.ref), ['feat/demo', 'feat/two']);
  end(gh, 9501, { head, base: main });
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(gh.asked().map((a) => a.ref), ['feat/demo', 'feat/two', 'feat/three']);
});

test('a request whose base or head moved is dropped before it is sent, and its run cancelled after; one whose PR closed too', (t) => {
  const { e, gh, main, head } = home(t);
  for (const n of [1, 2, 3]) e.cb('ci', 'run', `demo.${n}`);
  e.cb('tick');
  // demo.3 waits for a place; its head moves.
  const pushed = e.git('commit-tree', '-p', main, '-m', 'more', `${main}^{tree}`);
  gh.pr(3, { head: pushed, headRef: 'feat/three' });
  gh.set(2, { state: 'CLOSED' });
  const cancels = () => gh.calls().filter((c) => /\/cancel /.test(c)).map((c) => /runs\/(\d+)/.exec(c)![1]);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(cancels(), ['9502']);
  assert.deepEqual(outcomes(e), [null, 'cancelled', 'cancelled']);
  assert.equal(gh.asked().length, 2);
  mainMoves(e);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(cancels(), ['9502', '9501']);
  assert.deepEqual(outcomes(e), ['cancelled', 'cancelled', 'cancelled']);
  assert.match(e.cb('log', 'demo.1'), /main moved/);
  assert.ok(head);
});

test('ci run says why it asks for nothing: no PR, one that is closed, a fork\'s, one into another branch, itself, or a request under way', (t) => {
  const { e, gh } = home(t);
  const no = (want: RegExp, ...args: string[]) => {
    const r = e.cbRaw({}, 'ci', ...args);
    assert.notEqual(r.status, 0, args.join(' '));
    assert.match(r.out, want);
  };
  no(/usage: ci run <task> \[--after <task>\]/);
  no(/usage: ci run <task> \[--after <task>\]/, 'run');
  no(/no task demo\.9/, 'run', 'demo.9');
  no(/no task demo\.9/, 'run', 'demo.1', '--after', 'demo.9');
  no(/demo\.1 cannot be merged before itself/, 'run', 'demo.1', '--after', 'demo.1');
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/none', '--title', 'None', '--brief', 'x');
  no(/demo\.4 has no PR on record/, 'run', 'demo.4');
  gh.pr(2, { head: '@refs/heads/feat/two', headRef: 'feat/two', headRepo: 'someone/demo' });
  gh.pr(3, { head: '@refs/heads/feat/three', headRef: 'feat/three', baseRef: 'release' });
  e.git('push', '-q', 'origin', 'main:refs/heads/release');
  e.cb('tick');
  no(/PR #2 is from a fork \(someone\/demo\), and GitHub starts such a run only on a branch of acme\/demo/, 'run', 'demo.2');
  no(/PR #3 merges into release, and PR #1 into main/, 'run', 'demo.1', '--after', 'demo.3');
  gh.pr(3, { head: '@refs/heads/feat/three', headRef: 'feat/three' });
  e.cb('ci', 'run', 'demo.1');
  no(/demo\.1: this run is under way already, asked for at /, 'run', 'demo.1');
  gh.set(1, { state: 'CLOSED' });
  e.cb('tick');
  no(/PR #1 is closed/, 'run', 'demo.1');
  gh.set(1, { state: 'OPEN' });
  advance(e, 11 * MIN);
  e.cb('tick');
  gh.failRef('gh: Server Error (HTTP 502)');
  no(/gh: Server Error/, 'run', 'demo.1', '--after', 'demo.3');
  assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 1);
});

test('a lead asks under a converged delegation that covers every task it names; another agent and a session with none cannot', (t) => {
  const { e } = home(t);
  assert.match(e.cbRaw({}, 'ci', 'run', 'demo.1', '--as', 'lead').out, /holds no converged delegation for demo\.1/);
  e.cb('initiative', 'add', 'other', '--workspace', 'acme', '--name', 'Other', '--goal', 'g', '--repo', e.repo, '--delivery', 'off');
  e.cb('task', 'add', 'other', '--repo', e.repo, '--branch', 'feat/other', '--title', 'Other', '--brief', 'x');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  assert.match(e.cbRaw({}, 'ci', 'run', 'demo.1', '--after', 'other.1', '--as', 'lead').out, /holds no converged delegation for other\.1/);
  for (const twice of [['--after=demo.2', '--after=other.1'], ['--after', 'demo.2', '--after=other.1'], ['--after=other.1', '--after=demo.2']]) {
    const r = e.cbRaw({}, 'ci', 'run', 'demo.1', ...twice, '--as', 'lead');
    assert.notEqual(r.status, 0, twice.join(' '));
    assert.match(r.out, /usage: ci run <task>/);
  }
  e.cb('ci', 'run', 'demo.1', '--after', 'demo.2', '--as', 'lead');
  assert.deepEqual(rows<{ by: string }>(e, 'SELECT asked_by AS by FROM ci_runs').map((r) => r.by), ['lead']);
  assert.match(e.cb('log', 'demo.1'), /by lead under delegation \(converged\)/);
});
