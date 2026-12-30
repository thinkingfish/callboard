// What a request for review carries of the author's submissions, with no
// session: the note and the inputs of every submission no review has covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { rows, seededPair, setup, type Env, type Seeded } from './helpers.ts';

interface H { kind: string; status: string; commit_sha: string; prompt: string }
const requests = (e: Env) => rows<H>(e, "SELECT kind, status, commit_sha, prompt FROM handoffs WHERE to_participant = 'demo.1.reviewer' ORDER BY id");
const input = (file: string, commit: string) => `- ${file} at ${commit.slice(0, 12)}`;
/** The reviewer's round on a commit the branch may have moved past. */
const sign = (e: Env, s: Seeded, commit: string, verdict: string) =>
  e.git('review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--verdict', verdict, '--branch', s.branch, '--commit', commit, '-m', verdict === 'converged' ? 'Nothing actionable.' : 'Findings\n1. plan.md:1 wrong');

/** One revision submitted and answered with findings, then a second made and not yet submitted. */
function secondRevision(e: Env): { s: Seeded; fixed: string } {
  const s = seededPair(e);
  s.commit('draft.md', 'draft v1\n');
  s.submit({ note: 'The first note' });
  s.review('findings');
  return { s, fixed: s.commit('draft.md', 'draft v2\n') };
}

test('a re-review request carries the note and the inputs of the later revision, and not the note already reviewed', (t) => {
  const e = setup(t);
  const { s, fixed } = secondRevision(e);
  s.submit({ note: 'It failed before: line 1', inputs: ['draft.md'] });
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 're-review');
  assert.match(r.prompt, /Author's note: It failed before: line 1\n/);
  assert.ok(r.prompt.includes(input('draft.md', fixed)), r.prompt);
  assert.doesNotMatch(r.prompt, /The first note/);
});

test('a re-review of the author\'s round carries the submission made before that round', (t) => {
  const e = setup(t);
  const { s } = secondRevision(e);
  s.submit({ note: 'It failed before: line 1', inputs: ['draft.md'] });
  s.reply('1. fixed');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 're-review');
  assert.match(r.prompt, /answered in round 2/);
  assert.match(r.prompt, /Author's note: It failed before: line 1\n/);
});

test('a submission of the author round\'s own commit adds its note and inputs to the request not sent yet', (t) => {
  const e = setup(t);
  const { s, fixed } = secondRevision(e);
  s.reply('1. fixed');
  const before = requests(e);
  assert.equal(before.at(-1)!.status, 'pending');
  s.submit({ note: 'It failed before: line 1', inputs: ['draft.md'] });
  e.cb('tick');
  const after = requests(e);
  assert.equal(after.length, before.length, 'no second request');
  assert.match(after.at(-1)!.prompt, /Author's note: It failed before: line 1\n/);
  assert.ok(after.at(-1)!.prompt.includes(input('draft.md', fixed)));
});

test('a first review request carries the earlier submissions it covers too', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  const one = s.commit('one.md', 'one\n');
  s.submit({ note: 'The first note', inputs: ['one.md'] });
  s.commit('two.md', 'two\n');
  s.submit({ note: 'The second note', inputs: ['two.md'] });
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 'first-review');
  assert.match(r.prompt, /Author's note: The second note\n/);
  assert.match(r.prompt, /Author's note: The first note\n/);
  assert.ok(r.prompt.includes(input('one.md', one)));
  assert.doesNotMatch(r.prompt, /They are the only context from the author/);
});

/** A plan with findings, whose implementation was submitted before they were signed, and the author's reply. */
function implementedDuringPlanReview(e: Env): { s: Seeded; built: string } {
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n');
  const plan = s.submit({ plan: true, note: 'The plan\'s note', inputs: ['plan.md'] });
  e.cb('tick');
  const built = s.commit('draft.md', 'draft v1\n', 'Implement the plan');
  s.submit({ note: 'It failed before: draft.md missing', inputs: ['draft.md'] });
  sign(e, s, plan, 'findings');
  e.cb('tick');
  return { s, built };
}

test('an implementation submitted while the plan got findings: the re-review says it is under review, with its note and inputs', (t) => {
  const e = setup(t);
  const { s, built } = implementedDuringPlanReview(e);
  s.reply('1. fixed');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 're-review');
  assert.match(r.prompt, /Author's note: It failed before: draft\.md missing\n/);
  assert.ok(r.prompt.includes(input('draft.md', built)), r.prompt);
  assert.match(r.prompt, /The implementation of the plan is now under review/);
  assert.doesNotMatch(r.prompt, /This revision is a plan|The plan's note/);

  // The next re-review is of the implementation alone: nothing is told twice.
  sign(e, s, built, 'findings');
  s.commit('draft.md', 'draft v2\n');
  e.cb('tick');
  e.git('review-note', '--as', 'fake-author', '--role', 'author', '--branch', s.branch, '--replies-to', '3', '-m', '1. fixed');
  e.cb('tick');
  const next = requests(e).at(-1)!;
  assert.equal(next.kind, 're-review');
  assert.doesNotMatch(next.prompt, /It failed before|The implementation of the plan is now under review/);
});

for (const sent of [false, true]) {
  test(`the implementation submitted at the commit of the author's round, with no note or input, is asked for as one, the round's own request ${sent ? 'sent' : 'pending'}`, (t) => {
    const e = setup(t);
    const s = seededPair(e);
    s.commit('plan.md', 'The plan\n');
    s.submit({ plan: true });
    s.review('findings');
    const built = s.commit('draft.md', 'draft v1\n', 'Implement the plan');
    s.reply('1. fixed');
    assert.match(requests(e).at(-1)!.prompt, /This revision is a plan/);
    if (sent) {
      const db = new DatabaseSync(join(e.home, 'callboard.db'));
      db.exec("UPDATE handoffs SET status = 'sent' WHERE id = (SELECT MAX(id) FROM handoffs WHERE to_participant = 'demo.1.reviewer')");
      db.close();
    }
    s.submit();
    e.cb('tick');
    const all = requests(e);
    const r = all.at(-1)!;
    assert.equal(r.status, 'pending');
    assert.equal(r.commit_sha, built);
    assert.doesNotMatch(r.prompt, /This revision is a plan/);
    assert.match(r.prompt, /The implementation of the plan is now under review/);
    assert.equal(all.at(-2)!.status, sent ? 'sent' : 'cancelled', 'the request for the plan is not delivered as well');
  });
}

test('a rebase named by a submission of the commit already waiting for review is added to the request not sent yet', (t) => {
  const e = setup(t);
  const { s } = secondRevision(e);
  const old = e.git('rev-parse', `${s.branch}~1`).trim();
  s.reply('1. fixed');
  s.submit({ rebaseOf: old });
  e.cb('tick');
  assert.ok(requests(e).at(-1)!.prompt.includes(old));
});

test('the first review of a converged plan\'s implementation says that the implementation is under review', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n');
  s.submit({ plan: true });
  s.review('converged');
  s.commit('draft.md', 'draft v1\n');
  s.submit();
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 'first-review');
  assert.match(r.prompt, /The implementation of the plan is now under review/);
});

test('usage counts the work between a plan\'s convergence and the next submission as implementation, from the rows already stored', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n');
  s.submit({ plan: true });
  s.review('converged');
  s.commit('draft.md', 'draft v1\n');
  s.submit();
  s.review('converged');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const T = (m: number) => new Date(Date.UTC(2026, 10, 30, 10, m)).toISOString();
  db.exec(`UPDATE submissions SET created_at = CASE plan WHEN 1 THEN '${T(10)}' ELSE '${T(30)}' END`);
  db.exec(`UPDATE rounds SET written = CASE n WHEN 1 THEN '${T(20)}' ELSE '${T(40)}' END`);
  db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (901, 'demo.1.author', 'ended', 'gone', ?)").run(T(0));
  for (const m of [5, 15, 25, 35, 45]) {
    db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, 901, '/t.jsonl', 1, ?, 'fake', 1, 0)").run(`k${m}`, T(m));
  }
  db.close();
  const lines = e.cb('usage', 'export', '--csv').trim().split('\n').slice(1).map((l) => l.split(','));
  assert.deepEqual(lines.map((c) => [c[1], c[11]]), [['k5', 'implementation'], ['k15', 'review 1'], ['k25', 'implementation'], ['k35', 'review 2'], ['k45', 'follow-up']]);
});
