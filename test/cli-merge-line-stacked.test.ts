// The merge line of a stack, in a repository whose full check runs here
// (src/mergeline.ts): moving the upper PR moves the one below it too, and an
// approval that lapsed keeps its place.
import assert from 'node:assert/strict';
import { type Env, rows } from './helpers.ts';
import { exec, onTwo, runOnTwo, type Two } from './stack.ts';

const line = (e: Env) => [...e.cb('merge').matchAll(/^ {2}\d+\. PR #\d+ \((\S+)\) \S.*? {2}(.*)$/gm)].map((m) => `${m[1]}: ${m[2]}`);
const approve = (s: Two, x: Two['a']) => { s.e.cb('answer', `Q${x.askPrBody().id}`, '--approve', '--ready'); s.e.cb('tick'); s.e.cb('tick'); };

onTwo('a PR stacked on one not approved is behind it; approved later, the lower one is still first, and the answer to a move shows that order', (s) => {
  const { e } = s;
  s.gh.set(7, { mergeable: 'MERGEABLE' });
  s.gh.set(8, { mergeable: 'MERGEABLE' });
  approve(s, s.b);
  assert.deepEqual(line(e), ['demo.2: behind #7 · stacked on it']);
  assert.match(e.cb('merge', 'first', 'demo.2'), /already/);
  approve(s, s.a);
  assert.deepEqual(line(e), ['demo.1: merging next', 'demo.2: behind #7 · stacked on it']);
  assert.match(e.cb('merge', 'first', 'demo.2'), /already, with PR #7 \(demo\.1\), which it is stacked on\. The line is:\n {2}1\. PR #7 \(demo\.1\) .* {2}merging next\n {2}2\. PR #8 \(demo\.2\) .* {2}behind #7 · stacked on it\n?$/);
  assert.match(e.cb('status'), /▸ demo\.2 [^▸]*?\n[^\n]*Stage {3}behind #7 · stacked on it; review converged/);
});

onTwo('an approval that lapsed takes the PR out of the line, and a new one puts it back in its old place', (s) => {
  const { e } = s;
  exec(e, 'DELETE FROM task_after; DELETE FROM stack_moves');
  for (const n of [7, 8]) s.gh.set(n, { mergeable: 'MERGEABLE', baseRefName: 'main' });
  approve(s, s.a);
  approve(s, s.b);
  e.cb('tick');
  assert.deepEqual(line(e).map((l) => l.split(':')[0]), ['demo.1', 'demo.2']);
  // As a revision submitted before the text was on the PR leaves it.
  exec(e, "UPDATE questions SET status = 'withdrawn', lapsed_doc = approved_doc, approved_doc = NULL WHERE task_id = 'demo.1' AND kind = 'pr-body'");
  assert.deepEqual(line(e).map((l) => l.split(':')[0]), ['demo.2']);
  e.cb('merge', 'first', 'demo.2');
  assert.equal(rows<{ p: number }>(e, "SELECT merge_place AS p FROM tasks WHERE id = 'demo.1'")[0]!.p, 2, 'a move keeps the place of one that is out');
  exec(e, "UPDATE questions SET status = 'answered', approved_doc = lapsed_doc, lapsed_doc = NULL WHERE task_id = 'demo.1' AND kind = 'pr-body'");
  assert.deepEqual(line(e).map((l) => l.split(':')[0]), ['demo.2', 'demo.1']);
});

runOnTwo();
