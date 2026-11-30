// Delegations: the developer lets a named agent take some developer actions.
// Attention lists the items those actions answer under Delegated, not as the
// developer's, until they go quiet; the delegate acts with --as, or under its
// own agent name from a session Callboard launched, and every action records
// who took it. Tasks converge through a reviewer recorded with callboard
// assign, so no session starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, ini: string, branch: string, converge = true): string {
  const out = e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  e.cb('assign', id, '--role', 'reviewer', '--agent', `rev-${ini}`, '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', id, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', `rev-${ini}`, '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

/** The developer's part of attention, before the Delegated section. */
const yours = (att: string) => att.split('\nDelegated (')[0]!;
const delegatedPart = (att: string) => att.split('\nDelegated (')[1] ?? '';

test('a converged task delegated to claude-lead is listed under Delegated, and only the author\'s PR-body question counts', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const task = addTask(e, 'demo', 'feat/two');
  e.cb('tick');
  assert.match(yours(e.cb('attention')), /1\. \[converged\] Initiative demo · demo\.2/, 'before any delegation, the developer acks it');

  const added = e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready,own-holds,cleanup', '--initiative', 'demo');
  assert.match(added, /claude-lead now handles converged, ready, own-holds, cleanup for initiative demo/);
  assert.match(added, /Never delegated: delivery on\|off/);
  assert.match(e.cb('log', task, '-n', '1').concat(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'delegation'").map((r) => r.detail).join('\n')),
    /developer delegated converged, ready, own-holds, cleanup to claude-lead for initiative demo/);

  let att = e.cb('attention');
  assert.match(yours(att), /^Nothing needs your attention\./);
  assert.match(att, /Delegated \(1 item, not counted as yours; each comes back to you after 30 min with no status update\):/);
  assert.match(delegatedPart(att), /- \[converged\] Initiative demo · demo\.2 · .* · delegated to claude-lead\n {3}claude-lead has posted no status yet/);

  // The delegate's status line.
  assert.match(e.cb('note', task, 'drafting the PR body', '--as', 'claude-lead'), /demo\.2: status from claude-lead recorded/);
  att = e.cb('attention');
  assert.match(delegatedPart(att), /delegated to claude-lead\n {3}claude-lead: "drafting the PR body" \(\d+s ago\)/);
  assert.match(e.cb('status'), /Delegate claude-lead \(converged, ready, own-holds, cleanup\): "drafting the PR body", \d+s ago/);

  // The author asks for the PR body's approval: that is the one item that is the developer's.
  e.cb('ask', '--task', task, 'Approve the PR body in pr-body.md?', '--as', 'claude-author');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(yours(att), /^1\. \[decision\] Initiative demo · demo\.2 · .*\n {3}Q1 from claude-author \(author, claude, .*\), blocking task demo\.2 "Task on feat\/two": Approve the PR body in pr-body\.md\?/);
  assert.doesNotMatch(yours(att), /\n2\. /, 'only the question counts');
  // While the question is open the task is held on it, so its [converged] item steps aside; the delegate stays on the task.
  assert.doesNotMatch(att, /\[converged\]/);
  assert.match(e.cb('status'), /Delegate claude-lead \(converged, ready, own-holds, cleanup\): "drafting the PR body"/);
  e.cb('answer', 'Q1', 'Approved.');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(yours(att), /^Nothing needs your attention\./);
  assert.match(delegatedPart(att), /\[converged\] Initiative demo · demo\.2/);

  // The note does not answer for the delegate forever: with no update for delegate-stale minutes, it is the developer's again.
  e.cb('config', 'set', 'delegate-stale', '0.001');
  att = e.cb('attention');
  assert.match(yours(att), /1\. \[converged\] Initiative demo · demo\.2 · .* · delegated to claude-lead, no update for \d+ min\n {3}claude-lead: "drafting the PR body"/);
  assert.doesNotMatch(att, /\nDelegated \(/);
  assert.match(e.cb('config', 'show'), /delegate-stale 0\.001 min/);
});

test('an author\'s pr-body question is the developer\'s, even when the converged follow-up is delegated', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const task = addTask(e, 'demo', 'feat/two');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready,own-holds,cleanup', '--initiative', 'demo');
  const body = join(e.dir, 'pr-body.md');
  writeFileSync(body, '# Delegations\n\nThe body.\n');
  e.cb('ask', '--task', task, '--kind', 'pr-body', '--file', body, 'Approve this PR body?', '--as', 'claude-author');
  e.cb('tick');
  const att = e.cb('attention');
  assert.match(yours(att), /^1\. \[decision\] Initiative demo · demo\.2 · [^\n]*\n {3}Q1 from claude-author [^\n]*Approve this PR body\? \(the body to approve: /);
  assert.doesNotMatch(yours(att).split('\n')[0]!, /delegated/);
  assert.doesNotMatch(att, /\nDelegated \(/);
  // Never answered under a delegation.
  const r = e.cbRaw({}, 'answer', 'Q1', '--approve', '--as', 'claude-lead');
  assert.equal(r.status, 2);
  assert.match(r.out, /answering a task's question stays the developer's/);
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length, 1);
});

test('a delegate acts only where a delegation covers it, and never on what stays the developer\'s', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const two = addTask(e, 'demo', 'feat/two');
  // Queued behind demo.1, which is open with no work, so it is not [ready]; later it waits for demo.2 instead.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/next', '--title', 'Next task', '--after', 'demo.1');
  const next = 'demo.3';
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready,own-holds,cleanup', '--initiative', 'demo');
  e.cb('ask', '--task', two, 'A question?', '--as', 'claude-author');
  e.cb('tick');

  // Never delegable, whatever the delegation names.
  for (const argv of [['delivery', 'on', 'demo'], ['answer', 'Q1', 'yes'], ['answered', 'Q1'], ['verdict', two, '1', 'converged'],
    ['client', 'set', 'acme', '--fake', e.dir], ['pref', 'set', 'notes', 'x'], ['delegate', 'add', 'claude-lead', '--what', 'ready', '--client', 'acme']]) {
    const r = e.cbRaw({}, ...argv, '--as', 'claude-lead');
    assert.equal(r.status, 2, `${argv.join(' ')}: ${r.out}`);
    assert.match(r.out, /stays the developer's; no delegation covers it, whatever kinds it names/, argv.join(' '));
  }
  assert.equal(rows(e, "SELECT 1 FROM initiatives WHERE delivery = 1").length, 0);
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length, 1);
  e.cb('answer', 'Q1', 'yes');
  e.cb('tick');

  // An agent with no delegation, an action no kind covers, and a task the kind does not fit.
  assert.match(e.cbRaw({}, 'ack', two, '--as', 'someone-else').out, /ack: someone-else holds no delegation to ack demo\.2\. No delegation of someone-else's covers it/);
  assert.match(e.cbRaw({}, 'cap', two, '5', '--as', 'claude-lead').out, /cap: cap is not an action a delegation covers/);
  assert.match(e.cbRaw({}, 'ack', 'demo.1', '--as', 'claude-lead').out, /demo\.1 has not converged/);
  assert.match(e.cbRaw({}, 'ack', '--all', '--as', 'claude-lead').out, /--all stays the developer's/);
  assert.match(e.cbRaw({}, 'close', two, '--force', '--as', 'claude-lead').out, /--abandon and --force stay the developer's/);
  assert.match(e.cbRaw({}, 'plan', next, '--as', 'claude-lead').out, /demo\.3 is not \[ready\]/);
  assert.match(e.cbRaw({}, 'note', two, 'x').out, /note is how a delegate reports on work you delegated to it: run it with --as <agent>/);
  assert.match(e.cbRaw({}, 'note', two, 'x', '--as', 'someone-else').out, /someone-else holds no delegation for demo\.2/);
  assert.equal(rows(e, "SELECT 1 FROM acks").length, 0);

  // Covered: ack, then close, each recorded as the delegate's.
  assert.match(e.cb('ack', two, '--as', 'claude-lead'), /demo\.2: convergence at round 1 acknowledged/);
  assert.match(e.cb('log', two), /delegated\s+ack of convergence at round 1 by claude-lead under delegation \(converged\)/);
  assert.match(e.cb('log', two), /ack\s+claude-lead under delegation acknowledged convergence at round 1/);
  assert.match(e.cb('close', two, '--as', 'claude-lead'), /closed/i);
  assert.match(e.cb('status', '--all'), /Last {4}close of demo\.2 by claude-lead under delegation \(converged\), \d+s ago/);

  // The next task is [ready] once it waits only for the closed demo.2, and delegated: plan is the delegate's; start --force never is.
  e.cb('task', 'after', next, two);
  e.cb('task', 'after', next, '--clear', 'demo.1');
  let att = e.cb('attention');
  assert.match(delegatedPart(att), /\[ready\] Initiative demo · demo\.3 · .* · delegated to claude-lead/);
  assert.match(e.cbRaw({}, 'start', next, '--force', '--as', 'claude-lead').out, /starting past the memory gate stays the developer's/);
  e.cb('plan', next, '--template', 'fakepair', '--as', 'claude-lead');
  assert.match(e.cb('log', next), /plan of demo\.3 \(author fake, reviewer fake\) by claude-lead under delegation \(ready\)/);

  // Removing the delegation hands the item back.
  assert.match(e.cb('delegate', 'rm', 'claude-lead', '--what', 'ready'), /removed ready for initiative demo from claude-lead/);
  att = e.cb('attention');
  assert.match(yours(att), /\[ready\] Initiative demo · demo\.3/);
  assert.match(e.cbRaw({}, 'plan', next, '--as', 'claude-lead').out, /claude-lead holds no ready delegation for demo\.3/);
});

test('delegate list --client shows only that client\'s delegations, and a delegation must name a client', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--client', 'beta', '--name', 'Initiative other');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('delegate', 'add', 'beta-lead', '--what', 'ready,cleanup', '--client', 'beta');

  const full = e.cb('delegate', 'list');
  assert.match(full, /claude-lead {2}initiative demo: converged/);
  assert.match(full, /beta-lead {2}client beta: ready, cleanup/);
  const scoped = e.cb('delegate', 'list', '--client', 'beta');
  assert.match(scoped, /beta-lead {2}client beta: ready, cleanup/);
  assert.doesNotMatch(scoped, /claude-lead|demo/);
  assert.match(e.cb('delegate', 'list', '--client', 'acme'), /claude-lead/);

  assert.match(e.cbRaw({}, 'delegate', 'add', 'x', '--what', 'converged').out, /name what it covers: --client C, --initiative I, or --repo PATH/);
  assert.match(e.cbRaw({}, 'delegate', 'add', 'x', '--what', 'everything', '--client', 'acme').out, /unknown kind everything; the kinds are converged, ready, own-holds, cleanup/);
  // The repo holds work of acme only, so --repo names acme.
  assert.match(e.cb('delegate', 'add', 'repo-lead', '--what', 'converged', '--repo', e.repo), /repo-lead now handles converged for repository .* \(client acme\)/);
});

test('from a session Callboard launched, a developer action runs only under its own agent name\'s delegation, within its client', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--client', 'beta', '--name', 'Initiative other', '--repo', e.repo);
  const two = addTask(e, 'demo', 'feat/two');
  const three = addTask(e, 'demo', 'feat/three');
  const theirs = addTask(e, 'other', 'feat/beta');
  // A session of demo.2's reviewer, rev-demo.
  const env = { CALLBOARD_PARTICIPANT: `${two}.reviewer`, CALLBOARD_TASK: two, CALLBOARD_LAUNCH: '1' };

  let r = e.cbRaw(env, 'ack', three);
  assert.equal(r.status, 2);
  assert.match(r.out, /ack: this is the developer's action; raise it with callboard ask --task demo\.2/);

  e.cb('delegate', 'add', 'rev-demo', '--what', 'converged', '--initiative', 'demo');
  // The same name holds a delegation in beta too; from an acme session it still reaches only acme.
  e.cb('delegate', 'add', 'rev-demo', '--what', 'converged', '--client', 'beta');
  r = e.cbRaw(env, 'ack', three);
  assert.equal(r.status, 0, r.out);
  assert.match(e.cb('log', three), /by rev-demo under delegation \(converged\)/);

  r = e.cbRaw(env, 'ack', theirs);
  assert.equal(r.status, 2);
  assert.match(r.out, /rev-demo holds no delegation to ack other\.1/);
  r = e.cbRaw(env, 'ack', two, '--as', 'claude-lead');
  assert.match(r.out, /this session acts only as rev-demo, its own agent name/);
  r = e.cbRaw(env, 'delivery', 'on', 'demo');
  assert.match(r.out, /turning delivery on or off stays the developer's/);
  assert.equal(rows(e, `SELECT 1 FROM acks WHERE task_id = '${theirs}'`).length, 0);
  // Delegations are the developer's to set and to list, even for a session that holds one.
  for (const argv of [['delegate', 'list'], ['delegate', 'list', '--client', 'acme'], ['delegate', 'rm', 'rev-demo']]) {
    r = e.cbRaw(env, ...argv);
    assert.equal(r.status, 2, `${argv.join(' ')}: ${r.out}`);
    assert.doesNotMatch(r.out, /client beta|rev-demo {2}/, argv.join(' '));
  }
  assert.equal(rows(e, "SELECT 1 FROM delegations WHERE agent = 'rev-demo'").length, 2);
});
