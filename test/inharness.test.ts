// Work a session waits on inside its harness (src/inharness.ts): read by the
// watcher from fixture transcripts and rollouts, and shown as background in
// the agents view, with stale work noticed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentRows, collectUsage, readAppended, sessionFiles } from '../src/agents.ts';
import { backgroundText, idleBackground, lazyProcs } from '../src/background.ts';
import { claudeWorkLine, codexWorkLine, newWorkState, notifications, pendingWork } from '../src/inharness.ts';
import { useClockSource } from '../src/clock.ts';
import { type DB, openDb } from '../src/db.ts';
import { one, q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { ROOT, tempDir, type Cleanup } from './helpers.ts';

const FIX = join(ROOT, 'test', 'fixtures', 'inharness');

test('a Claude Code transcript: a background subagent, task, and monitor start, and each ends on its notification', () => {
  const s = newWorkState();
  readAppended(join(FIX, 'claude-transcript.jsonl'), 0, (l) => claudeWorkLine(s, l));
  assert.deepEqual(Object.keys(s.asked), [], 'every tool call that might have started work has its result');
  assert.deepEqual(s.work, {
    a1b2c3: { kind: 'subagent', what: 'reader trial', since: '2026-11-30T11:51:01.000Z', progress: '2026-11-30T11:51:01.000Z', open: true },
    bk1: { kind: 'task', what: 'npm run check', command: 'npm run check', since: '2026-11-30T11:52:01.000Z', progress: '2026-11-30T11:52:01.000Z', open: true },
    bm1: { kind: 'monitor', what: 'wait for CI', command: 'gh run watch 42', since: '2026-11-30T11:53:01.000Z', progress: '2026-11-30T11:53:01.000Z', open: true },
  }, 'the foreground subagent and command are not background, and a quoted notification in a tool result ends nothing');
  // Nothing of the prompts is kept.
  assert.doesNotMatch(JSON.stringify(s), /Read the draft|new reader|Find the parser/);

  // The notifications, as Claude Code writes them: queued, attached, then submitted as the user's turn.
  const note = (id: string, status: string | null) =>
    `<task-notification>\n<task-id>${id}</task-id>\n<tool-use-id>toolu_X</tool-use-id>\n<output-file>/tmp/x/${id}.output</output-file>\n${status ? `<status>${status}</status>\n` : ''}<summary>Done</summary>\n</task-notification>`;
  assert.deepEqual(notifications(`${note('a', 'completed')}\n${note('b', null)}`), [{ id: 'a', status: 'completed' }, { id: 'b', status: null }]);
  claudeWorkLine(s, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-11-30T11:58:00.000Z', content: note('bk1', 'completed') }));
  assert.deepEqual(Object.keys(s.work), ['a1b2c3', 'bm1']);
  // A monitor's event without a status is progress, not its end.
  claudeWorkLine(s, JSON.stringify({ type: 'attachment', timestamp: '2026-11-30T11:58:30.000Z', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note('bm1', null) } }));
  assert.equal(s.work['bm1']?.progress, '2026-11-30T11:58:30.000Z');
  claudeWorkLine(s, JSON.stringify({ type: 'attachment', timestamp: '2026-11-30T11:59:00.000Z', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: note('bm1', 'killed') } }));
  claudeWorkLine(s, JSON.stringify({ type: 'user', timestamp: '2026-11-30T11:59:30.000Z', message: { role: 'user', content: note('a1b2c3', 'completed') } }));
  assert.deepEqual(s.work, {});
});

test('a Codex rollout: a spawned subagent is pending until it completes', () => {
  const s = newWorkState();
  readAppended(join(FIX, 'codex-rollout.jsonl'), 0, (l) => codexWorkLine(s, l));
  assert.deepEqual(Object.entries(s.work).map(([id, w]) => [id, w.what, w.open]), [['sub-1', 'reader_trial', true], ['sub-2', 'quick_look', false]]);
  // Sent more work: open again, from then.
  const act = (kind: string, at: string) => JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'SubAgentActivity', kind, agent_thread_id: 'sub-2', agent_path: '/root/quick_look' } } });
  codexWorkLine(s, act('interacted', '2026-11-30T11:57:00.000Z'));
  assert.deepEqual([s.work['sub-2']?.open, s.work['sub-2']?.since], [true, '2026-11-30T11:57:00.000Z']);
  codexWorkLine(s, act('completed', '2026-11-30T11:58:00.000Z'));
  assert.equal(s.work['sub-2']?.open, false);
});

interface W { c: Ctx; db: DB; dir: string; claude: string; codex: string; other: string; transcript: string; rollout: string; at: (ms: number) => void }

/** Workspace acme's Claude author and Codex reviewer, idle; workspace other's Codex profile, which holds a rollout with the same subagent thread. */
function world(t: Cleanup): W {
  const dir = tempDir(t);
  let now = Date.parse('2026-11-30T12:00:00Z');
  useClockSource({ nowMs: () => now, sleep: () => {} });
  const saved = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = join(dir, 'home');
  t.after(() => {
    useClockSource(null);
    if (saved === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = saved;
  });
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  const other = join(dir, 'codex-other');
  mkdirSync(join(claude, 'projects', 'w'), { recursive: true });
  for (const p of [codex, other]) mkdirSync(join(p, 'sessions', '2026', '11', '30'), { recursive: true });
  const transcript = join(claude, 'projects', 'w', 's-1.jsonl');
  copyFileSync(join(FIX, 'claude-transcript.jsonl'), transcript);
  const rollout = join(codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-50-00-thread-1.jsonl');
  copyFileSync(join(FIX, 'codex-rollout.jsonl'), rollout);
  // Another workspace's profile: a rollout named by the same thread, which says the subagent finished.
  writeFileSync(join(other, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl'),
    `${JSON.stringify({ timestamp: '2026-11-30T11:51:00.000Z', type: 'event_msg', payload: { type: 'task_complete' } })}\n`);

  const db = openDb(':memory:');
  const at = '2026-11-30T11:50:00.000Z';
  run(db, 'INSERT INTO clients (name, claude_profile, codex_profile) VALUES (?, ?, ?)', 'acme', claude, codex);
  run(db, 'INSERT INTO clients (name, codex_profile) VALUES (?, ?)', 'other', other);
  run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', 'a', 'a', 'acme', at);
  run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', 'a.1', 'a', '/r/a', 'b', at);
  const part = (id: string, role: string, harness: string, profile: string, launch: number, session: string) => {
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref, harness_session)
      VALUES (?, 'a.1', ?, ?, '/w', ?, ?, 'running', 'idle', ?, ?, ?)`, id, role, harness, `${harness}-${role}`, profile, '2026-11-30T11:55:00.000Z', `ref-${id}`, session);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?, ?)", launch, id, `ref-${id}`, session, at, at);
  };
  part('a.1.author', 'author', 'claude', claude, 1, 's-1');
  part('a.1.reviewer', 'reviewer', 'codex', codex, 2, 'thread-1');
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES ('h1', ?, 1, 'claude', 'SessionStart', ?)", at, JSON.stringify({ transcript_path: transcript }));
  const adapter = { sessions: () => new Map(), attachCommand: (r: string) => `tmux attach -t '=${r}'` } as unknown as TmuxAdapter;
  return { c: { db, adapter, out: () => {} }, db, dir, claude, codex, other, transcript, rollout, at: (ms) => { now = ms; } };
}

const row = (w: W, id: string) => agentRows(w.c, 'acme').find((r) => r.id === id)!;
const bgOf = (w: W, id: string) => idleBackground(lazyProcs(w.c), q.participant(w.db, id)!);

test('the agents view: a Claude session waiting on its background subagent shows as background, and as idle once it ends', (t) => {
  const w = world(t);
  // The subagent writes its own transcript beside the session's: its last write is its progress.
  const sub = join(w.transcript.slice(0, -'.jsonl'.length), 'subagents', 'agent-a1b2c3.jsonl');
  mkdirSync(join(sub, '..'), { recursive: true });
  writeFileSync(sub, '{}\n');
  utimesSync(sub, new Date('2026-11-30T11:59:00Z'), new Date('2026-11-30T11:59:00Z'));
  collectUsage(w.c);
  const a = row(w, 'a.1.author');
  assert.equal(a.state, 'background');
  // Three pieces: the subagent, the task, the monitor; the longest-running first.
  assert.equal(a.stateText, 'running/idle · waiting on background work: subagent: reader trial, 8m 59s (and 2 more)');
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.author')!).map((x) => [x.id, x.progress]),
    [['a1b2c3', '2026-11-30T11:59:00.000Z'], ['bk1', '2026-11-30T11:52:01.000Z'], ['bm1', '2026-11-30T11:53:01.000Z']]);

  // A task whose command the process tree shows counts once, as the command.
  const procDir = tempDir(t);
  mkdirSync(join(procDir, '1001'));
  writeFileSync(join(procDir, '1001', 'cmdline'), `bash\0-c\0source /tmp/snap && eval 'npm run check' < /dev/null\0`);
  const withTree = () => ({ pane: () => 1000, table: { children: new Map([[1000, [1001]]]), procDir }, db: w.db });
  assert.match(backgroundText(idleBackground(withTree, q.participant(w.db, 'a.1.author')!)!), /\(and 2 more\)$/);

  // Each ends: the notifications reach the transcript, and the watcher reads them on its next look.
  for (const id of ['a1b2c3', 'bk1', 'bm1']) {
    appendFileSync(w.transcript, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-11-30T12:00:10.000Z', content: `<task-notification>\n<task-id>${id}</task-id>\n<status>completed</status>\n</task-notification>` })}\n`);
  }
  w.at(Date.parse('2026-11-30T12:00:31Z'));
  collectUsage(w.c);
  assert.deepEqual([row(w, 'a.1.author').state, row(w, 'a.1.author').stateText], ['idle', 'running/idle']);
});

test('the agents view: a Codex session waiting on a spawned subagent, read from the subagent\'s own rollout under its profile only', (t) => {
  const w = world(t);
  collectUsage(w.c);
  // Only another workspace's profile holds a rollout for the thread: not read, so the parent's record stands.
  assert.equal(row(w, 'a.1.reviewer').stateText, 'running/idle · waiting on background work: subagent: reader_trial, 9m 00s');
  assert.equal(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!)[0]?.rollout, undefined);

  // A link inside the session's profile that leads to the other profile is not followed: a rollout, then a day directory.
  const own = join(w.codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl');
  const theirs = join(w.other, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl');
  symlinkSync(theirs, own);
  w.at(Date.parse('2026-11-30T12:00:31Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!).map((x) => [x.id, x.rollout]), [['sub-1', undefined]], 'a linked rollout');
  unlinkSync(own);
  symlinkSync(join(w.other, 'sessions', '2026', '11'), join(w.codex, 'sessions', '2026', '12'));
  w.at(Date.parse('2026-11-30T12:01:02Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!).map((x) => [x.id, x.rollout]), [['sub-1', undefined]], 'a linked day directory');
  unlinkSync(join(w.codex, 'sessions', '2026', '12'));

  // Its own rollout appears under the session's profile: its turn is open, and its lines are progress.
  copyFileSync(join(FIX, 'codex-subagent-rollout.jsonl'), own);
  w.at(Date.parse('2026-11-30T12:01:33Z'));
  collectUsage(w.c);
  const [p] = pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!);
  assert.deepEqual([p?.rollout, p?.since, p?.progress], [own, '2026-11-30T11:51:00.050Z', '2026-11-30T11:56:00.000Z']);
  assert.equal(row(w, 'a.1.reviewer').state, 'background');

  // Its turn ends: the session is idle.
  appendFileSync(own, `${JSON.stringify({ timestamp: '2026-11-30T12:01:40.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-s1' } })}\n`);
  w.at(Date.parse('2026-11-30T12:02:04Z'));
  collectUsage(w.c);
  assert.deepEqual([row(w, 'a.1.reviewer').state, row(w, 'a.1.reviewer').stateText], ['idle', 'running/idle']);
  assert.doesNotMatch(readFileSync(own, 'utf8'), /reader trial/, 'the fixture holds no message text worth keeping');
});

test('a Codex subagent whose own rollout can no longer be read falls back to the parent\'s records', (t) => {
  const w = world(t);
  const own = join(w.codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl');
  copyFileSync(join(FIX, 'codex-subagent-rollout.jsonl'), own);
  collectUsage(w.c);
  assert.equal(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!)[0]?.rollout, own);
  // The parent records the subagent's completion, and the subagent's rollout is gone (moved, or the profile cleaned).
  appendFileSync(w.rollout, `${JSON.stringify({ timestamp: '2026-11-30T12:00:10.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'SubAgentActivity', kind: 'completed', agent_thread_id: 'sub-1', agent_path: '/root/reader_trial' } } })}\n`);
  unlinkSync(own);
  w.at(Date.parse('2026-11-30T12:00:31Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!), []);
  assert.equal(row(w, 'a.1.reviewer').state, 'idle');
});

test('a Codex subagent sent work after a quiet spell, whose rollout then cannot be read, runs from when the parent sent it', (t) => {
  const w = world(t);
  // Found, and its turn ended at 12:01: closed.
  const own = join(w.codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl');
  copyFileSync(join(FIX, 'codex-subagent-rollout.jsonl'), own);
  appendFileSync(own, `${JSON.stringify({ timestamp: '2026-11-30T12:01:00.000Z', type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-s1' } })}\n`);
  w.at(Date.parse('2026-11-30T12:01:10Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!), []);
  // An hour later the parent sends it more work, and its rollout is gone.
  appendFileSync(w.rollout, `${JSON.stringify({ timestamp: '2026-11-30T13:01:00.000Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'SubAgentActivity', kind: 'interacted', agent_thread_id: 'sub-1', agent_path: '/root/reader_trial' } } })}\n`);
  unlinkSync(own);
  w.at(Date.parse('2026-11-30T13:02:00Z'));
  collectUsage(w.c);
  const [p] = pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!);
  assert.deepEqual([p?.open, p?.since, p?.progress, p?.rollout], [true, '2026-11-30T13:01:00.000Z', '2026-11-30T13:01:00.000Z', undefined]);
  const b = bgOf(w, 'a.1.reviewer')!;
  assert.deepEqual([b.stale, backgroundText(b)], [undefined, 'waiting on background work: subagent: reader_trial, 1m 00s']);
});

test('a Codex subagent completed and sent more work between two reads, whose rollout then cannot be read, runs from the follow-up', (t) => {
  const w = world(t);
  // Found and running at the first read.
  const own = join(w.codex, 'sessions', '2026', '11', '30', 'rollout-2026-11-30T11-51-00-sub-1.jsonl');
  copyFileSync(join(FIX, 'codex-subagent-rollout.jsonl'), own);
  collectUsage(w.c);
  assert.equal(pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!)[0]?.since, '2026-11-30T11:51:00.050Z');
  // Before the next read: the parent records its completion, then a follow-up; its rollout is gone.
  const act = (kind: string, at: string) => `${JSON.stringify({ timestamp: at, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'SubAgentActivity', kind, agent_thread_id: 'sub-1', agent_path: '/root/reader_trial' } } })}\n`;
  appendFileSync(w.rollout, act('completed', '2026-11-30T12:59:55.000Z') + act('interacted', '2026-11-30T13:00:00.000Z'));
  unlinkSync(own);
  w.at(Date.parse('2026-11-30T13:01:00Z'));
  collectUsage(w.c);
  const [p] = pendingWork(w.db, q.participant(w.db, 'a.1.reviewer')!);
  assert.deepEqual([p?.open, p?.since, p?.progress], [true, '2026-11-30T13:00:00.000Z', '2026-11-30T13:00:00.000Z']);
  assert.equal(backgroundText(bgOf(w, 'a.1.reviewer')!), 'waiting on background work: subagent: reader_trial, 1m 00s');
});

test('a transcript or rollout reached through a link out of the profile is not read for usage', (t) => {
  const w = world(t);
  // The session's transcript, as the hook names it, is a link to a file outside the profile.
  const outside = join(w.dir, 'elsewhere.jsonl');
  copyFileSync(join(FIX, 'claude-transcript.jsonl'), outside);
  rmSync(w.transcript);
  symlinkSync(outside, w.transcript);
  collectUsage(w.c);
  assert.deepEqual(sessionFiles(w.db, q.latestLaunch(w.db, 'a.1.author')!, q.participant(w.db, 'a.1.author')!), []);
  assert.equal(one(w.db, 'SELECT 1 FROM session_usage WHERE launch_id = 1'), undefined);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.author')!), []);
});

test("agy's transcript is not read for usage: its format is agy's own, which Callboard does not read yet", (t) => {
  const w = world(t);
  // The same session and transcript, but on agy, whose hook names its transcript too.
  run(w.db, "UPDATE participants SET harness = 'agy' WHERE id = 'a.1.author'");
  collectUsage(w.c);
  assert.deepEqual(sessionFiles(w.db, q.latestLaunch(w.db, 'a.1.author')!, q.participant(w.db, 'a.1.author')!), []);
  assert.equal(one(w.db, 'SELECT 1 FROM session_usage WHERE launch_id = 1'), undefined);
});

test('in-harness work with no progress for longer than idle-after is stale: shown with how long it has been quiet', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const b = bgOf(w, 'a.1.reviewer')!;
  assert.equal(b.stale, undefined);
  // 30 minutes (the default idle-after) since the subagent's last sign of progress, and a bit.
  w.at(Date.parse('2026-11-30T12:22:00Z'));
  const stale = bgOf(w, 'a.1.reviewer')!;
  assert.equal(stale.stale, true);
  assert.equal(backgroundText(stale), 'waiting on background work: subagent: reader_trial, 31m 00s, no progress for 31m 00s');
  assert.equal(row(w, 'a.1.reviewer').state, 'background', 'still shown as background');
  // A longer idle-after: moving again.
  run(w.db, "INSERT INTO settings (key, value) VALUES ('idle_after_min', '60')");
  assert.equal(bgOf(w, 'a.1.reviewer')!.stale, undefined);
});

test('after /clear, work started in the earlier transcript ends on a notification in the new one', (t) => {
  const w = world(t);
  collectUsage(w.c);
  assert.equal(pendingWork(w.db, q.participant(w.db, 'a.1.author')!).length, 3);
  // /clear starts another transcript, which the next hook names; the subagent's end is written there.
  const next = join(w.claude, 'projects', 'w', 's-2.jsonl');
  writeFileSync(next, `${JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: '2026-11-30T12:00:05.000Z', content: '<task-notification>\n<task-id>a1b2c3</task-id>\n<status>completed</status>\n</task-notification>' })}\n`);
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES ('h2', '2026-11-30T12:00:01.000Z', 1, 'claude', 'SessionStart', ?)", JSON.stringify({ transcript_path: next }));
  w.at(Date.parse('2026-11-30T12:00:31Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.author')!).map((x) => x.id), ['bk1', 'bm1']);
});

/** A Claude Code TaskStop call and its result, as 2.1.332 to 2.1.358 write them: no <task-notification> follows. */
const taskStop = (use: string, id: string, at: string, refused = false) => [
  { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: use, name: 'TaskStop', input: { task_id: id } }] } },
  refused
    ? { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'Error', is_error: true }] }, toolUseResult: `Error: could not stop ${id}` }
    : { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: use, content: 'ok' }] }, toolUseResult: { message: `Successfully stopped task: ${id} (x)`, task_id: id, task_type: 'local_bash', command: 'x' } },
].map((l) => `${JSON.stringify(l)}\n`).join('');

test('a background task the session stopped itself (TaskStop) has ended, though no notification says so; one it could not stop still runs (I302)', (t) => {
  const w = world(t);
  appendFileSync(w.transcript, taskStop('toolu_S1', 'bk1', '2026-11-30T11:56:00.000Z') + taskStop('toolu_S2', 'bm1', '2026-11-30T11:56:10.000Z', true));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.author')!).map((x) => x.id), ['a1b2c3', 'bm1']);
});

test('after /clear, a task started in the earlier transcript ends when the session stops it in the new one (I302)', (t) => {
  const w = world(t);
  collectUsage(w.c);
  const next = join(w.claude, 'projects', 'w', 's-2.jsonl');
  writeFileSync(next, taskStop('toolu_S1', 'bk1', '2026-11-30T12:00:05.000Z'));
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES ('h2', '2026-11-30T12:00:01.000Z', 1, 'claude', 'SessionStart', ?)", JSON.stringify({ transcript_path: next }));
  w.at(Date.parse('2026-11-30T12:00:31Z'));
  collectUsage(w.c);
  assert.deepEqual(pendingWork(w.db, q.participant(w.db, 'a.1.author')!).map((x) => x.id), ['a1b2c3', 'bm1']);
});
