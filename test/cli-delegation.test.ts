// Delegations: the developer lets a named agent take some developer actions.
// Attention lists the items those actions answer under Delegated, not as the
// developer's, until they go quiet; the delegate acts with --as, or under its
// own agent name from a session Callboard launched, and every action records
// who took it. Tasks converge through a reviewer recorded with callboard
// assign, so no session starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { DELEGATION_KINDS } from '../src/delegate.ts';
import { advance, basicInitiative, clockNow, rows, setup, type Env } from './helpers.ts';

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, ini: string, branch: string, converge = true, commit = false): string {
  const out = e.cb('task', 'add', ini, '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  if (commit) {
    // A commit beyond main: a branch with none converges to the no-PR decision, and its PR-body question is withdrawn.
    e.git('checkout', '-q', branch);
    writeFileSync(join(e.repo, `${branch.replace('/', '-')}.md`), 'work\n');
    e.git('add', '.');
    e.git('commit', '-qm', `Work on ${branch}`);
    e.git('checkout', '-q', 'main');
  }
  e.cb('assign', id, '--role', 'reviewer', '--agent', `rev-${ini}`, '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', id, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', `rev-${ini}`, '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

/** The developer's part of attention, before the line for delegated items. */
const yours = (att: string) => att.split(/\n\n\d+ delegated to /)[0]!;

test('a converged task delegated to claude-lead is listed by callboard delegated, and only the author\'s PR-body question counts', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // demo.1 is not part of this test: held, so it is not [ready] and lists nothing.
  e.cb('task', 'hold', 'demo.1');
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
  assert.match(att, /\n\n1 delegated to claude-lead: see callboard delegated\n?$/);
  assert.doesNotMatch(att, /\[converged\]/, 'attention keeps one line for it, not the item');
  assert.match(e.cb('delegated'), /^Delegated to claude-lead \(1 item\):\n- \[converged\] Initiative demo · demo\.2 [^·\n]+ · .*\n {3}claude-lead has posted no status yet\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  assert.equal(e.cb('attention', '--delegated').replace(/\d+s ago/g, ''), e.cb('delegated').replace(/\d+s ago/g, ''));

  // The delegate's status line.
  assert.match(e.cb('note', task, 'drafting the PR body', '--as', 'claude-lead'), /demo\.2: status from claude-lead recorded/);
  assert.match(e.cb('delegated'), /\n {3}claude-lead: "drafting the PR body" \(\d+s ago\)/);
  assert.match(e.cb('status'), /Delegate claude-lead \(converged, ready, own-holds, cleanup\): "drafting the PR body", \d+s ago/);

  // The author asks for the PR body's approval: that is the one item that is the developer's.
  e.cb('ask', '--task', task, 'Approve the PR body in pr-body.md?', '--as', 'claude-author');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(yours(att), /^Questions for you \(1\)\n1\. \[decision\] Initiative demo · demo\.2 · Q1 · [^·\n]+ · .*\n {3}Q1 from claude-author, blocking task demo\.2 "Task on feat\/two":\n\n {3}Approve the PR body in pr-body\.md\?/);
  assert.doesNotMatch(yours(att), /\n2\. /, 'only the question counts');
  // While the question is open the task is held on it, so its [converged] item steps aside; the delegate stays on the task.
  assert.doesNotMatch(att, /\[converged\]/);
  assert.match(e.cb('status'), /Delegate claude-lead \(converged, ready, own-holds, cleanup\): "drafting the PR body"/);
  e.cb('answer', 'Q1', 'Approved.');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(yours(att), /^Nothing needs your attention\./);
  assert.match(e.cb('delegated'), /\[converged\] Initiative demo · demo\.2/);

  // The note does not answer for the delegate forever: with no update for delegate-stale minutes (30 by default), it is the developer's again.
  assert.match(e.cb('config', 'show'), /delegate-stale 30 min/);
  advance(e, 31 * 60_000);
  att = e.cb('attention');
  assert.match(yours(att), /1\. \[converged\] Initiative demo · demo\.2 [^·\n]+ · .* · delegated to claude-lead, no update for 31 min\n {3}claude-lead: "drafting the PR body"/);
  assert.doesNotMatch(att, /delegated to claude-lead: see/);
  assert.match(e.cb('delegated'), /^Nothing is delegated right now/);
});

test('an author\'s pr-body question is the developer\'s, even when the converged follow-up is delegated', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // demo.1 is not part of this test: held, so it is not [ready] and lists nothing.
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', true, true);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready,own-holds,cleanup', '--initiative', 'demo');
  const body = join(e.dir, 'pr-body.md');
  writeFileSync(body, '## TL;DR\n\nThe body.\n');
  e.cb('ask', '--task', task, '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', body, 'Approve this PR body?', '--as', 'claude-author');
  e.cb('tick');
  const att = e.cb('attention');
  assert.match(yours(att), /^PR bodies to approve \(1\)\n1\. \[decision\] Initiative demo · demo\.2 · Q1 · [^·\n]+ · [^\n]*\n {3}Q1 from claude-author, [^\n]*\n\n {3}Approve this PR body\?\n\n {3}The body to approve: /);
  assert.doesNotMatch(yours(att).split('\n')[0]!, /delegated/);
  // The question is never delegated, whatever else of the task is: the delegate's converged item only waits on it.
  const held = e.cb('delegated');
  assert.doesNotMatch(held, /\[decision\]/);
  assert.match(held, /\[converged\] [^\n]*\n[^\n]*\n {3}waits on your approval of the PR body \(Q1\), so it stays with claude-lead without a status\n/);
  // Never answered under a delegation.
  const r = e.cbRaw({}, 'answer', 'Q1', '--approve', '--as', 'claude-lead');
  assert.equal(r.status, 2);
  assert.match(r.out, /answering a task's question stays the developer's/);
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length, 1);
});

test('a delegate acts only where a delegation covers it, and never on what stays the developer\'s', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // demo.1 is not part of this test: held, so it is not [ready] and lists nothing.
  e.cb('task', 'hold', 'demo.1');
  const two = addTask(e, 'demo', 'feat/two');
  // Queued behind demo.1, which is open with no work, so it is not [ready]; later it waits for demo.2 instead.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/next', '--title', 'Next task', '--after', 'demo.1');
  const next = 'demo.3';
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready,own-holds,cleanup', '--initiative', 'demo');
  e.cb('ask', '--task', two, 'A question?', '--as', 'claude-author');
  e.cb('tick');

  // Never delegable, whatever the delegation names.
  for (const argv of [['delivery', 'on', 'demo'], ['answer', 'Q1', 'yes'], ['answered', 'Q1'], ['verdict', two, '1', 'converged'],
    ['workspace', 'set', 'acme', '--fake', e.dir], ['pref', 'set', 'notes', 'x'], ['delegate', 'add', 'claude-lead', '--what', 'ready', '--workspace', 'acme'], ['writer', 'dismiss', 'W1']]) {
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
  assert.match(e.cb('delegated'), /Delegated to claude-lead \(1 item\):\n- \[ready\] Initiative demo · demo\.3 [^·\n]+ · /);
  assert.match(e.cbRaw({}, 'start', next, '--force', '--as', 'claude-lead').out, /starting past the memory gate stays the developer's/);
  e.cb('plan', next, '--template', 'fakepair', '--as', 'claude-lead');
  assert.match(e.cb('log', next), /plan of demo\.3 \(author fake, reviewer fake\) by claude-lead under delegation \(ready\)/);

  // Removing the delegation hands the item back.
  assert.match(e.cb('delegate', 'rm', 'claude-lead', '--what', 'ready'), /removed ready for initiative demo from claude-lead/);
  assert.match(yours(e.cb('attention')), /\[ready\] Initiative demo · demo\.3/);
  assert.match(e.cbRaw({}, 'plan', next, '--as', 'claude-lead').out, /claude-lead holds no ready delegation for demo\.3/);
});

test('delegate list --workspace shows only that workspace\'s delegations, and a delegation must name a workspace', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Initiative other');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('delegate', 'add', 'beta-lead', '--what', 'ready,cleanup', '--workspace', 'beta');

  const full = e.cb('delegate', 'list');
  assert.match(full, /claude-lead {2}initiative demo: converged/);
  assert.match(full, /beta-lead {2}workspace beta: ready, cleanup/);
  const scoped = e.cb('delegate', 'list', '--workspace', 'beta');
  assert.match(scoped, /beta-lead {2}workspace beta: ready, cleanup/);
  assert.doesNotMatch(scoped, /claude-lead|demo/);
  assert.match(e.cb('delegate', 'list', '--workspace', 'acme'), /claude-lead/);

  assert.match(e.cbRaw({}, 'delegate', 'add', 'x', '--what', 'converged').out, /name what it covers: --workspace W, --initiative I, or --repo PATH/);
  assert.match(e.cbRaw({}, 'delegate', 'add', 'x', '--what', 'everything', '--workspace', 'acme').out, /unknown kind everything; the kinds are converged, ready, own-holds, cleanup/);
  // The repo holds work of acme only, so --repo names acme.
  assert.match(e.cb('delegate', 'add', 'repo-lead', '--what', 'converged', '--repo', e.repo), /repo-lead now handles converged for repository .* \(workspace acme\)/);
});

test('from a session Callboard launched, a developer action runs only under its own agent name\'s delegation, within its workspace', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Initiative other', '--repo', e.repo);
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
  e.cb('delegate', 'add', 'rev-demo', '--what', 'converged', '--workspace', 'beta');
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
  for (const argv of [['delegate', 'list'], ['delegate', 'list', '--workspace', 'acme'], ['delegate', 'rm', 'rev-demo']]) {
    r = e.cbRaw(env, ...argv);
    assert.equal(r.status, 2, `${argv.join(' ')}: ${r.out}`);
    assert.doesNotMatch(r.out, /workspace beta|rev-demo {2}/, argv.join(' '));
  }
  assert.equal(rows(e, "SELECT 1 FROM delegations WHERE agent = 'rev-demo'").length, 2);
});

test('a tests delegate moves a covered task\'s next test run to the head of the queue; the developer moves any; a session reads only its own workspace\'s runs', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'beta', '--fake', e.profile('beta'));
  e.cb('initiative', 'add', 'other', '--workspace', 'beta', '--name', 'Initiative other', '--repo', e.repo);
  const mine = addTask(e, 'demo', 'feat/two', false);
  const theirs = addTask(e, 'other', 'feat/beta', false);
  // Each task's sessions in a worktree of its own: a directory several tasks share belongs to the latest open one.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const id of [mine, theirs]) {
    mkdirSync(join(e.dir, `wt-${id}`));
    db.prepare('UPDATE participants SET worktree = ? WHERE task_id = ?').run(join(e.dir, `wt-${id}`), id);
  }
  db.close();

  assert.match(e.cbRaw({}, 'tests', 'first', mine, '--as', 'claude-lead').out, /claude-lead holds no tests delegation for demo\.2/);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'tests', '--initiative', 'demo');
  assert.match(e.cb('tests', 'first', mine, '--as', 'claude-lead'), /demo\.2's next test run goes to the head of its lane when it starts waiting/);
  assert.match(e.cb('tests'), /Next runs moved first \(no run of theirs waits yet\):\n {2}demo\.2 Task on feat\/two: by claude-lead/);
  assert.match(e.cbRaw({}, 'tests', 'first', theirs, '--as', 'claude-lead').out, /claude-lead holds no tests delegation for other\.1/);
  assert.match(e.cbRaw({}, 'tests', 'first', '999999999', '--as', 'claude-lead').out, /no test run with pid 999999999 is waiting/);
  assert.match(e.cb('tests', 'first', theirs), /other\.1's next test run goes to the head/);
  assert.ok(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'delegated'").some((r) => /tests first demo\.2 by claude-lead under delegation \(tests\)/.test(r.detail)));
  assert.match(e.cb('tests', 'first', mine, '--undo'), /demo\.2's runs go back to their places by arrival/);

  // From a session Callboard launched for demo.2: its own workspace's runs; another's is refused, and moving one is not its own to do.
  const env = { CALLBOARD_PARTICIPANT: `${mine}.author`, CALLBOARD_TASK: mine, CALLBOARD_LAUNCH: '1' };
  const own = e.cbRaw(env, 'tests');
  assert.equal(own.status, 0, own.out);
  assert.doesNotMatch(own.out, /other\.1/, "another workspace's task is not named");
  assert.notEqual(e.cbRaw(env, 'tests', '--workspace', 'beta').status, 0);
  assert.notEqual(e.cbRaw(env, 'tests', 'first', mine).status, 0, "moving a run is the developer's, or a delegate's");
});

// I194: a convergence attention reads before the watcher's pass records its
// round is the delegate's from the convergence on, not from when the
// delegation was set, however long ago that was.
test('a task delegated days ago that converges now is the delegate\'s for the full delegate-stale window, though no pass has recorded its round yet', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', false);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('tick');
  advance(e, 5 * 24 * 60 * 60_000);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/two', '-m', 'Nothing actionable.');
  // No tick between the convergence and this read: the round is not recorded yet.
  assert.equal(rows(e, 'SELECT 1 FROM rounds WHERE task_id = ?', task).length, 0);
  const att = e.cb('attention');
  assert.doesNotMatch(yours(att), /\[converged\]/, 'not the developer\'s as stale');
  assert.match(att, /1 delegated to claude-lead: see callboard delegated/);
  assert.match(e.cb('delegated'), /\[converged\] Initiative demo · demo\.2 [^\n]*\n {3}claude-lead has posted no status yet\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  // The pass that records the round keeps the window where it was.
  e.cb('tick');
  advance(e, 20 * 60_000);
  assert.match(e.cb('delegated'), /comes back to you in 10 min unless claude-lead posts a status/);
});

// I115, I272: a parked task with nothing new is no item, the delegate's or the developer's; a PR review that needs its author is the delegate's.
test('a parked delegated task is listed nowhere while nothing is new, and is the delegate\'s once a PR review needs its author', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', false);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'park', '--initiative', 'demo');
  // Parked by the developer, its sessions ended (a CLI test starts none, so the park is recorded as it would be).
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const parkedAt = new Date(clockNow(e)).toISOString();
  db.prepare("UPDATE tasks SET parked_at = ?, parked_how = 'park', park_reason = 'waits on the schema change', park_by = 'developer' WHERE id = ?").run(parkedAt, task);
  e.cb('tick');
  advance(e, 3 * 60 * 60_000);
  assert.doesNotMatch(e.cb('delegated'), /\[parked\]/);
  assert.doesNotMatch(e.cb('attention'), /\[parked\]|delegated to claude-lead/);

  // A person reviews the parked task's PR: that is work for its author, which the delegate resumes.
  const at = new Date(clockNow(e)).toISOString();
  db.prepare("INSERT INTO prs (task_id, url, repo, number, recorded_at, state, state_at, review_decision, review_at) VALUES (?, 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'OPEN', ?, 'CHANGES_REQUESTED', ?)").run(task, at, at, at);
  db.close();
  assert.match(e.cb('delegated'), /\[parked\] [^\n]*\n {3}claude-lead has posted no status yet\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  advance(e, 31 * 60_000);
  assert.match(yours(e.cb('attention')), /\[parked\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 31 min/);
});

test('a converged task whose PR waits on the developer\'s merge stays the delegate\'s past delegate-stale, until its checks fail', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', true, true);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('tick');
  const head = rows<{ commit_sha: string }>(e, 'SELECT commit_sha FROM rounds WHERE task_id = ? ORDER BY n DESC LIMIT 1', task)[0]!.commit_sha;
  // Its PR is open at the converged commit, its checks pass, and nothing conflicts: only the merge is left. No poll comes due in this test.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  const later = new Date(clockNow(e) + 30 * 24 * 60 * 60_000).toISOString();
  db.prepare("INSERT INTO prs (task_id, url, repo, number, recorded_at, state, state_at, head_oid, mergeable, checks, polled_at, due_at) VALUES (?, 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'OPEN', ?, ?, 'MERGEABLE', 'passing', ?, ?)").run(task, at, at, head, at, later);
  advance(e, 2 * 60 * 60_000);
  assert.doesNotMatch(yours(e.cb('attention')), /\[converged\]/);
  assert.match(e.cb('delegated'), /\[converged\] Initiative demo · demo\.2 [^\n]*\n {3}claude-lead has posted no status yet\n {3}waits on your merge of PR #7, so it stays with claude-lead without a status\n/);

  // A failing check is the delegate's to follow up: the item counts quiet time again, and it is long past delegate-stale.
  db.prepare("UPDATE prs SET checks = 'failing' WHERE task_id = ?").run(task);
  assert.match(yours(e.cb('attention')), /\[converged\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 120 min/);
  // So is a PR whose head is not the converged commit: the push has not happened yet.
  db.prepare("UPDATE prs SET checks = 'passing', head_oid = 'abc' WHERE task_id = ?").run(task);
  assert.match(yours(e.cb('attention')), /\[converged\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 120 min/);
  db.close();
});

test('a converged task whose PR body waits on the developer\'s approval stays the delegate\'s past delegate-stale', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', true, true);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  const body = join(e.dir, 'pr-body.md');
  writeFileSync(body, '## TL;DR\n\nThe body.\n');
  e.cb('ask', '--task', task, '--kind', 'pr-body', '--title', 'Two', '--file', body, 'Approve this PR body?', '--as', 'claude-author');
  e.cb('tick');
  advance(e, 45 * 60_000);
  const att = e.cb('attention');
  assert.match(yours(att), /\[decision\] Initiative demo · demo\.2/, 'the question is the developer\'s');
  assert.doesNotMatch(yours(att), /\[converged\]/, 'one item for one decision of theirs');
  assert.match(e.cb('delegated'), /\[converged\] Initiative demo · demo\.2 [^\n]*\n {3}claude-lead has posted no status yet\n {3}waits on your approval of the PR body \(Q1\), so it stays with claude-lead without a status\n/);
  // Once answered, the follow-up is the delegate's again, with the full window from the answer.
  e.cb('answer', 'Q1', '--approve');
  e.cb('tick');
  assert.match(e.cb('delegated'), /\[converged\] Initiative demo · demo\.2 [^\n]*\n {3}claude-lead has posted no status yet\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  advance(e, 31 * 60_000);
  assert.match(yours(e.cb('attention')), /\[converged\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 31 min/);
});

test('a delegate\'s status with --until holds its items past delegate-stale until that time, and stale counts from then', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('tick');
  assert.match(e.cb('note', task, 'waiting on the upstream release', '--until', '2h', '--as', 'claude-lead'), /demo\.2: status from claude-lead recorded, good until (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; attention shows it on the items delegated to claude-lead/);
  advance(e, 2 * 60 * 60_000);
  assert.doesNotMatch(yours(e.cb('attention')), /\[converged\]/, 'within its horizon');
  assert.match(e.cb('delegated'), /\n {3}claude-lead: "waiting on the upstream release" \(2h ago\), good until (?:\d{4}-\d\d-\d\d )?\d\d:\d\d\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  // Quiet time is still counted from the status itself.
  advance(e, 31 * 60_000);
  assert.match(yours(e.cb('attention')), /\[converged\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 151 min\n {3}claude-lead: "waiting on the upstream release"/);

  // A horizon is a time ahead: the past, or nonsense, is refused, and nothing is recorded.
  for (const bad of ['2026-01-01T00:00', 'resumed', '0m']) {
    const r = e.cbRaw({}, 'note', task, 'again', '--until', bad, '--as', 'claude-lead');
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /--until takes a time ahead: how long from now \(90m, 4h, 2d\) or a date and time \(2026-12-07T09:00\)/);
  }
  assert.equal(rows(e, "SELECT 1 FROM delegate_notes WHERE text = 'again'").length, 0);
});

test('a status\'s horizon does not hold an item raised after it was posted', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e, 'demo', 'feat/two', false);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('note', task, 'nothing to do until it converges', '--until', '1d', '--as', 'claude-lead');
  advance(e, 60 * 60_000);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/two', '-m', 'Nothing actionable.');
  e.cb('tick');
  assert.match(e.cb('delegated'), /\[converged\] [^\n]*\n {3}claude-lead: "nothing to do until it converges" \(60m ago\)\n {3}comes back to you in 30 min unless claude-lead posts a status\n/);
  advance(e, 31 * 60_000);
  assert.match(yours(e.cb('attention')), /\[converged\] Initiative demo · demo\.2 [^\n]* · delegated to claude-lead, no update for 31 min/);
});

test('callboard help lists every kind a delegation can cover', (t) => {
  const help = setup(t).cb('help');
  const kinds = help.slice(help.indexOf('  delegate add <agent>'), help.indexOf('Never delegated:'));
  assert.deepEqual(DELEGATION_KINDS.filter((k) => !new RegExp(`^ {40}${k} `, 'm').test(kinds)), []);
});
