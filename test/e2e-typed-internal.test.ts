// Claude Code raises UserPromptSubmit for prompts it submits by itself, such
// as the <task-notification> fed to the model when a background command
// finishes. Nobody typed those, so they must not hold delivery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTHOR_STD, REVIEWER_STD, agentDid, basicInitiative, openGate, rows, setup, sleep, type Cleanup, type Env } from './helpers.ts';


interface H { id: number; status: string; hold_reason: string | null }

// Shape captured from a Claude Code 2.1.332 transcript (paths shortened).
const TASK_NOTE = [
  '<task-notification>',
  '<task-id>beuebqk6x</task-id>',
  '<tool-use-id>toolu_019A</tool-use-id>',
  '<output-file>/tmp/x/tasks/beuebqk6x.output</output-file>',
  '<status>completed</status>',
  '<summary>Background command "npm run check" completed (exit code 0)</summary>',
  '</task-notification>',
].join('\n');

/**
 * A delivery-on pair whose reviewer, still busy with its briefing when the
 * first review is due, has its harness submit `prompt` mid-turn.
 */
async function harnessSubmits(t: Cleanup, prompt: string): Promise<{ e: Env; handoff: () => H; prompts: () => { nonces: string[]; internal: boolean }[] }> {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: AUTHOR_STD,
    reviewer: [{ match: 'You are the reviewer', do: [{ gate: 'briefing' }, { notify: prompt }, { gate: 'notified' }] }, ...REVIEWER_STD],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  const handoff = () => rows<H>(e, "SELECT * FROM handoffs WHERE kind = 'first-review'")[0]!;
  const prompts = () => rows<{ payload: string }>(e, "SELECT payload FROM hook_events WHERE participant_id = 'demo.1.reviewer' AND event = 'UserPromptSubmit' ORDER BY at, spool_name")
    .map((r) => {
      const { nonces, internal } = JSON.parse(r.payload) as { nonces: string[]; internal: boolean };
      return { nonces, internal };
    });

  // The handoff is pending while the reviewer works on its briefing.
  await e.tickUntil('the first review held while the reviewer works', () => rows<H>(e, "SELECT * FROM handoffs WHERE kind = 'first-review' AND status = 'pending' AND hold_reason LIKE 'waiting:%working%'").length > 0);
  // The harness's own prompt arrives while that handoff is still pending.
  openGate(prof, 'briefing');
  await e.tickUntil('the harness prompt recorded', () => agentDid(prof, 'prompt', { role: 'reviewer', detail: 'harness' }) && prompts().length >= 2);
  assert.equal(handoff().status, 'pending', 'the harness prompt came while the handoff was pending');
  openGate(prof, 'notified');
  return { e, handoff, prompts };
}

test('a prompt the harness submits by itself does not hold delivery', async (t) => {
  const { e, handoff, prompts } = await harnessSubmits(t, TASK_NOTE);
  assert.deepEqual(prompts()[1], { nonces: [], internal: true });
  await e.tickUntil('the first review sent', () => handoff().status === 'sent');
  const held = rows<{ typed_at: string | null }>(e, "SELECT typed_at FROM participants WHERE id = 'demo.1.reviewer'")[0]!;
  assert.equal(held.typed_at, null, 'no typed-prompt hold');
  assert.doesNotMatch(e.cb('attention'), /\[typed\]/);
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE payload LIKE '%npm run check%'").length, 0, 'the prompt text is not stored');
  // The exchange carries on to convergence.
  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
});

test('typed text alongside a harness notification still holds', async (t) => {
  const { e, handoff, prompts } = await harnessSubmits(t, `${TASK_NOTE}\nAlso, what changed in draft.md?`);
  assert.deepEqual(prompts()[1], { nonces: [], internal: false });
  await e.tickUntil('the typed-prompt hold', () => /typed into/.test(handoff().hold_reason ?? ''));
  // The reviewer is idle now, and Callboard would otherwise paste.
  for (let i = 0; i < 3; i++) {
    e.cb('tick');
    sleep(300);
  }
  assert.equal(handoff().status, 'pending', 'held, not sent');
  assert.equal(prompts().length, 2, 'nothing was pasted after the prompt');
  assert.match(e.cb('attention'), /\[typed\] Initiative demo · demo\.1/);
});
