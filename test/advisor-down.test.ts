// The workspace's advisor when none of its sessions can work: they do not
// start, as with no network, or its account is at a usage limit. Its work
// waits, one item says so for the workspace, and it goes on by itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { all, one, q, run, type LaunchRow, type QuestionRow } from '../src/store.ts';
import { reconcileLaunches } from '../src/engine.ts';
import { adviceComes, advise, advisorLine, askBriefing, driveAdvisor, requestCheck, restartAdvisor, statusLines, type BriefingRow } from '../src/advisor.ts';
import { startWaiting } from '../src/launch.ts';
import { askStack, type OverviewRow } from '../src/overview.ts';
import { goOnPass } from '../src/turnerrors.ts';
import { attention } from '../src/view.ts';
import { nowMs } from '../src/clock.ts';
import type { Cleanup } from './helpers.ts';
import { stubWorld } from './stub-sessions.ts';

const MIN = 60_000;
const iso = () => new Date(nowMs()).toISOString();

/** The stub world with an advisor of up to three sessions, none on standby, and a briefing due on each task named. */
function world(t: Cleanup, ...tasks: string[]) {
  const w = stubWorld(t);
  const { db, c } = w;
  const pref = (key: string, value: string) => run(db, "INSERT OR REPLACE INTO prefs (layer, scope, key, value, set_at) VALUES ('client', 'acme', ?, ?, ?)", key, value, iso());
  pref('advisor.harness', 'fake');
  pref('advisor.standby', '0');
  pref('advisor.max-sessions', '3');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...a], { cwd: w.repo, encoding: 'utf8' }).trim();
  const due = (id: string) => {
    git('checkout', '-q', '-b', `feat/${id}`, 'main');
    writeFileSync(join(w.repo, `${id}.txt`), 'x\n');
    git('add', '.');
    git('commit', '-q', '-m', id);
    const commit = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES (?, 'demo', ?, ?, 'main', ?, ?)", id, w.repo, `feat/${id}`, `Task ${id}`, iso());
    run(db, "INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at) VALUES (?, 2, ?, 'acme', 'queued', ?)", id, commit, iso());
  };
  tasks.forEach(due);
  return {
    ...w, pref, due,
    /** A watcher pass, as far as the advisor goes. */
    pass: () => { reconcileLaunches(c); driveAdvisor(c, 'acme'); },
    briefing: (task: string) => one<BriefingRow>(db, 'SELECT * FROM briefings WHERE task_id = ?', task)!,
    launches: () => all<LaunchRow>(db, 'SELECT * FROM launches ORDER BY id'),
    items: () => attention(c).filter((i) => i.kind.startsWith('advisor')),
  };
}

test('advisor sessions that fail to start, as with no network, are started again after 5 minutes, 30 minutes, and 2 hours; then one item says so for the workspace', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.net.down = true;
  w.pass();
  w.pass();
  assert.deepEqual(w.launches().map((l) => l.status), ['failed', 'failed']);
  let n = 2;
  for (const pause of [5, 30, 120]) {
    for (const id of ['demo.1', 'demo.2']) {
      assert.equal(w.briefing(id).status, 'queued');
      assert.match(w.briefing(id).reason!, /^the advisor's sessions do not start \(L\d+: harness exited with status 1: Error: account\/read failed.*\); Callboard tries again at \d{4}-/);
    }
    assert.deepEqual(w.items(), [], 'nothing to do while Callboard tries again');
    w.advance(pause * MIN - 1000);
    w.pass();
    assert.equal(w.launches().length, n, `not before ${pause} minutes`);
    w.advance(1000);
    w.pass();
    // Both fail at once: one failure in a row, not two.
    n += 2;
    assert.equal(w.launches().length, n, `after ${pause} minutes`);
    w.pass();
  }
  w.advance(24 * 60 * MIN);
  w.pass();
  assert.equal(w.launches().length, n, 'the fourth is the last');
  const items = w.items();
  assert.equal(items.length, 1, 'one for the workspace, not one a briefing');
  assert.match(items[0]!.text, /^The advisor of acme does not start, 4 times in a row \(the last, L\d+: harness exited with status 1.*\), so your briefing on demo\.1 and your briefing on demo\.2 wait\. No PR waits for the advisor\.$/);
  assert.match(items[0]!.action, /callboard advisor restart --workspace acme/);
  assert.match(statusLines(w.c, 'acme').join('\n'), /the advisor's sessions do not start, 4 times in a row .*To try again: callboard advisor restart --workspace acme/);

  // The developer has it try again: the count starts afresh.
  w.net.down = false;
  assert.match(askBriefing(w.c, q.task(w.db, 'demo.1')!, { n: 2, commit: w.briefing('demo.1').commit_sha }), /demo\.1/);
  w.pass();
  assert.deepEqual([w.briefing('demo.1').status, w.briefing('demo.2').status], ['briefing', 'briefing']);
  assert.deepEqual(w.items(), []);
});

test('once the network is back the next try takes the briefings that waited, and a later failure counts from the first again', (t) => {
  const w = world(t, 'demo.1');
  w.net.down = true;
  w.pass();
  w.pass();
  w.net.down = false;
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing');
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) SELECT 's', ?, id, participant_id, 'fake', 'SessionStart', COALESCE(harness_session, 's1'), json_object('transcript_path', ?) FROM launches ORDER BY id DESC LIMIT 1", iso(), join(w.profile, 's.jsonl'));
  w.pass();
  assert.equal(w.launches().at(-1)!.status, 'confirmed');
  w.due('demo.2');
  w.net.down = true;
  w.pass();
  w.pass();
  assert.equal(w.briefing('demo.2').status, 'queued');
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.launches().length, 4, 'after 5 minutes, not 30');
});

test("a question given to a session that fails to start waits for the next one, and so does the memory-maker's work", (t) => {
  const w = world(t, 'demo.1');
  run(w.db, "UPDATE briefings SET status = 'skipped'");
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting')", iso());
  run(w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES ('acme', 'add', 'x', 'advisor', 'a', ?, 'waiting')", iso());
  w.net.down = true;
  w.pass();
  w.pass();
  const consult = () => one<{ status: string; advisor: string | null; reason: string | null }>(w.db, 'SELECT status, advisor, reason FROM advisor_consults')!;
  assert.equal(consult().status, 'waiting');
  assert.match(consult().reason!, /do not start/);
  const n = w.launches().length;
  w.advance(4 * MIN);
  w.pass();
  assert.equal(w.launches().length, n, 'the memory-maker waits too');
  w.net.down = false;
  w.advance(MIN);
  w.pass();
  assert.ok(consult().advisor);
  assert.equal(w.launches().filter((l) => l.participant_id === 'advisor-acme-memory.advisor').length, 2);
});

test('a briefing whose session Callboard ended for other work goes back to the queue, not to failed', (t) => {
  const w = world(t, 'demo.1');
  w.pass();
  const l = w.launches()[0]!;
  // What two processes filling one free slot at once left: the second ended the session the first had just started.
  w.panes.clear();
  run(w.db, "UPDATE launches SET status = 'ended', cause = 'replaced by a fresh session for the briefing on demo.9' WHERE id = ?", l.id);
  run(w.db, "UPDATE participants SET status = 'ended' WHERE id = ?", l.participant_id);
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing');
  assert.equal(w.launches().length, 2);
  assert.match(one<{ detail: string }>(w.db, "SELECT detail FROM events WHERE kind = 'briefing-requeued'")!.detail, /L1 was ended: replaced by a fresh session for the briefing on demo\.9/);
});

test('a briefing that failed for good says so beside the approval of the PR text, with how to ask for another', (t) => {
  const w = world(t, 'demo.1');
  run(w.db, "INSERT INTO questions (id, task_id, text, status, created_at, kind) VALUES (1, 'demo.1', 'Approve?', 'open', ?, 'pr-body')", iso());
  run(w.db, "UPDATE briefings SET status = 'failed', reason = 'its session exited'");
  for (const where of ['terminal', 'console'] as const) {
    assert.equal(advisorLine(w.db, 'demo.1', 1, where), 'No briefing: its session exited. To ask for one: callboard briefing ask demo.1.');
  }
  run(w.db, "UPDATE briefings SET reason = 'you called it off'");
  assert.equal(advisorLine(w.db, 'demo.1', 1), 'No briefing: you called it off.');
});

test('advisor restart brings every briefing back on the harness, model, and profile the settings name now', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.pass();
  assert.deepEqual(all<{ harness: string }>(w.db, 'SELECT harness FROM participants').map((p) => p.harness), ['fake', 'fake']);
  const claude = join(w.home, 'claude-profile');
  mkdirSync(claude);
  run(w.db, "UPDATE clients SET claude_profile = ? WHERE name = 'acme'", claude);
  w.pref('advisor.harness', 'claude');
  w.pref('advisor.model', 'opus-test');
  restartAdvisor(w.c, 'acme');
  assert.deepEqual([w.briefing('demo.1').status, w.briefing('demo.2').status], ['briefing', 'briefing']);
  assert.equal(w.panes.size, 2);
  for (const p of w.panes.values()) assert.ok(p.argv[0]!.endsWith('claude') && p.argv.includes('opus-test'), p.argv.slice(0, 6).join(' '));
  assert.deepEqual(all<{ harness: string; profile: string; agent_name: string }>(w.db, 'SELECT harness, profile, agent_name FROM participants ORDER BY agent_name').map((p) => ({ ...p })), [
    { harness: 'claude', profile: claude, agent_name: 'claude-advisor' }, { harness: 'claude', profile: claude, agent_name: 'claude-advisor-2' },
  ]);
});

/** The advisor's session of a slot, idle at a prompt after its turn ended on this error, as src/agents.ts keeps it. */
function hitsLimit(w: ReturnType<typeof world>, participant: string, text: string, of: 'limit' | 'connection' = 'limit'): void {
  const l = w.launches().filter((x) => x.participant_id === participant).at(-1)!;
  run(w.db, "UPDATE launches SET status = 'confirmed', harness_session = ? WHERE id = ?", `s${l.id}`, l.id);
  run(w.db, "UPDATE participants SET status = 'running', state = 'idle', verified = 1, harness_session = ?, adapter_ref = ?, adapter_tag = 'tag' WHERE id = ?", `s${l.id}`, l.adapter_ref, participant);
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'callboard', 'turn-failed', ?, ?)",
    `f${l.id}-${iso()}`, iso(), l.id, participant, `s${l.id}`, JSON.stringify({ turn: 't', error: text, of }));
}

/** "Jan 4 at 5:50 PM", this far from now, and as Callboard writes it. */
function resetIn(hours: number): { said: string; shown: RegExp } {
  const d = new Date(Math.ceil(nowMs() / MIN) * MIN + hours * 60 * MIN);
  const two = (n: number) => String(n).padStart(2, '0');
  const said = `${d.toLocaleString('en-US', { month: 'short' })} ${d.getDate()} at ${d.getHours() % 12 || 12}:${two(d.getMinutes())} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
  return { said, shown: new RegExp(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`) };
}

test('at a usage limit the sessions end, their work and what comes up later wait for the reset, and one item for the workspace names the limit and the time', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.pref('advisor.max-sessions', '2');
  w.pass();
  const { said, shown } = resetIn(70);
  hitsLimit(w, 'advisor-acme.advisor', `Quota limit reached. Your quota resets ${said}`);
  hitsLimit(w, 'advisor-acme-2.advisor', `Quota limit reached. Your quota resets ${said}`);
  run(w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES ('acme', 'add', 'x', 'advisor', 'a', ?, 'waiting')", iso());
  w.due('demo.3');
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2', 'demo.3'].map((x) => w.briefing(x).status), ['queued', 'queued', 'queued']);
  assert.equal(w.panes.size, 0, 'no session is kept for days');
  const n = w.launches().length;
  w.advance(3 * 60 * MIN);
  w.pass();
  assert.equal(w.launches().length, n);
  const items = w.items();
  assert.equal(items.length, 1);
  assert.match(items[0]!.text, /^The advisor of acme is at a usage limit: "Quota limit reached\. Your quota resets .*"\. It resets at /);
  assert.match(items[0]!.text, shown);
  assert.match(items[0]!.text, /Until then your briefing on demo\.1, your briefing on demo\.2, your briefing on demo\.3 and 1 proposal for its memory wait\. No PR waits for the advisor\.$/);
  assert.match(items[0]!.action, /nothing.*callboard pref set --workspace acme advisor\.harness .*callboard advisor restart --workspace acme/);
  const status = statusLines(w.c, 'acme').join('\n');
  assert.match(status, /the advisor is at a usage limit \("Quota limit reached/);
  assert.match(status, shown);

  // A task that closed meanwhile is called off, and the rest go on at the reset.
  run(w.db, "UPDATE tasks SET closed_at = ? WHERE id = 'demo.3'", iso());
  w.advance(68 * 60 * MIN);
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['briefing', 'briefing']);
  assert.notEqual(w.briefing('demo.3').status, 'briefing');
  assert.deepEqual(w.items(), []);
});

test('a usage limit with no reset time waits for advisor restart, and one that a session has worked past is over', (t) => {
  const w = world(t, 'demo.1');
  w.pass();
  hitsLimit(w, 'advisor-acme.advisor', "You've hit your usage limit.");
  w.pass();
  w.advance(24 * 60 * MIN);
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'queued');
  assert.match(w.items()[0]!.text, /It names no reset time, so your briefing on demo\.1 waits until you have it try again\. No PR waits/);
  assert.match(w.items()[0]!.action, /^once the limit has reset: callboard advisor restart --workspace acme/);
  restartAdvisor(w.c, 'acme');
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing');
  assert.deepEqual(w.items(), []);
});

test("agy's recovery menu at a quota limit counts as one, and a transcript that quotes it does not", (t) => {
  const w = world(t, 'demo.1');
  w.pass();
  const { said, shown } = resetIn(70);
  const menu = `● Reading the change\n\nQuota limit reached\n\n> 1. Wait until quota resets ${said}\n  2. Switch model\n  3. Exit\n`;
  const l = w.launches()[0]!;
  run(w.db, "UPDATE launches SET status = 'confirmed' WHERE id = ?", l.id);
  run(w.db, "UPDATE participants SET status = 'running', state = 'working', harness = 'agy', adapter_ref = ?, adapter_tag = 'tag' WHERE id = ?", l.adapter_ref, l.participant_id);
  w.pref('advisor.harness', 'agy');
  const pane = w.panes.get(l.adapter_ref)!;
  const rule = '─'.repeat(40);
  pane.screen = `${menu.replaceAll(/^/gm, '  ')}\n${rule}\n>\n${rule}\n? for shortcuts`;
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'briefing', 'quoted, above an input box');
  pane.screen = menu;
  w.pass();
  assert.equal(w.briefing('demo.1').status, 'queued');
  assert.match(w.items()[0]!.text, shown);
});

/** Stands in for what an agy launch needs of the machine (bubblewrap, a session bus and its proxy, agy's profile), so the test does not depend on the host: the stub starts nothing in the lane. */
function agyLaneHere(t: Cleanup, profile: string): void {
  const set = { CALLBOARD_AGY_PROFILE: profile, CALLBOARD_BWRAP: '/bin/true', CALLBOARD_DBUS_PROXY: '/bin/true', DBUS_SESSION_BUS_ADDRESS: 'tcp:host=localhost,port=1' };
  const before = Object.keys(set).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, set);
  t.after(() => before.forEach(([k, v]) => (v === undefined ? delete process.env[k] : (process.env[k] = v))));
}

test('a session at its quota menu that the developer typed into stays theirs, and the limit is noted once', (t) => {
  const w = world(t, 'demo.1');
  agyLaneHere(t, w.profile);
  w.pass();
  const l = w.launches()[0]!;
  run(w.db, "UPDATE launches SET status = 'confirmed' WHERE id = ?", l.id);
  run(w.db, "UPDATE participants SET status = 'running', state = 'working', harness = 'agy', adapter_ref = ?, adapter_tag = 'tag', typed_at = ?, typed_hook = 'x' WHERE id = ?", l.adapter_ref, iso(), l.participant_id);
  w.pref('advisor.harness', 'agy');
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('x', ?, ?, ?, 'agy', 'UserPromptSubmit', '{\"typed\":true}')", iso(), l.id, l.participant_id);
  w.panes.get(l.adapter_ref)!.screen = `Quota limit reached\n\n> 1. Wait until quota resets ${resetIn(70).said}\n  2. Exit\n`;
  for (let i = 0; i < 3; i++) {
    w.advance(3000);
    w.pass();
  }
  assert.equal(w.panes.size, 1);
  const noted = () => all(w.db, "SELECT 1 FROM events WHERE kind = 'advisor-down'").length;
  assert.equal(noted(), 1);

  // The menu still stands there after the reset: the work that waited goes to another slot, and stays there.
  w.due('demo.2');
  w.pass();
  assert.equal(w.briefing('demo.2').status, 'queued');
  w.advance(71 * 60 * MIN);
  for (let i = 0; i < 3; i++) {
    w.pass();
    assert.equal(w.briefing('demo.2').status, 'briefing');
    w.advance(3000);
  }
  assert.equal(noted(), 1);
  assert.equal(w.panes.size, 2);
  assert.deepEqual(w.items().map((i) => i.key), ['advisor-waiting:B1'], 'only the briefing in the session they typed into');
});

test('work given to a session tmux refuses to make waits for the next try: briefings, a question, and a check', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.due('demo.3');
  run(w.db, "UPDATE briefings SET status = 'skipped' WHERE task_id = 'demo.3'");
  run(w.db, "INSERT INTO questions (id, task_id, text, status, created_at, kind) VALUES (1, 'demo.3', 'Approve?', 'open', ?, 'pr-body')", iso());
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.3', 'demo.3', 'Why?', ?, 'waiting')", iso());
  const consult = () => one<{ status: string; advisor: string | null }>(w.db, 'SELECT status, advisor FROM advisor_consults')!;
  w.net.refuses = true;
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['queued', 'queued']);
  assert.equal(consult().status, 'waiting');
  assert.equal(w.launches().length, 1, 'one failure holds the rest back');
  // The question alone, then a check alone: each is the first to meet the refusal once.
  const only = (kind: 'consult' | 'check') => {
    run(w.db, "UPDATE briefings SET status = 'skipped'");
    if (kind === 'check') {
      run(w.db, "UPDATE advisor_consults SET status = 'answered'");
      run(w.db, "INSERT INTO advisor_checks (question_id, task_id, client, version, purpose, requested_at, status) VALUES (1, 'demo.3', 'acme', 1, 'edit', ?, 'waiting')", iso());
    }
  };
  only('consult');
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.launches().length, 2);
  assert.deepEqual({ ...consult() }, { status: 'waiting', advisor: null });
  only('check');
  w.advance(30 * MIN);
  w.pass();
  assert.equal(w.launches().length, 3);
  const check = () => one<{ status: string; advisor: string | null }>(w.db, 'SELECT status, advisor FROM advisor_checks')!;
  assert.deepEqual({ ...check() }, { status: 'waiting', advisor: null });
  run(w.db, "UPDATE briefings SET status = 'queued' WHERE task_id != 'demo.3'");
  w.net.refuses = false;
  w.advance(120 * MIN);
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['briefing', 'briefing']);
  assert.ok(check().advisor);
});

test("a launch Callboard refuses fails its briefing and its question with why, and not with a command to start the advisor's session by hand (I543)", (t) => {
  const w = world(t, 'demo.1');
  w.due('demo.2');
  run(w.db, "UPDATE briefings SET status = 'skipped' WHERE task_id = 'demo.2'");
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.2', 'demo.2', 'Why?', ?, 'waiting')", iso());
  (w.c.adapter as unknown as { commandProblem: () => string }).commandProblem = () => 'the command is too long';
  w.pass();
  const consult = one<{ status: string; reason: string }>(w.db, 'SELECT status, reason FROM advisor_consults')!;
  const why = "the advisor's launch was blocked: the command is too long. Shorten those";
  assert.deepEqual([w.briefing('demo.1').status, w.briefing('demo.1').reason], ['failed', why]);
  assert.deepEqual([consult.status, consult.reason], ['failed', why]);
});

test('advisor restart that tmux refuses counts as one failure, and keeps every briefing', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.pass();
  w.net.refuses = true;
  const said = restartAdvisor(w.c, 'acme');
  assert.match(said, /the briefings on demo\.1, demo\.2 wait: the advisor's sessions do not start \(L\d+: fork failed.*\); Callboard tries again at /);
  assert.doesNotMatch(said, /next pass/);
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['queued', 'queued']);
  w.net.refuses = false;
  w.advance(5 * MIN);
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['briefing', 'briefing'], 'after 5 minutes, not 30');
});

test('at a usage limit what waits for memory to start goes back to the queue, and memory that frees starts none of it before the reset', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  run(w.db, "UPDATE briefings SET status = 'skipped' WHERE task_id = 'demo.2'");
  w.pass();
  w.memory(1);
  run(w.db, "UPDATE briefings SET status = 'queued' WHERE task_id = 'demo.2'");
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.2', 'demo.2', 'Why?', ?, 'waiting')", iso());
  run(w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES ('acme', 'add', 'x', 'advisor', 'a', ?, 'waiting')", iso());
  w.pass();
  const waits = () => all<{ participant_id: string }>(w.db, 'SELECT participant_id FROM launch_waits ORDER BY participant_id').map((x) => x.participant_id);
  const consult = () => one<{ status: string; advisor: string | null }>(w.db, 'SELECT status, advisor FROM advisor_consults')!;
  assert.deepEqual(waits(), ['advisor-acme-2.advisor', 'advisor-acme-memory.advisor']);
  assert.equal(w.briefing('demo.2').status, 'briefing');
  assert.equal(consult().advisor, 'advisor-acme-2.advisor');
  assert.equal(adviceComes(w.db, w.briefing('demo.2')), true);

  hitsLimit(w, 'advisor-acme.advisor', `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  w.pass();
  assert.deepEqual(waits(), []);
  assert.equal(w.briefing('demo.2').status, 'queued');
  assert.deepEqual({ ...consult() }, { status: 'waiting', advisor: null });
  assert.equal(adviceComes(w.db, w.briefing('demo.2')), false, 'no PR text waits for it');
  assert.match(w.items()[0]!.text, /your briefing on demo\.1, .*demo\.2.* and 1 proposal for its memory wait\./);
  const n = w.launches().length;
  w.memory(64);
  w.pass();
  startWaiting(w.c);
  assert.equal(w.launches().length, n);

  w.advance(71 * 60 * MIN);
  w.pass();
  assert.deepEqual(['demo.1', 'demo.2'].map((x) => w.briefing(x).status), ['briefing', 'briefing']);
  assert.equal(w.launches().filter((l) => l.participant_id === 'advisor-acme-memory.advisor').length, 1);
});

test('a session still at work when another finds the limit brings no advice before the reset', (t) => {
  const w = world(t, 'demo.1', 'demo.2');
  w.pass();
  hitsLimit(w, 'advisor-acme.advisor', `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  w.pass();
  assert.equal(w.briefing('demo.2').status, 'briefing', 'it may still finish');
  assert.equal(adviceComes(w.db, w.briefing('demo.2')), false, 'but nothing waits for it');
});

/** What a running session reports: its turn began, or ended well. */
function turn(w: ReturnType<typeof world>, participant: string, event: 'UserPromptSubmit' | 'Stop'): void {
  const l = w.launches().filter((x) => x.participant_id === participant).at(-1)!;
  run(w.db, "UPDATE launches SET status = 'confirmed', harness_session = ? WHERE id = ?", `s${l.id}`, l.id);
  run(w.db, "UPDATE participants SET status = 'running', state = ?, verified = 1, harness_session = ?, adapter_ref = ?, adapter_tag = 'tag' WHERE id = ?", event === 'Stop' ? 'idle' : 'working', `s${l.id}`, l.adapter_ref, participant);
  w.advance(1000);
  run(w.db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES (?, ?, ?, ?, 'fake', ?, ?, '{}')", `${event}${l.id}-${iso()}`, iso(), l.id, participant, event, `s${l.id}`);
}

for (const recovered of [false, true]) test(`a session that runs on is given nothing before the reset: a batch for the memory, a question, or a prompt to go on; each goes once after it${recovered ? ', but none to go on where a turn has ended well since' : ''}`, (t) => {
  const w = world(t, 'demo.1', 'demo.2', 'demo.3');
  const memory = 'advisor-acme-memory.advisor';
  const propose = () => run(w.db, "INSERT INTO advisor_proposals (client, action, because, source, proposed_by, proposed_at, status) VALUES ('acme', 'add', 'x', 'advisor', 'a', ?, 'waiting')", iso());
  propose();
  w.pass();
  turn(w, memory, 'Stop');
  w.pass();
  assert.equal(w.typed.length, 1, 'its first batch');
  turn(w, memory, 'UserPromptSubmit');
  turn(w, 'advisor-acme-2.advisor', 'UserPromptSubmit');
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.2', 'demo.2', 'Why?', ?, 'waiting')", iso());
  w.pass();
  assert.equal(one<{ advisor: string }>(w.db, 'SELECT advisor FROM advisor_consults')!.advisor, 'advisor-acme-2.advisor', 'given, and waiting for its turn to end');

  hitsLimit(w, 'advisor-acme-3.advisor', 'API Error: Connection lost.', 'connection');
  hitsLimit(w, 'advisor-acme.advisor', `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  propose();
  w.pass();
  turn(w, memory, 'Stop');
  turn(w, 'advisor-acme-2.advisor', 'Stop');
  const pass = () => { w.pass(); goOnPass(w.c); };
  for (const m of [1, 10, 60]) {
    w.advance(m * MIN);
    pass();
  }
  assert.deepEqual(w.typed.slice(1).map((x) => x.text.split('\n')[0]), []);
  const items = w.items().filter((i) => i.key.startsWith('advisor-waiting:'));
  assert.match(items.find((i) => i.key === 'advisor-waiting:down:acme')!.text, /your question C1 on brief:demo\.2.* and 2 proposals for its memory wait\./);
  assert.ok(!items.some((i) => i.key === 'advisor-waiting:C1'), 'not told of twice');

  w.advance(70 * 60 * MIN);
  const refs = Object.fromEntries(w.launches().map((l) => [l.participant_id, l.adapter_ref]));
  // Seen on the very pass that first finds the reset over.
  if (recovered) turn(w, 'advisor-acme-3.advisor', 'Stop');
  pass();
  for (const p of [memory, 'advisor-acme-2.advisor', 'advisor-acme-3.advisor']) assert.equal(w.typed.slice(1).filter((x) => x.ref === refs[p]).length, recovered && p === 'advisor-acme-3.advisor' ? 0 : 1, p);
});

/** Two tasks in a stack that has started, so its overview is due at once, and no briefing. */
function stacked(t: Cleanup) {
  const w = world(t, 'demo.1', 'demo.2');
  run(w.db, "UPDATE briefings SET status = 'skipped', reason = 'x'");
  run(w.db, "INSERT INTO task_after (task_id, after, at) VALUES ('demo.2', 'demo.1', ?)", iso());
  run(w.db, "INSERT INTO submissions (task_id, revision, commit_sha, inputs_json, rounds_before, created_at) SELECT task_id, commit_sha, commit_sha, '[]', 0, created_at FROM briefings WHERE task_id = 'demo.1'");
  return {
    ...w,
    pass: () => { reconcileLaunches(w.c); advise(w.c); },
    overview: () => one<OverviewRow>(w.db, 'SELECT * FROM overviews')!,
    brief: (task: string) => run(w.db, "UPDATE briefings SET status = 'queued', reason = NULL WHERE task_id = ?", task),
  };
}

test('an overview waits like other advisor work while sessions do not start, and no try of its own is used up', (t) => {
  const w = stacked(t);
  w.net.down = true;
  for (const pause of [0, 5, 30]) {
    w.advance(pause * MIN);
    w.pass();
    w.pass();
    assert.deepEqual([w.overview().work, w.overview().advisor, w.overview().tries], ['due', null, 0], `after ${pause} minutes`);
    assert.match(w.overview().reason!, /^the advisor's sessions do not start/);
  }
  assert.equal(w.launches().length, 3);
  // The developer asks for it: a session is tried now.
  w.net.down = false;
  askStack(w.db, 'demo.1');
  w.pass();
  assert.equal(w.launches().length, 4);
  assert.equal(w.overview().work, 'given');
});

test('an overview whose session tmux refuses to make waits for the next try', (t) => {
  const w = stacked(t);
  w.net.refuses = true;
  w.pass();
  assert.deepEqual([w.overview().work, w.overview().tries], ['due', 0]);
  w.net.refuses = false;
  w.advance(5 * MIN);
  w.pass();
  assert.equal(w.overview().work, 'given');
});

test('at a usage limit an overview goes back to wait for the reset, from the session that found it', (t) => {
  const w = stacked(t);
  w.pass();
  assert.equal(w.overview().work, 'given');
  hitsLimit(w, w.overview().advisor!, `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  w.pass();
  assert.deepEqual([w.overview().work, w.overview().advisor, w.overview().tries], ['due', null, 0]);
  assert.match(w.overview().reason!, /^the advisor is at a usage limit/);
  assert.match(w.items()[0]!.text, /Until then the overview O1 of the stack of demo\.1 waits\./);
  w.advance(71 * 60 * MIN);
  w.pass();
  assert.equal(w.overview().work, 'given', 'after the reset');
});

/** The session of the briefing on demo.2 runs, and the overview is given to another. */
function besideBriefing(t: Cleanup, memory: number) {
  const w = stacked(t);
  w.brief('demo.2');
  driveAdvisor(w.c, 'acme');
  w.memory(memory);
  w.pass();
  const [reads, has] = [w.briefing('demo.2').advisor!, w.overview().advisor!];
  assert.equal(w.overview().work, 'given');
  assert.notEqual(has, reads);
  return { ...w, reads, has };
}

test('at a usage limit an overview whose session waits for memory goes back to wait for the reset', (t) => {
  const w = besideBriefing(t, 1);
  assert.equal(all(w.db, 'SELECT 1 FROM launch_waits').length, 1);
  hitsLimit(w, w.reads, `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  w.pass();
  assert.deepEqual([w.overview().work, w.overview().advisor, w.overview().tries], ['due', null, 0]);
  assert.match(w.overview().reason!, /^the advisor is at a usage limit/);
});

test('an overview its session has not been told of when another finds the limit stays with it, and is named among what waits', (t) => {
  const w = besideBriefing(t, 64);
  hitsLimit(w, w.reads, `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  w.advance(1000);
  turn(w, w.has, 'Stop');
  w.pass();
  assert.match(w.items()[0]!.text, /the overview O1 of the stack of demo\.1/);
  w.advance(60 * MIN);
  w.pass();
  assert.deepEqual([w.overview().work, w.overview().tries], ['given', 0], 'it was told nothing, so it did not stop on it');
});

test('while sessions do not start, the session at an overview is not ended for a briefing that could not start', (t) => {
  const w = stacked(t);
  w.pass();
  const o = w.overview();
  assert.equal(o.work, 'given');
  const l = w.launches()[0]!;
  run(w.db, "UPDATE launches SET status = 'confirmed' WHERE id = ?", l.id);
  run(w.db, "UPDATE handoffs SET status = 'delivered' WHERE kind = 'advisor-overview'");
  w.net.down = true;
  // Another session fails to start; then a briefing comes for the task whose case the overview's session reads.
  w.due('demo.3');
  w.pass();
  w.pass();
  assert.match(w.briefing('demo.3').reason!, /do not start/);
  w.brief(o.case_task!);
  w.pass();
  assert.equal(w.overview().work, 'given');
  assert.equal(w.overview().advisor, o.advisor);
  assert.equal(w.panes.get(l.adapter_ref)?.alive, true, 'its session goes on');
  assert.equal(w.briefing(o.case_task!).status, 'queued');
});

for (const kind of ['question', 'check'] as const) test(`a ${kind} on the task of an overview at work waits out the pause between starts, then goes to a fresh session, the overview not done`, (t) => {
  const w = stacked(t);
  w.pass();
  const o = w.overview();
  const l = w.launches()[0]!;
  turn(w, o.advisor!, 'UserPromptSubmit');
  run(w.db, "UPDATE handoffs SET status = 'delivered' WHERE kind = 'advisor-overview'");
  w.net.down = true;
  w.due('demo.3');
  w.pass();
  w.pass();
  const table = kind === 'question' ? 'advisor_consults' : 'advisor_checks';
  if (kind === 'question') run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting')", iso());
  else {
    run(w.db, "INSERT INTO questions (id, task_id, text, status, created_at, kind) VALUES (1, 'demo.1', 'Approve?', 'open', ?, 'pr-body')", iso());
    run(w.db, "INSERT INTO advisor_checks (question_id, task_id, client, version, purpose, requested_at, status) VALUES (1, 'demo.1', 'acme', 1, 'edit', ?, 'waiting')", iso());
  }
  const row = () => one<{ status: string; advisor: string | null; reason: string | null }>(w.db, `SELECT status, advisor, reason FROM ${table}`)!;
  w.pass();
  assert.equal(w.panes.get(l.adapter_ref)?.alive, true, "the overview's session goes on");
  assert.equal(w.overview().work, 'given');
  assert.deepEqual([row().status, row().advisor], ['waiting', null], 'it stays in line, not behind the overview');
  assert.match(row().reason!, /do not start/);

  w.net.down = false;
  w.advance(5 * MIN);
  w.pass();
  assert.equal(row().status, 'waiting');
  const now = w.launches().filter((x) => x.participant_id === row().advisor).at(-1);
  assert.ok(now && now.id !== l.id && w.panes.get(now.adapter_ref)?.alive, 'a session started for it');
  assert.equal(w.overview().work, 'due', 'and the overview waits for another');
});

test('a question on the task of an overview at work goes to its session once that is done, though no other can start', (t) => {
  const w = stacked(t);
  w.pass();
  const has = w.overview().advisor!;
  turn(w, has, 'UserPromptSubmit');
  run(w.db, "UPDATE handoffs SET status = 'delivered' WHERE kind = 'advisor-overview'");
  w.net.down = true;
  w.due('demo.3');
  w.pass();
  w.pass();
  run(w.db, "INSERT INTO advisor_consults (client, item, task_id, question, asked_at, status) VALUES ('acme', 'brief:demo.1', 'demo.1', 'Why?', ?, 'waiting')", iso());
  w.pass();
  run(w.db, 'UPDATE overviews SET work = NULL, advisor = NULL, launch_id = NULL');
  w.pass();
  assert.equal(one<{ advisor: string | null }>(w.db, 'SELECT advisor FROM advisor_consults')!.advisor, has);
});

/** The developer approved an edited text of the task's PR, question Q<n>, which the advisor is to check first. */
function editedApproval(w: ReturnType<typeof world>, n: number, task: string): void {
  run(w.db, "INSERT INTO questions (id, task_id, text, status, created_at, kind) VALUES (?, ?, 'Approve?', 'open', ?, 'pr-body')", n, task, iso());
  run(w.db, "INSERT INTO documents (question_id, version, by, text, path, created_at) VALUES (?, 2, 'developer', 'Mine.', ?, ?)", n, `/docs/q${n}-v2.md`, iso());
  requestCheck(w.db, one<QuestionRow>(w.db, 'SELECT * FROM questions WHERE id = ?', n)!, 2, '');
}
const WITHOUT_CHECK = /callboard answer Q7 --approve --body \/docs\/q7-v2\.md --anyway/;

test('at a usage limit, the item says that an approval with an edited text waits for its check, and how to send it without', (t) => {
  const w = world(t, 'demo.1');
  w.pass();
  hitsLimit(w, 'advisor-acme.advisor', `Quota limit reached. Your quota resets ${resetIn(70).said}`);
  editedApproval(w, 7, 'demo.1');
  w.pass();
  const [item, ...more] = w.items();
  assert.ok(item && !more.length, 'one item');
  assert.match(item.text, /Your approval of Q7 waits for that check; no other PR waits for the advisor\.$/);
  assert.doesNotMatch(item.text, /No PR waits/);
  assert.match(item.action, WITHOUT_CHECK);
});

test('while the sessions do not start, an approval with an edited text is an item of its own after 30 minutes, and part of the one for the workspace once Callboard stops trying', (t) => {
  const w = world(t, 'demo.1');
  w.net.down = true;
  editedApproval(w, 7, 'demo.1');
  const settle = () => { w.pass(); w.pass(); };
  settle();
  assert.deepEqual(w.items(), [], 'Callboard tries again soon');
  w.advance(5 * MIN);
  settle();
  w.advance(29 * MIN);
  settle();
  assert.equal(w.items().length, 1);
  assert.match(w.items()[0]!.text, /check K1 of your PR body for Q7 has waited 34m: the advisor's sessions do not start/);
  assert.match(w.items()[0]!.text, WITHOUT_CHECK);
  for (const pause of [30, 120]) {
    w.advance(pause * MIN);
    settle();
  }
  assert.equal(w.items().length, 1, 'said once');
  assert.match(w.items()[0]!.text, /does not start, 4 times in a row.*Your approval of Q7 waits for that check; no other PR waits for the advisor\.$/);
  assert.match(w.items()[0]!.action, WITHOUT_CHECK);
});
