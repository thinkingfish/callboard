// A parked task on the attention list (I272): parked on purpose, with
// nothing new, it waits only on the developer's resume, so attention leaves
// it out, and status and the workstreams show it. A park in progress, a
// task parked as lost, and news while parked (a PR review) stay listed. The
// park is recorded as the watcher would record it: a CLI test starts no
// session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { basicInitiative, clockNow, setup, type Env } from './helpers.ts';

/** Adds a task with external author and reviewer, so it has participants and no session. */
function addTask(e: Env): string {
  const out = e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Task two');
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', 'feat/two');
  e.cb('assign', id, '--role', 'reviewer', '--agent', 'rev-demo', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', id, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  return id;
}

/** Runs one statement against the test's database. */
function write(e: Env, sql: string, ...params: (string | null)[]): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
}

const iso = (e: Env) => new Date(clockNow(e)).toISOString();

test('a task parked on purpose with nothing new is not in attention, and status shows it; a park by a delegate likewise', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e);
  write(e, "UPDATE tasks SET parked_at = ?, parked_how = 'park', park_reason = 'waits on the schema change', park_by = 'developer' WHERE id = ?", iso(e), task);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[parked\]/);
  assert.match(e.cb('status'), /Parked {2}parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, by you: waits on the schema change; waits on [^\n]+\. Resume: callboard resume demo\.2/);

  write(e, "UPDATE tasks SET park_by = 'claude-lead' WHERE id = ?", task);
  assert.doesNotMatch(e.cb('attention'), /\[parked\]/);
  assert.match(e.cb('status'), /Parked {2}parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, by claude-lead: waits on the schema change;/);
});

test('a parked task stays in attention while parking is in progress, when parked as lost, and when a PR review arrives, until the developer has seen it', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  const task = addTask(e);

  // Being parked: no session to end here, so the item says the watcher ends them on its next pass (no tick runs it).
  write(e, "UPDATE tasks SET park_requested_at = ?, park_by = 'developer' WHERE id = ?", iso(e), task);
  assert.match(e.cb('attention'), /\[parked\] [^\n]*\n {3}demo\.2 "Task two" is being parked: every handoff note is in/);

  write(e, "UPDATE tasks SET parked_at = ?, parked_how = 'lost', park_requested_at = NULL WHERE id = ?", iso(e), task);
  assert.match(e.cb('attention'), /\[parked\] [^\n]*\n {3}demo\.2 "Task two": its sessions ended unexpectedly/);

  // Parked on purpose: left out, until a person reviews its PR.
  write(e, "UPDATE tasks SET parked_how = 'park', park_requested_at = parked_at WHERE id = ?", task);
  assert.doesNotMatch(e.cb('attention'), /\[parked\]/);
  const at = iso(e);
  write(e, "INSERT INTO prs (task_id, url, repo, number, recorded_at, state, state_at, review_decision, review_at) VALUES (?, 'https://github.com/acme/demo/pull/7', 'acme/demo', 7, ?, 'OPEN', ?, 'CHANGES_REQUESTED', ?)", task, at, at, at);
  assert.match(e.cb('attention'), /\[parked\] [^\n]*\n {3}demo\.2 "Task two" is parked[^\n]* PR #7: changes are requested/);
  e.cb('pr', 'seen', task);
  assert.doesNotMatch(e.cb('attention'), /\[parked\]/);
});
