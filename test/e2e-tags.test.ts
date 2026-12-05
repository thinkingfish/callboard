// Two test homes whose directories hash to one tag (4 hex digits, so it
// happens about once in a full run's worth of homes across runs) must not
// both take it: they would share a tmux server and the same session names,
// the later home's launches would fail with `duplicate session`, and either
// one's cleanup would end the other's sessions. Each home claims its tag
// when setup makes it (test/tmux-server.ts); test/tag-claims.test.ts has
// the claims themselves, across processes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { basicInitiative, rows, setup, testRoot, type Env } from './helpers.ts';
import { claimHolder, tagOf } from './tmux-server.ts';

/** A directory, made, whose home (<dir>/home) takes this tag, as freeHomeDir would make one. */
function twinOf(tag: string): string {
  for (let n = 0; ; n++) {
    const dir = join(testRoot(), `cb-e2e-twin-${process.pid}-${n}`);
    if (tagOf(join(dir, 'home')) !== tag) continue;
    mkdirSync(dir);
    return dir;
  }
}

async function launch(e: Env): Promise<void> {
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  // A launch onto a server another home runs the same session names on fails with `duplicate session`.
  const failed = () => rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-failed'").map((r) => r.detail);
  await e.tickUntil('both sessions running, or a launch failed', () => failed().length > 0 || rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 2);
  assert.deepEqual(failed(), [], `no launch of the home with tag ${e.tag} failed`);
}

test('a home whose directory hashes to the tag of a home made before it takes another tag, and both homes launch sessions of their own', async (t) => {
  // Both homes are made before either starts its tmux server: until then, no socket file shows the first one's tag taken.
  const first = setup(t);
  const twin = twinOf(first.tag);
  t.after(() => rmSync(twin, { recursive: true, force: true }));
  const second = setup(t, { tries: [twin] });
  await launch(first);
  await launch(second);
  assert.notEqual(second.tag, first.tag, 'the second home took a tag of its own');
  assert.ok(!existsSync(twin), 'the directory that would have shared the tag is gone');
  assert.equal(claimHolder(first.tag), first.dir);
  assert.equal(claimHolder(second.tag), second.dir);
  // On servers of their own, unless both share the default server (CALLBOARD_TEST_SHARED_TMUX=1), where each has the server ''.
  if (first.server) assert.notEqual(second.server, first.server);
  const names = (e: Env) => e.sessions().sort();
  assert.deepEqual(names(first), [`${first.tag}demo-1-author-L1`, `${first.tag}demo-1-reviewer-L2`]);
  assert.deepEqual(names(second), [`${second.tag}demo-1-author-L1`, `${second.tag}demo-1-reviewer-L2`]);
  // Each cleanup ends its own sessions alone, and lets go of its own tag.
  second.cleanup();
  assert.equal(claimHolder(second.tag), null);
  assert.deepEqual(names(first), [`${first.tag}demo-1-author-L1`, `${first.tag}demo-1-reviewer-L2`], 'the first home\'s sessions run on');
  assert.equal(claimHolder(first.tag), first.dir);
});
