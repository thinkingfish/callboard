// Solo tasks without tmux: the prediction, the template rules, the worker
// briefing, and the migration of pushed [done] keys to [converged].
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { predict, predictionKey, type Assigned } from '../src/core/predict.ts';
import { briefing } from '../src/core/prompts.ts';
import { resolvePrefs } from '../src/core/prefs.ts';
import { openDb } from '../src/db.ts';
import { getTemplate, listTemplates, saveTemplate, shapeOf } from '../src/launch.ts';
import { all } from '../src/store.ts';

const worker: Assigned = { participantId: 't.worker', agentName: 'claude-worker', profile: '/p/claude', harness: 'claude' };
const base = { solo: true, worker, report: null, rounds: [], author: null, reviewer: null, submission: null, openQuestions: [] };

test('a solo worker is working until it signals done', () => {
  const p = predict(base);
  assert.equal(p.next, 'worker');
  assert.ok(p.next === 'worker' && p.trigger === null && p.target?.agentName === 'claude-worker');
  assert.equal(predictionKey(p), 'worker|working|claude-worker|/p/claude');
});

test('an open question holds a solo task on the developer, even after done', () => {
  const q = [{ id: 3, text: 'Install over the running binary?' }];
  for (const report of [null, { id: 1, at: '2026-11-29T00:00:00Z', outcome: 'done' as const }]) {
    const p = predict({ ...base, report, openQuestions: q });
    assert.ok(p.next === 'waiting-on-yao' && p.why === 'question', JSON.stringify(p));
  }
});

test('a report finishes a solo task, whatever its outcome; a missing worker is the missing-role hold', () => {
  const p = predict({ ...base, report: { id: 2, at: '2026-11-29T00:00:00Z', outcome: 'done' } });
  assert.ok(p.next === 'finished' && p.report.id === 2);
  assert.equal(predictionKey(p), 'finished|R2');
  assert.match(p.reason, /the worker signalled done with report R2/);
  const nogo = predict({ ...base, report: { id: 3, at: '2026-11-29T00:00:00Z', outcome: 'no-go' } });
  assert.ok(nogo.next === 'finished' && nogo.report.outcome === 'no-go');
  assert.equal(predictionKey(nogo), 'finished|R3');
  assert.match(nogo.reason, /the worker reported no-go with report R3/);
  // A planned worker whose session has not started is planned, not working.
  assert.equal(predict({ ...base, started: false }).next, 'planned');
  assert.equal(predict({ ...base, started: true }).next, 'worker');
  const none = predict({ ...base, worker: null });
  assert.ok(none.next === 'waiting-on-yao' && none.why === 'missing-role');
  assert.match(none.reason, /no worker/);
});

test('templates declare their roles: pair and solo are built in; a template never mixes shapes', () => {
  const db = openDb(':memory:');
  assert.equal(shapeOf(getTemplate(db, 'pair')), 'pair');
  assert.deepEqual(getTemplate(db, 'solo'), { worker: { harness: 'claude', model: '', permission: '' } });
  saveTemplate(db, 'fakesolo', { worker: { harness: 'fake', model: 'm', permission: '' } });
  assert.deepEqual(listTemplates(db).map((t) => `${t.name}:${shapeOf(t.template)}`), ['pair:pair', 'solo:solo', 'fakesolo:solo']);
  const spec = { harness: 'fake' as const, model: '', permission: '' };
  assert.throws(() => saveTemplate(db, 'mixed', { author: spec, reviewer: spec, worker: spec }), /either a worker, or an author and a reviewer/);
  assert.throws(() => saveTemplate(db, 'half', { author: spec }), /pair template needs a reviewer/);
  assert.throws(() => saveTemplate(db, 'solo', { author: spec, reviewer: spec }), /solo is built in as a solo template/);
  assert.throws(() => saveTemplate(db, 'pair', { worker: spec }), /pair is built in as a pair template/);
  saveTemplate(db, 'solo', { worker: { ...spec, model: 'x' } });
  assert.equal(getTemplate(db, 'solo').worker?.model, 'x');
});

test('the worker briefing names the signals, the developer preferences, the report contract, and the guardrails, and no review', () => {
  const text = briefing(
    { taskId: 'ops.2', title: 'Refresh skills-mcp', initiative: 'Ops', goal: '', branch: 'chore/refresh', base: 'origin/main', brief: 'Build from origin/main and install.', prefs: resolvePrefs([]) },
    { role: 'worker', agentName: 'claude-worker', worktree: '/r/.callboard-worktrees/chore-refresh-worker', context: [] },
  );
  assert.match(text, /^You are the worker on Callboard task ops\.2 \("Refresh skills-mcp"\)/);
  assert.match(text, /Task:\nBuild from origin\/main and install\./);
  assert.match(text, /callboard done --task ops\.2 --note-file <file>/);
  assert.match(text, /callboard done --task ops\.2 --outcome no-go --note-file <file>/);
  assert.match(text, /first line states the result in one sentence/);
  assert.match(text, /What you did, with the commits, paths, and hashes where they apply/);
  assert.match(text, /"Run": you ran it and observed the result yourself/);
  assert.match(text, /"Reported": someone or something else claims it, such as a reviewer's result, a tool's claim/);
  assert.match(text, /What you did not do, and why/);
  assert.match(text, /For a no-go: the mechanism, meaning what failed and why, and what would reopen the chore/);
  assert.match(text, /list only the skills you actually invoked/);
  assert.match(text, /Mark a skill \(beta\) when its own text says it is beta/);
  assert.match(text, /concrete friction \(what was asked, which instruction misfired, what you did instead\) or a confirmation \(a default that held\)/);
  assert.match(text, /The pr-guide skill is beta/);
  // The preferences section and the report contract both appear, the preferences first.
  const prefs = text.indexOf('Developer preferences (set by the developer for this task):');
  assert.ok(prefs > 0 && prefs < text.indexOf("The report's first line"), 'Developer preferences, then the report contract');
  assert.match(text, /callboard ask --task ops\.2/);
  assert.match(text, /Never open a pull request, and never push to a branch someone else is using/);
  assert.match(text, /Anything that leaves this machine \(a push, a publish, a message\) needs callboard ask/);
  assert.match(text, /leave their uncommitted changes alone/);
  assert.match(text, /Do not stop or kill processes this task did not start/);
  assert.doesNotMatch(text, /review-note|review-exchange/);
});

test('pushed [done] keys become [converged] keys, so nothing is pushed twice', () => {
  const path = join(mkdtempSync(join(tmpdir(), 'cb-migrate-')), 'callboard.db');
  openDb(path).close();
  const raw = new DatabaseSync(path);
  raw.prepare("INSERT INTO notified (key, kind, task_id, at, how) VALUES ('done:demo.1:3', 'done', 'demo.1', 't', 'pushed'), ('decision:Q1', 'decision', 'demo.1', 't', 'pushed')").run();
  raw.close();
  const db = openDb(path);
  assert.deepEqual(all<{ key: string; kind: string }>(db, 'SELECT key, kind FROM notified ORDER BY key').map((r) => `${r.key} ${r.kind}`),
    ['converged:demo.1:3 converged', 'decision:Q1 decision']);
  db.close();
  openDb(path).close(); // Idempotent.
});
