// Whether a handoff arrived is decided by events, in whatever order they
// come, never by how long ago it was typed (callboard.31). The reviewer's
// hooks are held (<role>.hooks-held) and its transcript keeps no prompts, so
// the test decides when its prompt hook arrives: after its reply, or long
// after every timeout. Its reply waits at a gate the test opens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, advance, basicInitiative, openGate, rows, setup, type Env } from './helpers.ts';

interface H { id: number; status: string; received_at: string | null; receipt: string | null; acted_at: string | null }

const CONVERGE = [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }];
/** Longer than the receipt timeout and the launch timeout (60 s each by default). */
const LATE_MS = 10 * 60_000;

const h1 = (e: Env) => rows<H>(e, 'SELECT * FROM handoffs WHERE id = 1')[0]!;
const reviewerIdle = (e: Env) => rows(e, "SELECT 1 FROM participants WHERE role = 'reviewer' AND status = 'running' AND state = 'idle'").length > 0;

/**
 * A pair task whose author has submitted and whose reviewer sits idle after
 * its briefing, with the reviewer's hooks held from then on and delivery on.
 */
async function heldReviewer(t: Parameters<typeof setup>[0], reviewer: unknown[]): Promise<{ e: Env; prof: string }> {
  const e = setup(t);
  const prof = e.profile('acme', { author: [AUTHOR_STD[0]], reviewer });
  writeFileSync(join(prof, 'reviewer.drop'), 'transcript');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('the submission, with the reviewer idle after its briefing', () => rows(e, 'SELECT 1 FROM submissions').length > 0 && reviewerIdle(e));
  writeFileSync(join(prof, 'reviewer.hooks-held'), '');
  return { e, prof };
}

test('a reply that comes before the prompt hook is the receipt; the hook, late past every timeout, changes nothing', async (t) => {
  const { e, prof } = await heldReviewer(t, [{ match: 'Review request', do: CONVERGE }]);
  e.cb('delivery', 'on', 'demo');
  await e.tickUntil('H1 received', () => h1(e).received_at !== null);
  const got = h1(e);
  assert.equal(got.status, 'sent');
  assert.match(got.receipt!, /^acted on: fake-reviewer signed round 1$/);
  assert.ok(got.acted_at, 'acted on');
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE event = 'UserPromptSubmit' AND participant_id = 'demo.1.reviewer' AND payload LIKE '%handoff H1%'").length, 0, 'its prompt hook has not arrived');

  advance(e, LATE_MS);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /handoff-(unconfirmed|uncertain)/);

  rmSync(join(prof, 'reviewer.hooks-held'));
  await e.tickUntil('the late prompt hook taken in', () => rows(e, "SELECT 1 FROM hook_events WHERE event = 'UserPromptSubmit' AND participant_id = 'demo.1.reviewer' AND payload LIKE '%handoff H1%'").length > 0 && reviewerIdle(e));
  assert.deepEqual(h1(e), got, 'the late hook changes nothing');
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-uncertain'").length, 0);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-received' AND detail LIKE 'H1 %'").length, 1);
});

test('a prompt hook late past every timeout still confirms the handoff, and clears what attention said', async (t) => {
  const { e, prof } = await heldReviewer(t, [{ match: 'Review request', do: [{ gate: 'reply' }, ...CONVERGE] }]);
  e.cb('delivery', 'on', 'demo');
  // The reviewer is busy with the prompt, which its screen still shows: before
  // callboard.31, that alone made the handoff uncertain 1.2 s after it was typed.
  await e.tickUntil('H1 typed in', () => h1(e).status !== 'pending');
  e.cb('tick');
  assert.equal(h1(e).status, 'sent');
  assert.equal(h1(e).received_at, null);
  assert.doesNotMatch(e.cb('attention'), /handoff-(unconfirmed|uncertain)/, 'nothing to say before the receipt timeout');

  // Past the timeout, the developer is told, and nothing else changes.
  advance(e, 61_000);
  e.cb('tick');
  let att = e.cb('attention');
  assert.match(att, /\[handoff-unconfirmed\] Initiative demo · demo\.1/);
  assert.match(att, /Callboard typed H1 \(first-review\) into fake-reviewer's session .*, and after 60s nothing shows it arrived/);
  assert.match(att, /callboard handoff resolve H1 --delivered\n {5}if it was lost, callboard handoff resolve H1 --resend/);
  assert.match(e.cb('status'), /H1 \(first-review\) was typed in .* ago, with no sign yet that it arrived; see callboard attention/);
  assert.equal(h1(e).status, 'sent');

  // The hook arrives later than any timeout: it is the receipt all the same.
  advance(e, LATE_MS);
  e.cb('tick');
  rmSync(join(prof, 'reviewer.hooks-held'));
  await e.tickUntil('H1 received from the late hook', () => h1(e).received_at !== null);
  assert.match(h1(e).receipt!, /^received: the harness reported a prompt carrying \[callboard handoff H1\]$/);
  att = e.cb('attention');
  assert.doesNotMatch(att, /handoff-(unconfirmed|uncertain)/, 'the evidence cleared it');
  assert.match(e.cbRaw({}, 'handoff', 'resolve', 'H1', '--delivered').out, /H1 was received \(received: the harness reported/);

  // The reply comes last; the handoff was sent once.
  openGate(prof, 'reply');
  await e.tickUntil('H1 acted on', () => h1(e).acted_at !== null);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-sent' AND detail LIKE 'H1 %'").length, 1);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-uncertain'").length, 0);
});

test('an uncertain send after an interruption is delivered after all once its hook arrives', async (t) => {
  const { e, prof } = await heldReviewer(t, [{ match: 'Review request', do: [{ gate: 'reply' }, ...CONVERGE] }]);
  e.cb('delivery', 'on', 'demo');
  let crashed = false;
  for (let i = 0; i < 20 && !crashed; i++) crashed = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-send' }, 'tick').status === 70;
  assert.ok(crashed, 'interruption fired');
  e.cb('tick');
  assert.equal(h1(e).status, 'uncertain', 'no evidence yet');
  assert.match(e.cb('attention'), /\[handoff-uncertain\].*demo\.1/);

  rmSync(join(prof, 'reviewer.hooks-held'));
  await e.tickUntil('H1 delivered after all', () => h1(e).status === 'sent');
  assert.match(h1(e).receipt!, /^received: the harness reported a prompt carrying \[callboard handoff H1\]$/);
  assert.doesNotMatch(e.cb('attention'), /handoff-uncertain/);
  assert.match(e.cb('log', 'demo.1'), /H1 was delivered after all \(received: .*\); it no longer needs you/);

  openGate(prof, 'reply');
  await e.tickUntil('H1 acted on', () => h1(e).acted_at !== null);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-sent' AND detail LIKE 'H1 %'").length, 0, 'never resent');
});
