// Deleting the logs of Callboard's own sessions after their task closed
// (src/sessionlogs.ts), against a temp database and temp profiles.
// docs/journal/2026-12-18-session-log-gc.md names each rule.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentRows, agentsText, collectUsage, sessionFiles } from '../src/agents.ts';
import { usageReport, usageText } from '../src/usage.ts';
import { useClockSource } from '../src/clock.ts';
import { openDb, type DB } from '../src/db.ts';
import { isCollected, sessionLogsStep, sweepSessionLogs, sweepText } from '../src/sessionlogs.ts';
import { setPref } from '../src/prefs.ts';
import { all, one, q, run, type LaunchRow } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir } from './helpers.ts';

const DAY = 86_400_000;

/** A Claude Code assistant line with a call of its own. */
function claudeLine(id: string, at = '2027-01-01T10:00:00.000Z', output = 10): string {
  return `${JSON.stringify({ type: 'assistant', timestamp: at, requestId: `req_${id}`, message: { id, model: 'claude-opus-5-5', role: 'assistant', content: [],
    usage: { input_tokens: 2, cache_read_input_tokens: 100, cache_creation_input_tokens: 0, output_tokens: output } } })}\n`;
}

/** A Codex rollout with one token count. */
function rollout(thread: string): string {
  return [
    { timestamp: '2027-01-01T08:00:00.000Z', type: 'session_meta', payload: { id: thread, cwd: '/w' } },
    { timestamp: '2027-01-01T08:00:01.000Z', type: 'turn_context', payload: { model: 'gpt-6-astra', effort: 'high' } },
    { timestamp: '2027-01-01T08:01:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 1050 },
      last_token_usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 50, reasoning_output_tokens: 0, total_tokens: 1050 }, model_context_window: 258400 } } },
  ].map((x) => `${JSON.stringify(x)}\n`).join('');
}

interface Launch {
  id: number;
  participant: string;
  path: string;
  /** The session's folder beside a Claude transcript: <dir>/<id>/. */
  folder: string;
}

function world(t: TestContext) {
  const dir = tempDir(t);
  let now = Date.parse('2027-02-01T12:00:00Z');
  useClockSource({ nowMs: () => now, sleep: (ms) => { now += ms; } });
  t.after(() => useClockSource(null));
  const claude = join(dir, 'claude');
  const codex = join(dir, 'codex');
  mkdirSync(join(claude, 'projects', 'w'), { recursive: true });
  mkdirSync(join(codex, 'sessions'), { recursive: true });
  const db = openDb(':memory:');
  const iso = (ms: number) => new Date(ms).toISOString();
  run(db, 'INSERT INTO clients (name, claude_profile, codex_profile) VALUES (?, ?, ?)', 'acme', claude, codex);
  run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', 'a', 'a', 'acme', iso(now));
  const live = new Set<string>();
  const adapter = { sessions: () => new Map([...live].map((n) => [n, { pid: 0, path: dir }])) } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  let n = 0;

  /** A task, closed so many days ago (null: open), its close finished unless said. */
  const task = (id: string, o: { closedDaysAgo?: number | null; initiative?: string; unfinished?: boolean; untracked?: boolean } = {}) => {
    const closed = o.closedDaysAgo == null ? null : iso(now - o.closedDaysAgo * DAY);
    run(db, `INSERT INTO tasks (id, initiative_id, repo, branch, created_at, closed_at, outcome, close_started_at, close_finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, o.initiative ?? 'a', `/r/${id}`, id, iso(now - 90 * DAY), closed, closed ? 'converged' : null,
      o.untracked ? null : closed, closed && !o.unfinished && !o.untracked ? closed : null);
  };

  const participant = (taskId: string, role: string, harness: string, profile: string, status: string) => {
    const pid = `${taskId}.${role}`;
    if (!q.participant(db, pid)) {
      run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, adapter_ref)
        VALUES (?, ?, ?, ?, '/w', ?, ?, ?, 'exited', ?)`, pid, taskId, role, harness, `${harness}-${role}`, profile, status, `ref-${pid}`);
    }
    return pid;
  };

  const launchRow = (pid: string, session: string) => {
    const id = ++n;
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (?, ?, 'ended', ?, ?, ?, ?)",
      id, pid, `ref-L${id}`, session, iso(now - 80 * DAY), iso(now - 80 * DAY));
    return id;
  };

  /** A Claude launch: its transcript (at path, if given) named by a hook, with so many subagents, each with its meta file. */
  const claudeLaunch = (taskId: string, o: { role?: string; status?: string; path?: string; subagents?: number; harness?: string } = {}): Launch => {
    const pid = participant(taskId, o.role ?? 'author', o.harness ?? 'claude', claude, o.status ?? 'ended');
    const sid = `s-${n + 1}`;
    const id = launchRow(pid, sid);
    const path = o.path ?? join(claude, 'projects', 'w', `${sid}.jsonl`);
    mkdirSync(dirname(path), { recursive: true });
    if (!existsSync(path)) writeFileSync(path, claudeLine(`msg_L${id}_1`) + claudeLine(`msg_L${id}_2`, '2027-01-01T10:05:00.000Z'));
    const folder = path.slice(0, -'.jsonl'.length);
    for (let i = 1; i <= (o.subagents ?? 0); i++) {
      mkdirSync(join(folder, 'subagents'), { recursive: true });
      writeFileSync(join(folder, 'subagents', `agent-a${i}.jsonl`), claudeLine(`msg_L${id}_sub${i}`, '2027-01-01T10:03:00.000Z'));
      writeFileSync(join(folder, 'subagents', `agent-a${i}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'look' }));
    }
    run(db, "INSERT INTO hook_events (spool_name, at, launch_id, harness, event, payload) VALUES (?, ?, ?, 'claude', 'SessionStart', ?)",
      `h${id}`, iso(now - 80 * DAY), id, JSON.stringify({ transcript_path: path }));
    return { id, participant: pid, path, folder };
  };

  const codexLaunch = (taskId: string, o: { role?: string } = {}): Launch => {
    const pid = participant(taskId, o.role ?? 'reviewer', 'codex', codex, 'ended');
    const thread = `thread-${n + 1}`;
    const id = launchRow(pid, thread);
    const day = join(codex, 'sessions', '2027', '01', '01');
    mkdirSync(day, { recursive: true });
    const path = join(day, `rollout-2027-01-01T08-00-00-${thread}.jsonl`);
    writeFileSync(path, rollout(thread));
    return { id, participant: pid, path, folder: day };
  };

  return {
    dir, db, c, claude, codex, live, task, claudeLaunch, codexLaunch,
    advance: (ms: number) => { now += ms; },
    sweep: (o: Parameters<typeof sweepSessionLogs>[1] = {}) => sweepSessionLogs(c, { unbounded: true, ...o }),
  };
}

const launchOf = (db: DB, id: number) => one<LaunchRow>(db, 'SELECT * FROM launches WHERE id = ?', id)!;
const calls = (db: DB, launch: number) => all<{ key: string }>(db, 'SELECT key FROM usage_calls WHERE launch_id = ? ORDER BY key', launch).map((r) => r.key);

test('a launch whose task closed 31 days ago is collected, its usage read first; one closed 29 days ago is not', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 31 });
  w.task('a.2', { closedDaysAgo: 29 });
  const old = w.claudeLaunch('a.1');
  const recent = w.claudeLaunch('a.2');
  const r = w.sweep();
  assert.deepEqual(r.collected.map((x) => x.launch), [old.id]);
  assert.equal(existsSync(old.path), false, 'the old launch\'s transcript is gone');
  assert.equal(existsSync(recent.path), true, 'the recent one stays');
  assert.deepEqual(calls(w.db, old.id), [`claude:msg_L${old.id}_1`, `claude:msg_L${old.id}_2`], 'its calls were read before it went');
  assert.equal(isCollected(w.db, old.id), true);
  assert.equal(isCollected(w.db, recent.id), false);
  const row = one<{ collected_at: string | null; bytes: number; files: string }>(w.db, 'SELECT * FROM session_logs WHERE launch_id = ?', old.id)!;
  assert.ok(row.collected_at, 'the record says when');
  assert.ok(row.bytes > 0);
  assert.deepEqual((JSON.parse(row.files) as { path: string }[]).map((f) => f.path), [old.path]);
  assert.deepEqual(r.notYet, [{ task: 'a.2', dueAt: new Date(Date.parse('2027-02-01T12:00:00Z') + 1 * DAY).toISOString() }], 'the recent task is listed with when it is due');
  const ev = all<{ kind: string; detail: string }>(w.db, "SELECT kind, detail FROM events WHERE task_id = 'a.1' AND kind = 'logs-collected'");
  assert.equal(ev.length, 1, 'callboard log shows the collection');
  assert.match(ev[0]!.detail, new RegExp(`^L${old.id} \\(a\\.1\\.author, claude\\): 1 file, [\\d.]+ (B|KiB) deleted`));
  // Two days later, the other is due.
  w.advance(2 * DAY);
  assert.deepEqual(w.sweep().collected.map((x) => x.launch), [recent.id]);
});

test('files no launch names survive, in the same folder as one that goes', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1');
  const stranger = join(w.claude, 'projects', 'w', 'developer-session.jsonl');
  writeFileSync(stranger, claudeLine('msg_dev'));
  const strangerFolder = join(w.claude, 'projects', 'w', 'developer-session', 'subagents');
  mkdirSync(strangerFolder, { recursive: true });
  writeFileSync(join(strangerFolder, 'agent-x.jsonl'), claudeLine('msg_dev_sub'));
  w.sweep();
  assert.equal(existsSync(l.path), false);
  assert.equal(existsSync(stranger), true, 'the developer\'s own transcript stays');
  assert.equal(existsSync(join(strangerFolder, 'agent-x.jsonl')), true);
  assert.equal(existsSync(join(w.claude, 'projects', 'w')), true, 'the folder they share stays');
});

test('a path outside the session folder, a link out of it, and a link inside it all survive', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  // A transcript the hook named outside the profile.
  const outside = join(w.dir, 'elsewhere', 'x.jsonl');
  const a = w.claudeLaunch('a.1', { path: outside });
  // A transcript inside the profile but outside its session folder.
  const notProjects = join(w.claude, 'other', 'y.jsonl');
  const b = w.claudeLaunch('a.1', { path: notProjects });
  // A link in the session folder to a file outside it.
  const target = join(w.dir, 'target.jsonl');
  writeFileSync(target, claudeLine('msg_target'));
  const link = join(w.claude, 'projects', 'w', 'link-out.jsonl');
  symlinkSync(target, link);
  const c = w.claudeLaunch('a.1', { path: link });
  // A link in the session folder to another file in it.
  const inner = join(w.claude, 'projects', 'w', 'inner.jsonl');
  writeFileSync(inner, claudeLine('msg_inner'));
  const linkIn = join(w.claude, 'projects', 'w', 'link-in.jsonl');
  symlinkSync(inner, linkIn);
  const d = w.claudeLaunch('a.1', { path: linkIn });
  const r = w.sweep();
  for (const p of [outside, notProjects, target, link, inner, linkIn]) assert.equal(existsSync(p), true, `${p} survives`);
  const kept = r.collected.flatMap((x) => x.kept.map((k) => k.path)).sort();
  assert.deepEqual(kept, [outside, notProjects, link, linkIn].sort(), 'each is recorded as kept');
  assert.deepEqual(r.collected.flatMap((x) => x.files), [], 'nothing was deleted');
  assert.deepEqual([a, b, c, d].map((x) => isCollected(w.db, x.id)), [true, true, true, true]);
});

test('a subagents folder that links to another session\'s keeps that session\'s files', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  w.task('a.3', { closedDaysAgo: null });
  const other = w.claudeLaunch('a.3', { subagents: 1 });
  const mine = join(w.claude, 'projects', 'w', 'mine.jsonl');
  mkdirSync(join(w.claude, 'projects', 'w', 'mine'), { recursive: true });
  symlinkSync(join(other.folder, 'subagents'), join(w.claude, 'projects', 'w', 'mine', 'subagents'));
  const l = w.claudeLaunch('a.1', { path: mine });
  // The reader follows it today, inside the profile: the collector does not.
  assert.ok(sessionFiles(w.db, launchOf(w.db, l.id), q.participant(w.db, l.participant)!).length >= 1);
  const r = w.sweep();
  assert.equal(existsSync(join(other.folder, 'subagents', 'agent-a1.jsonl')), true, 'the other session\'s subagent stays');
  assert.equal(existsSync(join(other.folder, 'subagents', 'agent-a1.meta.json')), true);
  assert.equal(existsSync(mine), false, 'the launch\'s own transcript goes');
  assert.deepEqual(r.collected[0]!.kept.map((k) => k.path), [join(w.claude, 'projects', 'w', 'mine', 'subagents')]);
});

test('a launch whose transcript cannot be read waits, and is collected once the reader has read it', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads a file chmod 000 leaves unreadable');
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1');
  chmodSync(l.path, 0o000);
  t.after(() => { if (existsSync(l.path)) chmodSync(l.path, 0o600); });
  const r = w.sweep();
  assert.deepEqual(r.collected, []);
  assert.equal(r.waiting.length, 1);
  assert.match(r.waiting[0]!.why, /usage not read to the end of .*s-1\.jsonl/);
  assert.equal(existsSync(l.path), true);
  assert.equal(isCollected(w.db, l.id), false);
  chmodSync(l.path, 0o600);
  assert.deepEqual(w.sweep().collected.map((x) => x.launch), [l.id]);
  assert.deepEqual(calls(w.db, l.id), [`claude:msg_L${l.id}_1`, `claude:msg_L${l.id}_2`]);
});

test('after collection, the reader skips the launch: no error, no file read', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  w.sweep();
  assert.equal(isCollected(w.db, l.id), true);
  assert.deepEqual(sessionFiles(w.db, launchOf(w.db, l.id), q.participant(w.db, l.participant)!), [], 'a collected launch has no files to read');
  // Even a file at the same path again is not read: the launch is collected.
  mkdirSync(dirname(l.path), { recursive: true });
  writeFileSync(l.path, claudeLine('msg_after'));
  for (let i = 0; i < 3; i++) {
    w.advance(60_000);
    collectUsage(w.c);
  }
  assert.deepEqual(all(w.db, "SELECT detail FROM events WHERE kind = 'error'"), []);
  assert.equal(calls(w.db, l.id).includes('claude:msg_after'), false);
});

test('a dry run deletes nothing and lists, per task, what would go and the space it frees', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  const x = w.codexLaunch('a.1');
  const r = w.sweep({ dryRun: true });
  assert.equal(existsSync(l.path), true);
  assert.equal(existsSync(join(l.folder, 'subagents', 'agent-a1.jsonl')), true);
  assert.equal(existsSync(x.path), true);
  assert.equal(isCollected(w.db, l.id), false);
  assert.deepEqual(all(w.db, 'SELECT * FROM session_logs'), []);
  assert.deepEqual(r.collected.map((c) => [c.launch, c.files.map((f) => f.role)]), [[l.id, ['sidecar', 'subagent', 'main']], [x.id, ['main']]]);
  const sizes = (c: { files: { path: string; bytes: number }[] }) => c.files.map((f) => [f.bytes, statSync(f.path).size]);
  for (const c of r.collected) for (const [a, b] of sizes(c)) assert.equal(a, b);
});

test('a Codex rollout goes, with the date folders it leaves empty, never the sessions folder', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const x = w.codexLaunch('a.1');
  w.sweep();
  assert.equal(existsSync(x.path), false);
  assert.equal(existsSync(join(w.codex, 'sessions', '2027')), false, 'empty date folders go');
  assert.equal(existsSync(join(w.codex, 'sessions')), true, 'the sessions folder stays');
  assert.deepEqual(calls(w.db, x.id).length, 1, 'its usage was read first');
});

test('a subagent with its meta file goes, and the folders it empties, never the projects folder', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 2 });
  w.sweep();
  assert.equal(existsSync(l.path), false);
  assert.equal(existsSync(l.folder), false, 'the session folder went once empty');
  assert.equal(existsSync(join(w.claude, 'projects', 'w')), false, 'and the project folder');
  assert.equal(existsSync(join(w.claude, 'projects')), true);
  assert.deepEqual(calls(w.db, l.id).filter((k) => k.includes('sub')).sort(), [`claude:msg_L${l.id}_sub1`, `claude:msg_L${l.id}_sub2`]);
  const row = one<{ files: string; dirs: string }>(w.db, 'SELECT files, dirs FROM session_logs WHERE launch_id = ?', l.id)!;
  assert.equal((JSON.parse(row.files) as unknown[]).length, 5);
  assert.deepEqual((JSON.parse(row.dirs) as string[]).sort(), [join(w.claude, 'projects', 'w'), l.folder, join(l.folder, 'subagents')].sort());
});

test('a session folder with files no launch names stays, as do those files', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  mkdirSync(join(l.folder, 'tool-results'));
  writeFileSync(join(l.folder, 'tool-results', 'r.txt'), 'x');
  w.sweep();
  assert.equal(existsSync(join(l.folder, 'tool-results', 'r.txt')), true);
  assert.equal(existsSync(join(l.folder, 'subagents')), false, 'the emptied subagents folder goes');
});

test('an unreadable subagents folder defers the whole launch; once readable, its usage is read and it goes', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads a folder chmod 000 leaves unreadable');
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  const subs = join(l.folder, 'subagents');
  chmodSync(subs, 0o000);
  t.after(() => { if (existsSync(subs)) chmodSync(subs, 0o700); });
  const r = w.sweep();
  assert.deepEqual(r.collected, []);
  assert.match(r.waiting[0]!.why, /cannot read .*subagents: EACCES/);
  assert.equal(existsSync(l.path), true, 'the main transcript stays too');
  assert.deepEqual(all(w.db, 'SELECT * FROM session_logs'), [], 'nothing recorded');
  chmodSync(subs, 0o700);
  assert.deepEqual(w.sweep().collected.map((x) => x.launch), [l.id]);
  assert.ok(calls(w.db, l.id).includes(`claude:msg_L${l.id}_sub1`), 'the subagent was read before it went');
  assert.equal(existsSync(subs), false);
});

/** The record an interrupted attempt left: the row, with collected_at NULL, listing the files with identities that no longer hold. */
function interrupted(db: DB, l: Launch, files: string[]): void {
  run(db, "INSERT INTO session_logs (launch_id, task_id, started_at, collected_at, files, bytes) VALUES (?, 'a.1', '2027-02-01T11:00:00.000Z', NULL, ?, 0)",
    l.id, JSON.stringify(files.map((path) => ({ path, role: 'main', dev: '0', ino: '0', size: 0, mtime: '0', ctime: '0', deleted: false }))));
}

test('after an interrupted collection, a file appended to, replaced, or rewritten in place is read in full before it goes', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const appended = w.claudeLaunch('a.1');
  const replaced = w.claudeLaunch('a.1');
  const rewritten = w.claudeLaunch('a.1');
  // The reader has read each to the end, as the attempt did.
  collectUsage(w.c);
  for (const l of [appended, replaced, rewritten]) assert.equal(calls(w.db, l.id).length, 2);
  for (const l of [appended, replaced, rewritten]) interrupted(w.db, l, [l.path]);
  assert.equal(isCollected(w.db, appended.id), false, 'an unfinished record is not a collection');
  appendFileSync(appended.path, claudeLine('msg_appended'));
  // Another file at the same path, the same size: a new inode.
  const size = statSync(replaced.path).size;
  unlinkSync(replaced.path);
  writeFileSync(replaced.path, claudeLine(`msg_L${replaced.id}_1`) + claudeLine(`msg_L${replaced.id}_9`, '2027-01-01T10:05:00.000Z'));
  assert.equal(statSync(replaced.path).size, size);
  // The same inode, rewritten in place at the same size: a cursor at its end would pass.
  const ino = statSync(rewritten.path).ino;
  truncateSync(rewritten.path, 0);
  writeFileSync(rewritten.path, claudeLine(`msg_L${rewritten.id}_1`) + claudeLine(`msg_L${rewritten.id}_8`, '2027-01-01T10:05:00.000Z'), { flag: 'r+' });
  assert.equal(statSync(rewritten.path).ino, ino);
  assert.equal(statSync(rewritten.path).size, size);
  w.sweep();
  assert.ok(calls(w.db, appended.id).includes('claude:msg_appended'));
  assert.ok(calls(w.db, replaced.id).includes(`claude:msg_L${replaced.id}_9`));
  assert.ok(calls(w.db, rewritten.id).includes(`claude:msg_L${rewritten.id}_8`));
  for (const l of [appended, replaced, rewritten]) {
    assert.equal(existsSync(l.path), false);
    assert.equal(isCollected(w.db, l.id), true);
  }
});

test('an attempt interrupted after the main transcript went still reads and collects a subagent left behind', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  const sub = join(l.folder, 'subagents', 'agent-a1.jsonl');
  collectUsage(w.c);
  interrupted(w.db, l, [l.path, sub]);
  unlinkSync(l.path);
  appendFileSync(sub, claudeLine('msg_late_sub', '2027-01-01T11:00:00.000Z'));
  w.sweep();
  assert.ok(calls(w.db, l.id).includes('claude:msg_late_sub'), 'the subagent was read to its new end');
  assert.equal(existsSync(sub), false);
  assert.equal(existsSync(l.folder), false);
  assert.equal(isCollected(w.db, l.id), true);
});

test('a launch is not collected while its task is open, parked, or its close unfinished, a participant runs, or its session lives', (t) => {
  const w = world(t);
  w.task('a.open', { closedDaysAgo: null });
  const open = w.claudeLaunch('a.open');
  w.task('a.parked', { closedDaysAgo: null });
  run(w.db, "UPDATE tasks SET parked_at = '2026-12-01T00:00:00.000Z', parked_how = 'park' WHERE id = 'a.parked'");
  const parked = w.claudeLaunch('a.parked');
  w.task('a.unfinished', { closedDaysAgo: 40, unfinished: true });
  const unfinished = w.claudeLaunch('a.unfinished');
  w.task('a.running', { closedDaysAgo: 40 });
  const ended = w.claudeLaunch('a.running');
  w.claudeLaunch('a.running', { role: 'reviewer', status: 'running' });
  w.task('a.live', { closedDaysAgo: 40 });
  const live = w.claudeLaunch('a.live');
  w.live.add(`ref-L${live.id}`);
  const r = w.sweep();
  assert.deepEqual(r.collected, []);
  for (const l of [open, parked, unfinished, ended, live]) assert.equal(existsSync(l.path), true);
});

test('standing roles, external sessions, and agy are never collected', (t) => {
  const w = world(t);
  for (const [id, life] of [['adv', 'advisor'], ['wr', 'writer']] as const) {
    run(w.db, 'INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES (?, ?, ?, ?, ?)', id, id, 'acme', life, '2026-01-01T00:00:00.000Z');
    // Standing tasks never close; one closed by hand is still not collected.
    w.task(`${id}.1`, { closedDaysAgo: 40, initiative: id });
  }
  const adv = w.claudeLaunch('adv.1', { role: 'advisor' });
  const wr = w.claudeLaunch('wr.1', { role: 'writer' });
  w.task('a.1', { closedDaysAgo: 40 });
  const ext = w.claudeLaunch('a.1', { status: 'external' });
  const agy = w.claudeLaunch('a.1', { role: 'reviewer', harness: 'agy' });
  const r = w.sweep();
  assert.deepEqual(r.collected, []);
  for (const l of [adv, wr, ext, agy]) assert.equal(existsSync(l.path), true);
});

test('sessions.keep-days sets the age per workspace, and off keeps the logs', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 8 });
  const l = w.claudeLaunch('a.1');
  assert.deepEqual(w.sweep().collected, []);
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'sessions.keep-days', '7');
  assert.deepEqual(w.sweep({ dryRun: true }).collected.map((x) => x.launch), [l.id]);
  setPref(w.db, { layer: 'global', scope: '' }, 'sessions.keep-days', 'off');
  assert.deepEqual(w.sweep({ dryRun: true }).collected.map((x) => x.launch), [l.id], 'the workspace\'s value wins');
  setPref(w.db, { layer: 'client', scope: 'acme' }, 'sessions.keep-days', 'off');
  const r = w.sweep();
  assert.deepEqual([r.collected, r.notYet], [[], []], 'off: nothing collected, nothing due');
  assert.equal(existsSync(l.path), true);
  assert.throws(() => setPref(w.db, { layer: 'global', scope: '' }, 'sessions.keep-days', '0'), /sessions\.keep-days is a whole number of days, at least 1, or off/);
  assert.throws(() => setPref(w.db, { layer: 'initiative', scope: 'a' }, 'sessions.keep-days', '5'), /set only on a global or workspace layer/);
});

test('the watcher sweeps at most once a day, a bounded number of launches a pass, until none is left', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const ls = Array.from({ length: 12 }, () => w.claudeLaunch('a.1'));
  const left = () => ls.filter((l) => existsSync(l.path)).length;
  sessionLogsStep(w.c);
  assert.equal(left(), 2, 'ten in the first pass');
  sessionLogsStep(w.c);
  assert.equal(left(), 0, 'the rest in the next');
  w.task('a.2', { closedDaysAgo: 40 });
  const late = w.claudeLaunch('a.2');
  w.advance(3600_000);
  sessionLogsStep(w.c);
  assert.equal(existsSync(late.path), true, 'not again the same day');
  w.advance(DAY);
  sessionLogsStep(w.c);
  assert.equal(existsSync(late.path), false, 'the next day');
});

test('readdir of the folders the sweep leaves is unchanged by a dry run', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  w.claudeLaunch('a.1', { subagents: 1 });
  const before = readdirSync(join(w.claude, 'projects'), { recursive: true }).sort();
  w.sweep({ dryRun: true });
  assert.deepEqual(readdirSync(join(w.claude, 'projects'), { recursive: true }).sort(), before);
});

test('the agents view and the usage pane say a collected session\'s logs were deleted, and keep its use', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1');
  w.sweep();
  const row = agentRows(w.c).find((r) => r.id === l.participant)!;
  const bytes = one<{ bytes: number }>(w.db, 'SELECT bytes FROM session_logs WHERE launch_id = ?', l.id)!.bytes;
  assert.deepEqual(row.logs, { collectedAt: '2027-02-01T12:00:00.000Z', bytes });
  assert.ok((row.used ?? 0) > 0, 'its tokens are still counted');
  assert.match(agentsText(w.c, { all: true }), new RegExp(`    logs     deleted \\d+\\w* ago \\(${bytes} B\\), after its task closed: its use is as Callboard read it`));
  w.task('a.2', { closedDaysAgo: null });
  const open = w.claudeLaunch('a.2');
  collectUsage(w.c);
  assert.equal(agentRows(w.c).find((r) => r.id === open.participant)!.logs, null);
  const r = usageReport(w.db, { client: 'acme' });
  assert.deepEqual(r.collected, { launches: 1, bytes });
  assert.match(usageText(r), /The logs of 1 session in this range were deleted after its task closed: its use is as Callboard read it before\./);
  assert.deepEqual(usageReport(w.db, { client: 'acme', since: Date.parse('2027-01-15T00:00:00Z') }).collected, { launches: 0, bytes: 0 }, 'none of its calls in range');
});

test('a task closed before Callboard recorded a close\'s progress is collected once no session of it runs', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40, untracked: true });
  const l = w.claudeLaunch('a.1');
  assert.deepEqual(w.sweep().collected.map((x) => x.launch), [l.id]);
  assert.equal(existsSync(l.path), false);
});

test('a session folder that is itself a link is never swept, for Claude or Codex', (t) => {
  const w = world(t);
  // Each profile's session folder moved out of the profile and linked back.
  for (const [profile, name] of [[w.claude, 'projects'], [w.codex, 'sessions']] as const) {
    const out = join(w.dir, `moved-${name}`);
    renameSync(join(profile, name), out);
    symlinkSync(out, join(profile, name));
  }
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 1 });
  const x = w.codexLaunch('a.1');
  const r = w.sweep();
  assert.equal(existsSync(join(w.dir, 'moved-projects', 'w', `s-${l.id}.jsonl`)), true, 'the Claude transcript stays');
  assert.equal(existsSync(join(w.dir, 'moved-projects', 'w', `s-${l.id}`, 'subagents', 'agent-a1.jsonl')), true);
  assert.equal(existsSync(x.path), true, 'the Codex rollout stays');
  assert.deepEqual(r.collected, [], 'nothing collected, nothing recorded');
  assert.deepEqual(all(w.db, 'SELECT * FROM session_logs'), []);
  const why = r.waiting.map((v) => v.why).join('\n');
  assert.match(why, /projects is a link: Callboard deletes no log through it/);
  assert.match(why, /sessions is a link: Callboard deletes no log through it/);
});

test('a Codex rollout goes only when its name and its session_meta name the launch\'s thread; a copy, a stranger, or two candidates stay', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const x = w.codexLaunch('a.1');
  const thread = `thread-${x.id}`;
  const copy = join(x.folder, `copy-${thread}.jsonl`);
  writeFileSync(copy, rollout('another'));
  const stranger = join(x.folder, `rollout-2027-01-01T09-00-00-${thread}.jsonl`);
  writeFileSync(stranger, rollout('someone-else'));
  w.sweep();
  assert.equal(existsSync(x.path), false, 'the launch\'s own rollout goes');
  assert.equal(existsSync(copy), true, 'a file that only ends with the thread ID stays');
  assert.equal(existsSync(stranger), true, 'a rollout whose session_meta names another thread stays');

  // The reader's cached path may name the copy: it stays, and the real rollout still goes.
  w.task('a.2', { closedDaysAgo: 40 });
  const y = w.codexLaunch('a.2');
  const ycopy = join(y.folder, `copy-thread-${y.id}.jsonl`);
  writeFileSync(ycopy, rollout('another'));
  run(w.db, "INSERT INTO session_usage (launch_id, path, ino, offset, state, read_at) VALUES (?, ?, 0, 0, '{}', '2027-01-01T00:00:00.000Z')", y.id, ycopy);
  w.sweep();
  assert.equal(existsSync(ycopy), true);
  assert.equal(existsSync(y.path), false);

  // Two rollouts that both pass: neither is known to be the launch's, so both stay, and the launch waits.
  w.task('a.3', { closedDaysAgo: 40 });
  const z = w.codexLaunch('a.3');
  const twin = join(z.folder, `rollout-2027-01-01T09-30-00-thread-${z.id}.jsonl`);
  writeFileSync(twin, rollout(`thread-${z.id}`));
  const r = w.sweep();
  assert.equal(existsSync(z.path), true);
  assert.equal(existsSync(twin), true);
  assert.match(r.waiting.find((v) => v.launch === z.id)!.why, /2 rollouts name thread-\d+/);
});

test('launches that wait do not hold back the rest: each is tried once a sweep, and again the next day', (t) => {
  if (process.getuid?.() === 0) return t.skip('root reads a file chmod 000 leaves unreadable');
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const stuck = Array.from({ length: 10 }, () => w.claudeLaunch('a.1'));
  for (const l of stuck) chmodSync(l.path, 0o000);
  t.after(() => { for (const l of stuck) if (existsSync(l.path)) chmodSync(l.path, 0o600); });
  const free = w.claudeLaunch('a.1');
  assert.equal(sessionLogsStep(w.c)!.waiting.length, 10, 'the first pass tries the ten that wait');
  assert.deepEqual(sessionLogsStep(w.c)!.collected.map((x) => x.launch), [free.id], 'the second takes the readable one after them');
  assert.equal(existsSync(free.path), false);
  assert.equal(sessionLogsStep(w.c), null, 'the day\'s sweep is done: no third try');
  for (const l of stuck) chmodSync(l.path, 0o600);
  w.advance(DAY);
  sessionLogsStep(w.c);
  for (const l of stuck) assert.equal(existsSync(l.path), false, 'the next day they go');
});

test('a file that cannot be deleted defers its launch only; the sweep goes on, and the launch goes once it can', (t) => {
  if (process.getuid?.() === 0) return t.skip('root deletes in a folder chmod 0555 leaves read-only');
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1');
  const x = w.codexLaunch('a.1');
  const folder = dirname(l.path);
  chmodSync(folder, 0o555);
  t.after(() => { if (existsSync(folder)) chmodSync(folder, 0o755); });
  const r = w.sweep();
  assert.equal(existsSync(x.path), false, 'the Codex launch after it still went');
  assert.equal(existsSync(l.path), true);
  assert.match(r.waiting.find((v) => v.launch === l.id)!.why, /cannot delete .*s-\d+\.jsonl: EACCES/);
  assert.equal(isCollected(w.db, l.id), false, 'its record stays unfinished');
  chmodSync(folder, 0o755);
  assert.deepEqual(w.sweep().collected.map((c) => c.launch), [l.id]);
  assert.equal(existsSync(l.path), false);
});

test('a pass reads no more than its byte budget, checked before each read; a launch larger than the budget goes alone', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const a = w.claudeLaunch('a.1');
  const b = w.claudeLaunch('a.1');
  const big = w.claudeLaunch('a.1');
  appendFileSync(big.path, Array.from({ length: 10 }, (_, i) => claudeLine(`msg_big_${i}`)).join(''));
  const size = statSync(a.path).size;
  const limits = { launches: 10, bytes: size + size / 2 };
  const left = () => [a, b, big].filter((l) => existsSync(l.path)).map((l) => l.id);
  sessionLogsStep(w.c, limits);
  assert.deepEqual(left(), [b.id, big.id], 'a and b together are over the budget: a alone');
  sessionLogsStep(w.c, limits);
  assert.deepEqual(left(), [big.id], 'b, and not the big one after it');
  sessionLogsStep(w.c, limits);
  assert.deepEqual(left(), [], 'the big one, alone');
});

test('a collection that deleted nothing is not shown as deleted; an empty file that was deleted is', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const outside = w.claudeLaunch('a.1', { path: join(w.dir, 'elsewhere', 'x.jsonl') });
  w.task('a.2', { closedDaysAgo: 40 });
  const empty = w.claudeLaunch('a.2', { path: join(w.claude, 'projects', 'w', 'empty.jsonl') });
  writeFileSync(empty.path, '');
  const r = w.sweep();
  assert.equal(isCollected(w.db, outside.id), true, 'it is not checked again');
  assert.equal(existsSync(outside.path), true);
  assert.equal(existsSync(empty.path), false);
  const rows = agentRows(w.c);
  assert.equal(rows.find((x) => x.id === outside.participant)!.logs, null);
  assert.deepEqual(rows.find((x) => x.id === empty.participant)!.logs, { collectedAt: '2027-02-01T12:00:00.000Z', bytes: 0 });
  assert.deepEqual(usageReport(w.db, { client: 'acme' }).collected.launches, 0, 'the empty one made no call');
  const text = sweepText(r, false);
  assert.match(text, /^Deleted the logs of 1 session \(1 file, 0 B\):/m);
  assert.match(text, /^Nothing to delete for 1 session, recorded so it is not checked again:$/m);
});

test('a path spelled through a link with .. is never followed: the file it reaches survives, and its usage is not read', (t) => {
  const w = world(t);
  mkdirSync(join(w.dir, 'other', 'child'), { recursive: true });
  symlinkSync(join(w.dir, 'other', 'child'), join(w.claude, 'projects', 'link'));
  w.task('a.1', { closedDaysAgo: 40 });
  // The filesystem follows link, then ..: the file is other/unrelated.jsonl, outside the profile.
  const l = w.claudeLaunch('a.1', { path: `${join(w.claude, 'projects', 'link')}/../unrelated.jsonl` });
  const reached = join(w.dir, 'other', 'unrelated.jsonl');
  assert.equal(existsSync(reached), true);
  const r = w.sweep();
  assert.equal(existsSync(reached), true, 'the file outside the profile survives');
  assert.deepEqual(calls(w.db, l.id), [], 'its usage was not read');
  assert.match(r.collected.flatMap((c) => c.kept.map((k) => k.why)).join('\n'), /is not a canonical path/);
});

test('a linked meta file is not read, in a dry run or a sweep; the regular one beside another subagent is', (t) => {
  const w = world(t);
  w.task('a.1', { closedDaysAgo: 40 });
  const l = w.claudeLaunch('a.1', { subagents: 2 });
  const outside = join(w.dir, 'outside-meta.json');
  writeFileSync(outside, JSON.stringify({ agentType: 'Stolen', description: 'outside the profile' }));
  const linked = join(l.folder, 'subagents', 'agent-a1.meta.json');
  unlinkSync(linked);
  symlinkSync(outside, linked);
  const types = () => all<{ path: string; agent_type: string | null }>(w.db, 'SELECT path, agent_type FROM usage_subagents ORDER BY path')
    .map((r) => [r.path.split('/').at(-1), r.agent_type]);
  w.sweep({ dryRun: true });
  assert.deepEqual(types(), [['agent-a1.jsonl', null], ['agent-a2.jsonl', 'Explore']], 'the dry run read only the regular meta file');
  const r = w.sweep();
  assert.deepEqual(types(), [['agent-a1.jsonl', null], ['agent-a2.jsonl', 'Explore']]);
  assert.equal(existsSync(outside), true);
  assert.match(r.collected[0]!.kept.map((k) => k.why).join('\n'), /agent-a1\.meta\.json is a link/);
});
