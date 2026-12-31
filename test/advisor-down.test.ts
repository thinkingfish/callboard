// The workspace's advisor when none of its sessions can work: they do not
// start, as with no network, or its account is at a usage limit. Its work
// waits, one item says so for the workspace, and it goes on by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { all, one, q, run, type LaunchRow } from '../src/store.ts';
import { reconcileLaunches } from '../src/engine.ts';
import { advisorLine, askBriefing, driveAdvisor, restartAdvisor, statusLines, type BriefingRow } from '../src/advisor.ts';
import { attention } from '../src/view.ts';
import { nowMs } from '../src/clock.ts';
import type { Cleanup } from './helpers.ts';
import { stubWorld } from './stub-sessions.ts';

const MIN = 60_000;
const iso = () => new Date(nowMs()).toISOString();

/** The stub world with an advisor of up to three sessions, none on standby, and a briefing due on each task named. */
function world(t: Cleanup, ...tasks: string[]) {
  const w = stubWorld(t);
  const { db, c } = w;
  const pref = (key: string, value: string) => run(db, "INSERT OR REPLACE INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', ?, ?, ?)", key, value, iso());
  pref('advisor.harness', 'fake');
  pref('advisor.standby', '0');
  pref('advisor.max-sessions', '3');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { cwd: w.repo, encoding: 'utf8' }).trim();
  const due = (id: string) => {
    git('checkout', '-q', '-b', `feat/${id}`, 'main');
    writeFileSync(join(w.repo, `${id}.txt`), 'x\n');
    git('add', '.');
    git('commit', '-q', '-m', id);
    const commit = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'demo', ?, ?, 'main', ?, ?)", id, w.repo, `feat/${id}`, `Task ${id}`, iso());
    run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES (?, 2, ?, 'acme', 'queued', ?)", id, commit, iso());
  };
  tasks.forEach(due);
  return {
    ...w, pref, due,
    /** A watcher pass, as far as the advisor goes. */
    pass: () => { reconcileLaunches(c); driveAdvisor(c, 'acme'); },
    briefing: (task: string) => one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ?', task)!,
    launches: () => all<LaunchRow>(db, 'SELECT * FROM launches ORDER BY id'),
    items: () => attention(c).filter((i) => i.kind.startsWith('advisor')),
  };
}

test('advisor sessions that fail to start, as with no network, are started again after 5 minutes, 30 minutes, and 2 hours; then one item says so for the workspace', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.net.down = true;
  w.pass();
  w.pass();
  assert.deepEqual(w.launches().map((l) => l.status), ['failed', 'failed']);
  let n = 2;
  for (const pause of [5, 30, 120]) {
    for (const id of ['demo.1', 'demo.2']) {
      assert.equal(w.briefing(id).status, 'queued');
      assert.match(w.briefing(id).reason!, /^the advisor's sessions do not start \(L\d+: harness exited with status 1: Error: account\/read failed.*\); Callboard tries again at \d{4}-/);
    }
    assert.deepEqual(w.items(), [], 'nothing to do while Callboard tries again');
    w.advance(pause * MIN - 1000);
    w.pass();
    assert.equal(w.launches().length, n, `not before ${pause} minutes`);
    w.advance(1000);
    w.pass();
    // Both fail at once: one failure in a row, not two.
    n += 2;
    assert.equal(w.launches().length, n, `after ${pause} minutes`);
    w.pass();
  }
  w.advance(24 * 60 * MIN);
  w.pass();
  assert.equal(w.launches().length, n, 'the fourth is the last');
  const items = w.items();
  assert.equal(items.length, 1, 'one for the workspace, not one a briefing');
  assert.match(items[0]!.text, /^The advisor of acme does not start, 4 times in a row \(the last, L\d+: harness exited with status 1.*\), so your briefing on demo\.1 and your briefing on demo\.2 wait\. No PR waits for the advisor\.$/);
  assert.match(items[0]!.action, /callboard advisor restart --workspace acme/);
  assert.match(statusLines(w.c, 'acme').join('\n'), /the advisor's sessions do not start, 4 times in a row .*To try again: callboard advisor restart --workspace acme/);

  // The developer has it try again: the count starts afresh.
  w.net.down = false;
  assert.match(askBriefing(w.c, q.task(w.db, 'demo.1')!, { n: 2, commit: w.briefing('demo.1').commit_sha }), /demo\.1/);
  w.pass();
  assert.deepEqual([w.briefing('demo.1').status, w.briefing('demo.2').status], ['briefing', 'briefing']);
  assert.deepEqual(w.items(), []);
});

test('once the network is back the next try takes the briefings that waited, and a later failure counts from the first again', (t) => {
  const w = world(t, 'demo.1');
  w.net.down = true;
  w.pass();
  w.pass();
  w.net.down = false;
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing');
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) SELECT 's', ?, id, participant_id, 'fake', 'SessionStart', COALESCE(harness_session, 's1'), json_object('transcript_path', ?) FROM launches ORDER BY id DESC LIMIT 1", iso(), join(w.profile, 's.jsonl'));
  w.pass();
  assert.equal(w.launches().at(-1)!.status, 'confirmed');
  w.due('demo.2');
  w.net.down = true;
  w.pass();
  w.pass();
  assert.equal(w.briefing('demo.2').status, 'queued');
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.launches().length, 4, 'after 5 minutes, not 30');
});

test("a question given to a session that fails to start waits for the next one, and so does the memory-maker's work", (t) => {
  const w = world(t, 'demo.1');
  run(w.db, "UPDATE briefings SET status = 'skipped'");
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting')", iso());
  run(w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES ('acme', 'add', 'x', 'advisor', 'a', ?, 'waiting')", iso());
  w.net.down = true;
  w.pass();
  w.pass();
  const consult = () => one<{ status: string; advisor: string | null; reason: string | null }>(w.db, 'SELECT status, advisor, reason FROM advisor_consults')!;
  assert.equal(consult().status, 'waiting');
  assert.match(consult().reason!, /do not start/);
  const n = w.launches().length;
  w.advance(4 * MIN);
  w.pass();
  assert.equal(w.launches().length, n, 'the memory-maker waits too');
  w.net.down = false;
  w.advance(MIN);
  w.pass();
  assert.ok(consult().advisor);
  assert.equal(w.launches().filter((l) => l.participant_id === 'advisor-acme-memory.advisor').length, 2);
});

test('a briefing whose session Callboard ended for other work goes back to the queue, not to failed', (t) => {
  const w = world(t, 'demo.1');
  w.pass();
  const l = w.launches()[0]!;
  // What two processes filling one free slot at once left: the second ended the session the first had just started.
  w.panes.clear();
  run(w.db, "UPDATE launches SET status = 'ended', cause = 'replaced by a fresh session for the briefing on demo.9' WHERE id = ?", l.id);
  run(w.db, "UPDATE participants SET status = 'ended' WHERE id = ?", l.participant_id);
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing');
  assert.equal(w.launches().length, 2);
  assert.match(one<{ detail: string }>(w.db, "SELECT detail FROM events WHERE kind = 'briefing-requeued'")!.detail, /L1 was ended: replaced by a fresh session for the briefing on demo\.9/);
});

test('a briefing that failed for good says so beside the approval of the PR text, with how to ask for another', (t) => {
  const w = world(t, 'demo.1');
  run(w.db, "INSERT INTO questions (id, task_id, text, status, created_at, kind) VALUES (1, 'demo.1', 'Approve?', 'open', ?, 'pr-body')", iso());
  run(w.db, "UPDATE briefings SET status = 'failed', reason = 'its session exited'");
  for (const where of ['terminal', 'console'] as const) {
    assert.equal(advisorLine(w.db, 'demo.1', 1, where), 'No briefing: its session exited. To ask for one: callboard briefing ask demo.1.');
  }
  run(w.db, "UPDATE briefings SET reason = 'you called it off'");
  assert.equal(advisorLine(w.db, 'demo.1', 1), 'No briefing: you called it off.');
});

test('advisor restart brings every briefing back on the harness, model, and profile the settings name now', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.pass();
  assert.deepEqual(all<{ harness: string }>(w.db, 'SELECT harness FROM participants').map((p) => p.harness), ['fake', 'fake']);
  const claude = join(w.home, 'claude-profile');
  mkdirSync(claude);
  run(w.db, "UPDATE clients SET claude_profile = ? WHERE name = 'acme'", claude);
  w.pref('advisor.harness', 'claude');
  w.pref('advisor.model', 'opus-test');
  restartAdvisor(w.c, 'acme');
  assert.deepEqual([w.briefing('demo.1').status, w.briefing('demo.2').status], ['briefing', 'briefing']);
  assert.equal(w.panes.size, 2);
  for (const p of w.panes.values()) assert.ok(p.argv[0]!.endsWith('claude') && p.argv.includes('opus-test'), p.argv.slice(0, 6).join(' '));
  assert.deepEqual(all<{ harness: string; profile: string; agent_name: string }>(w.db, 'SELECT harness, profile, agent_name FROM participants ORDER BY agent_name').map((p) => ({ ...p })), [
    { harness: 'claude', profile: claude, agent_name: 'claude-advisor' }, { harness: 'claude', profile: claude, agent_name: 'claude-advisor-2' },
  ]);
});
