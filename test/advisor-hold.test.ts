// Which advisor has taken in a task, for the dialogs that open from its
// attention items: none until a briefing is written or in progress, or a
// session took a question or check of yours on it; then the session serving
// it now, else the one that briefed it or last answered you. No tmux: the
// rows a pool of two sessions leaves, written directly.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { advisorHold, briefingsOnClose, freeAdvisor, restartAdvisor } from '../src/advisor.ts';
import { TmuxTimeout } from '../src/adapters/tmux.ts';
import type { Ctx } from '../src/engine.ts';
import { one, q, run } from '../src/store.ts';
import { tempDir } from './helpers.ts';

const AT = '2026-12-01T10:00:00.000Z';

function pool(t: { after: (fn: () => void) => void }): DB {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  t.after(() => db.close());
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", AT);
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('demo', 'Demo', 'acme', ?)", AT);
  for (const [k, task] of [[1, 'advisor-acme'], [2, 'advisor-acme-2']] as const) {
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'advisor-acme', '/h', ?, '', '', ?)", task, task, AT);
    run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, ?, 'advisor', 'fake', '/h', ?, 'running')", `${task}.advisor`, task, `fake-advisor-${k}`);
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (?, ?, 'confirmed', ?, ?, ?)", k, `${task}.advisor`, `r${k}`, AT, AT);
  }
  for (const id of ['demo.1', 'demo.2']) run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'demo', '/r', ?, 'main', '', ?)", id, `b-${id}`, AT);
  return db;
}

const brief = (db: DB, status: string, advisor: string | null) =>
  run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, advisor, launch_id, text, created_at, written_at) VALUES ('demo.1', 2, 'abcdef1234567', 'acme', ?, ?, 1, ?, ?, ?)",
    status, advisor, status === 'written' ? '## Why' : null, AT, status === 'written' ? AT : null);
const serve = (db: DB, slot: 1 | 2, task: string | null, item: string, launch: number | null) =>
  run(db, `INSERT INTO advisor_sessions (participant, client, task_id, item, commit_sha, round, assigned_at, launch_id) VALUES (?, 'acme', ?, ?, ?, ?, ?, ?)
    ON CONFLICT(participant) DO UPDATE SET task_id = excluded.task_id, item = excluded.item, commit_sha = excluded.commit_sha, round = excluded.round, launch_id = excluded.launch_id`,
    slot === 1 ? 'advisor-acme.advisor' : 'advisor-acme-2.advisor', task, item, task ? 'abcdef1234567' : null, task ? 2 : null, AT, launch);

test('no advisor has taken in a task with no briefing written or in progress, and no question of yours a session took', (t) => {
  const db = pool(t);
  assert.equal(advisorHold(db, 'demo.1'), null);
  brief(db, 'queued', null);
  assert.equal(advisorHold(db, 'demo.1'), null, 'a briefing due is not taken in yet');
  run(db, "UPDATE briefings SET status = 'failed', reason = 'no session'");
  assert.equal(advisorHold(db, 'demo.1'), null);
  // A question still waiting for a session: nobody holds it yet.
  run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting')", AT);
  assert.equal(advisorHold(db, 'demo.1'), null);
});

test('the session writing the briefing holds the task; once it moves on, the one that wrote it still does, and a question goes to a fresh session', (t) => {
  const db = pool(t);
  brief(db, 'briefing', 'advisor-acme.advisor');
  serve(db, 1, 'demo.1', 'briefing:demo.1', 1);
  const writing = advisorHold(db, 'demo.1')!;
  assert.equal(writing.advisor, 'fake-advisor-1');
  assert.equal(writing.live, true);
  assert.equal(writing.item, 'brief:demo.1', 'nothing written to ask about yet: the brief');
  assert.deepEqual(writing.read.slice(0, 2), [
    'the change at round 2, for your briefing B1, which it is writing',
    'the case at round 2, commit abcdef1234: the brief, the diff, the review thread, your questions and answers on the task, and its reports',
  ]);
  run(db, "UPDATE briefings SET status = 'written', text = '## Why', written_at = ?", AT);
  assert.equal(advisorHold(db, 'demo.1')!.item, 'briefing:demo.1');
  assert.match(advisorHold(db, 'demo.1')!.read[0]!, /^your briefing B1 on round 2, which it wrote$/);
  // The session moves on to an idea: it no longer serves demo.1.
  serve(db, 1, null, 'idea:I2', 1);
  const after = advisorHold(db, 'demo.1')!;
  assert.equal(after.advisor, 'fake-advisor-1');
  assert.equal(after.live, false);
  // A second session now serves demo.1 for a question of yours: it holds it.
  serve(db, 2, 'demo.1', 'briefing:demo.1', 2);
  run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status, advisor, answer, answered_at) VALUES ('acme', 'briefing:demo.1', 'demo.1', 'Why?', ?, 'answered', 'advisor-acme-2.advisor', 'Because.', ?)", AT, AT);
  const now = advisorHold(db, 'demo.1')!;
  assert.equal(now.advisor, 'fake-advisor-2');
  assert.equal(now.live, true);
  assert.equal(now.read[0], 'your briefing B1 on round 2, which it wrote (fake-advisor-1 wrote it)');
  assert.ok(now.read.includes('your 1 question to it on this task (C1), all answered'));
  // A session whose launch ended serves nothing.
  run(db, "UPDATE launches SET status = 'exited' WHERE id = 2");
  assert.equal(advisorHold(db, 'demo.1')!.live, false);
});

test('a task with no briefing is held by the session that answered your question on it, and by none on another task', (t) => {
  const db = pool(t);
  run(db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status, advisor) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting', 'advisor-acme-2.advisor')", AT);
  const h = advisorHold(db, 'demo.1')!;
  assert.equal(h.advisor, 'fake-advisor-2');
  assert.equal(h.item, 'brief:demo.1');
  assert.deepEqual(h.read, ['your 1 question to it on this task (C1), 0 answered', 'its notes on you and the project, which every advisor session reads']);
  assert.equal(advisorHold(db, 'demo.2'), null);
});

test('freeing an advisor while tmux does not answer frees nothing: its briefing stays with it, its session as recorded', (t) => {
  const db = pool(t);
  brief(db, 'briefing', 'advisor-acme.advisor');
  serve(db, 1, 'demo.1', 'briefing:demo.1', 1);
  const silent = () => {
    throw new TmuxTimeout('tmux did not answer within 10s');
  };
  const c = { db, out: () => {}, adapter: { status: silent, inspect: silent, sessions: silent, kill: silent } } as unknown as Ctx;
  assert.throws(() => freeAdvisor(c, 'advisor-acme.advisor'), TmuxTimeout);
  assert.deepEqual({ ...one(db, 'SELECT status, advisor FROM briefings')! }, { status: 'briefing', advisor: 'advisor-acme.advisor' });
  assert.deepEqual({ ...one(db, 'SELECT status FROM launches WHERE id = 1')! }, { status: 'confirmed' });
});

/** A pool whose first advisor writes a briefing, on an adapter that shows each session live, but for what the test makes silent. */
function writing(t: TestContext, silent: (what: 'inspect' | 'kill', ref: string) => boolean) {
  // A home of its own: a close removes the task's case directory under it.
  const home = tempDir(t);
  const was = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = home;
  t.after(() => {
    if (was === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = was;
  });
  const db = pool(t);
  run(db, "UPDATE clients SET codex_profile = ? WHERE name = 'acme'", home);
  brief(db, 'briefing', 'advisor-acme.advisor');
  serve(db, 1, 'demo.1', 'briefing:demo.1', 1);
  const killed: string[] = [];
  const look = (ref: string) => ({ tag: 't', launchId: Number(ref.slice(1)), alive: true, exitStatus: null, screen: '', rawScreen: '' });
  const ask = (what: 'inspect' | 'kill', ref: string) => {
    if (silent(what, ref)) throw new TmuxTimeout('tmux did not answer within 10s');
  };
  const adapter = {
    status: look, sessions: () => new Map(),
    inspect: (ref: string) => (ask('inspect', ref), look(ref)),
    kill: (ref: string) => (ask('kill', ref), void killed.push(ref)),
  };
  const c = { db, out: () => {}, adapter } as unknown as Ctx;
  const held = () => ({
    briefing: { ...one(db, 'SELECT status, advisor FROM briefings')! },
    launch: one<{ status: string }>(db, 'SELECT status FROM launches WHERE id = 1')!.status,
  });
  return { db, c, killed, held };
}
const KEPT = { briefing: { status: 'briefing', advisor: 'advisor-acme.advisor' }, launch: 'confirmed' };

for (const late of ['inspect', 'kill'] as const) {
  test(`freeing an advisor whose tmux stops answering at the ${late} frees nothing: its briefing is not given to another while it may still write it`, (t) => {
    const w = writing(t, (what) => what === late);
    assert.throws(() => freeAdvisor(w.c, 'advisor-acme.advisor'), TmuxTimeout);
    assert.deepEqual(w.held(), KEPT);
  });
}

test('restarting the advisor while tmux stops answering part way records no session as ended, so no briefing fails for it', (t) => {
  const w = writing(t, (_what, ref) => ref === 'r2');
  assert.throws(() => restartAdvisor(w.c, 'acme'), TmuxTimeout);
  assert.deepEqual(w.held(), KEPT);
});

test("a close goes on when tmux does not answer for the advisor's session that serves the task: it is left, and so is its checkout", (t) => {
  const w = writing(t, () => true);
  const lines = briefingsOnClose(w.c, q.task(w.db, 'demo.1')!);
  assert.match(lines.join('\n'), /advisor-acme\.advisor: tmux is not answering/);
  assert.equal(w.held().launch, 'confirmed');
  assert.ok(one(w.db, "SELECT 1 FROM advisor_sessions WHERE participant = 'advisor-acme.advisor' AND task_id = 'demo.1'"));
});
