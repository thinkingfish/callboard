// What the watcher does with a close that left a session running, and what
// its close of a merged task does when /exit cannot be typed, under
// orderings the end-to-end tests cannot pause at: a pair whose reviewer
// ended (its worktree removed, its path taken again) while the author was
// left running, an author whose tmux session is gone rather than dead, and
// an adapter that refuses the /exit. No tmux: the rows written directly, a
// real git repository for the worktree checks, an adapter that answers from
// a script, and a frozen clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import { closeTask, finishLeftCloses } from '../src/close.ts';
import { frozenClock, tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';

/** What tmux says of the author's session: live, a dead pane, or no session. */
type Look = 'live' | 'dead' | 'gone';

interface Fake { ctx: Ctx; db: DB; killed: string[]; reviewerWorktree: string; out: string[] }

/**
 * demo.1 on feat/x in a real repository, with a launched author (L1, ref
 * r1) and a launched reviewer (L2, ref r2). `closed`: the task was closed,
 * the reviewer's session ended, and the author's left running (offline);
 * the reviewer's worktree path holds a clean checkout of main made since,
 * which is not the reviewer's. Otherwise the task is open and both run.
 */
function pair(t: { after: (fn: () => void) => void }, o: { closed: boolean; author: Look; deliver?: boolean }): Fake {
  const dir = tempDir(t);
  frozenClock(t, dir);
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  mkdirSync(join(dir, 'home'));
  const db = openDb(join(dir, 'home', 'callboard.db'));
  t.after(() => {
    db.close();
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  });
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README'), 'demo\n');
  git('add', 'README');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'init');
  const authorWorktree = join(dir, 'author');
  mkdirSync(authorWorktree);
  const reviewerWorktree = join(repo, '.callboard-worktrees', 'feat-x-reviewer');
  mkdirSync(join(repo, '.callboard-worktrees'));
  if (o.closed) git('worktree', 'add', '-q', '--detach', reviewerWorktree, 'main');

  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at, delivery) VALUES ('demo', 'Demo', 'acme', ?, 1)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/x', 'main', '', ?)", repo, AT);
  if (o.closed) run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged', close_started_at = ?, close_progress_at = ?, close_finished_at = ? WHERE id = 'demo.1'", AT, AT, AT, AT);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag, worktree_created) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'claude-author', ?, 'r1', 1, 's1', 't', 1)",
    authorWorktree, o.closed ? 'offline' : 'running');
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag, worktree_created) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'claude-reviewer', ?, 'r2', 1, 's2', 't', 1)",
    reviewerWorktree, o.closed ? 'ended' : 'running');
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'demo.1.author', 'confirmed', 'r1', ?, ?)", AT, AT);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (2, 'demo.1.reviewer', ?, 'r2', ?, ?)", o.closed ? 'ended' : 'confirmed', AT, AT);
  for (const [n, p] of [[1, 'author'], [2, 'reviewer']] as const) {
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'claude', 'Stop', ?, '{}')", `h${n}`, AT, n, `demo.1.${p}`, `s${n}`);
  }

  const out: string[] = [];
  const f: Fake = { ctx: undefined as never, db, killed: [], reviewerWorktree, out };
  const look = (ref: string): object | null => {
    const base = { tag: 't', screen: '❯', rawScreen: '❯ ' };
    if (ref === 'r2') return o.closed ? null : { ...base, launchId: 2, alive: true, exitStatus: null };
    if (o.author === 'gone') return null;
    return { ...base, launchId: 1, alive: o.author === 'live', exitStatus: o.author === 'live' ? null : 0 };
  };
  const adapter = {
    inspect: look,
    status: look,
    settledIdle: (ref: string) => ({ idle: true, why: 'idle at input', info: look(ref) }),
    kill: (ref: string) => void f.killed.push(ref),
    deliver: () => (o.deliver === false ? { accepted: false, detail: "tmux load-buffer: can't connect" } : { accepted: true, detail: '' }),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
  };
  f.ctx = { db, adapter: adapter as unknown as Ctx['adapter'], out: (s: string) => void out.push(s) };
  return f;
}

const events = (f: Fake, kind: string) => (f.db.prepare('SELECT participant_id, detail FROM events WHERE kind = ? ORDER BY id').all(kind) as { participant_id: string; detail: string }[]);

test('finishing a left close touches only the sessions it left: a checkout made since at an ended participant\'s old worktree path stays', (t) => {
  const f = pair(t, { closed: true, author: 'dead' });
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended', f.out.join('\n'));
  assert.deepEqual(f.killed, ['r1']);
  assert.ok(existsSync(f.reviewerWorktree), 'the checkout at the reviewer\'s old path is not the reviewer\'s');
  assert.deepEqual([...events(f, 'worktree-removed'), ...events(f, 'worktree-kept')].filter((e) => e.participant_id === 'demo.1.reviewer'), []);
});

test('a session a close left running that is gone altogether, not a dead pane, is finished by the next pass', (t) => {
  const f = pair(t, { closed: true, author: 'gone' });
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended', f.out.join('\n'));
  assert.match(events(f, 'session-ended').map((e) => e.detail).join('\n'), /L1 author claude r1: no session left to end/);
  assert.deepEqual(f.killed, []);
  finishLeftCloses(f.ctx);
  assert.equal(events(f, 'session-ended').length, 1, 'finished once');
});

test('a left session still running keeps the close unfinished', (t) => {
  const f = pair(t, { closed: true, author: 'live' });
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'offline');
  assert.deepEqual(f.killed, []);
});

test("the watcher's close keeps the task open when /exit cannot be typed into a ready session, and leaves nothing over", (t) => {
  const f = pair(t, { closed: false, author: 'live', deliver: false });
  const r = closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'test', waitReady: true });
  assert.equal(q.task(f.db, 'demo.1')!.closed_at, null, r.lines.join('\n'));
  assert.match(r.refused.join('\n'), /demo\.1\.author \(claude-author\) is not ready for \/exit: \/exit could not be typed \(tmux load-buffer: can't connect\)/);
  assert.deepEqual(r.leftRunning, []);
  assert.deepEqual(events(f, 'session-left'), []);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
});
