// The pure rules for a task's name: what task name takes, and what a task
// without a name shows beside its ID instead.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NAME_MAX, nameProblem, nameText, taskLabel, taskName, titleBeyond, titleWords } from '../src/core/names.ts';

test('a name is the text on one line, at most 32 characters, never empty', () => {
  assert.equal(nameText('  advisor\n  console '), 'advisor console');
  assert.equal(nameProblem('lanes'), null);
  assert.equal(nameProblem('x'.repeat(NAME_MAX)), null);
  assert.match(nameProblem('x'.repeat(NAME_MAX + 1))!, /^the name is 33 characters; keep it to two to four words, at most 32 characters/);
  assert.match(nameProblem('   ')!, /^the name is empty/);
});

test("a task without a name shows its title's first words, marked as cut; without a title, its branch", () => {
  const title = "Runs each workspace's sessions in a bubblewrap namespace, so an agent cannot read another workspace's files.";
  assert.equal(titleWords(title), "Runs each workspace's sessions…");
  assert.equal(titleWords('Fixes the gate.'), 'Fixes the gate', 'a short title is whole, without its full stop');
  assert.equal(titleWords('Supercalifragilisticexpialidocious-and-more-words-joined'), 'Supercalifragilisticexpialidoci…');
  assert.ok(titleWords('Abcdefghijklmnop qrstuvwxyzabcdef ghijk').length <= NAME_MAX);
  assert.equal(taskName({ name: 'lanes', title, branch: 'each-workspace-s' }), 'lanes');
  assert.equal(taskName({ name: '', title, branch: 'each-workspace-s' }), "Runs each workspace's sessions…");
  assert.equal(taskName({ name: '', title: '', branch: 'each-workspace-s' }), 'each-workspace-s', 'never nothing');
  assert.equal(taskLabel({ id: 'callboard.48', name: 'lanes', title, branch: 'b' }), 'callboard.48 lanes');
  assert.equal(taskLabel({ id: 'demo.1' }), 'demo.1');
  // The title is shown after the name only when it says more: never the same words twice.
  assert.equal(titleBeyond({ name: 'lanes', title }), title);
  assert.equal(titleBeyond({ name: '', title: 'Fixes the gate' }), '');
  assert.equal(titleBeyond({ name: '', title }), title);
  assert.equal(titleBeyond({ name: 'x', title: '' }), '');
});

test("a push's summary names the task beside its ID", async () => {
  const { pushSummary } = await import('../src/notify.ts');
  const item = { key: 'converged:callboard.48:3', kind: 'converged', initiative: 'M1', task: 'callboard.48', text: 'Task callboard.48 converged.', action: '', at: null };
  assert.equal(pushSummary({ ...item, name: 'lanes' }), '[converged] callboard.48 lanes: Task callboard.48 converged.');
  assert.equal(pushSummary(item), '[converged] callboard.48: Task callboard.48 converged.', 'an item read before names, or of a task gone, keeps its ID');
});
