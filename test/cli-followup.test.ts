// callboard private-check where Callboard's home is read-only, as in a Codex
// sandbox. No session starts; the follow-ups after convergence, and the push a
// private name holds, are in test/e2e-followup.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { basicInitiative, fakeGh, setup } from './helpers.ts';

test('private-check runs where Callboard\'s home is read-only, as in a Codex sandbox, with or without a WAL', (t) => {
  const e = setup(t);
  fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', 'privacy.names', 'Atlantis');
  e.git('checkout', '-q', '-b', 'feat/demo');
  writeFileSync(join(e.repo, 'Zanzibar-notes.md'), 'notes\n');
  e.git('add', '.');
  e.git('commit', '-qm', 'Notes');
  const db = join(e.home, 'callboard.db');
  const files = () => [db, `${db}-wal`, `${db}-shm`].filter((f) => existsSync(f));
  const deny = () => {
    for (const f of files()) chmodSync(f, 0o444);
    chmodSync(e.home, 0o555);
  };
  const allow = () => {
    chmodSync(e.home, 0o755);
    for (const f of files()) chmodSync(f, 0o644);
  };
  const check = () => {
    deny();
    try {
      // Writes are denied: a command that opens the database to write fails.
      assert.match(e.cbRaw({}, 'status').out, /readonly database|unable to open/);
      return e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author` }, 'private-check', '--task', task);
    } finally {
      allow();
    }
  };
  // A writer holds the database open, as the watcher does, and its change to the list is only in the WAL so far:
  // the check finds the name only if it reads the WAL.
  const w = new DatabaseSync(db);
  w.exec('PRAGMA wal_autocheckpoint = 0');
  w.prepare("UPDATE prefs SET value = 'Zanzibar' || char(10) || 'Atlantis' WHERE key = 'privacy.names'").run();
  assert.ok(existsSync(`${db}-wal`) && existsSync(`${db}-shm`));
  let live: { status: number | null; out: string };
  try {
    live = check();
  } finally {
    w.close();
  }
  assert.equal(live.status, 1, live.out);
  assert.match(live.out, /appears in:\n {2}- the path <private>-notes\.md in commit [0-9a-f]{7}\n/);
  assert.doesNotMatch(live.out, /zanzibar/i);

  // No writer open, everything in the main file: no -wal or -shm to read through.
  assert.ok(!existsSync(`${db}-wal`) && !existsSync(`${db}-shm`), 'the last connection to close removed them');
  const quiet = check();
  assert.equal(quiet.status, 1, quiet.out);
  assert.match(quiet.out, /the path <private>-notes\.md/);
});
