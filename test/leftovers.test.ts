// What the leftovers check reports of a test directory a run left behind
// (leftIn in test/leftovers.ts): every path by name, a spool entry's text,
// and nothing a link points to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { leftIn } from './leftovers.ts';
import { tempDir } from './helpers.ts';

test('a left directory is listed by name, with the text of its spool entries, cut at 2 KiB', (t) => {
  const dir = join(tempDir(t), 'cb-e2e-x');
  mkdirSync(join(dir, 'home', 'spool'), { recursive: true });
  writeFileSync(join(dir, 'home', 'spool', '001-hook-a.json'), '{"kind":"hook","event":"Stop","launch":"3"}');
  writeFileSync(join(dir, 'home', 'spool', '002-hook-b.json'), `{"pad":"${'x'.repeat(3000)}"}`);
  writeFileSync(join(dir, 'home', 'callboard.db'), 'not shown');
  assert.deepEqual(leftIn(dir), [
    'home',
    'home/callboard.db',
    'home/spool',
    'home/spool/001-hook-a.json "{\\"kind\\":\\"hook\\",\\"event\\":\\"Stop\\",\\"launch\\":\\"3\\"}"',
    `home/spool/002-hook-b.json ${JSON.stringify(`{"pad":"${'x'.repeat(2048 - 8)}`)}`,
  ]);
});

test('a link is listed by its name only: neither a file nor a directory it points to outside is read or listed', (t) => {
  const outside = tempDir(t);
  writeFileSync(join(outside, 'marker.json'), 'outside-marker');
  mkdirSync(join(outside, 'spool'));
  writeFileSync(join(outside, 'spool', 'inner.json'), 'inner-marker');
  const dir = join(tempDir(t), 'cb-test-demo');
  mkdirSync(join(dir, 'home', 'spool'), { recursive: true });
  symlinkSync(join(outside, 'marker.json'), join(dir, 'home', 'spool', 'link.json'));
  symlinkSync(join(outside, 'spool'), join(dir, 'dirlink'));
  const got = leftIn(dir);
  assert.deepEqual(got, ['dirlink', 'home', 'home/spool', 'home/spool/link.json']);
  assert.doesNotMatch(got.join(' '), /marker/);
});

test('a left entry that is itself a link is reported as one, and what it points to is neither listed nor read', (t) => {
  const outside = tempDir(t);
  mkdirSync(join(outside, 'home', 'spool'), { recursive: true });
  writeFileSync(join(outside, 'home', 'spool', '001-hook-a.json'), 'outside-marker');
  const root = tempDir(t);
  symlinkSync(outside, join(root, 'cb-test-link'));
  assert.deepEqual(leftIn(join(root, 'cb-test-link')), ['(a link, not followed)']);
});

test('at most 40 paths are listed', (t) => {
  const dir = join(tempDir(t), 'cb-e2e-y');
  mkdirSync(dir);
  for (let i = 0; i < 60; i++) writeFileSync(join(dir, `f${String(i).padStart(2, '0')}`), '');
  assert.equal(leftIn(dir).length, 40);
});
