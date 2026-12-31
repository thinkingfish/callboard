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
import { parkLine, parkPass, parkTask, parkedItem } from '../src/park.ts';
import { writeSpool } from '../src/spool.ts';
import { closeAnswered, closeMerged, closeTask, finishLeftCloses, leftoverSessions, reopenTask } from '../src/close.ts';
import { TmuxAdapter, TmuxTimeout, stripSgr } from '../src/adapters/tmux.ts';
import { attention } from '../src/view.ts';
import { onPausePoint } from '../src/faults.ts';
import { schedulePass } from '../src/schedule.ts';
import { frozenClock, tempDir } from './helpers.ts';
import { noSockets } from './sockets.ts';

const AT = '2026-12-01T10:00:00.000Z';

/** What tmux says of the author's session: live, a dead pane, no session, or nothing (it could not be asked). */
type Look = 'live' | 'dead' | 'gone' | 'unreachable';

interface Fake { ctx: Ctx; db: DB; killed: string[]; typed: string[]; authorWorktree: string; reviewerWorktree: string; out: string[]; repo: string; adapter: Record<string, unknown>; advance: (ms: number) => void }

/**
 * demo.1 on feat/x in a real repository, with a launched author (L1, ref
 * r1) and a launched reviewer (L2, ref r2). `closed`: the task was closed,
 * the reviewer's session ended, and the author's left running (offline, or
 * running and idle with `running`); the reviewer's worktree path holds a clean checkout of main made since,
 * which is not the reviewer's. Otherwise the task is open and both run.
 */
function pair(t: { after: (fn: () => void) => void }, o: { closed: boolean; author: Look; running?: boolean; afterExit?: Look; deliver?: boolean }): Fake {
  const dir = tempDir(t);
  const { advance } = frozenClock(t, dir);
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
  const f: Fake = { ctx: undefined as never, db, killed: [], typed: [], authorWorktree, reviewerWorktree, out, repo, adapter: {}, advance };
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
  f.adapter = adapter;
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
  if (noSockets(t)) return;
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

// ---------------------------------------------------------------- one /exit per launch

const RULE = '─'.repeat(40);
/** Claude Code's screen with this in its input box, as it draws it: between two rules. */
const box = (text: string) => `● Done.\n${RULE}\n❯ ${text}\n${RULE}\n  ? for shortcuts`;

interface Stall { screen: string; dead: boolean; reviewer: 'idle' | 'busy' | 'dead'; exit: 'unsure' | 'ok' }

/**
 * An open pair whose author's screen the test sets and the real adapter
 * judges. /exit typed into the author goes unanswered (unsure), or is taken
 * and the session stays; the reviewer exits when it is typed one.
 */
function stalled(f: Fake, o: Partial<Stall> = {}): Stall {
  const s: Stall = { screen: box(''), dead: false, reviewer: 'idle', exit: 'unsure', ...o };
  const real = new TmuxAdapter();
  const info = (ref: string) => {
    const mine = ref === 'r1';
    const dead = mine ? s.dead : s.reviewer === 'dead';
    const raw = mine ? s.screen : s.reviewer === 'busy' ? `✻ Working… (esc to interrupt)\n${box('')}` : box('');
    return { tag: 't', launchId: mine ? 1 : 2, alive: !dead, exitStatus: dead ? 0 : null, screen: stripSgr(raw), rawScreen: raw };
  };
  Object.assign(f.adapter, {
    inspect: info, status: info, absent: () => false,
    screenLooksIdle: (i: never) => real.screenLooksIdle(i),
    settledIdle: (ref: string) => ({ ...real.screenLooksIdle(info(ref)), info: info(ref) }),
    deliver: (ref: string, text: string) => {
      f.typed.push(`${ref} ${text}`);
      if (ref === 'r2') s.reviewer = 'dead';
      else if (s.exit === 'unsure') return { accepted: false, unsure: true, detail: 'tmux did not answer within 10s' };
      return { accepted: true, detail: '' };
    },
  });
  return s;
}

/** The pair's review converged at round 1, on a commit its base has too. */
function converged(f: Fake): string {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: f.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('branch', 'feat/x', 'main');
  const head = git('rev-parse', 'feat/x');
  const store = join(f.repo, '.git', 'review-feedback');
  mkdirSync(join(store, 'threads', 'feat-x'), { recursive: true });
  writeFileSync(join(store, 'VERSION'), '3\n');
  writeFileSync(join(store, 'threads', 'feat-x', `001-claude-reviewer-${head.slice(0, 7)}.md`),
    `---\nround:       1\nagent:       claude-reviewer\nrole:        reviewer\nverdict:     converged\nbranch:      feat/x\nbase:        main\ncommit:      ${head}\nmerge_base:  ${head}\nwritten:     2026-12-01T10:00:00+0000\n---\n\nNothing.\n`);
  run(f.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) VALUES ('demo.1', 'x', ?, '[]', 0, ?)", head, AT);
  return head;
}

/** The pair converged and was acknowledged, and its PR merged: the watcher closes it once its sessions are ready. */
function merged(f: Fake): void {
  const head = converged(f);
  run(f.db, "INSERT INTO acks (task_id, round, commit_sha, at, via) VALUES ('demo.1', 1, ?, ?, 'ack')", head, AT);
  run(f.db, "INSERT INTO prs (task_id, number, url, repo, state, recorded_at) VALUES ('demo.1', 7, 'https://example.invalid/7', 'acme/demo', 'MERGED', ?)", AT);
}

/** The pair converged with no commits, and the developer answered "close it": the watcher closes it once its sessions are ready. */
function answered(f: Fake): void {
  const head = converged(f);
  run(f.db, "INSERT INTO questions (id, task_id, raised_by, text, status, created_at, kind, commit_sha, round, answer, answered_via, answered_at) VALUES (1, 'demo.1', 'demo.1.author', 'No commits: close it?', 'answered', ?, 'no-pr', ?, 1, 'close it', 'callboard', ?)", AT, head, AT);
}

const exits = (f: Fake) => f.typed.filter((x) => x === 'r1 /exit').length;
const closedAt = (f: Fake) => q.task(f.db, 'demo.1')!.closed_at;

for (const [close, make, closeIt] of [['a merged close', merged, closeMerged], ['the close you asked for with "close it"', answered, closeAnswered]] as const) {
  for (const [what, exit, after] of [
    ['tmux did not answer for, its box empty since', 'unsure', ''],
    ['tmux did not answer for, left unsubmitted in the box', 'unsure', '/exit'],
    ['was taken and changed nothing', 'ok', ''],
  ] as const) {
    test(`${close} types one /exit into a session whose /exit ${what}, and closes once the other session is ready`, (t) => {
      const f = pair(t, { closed: false, author: 'live' });
      make(f);
      const s = stalled(f, { exit });
      // The reviewer turns busy after the readiness check, so the first close types the author's /exit and then waits.
      const settled = f.adapter['settledIdle'] as (ref: string) => object;
      f.adapter['deliver'] = ((was) => (ref: string, text: string) => {
        if (ref === 'r1') s.reviewer = 'busy';
        return was(ref, text);
      })(f.adapter['deliver'] as (ref: string, text: string) => object);
      assert.ok(settled);
      closeIt(f.ctx);
      assert.equal(exits(f), 1, f.out.join('\n'));
      assert.equal(closedAt(f), null, 'the reviewer is not ready');
      s.screen = box(after);
      s.reviewer = 'idle';
      closeIt(f.ctx);
      assert.equal(exits(f), 1, 'no second /exit');
      assert.ok(closedAt(f), f.out.join('\n'));
      assert.equal(q.participant(f.db, 'demo.1.reviewer')!.status, 'ended');
      assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
      assert.ok(existsSync(f.authorWorktree));
      assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
      assert.deepEqual(leftoverSessions(f.ctx).map((l) => l.p.id), ['demo.1.author']);
      finishLeftCloses(f.ctx);
      assert.equal(exits(f), 1);
      // The /exit takes effect late: the close finishes.
      s.dead = true;
      finishLeftCloses(f.ctx);
      assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
    });
  }
}

test('a scheduled run whose session turns busy after the close checked it stays open, and is closed once that session is idle (I244)', (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  merged(f);
  execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/acme/demo.git'], { cwd: f.repo, stdio: 'ignore' });
  run(f.db, "UPDATE prs SET head_oid = (SELECT commit_sha FROM submissions), head_ref = 'feat/x', head_repo = 'acme/demo', base_ref = 'main' WHERE task_id = 'demo.1'");
  run(f.db, `INSERT INTO schedules (id, initiative_id, name, title, brief, every, at_min, tz, template, repo, branch_prefix, pr_policy, since, counts_from, paused_at, created_at)
    VALUES (1, 'demo', 'nightly', 'nightly', 'x', 'day', 360, 'UTC', 'pair', ?, 'feat/', 'auto-merge', ?, ?, ?, ?)`, f.repo, AT, AT, AT, AT);
  run(f.db, "INSERT INTO schedule_runs (schedule_id, due_at, since, until, status, task_id, at) VALUES (1, ?, ?, ?, 'queued', 'demo.1', ?)", AT, AT, AT, AT);
  const s = stalled(f, { exit: 'ok' });
  t.after(() => onPausePoint(null));
  onPausePoint((p) => {
    if (p === 'close-checked') s.screen = `✻ Working… (esc to interrupt)\n${box('')}`;
  });
  schedulePass(f.ctx);
  assert.equal(closedAt(f), null, 'the author works: the run stays open');
  assert.deepEqual([f.typed, f.killed, events(f, 'session-left')], [[], [], []], 'the session is left alone');
  assert.equal(events(f, 'close-waits').length, 1);

  onPausePoint(null);
  schedulePass(f.ctx);
  assert.equal(closedAt(f), null, 'still working');
  s.screen = box('');
  // Idle again, it takes the /exit and exits.
  f.adapter['deliver'] = ((was) => (ref: string, text: string) => {
    if (ref === 'r1') s.dead = true;
    return was(ref, text);
  })(f.adapter['deliver'] as (ref: string, text: string) => object);
  schedulePass(f.ctx);
  assert.ok(closedAt(f), f.out.join('\n'));
  assert.deepEqual(f.typed, ['r1 /exit', 'r2 /exit']);
  assert.deepEqual(['author', 'reviewer'].map((r) => q.participant(f.db, `demo.1.${r}`)!.status), ['ended', 'ended']);
  assert.equal((f.db.prepare('SELECT status FROM schedule_runs').get() as { status: string }).status, 'succeeded');
});

/** The developer typed into the author's session: a hold on it. */
function hold(f: Fake): void {
  run(f.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('typed', ?, 1, 'demo.1.author', 'claude', 'UserPromptSubmit', 's1', '{\"typed\":true}')", AT);
  run(f.db, "UPDATE participants SET typed_at = ?, typed_hook = 'typed' WHERE id = 'demo.1.author'", AT);
}

test("the developer's typing into a session that had its /exit still holds a merged close", (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  merged(f);
  stalled(f);
  run(f.db, "INSERT INTO events (at, kind, task_id, participant_id, detail) VALUES (?, 'exit-typed', 'demo.1', 'demo.1.author', 'L1 author: /exit typed into r1')", AT);
  hold(f);
  closeMerged(f.ctx);
  assert.equal(closedAt(f), null);
  assert.deepEqual(f.typed, []);
});

for (const [close, make, closeIt] of [['a merged close', merged, closeMerged], ['the close you asked for with "close it"', answered, closeAnswered]] as const) {
  test(`${close} does not wait on a session that had its /exit and works again`, (t) => {
    const f = pair(t, { closed: false, author: 'live' });
    make(f);
    stalled(f);
    run(f.db, "INSERT INTO events (at, kind, task_id, participant_id, detail) VALUES (?, 'exit-typed', 'demo.1', 'demo.1.author', 'L1 author: /exit typed into r1')", AT);
    run(f.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h3', ?, 1, 'demo.1.author', 'claude', 'UserPromptSubmit', 's1', '{}')", AT);
    closeIt(f.ctx);
    assert.ok(closedAt(f), f.out.join('\n'));
    assert.deepEqual(f.typed, ['r2 /exit']);
    assert.deepEqual([f.killed, leftoverSessions(f.ctx).map((l) => l.p.id)], [['r2'], ['demo.1.author']]);
  });
}

test('a "close it" that waits names the session it waits on, not one that had its /exit, and is listed though tmux does not answer', (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  answered(f);
  stalled(f, { screen: box('/exit'), reviewer: 'busy' });
  run(f.db, "INSERT INTO events (at, kind, task_id, participant_id, detail) VALUES (?, 'exit-typed', 'demo.1', 'demo.1.author', 'L1 author: /exit typed into r1')", AT);
  const item = () => attention(f.ctx).find((i) => i.kind === 'close-waits')?.text ?? '';
  assert.match(item(), /waits on claude-reviewer[^;]* to be ready for \/exit/);
  assert.doesNotMatch(item(), /claude-author/);
  // tmux stops answering between the look at the sessions and the one at their screens.
  f.adapter['inspect'] = () => {
    throw new TmuxTimeout('tmux did not answer within 10s');
  };
  assert.match(item(), /demo\.1 is still open: it waits on the watcher's next pass/);
});

const park = (f: Fake) => parkPass(f.ctx, q.task(f.db, 'demo.1')!);
const item = (f: Fake) => parkedItem(f.ctx, { ...q.task(f.db, 'demo.1')!, ini_name: 'Demo' }, (x) => x);

for (const after of ['', '/exit']) {
  test(`a park whose /exit went unanswered waits the grace and ends the session, with ${after ? 'the /exit unsubmitted in its box' : 'an empty box'}, typing nothing more`, (t) => {
    const f = pair(t, { closed: false, author: 'live' });
    const s = stalled(f, { reviewer: 'dead' });
    parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
    assert.equal(exits(f), 1);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), [], 'its outcome is not known');
    s.screen = box(after);
    // Long after it was typed: the grace counts from the first look tmux answers.
    f.advance(60_000);
    park(f);
    f.advance(10_000);
    park(f);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
    f.advance(6_000);
    park(f);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), ['r1']);
    assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
    assert.equal(exits(f), 1);
  });
}

const code = (text: string) => `● Done.\n❯ ${text}\n  ? for shortcuts`;
for (const [what, screen] of [
  ['another draft', box('and also check the docs')],
  ['a second line under the /exit', box('/exit\n  and also check the docs')],
  ['a box Callboard cannot read whole', code('/exit')],
  ['work in progress', `✻ Working… (esc to interrupt)\n${box('')}`],
] as const) {
  test(`a park leaves a session with ${what} alone after an unanswered /exit, during the grace too, and says what to do`, (t) => {
    const f = pair(t, { closed: false, author: 'live' });
    const s = stalled(f, { reviewer: 'dead' });
    parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
    park(f); // The grace begins.
    f.advance(10_000);
    s.screen = screen;
    for (let i = 0; i < 3; i++) {
      f.advance(20_000);
      park(f);
    }
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
    assert.equal(exits(f), 1);
    const i = item(f)!;
    assert.match(i.text, /\/exit/);
    assert.match(i.action, /tmux attach -t '=r1'/, i.action);
    assert.ok(!i.noPush);
    assert.match(parkLine(f.ctx, q.task(f.db, 'demo.1')!, (x) => x)!, /\/exit/);
    // Cleared, it is ended as any other.
    s.screen = box('');
    park(f);
    f.advance(16_000);
    park(f);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), ['r1']);
  });
}

test("an /exit still being drawn, or typed on, is not taken for a leftover: the box must hold still", (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  const s = stalled(f, { reviewer: 'dead' });
  parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
  // Between the two looks, the developer goes on typing.
  const inspect = f.adapter['inspect'] as (ref: string) => object;
  let looks = 0;
  s.screen = box('/exit');
  f.adapter['inspect'] = (ref: string) => {
    if (ref === 'r1') s.screen = box(looks++ % 2 ? '/exit the' : '/exit');
    return inspect(ref);
  };
  for (let i = 0; i < 4; i++) {
    park(f);
    f.advance(20_000);
  }
  assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
});

test("a prompt hook in the spool, or the developer's typing, keeps a parked session from being ended after an unanswered /exit", (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  stalled(f, { reviewer: 'dead' });
  parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
  park(f);
  f.advance(20_000);
  writeSpool('hook', { launch: 1, harness: 'claude', event: 'UserPromptSubmit', typed: true, at: AT });
  park(f);
  hold(f);
  park(f);
  assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
});

test('a session that exited late after an unanswered /exit is cleaned up by the next pass of a park', (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  const s = stalled(f, { reviewer: 'dead' });
  parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
  s.dead = true;
  park(f);
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'ended');
  assert.equal(exits(f), 1);
});

test('a kill tmux does not answer for ends nothing: the session stays recorded and its worktree stays', (t) => {
  const f = pair(t, { closed: false, author: 'live' });
  stalled(f, { exit: 'ok', reviewer: 'dead' });
  f.adapter['kill'] = (ref: string) => {
    if (ref === 'r1') throw new TmuxTimeout('tmux did not answer within 10s');
  };
  const r = closeTask(f.ctx, q.task(f.db, 'demo.1')!, { abandon: true, reason: 'test', force: true });
  assert.ok(r.leftRunning.includes('demo.1.author'), r.lines.join('\n'));
  assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
  assert.ok(existsSync(f.authorWorktree));
});

for (const [when, begun] of [['before its grace began', false], ['with its grace over', true]] as const) {
  test(`a failed look at a session that had an unanswered /exit is no leave to end it, ${when}: it still runs, with a draft in its box`, (t) => {
    const f = pair(t, { closed: false, author: 'live' });
    const s = stalled(f, { reviewer: 'dead' });
    parkTask(f.ctx, q.task(f.db, 'demo.1')!, { now: true });
    if (begun) park(f);
    f.advance(60_000);
    s.screen = box('and also check the docs');
    // tmux fails at once for the look at the screen, then answers that the session is live.
    const settled = f.adapter['settledIdle'];
    f.adapter['settledIdle'] = () => ({ idle: false, why: 'no session', info: null });
    park(f);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), []);
    assert.equal(exits(f), 1, 'and no second /exit');
    assert.equal(q.participant(f.db, 'demo.1.author')!.status, 'running');
    // Readable and clear again, it has its grace and is ended.
    f.adapter['settledIdle'] = settled;
    s.screen = box('');
    park(f);
    f.advance(16_000);
    park(f);
    assert.deepEqual(f.killed.filter((x) => x === 'r1'), ['r1']);
  });
}
