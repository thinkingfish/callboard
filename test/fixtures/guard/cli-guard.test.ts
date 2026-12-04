// A CLI file for test/e2e-tier-guard.test.ts: its name puts it in the CLI
// tier, where setup (test/helpers.ts) fails a test that starts a tmux
// server. It lives outside test/'s top level, so the suite does not run it.
import { test } from 'node:test';
import { setup } from '../../helpers.ts';

test('starts a session', (t) => {
  const e = setup(t);
  e.tmux('new-session', '-d', '-s', `${e.tag}probe`, 'sleep 600');
});

test('starts a session and cleans up before it ends', (t) => {
  const e = setup(t);
  e.tmux('new-session', '-d', '-s', `${e.tag}probe`, 'sleep 600');
  e.cleanup();
});

test('starts none', (t) => {
  const e = setup(t);
  e.cb('status');
});
