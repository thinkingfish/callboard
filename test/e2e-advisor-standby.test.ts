// Standby advisors: advisor.standby sessions of a client's pool kept started
// and idle, their notes loaded and no case, so that a briefing takes one at
// once and another starts in its place; within advisor.max-sessions, per
// client, and the first sessions to go when memory runs short. Fake harness
// throughout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MEMORY_MAKER, advance, agentDid, basicInitiative, openGate, rows, setup, typeInto, type Env } from './helpers.ts';

const BRIEFING = [
  '## Why it exists', 'The developer asked for {task}. [author]',
  '## The key insight', 'A retry budget per operation. [checked] draft.md:1',
  '## What changed, as behavior', 'A failing operation gives up after three tries. [unverified]',
  '## Judgment calls', 'Three tries, not five. [author]',
  '## Correctness assurance', 'The reviewer converged. [reviewer]',
  '## Risks and what to watch', 'Operations that used to succeed on a fifth try.',
  "## Questions the advisor couldn't settle", 'None.',
  '## What collaborators need to know', 'Lead with the retry budget for {task}.',
].join('\n');

function profile(e: Env, client = 'acme'): string {
  const prof = e.profile(client, {
    author: [{ match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft v1\n', message: 'Draft' } }, { submit: { inputs: [] } }] }],
    reviewer: [{ match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] }],
  });
  // A standby session's first prompt names no task: it only says ready. Its case comes in a later prompt.
  writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify([{
    match: 'You are briefing the developer', do: [
      { write: { file: '{draft}', text: BRIEFING } },
      { cb: ['briefing', 'submit', '--task', '{task}', '--file', '{draft}', '--depth', 'normal', '--no-docs', 'nothing here is new to a reader'] },
      { cb: ['advisor', 'propose', '--task', '{task}', '--kind', 'asks', '--topic', 'retries', '--because', 'the briefing on {task}', 'Asks first how a retry limit was chosen.'] },
    ],
  }]));
  writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
  return prof;
}

/** The client's slots whose session is up, idle at its prompt or not, on standby. */
const standby = (e: Env, client = 'acme') => rows<{ participant: string; launch_id: number }>(e,
  `SELECT s.participant, s.launch_id FROM advisor_sessions s JOIN launches l ON l.id = s.launch_id
   WHERE s.client = ? AND s.item = 'standby' AND l.status = 'confirmed' ORDER BY s.participant`, client);
const briefing = (e: Env, task: string) => rows<{ status: string; advisor: string | null; launch_id: number | null }>(e,
  'SELECT status, advisor, launch_id FROM briefings WHERE task_id = ? ORDER BY id DESC LIMIT 1', task)[0];
const refOf = (e: Env, participant: string) => rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM launches WHERE participant_id = ? ORDER BY id DESC LIMIT 1', participant)[0]!.adapter_ref;
const events = (e: Env, kind: string) => rows<{ participant_id: string }>(e, 'SELECT participant_id FROM events WHERE kind = ? ORDER BY id', kind).map((r) => r.participant_id);
const slotLaunches = (e: Env, participant: string) => rows<{ id: number; status: string }>(e, 'SELECT id, status FROM launches WHERE participant_id = ? ORDER BY id', participant);

/** The first prompt a launch's session submitted, from the fake harness's transcript. */
function firstPrompt(e: Env, prof: string, launchId: number): string {
  const [l] = rows<{ harness_session: string }>(e, 'SELECT harness_session FROM launches WHERE id = ?', launchId);
  const projects = join(prof, 'projects');
  for (const d of readdirSync(projects)) {
    const f = join(projects, d, `${l!.harness_session}.jsonl`);
    if (existsSync(f)) return (JSON.parse(readFileSync(f, 'utf8').split('\n')[0]!) as { prompt: string }).prompt;
  }
  throw new Error(`no transcript for L${launchId}`);
}

test('a standby session takes the next briefing at once, with no session started for it, and another starts in its place', async (t) => {
  const e = setup(t);
  const prof = profile(e);
  const one = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Second task', '--brief', 'Write the second draft.');
  const two = 'demo.2';
  e.cb('pref', 'set', '--client', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--client', 'acme', 'advisor.standby', '1');
  e.cb('delivery', 'on', 'demo');
  // Until the client's advisor is set up, by its first work, nothing waits on standby.
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%'").length, 0);

  e.cb('plan', one, '--template', 'fakepair');
  e.cb('start', one);
  await e.tickUntil('the first briefing written and a session on standby', () => briefing(e, one)?.status === 'written' && standby(e).length === 1);
  const [sb] = standby(e);
  assert.equal(sb!.participant, 'advisor-acme-2.advisor', 'standby in the next slot');
  assert.match(firstPrompt(e, prof, sb!.launch_id), /You are on standby: no work is yours yet\./);
  assert.match(e.cb('advisor', 'status', '--client', 'acme'),
    /up to 3 sessions at once, 1 kept on standby\n {2}pool: 1 serving, 1 on standby, of 3\n[\s\S]*\n {2}fake-advisor-2 \(advisor-acme-2\.advisor\): L\d+ confirmed, [^;]*; on standby: its notes loaded, no case; the next briefing or question takes it; attach: /);
  assert.match(e.cb('agents'), /advisor-acme-2\.advisor {2}fake-advisor-2 \(advisor · standby\)/);
  assert.match(e.cb('agents'), /advisor-acme\.advisor {2}fake-advisor \(advisor · demo\.1\)/);
  // Freeing it would free nothing: it is free already.
  assert.match(e.cb('advisor', 'free', 'advisor-acme-2.advisor'), /fake-advisor-2 is on standby, so it is free already: the next briefing or question takes it at once\./);
  assert.equal(slotLaunches(e, 'advisor-acme-2.advisor').length, 1);

  // The second briefing goes to it, in the launch it started on standby, as a handoff with the case.
  e.cb('plan', two, '--template', 'fakepair');
  e.cb('start', two);
  await e.tickUntil('the second briefing written', () => briefing(e, two)?.status === 'written');
  assert.deepEqual({ ...briefing(e, two)! }, { status: 'written', advisor: 'advisor-acme-2.advisor', launch_id: sb!.launch_id });
  const cases = rows<{ to_participant: string; status: string; prompt: string }>(e, "SELECT to_participant, status, prompt FROM handoffs WHERE kind = 'advisor-case'");
  assert.deepEqual(cases.map((h) => `${h.to_participant}:${h.status}`), ['advisor-acme-2.advisor:sent']);
  assert.match(cases[0]!.prompt, /^\[callboard handoff H\d+\]\nWork for you, from standby\. You are briefing the developer on Callboard task demo\.2 \("Second task"\)/);
  assert.match(cases[0]!.prompt, new RegExp(`Write the briefing to ${join(e.home, 'advisors', 'acme', 'cases', two, 'briefing.md').replace(/[.]/g, '\\.')}, outside the checkout`));
  assert.equal(slotLaunches(e, 'advisor-acme-2.advisor').length, 1, 'no session started for the briefing');

  // Another takes its place on standby, in the slot that had none.
  await e.tickUntil('standby refilled', () => standby(e).some((s) => s.participant === 'advisor-acme-3.advisor'));
  assert.equal(standby(e).length, 1);
  assert.match(e.cb('advisor', 'status', '--client', 'acme'), /pool: 2 serving, 1 on standby, of 3\n/);
});

test('standby is kept per client within its pool, and is the first to go when memory runs short', async (t) => {
  const e = setup(t);
  const prof = profile(e);
  basicInitiative(e, { profileDir: prof });
  e.cb('client', 'set', 'beta', '--fake', prof);
  for (const client of ['acme', 'beta']) e.cb('pref', 'set', '--client', client, 'advisor.harness', 'fake');
  // beta's pool holds one session, so its standby is one, not the default two.
  e.cb('pref', 'set', '--client', 'beta', 'advisor.max-sessions', '1');
  assert.match(e.cb('advisor', 'restart', '--client', 'acme'), /advisor-acme\.advisor: started .*\(on standby, with its notes only; no briefing is in progress\)/);
  assert.match(e.cb('advisor', 'restart', '--client', 'beta'), /advisor-beta\.advisor: started /);
  await e.tickUntil('standby filled', () => standby(e, 'acme').length === 2 && standby(e, 'beta').length === 1);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.deepEqual(standby(e, 'acme').map((s) => s.participant), ['advisor-acme-2.advisor', 'advisor-acme.advisor']);
  assert.deepEqual(standby(e, 'beta').map((s) => s.participant), ['advisor-beta.advisor']);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%'").length, 3, 'no more than each pool wants');

  // Memory runs short: one standby session goes each pass, the oldest first, and none starts again.
  e.memory({ available: 0.2, total: 96 });
  e.cb('tick');
  const shed = () => rows<{ participant_id: string }>(e, "SELECT participant_id FROM events WHERE kind = 'advisor-standby-shed' ORDER BY id").map((r) => r.participant_id);
  assert.deepEqual(shed(), ['advisor-acme.advisor']);
  e.cb('tick');
  e.cb('tick');
  assert.equal(shed().length, 3);
  await e.tickUntil('every standby session ended', () => rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%' AND status IN ('requested', 'started', 'confirmed')").length === 0);
  assert.match(e.cb('advisor', 'status', '--client', 'acme'), /pool: 0 serving, 0 on standby, of 3; standby refills when it may \(now: memory is below resources\.min-available\)/);

  // Memory back, standby waits a while before it starts again, so it does not swing with the machine.
  e.memory({ available: 64, total: 96 });
  e.cb('tick');
  assert.match(e.cb('advisor', 'status', '--client', 'acme'), /standby refills when it may \(now: standby was ended to free memory /);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id LIKE 'advisor-%'").length, 3);
  advance(e, 11 * 60_000);
  await e.tickUntil('standby filled again', () => standby(e, 'acme').length === 2 && standby(e, 'beta').length === 1);
});

test('standby: an exited session is replaced; one the developer typed into is neither retired nor shed until released; lowering advisor.standby retires the rest', async (t) => {
  const e = setup(t);
  const prof = profile(e);
  basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--client', 'acme', 'advisor.harness', 'fake');
  e.cb('advisor', 'restart', '--client', 'acme');
  await e.tickUntil('standby filled', () => standby(e).length === 2);

  // A standby session that exits holds no place on standby: its slot gets a fresh one, and the old launch is ended.
  e.tmux('kill-session', '-t', `=${refOf(e, 'advisor-acme.advisor')}`);
  await e.tickUntil('the exited standby session replaced', () => slotLaunches(e, 'advisor-acme.advisor').length === 2 && standby(e).length === 2);
  assert.equal(slotLaunches(e, 'advisor-acme.advisor')[0]!.status, 'ended');

  // The developer types into one: it is theirs until they release it.
  const held = 'advisor-acme-2.advisor';
  typeInto(e, refOf(e, held), 'what do you know about retries?');
  await e.tickUntil('the typed hold', () => rows(e, 'SELECT 1 FROM participants WHERE id = ? AND typed_at IS NOT NULL', held).length > 0);
  // Lowered to none: the other ends at once; the one typed into stays.
  e.cb('pref', 'set', '--client', 'acme', 'advisor.standby', '0');
  e.cb('tick');
  assert.deepEqual(events(e, 'advisor-standby-retired'), ['advisor-acme.advisor']);
  assert.equal(slotLaunches(e, held).at(-1)!.status, 'confirmed');
  // Memory runs short: the one typed into is not shed either.
  e.memory({ available: 0.2, total: 96 });
  e.cb('tick');
  e.cb('tick');
  assert.deepEqual(events(e, 'advisor-standby-shed'), []);
  assert.equal(slotLaunches(e, held).at(-1)!.status, 'confirmed');
  // Released, it is standby again, and the first to go.
  e.cb('release', held);
  e.cb('tick');
  assert.deepEqual(events(e, 'advisor-standby-shed'), [held]);
  assert.equal(slotLaunches(e, held).at(-1)!.status, 'ended');
});

test('a memory-maker that exits with proposals waiting is replaced, and the next one settles them, each once', async (t) => {
  const e = setup(t);
  const prof = profile(e);
  // The memory-maker holds its batch until the test lets it settle.
  writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify([{ match: 'Proposals for the memory', repeat: true, do: [{ gate: 'settle' }, { settle: {} }] }]));
  basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--client', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--client', 'acme', 'advisor.standby', '1');
  e.cb('advisor', 'restart', '--client', 'acme');
  await e.tickUntil('standby filled', () => standby(e).length === 1);
  const adv = { CALLBOARD_PARTICIPANT: 'advisor-acme.advisor', CALLBOARD_TASK: 'advisor-acme', CALLBOARD_LAUNCH: String(slotLaunches(e, 'advisor-acme.advisor')[0]!.id) };
  assert.match(e.cbRaw(adv, 'advisor', 'propose', '--kind', 'project', '--topic', 'lanes', '--because', 'the developer asked about lanes', 'Each client is a lane of its own.').out, /proposed: a new note/);

  const mm = 'advisor-acme-memory.advisor';
  await e.tickUntil('the memory-maker holding its batch', () => agentDid(prof, 'waiting', { role: 'memory-maker', detail: 'settle' }) === 1);
  e.tmux('kill-session', '-t', `=${refOf(e, mm)}`);
  await e.tickUntil('a fresh memory-maker started', () => slotLaunches(e, mm).length === 2);
  assert.equal(slotLaunches(e, mm)[0]!.status, 'ended');
  openGate(prof, 'settle');
  await e.tickUntil('the proposal settled', () => rows(e, "SELECT 1 FROM advisor_proposals WHERE status = 'applied'").length === 1);
  assert.equal(rows(e, 'SELECT 1 FROM advisor_memory_log').length, 1);
  assert.match(e.cb('advisor', 'memory', '--client', 'acme'), /- N1 \[lanes\] Each client is a lane of its own\./);
});
