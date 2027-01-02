// Park's shutdown under interleavings the tmux tests cannot pause at: a
// typed prompt still in the spool, a late shutdown of a session a resume
// has replaced, a pass that read the task before a resume called its park
// off, and a session whose harness had exited before the park. No tmux: the
// rows written directly, and an adapter that records what it is asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import { removeSpool, writeSpool } from '../src/spool.ts';
import { parkLine, parkPass, parkTask, parkedItem } from '../src/park.ts';
import { endLaunchedSession } from '../src/close.ts';
import { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';

interface Fake { ctx: Ctx; db: DB; inspected: string[]; killed: string[]; typed: string[] }

/**
 * A pair task with an author (L1, ref r1) and a reviewer (L2, ref r2), both
 * running. sessions maps a ref to what inspect says of it: alive, an exited
 * pane, or no session (absent).
 */
function pair(t: { after: (fn: () => void) => void }, sessions: Record<string, 'alive' | 'busy' | 'draft' | 'dead'> = {}): Fake {
  const dir = tempDir(t);
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = dir;
  const db = openDb(join(dir, 'callboard.db'));
  t.after(() => {
    db.close();
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  });
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', '/r', 'feat/x', 'main', '', ?)", AT);
  for (const [n, role] of [[1, 'author'], [2, 'reviewer']] as const) {
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref) VALUES (?, 'demo.1', ?, 'claude', '/w', ?, 'running', ?)", `demo.1.${role}`, role, `claude-${role}`, `r${n}`);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?)", n, `demo.1.${role}`, `r${n}`, AT, AT);
  }
  const f: Fake = { ctx: undefined as never, db, inspected: [], killed: [], typed: [] };
  const adapter: { inspect: (ref: string) => object | null; [k: string]: unknown } = {
    inspect: (ref: string) => {
      f.inspected.push(ref);
      const s = sessions[ref];
      return s ? { launchId: Number(ref.slice(1)), alive: s !== 'dead', exitStatus: s === 'dead' ? 0 : null, screen: '', rawScreen: '', tag: 't' } : null;
    },
    status: (ref: string) => adapter.inspect(ref),
    // This tmux always answers: a session it does not list is absent.
    absent: (ref: string) => !sessions[ref],
    settledIdle: (ref: string) => {
      const info = adapter.inspect(ref);
      // A draft's reason is the real adapter's, which quotes the start of it.
      if (sessions[ref] === 'draft') return { idle: false, why: TmuxAdapter.prototype.screenLooksIdle.call(null, { alive: true, screen: '', rawScreen: '› private draft marker' } as never).why, info };
      return sessions[ref] === 'busy' ? { idle: false, why: 'working', info } : { idle: true, why: 'idle at input', info };
    },
    // No pane process to look under for background work.
    sessions: () => new Map(),
    kill: (ref: string) => void f.killed.push(ref),
    deliver: (ref: string, text: string) => {
      f.typed.push(`${ref}: ${text}`);
      return { accepted: true, detail: '' };
    },
  };
  f.ctx = { db, adapter: adapter as unknown as Ctx['adapter'], out: () => {} };
  return f;
}

const status = (db: DB, id: string) => q.participant(db, id)!.status;

test('shutdown leaves a session running while a prompt hook of its launch waits in the spool, and ends it once that is read', (t) => {
  const f = pair(t);
  // Parked, its shutdown not yet begun; the author is ended already.
  run(f.db, "UPDATE tasks SET park_requested_at = ?, parked_at = ?, parked_how = 'park' WHERE id = 'demo.1'", AT, '2026-12-01T10:05:00.000Z');
  run(f.db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.author'");
  // The developer's typing into the reviewer, not yet ingested.
  const typed = writeSpool('hook', { launch: 2, harness: 'claude', event: 'UserPromptSubmit', typed: true, at: AT });
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'running');
  assert.deepEqual(f.inspected, [], 'not touched');

  // Once it is read (here, removed as ingestion would), a Callboard prompt's hook (tagged, typed false) does not keep it.
  removeSpool(typed);
  writeSpool('hook', { launch: 2, harness: 'claude', event: 'UserPromptSubmit', typed: false, nonces: ['[callboard handoff H9]'], at: AT });
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'ended');
});

test('a shutdown that finishes after a resume replaced its session ends only its own launch', (t) => {
  const f = pair(t);
  const stale = q.participant(f.db, 'demo.1.author')!;
  const l1 = q.latestLaunch(f.db, stale.id)!;
  // A resume, meanwhile: L3 replaces L1 and runs.
  run(f.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (3, 'demo.1.author', 'started', 'r3', ?, ?)", '2026-12-01T10:10:00.000Z', '2026-12-01T10:10:00.000Z');
  run(f.db, "UPDATE participants SET status = 'running', adapter_ref = 'r3', verified = 1 WHERE id = 'demo.1.author'");
  endLaunchedSession(f.ctx, stale, l1);
  assert.equal((f.db.prepare('SELECT status FROM launches WHERE id = 1').get() as { status: string }).status, 'ended');
  const p = q.participant(f.db, 'demo.1.author')!;
  assert.deepEqual({ status: p.status, verified: p.verified, ref: p.adapter_ref }, { status: 'running', verified: 1, ref: 'r3' });
});

test('a pass that read the task before a resume called its park off creates no note request', (t) => {
  const f = pair(t);
  const requested = new Date().toISOString();
  run(f.db, 'UPDATE tasks SET park_requested_at = ? WHERE id = \'demo.1\'', requested);
  const stale = q.task(f.db, 'demo.1')!;
  // The resume, after that read.
  run(f.db, 'UPDATE tasks SET resumed_at = ? WHERE id = \'demo.1\'', new Date(Date.parse(requested) + 1000).toISOString());
  parkPass(f.ctx, stale);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM handoffs WHERE kind = 'park-note'").get() as { n: number }).n, 0);
  assert.deepEqual(f.typed, []);
});

test('park ends a role whose harness had exited before it, killing the tmux session its dead pane kept', (t) => {
  const f = pair(t, { r2: 'dead' });
  run(f.db, "UPDATE participants SET status = 'offline' WHERE id = 'demo.1.reviewer'");
  parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
  assert.deepEqual(f.killed, ['r2']);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'ended');
  assert.equal(status(f.db, 'demo.1.author'), 'ended', 'the author: no session left to end');
});

test('shutdown leaves a Codex session running while it works on something Callboard did not send, and ends it once that turn ends', (t) => {
  const sessions: Record<string, 'alive' | 'busy' | 'draft' | 'dead'> = { r2: 'busy' };
  const f = pair(t, sessions);
  run(f.db, "UPDATE participants SET harness = 'codex' WHERE id = 'demo.1.reviewer'");
  run(f.db, "UPDATE tasks SET park_requested_at = ?, parked_at = ?, parked_how = 'park' WHERE id = 'demo.1'", AT, '2026-12-01T10:05:00.000Z');
  run(f.db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.author'");
  // Its last turn ended (idle, by its hooks); the developer has since typed a prompt Codex reports only when this turn ends.
  run(f.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', ?, 2, 'demo.1.reviewer', 'codex', 'agent-turn-complete', NULL, '{}')", AT);
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'running');
  assert.deepEqual(f.killed, []);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'park-busy'").get() as { n: number }).n, 1);
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'park-busy'").get() as { n: number }).n, 1, 'recorded once');

  // The turn ends: idle again, and ended.
  sessions['r2'] = 'alive';
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'ended');
});

test('a session left running for a draft in its input box: the event log says so without the draft', (t) => {
  const f = pair(t, { r2: 'draft' });
  run(f.db, "UPDATE tasks SET park_requested_at = ?, parked_at = ?, parked_how = 'park' WHERE id = 'demo.1'", AT, '2026-12-01T10:05:00.000Z');
  run(f.db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.author'");
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.equal(status(f.db, 'demo.1.reviewer'), 'running');
  const logged = (f.db.prepare('SELECT detail FROM events').all() as { detail: string }[]).map((r) => r.detail).join('\n');
  assert.match(logged, /claude-reviewer left running for now: it is busy \(input box holds unsent text\) with nothing Callboard sent it in progress/);
  assert.doesNotMatch(logged, /private draft marker/);
});

test('a note request held for a draft in the input box: the hold says so without the draft', (t) => {
  const f = pair(t, { r1: 'alive', r2: 'draft' });
  // Both confirmed and idle by their hooks; the reviewer's input box holds a draft.
  for (const [n, role] of [[1, 'author'], [2, 'reviewer']] as const) {
    run(f.db, "UPDATE participants SET verified = 1, harness_session = ?, adapter_tag = 't' WHERE id = ?", `s${n}`, `demo.1.${role}`);
    run(f.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'claude', 'Stop', ?, '{}')", `h${n}`, AT, n, `demo.1.${role}`, `s${n}`);
  }
  parkTask(f.ctx, q.task(f.db, 'demo.1')!);
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  const h = f.db.prepare("SELECT status, hold_reason FROM handoffs WHERE kind = 'park-note' AND to_participant = 'demo.1.reviewer'").get() as { status: string; hold_reason: string };
  assert.deepEqual({ ...h }, { status: 'pending', hold_reason: 'waiting: claude-reviewer: input box holds unsent text' });
  assert.ok(!f.typed.some((x) => x.startsWith('r2:')), 'nothing typed into the reviewer');
  const stored = [h.hold_reason, ...(f.db.prepare('SELECT detail FROM events').all() as { detail: string }[]).map((r) => r.detail)].join('\n');
  assert.doesNotMatch(stored, /private draft marker/);
});

test('two sessions of one name are told apart by role in the park lines: the status line, the attention item, and whose note is in', (t) => {
  const f = pair(t);
  run(f.db, "UPDATE participants SET agent_name = 'helper'");
  run(f.db, "UPDATE tasks SET park_requested_at = ? WHERE id = 'demo.1'", AT);
  const clock = (iso: string) => iso.slice(11, 16);
  const task = () => ({ ...q.task(f.db, 'demo.1')!, ini_name: 'Demo' });
  assert.match(parkLine(f.ctx, task(), clock)!, /waiting for handoff notes from helper \(author\), helper \(reviewer\) until/);
  assert.match(parkedItem(f.ctx, task(), clock)!.text, /waiting for handoff notes from helper \(author\), helper \(reviewer\);/);
  // The author's note is in: the line names the reviewer as the one still owed.
  run(f.db, "INSERT INTO handoff_notes (participant_id, launch_id, task_id, at, text) VALUES ('demo.1.author', 1, 'demo.1', ?, 'where I am')", '2026-12-01T10:01:00.000Z');
  assert.match(parkLine(f.ctx, task(), clock)!, /waiting for handoff notes from helper \(reviewer\) until/);
  run(f.db, "UPDATE participants SET agent_name = 'claude-reviewer' WHERE id = 'demo.1.reviewer'");
  assert.match(parkLine(f.ctx, task(), clock)!, /waiting for handoff notes from claude-reviewer until/, 'a name of its own needs no role');
});

test("a round the recipient signed before the park is no answer to the park's request for a note", (t) => {
  const f = pair(t, { r1: 'busy', r2: 'busy' });
  run(f.db, "INSERT INTO rounds (task_id, n, agent, role, verdict, commit_sha, hash, seen_at) VALUES ('demo.1', 1, 'claude-reviewer', 'reviewer', 'converged', 'c1', 'h1', ?)", AT);
  parkTask(f.ctx, q.task(f.db, 'demo.1')!);
  const h = f.db.prepare("SELECT base_round FROM handoffs WHERE kind = 'park-note' AND to_participant = 'demo.1.reviewer'").get() as { base_round: number };
  assert.equal(h.base_round, 1);
});
