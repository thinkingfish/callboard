// Which converged changes the advisor reads (routeOf, src/core/routing.ts) in
// every combination of its facts, against rules written apart from it. That
// the rules are enough is checked too: each condition of the decision is taken
// out in turn, and made to hold always, and a rule must break each time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { givesFigure, MANY_ROUNDS, pathFacts, type Route, type RouteFacts, routeOf, sampled, secondOpinion, settledRoute } from '../src/core/routing.ts';
import { parseScopeDecl, type ScopeDecl } from '../src/core/scope.ts';
import { ROOT, tempDir } from './base.ts';

const VALUES: { [K in keyof RouteFacts]: readonly RouteFacts[K][] } = {
  setting: ['on', 'every', 'off'],
  readPath: [null, { file: 'src/db.ts', name: 'the database' }],
  linked: [null, 'demo.7'],
  shared: [null, { file: 'src/a.ts', task: 'demo.8' }],
  rounds: [0, MANY_ROUNDS - 1, MANY_ROUNDS],
  docs: [false, true],
  onlySkipped: [null, 'the console page'],
  reviewer: [null, { yes: true, why: 'it moves the lock' }, { yes: false, why: 'a rename' }],
};
const NAMES = Object.keys(VALUES) as (keyof RouteFacts)[];

function* everyCase(): Generator<RouteFacts> {
  const go = function* (i: number, f: Partial<RouteFacts>): Generator<RouteFacts> {
    if (i === NAMES.length) return void (yield f as RouteFacts);
    for (const v of VALUES[NAMES[i]!]) yield* go(i + 1, { ...f, [NAMES[i]!]: v });
  };
  yield* go(0, {});
}

/** What makes a change worth a read whatever its kind. */
const risky = (f: RouteFacts) => !!f.readPath || !!f.linked || !!f.shared || (f.rounds >= MANY_ROUNDS && !f.docs);
const ofKind = (f: RouteFacts) => f.docs || !!f.onlySkipped;

/** Each says what a route must keep to: false breaks it. */
const RULES: Record<string, (f: RouteFacts, r: Route) => boolean> = {
  'off exactly when the developer said so': (f, r) => (r.go === 'off') === (f.setting === 'off'),
  'every reads each change': (f, r) => f.setting !== 'every' || r.go === 'read',
  'a risky change is read, whatever its kind and the reviewer': (f, r) => f.setting !== 'on' || !risky(f) || r.go === 'read',
  'a change of a skipped kind with no risk is skipped, whatever the reviewer said': (f, r) => f.setting !== 'on' || risky(f) || !ofKind(f) || r.go === 'skip',
  'the reviewer decides the rest, and with no word it is read': (f, r) => f.setting !== 'on' || risky(f) || ofKind(f) || r.go === (f.reviewer?.yes === false ? 'skip' : 'read'),
  'the reason names the fact that decided': (f, r) => {
    if (f.setting !== 'on') return true;
    const want = f.readPath ? f.readPath.file : f.linked ? f.linked : f.shared ? f.shared.task : f.rounds >= MANY_ROUNDS && !f.docs ? 'rounds'
      : f.docs ? 'docs' : f.onlySkipped ? f.onlySkipped : f.reviewer ? f.reviewer.why : 'nothing';
    return r.why.includes(want);
  },
};

function broken(decide: (f: RouteFacts) => Route): string | null {
  for (const f of everyCase()) {
    const r = decide(f);
    for (const [name, holds] of Object.entries(RULES)) if (!holds(f, r)) return `${name}: ${JSON.stringify(f)} gave ${JSON.stringify(r)}`;
  }
  return null;
}

test('routeOf keeps every rule in every combination of its facts', () => {
  assert.equal(broken(routeOf), null);
});

test('each condition of routeOf is needed: without it, or with it always true, a rule breaks', async (t) => {
  const src = readFileSync(join(ROOT, 'src/core/routing.ts'), 'utf8').replaceAll("from './", `from '${pathToFileURL(join(ROOT, 'src/core')).href}/`);
  const start = src.indexOf('export function routeOf');
  const body = src.slice(start, src.indexOf('\n}\n', start));
  const conds = [...body.matchAll(/^  if \((.+?)\) return/gm)];
  assert.ok(conds.length >= 8, `found ${conds.length} conditions`);
  const dir = tempDir(t);
  for (const [i, m] of conds.entries()) {
    for (const [j, to] of ['false', 'true'].entries()) {
      const at = start + m.index! + m[0].indexOf(m[1]!);
      const file = join(dir, `routing-${i}-${j}.ts`);
      // Narrowing by the condition is gone, not the types: Node only strips them.
      writeFileSync(file, src.slice(0, at) + to + src.slice(at + m[1]!.length));
      const mod = (await import(pathToFileURL(file).href)) as { routeOf: typeof routeOf };
      let found: string | null;
      try {
        found = broken(mod.routeOf);
      } catch {
        found = 'it threw';
      }
      assert.ok(found, `no rule notices \`${m[1]}\` made ${to}`);
    }
  }
});

test('one skipped change in five is read anyway, the same ones each time', () => {
  const ids = Array.from({ length: 2000 }, (_, i) => `demo.${i + 1}`);
  const n = ids.filter(sampled).length;
  assert.ok(n > 320 && n < 480, `${n} of 2000`);
  assert.deepEqual(ids.filter(sampled), ids.filter(sampled));
  const skip: RouteFacts = { setting: 'on', readPath: null, linked: null, shared: null, rounds: 0, docs: true, onlySkipped: null, reviewer: null };
  const yes = ids.find(sampled)!;
  const no = ids.find((x) => !sampled(x))!;
  assert.deepEqual(settledRoute(skip, no, true), { ...routeOf(skip), sampled: false });
  const r = settledRoute(skip, yes, true);
  assert.equal(r.go, 'read');
  assert.equal(r.sampled, true);
  assert.match(r.why, /one skipped change in five.*docs/);
  // Only a skip is drawn: a change read by a rule, or off, is not a sample.
  assert.equal(settledRoute({ ...skip, linked: 'demo.7' }, yes, true).sampled, false);
  assert.equal(settledRoute({ ...skip, setting: 'off' }, yes, true).go, 'off');
  // Once the sample is full, a skipped change stays skipped, for its own reason.
  assert.deepEqual(settledRoute(skip, yes, false), { ...routeOf(skip), sampled: false });
});

test('the reviewer\'s second opinion is one line of the round', () => {
  assert.deepEqual(secondOpinion('Good.\n\nSecond opinion: yes, it changes when a lock is freed\n'), { yes: true, why: 'it changes when a lock is freed' });
  assert.deepEqual(secondOpinion('- **Second opinion:** No, a rename only.'), { yes: false, why: 'a rename only' });
  assert.deepEqual(secondOpinion('Second opinion: no'), { yes: false, why: 'it gave no reason' });
  // The last one counts; one quoted, in code, or unreadable does not.
  assert.deepEqual(secondOpinion('Second opinion: no, small\nSecond opinion: yes, on reflection'), { yes: true, why: 'on reflection' });
  assert.equal(secondOpinion('> Second opinion: no, quoted'), null);
  assert.equal(secondOpinion('```\nSecond opinion: no, in code\n```'), null);
  assert.equal(secondOpinion('Second opinion: maybe, hard to say'), null);
  assert.equal(secondOpinion('Second opinion: yesterday it failed'), null);
  assert.equal(secondOpinion('Nothing here.'), null);
});

test('a text gives a figure when a number has a unit, outside code', () => {
  for (const s of ['It takes 40% less.', 'from 12.5 s to 3 s', 'in 250ms', 'uses 64 MiB', '3x faster', 'within 15 minutes']) assert.equal(givesFigure(s), true, s);
  for (const s of ['It has 5 tests.', 'See #230.', 'commit 12sabc', '`sleep 5s` runs', '```\ntook 5 ms\n```', 'Node 22']) assert.equal(givesFigure(s), false, s);
});

test('the repository\'s advisor classes say which changed paths are read, and which changes are all of a skipped kind', () => {
  const decl = { read: [{ name: 'the database', paths: ['src/db.ts'] }], skip: [{ name: 'docs', paths: ['docs/**'] }, { name: 'tests', paths: ['test/**'] }] };
  assert.deepEqual(pathFacts(['docs/a.md', 'src/db.ts'], decl), { readPath: { file: 'src/db.ts', name: 'the database' }, onlySkipped: null });
  assert.deepEqual(pathFacts(['docs/a.md', 'test/b.ts'], decl), { readPath: null, onlySkipped: 'docs and tests' });
  assert.deepEqual(pathFacts(['docs/a.md', 'src/x.ts'], decl), { readPath: null, onlySkipped: null });
  // No file, or no declaration, says nothing of the kind.
  assert.deepEqual(pathFacts([], decl), { readPath: null, onlySkipped: null });
  assert.deepEqual(pathFacts(['docs/a.md'], null), { readPath: null, onlySkipped: null });
});

test('check-scope.json may name the advisor\'s classes; a part that cannot be read is refused', () => {
  const parse = (advisor: unknown) => parseScopeDecl(JSON.stringify({ quick: 'x', classes: [], advisor }));
  const ok = { read: [{ name: 'a', paths: ['a/**'] }], skip: [] };
  assert.deepEqual((parse(ok) as ScopeDecl).advisor, ok);
  assert.deepEqual((parse({ read: ok.read }) as ScopeDecl).advisor, ok, 'a list left out is empty');
  assert.equal((parseScopeDecl('{"quick":"x","classes":[]}') as ScopeDecl).advisor, undefined);
  for (const bad of [[], 'x', { read: 'a' }, { read: [{ name: 'a' }] }, { skip: [{ paths: ['a'] }] }]) {
    assert.match((parse(bad) as { error: string }).error, /"advisor" has lists of classes, "read" and "skip"/, JSON.stringify(bad));
  }
});

test('this repository has its database, publishing, permissions, and engine read, and docs, tests, and the console page skipped', () => {
  const decl = (parseScopeDecl(readFileSync(join(ROOT, 'check-scope.json'), 'utf8')) as ScopeDecl).advisor!;
  for (const f of ['src/db.ts', 'src/engine.ts', 'src/core/predict.ts', 'src/publishing/publish.ts', 'src/publishing/ghwrite.ts', 'src/publishing/briefingpost.ts', 'src/privacy.ts', 'src/core/lanes.ts', 'src/rejected.ts']) {
    assert.equal(pathFacts([f], decl).readPath?.file, f, f);
  }
  assert.equal(pathFacts(['src/console.html', 'docs/guide/a.md', 'test/x.test.ts', 'README.md'], decl).onlySkipped, 'docs, tests, and the console page');
  assert.deepEqual(pathFacts(['src/usage.ts'], decl), { readPath: null, onlySkipped: null });
});
