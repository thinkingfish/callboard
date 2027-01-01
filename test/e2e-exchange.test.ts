// Demos 2, 3 and 5; walkthroughs 2, 3, 5 and 20 — with the fake harness in tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AUTHOR_STD, REVIEWER_STD, attachPattern, basicInitiative, rows, setup, sleep } from './helpers.ts';


interface H { id: number; kind: string; to_participant: string; prompt: string; status: string; acted_at: string | null }

test('exchange runs to convergence without a relay, forwarding only explicit context', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof, brief: 'Write the draft. ASSUME-PRIVATE-42: retries are per request.' });
  e.cb('plan', task, '--template', 'fakepair', '--reviewer-context', `${e.repo}/spec.md`);
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
  // The exchange's own handoffs; what the author is told after convergence is e2e-followup's.
  const hs = rows<H>(e, "SELECT * FROM handoffs WHERE kind IN ('first-review', 'findings', 're-review', 'catch-up') ORDER BY id");
  assert.deepEqual(hs.map((h) => h.kind), ['first-review', 'findings', 're-review']);
  assert.ok(hs.every((h) => h.status === 'sent' && h.acted_at), `every handoff acted on: ${JSON.stringify(hs.map((h) => ({ id: h.id, kind: h.kind, status: h.status, acted_at: h.acted_at })))}`);

  // Demo 2 / walkthrough 20: the reviewer sees the draft and the explicit input, not the author's private assumption.
  assert.match(hs[0]!.prompt, /spec\.md at [0-9a-f]{12}/);
  for (const h of hs) assert.doesNotMatch(h.prompt, /ASSUME-PRIVATE-42/);
  // The revision returns to the same reviewer session, pointed at its prior finding.
  assert.equal(hs[2]!.to_participant, hs[0]!.to_participant);
  assert.match(hs[2]!.prompt, /Your earlier findings are in round 1/);
  const launches = rows<{ n: number }>(e, "SELECT COUNT(*) AS n FROM launches WHERE participant_id = ?", `${task}.reviewer`);
  assert.equal(launches[0]!.n, 1, 'one reviewer session throughout');

  // Demo 5: converged; only the author's next step (the PR body) is sent, once, and the initiative stays visible.
  for (let i = 0; i < 3; i++) {
    e.cb('tick');
    sleep(300);
  }
  assert.deepEqual(rows<{ kind: string }>(e, 'SELECT kind FROM handoffs WHERE id > ? ORDER BY id', hs[2]!.id).map((h) => h.kind), ['pr-body']);
  const status = e.cb('status');
  assert.match(status, /demo\.1 {2}Task of demo {2}\(repo, branch feat\/demo, template fakepair, bridge v4\)/);
  assert.match(status, /review converged at round 3/);
  assert.match(status, /Goal of demo/);
  // The finished task is news until acknowledged.
  assert.match(e.cb('attention'), /\[converged\].*demo\.1[\s\S]*converged at round 3/);
  e.cb('ack', task);
  assert.match(e.cb('attention'), /Nothing needs your attention/);
  // The exact prompt text is inspectable.
  assert.match(e.cb('handoff', 'show', `H${hs[1]!.id}`), /git review-note --as fake-author --role author --branch feat\/demo --replies-to 1/);
});

test('a question pauses only its task; the answer resumes the pending exchange', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'task demo\\.2', do: [{ commit: { file: 'other.md', text: 'x\n', message: 'other' } }, { submit: { inputs: [] } }] },
      ...AUTHOR_STD,
    ],
    reviewer: [
      { match: 'Review request for task demo\\.1', do: [{ ask: 'Should the retry budget apply per request or per operation?' }] },
      { match: 'answered your question', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'findings', body: 'Findings\n1. budget must be per operation' } }] },
      { match: 'Review request for task demo\\.2', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] },
      { match: 'answered in round|submitted a revision of', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Resolved.' } }] },
    ],
  });
  const t1 = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/other', '--title', 'Independent task');
  e.cb('plan', t1, '--template', 'fakepair');
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', t1);
  e.cb('start', 'demo.2');

  await e.tickUntil('the reviewer\'s question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length > 0);
  const att = e.cb('attention');
  assert.match(att, /\[decision\].*demo\.1/);
  assert.match(att, /Should the retry budget apply per request or per operation\?/);
  assert.match(att, /callboard answer Q1/);
  assert.match(att, new RegExp(attachPattern(e, 'cb[0-9a-f]{4}-demo-1-reviewer-L\\d+')));

  // The independent task converges while the question is open.
  await e.tickUntil('demo.2 to converge', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = 'demo.2' AND next = 'converged'").length > 0);
  assert.equal(rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length, 1);
  assert.match(e.cb('status'), /waiting on the developer: Q1/);

  e.cb('answer', 'Q1', 'Per operation.');
  await e.tickUntil('demo.1 to converge', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = 'demo.1' AND next = 'converged'").length > 0);
  const answer = rows<H>(e, "SELECT * FROM handoffs WHERE kind = 'answer'");
  assert.equal(answer.length, 1);
  assert.match(answer[0]!.prompt, /Answer: Per operation\./);
});
