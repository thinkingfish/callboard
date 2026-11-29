// callboard ack and close on several tasks at once and with --all, and the
// "already happened" replies of ack, answer, answered, release, and verdict.
// Tasks converge through a reviewer recorded with callboard assign, so most
// of these tests start no session.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, basicInitiative, rows, setup, typeInto, waitForScreen, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, ini: string, branch: string, converge = true): string {
  const out = e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  e.cb('assign', id, '--role', 'reviewer', '--agent', `rev-${ini}`, '--harness', 'codex', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', `rev-${ini}`, '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

/** Client acme with initiative demo (demo.1 left unconverged), and client beta with initiative other. */
function twoClients(e: Env): void {
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--client', 'beta', '--name', 'Initiative other', '--repo', e.repo);
}

const HHMM = '\\d\\d:\\d\\d';

test('ack and close several tasks: an ineligible one gets its own error line and the rest go through', () => {
  const e = setup();
  envs.push(e);
  twoClients(e);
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
  assert.match(e.cbRaw({}, 'close', 'demo.2', '--client', 'acme').out, /--client and --initiative go with --all/);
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

test('--all with --client and --initiative across two clients; attention suggests ack --all', () => {
  const e = setup();
  envs.push(e);
  twoClients(e);
  addTask(e, 'demo', 'feat/two');
  addTask(e, 'demo', 'feat/three');
  const o1 = addTask(e, 'other', 'feat/o1');
  addTask(e, 'other', 'feat/o2', false);
  e.cb('tick');

  const att = e.cb('attention');
  assert.equal((att.match(/\[converged\]/g) ?? []).length, 3);
  assert.match(att, /→ callboard ack demo\.2, or all 3 at once: callboard ack --all\n/);
  assert.match(e.cb('attention', '--client', 'acme'), /→ callboard ack demo\.3, or all 2 at once: callboard ack --all --client acme\n/);
  const beta = e.cb('attention', '--client', 'beta');
  assert.match(beta, /→ callboard ack other\.1\n/);
  assert.doesNotMatch(beta, /--all/, 'one [converged] item: no --all suggestion');

  const acked = e.cb('ack', '--all', '--client', 'acme');
  assert.match(acked, /demo\.2: convergence at round 1 acknowledged/);
  assert.match(acked, /demo\.3: convergence at round 1 acknowledged/);
  assert.match(acked, /acknowledged 2 tasks\n$/);
  assert.doesNotMatch(acked, /other\./);
  assert.deepEqual(rows<{ task_id: string }>(e, 'SELECT task_id FROM acks ORDER BY task_id').map((x) => x.task_id), ['demo.2', 'demo.3']);
  const none = e.cbRaw({}, 'ack', '--all', '--client', 'acme');
  assert.equal(none.status, 0);
  assert.match(none.out, /nothing to acknowledge: no converged or finished task in client acme is waiting for an ack/);
  assert.match(e.cbRaw({}, 'ack', '--all', '--initiative', 'nosuch').out, /no initiative nosuch/);
  assert.match(e.cb('ack', '--all', '--initiative', 'other'), /other\.1: convergence at round 1 acknowledged\nacknowledged 1 task\n$/);
  assert.doesNotMatch(e.cb('attention'), /\[converged\]/);

  // close --all --client beta closes only beta's converged task, never its unconverged one.
  const closed = e.cb('close', '--all', '--client', 'beta', '--yes');
  assert.match(closed, /close --all would close 1 task in client beta:\n  other\.1  Task on feat\/o1: converged at round 1 \(commit [0-9a-f]{10}\)\n    other\.1\.reviewer \(rev-other, codex\): external session; left alone/);
  assert.match(closed, /other\.1 closed as converged \(round 1 acknowledged\)\n/);
  assert.match(closed, /closed 1 task\n$/);
  assert.deepEqual(rows<{ id: string }>(e, 'SELECT id FROM tasks WHERE closed_at IS NOT NULL').map((x) => x.id), [o1]);
  assert.match(e.cb('close', '--all', '--client', 'beta', '--yes'), /nothing to close: no open task in client beta has converged or finished/);
});

const atPrompt = (s: string) => s.trimEnd().endsWith('\n❯') && !/esc to interrupt/.test(s);

test('close --all lists sessions and worktrees, refuses without --yes when no terminal is attached, and asks on one', () => {
  const e = setup();
  envs.push(e);
  // demo.1 has a launched author and an external reviewer that converges it.
  const task = basicInitiative(e, { profileDir: e.profile('acme', { author: [] }) });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'their-reviewer', '--harness', 'codex', '--profile', e.dir);
  e.cb('start', task);
  e.tickUntil(() => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.author' AND state = 'idle'").length === 1, 30000);
  const { adapter_ref: ref, worktree } = rows<{ adapter_ref: string; worktree: string }>(e, "SELECT adapter_ref, worktree FROM participants WHERE id = 'demo.1.author'")[0]!;
  waitForScreen(ref, atPrompt);
  e.git('review-note', '--as', 'their-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/demo', '-m', 'Nothing actionable.');
  addTask(e, 'demo', 'feat/two');

  const r = e.cbRaw({}, 'close', '--all');
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /close --all would close 2 tasks:/);
  assert.match(r.out, new RegExp(`demo\\.1\\.author \\(fake-author, fake, ${ref}\\): session ends with /exit; left running if it has not exited within 15s`));
  assert.match(r.out, new RegExp(`worktree ${worktree}: removed if the session ends \\(clean; [0-9a-f]{10} is merged into main\\)`));
  assert.match(r.out, /demo\.1\.reviewer \(their-reviewer, codex\): external session; left alone, with its worktree/);
  assert.match(r.out, /demo\.2  Task on feat\/two: converged at round 1/);
  assert.match(r.out, /close --all needs --yes when no terminal is attached; nothing was closed/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0);
  assert.equal(e.sessions().length, 1);
  assert.match(e.cbRaw({}, 'close', '--all', '--force').out, /session ends with \/exit; killed with --force if it has not exited within 15s/);

  // A session typed into is not ready to exit: the preview says it would be refused, or killed under --force.
  typeInto(ref, 'are you there?');
  waitForScreen(ref, (s) => atPrompt(s) && /● ready/.test(s));
  e.cb('tick');
  const held = e.cbRaw({}, 'close', '--all');
  assert.match(held.out, new RegExp(`demo\\.1\\.author \\([^)]*\\): not ready to exit \\(fake-author was typed into at .*callboard release demo\\.1\\.author\\); the close of demo\\.1 is refused unless it changes`));
  assert.match(held.out, new RegExp(`worktree ${worktree}: kept while demo\\.1\\.author's session runs`));
  assert.match(held.out, /refused if closed now: demo\.1\.author .*is not ready to exit/);
  const forced = e.cbRaw({}, 'close', '--all', '--force');
  assert.equal(forced.status, 2, forced.out);
  assert.match(forced.out, new RegExp(`demo\\.1\\.author \\([^)]*\\): killed with --force without /exit \\(fake-author was typed into at`));
  assert.match(forced.out, new RegExp(`worktree ${worktree}: removed if the session ends`));
  assert.doesNotMatch(forced.out, /refused if closed now/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0, 'nothing closed without --yes');
  e.cb('release', 'demo.1.author');

  // On a terminal it asks; anything but yes closes nothing.
  const onTty = (answer: string) => {
    const cmd = `${join(ROOT, 'bin', 'callboard')} close --all --initiative demo`;
    const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_HOME: e.home };
    for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete env[k];
    const s = spawnSync('script', ['-qec', cmd, '/dev/null'], { input: `${answer}\n`, env, encoding: 'utf8' });
    return { status: s.status, out: s.stdout + s.stderr };
  };
  const no = onTty('n');
  assert.equal(no.status, 2, no.out);
  assert.match(no.out, /Close these 2 tasks\? \[y\/N\]/);
  assert.match(no.out, /not confirmed; nothing was closed/);
  assert.equal(rows(e, 'SELECT 1 FROM tasks WHERE closed_at IS NOT NULL').length, 0);

  const yes = onTty('y');
  assert.equal(yes.status, 0, yes.out);
  assert.match(yes.out, /demo\.1 closed as converged \(round 1 acknowledged\)/);
  assert.match(yes.out, /demo\.1\.author \([^)]*\): \/exit typed; SessionEnd hook after/);
  assert.match(yes.out, /demo\.2 closed as converged/);
  assert.match(yes.out, /closed 2 tasks/);
  assert.equal(e.sessions().length, 0);
  assert.ok(!existsSync(worktree));
});

test('repeating answer, answered, release, or verdict says what already happened and when', () => {
  const e = setup();
  envs.push(e);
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
