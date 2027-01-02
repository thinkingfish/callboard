// The areas of the code (test/areas.json): every source and test file is in
// one, so a change picks tests from it (test/pick.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { areaOf, areaProblems, type Areas, asAreas, AREAS_FILE } from './areas.ts';
import { ROOT } from './base.ts';
import { execFileSync } from '../src/spawn.ts';

/** The repository's files, those not added yet among them. Asked of git, which reads none: a listing of the top would count as reading the docs. */
function filesHere(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  return [...new Set(out)].filter((f) => !/^(?:src|test)\//.test(f) || existsSync(join(ROOT, f)));
}

test('every source file and test file of this repository is in one area, and every file the areas name is there', () => {
  const d = asAreas(readFileSync(join(ROOT, AREAS_FILE), 'utf8'));
  assert.deepEqual(areaProblems(d, filesHere()), []);
});

const D: Areas = {
  areas: [
    { name: 'paint', about: 'paint', source: ['src/paint.ts', 'test/brush.ts'], tests: ['test/paint.test.ts'] },
    { name: 'wood', about: 'wood', source: ['src/wood/**'], tests: ['test/wood.test.ts', 'test/e2e-wood.test.ts'] },
  ],
  shared: ['src/cli.ts'], core: ['test/paint.test.ts'], unseen: {}, unrecorded: [], lightSeconds: 2, testsPerBlock: 1,
};
const FILES = ['src/cli.ts', 'src/paint.ts', 'src/wood/oak.ts', 'test/brush.ts', 'test/paint.test.ts', 'test/wood.test.ts', 'test/e2e-wood.test.ts', 'test/fixtures/a.ts', 'README.md'];

test('a file no area claims, one two areas claim, and one that is gone are each named, with what to change', () => {
  assert.deepEqual(areaProblems(D, FILES), []);
  assert.deepEqual(areaProblems(D, [...FILES, 'src/glue.ts', 'test/glue.test.ts', 'test/pot.ts']), [
    'src/glue.ts is in no area: add "src/glue.ts" to "source" of the area it belongs to in test/areas.json (paint, wood)',
    'test/glue.test.ts is in no area: add "test/glue.test.ts" to "tests" of the area it belongs to in test/areas.json (paint, wood)',
    'test/pot.ts is in no area: add "test/pot.ts" to "source" of the area it belongs to in test/areas.json (paint, wood)',
  ]);
  assert.deepEqual(areaProblems(D, [...FILES, 'test/wood/saw.test.ts', 'test/wood/fixtures/b.test.ts']), [
    'test/wood/saw.test.ts is in no area: add "test/wood/saw.test.ts" to "tests" of the area it belongs to in test/areas.json (paint, wood)',
  ], 'a test in a subdirectory is a test, and a fixture there is none');
  const twice = { ...D, areas: [D.areas[0]!, { ...D.areas[1]!, source: ['src/wood/**', 'src/paint.ts', 'src/cli.ts'] }] };
  assert.deepEqual(areaProblems(twice, FILES), [
    'src/cli.ts is in wood and the shared files: leave it in one, in test/areas.json',
    'src/paint.ts is in paint and wood: leave it in one, in test/areas.json',
  ]);
  assert.deepEqual(areaProblems(D, FILES.filter((f) => f !== 'test/paint.test.ts' && f !== 'src/wood/oak.ts')), [
    'test/paint.test.ts, of "tests" of paint in test/areas.json, is not there: take it out, or name the file it became',
    'src/wood/**, of "source" of wood in test/areas.json, is not there: take it out, or name the file it became',
    'test/paint.test.ts, of "core" in test/areas.json, is not there: take it out, or name the file it became',
  ]);
});

test('a shared file is of no area, though a pattern takes it in', () => {
  assert.equal(areaOf('src/wood/oak.ts', D)?.name, 'wood');
  assert.equal(areaOf('test/e2e-wood.test.ts', D)?.name, 'wood');
  assert.equal(areaOf('src/cli.ts', { ...D, areas: [{ ...D.areas[1]!, source: ['src/**'] }] }), null);
});

test('a declaration that is not one says what is wrong', () => {
  assert.throws(() => asAreas('{}'), /test\/areas\.json: it has no "areas" list/);
  assert.throws(() => asAreas(JSON.stringify({ ...D, areas: [{ name: 'x' }] })), /each area has a "name"/);
  assert.throws(() => asAreas(JSON.stringify({ ...D, testsPerBlock: 0 })), /numbers above 0/);
});
