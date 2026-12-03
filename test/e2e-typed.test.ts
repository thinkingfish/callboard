// A session the developer typed into is held: Callboard does not paste a
// pending handoff into the middle of that conversation until `release`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atPrompt, AUTHOR_STD, REVIEWER_STD, attachOf, basicInitiative, openGate, rows, setup, sleep, typeInto, waitForScreen } from './helpers.ts';


interface H { id: number; kind: string; status: string; hold_reason: string | null }
interface Ev { event: string; payload: string }

test('a typed prompt holds a pending handoff until the developer releases the session', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: AUTHOR_STD,
    // The reviewer is still busy with its briefing when the first review is due: it waits at a gate the test opens.
    reviewer: [{ match: 'You are the reviewer', do: [{ gate: 'briefing' }] }, ...REVIEWER_STD],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  // Handoff pending: the reviewer is working, so the first review waits.
  await e.tickUntil('the first review held while the reviewer works', () => rows<H>(e, "SELECT * FROM handoffs WHERE kind = 'first-review' AND status = 'pending' AND hold_reason LIKE 'waiting:%working%'").length > 0);
  const ref = rows<{ adapter_ref: string }>(e, "SELECT adapter_ref FROM participants WHERE id = 'demo.1.reviewer'")[0]!.adapter_ref;

  // No pass runs from here until the agent has answered the developer.
  openGate(prof, 'briefing');
  await waitForScreen(e, ref, 'the reviewer at its prompt', atPrompt);
  typeInto(e, ref, 'What did the author change in draft.md?');
  await waitForScreen(e, ref, 'the reviewer to answer the typed prompt', (s) => atPrompt(s) && /❯ What did the author change in draft\.md\?\n● ready/.test(s));

  // The agent is idle with an empty input box, and Callboard would otherwise paste now.
  for (let i = 0; i < 3; i++) {
    e.cb('tick');
    sleep(300);
  }
  const prompts = () => rows<Ev>(e, "SELECT event, payload FROM hook_events WHERE participant_id = 'demo.1.reviewer' AND event = 'UserPromptSubmit' ORDER BY at, spool_name")
    .map((r) => (JSON.parse(r.payload) as { nonces: string[] }).nonces);
  assert.deepEqual(prompts().slice(1), [[]], `nothing was pasted after the typed prompt: ${JSON.stringify(prompts())}`);
  const h = rows<H>(e, "SELECT * FROM handoffs WHERE kind = 'first-review'")[0]!;
  assert.equal(h.status, 'pending', 'the handoff stays pending: neither cancelled nor sent');
  assert.match(h.hold_reason ?? '', /typed into at \d{4}-\d\d-\d\dT[\d:.]+Z.*callboard release demo\.1\.reviewer/);
  // Only event metadata is kept, never the prompt text.
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE payload LIKE '%draft.md%'").length, 0);

  const att = e.cb('attention');
  assert.match(att, /\[typed\] Initiative demo · demo\.1/);
  assert.match(att, /\n {3}fake-reviewer was typed into at /);
  assert.ok(att.includes(attachOf(e, ref)), att);
  assert.match(att, /callboard release demo\.1\.reviewer/);
  assert.doesNotMatch(att, /\[handoff-blocked\]/, 'the typed item already says why the handoff waits');
  assert.match(e.cb('status'), /reviewer\s+fake-reviewer[^\n]*typed into at [^\n]*UserPromptSubmit[^\n]*callboard release demo\.1\.reviewer/);

  // Release: the next pass delivers, and the exchange carries on.
  assert.match(e.cb('release', 'demo.1.reviewer'), /released/);
  await e.tickUntil('the released handoff sent and received', () => rows<H>(e, 'SELECT * FROM handoffs WHERE id = ? AND status = ?', h.id, 'sent').length > 0 && prompts().length > 2);
  assert.deepEqual(prompts().slice(1), [[], [`[callboard handoff H${h.id}]`]]);
  assert.doesNotMatch(e.cb('attention'), /\[typed\]/);
  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
});
