// Demo 4 (send interrupted before acknowledgment), walkthrough 17 restart
// case, and the guards that need live sessions: signature mismatch and
// missing verdict. The guards that need none are in test/cli-restart.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, basicInitiative, rows, setup } from './helpers.ts';

interface H { id: number; status: string; kind: string; hold_reason: string | null }

function transcriptCount(profile: string, needle: string): number {
  let n = 0;
  for (const d of readdirSync(join(profile, 'projects'))) {
    for (const f of readdirSync(join(profile, 'projects', d))) {
      n += readFileSync(join(profile, 'projects', d, f), 'utf8').split(needle).length - 1;
    }
  }
  return n;
}

test('interrupted after a prompt is sent: restart finds the evidence and never resends', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('the submission, with both sessions running', () => rows(e, 'SELECT 1 FROM submissions').length > 0 && rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 2);
  e.cb('delivery', 'on', 'demo');
  // Tick until the crash fires right after the adapter accepts the first prompt.
  let crashed = false;
  for (let i = 0; i < 20 && !crashed; i++) {
    const r = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-send' }, 'tick');
    crashed = r.status === 70;
  }
  assert.ok(crashed, 'interruption fired');
  assert.equal(rows<H>(e, 'SELECT * FROM handoffs')[0]!.status, 'sending');
  e.cb('tick');
  const h = rows<H>(e, 'SELECT * FROM handoffs')[0]!;
  assert.equal(h.status, 'sent');
  assert.match(e.cb('log', task), /H1 delivery confirmed after interruption \((received|read|acted on)/);
  // The reviewer acts on H1 (round 1), and passes after it send nothing again.
  await e.tickUntil("the reviewer's round on H1", () => rows(e, 'SELECT 1 FROM rounds').length > 0);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.equal(transcriptCount(prof, '[callboard handoff H1]'), 1, 'prompt delivered exactly once');
  // One history entry for the handoff's delivery.
  assert.equal(rows(e, "SELECT 1 FROM events WHERE detail LIKE 'H1 %' AND kind IN ('handoff-sent', 'handoff-reconciled')").length, 1);
});

test('no evidence after an interrupted send: shown as uncertain, not resent', async (t) => {
  const e = setup(t);
  // The reviewer stays busy with the review: the test never opens its gate.
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: [{ match: 'Review request', do: [{ gate: 'never' }] }] });
  // The reviewer stand-in reports nothing and keeps no transcript of prompts.
  writeFileSync(join(prof, 'reviewer.drop'), 'UserPromptSubmit,transcript');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('the submission, with both sessions running', () => rows(e, 'SELECT 1 FROM submissions').length > 0 && rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 2);
  e.cb('delivery', 'on', 'demo');
  let crashed = false;
  for (let i = 0; i < 20 && !crashed; i++) crashed = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-send' }, 'tick').status === 70;
  assert.ok(crashed);
  e.cb('tick');
  e.cb('tick');
  const h = rows<H>(e, 'SELECT * FROM handoffs')[0]!;
  assert.equal(h.status, 'uncertain');
  const att = e.cb('attention');
  assert.match(att, /\[handoff-uncertain\].*demo\.1/);
  assert.match(att, /callboard handoff resolve H1 --delivered or --resend/);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-sent'").length, 0, 'not resent');
  e.cb('handoff', 'resolve', 'H1', '--delivered');
  assert.equal(rows<H>(e, 'SELECT * FROM handoffs')[0]!.status, 'sent');
  assert.doesNotMatch(e.cb('attention'), /handoff-uncertain/);
});

test('signature mismatch and missing verdict are held for the developer', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [{ match: 'You are the author', do: [{ commit: { file: 'd.md', text: '1\n', message: 'd' } }, { submit: { inputs: [] } }] }], reviewer: [] });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('a handoff sent', () => rows(e, "SELECT 1 FROM handoffs WHERE status = 'sent'").length > 0);
  // A round signed under the wrong name.
  e.git('review-note', '--as', 'fake-author', '--role', 'reviewer', '--branch', 'feat/demo', '--verdict', 'findings', '-m', 'impostor');
  e.cb('tick');
  let att = e.cb('attention');
  assert.match(att, /\[hold-signature-mismatch\][\s\S]*round 1 is signed by fake-author as reviewer, but the assigned reviewer is fake-reviewer \(fake-author is assigned as author\)/);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'findings'").length, 0, 'not acted on');
  // The right reviewer, but no verdict.
  e.git('review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--branch', 'feat/demo', '-m', 'Findings\n1. x');
  e.cb('tick');
  att = e.cb('attention');
  assert.match(att, /\[hold-no-verdict\][\s\S]*reviewer round 2 has no verdict field/);
  assert.match(att, /callboard verdict demo\.1 2 converged\|findings/);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'findings'").length, 0);
  e.cb('verdict', task, '2', 'findings');
  e.cb('tick');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'findings'").length, 1, 'proceeds once the developer supplies the verdict');
});
