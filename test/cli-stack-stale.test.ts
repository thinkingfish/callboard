// What this repository says of a merge that GitHub does not: a copy of the
// base from elsewhere, which a failed fetch leaves in place, and a PR merged
// into another branch than its task's base (test/stack.ts sets the stack up).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onTwo, promptsOf, runOnTwo, stack, type Stack } from './stack.ts';
import { rows } from './helpers.ts';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
const standsOn = (s: Stack) => rows<{ on_task: string | null }>(s.e, "SELECT on_task FROM stack_moves WHERE task_id = 'demo.2' ORDER BY id DESC LIMIT 1")[0]?.on_task;
/** origin/main is as another repository had it, and origin answers no fetch. */
const stale = (s: Stack) => {
  s.e.git('update-ref', 'refs/remotes/origin/main', 'feat/demo');
  s.fetches(false);
};

test('with drafts off, a merge that only an old copy of the base shows moves nothing, and publishes nothing', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  const a = s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const q = b.askPrBody().id;
  stale(s);
  s.e.cb('answer', `Q${q}`, '--approve');
  ticks(s);
  assert.equal(standsOn(s), 'demo.1');
  assert.equal(s.there('feat/two'), null);
  s.fetches(true);
  ticks(s);
  assert.equal(standsOn(s), 'demo.1');
  assert.equal(s.there('feat/two'), null);
  // Once demo.1 is published, demo.2 goes too.
  s.e.cb('answer', `Q${a.askPrBody().id}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
});

test('a task that started from an old copy of the base publishes no work of the one it depends on', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  stale(s);
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  s.e.cb('answer', `Q${b.askPrBody().id}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.match(s.e.cb('log', 'demo.2'), /feat\/two is not published yet: GitHub does not have what it builds on/);
  s.fetches(true);
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.equal(standsOn(s), 'demo.1');
});

test('a task whose link is cleared while origin answers no fetch is not taken to stand on the base', (t) => {
  const s = stack(t, 2, { drafts: 'off' });
  s.start(1).converge({ files: [{ file: 'one.md', text: 'not public\n' }] });
  const b = s.start(2).converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const q = b.askPrBody().id;
  stale(s);
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  s.e.cb('answer', `Q${q}`, '--approve');
  ticks(s);
  assert.equal(s.there('feat/two'), null);
  assert.equal(standsOn(s), 'demo.1');
  s.fetches(true);
  ticks(s);
  assert.equal(standsOn(s), null);
  assert.equal(promptsOf(s.e, 'demo.2', 'restack').length, 1);
  assert.equal(s.there('feat/two'), null);
});

/** GitHub merged demo.1's PR into release, and main is as it was. */
const mergedElsewhere = (s: Stack) => s.gh.set(7, { state: 'MERGED', baseRefName: 'release', mergedAt: new Date().toISOString(), mergeCommit: { oid: s.there('feat/demo') }, headRefOid: s.there('feat/demo') });

test('a task whose PR was merged into another branch than its base lets nothing that waits for it start', (t) => {
  const s = stack(t, 2);
  s.start(1).converge({ files: [{ file: 'one.md', text: '1\n' }] });
  mergedElsewhere(s);
  ticks(s);
  assert.match(s.e.cb('status', 'demo.2'), /waits for demo\.1's work to reach main/);
  assert.ok(!s.ready().includes('demo.2'));
  assert.match(s.e.cb('attention'), /\[stack\][\s\S]*PR #7 of demo\.1 was merged into release, and not into main[\s\S]*demo\.2 waits[\s\S]*callboard task after demo\.2 --clear demo\.1/);
  // Without anyone above, it closes as any merged task does.
  s.e.cb('task', 'after', 'demo.2', '--clear', 'demo.1');
  ticks(s);
  assert.doesNotMatch(s.e.cb('attention'), /was merged into release/);
});

onTwo('nor does it move the PR of one that builds on it', (s) => {
  mergedElsewhere(s);
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'feat/demo');
  assert.match(s.e.cb('status', 'demo.2'), /Not to merge yet/);
  assert.equal(standsOn(s), 'demo.1');
});

runOnTwo();
