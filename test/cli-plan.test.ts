// A task that goes plan first, with no session: when the reviewer converges on
// a revision submitted with --plan, the author is sent on to implement it.
// The PR body, the [converged] item, and the briefing wait for the
// implementation to converge.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rows, seededPair, setup, type Env, type Seeded } from './helpers.ts';

interface H { kind: string; commit_sha: string; prompt: string }
const handoffs = (e: Env, role: string) => rows<H>(e, 'SELECT kind, commit_sha, prompt FROM handoffs WHERE to_participant = ? ORDER BY id', `demo.1.${role}`);
/** What Callboard did about a convergence: the author's prompts, the [converged] item, and the briefings. */
const outcome = (e: Env) => ({
  author: handoffs(e, 'author').map((h) => h.kind), converged: e.cb('attention').includes('[converged]'), briefings: rows(e, 'SELECT 1 FROM briefings').length,
});

function submitPlan(e: Env): { s: Seeded; plan: string } {
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n', 'Plan the change');
  return { s, plan: s.submit({ plan: true, inputs: ['plan.md'] }) };
}

test('a reviewer converging on a plan sends the author on to implement it; the PR body, [converged], and the briefing wait for the implementation', (t) => {
  const e = setup(t);
  const { s } = submitPlan(e);
  s.review('converged');
  assert.deepEqual(outcome(e), { author: ['implement'], converged: false, briefings: 0 });
  assert.match(handoffs(e, 'reviewer')[0]!.prompt, /This revision is a plan/);
  assert.match(handoffs(e, 'author')[0]!.prompt, /converged on your plan[\s\S]*Next: implement it[\s\S]*callboard submit --task demo\.1 --revision HEAD/);
  assert.match(e.cb('status', 'demo.1'), /plan converged at round 1/);
  assert.match(e.cb('log', 'demo.1'), /S1: [^\n]*, as a plan/);

  const built = s.commit('draft.md', 'draft v1\n', 'Implement the plan');
  s.submit({ note: 'It failed before: draft.md missing', inputs: ['draft.md'] });
  s.review('converged');
  const first = handoffs(e, 'reviewer').at(-1)!;
  assert.equal(first.kind, 'first-review');
  assert.equal(first.commit_sha, built);
  assert.match(first.prompt, /The author's note: It failed before: draft\.md missing/);
  assert.doesNotMatch(first.prompt, /This revision is a plan/);
  assert.deepEqual(outcome(e), { author: ['implement', 'pr-body'], converged: true, briefings: 1 });
});

test('an implementation submitted before the plan\'s verdict is read: the catch-up carries its note and inputs, and it converges as a change', (t) => {
  const e = setup(t);
  const { s, plan } = submitPlan(e);
  e.cb('tick');
  const built = s.commit('draft.md', 'draft v1\n', 'Implement the plan');
  s.submit({ note: 'It failed before: draft.md missing', inputs: ['draft.md'] });
  // Signed on the plan while the branch is already at the implementation, before the next pass.
  e.git('review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--verdict', 'converged', '--branch', s.branch, '--commit', plan, '-m', 'Nothing actionable.');
  e.cb('tick');
  const catchUp = handoffs(e, 'reviewer').at(-1)!;
  assert.equal(catchUp.kind, 'catch-up');
  assert.equal(catchUp.commit_sha, built);
  assert.match(catchUp.prompt, new RegExp(`git checkout --detach ${built}`));
  assert.match(catchUp.prompt, /The author's note: It failed before: draft\.md missing/);
  assert.match(catchUp.prompt, new RegExp(`- draft\\.md at ${built.slice(0, 12)}`));
  assert.doesNotMatch(catchUp.prompt, /This revision is a plan/);
  s.review('converged');
  assert.deepEqual(outcome(e), { author: ['pr-body'], converged: true, briefings: 1 });
});
