// What the watcher does with a close that left a session running, and what
// its close of a merged task does when /exit cannot be typed, under
// orderings the end-to-end tests cannot pause at: a pair whose reviewer
// ended (its worktree removed, its path taken again) while the author was
// left running, an author whose tmux session is gone rather than dead, and
// an adapter that refuses the /exit, and a tmux that cannot be asked (a
// session whose state is unknown is never taken for gone). No tmux: the
// rows written directly, a real git repository for the worktree checks, an
// adapter that answers from a script, and a frozen clock. Which tmux
// failures read as no session is checked against tmux itself at the end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import { ingestSpool, type Ctx } from '../src/engine.ts';
import { parkPass, parkTask } from '../src/park.ts';
import { writeSpool } from '../src/spool.ts';
import { closeTask, finishLeftCloses, leftoverSessions, reopenTask } from '../src/close.ts';
import { TmuxAdapter } from '../src/adapters/tmux.ts';
import { frozenClock, tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';

/** What tmux says of the author's session: live, a dead pane, no session, or nothing (it could not be asked). */
type Look = 'live' | 'dead' | 'gone' | 'unreachable';

interface Fake { ctx: Ctx; db: DB; killed: string[]; typed: string[]; authorWorktree: string; reviewerWorktree: string; out: string[] }

/**
 * demo.1 on feat/x in a real repository, with a launched author (L1, ref
 * r1) and a launched reviewer (L2, ref r2). `closed`: the task was closed,
 * the reviewer's session ended, and the author's left running (offline, or
 * running and idle with `running`); the reviewer's worktree path holds a clean checkout of main made since,
 * which is not the reviewer's. Otherwise the task is open and both run.
 */
function pair(t: { after: (fn: () => void) => void }, o: { closed: boolean; author: Look; running?: boolean; afterExit?: Look; deliver?: boolean }): Fake {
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
  // The author's worktree is Callboard's, clean, and merged: a close that ends the author removes it.
  const authorWorktree = join(repo, '.callboard-worktrees', 'feat-x-author');
  git('worktree', 'add', '-q', '--detach', authorWorktree, 'main');
  const reviewerWorktree = join(repo, '.callboard-worktrees', 'feat-x-reviewer');
  if (o.closed) git('worktree', 'add', '-q', '--detach', reviewerWorktree, 'main');

  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, created_at, delivery) VALUES ('demo', 'Demo', 'acme', ?, 1)", AT);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/x', 'main', '', ?)", repo, AT);
  if (o.closed) run(db, "UPDATE tasks SET closed_at = ?, outcome = 'converged', close_started_at = ?, close_progress_at = ?, close_finished_at = ? WHERE id = 'demo.1'", AT, AT, AT, AT);
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag, worktree_created) VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'claude-author', ?, 'r1', 1, 's1', 't', 1)",
    authorWorktree, o.closed && !o.running ? 'offline' : 'running');
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status, adapter_ref, verified, harness_session, adapter_tag, worktree_created) VALUES ('demo.1.reviewer', 'demo.1', 'reviewer', 'claude', ?, 'claude-reviewer', ?, 'r2', 1, 's2', 't', 1)",
    reviewerWorktree, o.closed ? 'ended' : 'running');
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (1, 'demo.1.author', 'confirmed', 'r1', ?, ?)", AT, AT);
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (2, 'demo.1.reviewer', ?, 'r2', ?, ?)", o.closed ? 'ended' : 'confirmed', AT, AT);
  for (const [n, p] of [[1, 'author'], [2, 'reviewer']] as const) {
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'claude', 'Stop', ?, '{}')", `h${n}`, AT, n, `demo.1.${p}`, `s${n}`);
  }

  const out: string[] = [];
  const f: Fake = { ctx: undefined as never, db, killed: [], typed: [], authorWorktree, reviewerWorktree, out };
  let exited = false;
  const author = (): Look => (exited && o.afterExit ? o.afterExit : o.author);
  const look = (ref: string): object | null => {
    const base = { tag: 't', screen: '❯', rawScreen: '❯ ' };
    if (ref === 'r2') return o.closed ? null : { ...base, launchId: 2, alive: true, exitStatus: null };
    const a = author();
    if (a === 'gone' || a === 'unreachable') return null;
    return { ...base, launchId: 1, alive: a === 'live', exitStatus: a === 'live' ? null : 0 };
  };
  const adapter = {
    inspect: look,
    status: look,
    absent: (ref: string) => (ref === 'r2' ? o.closed : author() === 'gone'),
    settledIdle: (ref: string) => ({ idle: true, why: 'idle at input', info: look(ref) }),
    // No pane process to look under for background work.
    sessions: () => new Map(),
    kill: (ref: string) => void f.killed.push(ref),
    deliver: (_ref: string, text: string) => {
      if (o.deliver === false) return { accepted: false, detail: "tmux load-buffer: can't connect" };
      f.typed.push(text);
      if (text === '/exit') exited = true;
      return { accepted: true, detail: '' };
    },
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
  assert.ok(!existsSync(f.authorWorktree), 'its clean, merged worktree is removed');
  finishLeftCloses(f.ctx);
  assert.equal(events(f, 'session-ended').length, 1, 'finished once');
});

test('a left session whose state tmux cannot give is not taken for gone: the close stays unfinished and its worktree stays', (t) => {
  const f = pair(t, { closed: true, author: 'unreachable' });
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'offline', f.out.join('\n'));
  assert.ok(existsSync(f.authorWorktree));
  assert.deepEqual(events(f, 'session-ended'), []);
});

test('a close that cannot read the session after /exit never takes it for gone: the session is left, and its worktree stays', (t) => {
  const f = pair(t, { closed: false, author: 'live', afterExit: 'unreachable' });
  const r = closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'test' });
  const out = r.lines.join('\n');
  assert.match(out, /demo\.1\.author \([^)]*\): \/exit typed; no exit within 15s; left running/);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.ok(existsSync(f.authorWorktree), out);
  assert.ok(r.leftRunning.includes('demo.1.author'), r.leftRunning.join(', '));
});

test('a close that cannot read a session at all leaves it, and its worktree, for a close that can', (t) => {
  const f = pair(t, { closed: false, author: 'unreachable' });
  const r = closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'test' });
  const out = r.lines.join('\n');
  assert.match(out, /demo\.1\.author \([^)]*\): Callboard could not read its tmux session; left as it is/);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.ok(existsSync(f.authorWorktree), out);
});

test('tmux says a session is absent only when its server answers without it, or no process listens on its socket any longer; a server it cannot reach is not proof', (t) => {
  // tmux keeps its sockets under TMUX_TMPDIR/tmux-<uid>; this test's own, so no real server is touched.
  const dir = tempDir(t);
  const was = process.env['TMUX_TMPDIR'];
  process.env['TMUX_TMPDIR'] = dir;
  t.after(() => {
    if (was === undefined) delete process.env['TMUX_TMPDIR'];
    else process.env['TMUX_TMPDIR'] = was;
  });
  const sockets = join(dir, `tmux-${process.getuid?.() ?? 0}`);
  mkdirSync(sockets, { mode: 0o700 });
  // Which sockets a process listens on, as /proc/net/unix lists them, each under the path it was bound to.
  const listening = join(dir, 'net-unix');
  const wasProc = process.env['CALLBOARD_PROC_NET_UNIX'];
  process.env['CALLBOARD_PROC_NET_UNIX'] = listening;
  t.after(() => {
    if (wasProc === undefined) delete process.env['CALLBOARD_PROC_NET_UNIX'];
    else process.env['CALLBOARD_PROC_NET_UNIX'] = wasProc;
  });
  const header = 'Num       RefCount Protocol Flags    Type St Inode Path\n';
  writeFileSync(listening, header);
  assert.equal(new TmuxAdapter('cb-absent-none').absent('demo-1-author'), true, 'no server runs');
  // The socket's file was moved or removed while its server, and the session, still run: tmux cannot connect, but that is not proof.
  writeFileSync(listening, `${header}0000000000000000: 00000002 00000000 00010000 0001 01 1532826917 ${join(sockets, 'cb-absent-none')}\n`);
  assert.equal(new TmuxAdapter('cb-absent-none').absent('demo-1-author'), false, 'a server still listens on the path');
  // No /proc to look in: nothing proves the server gone.
  process.env['CALLBOARD_PROC_NET_UNIX'] = join(dir, 'no-such-file');
  assert.equal(new TmuxAdapter('cb-absent-none').absent('demo-1-author'), false, 'no way to tell');
  process.env['CALLBOARD_PROC_NET_UNIX'] = listening;
  // A socket tmux cannot open: permission denied, as for a socket of another user's.
  writeFileSync(join(sockets, 'cb-absent-denied'), '');
  chmodSync(join(sockets, 'cb-absent-denied'), 0);
  assert.equal(new TmuxAdapter('cb-absent-denied').absent('demo-1-author'), false, 'a server that cannot be reached');
});

test('a left session still running keeps the close unfinished', (t) => {
  const f = pair(t, { closed: true, author: 'live' });
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'offline');
  assert.deepEqual(f.killed, []);
});

test('a left session that is idle again takes /exit on the next pass, which finishes its close', (t) => {
  const f = pair(t, { closed: true, author: 'live', running: true, afterExit: 'dead' });
  finishLeftCloses(f.ctx);
  assert.deepEqual(f.typed, ['/exit']);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended', f.out.join('\n'));
  assert.ok(!existsSync(f.authorWorktree), 'its clean, merged worktree is removed');
});

test('a left session that ignores /exit is typed into once, then left to the developer, until a reopened task is closed again', (t) => {
  const f = pair(t, { closed: true, author: 'live', running: true });
  finishLeftCloses(f.ctx);
  finishLeftCloses(f.ctx);
  assert.deepEqual(f.typed, ['/exit']);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.ok(existsSync(f.authorWorktree));
  assert.deepEqual(f.killed, [], 'never killed without --force');
  assert.match(events(f, 'session-left').at(-1)!.detail, /\/exit typed; no exit within 15s; left running/);
  assert.deepEqual(leftoverSessions(f.ctx).map((l) => l.pending), [false]);

  reopenTask(f.db, q.task(f.db, 'demo.1')!);
  run(f.db, "UPDATE tasks SET closed_at = ? WHERE id = 'demo.1'", AT);
  finishLeftCloses(f.ctx);
  assert.deepEqual(f.typed, ['/exit', '/exit']);
});

test('a left session /exit could not be typed into is tried again on the next pass', (t) => {
  const f = pair(t, { closed: true, author: 'live', running: true, deliver: false });
  finishLeftCloses(f.ctx);
  finishLeftCloses(f.ctx);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.deepEqual(leftoverSessions(f.ctx).map((l) => l.pending), [true]);
  assert.equal(events(f, 'close-waits').length, 1, 'said once');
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

/** The launches whose handoff notes are kept, after a note from launch `n` of the author is ingested. */
const noteFrom = (f: Fake, n: number) => {
  writeSpool('handoff-note', { task: 'demo.1', text: `from L${n}`, participant: 'demo.1.author', launch: String(n), as: null, at: AT });
  ingestSpool(f.ctx);
  return (f.db.prepare('SELECT launch_id FROM handoff_notes ORDER BY id').all() as { launch_id: number }[]).map((r) => r.launch_id);
};
const refusals = (f: Fake) => (f.db.prepare('SELECT reason FROM rejected_signals ORDER BY id').all() as { reason: string }[]).map((r) => r.reason);

test('a closed task keeps a late note only from the launch a park asked for one, not from one started since', (t) => {
  const f = pair(t, { closed: true, author: 'live', running: true });
  run(f.db, "INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, launch_id, created_at, sending_at, sent_at) VALUES ('demo.1', 'k', 'park-note', 'demo.1.author', 'feat/x', 0, '', 'sent', 1, ?, ?, ?)", AT, AT, AT);
  run(f.db, "UPDATE launches SET status = 'ended' WHERE id = 1");
  run(f.db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (3, 'demo.1.author', 'confirmed', 'r3', ?, ?)", AT, AT);
  assert.deepEqual(noteFrom(f, 3), []);
  assert.match(refusals(f).join('\n'), /^handoff-note for demo\.1, which is closed/);
  assert.deepEqual(noteFrom(f, 1), [1], 'the launch that was asked may answer late');
  assert.equal(refusals(f).length, 1);
});

test('a park request tmux refused to type asked nobody: a note after the close is rejected', (t) => {
  const f = pair(t, { closed: false, author: 'live', deliver: false });
  parkTask(f.ctx, q.task(f.db, 'demo.1')!);
  parkPass(f.ctx, q.task(f.db, 'demo.1')!);
  assert.match((f.db.prepare("SELECT hold_reason FROM handoffs WHERE to_participant = 'demo.1.author'").get() as { hold_reason: string }).hold_reason, /^adapter refused/);
  closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'test' });
  assert.deepEqual(noteFrom(f, 1), []);
  assert.match(refusals(f).join('\n'), /^handoff-note for demo\.1, which is closed/);
});
