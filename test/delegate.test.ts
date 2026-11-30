// own-holds: a typed hold is the delegate's to release only when the
// delegate announced its typing (callboard typing) shortly before the hold
// began. Any other hold stays the developer's, even with a delegation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { AttentionItem } from '../src/view.ts';
import { checkDelegated, holdCausedBy, isYours, markDelegated, neverDelegated } from '../src/delegate.ts';
import { tempDir, type Cleanup } from './helpers.ts';

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A task whose author session (launch 1) was typed into `heldAgo` ms ago, with an own-holds delegation for claude-lead. */
function world(tc: Cleanup, heldAgo = 1 * MIN): { c: Ctx; db: DB; since: number } {
  const home = tempDir(tc);
  const db = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  const since = Date.now() - heldAgo;
  run(db, "INSERT INTO clients (name, claude_profile) VALUES ('acme', '/p')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', ?)", home, t);
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, adapter_ref, typed_at, typed_hook, hold_since)
           VALUES ('demo.1.author', 'demo.1', 'author', 'claude', ?, 'claude-author', '/p', 'running', 'ref', ?, 'hook-1', ?)`, home, iso(since), iso(since));
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (1, 'demo.1.author', 'confirmed', 'ref', ?)", t);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, payload) VALUES ('hook-1', ?, 1, 'demo.1.author', 'claude', 'UserPromptSubmit', '{}')", iso(since));
  run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'own-holds', 'initiative', 'demo', 'acme', ?)", t);
  const adapter = { attachCommand: (ref: string) => `tmux attach -t '=${ref}'` } as unknown as TmuxAdapter;
  return { c: { db, adapter, out: () => {} }, db, since };
}

const claim = (db: DB, at: number, agent = 'claude-lead') =>
  run(db, "INSERT INTO typing_claims (participant_id, agent, at) VALUES ('demo.1.author', ?, ?)", agent, iso(at));

const typedItem = (since: number): AttentionItem => ({
  key: 'typed:demo.1.author:hook-1', kind: 'typed', initiative: 'Demo', task: 'demo.1', text: 'typed into', action: 'callboard release demo.1.author', at: iso(since),
});

const author = (db: DB) => q.participant(db, 'demo.1.author')!;

test('a hold nobody claimed is the developer\'s, even with an own-holds delegation', (t) => {
  const { c, db, since } = world(t);
  assert.equal(holdCausedBy(db, author(db)), null);
  const r = checkDelegated(c, ['release', 'demo.1.author'], 'claude-lead');
  assert.ok('refuse' in r);
  assert.match(r.refuse, /the hold on demo\.1\.author is not one claude-lead caused .* so it stays the developer's to release/);
  const items = [typedItem(since)];
  markDelegated(db, items);
  assert.equal(items[0]!.delegated, undefined);
  assert.ok(isYours(items[0]!));
});

test('a hold that began within ten minutes after the delegate\'s claim is the delegate\'s', (t) => {
  const { c, db, since } = world(t);
  claim(db, since - 2 * MIN);
  assert.equal(holdCausedBy(db, author(db)), 'claude-lead');
  const r = checkDelegated(c, ['release', 'demo.1.author'], 'claude-lead');
  assert.ok(!('refuse' in r), JSON.stringify(r));
  assert.deepEqual(r, { agent: 'claude-lead', kind: 'own-holds', tasks: ['demo.1'], participant: 'demo.1.author' });
  const items = [typedItem(since)];
  markDelegated(db, items);
  assert.equal(items[0]!.delegated?.agent, 'claude-lead');
  assert.equal(items[0]!.delegated?.stale, false);
  assert.ok(!isYours(items[0]!));
  // Another agent's name does not reach it, and a launched session of another client acts on nothing here.
  assert.ok('refuse' in checkDelegated(c, ['release', 'demo.1.author'], 'someone-else'));
  assert.ok('refuse' in checkDelegated(c, ['release', 'demo.1.author'], 'claude-lead', 'beta'));
});

test('a claim long before the hold, or after it began, does not make it the delegate\'s', (t) => {
  const { db, since } = world(t);
  claim(db, since - 20 * MIN);
  assert.equal(holdCausedBy(db, author(db)), null, 'the claim is older than the window');
  claim(db, since + 30_000);
  assert.equal(holdCausedBy(db, author(db)), null, 'typing announced after the hold began does not take it over');
});

test('a delegated hold with no status update for delegate-stale minutes is the developer\'s again', (t) => {
  const { db, since } = world(t, 45 * MIN);
  claim(db, since - MIN);
  const items = [typedItem(since)];
  markDelegated(db, items);
  assert.equal(items[0]!.delegated?.stale, true);
  assert.ok(items[0]!.delegated!.quietMin >= 45);
  assert.ok(isYours(items[0]!));
});

test('the never-delegated commands', () => {
  for (const argv of [['delivery', 'on', 'x'], ['client', 'set', 'x'], ['pref', 'set', 'k', 'v'], ['pref', 'unset', 'k'], ['answer', 'Q1', 'x'], ['answered', 'Q1'], ['verdict', 't', '1', 'converged'], ['delegate', 'add', 'a'], ['delegate', 'rm', 'a']]) {
    assert.ok(neverDelegated(argv), argv.join(' '));
  }
  for (const argv of [['pref', 'show'], ['delegate', 'list'], ['ack', 't'], ['close', 't'], ['release', 'p']]) assert.equal(neverDelegated(argv), null, argv.join(' '));
});
