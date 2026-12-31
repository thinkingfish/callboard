// The advisor's points (src/core/points.ts): how a list becomes points, how
// the author's answers read, and when a claimed fix counts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerWords, countsFixed, listItems, parseSettle, withoutPoints } from '../src/core/points.ts';

test('each top-level item of a list is a point, whole, with what is nested under it', () => {
  assert.deepEqual(listItems('- Too few tries. `a.ts:1`\n  It waits.\n  - nested\n- Another.\n'), { items: ['Too few tries. `a.ts:1`\nIt waits.\n- nested', 'Another.'], problem: null });
  assert.deepEqual(listItems('1. One.\n2) Two.\n\n   More of two.'), { items: ['One.', 'Two.\n\nMore of two.'], problem: null });
  // A marker inside fenced code starts no point.
  assert.deepEqual(listItems('- It prints:\n  ```sh\n- not one\n  ```\n- Two.').items.length, 2);
  assert.match(listItems('Too few tries.').problem!, /a list/);
  assert.match(listItems('First this.\n- Then a point.').problem!, /before its first item/);
  assert.match(listItems('- \n- b').problem!, /says nothing/);
});

const names = ['B459.1', 'B459.2', 'K24.1'];
const settle = (text: string) => parseSettle(text, names);

test('an author answers each point with one line: fixed in a commit, the text, or both, or kept', () => {
  const r = settle('B459.1 fixed in 1234abcd: retries five times\n- `B459.2` kept: three is enough,\n  see the brief\nK24.1 fixed in abcdef1234 and text: says so now\n');
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.answers, [
    { name: 'B459.1', kept: false, commit: '1234abcd', text: false, why: 'retries five times' },
    { name: 'B459.2', kept: true, commit: null, text: false, why: 'three is enough, see the brief' },
    { name: 'K24.1', kept: false, commit: 'abcdef1234', text: true, why: 'says so now' },
  ]);
  assert.deepEqual(settle('B459.1 fixed in text: a\nB459.2 kept: b\nK24.1 kept: c').answers[0], { name: 'B459.1', kept: false, commit: null, text: true, why: 'a' });
});

test('an answer that leaves a point out, names one twice or one unknown, or gives no reason is refused', () => {
  assert.match(settle('B459.1 kept: a\nB459.2 kept: b').problems.join(' '), /K24\.1 has no answer/);
  assert.match(settle('B459.1 kept: a\nB459.1 kept: b\nB459.2 kept: b\nK24.1 kept: c').problems.join(' '), /B459\.1 is answered twice/);
  assert.match(settle('B9.9 kept: a\nB459.1 kept: a\nB459.2 kept: b\nK24.1 kept: c').problems.join(' '), /B9\.9 is not a point/);
  assert.match(settle('B459.1 kept:\nB459.2 kept: b\nK24.1 kept: c').problems.join(' '), /B459\.1 gives no reason/);
  assert.match(settle('B459.1 fixed: a\nB459.2 kept: b\nK24.1 kept: c').problems.join(' '), /cannot be read/);
  assert.match(settle('I looked at them.\nB459.1 kept: a\nB459.2 kept: b\nK24.1 kept: c').problems.join(' '), /cannot be read/);
});

test('a claimed fix counts only by the replacement it names', () => {
  const commit = { kept: 0, fix_commit: 'c', fix_text: 0 };
  const text = { kept: 0, fix_commit: null, fix_text: 1 };
  const both = { kept: 0, fix_commit: 'c', fix_text: 1 };
  const at = (hasCommit: boolean, newText: boolean) => [commit, text, both].map((p) => countsFixed(p, { hasCommit, newText }));
  assert.deepEqual(at(false, false), [false, false, false]);
  assert.deepEqual(at(true, false), [true, false, false]);
  assert.deepEqual(at(false, true), [false, true, false]);
  assert.deepEqual(at(true, true), [true, true, true]);
  assert.equal(countsFixed({ kept: 1, fix_commit: null, fix_text: 0 }, { hasCommit: true, newText: true }), false);
  assert.equal(countsFixed({ kept: null, fix_commit: null, fix_text: 0 }, { hasCommit: true, newText: true }), false, 'not answered');
});

test('what became of a point reads in one line', () => {
  const p = { kept: 0, fix_commit: '1234567890abcdef', fix_text: 1, answer: 'five tries now', fixed_at: 'x' };
  assert.equal(answerWords(p), 'fixed in 1234567890 and the text: five tries now');
  assert.match(answerWords({ ...p, fixed_at: null }, { hasCommit: false, newText: true }), /^open: the author says it is fixed, but not in this commit: five tries now/);
  assert.match(answerWords({ ...p, fixed_at: null }, { hasCommit: true, newText: false }), /but not in this text/);
  assert.match(answerWords({ ...p, fixed_at: null }, { hasCommit: false, newText: false }), /but not in this commit or text/);
  assert.equal(answerWords({ ...p, kept: 1, fix_commit: null, fix_text: 0, fixed_at: null, answer: 'it is enough' }), 'kept: it is enough');
  assert.equal(answerWords({ kept: null, fix_commit: null, fix_text: 0, answer: null, fixed_at: null }), 'open: the author has not answered it');
});

test('a briefing leaves out the points that count as fixed, and a section with none left', () => {
  const b = '## Where I disagree\n\n- One. `a:1`\n  more\n- Two.\n\n## The bigger picture\n\nIt blocks demo.5.';
  assert.equal(withoutPoints(b, [1]), '## Where I disagree\n\n- Two.\n\n## The bigger picture\n\nIt blocks demo.5.');
  assert.equal(withoutPoints(b, [1, 2]), '## The bigger picture\n\nIt blocks demo.5.');
  assert.equal(withoutPoints(b, []), b);
  assert.equal(withoutPoints('## Where I disagree\n\n- One.', [1]), '');
});
