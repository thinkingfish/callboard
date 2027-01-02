// The limit on a file's length (test/sizes.ts), on this repository and as a rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './base.ts';
import { asSizeLimits, isSized, linesOf, SIZE_LIMITS_FILE, type SizeLimits, sizeProblems } from './sizes.ts';
import { execFileSync } from '../src/spawn.ts';

test('no file of src/ or test/ is over its limit, and no limit is left that none needs', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', 'src', 'test'], { cwd: ROOT, encoding: 'utf8' }).split('\0');
  const sizes = new Map([...new Set(files)].filter((f) => isSized(f) && existsSync(join(ROOT, f))).map((f) => [f, linesOf(readFileSync(join(ROOT, f), 'utf8'))]));
  assert.deepEqual(sizeProblems(asSizeLimits(readFileSync(join(ROOT, SIZE_LIMITS_FILE), 'utf8')), sizes), []);
});

const D: SizeLimits = { lines: 1000, files: { 'src/big.ts': { lines: 1600, why: 'older than the limit' } } };

test('a file past the limit, or past its own, is named with what to do', () => {
  assert.deepEqual(sizeProblems(D, new Map([['src/a.ts', 1000], ['src/big.ts', 1600]])), []);
  assert.deepEqual(sizeProblems(D, new Map([['src/a.ts', 1001], ['src/big.ts', 1601]])), [
    'src/a.ts has 1001 lines, over its limit of 1000: split it by subject, or give it a limit of its own in test/size-limits.json (1200), with why, for the reviewer to weigh',
    'src/big.ts has 1601 lines, over its limit of 1600: split it by subject, or raise its limit in test/size-limits.json (1800), with why, for the reviewer to weigh',
  ]);
});

test('a limit for a file that is gone, or that is short now, is to be taken out', () => {
  assert.deepEqual(sizeProblems(D, new Map()), ['src/big.ts, in test/size-limits.json, is not there: take it out']);
  assert.deepEqual(sizeProblems(D, new Map([['src/big.ts', 900]])), ['src/big.ts has 900 lines and needs no limit of its own: take it out of test/size-limits.json']);
});

test('the code is held to it, the page and its styles too, and no fixture', () => {
  assert.deepEqual(['src/a.ts', 'src/core/b.cjs', 'src/console.html', 'src/console/page.css', 'test/a.test.ts', 'test/sim/b.ts', 'test/fixtures/c.ts', 'test/sim/fixtures/c.ts', 'test/areas.json', 'docs/a.md'].filter(isSized),
    ['src/a.ts', 'src/core/b.cjs', 'src/console.html', 'src/console/page.css', 'test/a.test.ts', 'test/sim/b.ts']);
});

test('limits that are not ones say what is wrong', () => {
  assert.throws(() => asSizeLimits('{}'), /says no limit/);
  assert.throws(() => asSizeLimits('{"lines": 10, "files": {"a.ts": {"lines": 20}}}'), /a\.ts needs "lines" over 10 and "why"/);
});

test('the last line counts with and without a newline at its end', () => {
  const text = (n: number) => Array.from({ length: n }, () => 'x').join('\n');
  assert.deepEqual([linesOf(''), linesOf('x'), linesOf('x\n'), linesOf(text(1000)), linesOf(`${text(1000)}\n`), linesOf(text(1001)), linesOf(`${text(1001)}\n`)], [0, 1, 1, 1000, 1000, 1001, 1001]);
});
