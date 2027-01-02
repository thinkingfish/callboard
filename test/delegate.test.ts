// own-holds: a typed hold is the delegate's to release only when the
// delegate announced its typing (callboard typing) shortly before the hold
// began. Any other hold stays the developer's, even with a delegation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { q, run } from '../src/store.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import type { AttentionItem } from '../src/view.ts';
import { checkDelegated, holdCausedBy, isYours, markDelegated, neverDelegated } from '../src/delegate.ts';
import { resourceItems, sweep } from '../src/gate.ts';
import { tempDir, type Cleanup } from './helpers.ts';

const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

/** A task whose author session (launch 1) was typed into `heldAgo` ms ago, with an own-holds delegation for claude-lead. */
function world(tc: Cleanup, heldAgo = 1 * MIN): { c: Ctx; db: DB; since: number; home: string } {
  const home = tempDir(tc);
  // This home's own, so the tick lock that attention and status read is never the developer's.
  const before = process.env['CALLBOARD_HOME'];
  process.env['CALLBOARD_HOME'] = home;
  tc.after(() => {
    if (before === undefined) delete process.env['CALLBOARD_HOME'];
    else process.env['CALLBOARD_HOME'] = before;
  });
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
  return { c: { db, adapter, out: () => {} }, db, since, home };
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
  // Another agent's name does not reach it, and a launched session of another workspace acts on nothing here.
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
  for (const argv of [['delivery', 'on', 'x'], ['workspace', 'set', 'x'], ['pref', 'set', 'k', 'v'], ['pref', 'unset', 'k'], ['pref', 'add', 'privacy.names', 'x'], ['pref', 'remove', 'privacy.names', 'x'], ['answer', 'Q1', 'x'], ['answered', 'Q1'], ['verdict', 't', '1', 'converged'], ['delegate', 'add', 'a'], ['delegate', 'rm', 'a']]) {
    assert.ok(neverDelegated(argv), argv.join(' '));
  }
  for (const argv of [['pref', 'show'], ['delegate', 'list'], ['ack', 't'], ['close', 't'], ['release', 'p']]) assert.equal(neverDelegated(argv), null, argv.join(' '));
});

test('a delegated cleanup item goes stale though every sweep finds it again', (t) => {
  const { c, db, home } = world(t);
  // The ended session's temp files, in a temp root of this test's own, listed from one byte up.
  const tmp = join(home, 'tmp');
  const dir = join(tmp, 'session-temp');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'f'), 'x'.repeat(4096));
  const was = { TMPDIR: process.env['TMPDIR'], CALLBOARD_TEST_TMP: process.env['CALLBOARD_TEST_TMP'] };
  process.env['TMPDIR'] = tmp;
  process.env['CALLBOARD_TEST_TMP'] = tmp;
  t.after(() => {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  run(db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.author'");
  run(db, 'UPDATE launches SET temp_dir = ? WHERE id = 1', dir);
  run(db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('global', '', 'resources.cleanup-size', '1B', ?)", iso(Date.now()));
  run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'cleanup', 'client', 'acme', 'acme', ?)", iso(Date.now() - 2 * 60 * MIN));
  (c.adapter as unknown as { sessions: () => Map<string, unknown> }).sessions = () => new Map();

  const item = () => {
    const items = resourceItems(c).filter((i) => i.key === `cleanup:temp:${dir}`);
    assert.equal(items.length, 1, JSON.stringify(resourceItems(c)));
    markDelegated(db, items);
    return items[0]!;
  };
  sweep(c, true);
  assert.equal(item().delegated?.stale, false, 'just found: the delegate has time');
  // An hour passes with no status update; the watcher sweeps again meanwhile.
  const first = iso(Date.now() - 60 * MIN);
  run(db, 'UPDATE cleanup_findings SET found_at = ?', first);
  sweep(c, true);
  const later = item();
  assert.equal(later.at, first, 'the sweep keeps when the finding was first found');
  assert.equal(later.delegated?.stale, true, 'a sweep is not a status update');
  assert.ok(later.delegated!.quietMin >= 59);
  assert.ok(isYours(later));
});

test("the sweep lists an ended Callboard session's temp files, and no other program's or session's", (t) => {
  const { c, db, home } = world(t);
  const tmp = join(home, 'tmp');
  const sessions = join(tmp, `claude-${process.getuid?.() ?? 0}`, '-w');
  const dirs = { ours: join(sessions, 'ours'), anothers: join(sessions, 'not-launched-here'), program: join(tmp, 'some-program') };
  for (const d of Object.values(dirs)) {
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, 'f'), 'x'.repeat(4096));
  }
  const was = { TMPDIR: process.env['TMPDIR'], CALLBOARD_TEST_TMP: process.env['CALLBOARD_TEST_TMP'] };
  process.env['TMPDIR'] = tmp;
  process.env['CALLBOARD_TEST_TMP'] = tmp;
  t.after(() => {
    for (const [k, v] of Object.entries(was)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  run(db, "UPDATE participants SET status = 'ended' WHERE id = 'demo.1.author'");
  run(db, 'UPDATE launches SET temp_dir = ? WHERE id = 1', dirs.ours);
  run(db, "INSERT INTO prefs (layer, scope, key, value, set_at) VALUES ('global', '', 'resources.cleanup-size', '1B', ?)", iso(Date.now()));
  (c.adapter as unknown as { sessions: () => Map<string, unknown> }).sessions = () => new Map();
  sweep(c, true);
  assert.deepEqual(resourceItems(c).filter((i) => i.key.startsWith('cleanup:temp:')).map((i) => i.action), [`if you do not need it: callboard cleanup temp ${dirs.ours}`]);
});

test('a converged docs task is the converged delegate\'s with no read of it, and the read stays the developer\'s', (t) => {
  const { db } = world(t);
  run(db, "UPDATE tasks SET template = 'docs' WHERE id = 'demo.1'");
  run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'converged', 'initiative', 'demo', 'acme', ?)", iso(Date.now()));
  const items: AttentionItem[] = [{
    key: 'converged:demo.1:3', kind: 'converged', initiative: 'Demo', task: 'demo.1', text: 'converged', action: 'callboard ack demo.1', at: iso(Date.now()),
  }];
  markDelegated(db, items);
  assert.equal(items[0]!.delegated?.agent, 'claude-lead', 'no read holds the follow-up');
  for (const sub of ['helped', 'readers']) assert.ok(neverDelegated(['docs', sub, 'demo.1']), `docs ${sub}`);
  assert.equal(neverDelegated(['docs', 'show', 'demo.1']), null);
});

test('a merged PR\'s item is the converged delegate\'s, a docs task\'s too', (t) => {
  const { db } = world(t);
  const merged = (): AttentionItem => ({
    key: 'merged:demo.1:20', kind: 'merged', initiative: 'Demo', task: 'demo.1', text: 'PR #20 merged', action: 'callboard close demo.1', at: iso(Date.now()),
  });
  const none = [merged()];
  markDelegated(db, none);
  assert.equal(none[0]!.delegated?.agent, undefined, 'an own-holds delegation does not cover it');
  run(db, "INSERT INTO delegations (agent, kind, layer, scope, client, set_at) VALUES ('claude-lead', 'converged', 'initiative', 'demo', 'acme', ?)", iso(Date.now()));
  const covered = [merged()];
  markDelegated(db, covered);
  assert.equal(covered[0]!.delegated?.agent, 'claude-lead');
  // A docs task that converged at round 3 and has no read: still the delegate's.
  run(db, "UPDATE tasks SET template = 'docs' WHERE id = 'demo.1'");
  run(db, "INSERT INTO docs_converged (task_id, round, at) VALUES ('demo.1', 3, ?)", iso(Date.now()));
  const unread = [merged()];
  markDelegated(db, unread);
  assert.equal(unread[0]!.delegated?.agent, 'claude-lead');
  for (const argv of [['private-name', 'dismiss', 'demo.1'], ['pr', 'seen', 'demo.1'], ['price', 'dismiss', 'gpt-x']]) assert.ok(neverDelegated(argv), argv.join(' '));
  assert.equal(neverDelegated(['pr', '--task', 'demo.1']), null, 'the author\'s pr signal is not a developer action');
});
