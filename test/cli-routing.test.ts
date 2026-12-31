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
    // The sample ends at 20 of the workspace: read, or on their way, so that it never reads more. One that failed takes no place, nor does an earlier round of this very task.
    const route = () => decideRoute(db, { ...task, id }, at);
    const others = (n: number, status: string) => {
      const t = `demo.${1000 + n}`;
      w.sql("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES (?, 'demo', ?, ?, '', '2026-12-01T09:00:00.000Z')", t, w.e.repo, `feat/${n}`);
      w.sql("INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at, sampled) VALUES (?, 1, 'c', 'acme', ?, '2026-12-01T09:00:00.000Z', 1)", t, status);
    };
    for (let n = 0; n < 18; n++) others(n, 'written');
    others(18, 'queued');
    others(19, 'failed');
    assert.equal(route().sampled, true, '19 so far');
    others(20, 'briefing');
    assert.deepEqual([route().go, route().sampled, route().why], ['skip', false, 'it changes only docs']);
    assert.equal(decideRoute(db, { ...task, id: 'demo.1000' }, at).sampled, sampled('demo.1000'), 'its own place is not taken by itself');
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

test('a sampled read that failed and that the developer asks for again is theirs, not the sample\'s, whose place another may have', async (t) => {
  const w = await adviceWorld(t, { seed, ask: false });
  w.sql("UPDATE briefings SET status = 'failed', reason = 'its session failed', sampled = 1, why = 'one skipped change in five is read anyway'");
  w.e.cb('briefing', 'ask', w.task);
  const b = w.briefing()!;
  assert.ok(coming(w));
  assert.deepEqual([b.sampled, b.why], [0, 'you asked for it']);
  // 20 others were read meanwhile, one of them in its place: they are the sample, and this one displaces none.
  for (let n = 0; n < 20; n++) {
    w.sql("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at) VALUES (?, 'demo', ?, ?, '', '2026-12-01', '2026-12-02')", `demo.${1000 + n}`, w.e.repo, `feat/${n}`);
    w.sql("INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at, written_at, sampled, disagrees) VALUES (?, 1, 'c', 'acme', 'written', '2026-12-01', '2099-01-01', 1, 0)", `demo.${1000 + n}`);
  }
  w.brief('## Where I disagree\n- Three tries is too few. `draft.md:1`\n');
  w.sql("UPDATE briefings SET written_at = '2026-12-01' WHERE sampled = 1");
  const out = w.e.cb('advisor', 'briefings');
  assert.match(out, /20 changes that the rules skip were read as a sample/);
  assert.match(out, /It held something against 0 of the 20/);
});
