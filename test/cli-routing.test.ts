// Which converged changes get a read (src/route.ts), against a real
// repository: what it declares, the tasks beside this one, and what the
// reviewer said. The rules themselves are in test/routing.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adviceWorld, type AdviceWorld } from './advice.ts';
import { sampled } from '../src/core/routing.ts';
import { rows } from './helpers.ts';

const DECL = JSON.stringify({
  quick: 'true', classes: [],
  advisor: { read: [{ name: 'the database', paths: ['db.ts'] }], skip: [{ name: 'docs', paths: ['**/*.md'] }] },
});
/** Its session waits for memory: due, or given to one that has not started. */
const coming = (w: AdviceWorld) => ['queued', 'briefing'].includes(w.briefing()!.status);
const seed = { 'check-scope.json': DECL };

test('the seeds\' task is not one of those read anyway', () => assert.equal(sampled('demo.1'), false));

test('a change of a kind the repository skips gets no read: the question opens at once, saying why, and briefing ask still gets one', async (t) => {
  const w = await adviceWorld(t, { seed });
  assert.equal(w.briefing()!.status, 'skipped');
  assert.equal(w.question().status, 'open');
  assert.equal(w.looks().length, 0);
  assert.match(w.e.cb('attention'), /No briefing: it changes only docs\. To have one: callboard briefing ask demo\.1/);
  assert.match(w.e.cb('briefing', 'ask', w.task), /the advisor briefs you on round 1/);
  w.e.cb('tick');
  assert.equal(w.question().status, 'open', 'an open question does not wait again');
  assert.ok(coming(w));
});

test('a skipped change whose text gives a figure gets a look alone, for which the question waits', async (t) => {
  const w = await adviceWorld(t, { seed, ask: false });
  const q = w.ask('## TL;DR\nIt starts 40% faster.\n');
  assert.equal(w.briefing()!.status, 'skipped');
  assert.equal(w.question(q).status, 'waiting');
  const k = w.look('- [overstated] "40% faster": one run.');
  assert.match(w.toAuthor()[0]!.prompt, new RegExp(`K${k}\\.1`));
  w.settle(`K${k}.1 kept: it was three runs`);
  assert.equal(w.question(q).status, 'open');
});

test('a skipped change that grew into one the repository wants read is read then', async (t) => {
  const w = await adviceWorld(t, { seed });
  w.s.commit('db.ts', 'export {};\n');
  w.s.submit();
  w.s.review('converged');
  const b = w.briefing()!;
  assert.equal(b.round, 2);
  assert.ok(coming(w));
  assert.equal(b.why, 'it changes db.ts (the database)');
  assert.equal(w.question().status, 'waiting');
});

test('the declaration at the merge base counts, not the change\'s own', async (t) => {
  const w = await adviceWorld(t, { files: { 'check-scope.json': DECL, 'draft.md': 'v1\n' } });
  assert.ok(coming(w));
});

test('the reviewer\'s second opinion decides where no rule does, and the review request asks for it', async (t) => {
  const w = await adviceWorld(t, { review: 'Nothing actionable.\n\nSecond opinion: no, it renames one file' });
  assert.equal(w.briefing()!.status, 'skipped');
  assert.match(w.briefing()!.why!, /sees no need of a second opinion: it renames one file/);
  const [h] = rows<{ prompt: string }>(w.e, "SELECT prompt FROM handoffs WHERE task_id = ? AND to_participant = ? ORDER BY id LIMIT 1", w.task, `${w.task}.reviewer`);
  assert.match(h!.prompt, /Second opinion: yes, <why>/);
  assert.match(h!.prompt, /callboard idea propose/);
});

test('a skipped change picked as the sample is read, and says so', async (t) => {
  const w = await adviceWorld(t, { seed, ask: false });
  // The same convergence judged for a task whose ID the sample picks.
  const id = Array.from({ length: 50 }, (_, i) => `demo.${i + 1}`).find(sampled)!;
  assert.ok(id);
  w.sql('DELETE FROM briefings');
  const { decideRoute } = await import('../src/route.ts');
  const { openDb } = await import('../src/db.ts');
  const { q } = await import('../src/store.ts');
  const db = openDb(`${w.e.home}/callboard.db`);
  try {
    const task = q.task(db, w.task)!;
    const at = { commit: w.e.git('rev-parse', w.s.branch), findings: 0, round: '' };
    assert.equal(decideRoute(db, task, at).go, 'skip');
    const r = decideRoute(db, { ...task, id }, at);
    assert.deepEqual([r.go, r.sampled], ['read', true]);
  } finally {
    db.close();
  }
});

test('advisor every reads each change, and off reads none and holds nothing', async (t) => {
  const w = await adviceWorld(t, { seed, ask: false });
  w.sql('DELETE FROM briefings');
  w.e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'every');
  w.e.cb('tick');
  assert.ok(coming(w));
  w.sql('DELETE FROM briefings');
  w.e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'off');
  w.e.cb('tick');
  assert.equal(w.briefing()!.status, 'off');
  assert.equal(w.question(w.ask('## TL;DR\nx 40% y\n')).status, 'open');
});
