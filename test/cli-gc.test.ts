// callboard gc: the dry run's list, a sweep now, and a sweep that stops
// part way (CALLBOARD_CRASH_AT=after-log-unlink) and is finished by the next.
// The rules themselves are sessionlogs.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { all, run } from '../src/store.ts';
import { setup, type Env } from './helpers.ts';

const DAY = 86_400_000;

function line(id: string): string {
  return `${JSON.stringify({ type: 'assistant', timestamp: '2027-01-01T10:00:00.000Z', requestId: `r_${id}`, message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [],
    usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: 10 } } })}\n`;
}

/** A home with task a.1, closed 40 days ago, whose author's launch left a transcript and one subagent with its meta file. */
function world(t: Parameters<typeof setup>[0]): { e: Env; transcript: string; sub: string; meta: string; db: ReturnType<typeof openDb> } {
  const e = setup(t);
  const claude = join(e.dir, 'claude-profile');
  const folder = join(claude, 'projects', 'w');
  const transcript = join(folder, 's-1.jsonl');
  const subs = join(folder, 's-1', 'subagents');
  mkdirSync(subs, { recursive: true });
  writeFileSync(transcript, line('msg_1') + line('msg_2'));
  const sub = join(subs, 'agent-a.jsonl');
  const meta = join(subs, 'agent-a.meta.json');
  writeFileSync(sub, line('msg_sub'));
  writeFileSync(meta, '{"agentType":"Explore"}');
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  const closed = new Date(Date.now() - 40 * DAY).toISOString();
  run(db, 'INSERT INTO clients (name, claude_profile) VALUES (?, ?)', 'acme', claude);
  run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', 'a', 'a', 'acme', closed);
  run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, created_at, closed_at, outcome, close_started_at, close_finished_at)
    VALUES ('a.1', 'a', ?, 'b', ?, ?, 'converged', ?, ?)`, e.repo, closed, closed, closed, closed);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, adapter_ref)
    VALUES ('a.1.author', 'a.1', 'author', 'claude', '/w', 'claude-author', ?, 'ended', 'exited', 'cb-gone')`, claude);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at) VALUES (1, 'a.1.author', 'ended', 'cb-gone', 's-1', ?)", closed);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES ('h1', ?, 1, 'claude', 'SessionStart', ?)", closed, JSON.stringify({ transcript_path: transcript }));
  return { e, transcript, sub, meta, db };
}

test('gc --dry-run lists each task\'s files and the space they free, says usage stays as read, and deletes nothing', (t) => {
  const { e, transcript, sub, meta, db } = world(t);
  const out = e.cb('gc', '--dry-run');
  const bytes = [transcript, sub, meta].reduce((s, p) => s + statSync(p).size, 0);
  assert.match(out, /^Would delete the logs of 1 session \(3 files, \d+ B\):/m);
  assert.match(out, /^a\.1 \(closed 40d ago\): \d+ B$/m);
  assert.match(out, new RegExp(`^  L1 a\\.1\\.author \\(claude\\): 3 files, ${bytes} B$`, 'm'));
  assert.ok(out.includes(`    ${transcript}`), out);
  assert.ok(out.includes(`    ${meta}`), out);
  assert.match(out, /usage of a deleted log stays as Callboard read it: a later upgrade of the usage reader cannot read it again/);
  for (const p of [transcript, sub, meta]) assert.equal(existsSync(p), true);
  assert.deepEqual(all(db, 'SELECT * FROM session_logs'), []);
});

test('gc stopped after its first delete leaves an unfinished record; the next gc reads what is left and finishes it', (t) => {
  const { e, transcript, sub, meta, db } = world(t);
  const crashed = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-log-unlink' }, 'gc');
  assert.equal(crashed.status, 70, crashed.out);
  assert.equal(existsSync(meta), false, 'the meta file goes first');
  assert.equal(existsSync(sub), true, 'the subagent\'s transcript is still there');
  assert.equal(existsSync(transcript), true);
  assert.deepEqual(all<{ collected_at: string | null }>(db, 'SELECT collected_at FROM session_logs').map((r) => r.collected_at), [null]);
  const out = e.cb('gc');
  assert.match(out, /^Deleted the logs of 1 session \(3 files, \d+ B\)/m);
  for (const p of [transcript, sub, meta]) assert.equal(existsSync(p), false);
  assert.match(e.cb('log', 'a.1'), /logs-collected\s+L1 \(a\.1\.author, claude\): 3 files, \d+ B deleted \(task closed 40d ago\)/);
  assert.match(e.cb('gc', '--dry-run'), /^Nothing to delete\.$/m);
});

test('a watcher pass collects the logs that are due, after reading their usage', (t) => {
  const { e, transcript, sub, db } = world(t);
  e.cb('tick');
  for (const p of [transcript, sub]) assert.equal(existsSync(p), false);
  assert.deepEqual(all<{ key: string }>(db, 'SELECT key FROM usage_calls WHERE launch_id = 1 ORDER BY key').map((r) => r.key), ['claude:msg_1', 'claude:msg_2', 'claude:msg_sub']);
});
