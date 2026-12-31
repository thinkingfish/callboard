// Recurring tasks with live sessions: a schedule with --start queues its run
// at the due time and starts it, the worker is briefed on the run (its
// window, its PR policy), records the PR its routine opened, and reports
// done; under auto-merge, Callboard merges the PR, bound to the head it
// read, and closes the task, so the next due time queues the next run. In a
// workspace whose lane is on, the run starts in the lane and its signals
// come through the lane's spool. The rest, with no session, is in
// test/cli-schedule.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bwrapStatus } from '../src/lanes.ts';
import { advance, agentDid, clockNow, fakeGh, ROOT, rows, setup, type Env } from './helpers.ts';
import { dueAfter, dueDate, parseCadence } from '../src/core/schedule.ts';

const bw = bwrapStatus();
const noBwrap = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : false;
const DAILY = parseCadence({ every: 'day', after: '06:00', tz: 'UTC' });
const REPORT = 'Ran the nightly routine; its PR is open.\n\nRun: the routine validated its output.\n';

/** Moves the clock just past the next due time, and returns it. */
function toNextDue(e: Env): number {
  const due = dueAfter(DAILY, clockNow(e));
  advance(e, due - clockNow(e) + 1000);
  return due;
}

const taskOf = (e: Env, name: string) => rows<{ task_id: string }>(e, 'SELECT r.task_id FROM schedule_runs r JOIN schedules s ON s.id = r.schedule_id WHERE s.name = ? ORDER BY r.due_at DESC', name)[0]?.task_id;

test('a schedule with --start starts its run; the worker records its PR and reports done, and under auto-merge Callboard merges the PR and closes the task', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    // It acts only on a briefing that says which run it is and how its PR is merged.
    worker: [{ match: 'Scheduled run: this task is a run of the schedule nightly \\(every day after 06:00 UTC\\), due [0-9-]+\\. Callboard queued it[\\s\\S]*Its pull request: Callboard merges the PR once you report done and its checks pass\\.', do: [{ say: 'running the routine' }, { pr: 'https://github.com/acme/demo/pull/21' }, { done: REPORT }] }],
  });
  e.cb('workspace', 'set', 'acme', '--fake', prof);
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Maintenance', '--repo', e.repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('config', 'set', 'pr-poll', '0');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Run the nightly routine for {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'nightly', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--start', '--pr', 'auto-merge');
  const head = e.git('rev-parse', 'main');

  const due = toNextDue(e);
  // The routine opens its PR from the run's branch.
  gh.pr(21, { head, checks: 'passing', headRef: `nightly-${dueDate(due, 'UTC')}` });
  e.cb('tick');
  const task = taskOf(e, 'nightly')!;
  assert.ok(task, 'the due time queued a run');
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'schedule' AND task_id = ? ORDER BY id DESC", task)[0]!.detail, /ops\.1\.worker: started/);
  assert.equal(rows<{ title: string }>(e, 'SELECT title FROM tasks WHERE id = ?', task)[0]!.title, `nightly (due ${dueDate(due, 'UTC')})`);
  await e.tickUntil('the worker reported done', () => agentDid(prof, 'done', { role: 'worker' }));

  await e.tickUntil('the task closed after the merge', () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NOT NULL', task).length);
  assert.deepEqual(gh.calls().filter((c) => c.startsWith('pr merge')), [`pr merge https://github.com/acme/demo/pull/21 --squash --match-head-commit ${head}`]);
  assert.equal(rows<{ outcome: string }>(e, 'SELECT outcome FROM tasks WHERE id = ?', task)[0]!.outcome, 'finished');
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM schedule_runs WHERE task_id = ?', task)[0]!.status, 'succeeded');
  assert.equal(e.sessions().length, 0, 'the close ended the worker');
  assert.match(e.cb('schedule', 'show', 'nightly'), /due [\d-]+: ops\.1 succeeded; Callboard merged its PR/);
});

test('in a workspace whose lane is on, a scheduled run starts in the lane, and its worker\'s report comes through the lane\'s spool', { skip: noBwrap }, async (t) => {
  const e = setup(t);
  const repo = join(e.dir, 'customer-repo');
  mkdirSync(repo);
  for (const a of [['init', '-q', '-b', 'main'], ['config', 'user.email', 'c@example.invalid'], ['config', 'user.name', 'C'], ['commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', a, { cwd: repo });
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: repo, stdio: 'pipe' });
  const prof = e.profile('customer', { worker: [{ match: 'Scheduled run: this task is a run of the schedule weekly', do: [{ done: REPORT }] }] });
  e.cb('workspace', 'set', 'customer', '--fake', prof);
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Work', '--repo', repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('pref', 'set', '--workspace', 'customer', 'lanes.enabled', 'on');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Run the routine for {{since}} to {{until}}.\n');
  e.cb('schedule', 'add', 'weekly', '--initiative', 'custwork', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--start');
  toNextDue(e);
  e.cb('tick');
  const task = taskOf(e, 'weekly')!;
  await e.tickUntil('the run reported done', () => rows(e, 'SELECT 1 FROM reports WHERE task_id = ?', task).length);
  const [l] = rows<{ id: number }>(e, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id DESC', `${task}.worker`);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-requested' AND detail LIKE ?", `L${l!.id} %`)[0]!.detail, /in workspace customer's lane/);
  assert.deepEqual(rows(e, 'SELECT reason FROM rejected_signals'), [], 'nothing from the lane was refused');
  // Under review, the finished run waits for the developer, and the schedule says it succeeded.
  assert.match(e.cb('attention'), new RegExp(`\\[finished\\] Customer Work · ${task.replace('.', '\\.')}`));
  assert.match(e.cb('schedule', 'list'), /last {2}due [\d-]+: custwork\.1 succeeded/);
});

test('in a lane, a run reads the whole of a last report too long for its brief, from the file the brief names', { skip: noBwrap }, async (t) => {
  const e = setup(t);
  const long = `${'A finding worth keeping. '.repeat(400)}\nTHE END OF THE REPORT\n`;
  const file = join(e.home, 'previous-reports', 'ops.2.md');
  const prof = e.profile('acme', {
    // The second run reports what it reads in the file, so its report shows that the lane has it.
    worker: [
      { match: 'none yet; this is the first', do: [{ done: long }] },
      { match: 'Scheduled run: this task is a run of the schedule nightly', do: [{ cb: ['done', '--task', '{task}', '--as', 'fake-worker', '--note-file', file] }] },
    ],
  });
  e.cb('workspace', 'set', 'acme', '--fake', prof);
  e.cb('initiative', 'add', 'ops', '--workspace', 'acme', '--name', 'Maintenance', '--repo', e.repo, '--delivery', 'on');
  e.cb('template', 'set', 'fakesolo', '--worker', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'lanes.enabled', 'on');
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, 'Go on from {{previous}}\n');
  e.cb('schedule', 'add', 'nightly', '--initiative', 'ops', '--every', 'day', '--after', '06:00', '--brief-file', brief, '--template', 'fakesolo', '--start', '--pr', 'auto-merge');
  toNextDue(e);
  e.cb('tick');
  await e.tickUntil('the first run closed', () => rows(e, "SELECT 1 FROM tasks WHERE id = 'ops.1' AND closed_at IS NOT NULL").length);
  toNextDue(e);
  e.cb('tick');
  await e.tickUntil('the second run reported', () => rows(e, "SELECT 1 FROM reports WHERE task_id = 'ops.2'").length);
  assert.equal(rows<{ text: string }>(e, "SELECT text FROM reports WHERE task_id = 'ops.2'")[0]!.text, long);
});
