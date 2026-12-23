// The [price] attention item from the developer's shell: a model sessions
// used with no price is listed, and config set price or price dismiss
// clears it. What raises it, and for whom, is usage.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { basicInitiative, setup, type Env } from './helpers.ts';

/** Keeps one call by a Codex session of the task for each model, as the watcher does, and runs a pass. */
function used(e: Env, task: string, models: string[]): void {
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE participants SET harness = 'codex' WHERE id = ?").run(`${task}.author`);
  db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (901, ?, 'ended', 'r', '2026-11-30T10:00:00.000Z')").run(`${task}.author`);
  for (const m of models) db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, 901, '/t.jsonl', 1, '2026-11-30T10:00:00.000Z', ?, 1000, 10)").run(`k-${m}`, m);
  db.close();
  e.cb('tick');
}

test('[price]: config set price clears a model\'s item, price dismiss quiets one for good, and a model with no item is refused', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--author-harness', 'fake', '--reviewer-harness', 'fake');
  used(e, task, ['gpt-new-1', 'gpt-new-2[1m]', 'gpt-6-astra']);
  const listed = e.cb('attention');
  assert.match(listed, /\[price\] [\s\S]*gpt-new-1 has no price/);
  assert.match(listed, /callboard price dismiss 'gpt-new-2\[1m\]'/, 'a name the shell would expand is quoted');
  assert.doesNotMatch(listed, /gpt-6-astra has no price/);

  e.cb('config', 'set', 'price', 'gpt-new-1', 'input=1', 'output=4');
  assert.doesNotMatch(e.cb('attention'), /gpt-new-1 has no price/);

  assert.match(e.cb('price', 'dismiss', 'gpt-new-2[1m]'), /gpt-new-2\[1m\]/);
  assert.doesNotMatch(e.cb('attention'), /\[price\]/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[price\]/, 'and it stays quiet');

  // A price set and then unset is a gap again; a dismissed model is not.
  e.cb('config', 'unset', 'price', 'gpt-new-1');
  assert.match(e.cb('attention'), /gpt-new-1 has no price/);
  e.cb('config', 'set', 'price', 'gpt-new-2[1m]', 'input=1');
  e.cb('config', 'unset', 'price', 'gpt-new-2[1m]');
  assert.doesNotMatch(e.cb('attention'), /gpt-new-2/);

  for (const [args, why] of [[['price', 'dismiss', 'gpt-typo'], /gpt-typo/], [['price', 'dismiss', 'gpt-6-astra'], /gpt-6-astra/], [['price'], /usage: price dismiss <model>/]] as const) {
    const r = e.cbRaw({}, ...args);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, why);
  }
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { readOnly: true });
  const events = db.prepare("SELECT detail FROM events WHERE kind = 'price-dismissed'").all() as { detail: string }[];
  db.close();
  assert.deepEqual(events.map((x) => x.detail), ['the developer left gpt-new-2[1m] with no price']);
});
