// Which files are the project's tests: the one answer for the runner
// (test/run.ts), CI's parts (test/parts.ts), the areas (test/areas.ts), what
// a change picks (test/changed.ts), and the tests that read the tests. A
// test is a file whose name ends in .test.ts, in test/ or any directory under
// it but a fixture's: one named fixtures, wherever it is, holds what tests
// read, which may be a project with tests of its own. check-scope.json says
// the same in globs, and test/scope.test.ts holds the two together.
// Its name does not end in .test.ts, so the suite does not run it.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Whether a path of the project, from its top, is in a fixture directory of the tests. */
export const isFixture = (path: string): boolean => /^test\/(?:.*\/)?fixtures\//.test(path);

/** Whether a path of the project, from its top, is a test file of its suite. */
export const isTestFile = (path: string): boolean => path.startsWith('test/') && path.endsWith('.test.ts') && !isFixture(path);

/** The project's test files, by their paths from its top, in order. */
export function testFiles(project: string): string[] {
  // By hand, as a recursive readdir would open the fixtures too. A link to a directory is not followed.
  const under = (dir: string): string[] => readdirSync(join(project, dir), { withFileTypes: true }).flatMap((d) => {
    const path = `${dir}/${d.name}`;
    return !d.isDirectory() ? [path] : isFixture(`${path}/`) ? [] : under(path);
  });
  return under('test').filter(isTestFile).sort();
}
