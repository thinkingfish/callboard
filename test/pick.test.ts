// What a change picks of the tests (test/pick.ts), and where its lines are in
// an older record of a file (test/blocks.ts): the pure rules.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Areas } from './areas.ts';
import { type FileRecord, inOther, linesOf, ranBlock } from './blocks.ts';
import { type PickInput, pickLines, pickTests } from './pick.ts';

const D: Areas = {
  areas: [
    { name: 'paint', about: 'paint', source: ['src/paint.ts'], tests: ['test/paint.test.ts', 'test/cli-paint.test.ts', 'test/e2e-paint.test.ts'] },
    { name: 'wood', about: 'wood', source: ['src/wood.ts'], tests: ['test/wood.test.ts', 'test/cli-wood.test.ts'] },
    { name: 'glue', about: 'glue', source: ['src/glue.ts'], tests: ['test/glue.test.ts'] },
  ],
  shared: ['src/cli.ts'], core: ['test/core.test.ts'], unseen: { 'src/page.html': ['test/page.test.ts'] }, unrecorded: [], lightSeconds: 2, testsPerBlock: 1,
};
const COST = new Map([['test/core.test.ts', 500], ['test/paint.test.ts', 300], ['test/cli-paint.test.ts', 9000], ['test/e2e-paint.test.ts', 20_000], ['test/wood.test.ts', 200], ['test/cli-wood.test.ts', 4000], ['test/page.test.ts', 9000]]);
const SUITE = [...COST.keys(), 'test/glue.test.ts', 'test/docs.test.ts'];
const NOTHING: PickInput = { paths: [], blocks: [], docTests: [], docs: false, suite: SUITE, failed: [], named: [], cost: COST };
const pick = (o: Partial<PickInput>, d = D) => pickTests({ ...NOTHING, ...o }, d);
const files = (o: Partial<PickInput>, d = D) => Object.fromEntries(pick(o, d).files);
const CORE = { 'test/core.test.ts': 'the core' };

test('a change runs the tests it touches, those that failed, the core, and the light tests of its area; nothing changed runs nothing', () => {
  assert.deepEqual(files({}), {});
  assert.deepEqual(files({ failed: ['test/wood.test.ts'] }), { 'test/wood.test.ts': 'failed since the last pass' });
  assert.deepEqual(files({ paths: ['src/paint.ts', 'test/cli-wood.test.ts'], failed: ['test/e2e-paint.test.ts', 'test/gone.test.ts'], named: ['test/docs.test.ts'] }), {
    'test/docs.test.ts': 'named', 'test/cli-wood.test.ts': 'changed', 'test/e2e-paint.test.ts': 'failed since the last pass',
    ...CORE, 'test/paint.test.ts': 'light, of paint', 'test/wood.test.ts': 'light, of wood',
  });
  assert.deepEqual(files({ paths: ['src/glue.ts'] }), CORE, 'a test whose cost is not known is not light');
  assert.deepEqual(files({ paths: ['Makefile'] }), CORE, 'a file of no area runs the core');
  assert.deepEqual(files({ paths: ['src/page.html'] }), { ...CORE, 'test/page.test.ts': 'reads src/page.html' });
});

test('a changed block brings in the cheapest test of its area that ran it, unless one picked did', () => {
  const at = (tests: string[]) => ({ path: 'src/paint.ts', at: '12-14', tests });
  const heavy = ['test/e2e-paint.test.ts', 'test/cli-paint.test.ts', 'test/cli-wood.test.ts'];
  assert.equal(files({ paths: ['src/paint.ts'], blocks: [at(heavy)] })['test/cli-paint.test.ts'], 'ran src/paint.ts:12-14');
  assert.deepEqual(Object.keys(files({ paths: ['src/paint.ts'], blocks: [at(heavy)] })).filter((f) => heavy.includes(f)), ['test/cli-paint.test.ts'], 'one test, and none of another area, though it is cheaper');
  assert.deepEqual(Object.keys(files({ paths: ['src/paint.ts'], blocks: [at([...heavy, 'test/paint.test.ts'])] })).filter((f) => heavy.includes(f)), [], 'the light test ran it');
  assert.deepEqual(Object.keys(files({ paths: ['src/paint.ts'], blocks: [at(heavy)] }, { ...D, testsPerBlock: 2 })).filter((f) => heavy.includes(f)), ['test/cli-paint.test.ts', 'test/e2e-paint.test.ts']);
});

test("a shared file's block takes any test that ran it, and brings in no area's light tests", () => {
  const got = pick({ paths: ['src/cli.ts'], blocks: [{ path: 'src/cli.ts', at: '7', tests: ['test/cli-paint.test.ts', 'test/cli-wood.test.ts'] }] });
  assert.deepEqual(Object.fromEntries(got.files), { ...CORE, 'test/cli-wood.test.ts': 'ran src/cli.ts:7' });
  assert.deepEqual(got.areas, [{ name: 'wood', ran: 1, of: 2 }]);
});

test('a block no test is known to run is named, and what ran and what did not', () => {
  const p = pick({ paths: ['src/paint.ts'], blocks: [{ path: 'src/paint.ts', at: 'after 3', tests: [] }, { path: 'src/paint.ts', at: '9', tests: ['test/cli-wood.test.ts'] }] });
  assert.deepEqual(pickLines(p, D), [
    '  test/core.test.ts (the core)', '  test/paint.test.ts (light, of paint)', 'areas: paint 1 of 3', 'areas not run: wood, glue',
    'changed blocks no test of theirs is known to run: 2 (src/paint.ts:after 3, src/paint.ts:9)',
  ]);
});

test('docs alone run the tests that read docs, and not the core; docs beside code run both', () => {
  const docs = { docTests: ['test/docs.test.ts'] };
  assert.deepEqual(files({ ...docs, docs: true, paths: ['README.md'] }), { 'test/docs.test.ts': 'reads docs' });
  assert.deepEqual(files({ ...docs, paths: ['README.md', 'src/glue.ts'] }), { ...CORE, 'test/docs.test.ts': 'reads docs' });
});

const TEXT = ['import x;', 'export function a() {', '  if (y) {', '    b();', '  }', '  return 1;', '}', '', 'const z = 1;', ''].join('\n');
/** What V8 says of TEXT when a ran and its if did not: function spans with their blocks, [start, end, ran]. */
const spans = (): number[][] => {
  const [fn, end] = [TEXT.indexOf('export function a'), TEXT.indexOf('}\n\n') + 1];
  const block = TEXT.indexOf('{\n    b');
  return [[0, TEXT.length, 1], [fn, end, 1, block, TEXT.indexOf('  }') + 3, 0]];
};

test('a record says which lines ran, and at which a line added after them would run, but at the top level of a file', () => {
  const r: FileRecord = { blob: 'b', ...linesOf(TEXT, [spans()]) };
  assert.deepEqual(r.ran, [1, 3, 6, 9], 'a() ran but for the block of its if, whose own line did; a blank line is nothing');
  assert.ok(ranBlock(r, { start: 6, count: 1 }));
  assert.ok(!ranBlock(r, { start: 4, count: 1 }));
  assert.ok(ranBlock(r, { start: 4, count: 3 }), 'a change that reaches into a line that ran');
  assert.ok(ranBlock(r, { start: 2, count: 0 }), 'added at the start of a()');
  assert.ok(ranBlock(r, { start: 6, count: 0 }));
  assert.ok(!ranBlock(r, { start: 3, count: 0 }), 'added in the block that did not run');
  for (const top of [0, 1, 8, 9]) assert.ok(!ranBlock(r, { start: top, count: 0 }), `added after line ${top}, where every test that loads the file would run it`);
});

test('two processes of a test add up', () => {
  const never = [[0, TEXT.length, 1], [TEXT.indexOf('export function a'), TEXT.indexOf('}\n\n') + 1, 0]];
  assert.deepEqual(linesOf(TEXT, [never]).ran, [1, 1, 9, 9]);
  assert.deepEqual(linesOf(TEXT, [never, spans()]).ran, [1, 3, 6, 9]);
});

test('a line is found in a record of another text of its file: moved lines where they went, a changed one where it was', () => {
  // The other text lacks the two lines after 2, has 7 as 5 to 6, and one more after 9.
  const hunks = [{ start: 3, count: 2, to: 2, toCount: 0 }, { start: 7, count: 1, to: 5, toCount: 2 }, { start: 9, count: 0, to: 9, toCount: 1 }];
  const at = (start: number, count: number) => inOther({ start, count }, hunks);
  assert.deepEqual(at(1, 2), { start: 1, count: 2 });
  assert.equal(at(3, 2), null, 'lines the other text has none of');
  assert.deepEqual(at(5, 2), { start: 3, count: 2 });
  assert.deepEqual(at(7, 1), { start: 5, count: 2 });
  assert.deepEqual(at(8, 2), { start: 7, count: 2 });
  assert.deepEqual(at(10, 1), { start: 10, count: 1 });
  assert.deepEqual(at(5, 0), { start: 3, count: 0 }, 'an insertion after line 5');
  assert.equal(at(3, 0), null, 'one after a line the other text has not');
  assert.deepEqual(at(0, 0), { start: 0, count: 0 });
});
