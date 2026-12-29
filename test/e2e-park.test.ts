// callboard park and resume with the fake harness: the handoff notes, the
// sessions ended, their background work stopped, and the worktrees kept,
// the [parked] line attention shows only while there is news (and what it
// still shows beside it), what waits for the resume, the
// resumed briefing that carries the note and the prompt a session had not
// finished, sessions lost without park, the park timeout, and the park
// delegation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MEMORY_MAKER, advance, agentDid, atPrompt, basicInitiative, cbPaused, fakeGh, openGate, rows, seededConverged, setup, tempDir, typeInto, waitFor, waitForScreen, type Env } from './helpers.ts';
import { DEFERRED } from '../src/park.ts';
import { flockHeld, ticketName, waitersIn } from '../src/testqueue.ts';

interface P { id: string; status: string; state: string; adapter_ref: string | null; worktree: string }
interface T { parked_at: string | null; parked_how: string | null; park_requested_at: string | null; resumed_at: string | null }
const part = (e: Env, id: string) => rows<P>(e, 'SELECT * FROM participants WHERE id = ?', id)[0]!;
const taskRow = (e: Env, id: string) => rows<T>(e, 'SELECT * FROM tasks WHERE id = ?', id)[0]!;
/** The attention items listed for a task, by kind. */
const kindsFor = (out: string, task: string) => [...out.matchAll(/^\d+\. \[([^\]]+)\] [^·\n]*· (\S+)/gm)].filter((m) => m[2] === task).map((m) => m[1]);

/** Writes to the test's database directly, standing in for a Callboard process stopped partway. */
const write = (e: Env, sql: string, ...params: string[]) => {
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  try {
    db.prepare(sql).run(...params);
  } finally {
    db.close();
  }
};

/** Ends a session's harness, as a crash would: tmux keeps the session, with its pane dead. */
const exitHarness = (e: Env, ref: string) => process.kill(Number(e.tmux('display-message', '-p', '-t', `=${ref}:`, '#{pane_pid}').trim()), 'SIGKILL');

/** A rule that answers a park's request: sends the note on standard input, as the prompt says. */
const noteRule = (who: string) => ({
  match: 'The developer is parking task[\\s\\S]*callboard handoff-note --task \\S+ --file - <<',
  do: [{ cb: ['handoff-note', '--task', '{task}', '--file', '-'], input: `NOTE-${who}: the draft is half done; check draft.md first\n` }],
});

test('park asks each session for a handoff note, ends the sessions, and keeps the worktrees; attention shows one line; resume starts from the notes and the unfinished prompt', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      // A fresh session's briefing also says "You are the author", so the resume rule comes first.
      { match: 'This session resumes your part in task[\\s\\S]*NOTE-author: the draft is half done', do: [] },
      noteRule('author'),
      { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } }, { submit: { inputs: [] } }] },
    ],
    reviewer: [
      { match: 'This session resumes your part in task[\\s\\S]*NOTE-reviewer[\\s\\S]*nothing shows it finished: H\\d+ \\(first-review\\)[\\s\\S]*Then stop and wait: a prompt comes next', do: [] },
      noteRule('reviewer'),
      // Takes the review request in, and stops without reviewing: the prompt it owes.
      { match: 'Review request', do: [] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('the reviewer to take the review request in', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: 'Review request' }));
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  const owed = rows<{ id: number; status: string }>(e, "SELECT id, status FROM handoffs WHERE kind = 'first-review'")[0]!;
  assert.equal(owed.status, 'sent');
  const worktrees = ['author', 'reviewer'].map((r) => part(e, `${task}.${r}`).worktree);

  e.cb('task', 'name', task, 'drafting');
  const asked = e.cb('park', task, '--reason', 'PR #54 awaits review');
  assert.match(asked, /demo\.1: asked author fake-author and reviewer fake-reviewer for handoff notes\. The watcher ends the sessions once all are in, or at \S+ without the rest, and keeps the worktrees\. To end them now: callboard park demo\.1 --now; to keep them running: callboard resume demo\.1/);
  assert.match(e.cbRaw({}, 'park', task).out, /demo\.1 is already being parked/);
  await e.tickUntil('the task parked', () => taskRow(e, task).parked_at);

  // Both notes in; the sessions ended, the worktrees and the task kept; the prompt the reviewer owes still recorded as sent.
  assert.deepEqual(rows<{ participant_id: string }>(e, 'SELECT participant_id FROM handoff_notes ORDER BY participant_id').map((r) => r.participant_id), [`${task}.author`, `${task}.reviewer`]);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'parked'")[0]!.detail, /^parked: every handoff note is in; handoff notes from fake-author, fake-reviewer\. Until it is resumed, attention leaves out its idle, stopped, offline, typed, held-prompt, and cleanup items, and shows one \[parked\] line for it only while its sessions are lost or something new needs the developer/);
  assert.equal(e.sessions().length, 0, 'both sessions ended');
  for (const r of ['author', 'reviewer']) assert.equal(part(e, `${task}.${r}`).status, 'ended');
  for (const w of worktrees) assert.ok(existsSync(w), `${w} kept`);
  assert.equal(taskRow(e, task).parked_how, 'park');
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM handoffs WHERE id = ?', owed.id)[0]!.status, 'sent');

  // Attention: nothing for the task, which the developer parked and which has nothing new; nothing about its ended sessions or the prompt the reviewer stopped on.
  let att = e.cb('attention');
  assert.deepEqual(kindsFor(att, task), []);
  assert.doesNotMatch(att, /\[(parked|idle|stopped|typed|handoff-[a-z]+|cleanup)\]/);
  const status = e.cb('status');
  assert.match(status, /Parked {2}parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, by you: PR #54 awaits review; waits on [^\n]+\. Resume: callboard resume demo\.1/);
  assert.match(status, /note from fake-author, (?:\d{4}-\d\d-\d\d )?\d\d:\d\d: NOTE-author: the draft is half done; check draft\.md first/);
  assert.match(status, /session ended \(parked\)/);
  const show = e.cb('park', 'show', task);
  assert.match(show, /NOTE-author: the draft is half done/);
  assert.match(show, /NOTE-reviewer: the draft is half done/);

  // A PR it waits on: its review is said on the parked line, with resume, not as a [pr-review] of its own.
  e.cb('config', 'set', 'pr-poll', '0');
  gh.pr(54, { head: '@feat/demo' });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/54');
  await e.tickUntil('the PR polled', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length);
  assert.match(e.cb('status'), /waits on PR #54 open/);
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
  gh.pr(54, { head: '@feat/demo', review: 'CHANGES_REQUESTED' });
  await e.tickUntil('the review on the parked line', () => /PR #54: changes are requested/.test(e.cb('attention')));
  att = e.cb('attention');
  assert.deepEqual(kindsFor(att, task), ['parked']);
  // The header names the task; the line keeps its tagline, as every item's text does.
  assert.match(att, /\[parked\] Initiative demo · demo\.1 drafting · /);
  assert.match(att, /demo\.1 "Task of demo" is parked \(PR #54 awaits review\), with handoff notes from fake-author, fake-reviewer\. Parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; it waits on PR #54 open/);
  assert.match(att, /PR #54: changes are requested \(https:\/\/github\.com\/acme\/demo\/pull\/54\); the author has not been told\.\n {3}→ read it on GitHub; to have the author address it: callboard resume demo\.1 when it can go on: fresh sessions start from the notes; then callboard pr seen demo\.1/);
  // Whatever Callboard would tell a session meanwhile waits for the resume.
  for (const h of rows<{ hold_reason: string | null }>(e, "SELECT hold_reason FROM handoffs WHERE status = 'pending'")) assert.equal(h.hold_reason, DEFERRED);

  // Resume: fresh sessions, each briefed with its note. The reviewer's launch fails to start: the review request it owes stays pending.
  writeFileSync(join(prof, 'reviewer.fail'), 'error: model "bogus" is not available for this account');
  const resumed = e.cb('resume', task);
  assert.match(resumed, /demo\.1\.author: /);
  await e.tickUntil('the author resumed from its note', () => agentDid(prof, 'turn-end', { role: 'author', detail: /^This session resumes/ }));
  await e.tickUntil("the reviewer's launch failed", () => part(e, `${task}.reviewer`).status === 'failed');
  assert.deepEqual({ ...rows<{ status: string; launch_id: number | null }>(e, 'SELECT status, launch_id FROM handoffs WHERE id = ?', owed.id)[0]! }, { status: 'pending', launch_id: null });
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'handoff-requeued'")[0]!.detail,
    new RegExp(`^H${owed.id} first-review is pending again: carried over by callboard resume: L\\d+ took it in and ended before finishing it`));
  // retry: the next session still gets the note and the review request, then the request itself.
  rmSync(join(prof, 'reviewer.fail'));
  e.cb('retry', `${task}.reviewer`);
  await e.tickUntil('the reviewer resumed with the prompt it owed', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: /^This session resumes/ }));
  await e.tickUntil('the review request sent again', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: 'Review request' }) === 2);
  const last = rows<{ id: number }>(e, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id DESC LIMIT 1', `${task}.reviewer`)[0]!.id;
  assert.deepEqual({ ...rows<{ status: string; launch_id: number }>(e, 'SELECT status, launch_id FROM handoffs WHERE id = ?', owed.id)[0]! }, { status: 'sent', launch_id: last });
  assert.equal(rows(e, 'SELECT 1 FROM handoff_notes WHERE given_launch IS NOT NULL').length, 2);

  assert.ok(!/\[parked\]/.test(e.cb('attention')));
  assert.doesNotMatch(e.cb('status'), /Parked {2}/);
  // A second resume has nothing to start.
  assert.match(e.cbRaw({}, 'resume', task).out, /is not parked, and none of its sessions has ended/);
});

/** Whether a process runs: it exists and is not a zombie waiting to be reaped. */
function running(pid: number): boolean {
  try {
    return !/^\d+ \(.*\) Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8'));
  } catch {
    return false;
  }
}

test('park stops the background work its session left running, a test run waiting in the queue included, and says what it stopped', async (t) => {
  const e = setup(t);
  // The test queue's lock directory, with the ticket of a run that waits in it, as test/admission.ts writes one.
  const queue = tempDir(t);
  const ticket = join(queue, ticketName(4242));
  writeFileSync(ticket, JSON.stringify({ pid: 4242, arrived: Date.now(), e2e: true, e2eRuns: 2 }));
  const pidFiles = [join(e.dir, 'build.pid'), join(e.dir, 'run.pid')];
  const pids = () => pidFiles.map((f) => Number(readFileSync(f, 'utf8')));
  // Whatever park leaves behind is killed when the test ends, before the home and its pid files are removed: each command leads a process group of its own.
  e.stopFirst(() => {
    for (const f of pidFiles) {
      let pid = NaN;
      try {
        pid = Number(readFileSync(f, 'utf8').trim());
      } catch {
        continue; // never started
      }
      // An empty or partly written file would name process group 0, the test's own.
      if (!Number.isInteger(pid) || pid <= 1) continue;
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  });
  const prof = e.profile('acme', {
    author: [
      noteRule('author'),
      { match: 'You are the author', do: [
        // Two commands a real harness leaves running when it exits: a build, and a test run that holds its ticket in the queue, as the runner's flock does. It waits for the lock, which flockHeld below takes for a moment while it is free.
        { background: `echo $$ > ${pidFiles[0]}; tail -f /dev/null`, outlives: true },
        { background: `echo $$ > ${pidFiles[1]}; flock ${ticket} -c 'tail -f /dev/null'`, outlives: true },
      ] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('the author idle, its work running', () => agentDid(prof, 'turn-end', { role: 'author' }) >= 1 && part(e, `${task}.author`).state === 'idle'
    && pidFiles.every((f) => existsSync(f) && readFileSync(f, 'utf8').trim() !== '') && flockHeld(ticket));
  assert.match(e.cb('status'), /waiting for a test run: next in line, [^\n]*\(and 1 more\)/);
  assert.equal(waitersIn(queue, flockHeld).length, 1);

  e.cb('park', task, '--reason', 'waits on the schema change');
  await e.tickUntil('the author ended', () => part(e, `${task}.author`).status === 'ended');
  const ended = rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'session-ended'")[0]!.detail;
  assert.match(ended, /; stopped the background work it left running: "/);
  // A command is cut at 80 characters, and how much of it follows the path depends on where the tests' files are.
  assert.match(ended, /"echo \$\$ > \S+build\.pid; tail -f [^"]*"/);
  assert.match(ended, /"echo \$\$ > \S+run\.pid; flock[^"]*" \(a test run waiting in the queue\)/);
  await waitFor('the background work ended', () => pids().every((pid) => !running(pid)), { env: e });
  assert.equal(flockHeld(ticket), false);
  assert.deepEqual(waitersIn(queue, flockHeld), [], 'the queue no longer counts the run');
});

test('sessions that end without park: one [session-ended] line while another runs; parked as lost after the grace; an answer waits for the resume', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'This session resumes your part in task[\\s\\S]*ended unexpectedly at[\\s\\S]*It left no handoff note', do: [] },
      { match: 'Use British spelling', do: [{ commit: { file: 'draft.md', text: 'colour\n', message: 'draft' } }] },
      { match: 'You are the author', do: [{ ask: 'Which spelling should the draft use?' }] },
    ],
    reviewer: [],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('config', 'set', 'lost-grace', '60');
  e.cb('start', task);
  await e.tickUntil('the question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);

  // The reviewer's harness dies, leaving its tmux session; the author's runs on.
  exitHarness(e, part(e, `${task}.reviewer`).adapter_ref!);
  await e.tickUntil('the reviewer offline', () => part(e, `${task}.reviewer`).status === 'offline');
  let att = e.cb('attention');
  assert.deepEqual(kindsFor(att, task).sort(), ['decision', 'session-ended']);
  assert.match(att, /demo\.1 "Task of demo": fake-reviewer's session ended unexpectedly \(fake-reviewer at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d\)\.\n {3}→ callboard resume demo\.1: a fresh session starts with what Callboard knows/);

  // Then the author's: within the grace, nothing about the sessions; after it, the task is parked as lost.
  exitHarness(e, part(e, `${task}.author`).adapter_ref!);
  await e.tickUntil('the author offline', () => part(e, `${task}.author`).status === 'offline');
  assert.deepEqual(kindsFor(e.cb('attention'), task), ['decision']);
  assert.equal(e.sessions().length, 2, 'the exited harnesses left their sessions');
  assert.equal(taskRow(e, task).parked_at, null);
  advance(e, 61_000);
  await e.tickUntil('the task parked as lost', () => taskRow(e, task).parked_how === 'lost');
  assert.equal(e.sessions().length, 0, 'the sessions the exited harnesses left are gone');
  att = e.cb('attention');
  // The question is the developer's to answer whatever the sessions do: still shown beside the parked line.
  assert.deepEqual(kindsFor(att, task).sort(), ['decision', 'parked']);
  assert.match(att, /demo\.1 "Task of demo": its sessions ended unexpectedly \(fake-author at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, fake-reviewer at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d\), without handoff notes\. Nothing reaches them until you resume it\. Parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; it waits on your answer to Q\d+\./);
  assert.match(e.cb('status'), /Parked {2}parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, its sessions ended unexpectedly; waits on your answer to Q\d+/);

  // The answer waits for the resume, unshown.
  const q = rows<{ id: number }>(e, "SELECT id FROM questions WHERE status = 'open'")[0]!.id;
  e.cb('answer', `Q${q}`, 'Use British spelling.');
  e.cb('tick');
  const answer = rows<{ status: string; hold_reason: string | null }>(e, "SELECT status, hold_reason FROM handoffs WHERE kind = 'answer'")[0]!;
  assert.deepEqual({ ...answer }, { status: 'pending', hold_reason: DEFERRED });
  assert.deepEqual(kindsFor(e.cb('attention'), task), ['parked']);

  // Resume: fresh sessions with what Callboard knows; the answer goes to the author once it is idle.
  e.cb('resume', task);
  await e.tickUntil('the author resumed', () => agentDid(prof, 'turn-end', { role: 'author', detail: /^This session resumes/ }));
  await e.tickUntil('the answer delivered after the resume', () => agentDid(prof, 'turn-end', { role: 'author', detail: 'Use British spelling' }));
  assert.equal(taskRow(e, task).parked_at !== null && taskRow(e, task).resumed_at! > taskRow(e, task).parked_at!, true);
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
});

test('a session that writes no note is ended at park-timeout; a delegate parks and resumes only under a park delegation, never with --force', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [{ match: 'This session resumes your part in task[\\s\\S]*It left no handoff note', do: [] }],
    reviewer: [noteRule('reviewer')],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);

  assert.match(e.cbRaw({}, 'park', task, '--as', 'claude-lead').out, /claude-lead holds no park delegation for demo\.1/);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'park', '--initiative', 'demo');
  e.cb('park', task, '--as', 'claude-lead');
  await e.tickUntil("the reviewer's note", () => rows(e, 'SELECT 1 FROM handoff_notes').length === 1);
  e.cb('tick');
  assert.equal(taskRow(e, task).parked_at, null, 'the author has until park-timeout');
  assert.match(e.cb('status'), /Parked {2}being parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; waiting for handoff notes from fake-author until (?:\d{4}-\d\d-\d\d )?\d\d:\d\d/);

  advance(e, 601_000);
  await e.tickUntil('the task parked without the author\'s note', () => taskRow(e, task).parked_at);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'parked'")[0]!.detail, /^parked: no handoff note from fake-author within 600s; handoff notes from fake-reviewer\./);
  assert.equal(e.sessions().length, 0);
  assert.match(e.cb('status'), /parked since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, by claude-lead;/);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'delegated' AND detail LIKE 'park of demo.1 by claude-lead under delegation (park)%'").length, 1);

  assert.match(e.cbRaw({}, 'resume', task, '--force', '--as', 'claude-lead').out, /resume --force: starting past the memory gate stays the developer's/);
  e.cb('resume', task, '--as', 'claude-lead');
  await e.tickUntil('the author resumed without a note', () => agentDid(prof, 'turn-end', { role: 'author', detail: /^This session resumes/ }));
});

test('a relaunch sends again what the previous session took in and never finished; --resend sends one an earlier session received', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } }, { submit: { inputs: [] } }] }],
    // Each session takes the review request in and stops without reviewing.
    reviewer: [{ match: 'Review request', do: [] }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  const reviewer = `${task}.reviewer`;
  await e.tickUntil('the reviewer to take the review request in', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: 'Review request' }) === 1);
  const h = rows<{ id: number; launch_id: number }>(e, "SELECT id, launch_id FROM handoffs WHERE kind = 'first-review'")[0]!;

  // Its session dies; still the current launch, so there is nothing to resend to yet.
  e.tmux('kill-session', '-t', `=${part(e, reviewer).adapter_ref}`);
  await e.tickUntil('the reviewer offline', () => part(e, reviewer).status === 'offline');
  assert.match(e.cbRaw({}, 'handoff', 'resolve', `H${h.id}`, '--resend').out, new RegExp(`H${h.id} was received \\([^)]*\\) by the current session \\(L${h.launch_id}\\); nothing to resolve`));

  // retry: the new session gets the review request again, once it is idle.
  e.cb('retry', reviewer);
  await e.tickUntil('the review request sent again', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: 'Review request' }) === 2);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'handoff-requeued'")[0]!.detail,
    new RegExp(`^H${h.id} first-review is pending again: requeued: L${h.launch_id} took it in and ended before finishing it, so L\\d+ gets it$`));
  const again = rows<{ status: string; launch_id: number }>(e, 'SELECT status, launch_id FROM handoffs WHERE id = ?', h.id)[0]!;
  assert.equal(again.status, 'sent');
  assert.notEqual(again.launch_id, h.launch_id);

});

test('--resend sends a handoff an earlier session received, and signalled after, to the session now', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } }, { submit: { inputs: [] } }] },
      // The author records a PR instead of answering the findings: a signal after them, so a relaunch counts them finished.
      { match: 'with verdict findings', do: [{ pr: 'https://github.com/acme/demo/pull/7' }] },
    ],
    reviewer: [{ match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'findings', body: 'Findings\n1. draft.md:1 wrong' } }] }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'pr-poll', '3600');
  gh.pr(7, { head: '@feat/demo' });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  const author = `${task}.author`;
  await e.tickUntil("the author's signal", () => rows(e, 'SELECT 1 FROM prs WHERE recorded_by = ?', author).length);
  await e.tickUntil('the author idle', () => agentDid(prof, 'turn-end', { role: 'author', detail: 'with verdict findings' }) === 1);
  const h = rows<{ id: number; launch_id: number }>(e, "SELECT id, launch_id FROM handoffs WHERE kind = 'findings'")[0]!;

  e.tmux('kill-session', '-t', `=${part(e, author).adapter_ref}`);
  await e.tickUntil('the author offline', () => part(e, author).status === 'offline');
  e.cb('retry', author);
  await e.tickUntil('the new author session idle', () => part(e, author).status === 'running' && part(e, author).state === 'idle');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-requeued' AND detail LIKE ?", `H${h.id} %`).length, 0, 'its signal came after it: counted finished');
  const now = rows<{ id: number }>(e, 'SELECT id FROM launches WHERE participant_id = ? ORDER BY id DESC LIMIT 1', author)[0]!.id;
  assert.notEqual(now, h.launch_id);
  assert.match(e.cb('handoff', 'resolve', `H${h.id}`, '--resend'), new RegExp(`H${h.id} will be sent to the current session \\(L${now}\\) when it is idle`));
  await e.tickUntil('the findings in the new session', () => agentDid(prof, 'turn-end', { role: 'author', detail: 'with verdict findings' }) === 2);
  assert.equal(rows<{ launch_id: number }>(e, 'SELECT launch_id FROM handoffs WHERE id = ?', h.id)[0]!.launch_id, now);
});

test('park --now ends a park in progress; a role waiting to start waits for the resume; a closed PR the developer saw leaves the parked line', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const prof = e.profile('acme', {
    author: [{ match: 'This session resumes your part in task[\\s\\S]*was ended when the developer parked the task[\\s\\S]*It left no handoff note', do: [] }],
    reviewer: [],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.memory({ available: 1.5 });
  e.cb('start', task, '--role', 'author', '--force');
  assert.match(e.cb('start', task, '--role', 'reviewer'), /demo\.1\.reviewer: waiting: /);
  await e.tickUntil('the author idle', () => part(e, `${task}.author`).status === 'running' && part(e, `${task}.author`).state === 'idle');

  // The author never writes its note; the developer stops waiting for it.
  assert.match(e.cb('park', task), /asked author fake-author for handoff notes/);
  const now = e.cb('park', task, '--now');
  assert.match(now, /demo\.1 parked \(ended at once by the developer, without notes from fake-author\); its worktrees are kept/);
  assert.ok(taskRow(e, task).parked_at);
  assert.equal(e.sessions().length, 0);

  // Memory frees up: the reviewer keeps its place in the queue, and waits for the resume.
  e.memory({ available: 8 });
  e.cb('tick');
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM launches WHERE participant_id = ?', `${task}.reviewer`).length, 0);
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits WHERE participant_id = ?', `${task}.reviewer`).length, 1);
  assert.match(e.cb('status'), /waiting to start since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d; the task is parked, so it starts once it is resumed \(callboard resume demo\.1\) and memory is available/);
  assert.doesNotMatch(e.cb('attention'), /\[waiting: memory\]/);

  // A PR closed without merging has its own item; once the developer has seen it, the task, parked on purpose with nothing new, is off the list again.
  e.cb('config', 'set', 'pr-poll', '0');
  gh.pr(9, { head: '@feat/demo', state: 'CLOSED' });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/9');
  await e.tickUntil('the PR polled', () => rows(e, "SELECT 1 FROM prs WHERE state = 'CLOSED'").length);
  assert.deepEqual(kindsFor(e.cb('attention'), task), ['pr-closed']);
  e.cb('pr', 'seen', task);
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);

  // Resume starts the author afresh; the watcher then starts the reviewer, which still waited.
  e.cb('resume', task);
  await e.tickUntil('both sessions running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", task).length === 2);
  await e.tickUntil('the author resumed', () => agentDid(prof, 'turn-end', { role: 'author', detail: /^This session resumes/ }));
});

test('a start or retry of a role of a parked task ends the park, and its briefing carries what resume would', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [],
    reviewer: [
      { match: 'This session resumes your part in task[\\s\\S]*NOTE-reviewer', do: [] },
      noteRule('reviewer'),
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  e.cb('park', task);
  await e.tickUntil("the reviewer's note", () => rows(e, 'SELECT 1 FROM handoff_notes').length === 1);
  e.cb('park', task, '--now');
  const parkedAt = taskRow(e, task).parked_at!;

  e.cb('retry', `${task}.reviewer`);
  await e.tickUntil('the reviewer resumed from its note', () => agentDid(prof, 'turn-end', { role: 'reviewer', detail: /^This session resumes/ }));
  await e.tickUntil('the park ended', () => (taskRow(e, task).resumed_at ?? '') > parkedAt);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'unparked'")[0]!.detail, /^no longer parked: fake-reviewer started again without callboard resume/);
  assert.doesNotMatch(e.cb('status'), /Parked {2}/);
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
  // The author's session is not started by it: resume or retry starts it.
  assert.equal(part(e, `${task}.author`).status, 'ended');
});

test('resume that calls a park off keeps a role waiting to start in the queue', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [], reviewer: [] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.memory({ available: 1.5 });
  e.cb('start', task, '--role', 'author', '--force');
  e.cb('start', task, '--role', 'reviewer');
  await e.tickUntil('the author idle', () => part(e, `${task}.author`).status === 'running' && part(e, `${task}.author`).state === 'idle');
  e.cb('park', task);
  assert.match(e.cb('resume', task), /demo\.1 is no longer being parked: its sessions keep running/);
  assert.equal(rows(e, 'SELECT 1 FROM launch_waits WHERE participant_id = ?', `${task}.reviewer`).length, 1);
  e.memory({ available: 8 });
  await e.tickUntil('the reviewer started', () => part(e, `${task}.reviewer`).status === 'running');
});

test('a shutdown a stopped watcher left partway goes on at the next pass, and leaves a session the developer typed into running until released', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [], reviewer: [] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  e.cb('park', task);
  await e.tickUntil('both note requests sent', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'park-note' AND status = 'sent'").length === 2);
  // The developer takes the author over, once it is done with the note
  // request and at its prompt: typed while it works, the words are lost.
  await waitFor('the author to end its turn on the note request', () => agentDid(prof, 'turn-end', { role: 'author' }) >= 2, { env: e });
  await waitForScreen(e, part(e, `${task}.author`).adapter_ref!, 'the author at its prompt', atPrompt);
  typeInto(e, part(e, `${task}.author`).adapter_ref!, 'are you there?');
  await e.tickUntil('the typed hold', () => rows(e, 'SELECT 1 FROM participants WHERE id = ? AND typed_at IS NOT NULL', `${task}.author`).length);
  // A watcher that recorded the park, then stopped before ending any session.
  write(e, "UPDATE tasks SET parked_at = park_requested_at, parked_how = 'park' WHERE id = ?", task);

  e.cb('tick');
  await e.tickUntil('the reviewer ended', () => part(e, `${task}.reviewer`).status === 'ended');
  assert.equal(part(e, `${task}.author`).status, 'running', 'the session the developer typed into runs on');
  const att = e.cb('attention');
  assert.deepEqual(kindsFor(att, task), ['parked']);
  assert.match(att, /demo\.1 "Task of demo" is parked: you typed into fake-author, so Callboard ends that session once you hand it back: callboard release demo\.1\.author\.\n {3}→ callboard release demo\.1\.author/);
  assert.match(e.cbRaw({}, 'resume', task).out, /demo\.1 is parked, but you typed into fake-author, so that session still runs; hand it back \(callboard release demo\.1\.author\), and once Callboard has ended it, run callboard resume demo\.1/);

  e.cb('release', `${task}.author`);
  await e.tickUntil('the author ended', () => part(e, `${task}.author`).status === 'ended');
  assert.equal(e.sessions().length, 0);
  // Its sessions ended, and nothing new: the task is off the list.
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
  e.cb('resume', task);
  await e.tickUntil('both sessions running', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running'", task).length === 2);
});

test('a note written for a park that was called off is not the handoff for a later park', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'This session resumes your part in task[\\s\\S]*It left no handoff note', do: [] },
      noteRule('author'),
    ],
    reviewer: [],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  e.cb('park', task);
  await e.tickUntil("the author's note", () => rows(e, 'SELECT 1 FROM handoff_notes').length === 1);
  e.cb('resume', task);
  // A second park, ended at once: the first park's note is not its handoff.
  e.cb('park', task, '--now');
  assert.match(e.cb('park', 'show', task), /No handoff notes\./);
  e.cb('resume', task);
  await e.tickUntil('the author resumed without a note', () => agentDid(prof, 'turn-end', { role: 'author', detail: /^This session resumes/ }));
  assert.equal(rows(e, 'SELECT 1 FROM handoff_notes WHERE given_launch IS NOT NULL').length, 0);
});

for (const sentFirst of [false, true]) {
  test(`the advisor's question to a parked author, ${sentFirst ? 'delivered before the park' : 'asked after it, which waits for the resume'}: the parked line names it, the developer may answer it, and the answer reaches the advisor while the task stays parked`, async (t) => {
    const e = setup(t);
    const prof = e.profile('acme', {
      // The task converges seeded; its sessions start from there. The author's first turn takes in its briefing.
      author: [noteRule('author'), { match: 'You are the author', do: [{ say: 'ready' }] }],
      reviewer: [noteRule('reviewer')],
    });
    const briefingText = [
      '## TL;DR', 'A failing operation in {task} gives up after three tries.',
      '## Why it exists', 'The developer asked for {task}. [author]',
      '## The key insight', 'A retry budget per operation. [checked] draft.md:1',
      '## If you run operations', 'A failing operation gives up after three tries. [unverified]',
      '## Action Items', '**Review judgment calls**', '- Three tries, not five. [developer] Accept, or overrule.',
      '## Addendum: validation (optional)', 'The reviewer converged. [reviewer]',
    ].join('\n');
    writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify([
      // It asks only once the test opens the gate, by when the task is parked.
      { match: 'You are briefing the developer', do: [{ gate: 'ask' }, { cb: ['advisor', 'ask', '--task', '{task}', '--section', 'actions', 'Why three tries?'] }] },
      { match: 'answered your question A', do: [
        { write: { file: '{draft}', text: briefingText } },
        { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}', '--depth', 'normal', '--no-docs', 'nothing here is new to a reader'] },
      ] },
    ]));
    writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
    const task = basicInitiative(e, { profileDir: prof });
    e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
    e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
    seededConverged(e, { task }).start();
    await e.tickUntil('the advisor at its gate', () => agentDid(prof, 'waiting', { role: 'advisor', detail: 'ask' }) > 0);
    if (sentFirst) {
      // The author takes the question in and stops without answering it; then the task is parked.
      openGate(prof, 'ask');
      await e.tickUntil('the question delivered', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'advisor-question' AND status = 'sent'").length);
      await e.tickUntil('the author took it in', () => agentDid(prof, 'turn-end', { role: 'author', detail: 'no rule' }) > 0);
    }
    await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);

    e.cb('park', task);
    await e.tickUntil('the task parked', () => taskRow(e, task).parked_at);
    if (sentFirst) {
      assert.equal(rows<{ status: string }>(e, "SELECT status FROM handoffs WHERE kind = 'advisor-question'")[0]!.status, 'sent');
    } else {
      openGate(prof, 'ask');
      // The question is the parked author's, so it waits; the advisor's session runs on, waiting on it.
      await e.tickUntil('the question held for the resume', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'advisor-question' AND status = 'pending' AND hold_reason = ?", DEFERRED).length);
    }
    assert.equal(part(e, 'advisor-acme.advisor').status, 'running');
    // Beside the [parked] line (housekeeping, after finished work), the [converged] one says how the briefing goes; the question is on the parked line, with the answer.
    const att = e.cb('attention');
    assert.deepEqual(kindsFor(att, task), ['converged', 'parked']);
    assert.match(att, /The advisor asks the author A1 and waits for the answer; to answer yourself: callboard advisor answer --task demo\.1 --question A1 "<answer>"\./);

    // The developer answers for the author: the answer goes to the advisor at once, though its handoff is the parked task's.
    e.cb('advisor', 'answer', '--task', task, '--question', 'A1', 'Three tries matched the old workspace.');
    await e.tickUntil('the briefing written', () => rows(e, "SELECT 1 FROM briefings WHERE task_id = ? AND status = 'written'", task).length);
    assert.deepEqual(rows<{ kind: string; status: string }>(e, "SELECT kind, status FROM handoffs WHERE kind LIKE 'advisor-%' ORDER BY id").map((h) => `${h.kind}:${h.status}`),
      [`advisor-question:${sentFirst ? 'sent' : 'cancelled'}`, 'advisor-answer:sent']);
    assert.equal(rows<{ answered_by: string }>(e, 'SELECT answered_by FROM advisor_questions')[0]!.answered_by, 'developer');
    assert.ok(taskRow(e, task).parked_at, 'still parked');
    // Answered, nothing else is new: the task, parked on purpose, is off the list.
    assert.doesNotMatch(e.cb('attention'), /The advisor asks the author|\[parked\]/);
    // What the author would get next waits for the resume.
    assert.equal(rows<{ hold_reason: string }>(e, "SELECT hold_reason FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", task)[0]?.hold_reason, DEFERRED);
  });
}

/**
 * A pair task whose close checked both sessions, found them ready for /exit,
 * and then met its park: the author has the note request and works on it,
 * held at the gate `noting`, when the close comes to end it.
 */
async function closedMidPark(e: Env): Promise<{ task: string; prof: string; author: P }> {
  const note = noteRule('author');
  const prof = e.profile('acme', { author: [{ ...note, do: [{ gate: 'noting' }, ...note.do] }], reviewer: [noteRule('reviewer')] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('both sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  const author = part(e, `${task}.author`);
  await waitForScreen(e, author.adapter_ref!, 'the author at its prompt', atPrompt);

  const close = cbPaused(e, 'close-checked', 'close', task, '--abandon', '--reason', 'merged by hand');
  await close.reached('the close to find both sessions ready for /exit');
  e.cb('park', task, '--reason', 'restart on newer models');
  await e.tickUntil('the author writing its note', () => agentDid(prof, 'waiting', { role: 'author', detail: 'noting' }));
  await e.tickUntil('the reviewer done with its note', () => part(e, `${task}.reviewer`).state === 'idle' && rows(e, 'SELECT 1 FROM handoff_notes').length === 1);
  close.open();
  const r = await close.done;
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /demo\.1\.author \([^)]*\): not ended: fake-author is working/);
  assert.ok(e.sessions().includes(author.adapter_ref!), 'the working author is left alone');
  return { task, prof, author };
}

test('a task closed while its author writes the park\'s note: once the note is in, the next pass ends the session and finishes the close, with no [close-left]', async (t) => {
  const e = setup(t);
  const { task, prof, author } = await closedMidPark(e);
  e.cb('tick');
  assert.ok(e.sessions().includes(author.adapter_ref!), 'still working: not ended');

  openGate(prof, 'noting');
  await waitFor('the author done with its note', () => agentDid(prof, 'turn-end', { role: 'author', detail: /parking task/ }), { env: e });
  await waitForScreen(e, author.adapter_ref!, 'the author at its prompt', atPrompt);
  e.cb('tick');
  assert.equal(part(e, author.id).status, 'ended', 'the pass ends the session it left');
  assert.equal(e.sessions().length, 0);
  assert.ok(!existsSync(author.worktree), 'its clean worktree is removed, as by any close');
  assert.match(e.cb('log', task), /session-ended[^\n]*L1 author[^\n]*\/exit typed/);
  assert.match(rows<{ text: string }>(e, 'SELECT text FROM handoff_notes WHERE participant_id = ?', author.id)[0]?.text ?? '', /NOTE-author/, 'the note it was asked for is kept, not refused');
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
  assert.doesNotMatch(e.cb('attention'), /close-left|signal-rejected/);
});

test('a task closed while being parked and then reopened starts fresh sessions that no park asks for a note or ends', async (t) => {
  const e = setup(t);
  const { task, prof, author } = await closedMidPark(e);
  openGate(prof, 'noting');
  await e.tickUntil('the close to finish', () => part(e, author.id).status === 'ended');
  const asked = rows(e, "SELECT 1 FROM handoffs WHERE kind = 'park-note'").length;

  e.cb('reopen', task);
  e.cb('start', task);
  await e.tickUntil('both fresh sessions idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'park-note'").length, asked, 'no fresh session is asked for a note');
  assert.equal(e.sessions().length, 2, 'both fresh sessions run on');
  assert.equal(taskRow(e, task).parked_at, null);
  assert.doesNotMatch(e.cb('status'), /parked/);
});

test('a left session of a closed task that never ends its turn is listed as [close-left] once park-timeout has passed', async (t) => {
  const e = setup(t);
  const { task } = await closedMidPark(e);
  e.cb('tick');
  assert.deepEqual(kindsFor(e.cb('attention'), task), [], 'nothing for the developer to do while it finishes its turn');
  advance(e, 601_000);
  e.cb('tick');
  const att = e.cb('attention').replace(/\n\s+/g, ' ');
  assert.match(att, /\[close-left\][^→]*demo\.1 is closed, but fake-author is still running \(fake-author is working\)\. Callboard ends it once it is idle/);
});

test('a session a close left running that the developer types into is not ended until they release it', async (t) => {
  const e = setup(t);
  const { task, prof, author } = await closedMidPark(e);
  openGate(prof, 'noting');
  await waitFor('the author done with its note', () => agentDid(prof, 'turn-end', { role: 'author', detail: /parking task/ }), { env: e });
  await waitForScreen(e, author.adapter_ref!, 'the author at its prompt', atPrompt);
  typeInto(e, author.adapter_ref!, 'what did you leave out?');
  await waitFor('the author to answer the developer', () => agentDid(prof, 'prompt', { role: 'author', detail: 'typed' }) > 0 && agentDid(prof, 'turn-end', { role: 'author' }) === 3, { env: e });
  await waitForScreen(e, author.adapter_ref!, 'the author at its prompt', atPrompt);
  e.cb('tick');
  assert.ok(e.sessions().includes(author.adapter_ref!), 'the developer is using it');
  assert.match(e.cb('attention').replace(/\n\s+/g, ' '), /\[close-left\][^→]*was typed into[^→]*callboard release demo\.1\.author/);
  e.cb('release', author.id);
  e.cb('tick');
  assert.equal(part(e, author.id).status, 'ended');
  assert.deepEqual(kindsFor(e.cb('attention'), task), []);
});
