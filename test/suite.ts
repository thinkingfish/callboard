// Which files are the project's tests: the one answer for the runner
// (test/run.ts), CI's parts (test/parts.ts), the areas (test/areas.ts), what
// a change picks (test/changed.ts), and the tests that read the tests. A
// test is a file whose name ends in .test.ts, in test/ or any directory under
// it but a fixture's: one named fixtures, wherever it is, holds what tests
// read, which may be a project with tests of its own. check-scope.json says
// the same in globs, and test/scope.test.ts holds the two together.
// Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';

/** Whether a path of the project, from its top, is in a fixture directory of the tests. */
export const isFixture = (path: string): boolean => /^test\/(?:.*\/)?fixtures\//.test(path);

/** Whether a path of the project, from its top, is a test file of its suite. */
export const isTestFile = (path: string): boolean => path.startsWith('test/') && path.endsWith('.test.ts') && !isFixture(path);

/** The project's test files, by their paths from its top, in order. */
export function testFiles(project: string): string[] {
  // One call lists every directory, which test/reads-preload.ts records as a listing of test/, whatever is in it.
  return readdirSync(join(project, 'test'), { recursive: true, withFileTypes: true })
    .filter((d) => !d.isDirectory()).map((d) => relative(project, join(d.parentPath, d.name))).filter(isTestFile).sort();
}
