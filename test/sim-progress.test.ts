// A task that stops says so (the progress invariant, test/sim/progress.ts):
// what is left to do once every fault has cleared is before somebody who can
// do it. Scenarios of a lost hook and a crash, which the developer gets going
// again by what attention says alone; small bugs put into a run's database,
// each of which stops the task in silence, and the part of the rule that says
// so; and which items tell of which wait. A seed is in
// test/sim-progress-seeds.test.ts; npm run sim -- --progress --seeds N explores more.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { AttentionItem } from '../src/view.ts';
import { one } from '../src/store.ts';
import { draftText } from '../src/core/ghwrites.ts';
import { Drive } from './sim/drive.ts';
import { WELL_BEHAVED } from './sim/harness.ts';
import { excuses, type Wait } from './sim/progress.ts';

const closed = (d: Drive) => assert.ok(d.task().closed_at, d.said().slice(-20).join('\n'));

test('the hook of a turn that ended is lost: the idle turn says what to do, and the prompt that waited then goes', (t) => {
  const d = new Drive(t, { findingsRounds: 1 });
  d.until('the author to submit', () => d.w.submits.length === 1);
  const author = d.w.actorOf('author')!;
  author.mis = { ...WELL_BEHAVED, hookLoss: 1 };
  d.finishTurn('author');
  author.mis = WELL_BEHAVED;
  assert.equal(d.w.lostHooks(author.ref), 1);
  assert.equal(d.rest(), '');
  closed(d);
  assert.equal(d.w.typed.length, 1, 'the developer typed into one session, once');
  assert.ok(d.w.releases.some((r) => r.participant === 'demo.1.author'));
});

test('a session crashes in the middle of its turn: the resume attention asks for brings the task to its end', (t) => {
  const d = new Drive(t);
  d.until('the reviewer to have its prompt', () => !!d.w.actorOf('reviewer')?.received.size);
  const reviewer = d.w.actorOf('reviewer')!;
  reviewer.mis = { ...WELL_BEHAVED, crash: 1 };
  d.do({ k: 'actor', who: 'reviewer' });
  assert.equal(reviewer.alive, false);
  assert.equal(d.rest(), '');
  closed(d);
});

test("the author leaves the advisor's points unanswered, and the hook of that turn's end is lost: the session is listed, and then the question's wait", (t) => {
  const d = new Drive(t, { prFlow: true, advice: { fix: 0, ignore: 1 }, progress: { moves: 0, rebase: 0, drop: 0 } });
  d.until("the author to have the advisor's points", () => d.w.deliveries.some((x) => /The developer's advisor read your change/.test(x.text)));
  const author = d.w.actorOf('author')!;
  author.mis = { ...WELL_BEHAVED, hookLoss: 1 };
  d.finishTurn('author');
  assert.equal(one<{ advice: string }>(d.w.db, "SELECT advice FROM questions WHERE status = 'waiting'")?.advice, 'author');
  assert.equal(d.status('author').state, 'working');
  assert.equal(d.rest(), '');
  closed(d);
  assert.match(d.said().join('\n'), /callboard briefing skip demo\.1 → 0/);
});

/** A prompt of that kind as Callboard would leave it if it believed the session took it. */
const believed = (kind: string) => `CREATE TRIGGER bug AFTER INSERT ON handoffs WHEN NEW.kind = '${kind}' BEGIN UPDATE handoffs SET status = 'sent', sending_at = NEW.created_at, sent_at = NEW.created_at, received_at = NEW.created_at,
  launch_id = (SELECT MAX(id) FROM launches WHERE participant_id = NEW.to_participant) WHERE id = NEW.id; END`;

for (const [what, bug, said] of [
  ["a question never leaves its wait", "CREATE TRIGGER bug AFTER UPDATE OF status ON questions WHEN NEW.status = 'open' BEGIN UPDATE questions SET status = 'waiting' WHERE id = NEW.id; END", /Progress 2, .*Q1 waits.*nothing tells the developer/],
  ["the PR's text is never asked for", "CREATE TRIGGER bug AFTER INSERT ON handoffs WHEN NEW.kind = 'pr-body' BEGIN UPDATE handoffs SET status = 'cancelled' WHERE id = NEW.id; END", /Progress 3, .*and it has no PR, and nothing tells the developer/],
  ['a prompt counts as taken, and was never typed', believed('pr-body'), /Progress 4, .*\(pr-body\) is sent, and never reached demo\.1\.author, and nothing tells the developer/],
] as const) {
  test(`${what}: the run fails`, (t) => {
    const d = new Drive(t, { prFlow: true });
    d.w.db.exec(bug);
    assert.throws(() => d.rest(), said);
  });
}

test('a draft is marked ready and keeps the placeholder text: nobody merges it, and the run fails', (t) => {
  const d = new Drive(t, { prFlow: true, drafts: true });
  // GitHub answers Callboard that the edit is done, and keeps the text the draft was opened with.
  d.w.gh.text = () => (d.w.gh.open() ? { ...draftText('feat/demo'), isDraft: !one(d.w.db, "SELECT 1 FROM publishes WHERE step = 'ready' AND status = 'done'") } : null);
  assert.throws(() => d.rest(), /Progress 3, .*its PR is not ready for review on that commit with the text you approved, and nothing tells the developer/);
});

test('a question a session asked is taken in and not kept: the run fails at once', (t) => {
  const d = new Drive(t);
  d.w.db.exec('CREATE TRIGGER bug BEFORE INSERT ON questions WHEN NEW.kind IS NULL BEGIN SELECT RAISE(IGNORE); END');
  d.until('the author to submit', () => d.w.submits.length === 1);
  d.finishTurn('author');
  for (const k of ['Ask me whether the retry budget should change.', 'Enter']) d.w.actorOf('author')!.key(k);
  d.finishTurn('author');
  assert.equal(d.w.progress.asks.length, 1);
  assert.throws(() => d.tick(), /Progress 2, .*demo\.1\.author asked "Should the retry budget change\?", and Callboard took it in and kept no question/);
});

test('an item tells only of what it is about', () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE questions (id INTEGER, kind TEXT); INSERT INTO questions VALUES (1, 'pr-body'), (2, NULL)");
  const [author, reviewer] = [{ session: 'demo.1.author' }, { session: 'demo.1.reviewer' }];
  const item = (kind: string, o: Partial<AttentionItem> = {}): AttentionItem => ({ key: kind, kind, initiative: 'Demo', task: 'demo.1', text: '', action: 'look', at: null, ...o });
  /** The items that tell of a wait, and those that do not; with the reviewer's session over, or the author's. */
  const table: { on: Wait['on']; yes: AttentionItem[]; no: AttentionItem[]; over?: 'author' | 'reviewer' }[] = [
    {
      on: author, over: 'reviewer',
      yes: [item('idle', { participant: 'demo.1.author' }), item('handoff-blocked', { participant: 'demo.1.author' })],
      no: [
        item('idle', { participant: 'demo.1.reviewer' }), item('handoff-blocked', { participant: 'demo.1.reviewer' }),
        // The reviewer ended after its last round, and the author waits for a prompt that never came.
        item('session-ended'),
        // News, and somebody else's question.
        item('converged'), item('advisor'), item('merged'), item('decision', { key: 'decision:Q2', participant: 'demo.1.author' }), item('parked'),
        item('idle', { participant: 'demo.1.author', action: 'nothing: it goes on by itself' }),
      ],
    },
    { on: reviewer, over: 'reviewer', yes: [item('session-ended')], no: [item('converged')] },
    { on: { question: 1 }, yes: [item('decision', { key: 'decision:Q1' })], no: [item('decision', { key: 'decision:Q2' }), item('converged', { waitsOn: 'your merge' })] },
    {
      on: 'pr',
      yes: [item('decision', { key: 'decision:Q1' }), item('publish'), item('pr-closed'), item('ci'), item('converged', { waitsOn: 'your approval of the PR body (Q1)' }), item('converged', { waitsOn: 'PR #7, a draft, to be marked ready (gh pr ready 7), then your merge of it' })],
      no: [item('decision', { key: 'decision:Q2' }), item('converged'), item('converged', { waitsOn: 'your answer to Q2' }), item('converged', { waitsOn: 'your merge of PR #7' }), item('converged', { waitsOn: 'PR #7, a draft, to be marked ready (by Callboard, as you asked), then your merge of it' }), item('merged'), item('idle', { participant: 'demo.1.author' })],
    },
    { on: 'hold', yes: [item('hold-round-cap'), item('decision', { key: 'decision:Q2' })], no: [item('converged'), item('session-ended')] },
    { on: 'park', yes: [item('parked', { action: 'nothing: it goes on by itself' }), item('parking')], no: [item('converged'), item('session-ended')] },
  ];
  for (const { on, yes, no, over } of table) {
    const w = { taskId: 'demo.1', db, actorOf: (who: string) => ({ alive: who !== over }) } as unknown as Parameters<typeof excuses>[0];
    for (const [items, want] of [[yes, true], [no, false]] as const) {
      for (const i of items) assert.equal(excuses(w, i, { part: 4, what: '', on }), want, `${JSON.stringify(on)}: [${i.key}] ${i.participant ?? ''} ${i.action}`);
    }
  }
});
