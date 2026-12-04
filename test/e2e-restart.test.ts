// Demo 4 (send interrupted before acknowledgment), walkthrough 17 restart case,
// and the guards: signature mismatch, missing verdict, round cap, shadow mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, advance, basicInitiative, rows, setup } from './helpers.ts';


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
  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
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

test('a task without its own cap stops after review.max-rounds reviewer rounds, 10 by default; callboard cap overrides it', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'a1', '--harness', 'claude', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'r1', '--harness', 'codex', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  const review = (i: number) => {
    // Round 2i-1 is the reviewer's, round 2i the author's reply.
    if (i > 1) e.git('review-note', '--as', 'a1', '--role', 'author', '--replies-to', String(2 * i - 3), '-m', 'reply');
    e.git('review-note', '--as', 'r1', '--role', 'reviewer', '--verdict', 'findings', '-m', `round ${i}`);
  };
  const held = () => { e.cb('tick'); return /\[hold-round-cap\]/.test(e.cb('attention')); };
  for (let i = 1; i <= 9; i++) review(i);
  assert.equal(held(), false, 'nine reviewer rounds are under the default');
  review(10);
  assert.equal(held(), true);
  const att = e.cb('attention');
  assert.match(att, /10 reviewer rounds without convergence \(cap 10\)\. The cap of 10 is the default of review\.max-rounds\./);
  assert.match(att, /raise this task's cap with callboard cap demo\.1 <reviewer rounds>, or the default for every task with callboard pref set review\.max-rounds <reviewer rounds>/);
  assert.match(e.cb('status'), /Cap {5}10 of 10 reviewer rounds without convergence; the cap is the default of review\.max-rounds/);
  assert.match(e.cb('cap', task), /cap for demo\.1: 10 reviewer rounds, the default of review\.max-rounds/);

  // The preference, on a more specific layer, releases the hold and then sets it again.
  e.cb('pref', 'set', '--initiative', 'demo', 'review.max-rounds', '11');
  assert.equal(held(), false, 'raised for the initiative');
  e.cb('pref', 'set', 'review.max-rounds', '3');
  assert.equal(held(), false, 'the initiative layer wins over global');
  e.cb('pref', 'set', '--initiative', 'demo', 'review.max-rounds', '4');
  assert.equal(held(), true);
  assert.match(e.cb('attention'), /The cap of 4 is review\.max-rounds on initiative demo\.[\s\S]*the default for initiative demo's tasks with callboard pref set --initiative demo review\.max-rounds <reviewer rounds>/);

  // The task's own cap overrides the preference on every layer.
  assert.match(e.cb('cap', task, '12'), /cap for demo\.1: 12 reviewer rounds, set for this task \(it was 4, review\.max-rounds on initiative demo\)/);
  assert.equal(held(), false);
  e.cb('pref', 'set', '--initiative', 'demo', 'review.max-rounds', '2');
  assert.equal(held(), false, 'the task keeps its own cap');
  e.cb('cap', task, '10');
  assert.equal(held(), true);
  assert.match(e.cb('attention'), /The cap of 10 is set for this task with callboard cap\.[\s\S]*does not reach a task with its own cap/);
  assert.match(e.cb('cap', task), /cap for demo\.1: 10 reviewer rounds, set for this task with callboard cap/);
  assert.notEqual(e.cbRaw({}, 'cap', task, '0').status, 0);
  assert.notEqual(e.cbRaw({}, 'pref', 'set', 'review.max-rounds', 'ten').status, 0);
});

test('shadow mode predicts without delivering, and the review commands are gone', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'codex', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  e.cb('tick');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  e.cb('tick');
  e.cb('ask', '--task', task, '--as', 'claude-author', 'Per request or per operation?');
  e.cb('tick');
  e.cb('answered', 'Q1');
  e.cb('tick');
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Nothing actionable.');
  e.cb('tick');
  const preds = rows<{ id: number; next: string; agent: string | null }>(e, 'SELECT id, next, agent FROM predictions ORDER BY id');
  assert.deepEqual(preds.map((p) => `${p.next}:${p.agent ?? '-'}`), [
    'author:claude-author', 'reviewer:codex-reviewer', 'author:claude-author', 'waiting-on-yao:-', 'author:claude-author', 'reviewer:codex-reviewer', 'converged:-',
  ]);
  assert.equal(rows(e, 'SELECT 1 FROM handoffs').length, 0, 'shadow mode never creates handoffs');
  // The review commands were removed: each says so and points to relaying, which stays.
  for (const sub of ['list', 'mark', 'unmark', 'review', 'report']) {
    const r = e.cbRaw({}, 'shadow', sub);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, new RegExp(`^callboard: shadow ${sub} was removed with the shadow review: Callboard no longer asks you to judge its predictions\\. To relay a prompt with delivery off: callboard relay show <task>`));
  }
  assert.doesNotMatch(e.cb('help'), /shadow (list|mark|unmark|review|report)|shadow predictions/);
});

test('a question names its own task: an asker from another task is rejected', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('client', 'set', 'bolt', '--fake', prof);
  e.cb('initiative', 'add', 'other', '--client', 'bolt', '--name', 'Other', '--repo', e.repo);
  e.cb('task', 'add', 'other', '--repo', e.repo, '--branch', 'feat/other');
  e.cb('assign', 'other.1', '--role', 'author', '--agent', 'bolt-author', '--harness', 'fake', '--profile', prof);
  // The CLI refuses it; one that gets past (an environment naming the wrong task) is rejected at ingest.
  const refused = e.cbRaw({ CALLBOARD_PARTICIPANT: 'other.1.author' }, 'ask', '--task', task, 'Per request or per operation?');
  assert.equal(refused.status, 2, refused.out);
  assert.match(refused.out, /a session sends signals only for its own task, other\.1/);
  const r = e.cbRaw({ CALLBOARD_PARTICIPANT: 'other.1.author', CALLBOARD_TASK: task }, 'ask', '--task', task, 'Per request or per operation?');
  assert.equal(r.status, 0, r.out);
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM questions').length, 0);
  const rejected = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals').map((x) => x.reason);
  assert.ok(rejected.some((x) => /ask for demo\.1 came from other\.1\.author, a session of task other\.1; a session sends signals only for its own task/.test(x)), rejected.join('\n'));
});

test('a submission after an author round reaches the reviewer with the submitted commit', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/same', '--title', 'Same commit');
  for (const t of [task, 'demo.2']) {
    e.cb('assign', t, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
    e.cb('assign', t, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  }
  e.cb('delivery', 'on', 'demo');
  const head = () => e.git('rev-parse', 'HEAD').toString().trim();
  const handoffs = (t: string) => rows<{ id: number; trigger_key: string; status: string; hold_reason: string | null; commit_sha: string | null; prompt: string }>(
    e, 'SELECT id, trigger_key, status, hold_reason, commit_sha, prompt FROM handoffs WHERE task_id = ? ORDER BY id', t);

  // Author round at A without a submission: the review is held for one.
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'A');
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '-m', 'Ready at A.');
  e.cb('tick');
  assert.match(handoffs(task)[0]!.hold_reason ?? '', /needs an explicit author submission/);
  // Then B is submitted: the held handoff is superseded by one for B.
  e.git('commit', '-q', '--allow-empty', '-m', 'B');
  const b = head();
  e.cb('submit', '--task', task, '--revision', b, '--as', 'claude-author');
  e.cb('tick');
  const [old, fresh] = handoffs(task);
  assert.equal(old!.status, 'cancelled');
  assert.equal(fresh!.trigger_key, 'submission:1');
  assert.equal(fresh!.commit_sha, b);
  assert.doesNotMatch(fresh!.hold_reason ?? '', /submission/);
  assert.match(fresh!.prompt, new RegExp(`git checkout --detach ${b}`));
  assert.match(e.cb('relay', 'show', task), new RegExp(`git checkout --detach ${b}`));

  // Same commit submitted after the round: the held handoff is updated in place.
  e.git('checkout', '-qb', 'feat/same');
  e.git('commit', '-q', '--allow-empty', '-m', 'S');
  const s = head();
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '-m', 'Ready at S.');
  e.cb('tick');
  assert.match(handoffs('demo.2')[0]!.hold_reason ?? '', /needs an explicit author submission/);
  e.cb('submit', '--task', 'demo.2', '--revision', s, '--as', 'claude-author');
  e.cb('tick');
  const same = handoffs('demo.2');
  assert.equal(same.length, 1);
  assert.doesNotMatch(same[0]!.hold_reason ?? '', /submission/);
  assert.equal(same[0]!.commit_sha, s);
  assert.match(same[0]!.prompt, /Review request for task demo\.2/);
});

test('a turn with no new round for longer than idle-after is listed under idle turns', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  e.cb('tick');
  // The author working unprompted is not an idle turn, however long it takes.
  advance(e, 31 * 60_000);
  assert.doesNotMatch(e.cb('attention'), /Idle turns/);
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  // Until it is relayed, the turn is a relay for you, not an idle agent.
  assert.doesNotMatch(e.cb('attention'), /Idle turns/);
  e.cb('relay', 'done', task, 'submission:1');
  assert.doesNotMatch(e.cb('attention'), /Idle turns/, 'a turn just relayed is not idle');
  // Past idle-after (30 min by default) on Callboard's clock.
  advance(e, 31 * 60_000);
  const idle = e.cb('attention');
  // An idle turn is listed under what looks wrong, with when turns count as idle and how to change it.
  assert.match(idle, /^Something looks wrong \(1\)\n1\. \[idle\] /);
  assert.match(idle, /\n {3}Idle turns: no new round or signal for more than 30 min \(callboard config set idle-after <minutes> changes it\)\./);
  assert.match(idle, /codex-reviewer's turn has been open since .* external session/);
  assert.match(idle, /check the session yourself/);
  // A new round ends the turn; a fresh turn is off the list.
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  e.cb('tick');
  e.cb('config', 'set', 'idle-after', '30');
  assert.doesNotMatch(e.cb('attention'), /Idle turns/);
  assert.match(e.cb('config', 'show'), /idle-after 30 min/);
});

test('a converged round stamped with a newer submission than the one first handed asks for a catch-up', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'A');
  const a = e.git('rev-parse', 'HEAD').toString().trim();
  e.cb('submit', '--task', task, '--revision', a, '--as', 'claude-author');
  e.cb('tick');
  e.git('commit', '-q', '--allow-empty', '-m', 'B');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Nothing actionable.');
  e.cb('tick');
  const last = rows<{ next: string; reason: string }>(e, 'SELECT next, reason FROM predictions ORDER BY id DESC LIMIT 1')[0]!;
  assert.equal(last.next, 'reviewer');
  assert.match(last.reason, new RegExp(`converged on ${a.slice(0, 10)}, but the branch was at`));
  assert.match(e.cb('relay', 'show', task), new RegExp(`git diff ${a} `));
});

test('in shadow mode, attention lists each due relay until it is relayed or the round is read', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  e.cb('tick');
  assert.match(e.cb('attention'), /^Nothing needs your attention\./, 'the author working unprompted is not a relay');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  const due = e.cb('attention');
  assert.match(due, /1\. \[relay\] Initiative demo · demo\.1[^\n]*\n {3}codex-reviewer's turn: author submitted [0-9a-f]{10} \(HEAD\) for review\. Delivery is off/);
  assert.match(due, /callboard relay show demo\.1, paste it into codex-reviewer's session, then: callboard relay done demo\.1 submission:1/);
  const shown = e.cb('relay', 'show', task);
  assert.match(shown, /After pasting: callboard relay done demo\.1 submission:1/);
  // The old names still work, and say the new one.
  // The notice goes to stderr, which the test reads after stdout, so a piped prompt stays clean.
  assert.equal(e.cb('shadow', 'prompt', task), `${shown}callboard shadow prompt is now callboard relay show\n`);
  assert.match(e.cbRaw({}, 'relay', 'done', task).out, /usage: relay done <task> <trigger>/);
  assert.match(e.cbRaw({}, 'shadow', 'relayed', task).out, /^callboard shadow relayed is now callboard relay done\ncallboard: usage: relay done <task> <trigger>/);
  assert.equal(e.cb('shadow', 'relayed', task, 'submission:1'), 'relay of submission:1 to codex-reviewer (reviewer) recorded\ncallboard shadow relayed is now callboard relay done\n');
  assert.doesNotMatch(e.cb('attention'), /\[relay\]/);
  // A findings round: the relay clears once the author reads it.
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  e.cb('tick');
  assert.match(e.cb('attention'), /\[relay\][\s\S]*claude-author's turn: reviewer round 1 has findings[\s\S]*clears by itself once claude-author reads round 1/);
  e.git('review-feedback', '--as', 'claude-author');
  assert.doesNotMatch(e.cb('attention'), /\[relay\]/);
  // Delivery on: Callboard's own handoffs replace the relay item.
  e.cb('delivery', 'on', 'demo');
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[relay\]/);
  assert.match(e.cbRaw({}, 'relay', 'done', task, 'round:2').out, /relay of round:2 to codex-reviewer|no agent turn/);
});

test('a relay acknowledgement covers only the turn it names, even between watcher passes', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.cb('relay', 'done', task, 'submission:1');
  // The reviewer signs findings; no tick runs before the developer looks.
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  const prompt = e.cb('relay', 'show', task);
  assert.match(prompt, /^Paste into claude-author \(author/);
  assert.match(prompt, /After pasting: callboard relay done demo\.1 round:1/);
  // Before the tick, attention already shows the author's relay as due: it reads the live thread.
  assert.match(e.cb('attention'), /\[relay\][\s\S]*claude-author's turn: reviewer round 1 has findings/);
  // Acknowledging the old turn's trigger is refused; the printed one is recorded.
  assert.match(e.cbRaw({}, 'relay', 'done', task, 'submission:1').out, /the turn has moved on: you named submission:1, but the live turn is round:1 \(claude-author, author\); nothing recorded/);
  assert.match(e.cb('relay', 'done', task, 'round:1'), /relay of round:1 to claude-author \(author\) recorded/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[relay\]/, 'the acknowledged turn stays acknowledged after the tick');
  // The author's next round is a new turn: the earlier acknowledgement does not cover it.
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  e.cb('tick');
  assert.match(e.cb('attention'), /\[relay\][\s\S]*codex-reviewer's turn: author round 2 answers the review/);
});

test('a submission during a re-review does not hide the author round that started it', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'fake', '--profile', prof);
  e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'fake', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'v1');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  e.git('commit', '-q', '--allow-empty', '-m', 'A');
  const a = e.git('rev-parse', 'HEAD').toString().trim();
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed at A');
  e.cb('tick');
  assert.match(e.cb('relay', 'show', task), new RegExp(`git checkout --detach ${a}`));
  e.git('commit', '-q', '--allow-empty', '-m', 'B');
  e.cb('submit', '--task', task, '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'converged', '-m', 'Nothing actionable.');
  e.cb('tick');
  const last = rows<{ next: string; reason: string }>(e, 'SELECT next, reason FROM predictions ORDER BY id DESC LIMIT 1')[0]!;
  assert.equal(last.next, 'reviewer', last.reason);
  assert.match(last.reason, new RegExp(`converged on ${a.slice(0, 10)}`));
});
