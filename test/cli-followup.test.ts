// callboard private-check where Callboard's home is read-only, as in a Codex
// sandbox. No session starts; the follow-ups after convergence, and the push a
// private name holds, are in test/e2e-followup.test.ts. Also what a pass asks
// git when it has no follow-up to write.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { execFileSync } from '../src/spawn.ts';
import { basicInitiative, fakeGh, rows, seededConverged, setup, type Env } from './helpers.ts';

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

/** What Callboard runs git with from here on, one line a call. */
function gitCalls(e: Env): () => string[] {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = join(e.dir, 'git-bin');
  const log = join(e.dir, 'git-calls.log');
  mkdirSync(bin);
  writeFileSync(log, '');
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  e.env['PATH'] = `${bin}:${e.env['PATH'] ?? ''}`;
  return () => readFileSync(log, 'utf8').split('\n').filter(Boolean);
}

test('a pass reads what a follow-up prompt says of the repository only when it writes one', async (t) => {
  const e = setup(t);
  fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', scripts: { check: 'true' } }));
  e.git('add', 'package.json');
  e.git('commit', '-qm', 'Add a check');
  const calls = gitCalls(e);
  seededConverged(e, { task });
  const prompts = () => rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'pr-body'");
  await e.tickUntil('the prompt for a PR body', () => prompts().length === 1);
  // By the branches' names, not a commit's: whether there is a journal is asked for a prompt alone.
  const forPrompt = (c: string) => /^cat-file -e (main|feat\/demo):docs\/journal/.test(c);
  assert.ok(calls().some(forPrompt), 'the prompt was written from the repository');
  for (let i = 0; i < 2; i++) e.cb('tick');
  const before = calls().length;
  e.cb('tick');
  assert.deepEqual(calls().slice(before).filter(forPrompt), [], `a pass with no prompt to write asked git ${calls().length - before} times`);
  assert.equal(prompts().length, 1);
});
