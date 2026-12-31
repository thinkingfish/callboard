// A session whose turn ends on an error from the API, as its transcript
// records and no hook says: Callboard asks it to go on, and it does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advance, agentDid, basicInitiative, rows, setup } from './helpers.ts';

test('a session whose turn ends on a connection error is asked to go on by itself after the pause, and finishes', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author', do: [{ apiError: 'API Error: Connection lost mid-response. The response above may be incomplete.' }] },
      { match: 'ended on an error from the service', do: [{ commit: { file: 'retry.txt', text: '3\n', message: 'Add retries' } }, { submit: { inputs: ['retry.txt'] } }] },
    ],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('the turn over', () => agentDid(prof, 'turn-end', { role: 'author' }) === 1);
  // The watcher reads a transcript at most every 30 s on its clock.
  advance(e, 31_000);
  await e.tickUntil('the error taken in', () => rows(e, "SELECT 1 FROM hook_events WHERE event = 'turn-failed'").length === 1);
  await e.tickUntil('the session idle', () => rows(e, "SELECT 1 FROM participants WHERE role = 'author' AND state = 'idle'").length === 1);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'go-on'").length, 0);
  assert.match(e.cb('status'), /its turn ended on an error \("API Error: Connection lost/);
  assert.doesNotMatch(e.cb('attention'), /\[stopped\]/);

  advance(e, 5 * 60_000);
  await e.tickUntil('its submission', () => rows(e, 'SELECT 1 FROM submissions').length === 1);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'go-on' AND status = 'sent'").length, 1);
});
