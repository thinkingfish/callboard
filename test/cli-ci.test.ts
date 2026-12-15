// status's Check line reads CI from the PR's poll, with fake gh and no
// session: the head's GitHub Actions jobs, and what each CI check job's
// notice says it checked (src/core/ci.ts). CI's pass stands in for the check
// before merging only on the PR's head merged into its base as polled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, fakeGh, rows, setup, type Env, type FakeGh } from './helpers.ts';

/** demo.1 with a branch that declares a check command, its PR #4 recorded, and fake gh. */
function prTask(e: Env): { task: string; gh: FakeGh; head: string; main: string } {
  const gh = fakeGh(e);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('config', 'set', 'pr-poll', '0');
  e.git('checkout', '-qb', 'feat/demo');
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'node check.js' } }));
  writeFileSync(join(e.repo, 'check.js'), "console.log('suite ran');\n");
  e.git('add', '.');
  e.git('commit', '-qm', 'work');
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/4', '--as', 'claude-author');
  // GitHub's main, whose tip the poll reads as the PR's base.
  e.git('push', '-q', 'origin', 'main');
  return { task, gh, head: e.git('rev-parse', 'HEAD'), main: e.git('rev-parse', 'main') };
}

const checkLine = (e: Env) => /^ {4}Check {3}(.*)$/m.exec(e.cb('status'))?.[1] ?? '';
/** Main moves on GitHub to a new commit on top of it, and local main stays. */
function mainMoves(e: Env): string {
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'main moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${moved}:refs/heads/main`);
  return moved;
}
const annotationReads = (gh: FakeGh) => gh.calls().filter((c) => /^api repos\/acme\/demo\/check-runs\/\d+\/annotations$/.test(c));
const runReads = (gh: FakeGh) => gh.calls().filter((c) => /^api repos\/acme\/demo\/actions\/runs\/\d+$/.test(c));

test('status shows CI\'s run on the polled head beside the recorded check, and CI stands in for the check before merging only on the head and base as polled', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  const jobs = [{ id: 31, name: 'unit and CLI', result: 'passed' as const, minutes: 6 }, { id: 32, name: 'end-to-end', result: 'passed' as const, minutes: 14 }];
  gh.pr(4, { head, base: main, ci: { run: 9001, checked: { head, base: main }, jobs } });
  e.cb('tick');
  const line = checkLine(e);
  assert.match(line, new RegExp(`^${head.slice(0, 12)} \\(PR #4's head as polled at [^)]+\\): no check is recorded for it\\. The check before merging runs in full\\. `), 'the recorded check is shown as before');
  assert.ok(line.endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9001: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${main}.`), line);
  // The fixture's own lint and test jobs are not the CI check's: only CI's jobs are read.
  assert.deepEqual(annotationReads(gh).sort(), ['31', '32'].map((id) => `api repos/acme/demo/check-runs/${id}/annotations`));

  // The base moves on GitHub: CI's pass was on the old base, so it does not stand in, and its jobs are not read again.
  const moved = mainMoves(e);
  gh.pr(4, { head, base: moved, ci: { run: 9001, checked: { head, base: main }, jobs } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9001: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), not on its base as polled, main at ${moved.slice(0, 12)}, ` +
    'so it does not stand in for the check before merging; CI runs again on the PR\'s next push, merged with its base then.'), checkLine(e));
  assert.equal(annotationReads(gh).length, 2, 'a finished job\'s annotations are read once');
  assert.deepEqual(runReads(gh), ['api repos/acme/demo/actions/runs/9001'], 'an ended run is asked about once');
});

test('a repository whose check workflow runs one job of another name has CI stand in on that job', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  gh.pr(4, { head, base: main, ci: { run: 9020, checked: { head, base: main }, jobs: [{ id: 121, name: 'check', result: 'passed', minutes: 3 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9020: check passed in 3m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${main}.`), checkLine(e));
});

test('CI stands in when it ran on the base branch\'s tip as polled, though gh\'s baseRefOid still names the tip the PR opened on', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // Main moves on GitHub after the PR opened, and GitHub leaves the PR's baseRefOid where it was.
  const moved = mainMoves(e);
  const jobs = (a: number) => [{ id: a, name: 'unit and CLI', result: 'passed' as const, minutes: 6 }, { id: a + 1, name: 'end-to-end', result: 'passed' as const, minutes: 14 }];
  gh.pr(4, { head, base: main, ci: { run: 9007, checked: { head, base: moved }, jobs: jobs(91) } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${moved.slice(0, 12)} (run 9007: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${moved}.`), checkLine(e));

  // A run on the tip the PR opened on, which baseRefOid still names, was not on main as it is now.
  gh.pr(4, { head, base: main, ci: { run: 9008, checked: { head, base: main }, jobs: jobs(93) } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9008: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), not on its base as polled, main at ${moved.slice(0, 12)}, ` +
    'so it does not stand in for the check before merging; CI runs again on the PR\'s next push, merged with its base then.'), checkLine(e));
});

test('a PR into another branch than the task\'s base is judged on that branch\'s tip, and the lead confirms the PR still targets it', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // The PR targets release, which moves alone on GitHub; the task's base, main, stays.
  const release = e.git('commit-tree', '-p', 'main', '-m', 'release moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${release}:refs/heads/release`);
  const jobs = [{ id: 97, name: 'unit and CLI', result: 'passed' as const, minutes: 6 }, { id: 98, name: 'end-to-end', result: 'passed' as const, minutes: 14 }];
  gh.pr(4, { head, base: main, baseRef: 'release', ci: { run: 9010, checked: { head, base: release }, jobs } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with release at ${release.slice(0, 12)} (run 9010: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName release, and gh api repos/acme/demo/git/ref/heads/release --jq .object.sha must show ${release}.`), checkLine(e));
});

test('a branch whose name holds # is read and confirmed as itself, not as the branch its name starts with', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // release and release#1 both start at main; only release#1 moves, and CI ran on it there.
  e.git('push', '-q', 'origin', 'main:refs/heads/release');
  const moved = e.git('commit-tree', '-p', 'main', '-m', 'release#1 moves on', 'main^{tree}');
  e.git('push', '-q', 'origin', `${moved}:refs/heads/release#1`);
  const jobs = [{ id: 99, name: 'unit and CLI', result: 'passed' as const, minutes: 6 }, { id: 100, name: 'end-to-end', result: 'passed' as const, minutes: 14 }];
  gh.pr(4, { head, base: main, baseRef: 'release#1', ci: { run: 9011, checked: { head, base: moved }, jobs } });
  e.cb('tick');
  assert.ok(gh.calls().includes('api repos/acme/demo/git/ref/heads/release%231 --jq .object.sha'), gh.calls().filter((c) => c.includes('git/ref')).join('\n'));
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with release#1 at ${moved.slice(0, 12)} (run 9011: unit and CLI passed in 6m 00s, end-to-end passed in 14m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName release#1, and gh api repos/acme/demo/git/ref/heads/release%231 --jq .object.sha must show ${moved}.`), checkLine(e));
});

test('a poll that cannot read the base branch\'s tip fails as a whole, once, and never falls back on baseRefOid', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  gh.failRef('HTTP 502: Bad Gateway');
  gh.pr(4, { head, base: main, ci: { run: 9009, checked: { head, base: main }, jobs: [{ id: 95, name: 'unit and CLI', result: 'passed', minutes: 6 }, { id: 96, name: 'end-to-end', result: 'passed', minutes: 14 }] } });
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'pr-watch-failed'").map((r) => r.detail),
    ['PR #4: gh api\'s read of main\'s tip failed: HTTP 502: Bad Gateway; trying again in 1s, then less often'], 'reported once');
  assert.equal(checkLine(e), 'PR #4: its head and base are not polled yet, so nothing is reusable; the check before merging runs in full.', checkLine(e));
  gh.failRef(null);
  advance(e, 5_000);
  e.cb('tick');
  assert.match(checkLine(e), new RegExp(`CI passed on it merged with main at ${main.slice(0, 12)} .*, so it stands in for the check before merging`));
});

test('a CI run that fails, one still running, one cancelled, one with a job skipped, and one short of a job each say so, and none stands in for the check before merging', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  const checked = { head, base: main };

  // Running, before any job of the check has finished: what it checks is not read yet.
  gh.pr(4, { head, base: main, ci: { run: 9002, checked, jobs: [{ id: 41, name: 'unit and CLI', result: 'running' }, { id: 42, name: 'end-to-end', result: 'running' }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith('CI is running on this head (run 9002: unit and CLI running, end-to-end running); what it checks is read once a job finishes.'), checkLine(e));
  assert.ok(!annotationReads(gh).some((c) => /\/(41|42)\//.test(c)), 'a running job is not read');

  // One job finished: it names what the run checks, and the run is still running.
  gh.pr(4, { head, base: main, ci: { run: 9002, checked, jobs: [{ id: 41, name: 'unit and CLI', result: 'passed', minutes: 5 }, { id: 42, name: 'end-to-end', result: 'running' }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI is running on it merged with main at ${main.slice(0, 12)} (run 9002: unit and CLI passed in 5m 00s, end-to-end running).`), checkLine(e));

  gh.pr(4, { head, base: main, ci: { run: 9002, checked, jobs: [{ id: 41, name: 'unit and CLI', result: 'passed', minutes: 5 }, { id: 42, name: 'end-to-end', result: 'failed', minutes: 12 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI failed on it merged with main at ${main.slice(0, 12)} (run 9002: unit and CLI passed in 5m 00s, end-to-end failed in 12m 00s); gh run view 9002 --log-failed shows why.`), checkLine(e));

  gh.pr(4, { head, base: main, ci: { run: 9003, checked, jobs: [{ id: 51, name: 'unit and CLI', result: 'passed', minutes: 5 }, { id: 52, name: 'end-to-end', result: 'cancelled', minutes: 3 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI did not pass on it merged with main at ${main.slice(0, 12)} (run 9003: unit and CLI passed in 5m 00s, end-to-end cancelled in 3m 00s), so it does not stand in for the check before merging.`), checkLine(e));

  gh.pr(4, { head, base: main, ci: { run: 9005, checked, jobs: [{ id: 71, name: 'unit and CLI', result: 'passed', minutes: 5 }, { id: 72, name: 'end-to-end', result: 'skipped', minutes: 0 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI did not pass on it merged with main at ${main.slice(0, 12)} (run 9005: unit and CLI passed in 5m 00s, end-to-end skipped in 0s), so it does not stand in for the check before merging.`), checkLine(e));

  // A job that waits on another is not among the head's checks until it starts: the run has not ended.
  gh.pr(4, { head, base: main, ci: { run: 9006, checked, ended: false, jobs: [{ id: 81, name: 'unit and CLI', result: 'passed', minutes: 5 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} so far (run 9006: unit and CLI passed in 5m 00s), but run 9006 has not ended as last polled, and a job of it may yet start, so it does not stand in for the check before merging.`), checkLine(e));
});

test('a run whose jobs all finished before GitHub says it ended is asked about again on the next poll of an unchanged PR, and stands in once it ended', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  const ci = { run: 9021, checked: { head, base: main }, jobs: [{ id: 131, name: 'unit and CLI', result: 'passed' as const, minutes: 5 }, { id: 132, name: 'end-to-end', result: 'passed' as const, minutes: 9 }] };
  gh.pr(4, { head, base: main, ci: { ...ci, ended: false } });
  e.cb('tick');
  assert.match(checkLine(e), /but run 9021 has not ended as last polled, and a job of it may yet start, so it does not stand in/);
  // GitHub ends the run; nothing in the PR's checks changed.
  gh.pr(4, { head, base: main, ci });
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it merged with main at [0-9a-f]{12} \(run 9021: unit and CLI passed in 5m 00s, end-to-end passed in 9m 00s\), so it stands in/);
  assert.equal(runReads(gh).length, 2);
  assert.equal(annotationReads(gh).length, 2, 'the jobs\' annotations are not read again');
  e.cb('tick');
  assert.equal(runReads(gh).length, 2, 'once ended, the run is not asked about again');
  // gh refuses the read of a run's end: it is tried again, and the run does not stand in meanwhile.
  gh.failRun('HTTP 502: Bad Gateway');
  gh.pr(4, { head, base: main, ci: { ...ci, run: 9022, jobs: [{ id: 141, name: 'unit and CLI', result: 'passed', minutes: 5 }, { id: 142, name: 'end-to-end', result: 'passed', minutes: 9 }] } });
  e.cb('tick');
  assert.match(checkLine(e), /but run 9022 has not ended as last polled/);
  gh.failRun(null);
  e.cb('tick');
  assert.match(checkLine(e), /\(run 9022: .*\), so it stands in/);
});

test('a job whose annotations gh will not give is read again on the next poll of an unchanged PR, and CI does not stand in until it is read', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  const ci = { run: 9004, checked: { head, base: main }, jobs: [{ id: 61, name: 'unit and CLI', result: 'passed' as const, minutes: 5 }, { id: 62, name: 'end-to-end', result: 'passed' as const, minutes: 9 }] };
  gh.failAnnotations('HTTP 502: Bad Gateway');
  gh.pr(4, { head, base: main, ci });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on this head (run 9004: unit and CLI passed in 5m 00s, end-to-end passed in 9m 00s), but what unit and CLI checked is not read yet, and what end-to-end checked is not read yet, so it does not stand in for the check before merging.`), checkLine(e));
  gh.failAnnotations(null);
  // Nothing on GitHub changed: the next poll reads the jobs again all the same.
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it merged with main at [0-9a-f]{12} \(run 9004: unit and CLI passed in 5m 00s, end-to-end passed in 9m 00s\), so it stands in/);
  const reads = annotationReads(gh).length;
  e.cb('tick');
  assert.equal(annotationReads(gh).length, reads, 'once read, an unchanged PR\'s jobs are not read again');
});
