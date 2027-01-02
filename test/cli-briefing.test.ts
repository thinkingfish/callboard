// The advisor's briefing beside the PR's text, with no session: the task
// converges seeded, and the advisor's signals come from a seat written into
// the database, as its session would send them. What the advisor says after
// the approval still reaches the developer, and once a text is approved, no
// briefing starts by itself. What a question waits for before it opens is in
// test/cli-advice.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.ts';
import { buildBoard, type BriefingView } from '../src/board.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { shortBriefing } from './briefing-fixtures.ts';
import { clockNow, advance, basicInitiative, fakeGh, inHome, rows, savedHome, seededConverged, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const SEAT = 'advisor-acme.advisor';
const BODY = '## TL;DR\nRetries stop after three tries.\n\n## Changes\n- One.\n';
const DISAGREE = shortBriefing({ disagree: '- Three tries is too few for a cold start. `draft.md:1` waits longer.' });
const NOTHING = 'The advisor read the change, its brief, and its review, and has nothing to add.';

function sql(e: Env, text: string, ...args: (string | number | null)[]): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  try {
    db.prepare(text).run(...args);
  } finally {
    db.close();
  }
}

/** The advisor's seat, as ensureAdvisor leaves it, with no session. */
function seat(e: Env): void {
  const at = '2026-12-01T09:00:00.000Z';
  sql(e, "INSERT OR IGNORE INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('advisor-acme', 'Advisor for acme', 'acme', 'advisor', ?)", at);
  sql(e, "INSERT OR IGNORE INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('advisor-acme', 'advisor-acme', ?, 'advisor', '', '', ?)", e.home, at);
  sql(e, "INSERT OR IGNORE INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES (?, 'advisor-acme', 'advisor', 'fake', ?, 'fake-advisor', 'planned')", SEAT, e.home);
}

const latest = (e: Env, task: string) => rows<{ id: number; round: number; status: string; reason: string | null; text: string | null; read_at: string | null }>(e, 'SELECT * FROM briefings WHERE task_id = ? ORDER BY round DESC, id DESC LIMIT 1', task)[0];

/** The advisor writes the task's latest briefing: text, or null for nothing to add. */
function brief(e: Env, task: string, text: string | null): number {
  const b = latest(e, task)!;
  sql(e, "UPDATE briefings SET status = 'briefing', reason = NULL, advisor = ?, audience = 'pr' WHERE id = ?", SEAT, b.id);
  const file = join(e.dir, 'briefing.md');
  if (text !== null) writeFileSync(file, text);
  const r = e.cbRaw({ CALLBOARD_PARTICIPANT: SEAT }, 'briefing', 'submit', '--task', task, ...(text === null ? ['--nothing'] : ['--file', file]));
  assert.equal(r.status, 0, r.out);
  e.cb('tick');
  return b.id;
}

const looks = (e: Env, q: number) => rows<{ id: number; status: string; read_at: string | null }>(e, "SELECT * FROM advisor_checks WHERE question_id = ? AND purpose = 'look' ORDER BY id", q);

/** The look at a question's text ends: with findings, or null for none. */
function look(e: Env, q: number, findings: string | null): number {
  const k = looks(e, q).at(-1);
  assert.ok(k, 'Callboard asked for a look at the text');
  sql(e, "UPDATE advisor_checks SET status = 'waiting', reason = NULL, advisor = ? WHERE id = ?", SEAT, k.id);
  const file = join(e.dir, 'findings.md');
  if (findings !== null) writeFileSync(file, findings);
  const r = e.cbRaw({ CALLBOARD_PARTICIPANT: SEAT }, 'advisor', 'checked', `K${k.id}`, ...(findings === null ? ['--none'] : ['--file', file]));
  assert.equal(r.status, 0, r.out);
  e.cb('tick');
  return k.id;
}

const advisorItem = (e: Env) => /\[advisor\][^\n]*\n(?:[^\n]*\n){0,3}/.exec(e.cb('attention'))?.[0] ?? null;
const open = (e: Env) => rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0]?.id;

interface World { e: Env; gh: FakeGh; s: Seeded; task: string; qn: number }
/** late: the 15 minutes the question waits for the advisor are over, with its briefing still to come. */
type State = 'converged' | 'asked' | 'late' | 'approved';
const tests: { state: State; name: string; fn: (w: World) => void | Promise<void> }[] = [];
const from = (state: State, name: string, fn: (w: World) => void | Promise<void>) => void tests.push({ state, name, fn });

/** A second round converges on one more commit. */
function again(s: Seeded, text = 'draft v2\n'): void {
  s.commit('draft.md', text, 'Say more');
  s.submit();
  s.review('converged');
}

from('converged', "the author is asked for the PR's text in the pass that sees the convergence, while the briefing is still to come", ({ e, task }) => {
  assert.ok(['queued', 'briefing'].includes(latest(e, task)!.status), latest(e, task)!.status);
  const [h] = rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", task);
  assert.ok(h, 'the prompt is there');
  assert.match(h.prompt, /opens with "## TL;DR": at most 3 sentences and 75 words/);
  assert.match(h.prompt, /"## To decide or check" comes next/);
  assert.match(h.prompt, /The developer's advisor reads the change while you write\. It may ask you something/);
});

from('late', 'the approval says where the advisor stands: on its way, then nothing to add, then what its look at the text found', ({ e, task, qn }) => {
  assert.match(e.cb('attention'), /The advisor is still reading the change; approving does not wait for it\./);
  brief(e, task, null);
  assert.match(e.cb('attention'), /The advisor has nothing to add\. It is checking the PR's text\./);
  look(e, qn, null);
  assert.match(e.cb('attention'), /The advisor has nothing to add\. It checked the PR's text and found nothing\./);
  assert.ok(e.cb('briefing', 'show', task).endsWith(`${NOTHING}\n`) || e.cb('briefing', 'show', task).includes(NOTHING));
});

from('asked', 'a look that finds nothing leaves the question open: only the developer approves the text', ({ e, task, qn }) => {
  brief(e, task, null);
  look(e, qn, null);
  assert.equal(looks(e, qn)[0]!.status, 'clean');
  assert.equal(open(e), qn, 'still open');
  assert.equal(rows(e, 'SELECT 1 FROM questions WHERE approved_doc IS NOT NULL').length, 0);
});

from('late', 'a disagreement that arrives after the approval is an attention item that quotes it, until it is read; the close keeps it', ({ e, task, qn }) => {
  assert.match(e.cb('answer', `Q${qn}`, '--approve'), /answer/i);
  e.cb('tick');
  assert.equal(advisorItem(e), null, 'nothing yet');
  const b = brief(e, task, DISAGREE);
  assert.match(advisorItem(e)!, /Three tries is too few for a cold start\./);
  assert.match(e.cb('attention'), new RegExp(`callboard briefing show ${task.replace('.', '\\.')}`));
  assert.match(e.cb('close', task, '--force'), /kept until you read it/);
  assert.match(advisorItem(e)!, /Three tries is too few/, 'it outlives the task');
  assert.match(e.cb('briefing', 'show', task), /`draft\.md:1` waits longer/);
  assert.equal(advisorItem(e), null, 'read');
  assert.ok(rows<{ read_at: string | null }>(e, 'SELECT read_at FROM briefings WHERE id = ?', b)[0]!.read_at);
});

from('late', 'a bigger picture alone, or nothing to add, after the approval raises no item', ({ e, task, qn }) => {
  e.cb('answer', `Q${qn}`, '--approve');
  brief(e, task, shortBriefing({ bigger: 'Two open tasks need the same budget.' }));
  assert.equal(advisorItem(e), null);
});

from('late', "a finding of the look after the approval is an item of its own: reading the briefing before it came does not clear it", ({ e, task, qn }) => {
  const b = brief(e, task, DISAGREE);
  e.cb('briefing', 'read', task, `B${b}`);
  e.cb('answer', `Q${qn}`, '--approve');
  assert.equal(advisorItem(e), null, 'the disagreement was read');
  const k = look(e, qn, '- [left out] A failed cold start now reports success. `draft.md:1`.');
  assert.match(advisorItem(e)!, /A failed cold start now reports success\./);
  e.cb('briefing', 'read', task, `B${b}`);
  assert.ok(advisorItem(e), 'the briefing again: not the finding');
  e.cb('briefing', 'read', task, `B${b}`, `K${k}`);
  assert.equal(advisorItem(e), null);
});

from('late', "a look's finding before the approval shows with the question, and in briefing show", ({ e, task, qn }) => {
  brief(e, task, null);
  look(e, qn, '- [overstated] "fully tested": one test covers it.');
  assert.match(e.cb('attention'), /It found 1 thing in the PR's text to look at: callboard briefing show/);
  assert.match(e.cb('briefing', 'show', task), /\[overstated\] "fully tested": one test covers it\./);
  assert.equal(open(e), qn);
});

from('approved', 'once a text is approved, a later convergence starts no briefing', async ({ e, s, task }) => {
  const before = rows(e, 'SELECT 1 FROM briefings WHERE task_id = ?', task).length;
  again(s);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM rounds WHERE task_id = ? AND verdict = 'converged'", task).length, 2, 'it converged again');
  assert.equal(rows(e, 'SELECT 1 FROM briefings WHERE task_id = ?', task).length, before);
});

from('late', 'nor does one that comes before the approved text has its PR, as while GitHub fails', ({ e, gh, s, task, qn }) => {
  gh.failCreate('HTTP 502: Bad Gateway');
  e.cb('answer', `Q${qn}`, '--approve');
  e.cb('tick');
  const before = rows(e, 'SELECT 1 FROM briefings WHERE task_id = ?', task).length;
  again(s);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM rounds WHERE task_id = ? AND verdict = 'converged'", task).length, 2, 'it converged again');
  assert.equal(rows(e, 'SELECT 1 FROM prs WHERE task_id = ?', task).length, 0, 'no PR is open');
  assert.equal(rows(e, 'SELECT 1 FROM briefings WHERE task_id = ?', task).length, before);
  gh.failCreate(null);
});

from('approved', 'briefing ask starts one on the latest converged round, once, and then points at the advisor', async ({ e, s, task }) => {
  again(s);
  e.cb('tick');
  assert.match(e.cb('briefing', 'ask', task), /round 2/);
  const b = latest(e, task)!;
  assert.equal(b.round, 2);
  assert.match(e.cb('briefing', 'ask', task), /on its way/);
  assert.equal(rows(e, 'SELECT 1 FROM briefings WHERE task_id = ? AND round = 2', task).length, 1);
  brief(e, task, null);
  assert.match(e.cbRaw({}, 'briefing', 'ask', task).out, /callboard advisor consult briefing:demo\.1 "<question>"/);
});

from('asked', 'before the approval, a new converged round gets a briefing, which takes the place of one not started', ({ e, s, task }) => {
  sql(e, "UPDATE briefings SET status = 'queued', advisor = NULL, reason = NULL WHERE task_id = ?", task);
  again(s);
  e.cb('tick');
  const all = rows<{ round: number; status: string; reason: string | null }>(e, 'SELECT round, status, reason FROM briefings WHERE task_id = ? ORDER BY round', task);
  assert.deepEqual(all.map((b) => b.round), [1, 2]);
  assert.deepEqual([all[0]!.status, all[0]!.reason], ['failed', "round 2's briefing replaced it"]);
});

from('approved', 'the advisor can be asked about a task whose briefing never came, and reads the latest converged commit', ({ e, s, task }) => {
  sql(e, "UPDATE briefings SET status = 'failed', reason = 'it failed' WHERE task_id = ?", task);
  again(s);
  e.cb('tick');
  assert.match(e.cb('advisor', 'consult', `briefing:${task}`, 'Would this break a cold start?'), /C1 asked about briefing:demo\.1/);
  e.cb('tick');
  const [x] = rows<{ commit_sha: string }>(e, 'SELECT commit_sha FROM advisor_sessions WHERE task_id = ?', task);
  assert.equal(x?.commit_sha, e.git('rev-parse', s.branch));
});

/** What attention offers to read an [advisor] item with: the command, run as printed. */
const readIt = (e: Env, ref: string) => {
  const cmd = [...e.cb('attention').matchAll(/read it: callboard (briefing show \S+(?: [BK]\d+)?)/g)].map((m) => m[1]!).find((c) => c.endsWith(` ${ref}`));
  assert.ok(cmd, `an item for ${ref}`);
  return e.cb(...cmd.split(' '));
};

from('approved', 'an unread disagreement stays readable by its item when a later briefing is called off, across the close', ({ e, s, task }) => {
  const b = brief(e, task, DISAGREE);
  again(s);
  e.cb('tick');
  e.cb('briefing', 'ask', task);
  e.cb('briefing', 'skip', task);
  assert.match(e.cb('briefing', 'show', task), new RegExp(`callboard briefing show demo\\.1 B${b}`), 'the latest one points at it');
  assert.ok(advisorItem(e), 'and leaves it unread');
  assert.match(e.cb('close', task, '--force'), new RegExp(`B${b}: kept until you read it[^\\n]*callboard briefing show demo\\.1 B${b}`));
  const line = /\[advisor\][\s\S]*?briefing show demo\.1 B\d+[^\n]*/.exec(e.cb('attention'))![0];
  assert.match(line, /You approved the PR's text before you read this\./);
  assert.doesNotMatch(line, /consult/, 'a closed task takes no question');
  assert.match(readIt(e, `B${b}`), /`draft\.md:1` waits longer/);
  assert.equal(advisorItem(e), null, 'read');
});

from('asked', 'a disagreement kept by a close with no approval says that the task closed, not that you approved a text', ({ e, task }) => {
  brief(e, task, DISAGREE);
  e.cb('close', task, '--force');
  const item = /\[advisor\][\s\S]*?briefing show demo\.1 B\d+[^\n]*/.exec(e.cb('attention'))![0];
  assert.match(item, /The task closed before you read this\./);
  assert.doesNotMatch(item, /approved|consult/);
});

from('late', 'the advisor asked beside its advice gets all of it, read or not: the briefings and the findings on each text', ({ e, s, task, qn }) => {
  const b1 = brief(e, task, DISAGREE);
  const k1 = look(e, qn, '- [left out] A failed cold start now reports success.');
  e.cb('answer', `Q${qn}`, '--approve');
  again(s);
  e.cb('tick');
  e.cb('briefing', 'ask', task);
  brief(e, task, shortBriefing({ bigger: 'Two open tasks need the same budget.' }));
  e.cb('briefing', 'show', task, `B${b1}`);
  e.cb('briefing', 'show', task, `K${k1}`);
  assert.equal(advisorItem(e), null, 'all read');
  e.cb('advisor', 'consult', `briefing:${task}`, 'Why does B1 say three tries is too few?');
  e.cb('tick');
  const item = e.cbRaw({ CALLBOARD_PARTICIPANT: SEAT }, 'advisor', 'item', `briefing:${task}`).out;
  assert.match(item, /Two open tasks need the same budget\./);
  assert.match(item, new RegExp(`B${b1}, on round 1[\\s\\S]*Three tries is too few`));
  assert.match(item, new RegExp(`K${k1}, on the text of Q${qn}[\\s\\S]*A failed cold start now reports success`));
});

from('asked', "the advisor asked beside the approval gets what its look found in that text, read or not", ({ e, task, qn }) => {
  brief(e, task, null);
  const k = look(e, qn, '- [overstated] "fully tested": one test covers it.');
  e.cb('briefing', 'read', task, `K${k}`);
  assert.match(e.cb('advisor', 'item', `pr-body:Q${qn}`), new RegExp(`K${k}[\\s\\S]*\\[overstated\\] "fully tested"`));
});

from('approved', 'an unread disagreement outlives a later briefing that has nothing to add, and each of two is kept until its own read', ({ e, s, task }) => {
  const b1 = brief(e, task, DISAGREE);
  again(s);
  e.cb('tick');
  e.cb('briefing', 'ask', task);
  brief(e, task, null);
  assert.match(advisorItem(e) ?? '', /Three tries is too few/);
  assert.deepEqual(shown(e, task).unread.map((u) => [u.ref, u.text]), [[`B${b1}`, DISAGREE.trim()]], 'the console shows it beside the latest');
  again(s, 'draft v3\n');
  e.cb('tick');
  e.cb('briefing', 'ask', task);
  const b3 = brief(e, task, shortBriefing({ disagree: '- The budget is never reset. `draft.md:1`.' }));
  assert.match(e.cb('advisor', 'item', `briefing:${task}`), /The budget is never reset[\s\S]*Three tries is too few/, 'the advisor asked about it has both');
  e.cb('close', task, '--force');
  assert.match(readIt(e, `B${b3}`), /never reset/);
  assert.match(readIt(e, `B${b1}`), /Three tries is too few/);
  assert.equal(advisorItem(e), null);
});

from('late', 'a disagreement a later round replaced before the approval raises no item after it', ({ e, s, task }) => {
  brief(e, task, DISAGREE);
  again(s);
  e.cb('tick');
  e.cb('briefing', 'ask', task);
  brief(e, task, null);
  // The change moved on, so the author asks again with its text.
  assert.equal(open(e), undefined);
  e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
  assert.equal(advisorItem(e), null);
});

from('late', "a finding on an earlier text is read by its own item, once the author asks about a newer text", ({ e, s, task, qn }) => {
  brief(e, task, null);
  e.cb('answer', `Q${qn}`, '--approve');
  const k = look(e, qn, '- [left out] A failed cold start now reports success.');
  again(s);
  e.cb('tick');
  s.askPrBody(BODY.replace('One.', 'Two.'));
  assert.doesNotMatch(e.cb('briefing', 'show', task), /\[left out\]/, 'the newer text has no finding');
  assert.match(readIt(e, `K${k}`), /\[left out\] A failed cold start/);
  assert.equal(advisorItem(e), null);
});

/** The board as the console builds it: what it shows of the task's briefing. */
function shown(e: Env, task: string): BriefingView {
  const db = openDb(join(e.home, 'callboard.db'));
  const adapter = { name: 'tmux', inspect: () => ({ kind: 'gone' }), status: () => ({ kind: 'gone' }), attachCommand: (r: string) => r, sessions: () => new Map() } as unknown as TmuxAdapter;
  try {
    return inHome(e.home, () => buildBoard({ db, adapter, out: () => {} })).tasks.find((x) => x.id === task)!.briefing!;
  } finally {
    db.close();
  }
}
const askable = (e: Env, task: string) => shown(e, task).askable;

from('approved', "a round whose verdict the developer gave is the latest converged one: for a question to the advisor, and for asking for a briefing", ({ e, s, task }) => {
  sql(e, "UPDATE briefings SET status = 'written', text = 'x', disagrees = 0, bigger = 0 WHERE task_id = ?", task);
  s.commit('draft.md', 'draft v2\n', 'Say more');
  s.submit();
  e.cb('tick');
  const reviewer = rows<{ agent_name: string }>(e, 'SELECT agent_name FROM participants WHERE id = ?', `${task}.reviewer`)[0]!.agent_name;
  e.git('review-note', '--as', reviewer, '--role', 'reviewer', '--branch', s.branch, '-m', 'Nothing actionable.');
  e.cb('tick');
  assert.equal(askable(e, task), false, 'no verdict yet');
  e.cb('verdict', task, '2', 'converged');
  e.cb('tick');
  assert.equal(askable(e, task), true);
  e.cb('advisor', 'consult', `briefing:${task}`, 'Would this break a cold start?');
  e.cb('tick');
  assert.equal(rows<{ commit_sha: string }>(e, 'SELECT commit_sha FROM advisor_sessions WHERE task_id = ?', task)[0]?.commit_sha, e.git('rev-parse', s.branch));
});

from('approved', 'only the developer asks for a briefing: a session Callboard launched is refused', ({ e, s, task }) => {
  again(s);
  e.cb('tick');
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author` }, 'briefing', 'ask', task).out, /briefing ask: this is the developer's action/);
  assert.equal(rows(e, 'SELECT 1 FROM briefings WHERE task_id = ? AND round = 2', task).length, 0);
});

from('approved', 'the close of a merged task waits for a briefing on its way, for 30 minutes at most', async ({ e, gh, task, s }) => {
  gh.pr(7, { state: 'MERGED', head: e.git('rev-parse', s.branch), mergeCommit: 'a5'.repeat(20) });
  e.cb('ack', task);
  sql(e, "UPDATE briefings SET status = 'briefing', created_at = ? WHERE task_id = ?", new Date(clockNow(e)).toISOString(), task);
  for (let i = 0; i < 2; i++) e.cb('tick');
  const closed = () => rows<{ closed_at: string | null }>(e, 'SELECT closed_at FROM tasks WHERE id = ?', task)[0]!.closed_at;
  assert.equal(closed(), null, 'it waits');
  advance(e, 31 * 60_000);
  await e.tickUntil('the close', () => closed() !== null);
});

test('the advisor beside the PR text', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e, { here: true });
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  // An advisor whose session waits for memory, so none starts: its briefing stays on its way.
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', '0');
  e.cb('pref', 'set', 'resources.min-available', '900000GiB');
  const s = seededConverged(e, { task });
  const states: Partial<Record<State, () => void>> = { converged: savedHome(t, e) };
  const w: World = { e, gh, s, task, qn: 0 };
  let ready = '';
  try {
    w.qn = s.askPrBody(BODY).id;
    seat(e);
    states.asked = savedHome(t, e);
    advance(e, 15 * 60_000);
    e.cb('tick');
    states.late = savedHome(t, e);
    e.cb('answer', `Q${w.qn}`, '--approve');
    await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE number = 7').length === 1);
    states.approved = savedHome(t, e);
  } catch (err) {
    ready = (err as Error).message;
  }
  for (const x of tests) {
    await t.test(x.name, async () => {
      assert.ok(states[x.state], `the state "${x.state}" is not reached: ${ready}`);
      states[x.state]!();
      await x.fn(w);
    });
  }
});
