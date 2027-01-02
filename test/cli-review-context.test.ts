// What a request for review carries of the author's submissions, with no
// session: the note and the inputs of every submission no review has covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clockNow, rows, seededPair, setup, type Env, type Seeded } from './helpers.ts';

interface H { kind: string; status: string; commit_sha: string; prompt: string }
const requests = (e: Env) => rows<H>(e, "SELECT kind, status, commit_sha, prompt FROM handoffs WHERE to_participant = 'demo.1.reviewer' ORDER BY id");
const input = (file: string, commit: string) => `- ${file} at ${commit.slice(0, 12)}`;
/** The reviewer's round on a commit the branch may have moved past. */
const sign = (e: Env, s: Seeded, commit: string, verdict: string) =>
  e.git('review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--verdict', verdict, '--branch', s.branch, '--commit', commit, '-m', verdict === 'converged' ? 'Nothing actionable.' : 'Findings\n1. plan.md:1 wrong');

function write(e: Env, sql: string): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.exec(sql);
  db.close();
}
/** Marks the reviewer's latest request as delivered now, as a pass does with a session there. */
const deliver = (e: Env, status: 'sent' | 'uncertain' = 'sent') =>
  write(e, `UPDATE handoffs SET status = '${status}', sending_at = '${new Date(clockNow(e)).toISOString()}' WHERE id = (SELECT MAX(id) FROM handoffs WHERE to_participant = 'demo.1.reviewer')`);
/** Sends the latest request with an unknown outcome, and checks that only a round signed after it answers it. */
function answeredOnlyByItsOwnVerdict(e: Env, s: Seeded, commit: string): void {
  const last = () => rows<{ status: string; receipt: string | null; acted_at: string | null }>(e,
    "SELECT status, receipt, acted_at FROM handoffs WHERE to_participant = 'demo.1.reviewer' ORDER BY id DESC LIMIT 1")[0]!;
  const before = rows(e, "SELECT 1 FROM rounds WHERE task_id = 'demo.1'").length;
  deliver(e, 'uncertain');
  e.cb('tick');
  assert.deepEqual({ ...last() }, { status: 'uncertain', receipt: null, acted_at: null }, 'a verdict signed before the send does not answer it');
  sign(e, s, commit, 'converged');
  e.cb('tick');
  assert.equal(last().status, 'sent');
  assert.match(last().receipt ?? '', new RegExp(`signed round ${before + 1}$`));
}
const authorKinds = (e: Env) => rows<{ kind: string }>(e, "SELECT kind FROM handoffs WHERE to_participant = 'demo.1.author' ORDER BY id").map((h) => h.kind);

const T = (m: number) => new Date(Date.UTC(2026, 10, 30, 10, m)).toISOString();
/** The phase usage gives a call of the author's at each of these minutes. */
function phasesAt(e: Env, minutes: number[]): string[] {
  write(e, `INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (901, 'demo.1.author', 'ended', 'gone', '${T(0)}')`);
  for (const m of minutes) write(e, `INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES ('k${m}', 901, '/t.jsonl', 1, '${T(m)}', 'fake', 1, 0)`);
  return e.cb('usage', 'export', '--csv').trim().split('\n').slice(1).map((l) => l.split(',')[11]!);
}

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
  assert.match(r.prompt, /The author's note: It failed before: line 1\n/);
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
  assert.match(r.prompt, /The author's note: It failed before: line 1\n/);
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
  assert.match(after.at(-1)!.prompt, /The author's note: It failed before: line 1\n/);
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
  assert.match(r.prompt, /The author's note: The second note\n/);
  assert.match(r.prompt, /The author's note: The first note\n/);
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
  assert.match(r.prompt, /The author's note: It failed before: draft\.md missing\n/);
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
  test(`the implementation submitted at the commit of the author's round is asked for as one, the round's own request ${sent ? 'sent' : 'pending'}`, (t) => {
    const e = setup(t);
    const s = seededPair(e);
    s.commit('plan.md', 'The plan\n');
    s.submit({ plan: true });
    s.review('findings');
    const built = s.commit('draft.md', 'draft v1\n', 'Implement the plan');
    s.reply('1. fixed');
    assert.match(requests(e).at(-1)!.prompt, /This revision is a plan/);
    if (sent) deliver(e);
    s.submit(sent ? { note: 'Review code' } : {}); // With nothing attached, the request must still change.
    e.cb('tick');
    const all = requests(e);
    const r = all.at(-1)!;
    assert.equal(r.status, 'pending');
    assert.equal(r.commit_sha, built);
    assert.doesNotMatch(r.prompt, /This revision is a plan/);
    assert.match(r.prompt, /The implementation of the plan is now under review/);
    assert.equal(all.at(-2)!.status, sent ? 'sent' : 'cancelled', 'the request for the plan is not delivered as well');

    if (sent) {
      // The verdict on the plan, which the request already sent asked for.
      sign(e, s, built, 'converged');
      e.cb('tick');
      const kept = requests(e).at(-1)!;
      assert.equal(kept.status, 'pending', 'the request for the implementation outlives the verdict on the plan');
      assert.match(kept.prompt, /The author's note: Review code\n/);
      assert.deepEqual(authorKinds(e), ['findings'], 'no PR work, and nothing to implement');
      answeredOnlyByItsOwnVerdict(e, s, built);
      assert.equal(kept.kind, 'first-review', 'the plan has converged, so this is the first review of the implementation');
    } else {
      deliver(e);
      sign(e, s, built, 'converged');
      e.cb('tick');
    }
    assert.deepEqual(authorKinds(e), ['findings', 'pr-body'], 'the verdict on the implementation converges the task');
    assert.equal(requests(e).length, all.length);

    if (!sent) return;
    // Usage: the implementation is under review from its submission until the second verdict.
    write(e, `UPDATE submissions SET created_at = CASE plan WHEN 1 THEN '${T(10)}' ELSE '${T(30)}' END;
      UPDATE rounds SET written = CASE n WHEN 1 THEN '${T(20)}' WHEN 2 THEN '${T(25)}' WHEN 3 THEN '${T(40)}' ELSE '${T(50)}' END`);
    assert.deepEqual(phasesAt(e, [35, 45, 55]), ['review 2', 'review 2', 'follow-up']);
  });
}

for (const onePass of [true, false]) test(`an implementation submitted at the plan's commit just before the verdict on the plan, read in ${onePass ? 'one pass' : 'two'}, is still reviewed`, (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n');
  const plan = s.submit({ plan: true });
  e.cb('tick');
  deliver(e);
  s.submit({ note: 'It is built already' });
  if (!onePass) e.cb('tick');
  sign(e, s, plan, 'converged');
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 'first-review');
  assert.match(r.prompt, /The author's note: It is built already\n/);
  assert.match(r.prompt, /The implementation of the plan is now under review/);
  assert.deepEqual(authorKinds(e), []);
  answeredOnlyByItsOwnVerdict(e, s, plan);
  assert.deepEqual(authorKinds(e), ['pr-body']);
});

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

test('a request cancelled while the plan\'s round had no verdict, and current again once the developer gives it one, is not answered by that round', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  s.commit('plan.md', 'The plan\n');
  const plan = s.submit({ plan: true });
  e.cb('tick');
  deliver(e);
  s.submit({ note: 'It is built already' });
  e.cb('tick');
  e.git('review-note', '--as', 'fake-reviewer', '--role', 'reviewer', '--branch', s.branch, '--commit', plan, '-m', 'Nothing actionable.');
  e.cb('tick');
  assert.equal(requests(e).at(-1)!.status, 'cancelled');
  e.cb('verdict', 'demo.1', '1', 'converged');
  e.cb('tick');
  assert.equal(requests(e).at(-1)!.status, 'pending');
  answeredOnlyByItsOwnVerdict(e, s, plan);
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
  write(e, `UPDATE submissions SET created_at = CASE plan WHEN 1 THEN '${T(10)}' ELSE '${T(30)}' END`);
  write(e, `UPDATE rounds SET written = CASE n WHEN 1 THEN '${T(20)}' ELSE '${T(40)}' END`);
  assert.deepEqual(phasesAt(e, [5, 15, 25, 35, 45]), ['implementation', 'review 1', 'implementation', 'review 2', 'follow-up']);
});

test('a submission that asks for a re-review by itself says that the author submitted a revision, not that it answered in round 0 (I407)', (t) => {
  const e = setup(t);
  const { s, fixed } = secondRevision(e);
  s.submit();
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 're-review');
  assert.doesNotMatch(r.prompt, /round 0/);
  assert.ok(r.prompt.includes(`fake-author submitted a revision of ${s.branch} for review, at commit ${fixed}.`), r.prompt);
});

test('a rebase the author submitted before its round reaches the reviewer with the request for that round (I408)', (t) => {
  const e = setup(t);
  const { s } = secondRevision(e);
  const old = e.git('rev-parse', `${s.branch}~1`).trim();
  const rebased = s.submit({ rebaseOf: old });
  const later = s.commit('draft.md', 'draft v3\n');
  s.reply('1. fixed');
  const r = requests(e).at(-1)!;
  assert.match(r.prompt, /answered in round 2/);
  assert.ok(r.prompt.includes(`the author rebased the branch, which was at ${old},`), r.prompt);
  assert.ok(r.prompt.includes(rebased) && r.prompt.includes(later));
});

test('a catch-up says that a submission it covers is a rebase (I408)', (t) => {
  const e = setup(t);
  const s = seededPair(e);
  const old = s.commit('draft.md', 'draft v1\n');
  s.submit();
  e.cb('tick');
  deliver(e);
  s.commit('draft.md', 'draft v2\n');
  s.submit({ rebaseOf: old });
  sign(e, s, old, 'converged');
  e.cb('tick');
  const r = requests(e).at(-1)!;
  assert.equal(r.kind, 'catch-up');
  assert.ok(r.prompt.includes(`the author rebased the branch, which was at ${old},`), r.prompt);
});

test("a catch-up is not taken for received by the reviewer's own round it follows, which was signed before it was sent", (t) => {
  const e = setup(t);
  const s = seededPair(e);
  const old = s.commit('draft.md', 'draft v1\n');
  s.submit();
  e.cb('tick');
  deliver(e);
  // The branch moves on while the reviewer signs.
  const head = s.commit('draft.md', 'draft v2\n');
  sign(e, s, old, 'converged');
  e.cb('tick');
  assert.equal(requests(e).at(-1)!.kind, 'catch-up');
  assert.equal(rows<{ round: number }>(e, "SELECT round FROM handoffs WHERE to_participant = 'demo.1.reviewer' ORDER BY id DESC LIMIT 1")[0]!.round, 1);
  answeredOnlyByItsOwnVerdict(e, s, head);
});

test("a round signed before a park's request for a note was typed, which no pass had read by then, is no receipt of the request", (t) => {
  const e = setup(t);
  const s = seededPair(e);
  const commit = s.commit('draft.md', 'draft v1\n');
  s.submit();
  e.cb('tick');
  deliver(e);
  // Signed between two passes: Callboard's own record of the rounds has none yet, and the request is made from that.
  sign(e, s, commit, 'findings');
  assert.equal(rows(e, 'SELECT 1 FROM rounds').length, 0);
  const at = new Date(clockNow(e)).toISOString();
  write(e, `INSERT INTO handoffs (task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, created_at, sending_at, sent_at)
    VALUES ('demo.1', 'park-note:demo.1.reviewer:${at}', 'park-note', 'demo.1.reviewer', '${s.branch}', 0, 'x', 'sent', '${at}', '${at}', '${at}')`);
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM rounds').length, 1, 'the pass read the round');
  assert.deepEqual(rows<{ receipt: string | null }>(e, "SELECT receipt FROM handoffs WHERE kind = 'park-note'").map((h) => h.receipt), [null]);
});

for (const first of [true, false]) {
  test(`a note submitted at the same commit after the ${first ? 'first review' : 're-review'} request was sent reaches the reviewer though it converged without it (I406)`, (t) => {
    const e = setup(t);
    let s: Seeded;
    let commit: string;
    if (first) {
      s = seededPair(e);
      commit = s.commit('draft.md', 'draft v1\n');
      s.submit();
      e.cb('tick');
    } else {
      ({ s, fixed: commit } = secondRevision(e));
      s.reply('1. fixed');
    }
    deliver(e);
    s.submit({ note: 'The check I forgot to name: npm test' });
    e.cb('tick');
    sign(e, s, commit, 'converged');
    e.cb('tick');
    const n = first ? 1 : 3;
    const r = requests(e).at(-1)!;
    assert.equal(r.kind, 're-review');
    assert.equal(r.status, 'pending');
    assert.match(r.prompt, /The author's note: The check I forgot to name: npm test\n/);
    assert.match(r.prompt, new RegExp(`You converged on this commit in round ${n}, before this reached you`));
    assert.ok(!authorKinds(e).includes('pr-body'), 'the convergence waits for a verdict that knows of the note');
    const asked = requests(e).length;
    answeredOnlyByItsOwnVerdict(e, s, commit);
    assert.equal(requests(e).length, asked, 'asked once');
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}

test('a submission of the same commit that adds only inputs, or whose note the request already carried, asks for no second verdict (I406)', (t) => {
  const e = setup(t);
  const { s, fixed } = secondRevision(e);
  s.reply('1. fixed');
  s.submit({ note: 'In time' });
  e.cb('tick');
  deliver(e);
  s.submit({ note: 'In time' });
  s.submit({ inputs: ['draft.md'] });
  e.cb('tick');
  sign(e, s, fixed, 'converged');
  e.cb('tick');
  assert.equal(authorKinds(e).at(-1), 'pr-body');
  assert.equal(requests(e).filter((r) => r.status === 'pending').length, 0);
});

for (const [how, covered] of [["an earlier commit's request", false], ['the request itself, for an earlier commit it covers', true]] as const) {
  test(`a late note reaches the reviewer though ${how} had the same words (I509)`, (t) => {
    const e = setup(t);
    const s = seededPair(e);
    const same = 'npm test passed';
    s.commit('draft.md', 'draft v1\n');
    s.submit({ note: same });
    if (!covered) s.review('findings');
    if (!covered) deliver(e);
    const fixed = s.commit('draft.md', 'draft v2\n');
    if (covered) s.submit();
    else s.reply('1. fixed');
    e.cb('tick');
    deliver(e);
    const sent = requests(e).at(-1)!;
    assert.deepEqual([sent.commit_sha, sent.prompt.includes(same)], [fixed, covered]);
    s.submit({ note: same });
    e.cb('tick');
    sign(e, s, fixed, 'converged');
    e.cb('tick');
    const r = requests(e).at(-1)!;
    assert.deepEqual([r.kind, r.status], ['re-review', 'pending']);
    assert.ok(r.prompt.includes(`The author submitted commit ${fixed}.\nThe author's note: ${same}\n`), r.prompt);
    assert.ok(!authorKinds(e).includes('pr-body'), 'the convergence waits for a verdict that knows of the note');
    const asked = requests(e).length;
    answeredOnlyByItsOwnVerdict(e, s, fixed);
    assert.equal(requests(e).length, asked, 'asked once');
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}

for (const [what, earlier, late] of [
  ['begins with its words', 'npm test passed\nonly on Linux', 'npm test passed'],
  ['quotes it', "Not this run:\nAuthor's note: npm test passed\nThe author's note: npm test passed\n\nIt was on Linux.", 'npm test passed'],
  ['is the same but for its indentation', 'Correct YAML:\njob:\n  retries: 3', 'Correct YAML:\n  job:\n    retries: 3'],
  ['is the same up to the text after it', 'verified', 'verified\n\nSteps:'],
] as const) {
  test(`a late note reaches the reviewer though the note sent for its commit ${what} (B483.1)`, (t) => {
    const e = setup(t);
    const { s, fixed } = secondRevision(e);
    s.submit({ note: earlier });
    s.reply('1. fixed');
    deliver(e);
    const asked = requests(e).length;
    s.submit({ note: late });
    e.cb('tick');
    sign(e, s, fixed, 'converged');
    e.cb('tick');
    const r = requests(e).at(-1)!;
    assert.deepEqual([requests(e).length, r.status], [asked + 1, 'pending']);
    assert.ok(r.prompt.includes(`\nThe author's note: ${late.replaceAll('\n', '\n  ')}\n\nSteps:`), r.prompt);
    answeredOnlyByItsOwnVerdict(e, s, fixed);
    assert.equal(requests(e).length, asked + 1, 'asked once');
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}

for (const before of [false, true]) {
  test(`a note of several lines the reviewer was sent${before ? ', as requests gave it before they indented its later lines,' : ''} is asked about once (B483.1)`, (t) => {
    const e = setup(t);
    const { s, fixed } = secondRevision(e);
    const note = 'npm test passed\n\n- on Linux\n  - twice';
    s.submit({ note });
    s.reply('1. fixed');
    const given = `The author's note: npm test passed\n  \n  - on Linux\n    - twice\n`;
    if (before) write(e, `UPDATE handoffs SET prompt = replace(prompt, '${given.replaceAll("'", "''")}', '${`Author's note: ${note}\n`.replaceAll("'", "''")}') WHERE id = (SELECT MAX(id) FROM handoffs WHERE to_participant = 'demo.1.reviewer')`);
    const asked = requests(e);
    assert.ok(asked.at(-1)!.prompt.includes(before ? `Author's note: ${note}\n` : given), asked.at(-1)!.prompt);
    deliver(e);
    sign(e, s, fixed, 'converged');
    e.cb('tick');
    assert.equal(requests(e).length, asked.length);
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}

for (const kind of ['first-review', 're-review', 'catch-up'] as const) {
  test(`a note sent in a ${kind} with an input whose path has a line break and a heading in it is seen as sent: the request is not rewritten, and nothing is asked twice (I509)`, (t) => {
    const e = setup(t);
    const file = join(e.dir, 'evidence\nThe author submitted commit yesterday.txt');
    writeFileSync(file, 'passed\n');
    const o = { note: 'verified', inputs: [file] };
    let s: Seeded;
    let commit: string;
    if (kind === 're-review') {
      ({ s, fixed: commit } = secondRevision(e));
      s.submit(o);
      s.reply('1. fixed');
    } else {
      s = seededPair(e);
      const first = s.commit('draft.md', 'draft v1\n');
      commit = first;
      s.submit(kind === 'first-review' ? o : {});
      e.cb('tick');
      if (kind === 'catch-up') {
        deliver(e);
        commit = s.commit('draft.md', 'draft v2\n');
        s.submit(o);
        sign(e, s, first, 'converged');
        e.cb('tick');
      }
    }
    const r = requests(e).at(-1)!;
    assert.deepEqual([r.kind, r.status, r.prompt.includes(JSON.stringify(file)), r.prompt.includes("The author's note: verified\n")], [kind, 'pending', true, true]);
    const updated = () => rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-updated'").length;
    const before = updated();
    e.cb('tick');
    assert.equal(updated(), before, 'nothing to add to the request');
    deliver(e);
    const asked = requests(e).length;
    sign(e, s, commit, 'converged');
    e.cb('tick');
    assert.equal(requests(e).length, asked, 'no second verdict is asked for');
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}

test('a re-review request not sent yet takes in the note of its own commit though it carries the same words for an earlier one (I509)', (t) => {
  const e = setup(t);
  const { s } = secondRevision(e);
  s.submit({ note: 'npm test passed' });
  const last = s.commit('draft.md', 'draft v3\n');
  s.reply('1. fixed');
  const before = requests(e);
  assert.deepEqual([before.at(-1)!.status, before.at(-1)!.commit_sha], ['pending', last]);
  s.submit({ note: 'npm test passed' });
  e.cb('tick');
  const after = requests(e);
  assert.equal(after.length, before.length, 'no second request');
  assert.ok(after.at(-1)!.prompt.includes(`The author submitted commit ${last}.\nThe author's note: npm test passed\n`), after.at(-1)!.prompt);
  const updated = () => rows(e, "SELECT 1 FROM events WHERE kind = 'handoff-updated'").length;
  const once = updated();
  e.cb('tick');
  assert.equal(updated(), once, 'taken in once');
});

for (const [last, o] of [['only inputs', { inputs: ['draft.md'] }], ['a note the reviewer was sent', { note: 'In time' }]] as const) {
  test(`a note the reviewer was not sent still reaches it when ${last} came after it, all at the same commit (I406)`, (t) => {
    const e = setup(t);
    const { s, fixed } = secondRevision(e);
    s.reply('1. fixed');
    s.submit({ note: 'In time' });
    e.cb('tick');
    deliver(e);
    const asked = requests(e).length;
    s.submit({ note: 'Too late for that request' });
    s.submit({ ...o, inputs: [...('inputs' in o ? o.inputs : [])] });
    e.cb('tick');
    sign(e, s, fixed, 'converged');
    e.cb('tick');
    const r = requests(e).at(-1)!;
    assert.equal(r.status, 'pending');
    assert.match(r.prompt, /The author's note: Too late for that request\n/);
    answeredOnlyByItsOwnVerdict(e, s, fixed);
    assert.equal(requests(e).length, asked + 1, 'one more request, and no other');
    assert.equal(authorKinds(e).at(-1), 'pr-body');
  });
}
