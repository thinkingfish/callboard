// A lead types into a live session by hand (callboard typing), and releases
// it before the next pass: the developer never sees a [typed] item. Released
// after the pass, the item is the lead's, and goes away. What the developer
// types is still theirs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentDid, atPrompt, AUTHOR_STD, REVIEWER_STD, basicInitiative, rows, setup, typeInto, waitFor, waitForScreen } from './helpers.ts';

test('a lead\'s announced typing, released before or after the pass that hears of it, is never the developer\'s [typed] item', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [{ say: 'ready' }] }, ...AUTHOR_STD],
    reviewer: REVIEWER_STD,
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'own-holds', '--initiative', 'demo');
  e.cb('start', task);
  const id = `${task}.author`;
  const author = () => rows<{ state: string; status: string; adapter_ref: string }>(e, 'SELECT state, status, adapter_ref FROM participants WHERE id = ?', id)[0]!;
  await e.tickUntil('the author idle after its briefing', () => author().status === 'running' && author().state === 'idle');
  const ref = author().adapter_ref;
  const prompts = () => agentDid(prof, 'prompt', { role: 'author' });
  const types = async (text: string) => {
    const before = prompts();
    const ends = agentDid(prof, 'turn-end', { role: 'author' });
    await waitForScreen(e, ref, 'the author at its prompt', atPrompt);
    typeInto(e, ref, text);
    await waitFor(`the author to answer "${text}"`, () => prompts() > before && agentDid(prof, 'turn-end', { role: 'author' }) > ends, { env: e });
  };

  // Typed and released before any pass.
  e.cb('typing', id, '--as', 'claude-lead');
  await types('Please rebase onto main.');
  assert.match(e.cb('release', id, '--as', 'claude-lead'), /demo\.1\.author released; the next pass will not hold it/);
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[typed\]/);
  assert.doesNotMatch(e.cb('attention', '--delegated'), /\[typed\]/);

  // A pass hears of it first: the lead's item, until its release.
  e.cb('typing', id, '--as', 'claude-lead');
  await types('Then run the check.');
  e.cb('tick');
  assert.doesNotMatch(e.cb('attention'), /\[typed\]/);
  assert.match(e.cb('attention', '--delegated'), /\[typed\][\s\S]*fake-author was typed into at .* by claude-lead/);
  e.cb('release', id, '--as', 'claude-lead');
  assert.doesNotMatch(e.cb('attention', '--delegated'), /\[typed\]/);

  // The developer's typing holds as the developer's, and the lead cannot release it.
  await types('What are you working on?');
  e.cb('tick');
  assert.match(e.cb('attention'), /\[typed\][\s\S]*callboard release demo\.1\.author/);
  assert.match(e.cbRaw({}, 'release', id, '--as', 'claude-lead').out, /stays the developer's to release/);
});
