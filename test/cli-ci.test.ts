// status's Check line reads CI from the PR's poll, with fake gh and no
// session: the head's GitHub Actions jobs, and what each CI check job's
// notice says it checked (src/core/ci.ts). CI's pass stands in for the check
// before merging only on the PR's head merged into its base as polled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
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
const jobListReads = (gh: FakeGh) => gh.calls().filter((c) => /^api repos\/acme\/demo\/actions\/runs\/\d+\/jobs\?filter=all&per_page=100 --paginate --slurp$/.test(c));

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
    'so it does not stand in for the check before merging; CI runs again on the PR\'s next push, merged with its base then, or now if you ask: callboard ci run <task>.'), checkLine(e));
  assert.equal(annotationReads(gh).length, 2, 'a finished job\'s annotations are read once');
  assert.deepEqual(runReads(gh), ['api repos/acme/demo/actions/runs/9001'], 'an ended run is asked about once');
  assert.equal(jobListReads(gh).length, 1, 'and its jobs listed once');
});

test('a job of an ended run that the head\'s checks left out is read from the run\'s jobs, and the run stands in only once it named what it checked', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // deploy check waited on build, and was not among the head's checks when the poll read them.
  const ci = { run: 9030, checked: { head, base: main }, jobs: [{ id: 151, name: 'build', result: 'passed' as const, minutes: 3 }] };
  gh.pr(4, { head, base: main, ci: { ...ci, unlisted: [{ id: 152, name: 'deploy check', result: 'passed', minutes: 2, notice: false }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9030: build passed in 3m 00s, deploy check passed in 2m 00s), but deploy check names no commits it checked, so it does not stand in for the check before merging.`), checkLine(e));
  // A later run of the same head whose left-out job wrote its notice stands in.
  gh.pr(4, { head, base: main, ci: { ...ci, run: 9031, jobs: [{ id: 161, name: 'build', result: 'passed', minutes: 3 }], unlisted: [{ id: 162, name: 'deploy check', result: 'passed', minutes: 2 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9031: build passed in 3m 00s, deploy check passed in 2m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${main}.`), checkLine(e));
  assert.ok(annotationReads(gh).includes('api repos/acme/demo/check-runs/162/annotations'), 'the left-out job\'s notice is read');
  // Polled again with nothing changed, the left-out job is still the run's.
  e.cb('tick');
  assert.match(checkLine(e), /\(run 9031: build passed in 3m 00s, deploy check passed in 2m 00s\), so it stands in/);
});

test('a run run again in part counts each job no later attempt ran again: its notice still decides', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // Attempt 1's end-to-end failed and attempt 2 ran it alone; unit and CLI, which attempt 2 did not run, wrote no notice.
  const jobs = (a: number, notice?: false) => [{ id: a, name: 'unit and CLI', result: 'passed' as const, minutes: 5, ...(notice === false ? { notice } : {}) }, { id: a + 1, name: 'end-to-end', result: 'failed' as const, minutes: 9 }, { id: a + 2, name: 'end-to-end', result: 'passed' as const, minutes: 9, attempt: 2 }];
  gh.pr(4, { head, base: main, ci: { run: 9033, checked: { head, base: main }, conclusion: 'success', jobs: jobs(191, false) } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9033: unit and CLI passed in 5m 00s, end-to-end passed in 9m 00s), but unit and CLI names no commits it checked, so it does not stand in for the check before merging.`), checkLine(e));
  gh.pr(4, { head, base: main, ci: { run: 9034, checked: { head, base: main }, conclusion: 'success', jobs: jobs(201) } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI passed on it merged with main at ${main.slice(0, 12)} (run 9034: unit and CLI passed in 5m 00s, end-to-end passed in 9m 00s), so it stands in for the check before merging if both still hold when you merge: ` +
    `gh pr view 4 --json headRefOid,baseRefName must show headRefOid ${head} and baseRefName main, and gh api repos/acme/demo/git/ref/heads/main --jq .object.sha must show ${main}.`), checkLine(e));
});

test('a run whose partial re-run is unclear still does not stand in when a later poll rebuilds its jobs, until a later run is clear', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  // Two build jobs in attempt 1, one without a notice and one failed; attempt 2 ran one build again.
  const ci = { run: 9035, checked: { head, base: main }, conclusion: 'success', jobs: [
    { id: 211, name: 'build', result: 'passed' as const, minutes: 3, notice: false as const },
    { id: 212, name: 'build', result: 'failed' as const, minutes: 3 },
    { id: 213, name: 'build', result: 'passed' as const, minutes: 3, attempt: 2 },
  ] };
  const unclear = /CI's run 9035 on it merged with main at [0-9a-f]{12} was run again in part, and more than one of its jobs is named build, so which earlier job each later one replaced is unclear \(run 9035: build passed in 3m 00s\), and it does not stand in for the check before merging\.$/;
  gh.pr(4, { head, base: main, ci });
  e.cb('tick');
  assert.match(checkLine(e), unclear);
  // A review changes the PR, not its CI: the poll rebuilds the jobs from what it kept.
  gh.pr(4, { head, base: main, ci, review: 'APPROVED' });
  e.cb('tick');
  assert.match(checkLine(e), unclear);
  // A later run on the same head, both builds run again, is clear.
  gh.pr(4, { head, base: main, review: 'APPROVED', ci: { ...ci, run: 9036, jobs: [
    { id: 221, name: 'build', result: 'failed', minutes: 3 }, { id: 222, name: 'build', result: 'passed', minutes: 3 },
    { id: 223, name: 'build', result: 'passed', minutes: 3, attempt: 2 }, { id: 224, name: 'build', result: 'passed', minutes: 3, attempt: 2 },
  ] } });
  e.cb('tick');
  assert.match(checkLine(e), /\(run 9036: build passed in 3m 00s, build passed in 3m 00s\), so it stands in/);
});

test('a run that ended in failure does not stand in, though every job the head\'s checks show passed', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  gh.pr(4, { head, base: main, ci: { run: 9032, checked: { head, base: main }, conclusion: 'failure', jobs: [{ id: 171, name: 'check', result: 'passed', minutes: 3 }] } });
  e.cb('tick');
  assert.ok(checkLine(e).endsWith(`CI's run 9032 on it merged with main at ${main.slice(0, 12)} ended failure (run 9032: check passed in 3m 00s), so it does not stand in for the check before merging.`), checkLine(e));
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
    'so it does not stand in for the check before merging; CI runs again on the PR\'s next push, merged with its base then, or now if you ask: callboard ci run <task>.'), checkLine(e));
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
  assert.equal(jobListReads(gh).length, 1, 'a run\'s jobs are listed only once it ended');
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

test('a push that only changes the journal keeps CI\'s pass on the commit before it: the merge need not wait once that commit\'s own check passed, and waits again when main moves', (t) => {
  const e = setup(t);
  const { task, gh, head, main } = prTask(e);
  const jobs = [{ id: 31, name: 'build', result: 'passed' as const, minutes: 6 }];
  gh.pr(4, { head, base: main, ci: { run: 9001, checked: { head, base: main }, jobs } });
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it/);

  mkdirSync(join(e.repo, 'docs', 'journal'), { recursive: true });
  writeFileSync(join(e.repo, 'docs', 'journal', 'é.md'), '---\nstatus: shipped\n---\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'Close the entry');
  const close = e.git('rev-parse', 'HEAD');
  const running = [{ id: 41, name: 'build', result: 'running' as const }];
  gh.pr(4, { head: close, base: main, ci: { run: 9002, checked: { head: close, base: main }, jobs: running } });
  e.cb('tick');
  assert.match(checkLine(e), new RegExp(`The merge waits for CI: only the journal changed since ${head.slice(0, 12)}, which run 9001 passed on, but no check of it is recorded\\.`));
  e.cb('check', '--task', task);
  assert.match(checkLine(e), new RegExp(`The merge need not wait for CI on it: run 9001 passed on ${head.slice(0, 12)} merged with main at ${main.slice(0, 12)}, only the journal changed since, and \\\`npm run check\\\` passed on a clean tree`));

  // A later failed check of the commit is the one that counts.
  writeFileSync(join(e.repo, 'left.txt'), 'x\n');
  e.cbRaw({}, 'check', '--task', task);
  assert.match(checkLine(e), /The merge waits for CI: .* but its latest check ran on a tree that was not clean\./);

  const moved = mainMoves(e);
  gh.pr(4, { head: close, base: moved, ci: { run: 9002, checked: { head: close, base: main }, jobs: running } });
  e.cb('tick');
  assert.match(checkLine(e), new RegExp(`The merge waits for CI: .* but merged with main at ${main.slice(0, 12)}, not at ${moved.slice(0, 12)} as polled\\.`));

  // A push that changes code too waits as any other.
  e.git('rm', '-q', '--cached', 'check.js');
  e.git('commit', '-qm', 'More');
  gh.pr(4, { head: e.git('rev-parse', 'HEAD'), base: main, ci: { run: 9003, checked: { head: close, base: main }, jobs: [] } });
  e.cb('tick');
  assert.doesNotMatch(checkLine(e), /The merge/);
});

test('a check in parts that ended in success without one of them does not stand in, and with all of them does', (t) => {
  const e = setup(t);
  const { gh, head, main } = prTask(e);
  const parts = (run: number, n: number) => ({ run, checked: { head, base: main }, jobs: Array.from({ length: n }, (_, i) => ({ id: run * 10 + i, name: `tests (part ${i + 1} of 3)`, result: 'passed' as const, minutes: 4 })) });
  gh.pr(4, { head, base: main, ci: parts(9101, 2) });
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it merged with main at [0-9a-f]{12} \(run 9101: .*\), but no job of it is part 3 of 3, so it does not stand in for the check before merging\.$/);
  gh.pr(4, { head, base: main, ci: parts(9102, 3) });
  e.cb('tick');
  assert.match(checkLine(e), /\(run 9102: .*\), so it stands in/);
});

test('with check.full set to ci, the Check line says CI decides, where and since when, and how CI stands; it asks for no local full check, and says why when drafts are off', (t) => {
  const e = setup(t);
  const { task, gh, head, main } = prTask(e);
  gh.pr(4, { head, base: main });
  e.cb('tick');
  assert.match(checkLine(e), /The check before merging runs in full\.$/);
  assert.doesNotMatch(checkLine(e), /check\.full/);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.draft-at-convergence', 'on');
  e.cb('pref', 'set', '--repo', e.repo, 'check.full', 'ci', '--because', 'the secret reason');
  const decides = /^CI runs the full check here \(check\.full, repo github\.com\/acme\/demo, since \d{4}-\d\d-\d\d\)\. [0-9a-f]{12} \(PR #4's head as polled/;
  assert.match(checkLine(e), decides);
  assert.match(checkLine(e), /no check is recorded for it\. CI has not started on it as last polled\.$/);
  assert.doesNotMatch(checkLine(e), /check before merging runs|secret/);
  gh.pr(4, { head, base: main, ci: { run: 9001, checked: { head, base: main }, jobs: [{ id: 31, name: 'build', result: 'passed', minutes: 6 }] } });
  e.cb('tick');
  assert.match(checkLine(e), decides);
  assert.match(checkLine(e), /CI passed on it merged with main at .*, so it stands in for the check before merging if both still hold/);
  // CI's pass on an older base opens the PR body, and does not let the PR merge.
  mainMoves(e);
  e.cb('tick');
  assert.match(checkLine(e), /CI passed on it .*not on its base as polled, main at .*so it does not stand in for the check before merging/);
  e.cb('check', '--task', task);
  assert.match(checkLine(e), /`npm run check` passed on a clean tree .*may reuse this run|`npm run check` passed on a clean tree .*so that run does not stand in for CI's/);
  e.cb('pref', 'set', '--repo', e.repo, 'pr.draft-at-convergence', 'off');
  assert.match(checkLine(e), /^check\.full is ci \(repo github\.com\/acme\/demo\), but pr\.draft-at-convergence is off here, so no draft PR opens for CI to run on: this machine runs the full check\. /);
  assert.match(checkLine(e), /check before merging runs/);
});
