// The rules for showing ideas (src/core/ideas.ts), and the ideas store
// against a database: the shown status from linked tasks and stages, the
// list's order, and a database from before ideas upgrading to them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb, now, type DB } from '../src/db.ts';
import { run } from '../src/store.ts';
import { acceptIdea, addIdea, answerIdea, dropIdea, editIdea, ideaShowText, ideaView, ideaViews, markDone, reopenIdea, splitIdea } from '../src/ideas.ts';
import { blockerText, compareIdeas, parseIdeaId, progressText, shownStatus, stagesText, validDay, type IdeaTask } from '../src/core/ideas.ts';
import { briefing } from '../src/core/prompts.ts';
import { tempDir } from './helpers.ts';

const t = (o: Partial<IdeaTask>): IdeaTask => ({ id: 'x.1', closed: false, outcome: null, merged: false, started: false, ...o });

test('an open idea is in progress while a task or a stage is; done and dropped are only ever marked', () => {
  assert.equal(shownStatus('open', []), 'open');
  assert.equal(shownStatus('open', [t({ started: true })]), 'in progress');
  assert.equal(shownStatus('open', [t({})]), 'in progress', 'a queued task is open');
  assert.equal(shownStatus('open', [t({ closed: true, merged: true }), t({ closed: true, outcome: 'abandoned' })]), 'open', 'closed tasks never make it done');
  assert.equal(shownStatus('open', [], ['done', 'in progress']), 'in progress');
  assert.equal(shownStatus('open', [], ['done', 'done']), 'open');
  assert.equal(shownStatus('done', [t({ started: true })]), 'done');
  assert.equal(shownStatus('proposed', [t({})]), 'proposed');
  assert.equal(shownStatus('dropped', []), 'dropped');
});

test('progress counts tasks by where they stand, and a parent its stages', () => {
  assert.equal(progressText([]), '');
  assert.equal(progressText([t({ merged: true, closed: true }), t({ started: true }), t({ merged: true, closed: true })]), '3 tasks: 2 merged, 1 running');
  assert.equal(progressText([t({})]), '1 task: 1 queued');
  assert.equal(progressText([t({ closed: true, outcome: 'converged' }), t({ closed: true, outcome: 'abandoned' })]), '2 tasks: 1 closed, 1 abandoned');
  assert.equal(stagesText([]), '');
  assert.equal(stagesText(['open', 'done', 'in progress', 'done']), '4 stages: 2 done, 1 in progress, 1 open');
});

test('a blocker reads from the developer\'s side', () => {
  assert.equal(blockerText('none', null, null), '');
  assert.equal(blockerText('decision', null, 'which store'), 'needs you: which store');
  assert.equal(blockerText('task', 'callboard.41', null), 'waits on callboard.41');
  assert.equal(blockerText('idea', 'I3', 'its schema'), 'waits on I3: its schema');
  assert.equal(blockerText('outside', null, 'a vendor fix'), 'waits outside: a vendor fix');
});

test('the list puts proposed ideas first, then the newest first discussed, then the newest added', () => {
  const ideas = [
    { id: 1, status: 'open' as const, first_discussed: '2026-11-01' },
    { id: 2, status: 'open' as const, first_discussed: '2026-11-20' },
    { id: 3, status: 'proposed' as const, first_discussed: '2026-10-01' },
    { id: 4, status: 'open' as const, first_discussed: '2026-11-20' },
    { id: 5, status: 'done' as const, first_discussed: '2026-11-30' },
  ];
  assert.deepEqual(ideas.sort(compareIdeas).map((i) => i.id), [3, 5, 4, 2, 1]);
});

test('IDs and days are checked', () => {
  assert.deepEqual(['I3', 'i12', '7', 'I', 'Q3', 'I3x'].map(parseIdeaId), [3, 12, 7, null, null, null]);
  assert.deepEqual(['2026-11-30', '2024-02-29', '2026-02-29', '2026-13-01', '30-11-2026'].map(validDay), [true, true, false, false, false]);
});

test('the store: a parent in progress through a stage\'s task, a stage that cannot be its own parent, and one workspace\'s ideas only', (t) => {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  for (const c of ['acme', 'globex']) run(db, 'INSERT INTO clients (name) VALUES (?)', c);
  run(db, "INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', ?)", now());
  const parent = addIdea(db, 'acme', { title: 'A staged design', initiative: 'i' });
  const [one, two] = splitIdea(db, parent, ['Stage one', 'Stage two']);
  addIdea(db, 'globex', { title: 'Theirs' });
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at, idea) VALUES ('i.1', 'i', '/r', 'b', ?, ?)", now(), one!);
  const views = ideaViews(db, { client: 'acme' });
  assert.deepEqual(views.map((v) => [v.id, v.shown, v.progress]), [
    ['I3', 'open', ''], ['I2', 'in progress', '1 task: 1 queued'], ['I1', 'in progress', '2 stages: 1 in progress, 1 open'],
  ]);
  assert.throws(() => editIdea(db, parent, { parent: two! }), /I3 is a stage of I1, so it cannot be its parent/);
  assert.throws(() => editIdea(db, one!, { blockerKind: 'idea', blockerRef: 'I4' }), /no idea I4 for workspace acme/);
  assert.throws(() => addIdea(db, 'globex', { title: 'x', initiative: 'i' }), /no initiative i for workspace globex/);
  assert.match(markDone(db, one!), /I2 is done; its task i\.1 is still open/);
  assert.match(dropIdea(db, two!, 'merged into stage one'), /I3 dropped/);
  assert.deepEqual(ideaViews(db, { client: 'acme' }).map((v) => [v.id, v.shown, v.progress]), [['I1', 'open', '2 stages: 1 done, 1 dropped']]);
  db.close();
});

test('an answer clears the question and is kept with it; only an open idea that needs you takes one', (t) => {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  const n = addIdea(db, 'acme', { title: 'Starts the ideas tab', blockerKind: 'decision', blocker: 'your go to start it' });
  assert.throws(() => answerIdea(db, n, '   '), /write the answer: callboard idea answer I1 "<text>"/);
  assert.match(answerIdea(db, n, '  Go, after #41 merges.\nKeep it small.\n'), /^I1 answered: it needs you no longer/);
  let v = ideaView(db, n)!;
  assert.deepEqual([v.blockerKind, v.blockerRef, v.blocker, v.blockerLabel], ['none', null, null, '']);
  assert.deepEqual(v.answers.map((a) => [a.question, a.answer]), [['your go to start it', 'Go, after #41 merges.\nKeep it small.']]);
  assert.match(v.answers[0]!.when, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  // Answered, it has no question left.
  assert.throws(() => answerIdea(db, n, 'again'), /I1 waits on nothing, so it has no question for you\. Only an idea that needs you takes an answer/);
  // A second question and answer: the history keeps both, oldest first, and idea show reads as question and answer.
  editIdea(db, n, { blockerKind: 'decision', blocker: 'which repository' });
  answerIdea(db, n, 'callboard');
  v = ideaView(db, n)!;
  assert.deepEqual(v.answers.map((a) => a.question), ['your go to start it', 'which repository']);
  const show = ideaShowText(v);
  assert.match(show, /\nanswers {9}\d{4}-\d{2}-\d{2} \d{2}:\d{2} · you were asked: your go to start it\n {16}→ Go, after #41 merges\.\n {16} {2}Keep it small\.\n {16}\d{4}-[\d: -]+ · you were asked: which repository\n {16}→ callboard/);
  assert.doesNotMatch(show, /\nblocker /);
  // Blocked on a task, another idea, or something outside: no answer.
  editIdea(db, n, { blockerKind: 'outside', blocker: 'a vendor fix' });
  assert.throws(() => answerIdea(db, n, 'x'), /I1 waits outside: a vendor fix, so it has no question for you/);
  // Proposed, done, or dropped: accept or reopen it first.
  const p = addIdea(db, 'acme', { title: 'Pages the list', blockerKind: 'decision', blocker: 'how many per page' }, 'fake-author');
  assert.throws(() => answerIdea(db, p, 'x'), /I2 is proposed: accept it first \(callboard idea accept I2\), then answer it/);
  acceptIdea(db, p);
  dropIdea(db, p, 'not needed');
  assert.throws(() => answerIdea(db, p, 'x'), /I2 is dropped: callboard idea reopen I2 first, then answer it/);
  reopenIdea(db, p);
  answerIdea(db, p, 'fifty');
  assert.equal(ideaView(db, p)!.answers.length, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM events WHERE kind = 'idea' AND detail LIKE 'I2 answered:%'").get()!['n'], 1);
  db.close();
});

/**
 * A connection that, just before its first transaction begins, lets another
 * process's write land: here, between the read a check needs and the write.
 */
function interrupted(db: DB, between: () => void): DB {
  let fired = false;
  return new Proxy(db, {
    get(target, prop) {
      if (prop === 'exec') {
        return (sql: string) => {
          if (!fired && /^BEGIN/.test(sql)) { fired = true; between(); }
          return target.exec(sql);
        };
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as DB;
}

test('an answer or a drop for a question another process changed meanwhile is refused, and changes nothing', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const db = openDb(path);
  const other = openDb(path);
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  const n = addIdea(db, 'acme', { title: 'Starts the ideas tab', blockerKind: 'decision', blocker: 'A' });
  const toB = () => editIdea(other, n, { blockerKind: 'decision', blocker: 'B' });
  assert.throws(() => answerIdea(interrupted(db, toB), n, 'Answer to A', 'A'), /I1 no longer asks "A": it asks "B" now, so nothing was changed/);
  let v = ideaView(db, n)!;
  assert.deepEqual([v.blockerKind, v.blocker, v.answers.length], ['decision', 'B', 0]);
  const toC = () => editIdea(other, n, { blockerKind: 'decision', blocker: 'C' });
  assert.throws(() => dropIdea(interrupted(db, toC), n, 'Reason for B', 'B'), /I1 no longer asks "B": it asks "C" now/);
  v = ideaView(db, n)!;
  assert.deepEqual([v.status, v.blocker, v.dropReason], ['open', 'C', null]);
  // Unchanged meanwhile, both go through.
  assert.match(answerIdea(interrupted(db, () => {}), n, 'Answer to C', 'C'), /I1 answered/);
  assert.deepEqual(ideaView(db, n)!.answers.map((a) => [a.question, a.answer]), [['C', 'Answer to C']]);
  other.close();
  db.close();
});

test('a database from before ideas gains them, and its tasks link to none', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const old = new DatabaseSync(path);
  old.exec(readFileSync(join(import.meta.dirname, 'fixtures', 'schemas', '29-5bf2a06.sql'), 'utf8'));
  old.exec("INSERT INTO clients (name) VALUES ('acme')");
  old.exec("INSERT INTO initiatives (id, name, client, created_at) VALUES ('i', 'I', 'acme', 't0')");
  old.exec("INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('i.1', 'i', '/r', 'b', 't0')");
  old.close();
  const db = openDb(path);
  assert.deepEqual(db.prepare('SELECT id, idea FROM tasks').all().map((r) => ({ ...r })), [{ id: 'i.1', idea: null }]);
  const n = addIdea(db, 'acme', { title: 'Keeps ideas', initiative: 'i' });
  run(db, "UPDATE tasks SET idea = ? WHERE id = 'i.1'", n);
  assert.deepEqual(ideaViews(db).map((v) => [v.id, v.shown, v.tasks.map((x) => x.id)]), [['I1', 'in progress', ['i.1']]]);
  // Answers too: the table is new.
  editIdea(db, n, { blockerKind: 'decision', blocker: 'your go' });
  answerIdea(db, n, 'go');
  assert.deepEqual(ideaView(db, n)!.answers.map((a) => a.answer), ['go']);
  db.close();
});

test('every briefing names idea propose in one line, in place of where that role would put work for later', () => {
  const ctx = { taskId: 'demo.1', title: 'T', initiative: 'I', goal: '', branch: 'feat/x', base: 'main', brief: '', prefs: [], journal: false };
  const line = (role: 'author' | 'reviewer' | 'worker') => briefing(ctx, { role, agentName: 'a', worktree: '/w', context: [] }).split('\n').filter((l) => l.includes('idea propose'));
  assert.deepEqual(line('author'), ['Work you think should be done later, outside this task, goes to the developer\'s ideas, not into the PR body: callboard idea propose --task demo.1 "<what it would do for the developer>" [--note-file <file>]']);
  assert.match(line('reviewer').join(), /not into a finding: callboard idea propose --task demo\.1/);
  assert.match(line('worker').join(), /not into the report: callboard idea propose --task demo\.1/);
});
