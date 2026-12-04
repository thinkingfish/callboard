// What a pass does when the runtime does not go along: tmux refuses a send,
// the session was replaced or carries another launch by the time Callboard
// would type, or a launch Callboard recorded has no session (it stopped
// between asking for one and recording it). No tmux: a stub adapter, and the
// rows a confirmed, idle reviewer leaves, written directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, one, run } from '../src/store.ts';
import { reconcileLaunches, tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { SessionInfo } from '../src/adapters/types.ts';
import { tempDir, type Cleanup } from './helpers.ts';

/** The environment before any test here changed it: each test puts it back when it ends. */
const ENV_BEFORE = { home: process.env['CALLBOARD_HOME'], tmp: process.env['TMPDIR'] };
const AT = '2026-01-01T00:00:00.000Z';

interface World {
  c: Ctx;
  db: DB;
  /** What the adapter typed into a session. */
  sent: string[];
  /** The session as the pass's refresh sees it (inspect), and as it is just before typing (settledIdle). */
  seen: { inspect: SessionInfo | null; settled: SessionInfo | null };
  /** The adapter's answer to the next send. */
  refuse: { detail: string | null };
}

/** A delivery-on task whose Claude reviewer is confirmed and idle, with the first review due. */
function world(tc: Cleanup): World {
  const home = tempDir(tc);
  process.env['CALLBOARD_HOME'] = home;
  // The pass's sweep reads the temp directory: this test's own, until the test ends.
  process.env['TMPDIR'] = home;
  tc.after(() => {
    for (const [k, v] of [['CALLBOARD_HOME', ENV_BEFORE.home], ['TMPDIR', ENV_BEFORE.tmp]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const db = openDb(join(home, 'callboard.db'));
  run(db, "INSERT INTO clients (name, claude_profile) VALUES ('acme', '/p/claude')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", repo, AT);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'me-author', '/p/claude', 'external')", repo);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, adapter_tag, harness_session, verified)
           VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'claude-reviewer', '/p/claude', 'running', 'ref', 'tag', 'sess-1', 1)`, repo);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (1, 'demo.1.reviewer', 'confirmed', 'ref', 'sess-1', ?, ?)", AT, AT);
  // Its turn ended: idle by its hooks.
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('stop-1', ?, 1, 'demo.1.reviewer', 'claude', 'Stop', 'sess-1', '{}')", AT);
  run(db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'abc', 'abc0000000000000000000000000000000000000', '[]', 0, ?)", AT);
  const info: SessionInfo = { tag: 'tag', launchId: 1, alive: true, exitStatus: null, screen: '❯', rawScreen: '❯ ' };
  const w: World = { c: undefined as unknown as Ctx, db, sent: [], seen: { inspect: info, settled: info }, refuse: { detail: null } };
  const adapter = {
    inspect: () => w.seen.inspect,
    screenLooksIdle: () => ({ idle: true, why: 'empty input prompt with no dialog' }),
    settledIdle: () => ({ idle: true, why: 'empty input prompt with no dialog', info: w.seen.settled }),
    deliver: (_ref: string, text: string) => {
      if (w.refuse.detail) return { accepted: false, detail: w.refuse.detail };
      w.sent.push(text);
      return { accepted: true, detail: 'pasted and submitted' };
    },
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    sessions: () => new Map(),
  } as unknown as TmuxAdapter;
  w.c = { db, adapter, out: () => {} };
  return w;
}

const review = (db: DB) => one<{ status: string; hold_reason: string | null }>(db, "SELECT status, hold_reason FROM handoffs WHERE kind = 'first-review'")!;

test('a send tmux refuses puts the handoff back to pending, saying why, and the next pass sends it', (t) => {
  const w = world(t);
  w.refuse.detail = 'the pane did not take the paste';
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'adapter refused: the pane did not take the paste' });
  assert.equal(w.sent.length, 0);
  w.refuse.detail = null;
  tick(w.c);
  assert.equal(review(w.db).status, 'sent');
  assert.equal(w.sent.length, 1);
});

test('a session replaced, or carrying another launch, by the time Callboard would type holds the handoff and types nothing', (t) => {
  const w = world(t);
  // The refresh at the start of the pass saw launch L1's session; just before typing, another stands under its name.
  w.seen.settled = { ...w.seen.inspect!, tag: 'other-tag' };
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: "waiting: claude-reviewer's session ref was replaced or is gone" });
  w.seen.settled = { ...w.seen.inspect!, launchId: 2 };
  tick(w.c);
  assert.deepEqual({ ...review(w.db) }, { status: 'pending', hold_reason: 'waiting: ref carries a different launch' });
  assert.equal(w.sent.length, 0, 'nothing typed into a session that is not the confirmed launch');
  w.seen.settled = w.seen.inspect;
  tick(w.c);
  assert.equal(review(w.db).status, 'sent');
});

test('a launch recorded as requested with no session fails, and its role with it; one whose session carries another launch is ambiguous', (t) => {
  const w = world(t);
  run(w.db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status) VALUES ('demo.1.helper', 'demo.1', 'helper', 'claude', '/r', 'h', '/p/claude', 'launching')");
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (2, 'demo.1.helper', 'requested', 'ref-2', ?)", AT);
  // Callboard stopped between asking the adapter for ref-2 and recording it, and no session came of it.
  w.seen.inspect = null;
  reconcileLaunches(w.c);
  const l2 = one<{ status: string; cause: string }>(w.db, 'SELECT status, cause FROM launches WHERE id = 2')!;
  assert.deepEqual({ ...l2 }, { status: 'failed', cause: 'launch was interrupted before a session started; no session exists' });
  assert.equal(one<{ status: string }>(w.db, "SELECT status FROM participants WHERE id = 'demo.1.helper'")!.status, 'failed');
  assert.ok(all(w.db, "SELECT 1 FROM events WHERE kind = 'launch-failed' AND detail LIKE 'L2 %'").length === 1);

  // A session stands under the name, but it was made for another launch.
  run(w.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (3, 'demo.1.helper', 'requested', 'ref-3', ?)", AT);
  w.seen.inspect = { tag: 't3', launchId: 9, alive: true, exitStatus: null, screen: '', rawScreen: '' };
  reconcileLaunches(w.c);
  const l3 = one<{ status: string; cause: string }>(w.db, 'SELECT status, cause FROM launches WHERE id = 3')!;
  assert.deepEqual({ ...l3 }, { status: 'ambiguous', cause: 'a session named ref-3 exists but carries launch 9' });
});
