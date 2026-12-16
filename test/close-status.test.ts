// What close records once a session stops showing live after its /exit,
// under orderings tmux produces but the end-to-end tests cannot pause at:
// a pane tmux marks dead before it has reaped the process (and so has no
// exit status yet), a status that never comes, no session left, and
// another launch under the session's name. No tmux: the rows written
// directly, an adapter that answers from a script, and a frozen clock, so
// close's waits take no time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import { EXIT_STATUS_WAIT_MS, closeTask, endLaunchedSession } from '../src/close.ts';
import { frozenClock, tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';

/** What tmux says of the session at one look: live, a dead pane (with its status, or none yet), no session, or another launch. */
type Look = 'live' | { dead: number | null } | 'gone' | 'other';

interface Fake { ctx: Ctx; db: DB; killed: string[]; looks: number; worktree: string }

/**
 * A task whose author (L1, ref r1) is running, verified, and idle by its
 * hooks. After /exit, each look at the session takes the next entry of
 * looks; the last one repeats.
 */
function author(t: { after: (fn: () => void) => void }, looks: Look[]): Fake {
  const dir = tempDir(t);
  frozenClock(t, dir);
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
  const worktree = join(dir, 'worktree');
  mkdirSync(worktree);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag, worktree_created) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'claude-author', 'running', 'r1', 1, 's1', 't', 1)", worktree);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'demo.1.author', 'confirmed', 'r1', ?, ?)", AT, AT);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', ?, 1, 'demo.1.author', 'claude', 'Stop', 's1', '{}')", AT);
  const f: Fake = { ctx: undefined as never, db, killed: [], looks: 0, worktree };
  let exited = false;
  const look = (): object | null => {
    const l: Look = exited ? looks[Math.min(f.looks++, looks.length - 1)]! : 'live';
    if (l === 'gone') return null;
    const base = { tag: 't', screen: '❯', rawScreen: '❯ ' };
    if (l === 'live') return { ...base, launchId: 1, alive: true, exitStatus: null };
    if (l === 'other') return { ...base, launchId: 2, alive: true, exitStatus: null };
    return { ...base, launchId: 1, alive: false, exitStatus: l.dead };
  };
  const adapter = {
    inspect: look,
    status: look,
    // The fixture's tmux always answers: no session is a confirmed absence.
    absent: () => true,
    settledIdle: () => ({ idle: true, why: 'idle at input', info: look() }),
    // No pane process to look under for background work.
    sessions: () => new Map(),
    kill: (ref: string) => void f.killed.push(ref),
    deliver: (_ref: string, text: string) => {
      if (text === '/exit') exited = true;
      return { accepted: true, detail: '' };
    },
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
  };
  f.ctx = { db, adapter: adapter as unknown as Ctx['adapter'], out: () => {} };
  return f;
}

const close = (f: Fake): string => {
  const p = q.participant(f.db, 'demo.1.author')!;
  return endLaunchedSession(f.ctx, p, q.latestLaunch(f.db, p.id)!);
};

test('a pane tmux marks dead before it has the exit status: close reads it again and records the status once tmux has it', (t) => {
  const f = author(t, [{ dead: null }, { dead: null }, { dead: 0 }]);
  assert.match(close(f), /\/exit typed; pane dead after [\d.]+s \(exit status 0\); tmux session killed$/);
  assert.deepEqual(f.killed, ['r1']);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
});

test('a dead pane whose status never comes: close says tmux recorded none, after waiting a bounded time', (t) => {
  const f = author(t, [{ dead: null }]);
  assert.match(close(f), /\/exit typed; pane dead after [\d.]+s \(tmux recorded no exit status within 2\.0s\); tmux session killed$/);
  assert.equal(EXIT_STATUS_WAIT_MS, 2000);
  assert.ok(f.looks > 2 && f.looks <= EXIT_STATUS_WAIT_MS / 50 + 1, `looked ${f.looks} times`);
  assert.deepEqual(f.killed, ['r1']);
});

test('no session left after /exit reads as gone, not as a dead pane, and nothing is killed', (t) => {
  const f = author(t, ['gone']);
  assert.match(close(f), /\/exit typed; session gone after [\d.]+s$/);
  assert.deepEqual(f.killed, []);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
});

const left = (f: Fake) => (f.db.prepare("SELECT detail FROM events WHERE kind = 'session-left'").all() as { detail: string }[]).map((r) => r.detail);

test('another launch under the session name after /exit is left alone, and the participant is not ended', (t) => {
  const f = author(t, ['other']);
  assert.match(close(f), /\/exit typed; after [\d.]+s the session named r1 carries another launch; left alone$/);
  assert.deepEqual(f.killed, []);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.notEqual(q.latestLaunch(f.db, 'demo.1.author')!.status, 'ended');
  assert.match(left(f).join('\n'), /L1 author: \/exit typed; after [\d.]+s the session named r1 carries another launch; left alone/);
});

test('a dead pane that another launch replaces while close waits for its status is left alone, and the participant is not ended', (t) => {
  const f = author(t, [{ dead: null }, { dead: null }, 'other']);
  assert.match(close(f), /\/exit typed; after [\d.]+s the session named r1 carries another launch; left alone$/);
  assert.deepEqual(f.killed, []);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
});

test('a dead pane whose session goes while close waits for its status reads as gone, and nothing is killed', (t) => {
  const f = author(t, [{ dead: null }, 'gone']);
  assert.match(close(f), /\/exit typed; session gone after [\d.]+s$/);
  assert.deepEqual(f.killed, []);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
});

test('a close that finds another launch under the session name after /exit keeps the worktree that launch may use', (t) => {
  const f = author(t, ['other']);
  const r = closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'spec changed' });
  const out = r.lines.join('\n');
  assert.match(out, /demo\.1\.author \([^)]*\): \/exit typed; after [\d.]+s the session named r1 carries another launch; left alone/);
  assert.match(out, new RegExp(`worktree ${f.worktree}: kept; demo\\.1\\.author's session was not ended`));
  assert.ok(existsSync(f.worktree));
  assert.deepEqual(f.killed, []);
});
