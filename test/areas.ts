// The areas of the code and their tests (test/areas.json): what npm run
// test:area runs by name, and what test/pick.ts picks a change's tests from.
// A file is in one area, but for the shared ones, which most areas change.
// test/areas.test.ts holds the declaration to the files there are.
// Its name does not end in .test.ts, so the suite does not run it.
import { globRe, matches } from '../src/core/scope.ts';

export const AREAS_FILE = 'test/areas.json';

export interface Area {
  name: string;
  about: string;
  /** Globs of the files it covers, test helpers and fixtures among them. */
  source: string[];
  tests: string[];
}

export interface Areas {
  areas: Area[];
  /** Files most areas change, which are in none: any test that ran a changed block of theirs counts. */
  shared: string[];
  /** The tests every pick runs. */
  core: string[];
  /** Files V8 records nothing of, each with the tests that read it. */
  unseen: Record<string, string[]>;
  /** Tests run without the recorder, as it slows what they time by the clock. */
  unrecorded: string[];
  /** The most CPU time a light test uses. */
  lightSeconds: number;
  /** How many tests a changed block asks for. */
  testsPerBlock: number;
}

/** The declaration in the file's text; throws, saying what is wrong with it. */
export function asAreas(text: string): Areas {
  const j = JSON.parse(text) as Partial<Areas> | null;
  const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
  const bad = (what: string): never => {
    throw new Error(`${AREAS_FILE}: ${what}`);
  };
  if (!j || !Array.isArray(j.areas)) return bad('it has no "areas" list');
  for (const a of j.areas) if (!a || typeof a.name !== 'string' || typeof a.about !== 'string' || !strings(a.source) || !strings(a.tests)) bad('each area has a "name", an "about", and the lists "source" and "tests"');
  for (const k of ['shared', 'core', 'unrecorded'] as const) if (!strings(j[k])) bad(`"${k}" is a list of files`);
  if (!j.unseen || !Object.values(j.unseen).every(strings)) bad('"unseen" gives each file a list of tests');
  if (!(j.lightSeconds! > 0) || !(Number.isInteger(j.testsPerBlock) && j.testsPerBlock! > 0)) bad('"lightSeconds" and "testsPerBlock" are numbers above 0');
  return j as Areas;
}

/** The area that covers a file, or that a test is of; null for a shared file or one no area claims. */
export function areaOf(file: string, d: Areas): Area | null {
  if (d.shared.includes(file)) return null;
  return d.areas.find((a) => a.tests.includes(file) || matches(file, a.source)) ?? null;
}

/** Whether a file has to be in an area: the source, the tests, and what the tests are made of. */
const claimed = (f: string) => /^src\/.*\.(?:[cm]?[jt]s|html)$/.test(f) || /^test\/(?!fixtures\/).*\.ts$/.test(f);
const isTest = (f: string) => /^test\/[^/]*\.test\.ts$/.test(f);

/** What is wrong between the declaration and the files there are, a line each, with what to do. */
export function areaProblems(d: Areas, files: string[]): string[] {
  const out: string[] = [];
  const there = new Set(files);
  for (const f of files.filter(claimed)) {
    const key = isTest(f) ? 'tests' : 'source';
    const of = d.areas.filter((a) => (key === 'tests' ? a.tests.includes(f) : matches(f, a.source)));
    const names = [...of.map((a) => a.name), ...(d.shared.includes(f) ? ['the shared files'] : [])];
    if (!names.length) out.push(`${f} is in no area: add "${f}" to "${key}" of the area it belongs to in ${AREAS_FILE} (${d.areas.map((a) => a.name).join(', ')})`);
    if (names.length > 1) out.push(`${f} is in ${names.join(' and ')}: leave it in one, in ${AREAS_FILE}`);
  }
  const gone = (f: string, where: string) => out.push(`${f}, ${where} in ${AREAS_FILE}, is not there: take it out, or name the file it became`);
  for (const a of d.areas) {
    for (const f of a.tests) if (!there.has(f)) gone(f, `of "tests" of ${a.name}`);
    for (const g of a.source.filter((x) => !x.startsWith('!'))) if (!files.some((f) => globRe(g).test(f))) gone(g, `of "source" of ${a.name}`);
  }
  for (const k of ['shared', 'core', 'unrecorded'] as const) for (const f of d[k]) if (!there.has(f)) gone(f, `of "${k}"`);
  for (const [f, tests] of Object.entries(d.unseen)) for (const x of [f, ...tests]) if (!there.has(x)) gone(x, 'of "unseen"');
  return out;
}
