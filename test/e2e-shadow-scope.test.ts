// The shadow review asks only about predictions made while delivery was off:
// one initiative delivering and one in shadow, --all for both, and a
// prediction made before delivery turned on that stays listed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup } from './helpers.ts';

test('shadow list and review show predictions made while delivery was off, say how many others are hidden, and --all includes them', (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {});
  // live delivers from the start; demo starts in shadow mode.
  basicInitiative(e, { id: 'demo', profileDir: prof });
  e.cb('initiative', 'add', 'live', '--client', 'acme', '--name', 'Live', '--repo', e.repo);
  e.cb('task', 'add', 'live', '--repo', e.repo, '--branch', 'feat/live', '--title', 'Task of live');
  e.cb('delivery', 'on', 'live');
  for (const task of ['demo.1', 'live.1']) {
    e.cb('assign', task, '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', prof);
    e.cb('assign', task, '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'codex', '--profile', prof);
  }
  e.cb('tick');
  e.git('checkout', '-qb', 'feat/live');
  e.git('commit', '-q', '--allow-empty', '-m', 'live work');
  e.cb('submit', '--task', 'live.1', '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'demo work');
  e.cb('submit', '--task', 'demo.1', '--revision', 'HEAD', '--as', 'claude-author');
  e.cb('tick');
  e.git('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', '--verdict', 'findings', '-m', 'Findings\n1. x');
  e.cb('tick');
  // demo turns delivery on: what it predicts from now on is delivered and seen.
  e.cb('delivery', 'on', 'demo');
  e.git('review-note', '--as', 'claude-author', '--role', 'author', '--replies-to', '1', '-m', 'fixed');
  e.cb('tick');

  const preds = rows<{ id: number; task_id: string; next: string; delivery: number }>(e, 'SELECT id, task_id, next, delivery FROM predictions ORDER BY task_id, id');
  assert.deepEqual(preds.map((p) => `${p.task_id}:${p.next}:${p.delivery}`), [
    'demo.1:author:0', 'demo.1:reviewer:0', 'demo.1:author:0', 'demo.1:reviewer:1',
    'live.1:author:1', 'live.1:reviewer:1',
  ]);
  const demo = preds.filter((p) => p.task_id === 'demo.1').map((p) => p.id);
  const live = preds.filter((p) => p.task_id === 'live.1').map((p) => p.id);

  // By default: demo.1's three shadow-mode predictions, including the one made just before delivery turned on.
  const list = e.cb('shadow', 'list');
  assert.deepEqual([...list.matchAll(/^P(\d+) /gm)].map((m) => Number(m[1])), demo.slice(0, 3));
  // live.1's first prediction can be judged; demo.1's last one has not played out yet.
  assert.match(list, /\nNot shown: 1 unjudged prediction made while delivery was on\. To judge it too: callboard shadow list --all\n?$/);
  const next = e.cb('shadow', 'review', '--next');
  assert.match(next, /^\n=== demo\.1 "Task of demo": 3 predictions to judge, in order \(made while delivery was off; it is on now\) ===\n/);
  assert.match(next, /2 more after this one\./);
  assert.doesNotMatch(next, /live\.1/);
  assert.match(next, /Not shown: 1 unjudged prediction made while delivery was on\. To judge it too: callboard shadow review --all/);

  // --all: both initiatives, and the delivery-on predictions say so.
  const every = e.cb('shadow', 'list', '--all');
  assert.deepEqual([...every.matchAll(/^P(\d+) /gm)].map((m) => Number(m[1])), [...demo, ...live]);
  assert.match(every, new RegExp(`^P${live[0]} .*\\(delivery on\\)$`, 'm'));
  assert.doesNotMatch(every, /Not shown/);
  const nextAll = e.cb('shadow', 'review', '--all', '--next');
  assert.match(nextAll, /3 more after this one\./);
  assert.match(nextAll, new RegExp(`Not asked yet, because the predicted step has not happened: P${demo[3]} \\(demo\\.1\\), P${live[1]} \\(live\\.1\\)\\.`));
  assert.doesNotMatch(nextAll, /Not shown/);
  // One task, scoped the same way.
  assert.match(e.cb('shadow', 'review', 'live.1'), /^No unmarked predictions made while delivery was off\. Use --marked to revisit marked ones\.\nNot shown: 1 unjudged prediction/);

  // Once the shadow-mode ones are judged, the empty review says what it left out.
  for (const id of demo.slice(0, 3)) e.cb('shadow', 'mark', `P${id}`, 'right');
  const done = e.cb('shadow', 'review');
  assert.match(done, /^No unmarked predictions made while delivery was off\. Use --marked to revisit marked ones\.\n/);
  assert.match(done, /Not shown: 1 unjudged prediction made while delivery was on\. To judge it too: callboard shadow review --all/);
  // The review with --all judges the delivery-on one.
  const judged = e.cbIn('y\n', {}, 'shadow', 'review', '--all');
  assert.match(judged.out, new RegExp(`=== live\\.1 "Task of live": 1 prediction to judge, in order \\(delivery on\\) ===\\n\\nP${live[0]} `));
  assert.match(judged.out, /Marked 1 \(1 right, 0 wrong\)/);

  // The report counts every marked prediction, whatever the delivery when it was made.
  const report = e.cb('shadow', 'report');
  assert.match(report, /^demo\.1: 4 predictions, 3 right, 0 wrong, 1 unmarked/m);
  assert.match(report, /^live\.1: 2 predictions, 1 right, 0 wrong, 1 unmarked/m);
});
