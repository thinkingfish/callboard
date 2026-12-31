// The delegated items have their own list: attention keeps the developer's
// items and one line for what delegates hold, callboard delegated lists those
// items in full, a stale item comes back to attention, and the developer can
// take one back. callboard ack also clears a [round-changed] item. Tasks
// converge through a reviewer recorded with callboard assign, so no session
// starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, rows, setup, type Env } from './helpers.ts';

const MIN = 60_000;

/** Adds a task on a new branch with an external reviewer, converged at round 1 unless `converge` is false. */
function addTask(e: Env, branch: string, converge = true): string {
  const out = e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', branch, '--title', `Task on ${branch}`);
  const id = /task (\S+) added/.exec(out)![1]!;
  e.git('branch', branch);
  e.cb('assign', id, '--role', 'reviewer', '--agent', 'rev-demo', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', id, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  if (converge) e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', branch, '-m', 'Nothing actionable.');
  return id;
}

/** The developer's part of attention, before the line for delegated items. */
const yours = (att: string) => att.split(/\n\n\d+ delegated to /)[0]!;

test('with four items delegated to lead, attention keeps your items and one line, delegated lists the four, and a stale one comes back', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // demo.1 is not part of this test: held, so it is not [ready] and lists nothing.
  e.cb('task', 'hold', 'demo.1');
  const four = ['feat/a', 'feat/b', 'feat/c', 'feat/d'].map((b) => addTask(e, b));
  const asked = addTask(e, 'feat/q', false);
  e.cb('ask', '--task', asked, 'Which name should the flag take?', '--as', 'claude-author');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('tick');
  for (const [k, id] of four.entries()) e.cb('note', id, `writing the PR body for ${String.fromCharCode(97 + k)}`, '--as', 'lead');

  let att = e.cb('attention');
  assert.match(yours(att), /^Questions for you \(1\)\n1\. \[decision\] Initiative demo · demo\.6 · Q1 · [^·\n]+ · /, 'the question is yours');
  assert.doesNotMatch(att, /\[converged\]/, 'no delegated item is listed in attention');
  assert.match(att, /\n\n4 delegated to lead: see callboard delegated\n?$/);

  let del = e.cb('delegated');
  assert.match(del, /^Delegated to lead \(4 items\):\n/);
  for (const [k, id] of four.entries()) {
    assert.match(del, new RegExp(`- \\[converged\\] Initiative demo · ${id.replace('.', '\\.')} [^·\\n]+ · .*\\n {3}lead: "writing the PR body for ${String.fromCharCode(97 + k)}" \\(\\d+s ago\\)\\n {3}comes back to you in 30 min unless lead posts a status\\n`));
  }
  assert.match(del, /lead would run: callboard ack demo\.2 --as lead, once the follow-up is done; callboard close demo\.2 --as lead after the PR merges/);
  assert.match(del, /→ to take it back: callboard delegated take demo\.2/);
  assert.doesNotMatch(del, /\[decision\]/);
  const ages = (x: string) => x.replace(/\d+s ago/g, 'Ns ago');
  assert.equal(ages(e.cb('attention', '--delegated')), ages(del));

  // Three get a fresh status; the fourth goes quiet, comes back soon, and then is yours again.
  advance(e, 20 * MIN);
  for (const id of four.slice(0, 3)) e.cb('note', id, 'pushed; waiting for CI', '--as', 'lead');
  advance(e, 7 * MIN);
  att = e.cb('attention');
  assert.match(att, /\n\n4 delegated to lead \(1 comes back to you within 3 min\): see callboard delegated/);
  assert.match(e.cb('delegated'), /demo\.5 [^·\n]+ · .*\n {3}lead: "writing the PR body for d" \(27m ago\)\n {3}comes back to you in 3 min unless lead posts a status \(soon\)/);
  advance(e, 4 * MIN);
  att = e.cb('attention');
  assert.match(yours(att), /2\. \[converged\] Initiative demo · demo\.5 [^·\n]+ · .* · delegated to lead, no update for 31 min\n {3}lead: "writing the PR body for d"/);
  assert.match(att, /\n\n3 delegated to lead: see callboard delegated/);
  del = e.cb('delegated');
  assert.match(del, /^Delegated to lead \(3 items\):/);
  assert.doesNotMatch(del, /demo\.5/, 'a stale item leaves the delegated list');
});

test('you can take a delegated item back: it is yours until the delegate posts again, and a delegate cannot take one', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // demo.1 is not part of this test: held, so it is not [ready] and lists nothing.
  e.cb('task', 'hold', 'demo.1');
  const [a, b] = [addTask(e, 'feat/a'), addTask(e, 'feat/b')];
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  e.cb('tick');
  assert.match(e.cb('attention'), /^Nothing needs your attention\.\n\n2 delegated to lead/);

  assert.match(e.cbRaw({}, 'delegated', 'take', b, '--as', 'lead').out, /taking a delegated item back stays the developer's/);
  assert.match(e.cbRaw({}, 'delegated', 'take', 'demo.1').out, /demo\.1: no delegated item; callboard delegated lists them/);
  assert.match(e.cb('delegated', 'take', a), /\[converged\] demo\.2: taken back from lead; attention lists it as yours, until lead posts a status on demo\.2 again/);
  assert.match(e.cb('log', a), /take-back\s+developer took back \[converged\] from lead/);
  let att = e.cb('attention');
  assert.match(yours(att), /^Finished work to read \(1\)\n1\. \[converged\] Initiative demo · demo\.2 [^·\n]+ · .* · you took it back from lead\n/);
  assert.match(att, /\n\n1 delegated to lead: see/);
  assert.match(e.cbRaw({}, 'delegated', 'take', a).out, /demo\.2: already yours; you took it back/);

  // The delegate posts again: the item is its own again.
  e.cb('note', a, 'picking it up again', '--as', 'lead');
  att = e.cb('attention');
  assert.match(att, /^Nothing needs your attention\.\n\n2 delegated to lead/);
});

test('callboard ack clears a [round-changed] item, and a later change to the same round lists it again', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const id = addTask(e, 'feat/r', false);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'findings', '--branch', 'feat/r', '-m', 'One finding: the flag has no help text.');
  e.cb('tick');
  const dir = join(e.repo, '.git', 'review-feedback', 'threads', 'feat-r');
  const file = join(dir, readdirSync(dir).find((f) => f.startsWith('001-'))!);
  const change = (text: string) => {
    appendFileSync(file, `\n${text}\n`);
    e.cb('tick');
  };

  change('Also: the README example is stale.');
  let att = e.cb('attention');
  assert.match(att, /\[round-changed\] Initiative demo · demo\.2 [^·\n]+ · .*\n {3}Round 1 content changed after Callboard first read it: what the next agent reads may differ from what you or Callboard saw\.\n {3}→ read the round: git -C .* review-feedback --as callboard-observer --branch feat\/r --all --peek\n {5}then callboard ack demo\.2/);

  assert.match(e.cb('ack', id), /demo\.2: you have read the change to round 1; a later change to a round is listed again/);
  assert.match(e.cb('log', id), /ack\s+developer acknowledged that round 1 changed after Callboard first read it/);
  assert.doesNotMatch(e.cb('attention'), /\[round-changed\]/);
  assert.match(e.cbRaw({}, 'ack', id).out, /demo\.2 has not converged .*; nothing to acknowledge/);

  change('And one more thing.');
  att = e.cb('attention');
  assert.match(att, /\[round-changed\] Initiative demo · demo\.2/);
  const keys = rows<{ event_id: number }>(e, 'SELECT event_id FROM round_change_acks');
  assert.equal(keys.length, 1, 'the first change stays acknowledged; the new one is a new event');
});
