// What a change picks of the tests, where CI runs the rest: the pure rule.
// A wrong guess costs a later CI failure, not a missed bug, so when in doubt
// it stays small. What changed, and which tests ran it, is read in
// test/changed.ts; the areas are test/areas.json's.
//
// A pick is, in this order, each file with the first reason it has:
//
// 1. the test files the change touches, and those that failed since the last
//    pass, which run until they pass whole;
// 2. the core;
// 3. the light files of each area the change touches (at most lightSeconds
//    of CPU time each), and the tests that read a file V8 records nothing of;
// 4. for each changed block, the cheapest tests that ran it, unless enough
//    of those picked did: of the block's own area, or, for a shared file, any.
//
// A change to docs alone runs the tests that read docs, and 1, not the core.
// Its name does not end in .test.ts, so the suite does not run it.
import { type Area, areaOf, type Areas } from './areas.ts';

/** A run of lines the change replaces or removes, or the point where it adds some, and the tests recorded to have run it. */
export interface Block {
  path: string;
  /** Where it is in the text the change is measured from: "12", "12-14", or "after 12". */
  at: string;
  tests: string[];
}

export interface PickInput {
  /** The paths that changed. */
  paths: string[];
  blocks: Block[];
  /** The tests that read a changed doc; docs says that only docs changed. */
  docTests: string[];
  docs: boolean;
  /** The test files there are, and those that failed since the last pass. */
  suite: string[];
  failed: string[];
  /** Files named on the command line. */
  named: string[];
  /** Each test's CPU time in ms, where one is known. */
  cost: ReadonlyMap<string, number>;
}

export interface Pick {
  /** Each file and why it runs, in the order picked. */
  files: Map<string, string>;
  /** The areas of the files that changed, and any other whose tests run: how many of its tests run, of how many. */
  areas: { name: string; ran: number; of: number }[];
  /** The changed blocks no test is known to run. */
  unknown: Block[];
}

export function pickTests(i: PickInput, d: Areas): Pick {
  const suite = new Set(i.suite);
  const files = new Map<string, string>();
  const add = (f: string, why: string) => {
    if (suite.has(f) && !files.has(f)) files.set(f, why);
  };
  for (const f of i.named) add(f, 'named');
  for (const f of i.paths) add(f, 'changed');
  for (const f of i.failed) add(f, 'failed since the last pass');
  const changed = new Map(i.paths.map((p) => [p, areaOf(p, d)] as const));
  const touched = new Set([...changed.values()].filter((a): a is Area => a !== null));
  const unknown: Block[] = [];
  if (i.paths.length && !i.docs) {
    for (const f of d.core) add(f, 'the core');
    for (const p of i.paths) for (const f of d.unseen[p] ?? []) add(f, `reads ${p}`);
    for (const a of touched) for (const f of a.tests) if ((i.cost.get(f) ?? Infinity) <= d.lightSeconds * 1000) add(f, `light, of ${a.name}`);
    const byCost = (a: string, b: string) => (i.cost.get(a) ?? Infinity) - (i.cost.get(b) ?? Infinity) || (a < b ? -1 : 1);
    const asked = i.blocks.map((b) => {
      const own = changed.get(b.path) ?? areaOf(b.path, d);
      return { b, tests: b.tests.filter((t) => suite.has(t) && (d.shared.includes(b.path) || !own || own.tests.includes(t))) };
    });
    // The blocks the fewest tests ran first: what they bring in may serve the rest.
    for (const { b, tests } of asked.sort((x, y) => x.tests.length - y.tests.length)) {
      if (!tests.length) {
        unknown.push(b);
        continue;
      }
      let have = tests.filter((t) => files.has(t)).length;
      for (const t of tests.filter((x) => !files.has(x)).sort(byCost)) {
        if (have >= d.testsPerBlock) break;
        add(t, `ran ${b.path}:${b.at}`);
        have++;
      }
    }
  }
  for (const f of i.docTests) add(f, 'reads docs');
  const areas = d.areas.map((a) => ({ name: a.name, ran: a.tests.filter((t) => files.has(t)).length, of: a.tests.filter((t) => suite.has(t)).length, touched: touched.has(a) }))
    .filter((a) => a.touched || a.ran).map(({ name, ran, of }) => ({ name, ran, of }));
  return { files, areas, unknown };
}

const some = (list: string[], most: number) => `${list.slice(0, most).join(', ')}${list.length > most ? `, and ${list.length - most} more` : ''}`;

/** The pick in lines, for a summary or --list: each file and why, the areas that ran and those that did not, and the blocks nothing is known to run. */
export function pickLines(p: Pick, d: Areas): string[] {
  const byWhy = new Map<string, string[]>();
  for (const [f, why] of p.files) byWhy.set(why, [...(byWhy.get(why) ?? []), f]);
  const idle = d.areas.filter((a) => !p.areas.some((x) => x.name === a.name)).map((a) => a.name);
  return [
    ...[...byWhy].flatMap(([why, files]) => files.map((f) => `  ${f} (${why})`)),
    `areas: ${p.areas.length ? p.areas.map((a) => `${a.name} ${a.ran === a.of ? `whole (${a.of})` : `${a.ran} of ${a.of}`}`).join(', ') : 'none'}`,
    ...(idle.length && p.areas.length ? [`areas not run: ${idle.join(', ')}`] : []),
    ...(p.unknown.length ? [`changed blocks no test of theirs is known to run: ${p.unknown.length} (${some(p.unknown.map((b) => `${b.path}:${b.at}`), 5)})`] : []),
  ];
}
