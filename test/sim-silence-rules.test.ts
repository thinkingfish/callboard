// The rules of test/sim/silence.ts, each with a small bug put into the run
// that only part of the rule sees: at the end of a run that was cut short, or
// after something else that excuses the same sign. The bugs are triggers in
// the run's own database, so Callboard's code stays as it is. The scenarios
// that hold are in test/sim-silence.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { type DB } from '../src/db.ts';
import { one, type PrRow } from '../src/store.ts';
import { Drive } from './sim/drive.ts';
import { configFor, runSim, type RunResult } from './sim/scheduler.ts';
import { withOutage } from './sim/silence.ts';

/** A failed publish has no next try, in a thousand years. */
const noRetry = (db: DB) => db.exec("CREATE TRIGGER bug AFTER INSERT ON publishes WHEN NEW.status = 'failed' BEGIN UPDATE publishes SET retry_at = '2999-01-01T00:00:00.000Z' WHERE id = NEW.id; END");
/** Nor has a failed poll. */
const noPoll = (db: DB) => db.exec("CREATE TRIGGER bug AFTER UPDATE OF error ON prs WHEN NEW.error IS NOT NULL BEGIN UPDATE prs SET due_at = '2999-01-01T00:00:00.000Z' WHERE task_id = NEW.task_id; END");

/** A run that goes on fairly from its first event, for so many events, with GitHub out of reach from that call on. */
const short = (call: number, fairEvents: number, bug: (db: DB) => void): RunResult =>
  runSim({ ...withOutage(configFor(9), call), maxEvents: 0 }, { fairEvents, bug });

test('an approval nothing will carry out fails a run that ends before it is quiet', () => {
  // The approval is the 22nd event.
  const r = short(0, 24, noRetry);
  assert.ok(r.log.some((x) => x.e.k === 'dev' && x.e.a.act === 'answer'), 'the text was approved');
  assert.match(r.failure?.message ?? 'no failure', /Silence 9, .*still does not hold what Q1 approved/s);
});

test('a poll nothing will make again fails a run whose PR was published before the outage', () => {
  const r = short(3, 26, noPoll);
  assert.match(r.failure?.message ?? 'no failure', /Silence 9, .*attention still lists: Callboard cannot reach GitHub/s);
});

test('a sign that one thing excuses still counts when it comes of another', (t) => {
  const d = new Drive(t, { silence: true, prFlow: true });
  const s = d.w.silence!;
  const bug = (sql: string) => d.w.db.exec(`CREATE TRIGGER bug ${sql}`);
  const mended = (sql: string) => d.w.db.exec(`DROP TRIGGER bug; ${sql}`);
  const met: string[] = [];
  s.github.meet = (x) => {
    if (x.kind === 'push' && !met.includes('push')) return met.push('push'), 'gone';
    if (x.kind === 'open' && !met.includes('open')) return met.push('open'), 'out';
    return undefined;
  };
  // The push lost its process and was found on GitHub. Then an outage at the next write is taken for a refusal.
  bug("AFTER INSERT ON publishes WHEN NEW.status = 'failed' AND NEW.step = 'open' BEGIN UPDATE publishes SET retry_at = NULL, before_json = NULL WHERE id = NEW.id; END");
  assert.throws(() => d.until('the PR on GitHub', () => s.github.prs.length > 0), /Silence 9, .*after nothing but an outage, attention asks the developer/s);
  assert.deepEqual(met, ['push', 'open']);
  assert.ok(one(d.w.db, "SELECT 1 FROM publishes WHERE step = 'push' AND status = 'done'"));
  // Nor is it the developer's to put right.
  d.w.dev(['pr', 'retry', d.w.taskId]);
  assert.deepEqual(s.check().map((v) => v.inv), ['outage']);
  mended("DELETE FROM publishes WHERE status = 'failed'");

  // A poll that fails clears the state of the PR, or passes for one that was answered.
  d.until('the PR polled', () => !!one<PrRow>(d.w.db, 'SELECT * FROM prs')?.polled_at);
  const known = one<PrRow>(d.w.db, 'SELECT * FROM prs')!;
  assert.equal(known.state, 'OPEN');
  for (const wrong of ['state = NULL', "polled_at = '2026-12-02T00:00:00.000Z'"]) {
    d.do({ k: 'github', side: 'polling', t: 'out' });
    bug(`AFTER UPDATE OF error ON prs WHEN NEW.error IS NOT NULL BEGIN UPDATE prs SET ${wrong} WHERE task_id = NEW.task_id; END`);
    assert.throws(() => {
      d.do({ k: 'jump', ms: 31 * 60_000 });
      d.tick();
    }, /Silence 7, .*a read of PR #1 failed/s, wrong);
    mended(`UPDATE prs SET state = 'OPEN', polled_at = '${known.polled_at}'`);
    // One that is answered, before the next.
    d.do({ k: 'github', side: 'polling', t: null });
    d.do({ k: 'jump', ms: 31 * 60_000 });
    d.tick();
  }

  // A session that was asked to end runs until tmux does it, and another beside it is one too many.
  const a = d.w.actorOf('author')!;
  d.do({ k: 'tmux', t: 'stopped' });
  assert.throws(() => s.tmux.command().kill(a.ref), /did not answer/);
  assert.ok(a.alive);
  d.w.actors.push(Object.assign(Object.create(a) as typeof a, { launchId: a.launchId + 1000 }));
  assert.deepEqual(s.check().map((v) => v.inv), ['one-session']);
});
