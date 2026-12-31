// The daily digest, with no session: once a workspace's digest.at passes,
// Callboard writes one digest of what merged or closed since the last cut,
// each task with its PR, the change in brief, and what its briefing says, and attention lists it
// until the developer reads or skips it. From it the developer records
// whether several docs tasks' docs helped, in one step. The window rules
// (quiet days, the writer's wait, drift) are in digest.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clockText } from '../src/clock.ts';
import { shortBriefing } from './briefing-fixtures.ts';
import { advance, basicInitiative, clockNow, fakeGh, rows, seededConverged, setup, type Env } from './helpers.ts';

const HOUR = 60 * 60_000;

const BRIEFING = shortBriefing({ disagree: '- Three tries is too few for a cold start. `draft.md:1`' });

/** Moves the test's clock to the next 17:00 UTC: an hour before the digest's cut at 18:00 UTC. */
function beforeCut(e: Env): void {
  const now = clockNow(e);
  const day = new Date(now);
  let target = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 17, 0);
  if (target <= now + 60_000) target += 24 * HOUR;
  advance(e, target - now);
}

/** demo.1 converged with a written briefing, its PR opened by Callboard, acknowledged, merged, and closed by the watcher. */
async function mergedAndClosed(e: Env): Promise<void> {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  seededConverged(e, { task, prBody: true });
  const commit = e.git('rev-parse', 'feat/demo');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare(`INSERT INTO briefings (task_id, round, commit_sha, client, status, text, created_at, written_at, disagrees, bigger, words)
    VALUES (?, 1, ?, 'acme', 'written', ?, '2026-12-01T09:00:00.000Z', '2026-12-01T09:30:00.000Z', 1, 0, 12)
    ON CONFLICT (task_id, round) DO UPDATE SET status = 'written', reason = NULL, text = excluded.text, written_at = excluded.written_at, disagrees = 1, bigger = 0, words = 12`).run(task, commit, BRIEFING);
  db.close();
  await e.tickUntil('the PR-body question', () => rows(e, "SELECT 1 FROM questions WHERE kind = 'pr-body' AND status = 'open'").length === 1);
  e.cb('answer', `Q${rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0]!.id}`, '--approve');
  await e.tickUntil('the PR opened', () => rows(e, 'SELECT 1 FROM prs WHERE head_oid IS NOT NULL').length === 1);
  e.cb('ack', task);
  gh.pr(7, { state: 'MERGED', head: commit, mergeCommit: 'a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5' });
  await e.tickUntil('the task closed', () => rows(e, 'SELECT 1 FROM tasks WHERE id = ? AND closed_at IS NOT NULL', task).length === 1);
}

const digestItem = (e: Env) => /\[digest\][^\n]*\n((?: {3}[^\n]*\n?)*)/.exec(e.cb('attention'))?.[1]?.replace(/\n\s+/g, ' ').trim() ?? '';

test("the day's digest lists the day's merged tasks, each with its PR and its briefing in brief, and attention lists it until it is read", async (t) => {
  const e = setup(t);
  beforeCut(e);
  await mergedAndClosed(e);
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM digests').length, 0, 'no digest before the cut');
  advance(e, 2 * HOUR);
  e.cb('tick');
  const item = digestItem(e);
  assert.match(item, /Your digest for workspace acme for \d{4}-\d{2}-\d{2}: 1 task merged or closed, 1 briefing with something for your judgment/);
  assert.match(item, /→ callboard digest show D1/);
  const shown = e.cb('digest', 'show', 'D1');
  assert.match(shown, /^Digest D1 for workspace acme, \d{4}-\d{2}-\d{2}/);
  assert.match(shown, /demo\.1 .* merged and closed: PR #7 https:\/\/github\.com\/acme\/demo\/pull\/7/);
  assert.match(shown, /\n {4}The change on feat\/demo\.\n/, "in brief: the approved PR text's TL;DR");
  assert.match(shown, /Left for your judgment:\n {2}demo\.1:\n {4}- Where the advisor disagrees:\n {6}- Three tries is too few for a cold start\. `draft\.md:1`/, 'what the briefing says');
  assert.doesNotMatch(e.cb('attention'), /\[digest\]/, 'read, it leaves attention');
  // The next cut has nothing new: no digest, nothing in attention.
  advance(e, 24 * HOUR);
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM digests').length, 1);
});

test('from the digest the developer records whether several docs tasks helped in one step, or skips it', async (t) => {
  const e = setup(t);
  beforeCut(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("INSERT INTO settings (key, value) VALUES ('template:plaindocs', ?)").run(JSON.stringify({ author: { harness: 'fake', model: '', permission: '' }, reviewer: { harness: 'fake', model: '', permission: '' }, docs: true }));
  const at = new Date(clockNow(e)).toISOString();
  for (const [id, template] of [['demo.2', 'plaindocs'], ['demo.3', 'plaindocs'], ['demo.4', null]] as const) {
    db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at, outcome, template) VALUES (?, 'demo', ?, ?, ?, ?, ?, 'converged', ?)")
      .run(id, e.repo, `feat/${id}`, `Task ${id}`, at, at, template);
    db.prepare('INSERT INTO docs_converged (task_id, round, at) VALUES (?, 2, ?)').run(id, at);
  }
  db.close();
  advance(e, 2 * HOUR);
  e.cb('tick');
  const shown = e.cb('digest', 'show', 'D1');
  assert.match(shown, /demo\.2 .*closed/);
  assert.match(shown, /Did the docs help\? callboard digest helped D1 demo\.2=yes\|partly\|no demo\.3=yes\|partly\|no/);

  // Nothing is recorded when one of them cannot be.
  for (const [arg, why] of [['demo.9=yes', /demo\.9 is not in D1/], ['demo.4=yes', /demo\.4 is not a docs task/], ['demo.2=maybe', /demo\.2=maybe: say yes, partly, or no/]] as const) {
    const r = e.cbRaw({}, 'digest', 'helped', 'D1', 'demo.2=no', arg);
    assert.notEqual(r.status, 0);
    assert.match(r.out, why);
  }
  assert.equal(rows(e, 'SELECT 1 FROM docs_reads').length, 0);
  assert.match(e.cb('digest', 'helped', 'D1', 'demo.2=yes', 'demo.3=partly'), /recorded 2 reads/);
  assert.deepEqual(rows<{ task_id: string; round: number; helped: string }>(e, 'SELECT task_id, round, helped FROM docs_reads ORDER BY task_id').map((r) => ({ ...r })),
    [{ task_id: 'demo.2', round: 2, helped: 'yes' }, { task_id: 'demo.3', round: 2, helped: 'partly' }]);
  assert.ok(e.cbRaw({}, 'digest', 'helped', 'D1', 'demo.2=no', '--as', 'lead').status !== 0, "a delegate never records the developer's read");
  assert.match(e.cb('digest', 'show', 'D1'), /demo\.2 [^\n]*\n {4}Docs for its readers; you said the docs helped: yes/);
});

test('a digest the developer skips leaves attention unread', async (t) => {
  const e = setup(t);
  beforeCut(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at, outcome) VALUES ('demo.2', 'demo', ?, 'feat/x', 'X', ?, ?, 'abandoned')").run(e.repo, at, at);
  db.close();
  advance(e, 2 * HOUR);
  e.cb('tick');
  assert.match(digestItem(e), /1 task merged or closed/);
  assert.match(e.cb('digest', 'skip', 'D1'), /D1: skipped/);
  assert.doesNotMatch(e.cb('attention'), /\[digest\]/);
  assert.match(e.cb('digest', 'list', '--workspace', 'acme'), /D1 +\d{4}-\d{2}-\d{2} +1 task +skipped/);
});

test("a test that is not about the digest gets none, though its clock crosses the default digest.at, 18:00 in the machine's zone", (t) => {
  const e = setup(t);
  // Frozen at the next 17:59: the crossing is the test's own advance, whatever time the run starts at.
  const start = new Date(clockNow(e));
  start.setHours(17, 59, 0, 0);
  if (start.getTime() < clockNow(e)) start.setDate(start.getDate() + 1);
  writeFileSync(e.clock!, clockText({ offset: 0, frozenAt: start.getTime() }));
  const { task } = seededConverged(e);
  // As real time does: a digest's window leaves out the very instant it starts, here the home's making.
  advance(e, 10_000);
  e.cb('close', task);
  advance(e, 5 * 60_000);
  e.cb('tick');
  assert.match(e.cb('attention'), /^Nothing needs your attention/);
  assert.equal(rows(e, 'SELECT 1 FROM digests').length, 0);
});

test('the digest counts the changes the advisor did not read, each with why, and says what a skipped one it read anyway showed', (t) => {
  const e = setup(t);
  beforeCut(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  const at = new Date(clockNow(e)).toISOString();
  for (const [id, status, reason, sampled, disagrees] of [['demo.2', 'skipped', 'it changes only docs', 0, null], ['demo.3', 'written', null, 1, 1], ['demo.4', 'written', null, 0, 0]] as const) {
    db.prepare("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at, closed_at, outcome) VALUES (?, 'demo', ?, ?, ?, ?, ?, 'converged')").run(id, e.repo, `feat/${id}`, `Task ${id}`, at, at);
    db.prepare("INSERT INTO briefings (task_id, round, commit_sha, client, status, reason, created_at, sampled, disagrees, bigger) VALUES (?, 1, 'c1', 'acme', ?, ?, ?, ?, ?, 0)").run(id, status, reason, at, sampled, disagrees);
  }
  db.close();
  advance(e, 2 * HOUR);
  e.cb('tick');
  const shown = e.cb('digest', 'show', 'D1');
  assert.match(shown, /The advisor did not read 1 change, by its rules, and read 1 more that they skip, as a sample:\n {2}demo\.2: it changes only docs\n {2}demo\.3, read anyway: it disagreed\n/);
  assert.doesNotMatch(shown, /demo\.4: |demo\.4, read anyway/);
});

type Sampled = 'clean' | 'fixed' | 'kept' | 'fixing' | 'unanswered' | 'unasked' | 'late' | 'text';

/** A workspace whose sampled reads a test writes one by one, each with what came of it. */
function sampleWorld(t: Parameters<typeof setup>[0]) {
  const e = setup(t);
  beforeCut(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'digest.at', '18:00 UTC');
  const head = e.git('rev-parse', 'HEAD');
  const sql = (text: string, ...args: (string | number | null)[]) => {
    const db = new DatabaseSync(join(e.home, 'callboard.db'));
    try {
      return Number(db.prepare(text).run(...args).lastInsertRowid);
    } finally {
      db.close();
    }
  };
  let n = 100;
  /** One more read, as what came of it says; its task's ID. */
  const add = (what: Sampled): string => {
    const [id, at] = [`demo.${n++}`, new Date(clockNow(e)).toISOString()];
    sql("INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES (?, 'demo', ?, ?, 'A task', ?)", id, e.repo, `feat/${id}`, at);
    sql("INSERT INTO briefings (task_id, round, commit_sha, client, status, created_at, written_at, sampled, disagrees, bigger) VALUES (?, 1, 'c1', 'acme', 'written', ?, ?, 1, ?, 0)", id, at, at, Number(['fixed', 'kept', 'fixing'].includes(what)));
    if (what === 'unasked') return id;
    const over = { clean: 'read', late: 'late', fixed: 'checked', kept: 'answered', text: 'checked', fixing: null, unanswered: null }[what];
    const q = sql("INSERT INTO questions (task_id, kind, text, status, created_at, advice, advice_closed) VALUES (?, 'pr-body', 'Approve?', ?, ?, ?, ?)", id, over ? 'open' : 'waiting', at, over, at);
    if (what === 'late') sql("INSERT INTO advisor_checks (client, question_id, task_id, version, status, requested_at, purpose, findings, count) VALUES ('acme', ?, ?, 1, 'findings', ?, 'look', '- [wrong] x', 1)", q, id, at);
    const kept = { fixed: 0, fixing: 0, text: 0, kept: 1, unanswered: null }[what as string];
    if (kept !== undefined) {
      sql("INSERT INTO advisor_points (name, task_id, question_id, commit_sha, text, sent_at, kept, fix_commit, fix_text, answer, fixed_at) VALUES (?, ?, ?, 'c1', 'A point.', ?, ?, ?, ?, 'so', ?)",
        `${what === 'unanswered' || what === 'text' ? 'K' : 'B'}${n}.1`, id, q, at, kept, ['fixed', 'fixing'].includes(what) ? head : null, Number(what === 'text'), what === 'fixed' ? at : null);
    }
    return id;
  };
  const cut = () => {
    advance(e, 24 * HOUR);
    e.cb('tick');
    return rows<{ id: number }>(e, 'SELECT id FROM digests ORDER BY id').length;
  };
  return { e, sql, add, cut, head };
}

test('once 20 skipped changes were read as the sample, one digest says that it ended, what they showed, and what to decide', (t) => {
  const { e, add, cut } = sampleWorld(t);
  for (const what of ['fixed', 'kept', 'text', 'late'] as const) add(what);
  for (let n = 4; n < 19; n++) add('clean');
  assert.equal(cut(), 0, '19 are not enough, and nothing else happened');
  add('clean');
  assert.equal(cut(), 1);
  assert.match(e.cb('attention'), /the advisor's sample ended/);
  const shown = e.cb('digest', 'show', 'D1');
  assert.match(shown, /The advisor's sample of skipped changes has ended:\n {2}It read 20 changes that its rules skip, one in 5\. From now on it reads none of them\.\n/);
  assert.match(shown, /It held something against 4 of the 20, and the author changed code for it in 1\. Up to 4, 1 in 5, the rules hold\.\n {2}demo\.100: it disagreed; the author fixed 1 and kept 0\n {2}demo\.101: it disagreed; the author fixed 0 and kept 1\n {2}demo\.102: it held something against the PR's text; [^\n]*\n {2}demo\.103: it held something against the PR's text; 1 finding on the PR's text went to you, not to the author\n/);
  assert.match(shown, /callboard pref set --workspace acme advisor every/);
  assert.match(shown, /check-scope\.json/);
  assert.match(e.cb('advisor', 'briefings'), /20 changes that the rules skip were read as a sample, one in 5\. The sample has ended/);
  add('clean');
  assert.equal(cut(), 1, 'told once');
});

test('while outcomes that could change the verdict are open, the digest gives none, and callboard advisor briefings gives it once they are settled', (t) => {
  const { e, sql, add, cut, head } = sampleWorld(t);
  for (let n = 0; n < 4; n++) add('fixed');
  const fifth = add('fixing');
  for (let n = 5; n < 20; n++) add('clean');
  assert.equal(cut(), 1);
  const first = e.cb('digest', 'show', 'D1');
  assert.match(first, /changed code for it in 4\. 1 more is not settled, so it is too early to say whether the rules hold\. How it stands now: callboard advisor briefings --workspace acme\n/);
  assert.doesNotMatch(first, /the rules hold\. *\n|the rules miss/);
  // Its commit comes, and a pass counts it (answersIn).
  sql('UPDATE questions SET commit_sha = ? WHERE task_id = ?', head, fifth);
  sql('UPDATE advisor_points SET fixed_at = sent_at WHERE task_id = ?', fifth);
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /changed code for it in 5\. More than 4, 1 in 5, means that the rules miss something\./);
  assert.equal(cut(), 1, 'the digest still tells it once');
});

test('an outcome is open while the author can still change code for a point: unanswered, or with no question asked yet; not once the task closed', (t) => {
  const { e, sql, add, cut } = sampleWorld(t);
  for (let n = 0; n < 3; n++) add('fixed');
  const open = [add('unanswered'), add('unasked')];
  for (let n = 5; n < 20; n++) add('clean');
  assert.equal(cut(), 1);
  assert.match(e.cb('digest', 'show', 'D1'), /changed code for it in 3\. 2 more are not settled, so/);
  sql('UPDATE tasks SET closed_at = created_at WHERE id = ?', open[0]!);
  assert.match(e.cb('advisor', 'briefings', '--workspace', 'acme'), /changed code for it in 3\. Up to 4, 1 in 5, the rules hold\./, 'one open outcome cannot change it');
});
