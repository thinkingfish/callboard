// The blast-radius rule (src/core/scope.ts): which check a change needs,
// from the paths it touches, this repository's check-scope.json, and the
// coverage map; and how a recorded run covers a need. Real diffs of recent
// PRs are the cases; the git side is in test/cli-check-scope.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './helpers.ts';
import {
  type Change, changedFunctions, classOf, covers, type CoverageMap, globRe, hunkSpans, isUnit, matches, type MapState, needWords, parseHunks, parseScopeDecl,
  reasonLines, type ScopeDecl, scopeOf,
} from '../src/core/scope.ts';
import { type CheckRecord, mergeCheckLine, needCommand, type NeedView, scopeRan, standingFor, submitCheckLine } from '../src/core/check.ts';
import { reviewCheckLine, type TaskCtx } from '../src/core/prompts.ts';
import { asCpuLimits, CPU_LIMITS_FILE } from './cpu-limit.ts';
import { undeclaredReads } from './reads.ts';
import { isTestFile, testFiles } from './suite.ts';

const decl = parseScopeDecl(readFileSync(join(ROOT, 'check-scope.json'), 'utf8')) as ScopeDecl;
const noMap: MapState = { kind: 'none', why: 'no coverage map is recorded for the code at the merge base' };

/** A PR's paths as `git diff --name-status` gave them, `M path|A path|...`; a modified file changes as a whole. */
const pr = (list: string): Change[] => list.split('|').filter(Boolean).map((e) => {
  const [s, path] = e.split(' ');
  return { path: path!, status: s === 'A' ? 'A' : s === 'D' ? 'D' : 'M', spans: null };
});

const PR92 = 'M docs/design-m1.md|A docs/journal/2026-12-03-consult-item-access.md';
const PR94 = 'M README.md|M docs/demo-m1.md|A docs/journal/2026-12-03-follow-docs-request.md';
const PR95 = 'M AGENTS.md|M docs/design-m1.md|M src/board.ts|M src/console.html|M test/check-rules.test.ts|M test/cli-ideas.test.ts|M test/console-page.test.ts';
const PR84 = 'M AGENTS.md|M docs/design-m1.md|A docs/journal/2026-12-03-test-queue-view.md|M src/adapters/harness.ts|M src/board.ts|M src/cli.ts|M src/console.html|M src/console.ts|A src/core/testqueue.ts|M src/db.ts|M src/delegate.ts|M src/lanes.ts|M src/launch.ts|M src/testqueue.ts|M test/admission.test.ts|M test/admission.ts|M test/cli-delegation.test.ts|M test/cli-lanes.test.ts|M test/console-page.test.ts|M test/harness.test.ts|M test/helpers.ts|M test/run.ts|M test/runner-helpers.ts|M test/runner-queue.test.ts|A test/testqueue.test.ts|M test/waiting.test.ts';
const PR97 = 'M AGENTS.md|A docs/journal/2026-12-04-quick-check-cpu-gate.md|M src/console.html|M src/testqueue.ts|M test/admission.ts|A test/cpugate-preload.ts|A test/cpugate.test.ts|A test/cpugate.ts|M test/fixtures/quick/test/e2e-fail.test.ts|M test/fixtures/quick/test/ran.ts|M test/run.ts|M test/runner-helpers.ts|M test/runner.test.ts|M test/testqueue.test.ts';
const PR93 = 'M AGENTS.md|M docs/design-m1.md|A docs/journal/2026-12-04-console-health.md|M src/adapters/tmux.ts|M src/board.ts|M src/console.html|M src/console.ts|A src/consolelog.ts|M src/core/views.ts|M src/ticklock.ts|A test/cli-console-health.test.ts|M test/console-page.test.ts|A test/consolelog.test.ts';

test('globs: * stays in a directory, ** crosses them, and ! leaves paths out of a class', () => {
  assert.ok(globRe('docs/**').test('docs/journal/x.md'));
  assert.ok(globRe('**/*.md').test('README.md') && globRe('**/*.md').test('bridge/a/b.md'));
  assert.ok(!globRe('test/*.test.ts').test('test/fixtures/quick/test/e2e-fail.test.ts'));
  assert.ok(globRe('src/**/*.ts').test('src/cli.ts') && globRe('src/**/*.ts').test('src/core/scope.ts'));
  assert.ok(!globRe('src/?.ts').test('src/ab.ts'));
  assert.equal(classOf('README.md', decl)?.name, 'docs');
  assert.equal(classOf('src/notes.md', decl)?.name, undefined, 'a .md under src/ is not docs, and is not code the map can see');
  assert.equal(classOf('test/e2e-say.test.ts', decl)?.check, 'self');
  assert.equal(classOf('test/cli-ideas.test.ts', decl)?.check, 'quick');
  assert.equal(classOf('test/run.ts', decl)?.check, 'full', 'the runner comes before the code class');
  assert.equal(classOf('package.json', decl), null);
});

test('a test in a subdirectory is of the class and the tier it would be at the top; one in a fixture directory is code, as is a helper', () => {
  const at = (f: string) => [classOf(f, decl)?.name, isUnit(f, decl)];
  assert.deepEqual(at('test/publishing/pass.test.ts'), ['unit or CLI test', true]);
  assert.deepEqual(at('test/publishing/deep/cli-pass.test.ts'), ['unit or CLI test', true]);
  assert.deepEqual(at('test/publishing/e2e-pass.test.ts'), ['end-to-end test', false]);
  for (const f of ['test/fixtures/quick/test/unit.test.ts', 'test/fixtures/quick/test/e2e-pass.test.ts', 'test/publishing/fixtures/a.test.ts', 'test/publishing/helper.ts']) assert.deepEqual(at(f), ['code', false], f);
  const e2e = scopeOf(pr('M test/publishing/e2e-pass.test.ts'), decl, noMap);
  assert.deepEqual(e2e.need.kind === 'quick' && e2e.need.e2e, ['test/publishing/e2e-pass.test.ts']);
  const docs = scopeOf(pr('M docs/a.md'), decl, noMap, ['test/publishing/pass.test.ts', 'test/journal.test.ts'].filter((f) => isUnit(f, decl)));
  assert.deepEqual(docs.left.flatMap((l) => l.files), ['test/publishing/pass.test.ts']);
  // The suite's own rule (test/suite.ts) says the same of each, and of every file there is.
  const made = ['test/publishing/pass.test.ts', 'test/publishing/e2e-pass.test.ts', 'test/fixtures/quick/test/unit.test.ts', 'test/fixtures/quick/test/e2e-pass.test.ts', 'test/publishing/fixtures/a.test.ts', 'test/publishing/helper.ts', 'src/a.test.ts'];
  for (const f of [...made, ...testFiles(ROOT)]) assert.equal(isTestFile(f), isUnit(f, decl) || classOf(f, decl)?.check === 'self', f);
});

test('docs-only PRs (#92, #94) need the quick check with no end-to-end file, and say why for each path', () => {
  for (const list of [PR92, PR94]) {
    const s = scopeOf(pr(list), decl, noMap);
    assert.deepEqual(s.need, { kind: 'quick', e2e: [] });
    assert.ok(s.reasons.every((r) => r.class === 'docs' && r.needs === 'none'), JSON.stringify(s.reasons));
  }
  assert.deepEqual(reasonLines(scopeOf(pr(PR94), decl, noMap).reasons), ['docs (no end-to-end file; the unit and CLI files that read it): README.md, docs/demo-m1.md, docs/journal/2026-12-03-follow-docs-request.md']);
});

test('a license or notice file at the top needs the quick check with no end-to-end file; package.json stays in no class, and needs the full check', () => {
  const s = scopeOf(pr('A LICENSE-APACHE|A LICENSE-MIT|A LICENSE|A NOTICE|A AUTHORS'), decl, noMap);
  assert.deepEqual(s.need, { kind: 'quick', e2e: [] });
  assert.ok(s.reasons.every((r) => r.class === 'docs'), JSON.stringify(s.reasons));
  assert.equal(classOf('src/LICENSE-MIT', decl), null, 'only at the top');
  assert.equal(scopeOf(pr('M LICENSE-MIT|M package.json'), decl, noMap).need.kind, 'full');
});

test('the console page and a board field (#95) need the quick check with no end-to-end file: the developer\'s console-page rule as a case of the rule', () => {
  const s = scopeOf(pr(PR95), decl, noMap);
  assert.deepEqual(s.need, { kind: 'quick', e2e: [] });
  assert.deepEqual(reasonLines(s.reasons), [
    'docs (no end-to-end file; the unit and CLI files that read it): AGENTS.md, docs/design-m1.md',
    'console page (no end-to-end file): src/board.ts, src/console.html',
    'unit or CLI test (no end-to-end file): test/check-rules.test.ts, test/cli-ideas.test.ts, test/console-page.test.ts',
  ]);
});

test('the test runner (#84, #97) and the tmux adapter (#93) need the full check, map or no map', () => {
  for (const [list, why] of [[PR84, 'test/run.ts'], [PR97, 'test/run.ts'], [PR93, 'src/adapters/tmux.ts']] as const) {
    for (const m of [noMap, { kind: 'ok' as const, map: mapOf({}) }]) {
      const s = scopeOf(pr(list), decl, m);
      assert.equal(s.need.kind, 'full', list);
      assert.ok(s.reasons.some((r) => r.path === why && r.needs === 'full' && r.detail === 'always the full check'));
    }
  }
  // Without the runner, #84's code still needs the full check while no map speaks for it, and says so.
  const code = scopeOf(pr('M src/cli.ts'), decl, noMap);
  assert.equal(code.need.kind, 'full');
  assert.deepEqual(reasonLines(code.reasons), ['code (no coverage map is recorded for the code at the merge base): src/cli.ts']);
  assert.match(reasonLines(scopeOf(pr('M package.json'), decl, noMap).reasons)[0]!, /^no class \(not in any class of check-scope\.json\): package\.json$/);
});

/** A map of src/a.ts: its top level [0, 100], f [10, 40] with a nested g [20, 30], and h [50, 90]; tests 0..3. */
function mapOf(o: Partial<CoverageMap>): CoverageMap {
  return {
    version: 2, tests: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts', 'test/e2e-c.test.ts', 'test/e2e-d.test.ts'], incomplete: [],
    files: { 'src/a.ts': [[0, 100, [0, 1, 2]], [10, 40, [0, 1]], [20, 30, [1]], [50, 90, [2]]] }, ...o,
  };
}
const edit = (spans: { start: number; end: number }[]): Change[] => [{ path: 'src/a.ts', status: 'M', spans }];

test('with a map, a change runs the end-to-end files that ran the function it changes, not those that only loaded the file', () => {
  const m: MapState = { kind: 'ok', map: mapOf({}) };
  assert.deepEqual(scopeOf(edit([{ start: 22, end: 25 }]), decl, m).need, { kind: 'quick', e2e: ['test/e2e-b.test.ts'] }, 'inside g: what ran g');
  assert.deepEqual(scopeOf(edit([{ start: 12, end: 15 }]), decl, m).need, { kind: 'quick', e2e: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'] }, 'f\'s own code');
  assert.deepEqual(scopeOf(edit([{ start: 15, end: 25 }]), decl, m).need, { kind: 'quick', e2e: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'] }, 'across f and g');
  assert.deepEqual(scopeOf(edit([{ start: 60, end: 60 }]), decl, m).need, { kind: 'quick', e2e: ['test/e2e-c.test.ts'] }, 'an insertion inside h');
  assert.deepEqual(scopeOf(edit([{ start: 45, end: 45 }]), decl, m).need, { kind: 'quick', e2e: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts', 'test/e2e-c.test.ts'] }, 'top-level code: every file that loaded it');
  assert.deepEqual(scopeOf(edit([]), decl, m).need, { kind: 'quick', e2e: [] }, 'a mode change runs nothing');
  const s = scopeOf(edit([{ start: 22, end: 25 }]), decl, m);
  assert.deepEqual(reasonLines(s.reasons), ['code (changed code run by 1 end-to-end file): src/a.ts']);
  assert.equal(needWords(s.need), 'the quick check with 1 end-to-end file');
});

test('a mapped path the map cannot speak for needs the full check; a file no end-to-end file loads needs none', () => {
  const m: MapState = { kind: 'ok', map: mapOf({}) };
  const one = (c: Change) => scopeOf([c], decl, m);
  assert.equal(one({ path: 'src/new.ts', status: 'A', spans: null }).need.kind, 'full');
  assert.match(one({ path: 'src/new.ts', status: 'A', spans: null }).reasons[0]!.detail, /^new since the coverage map was recorded$/);
  assert.deepEqual(one({ path: 'src/unloaded.ts', status: 'M', spans: null }).need, { kind: 'quick', e2e: [] });
  assert.deepEqual(one({ path: 'src/a.ts', status: 'D', spans: null }).need, { kind: 'quick', e2e: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts', 'test/e2e-c.test.ts'] }, 'deleted: every file that loaded it');
  assert.deepEqual(one({ path: 'src/a.ts', status: 'M', spans: null }).need.kind, 'quick', 'a binary or unreadable diff is the whole file');
  // A test file whose coverage is incomplete runs for every mapped change, even one to a file nothing loaded.
  const inc: MapState = { kind: 'ok', map: mapOf({ incomplete: ['test/e2e-d.test.ts'] }) };
  assert.deepEqual(scopeOf(edit([{ start: 22, end: 25 }]), decl, inc).need, { kind: 'quick', e2e: ['test/e2e-b.test.ts', 'test/e2e-d.test.ts'] });
  assert.deepEqual(scopeOf([{ path: 'src/unloaded.ts', status: 'M', spans: null }], decl, inc).need, { kind: 'quick', e2e: ['test/e2e-d.test.ts'] });
  // Files that together run every end-to-end file are the full check.
  const all = scopeOf([...edit([{ start: 45, end: 45 }]), { path: 'test/e2e-d.test.ts', status: 'M', spans: null }], decl, m);
  assert.equal(all.need.kind, 'full');
  assert.match(reasonLines(all.reasons).join('\n'), /together the paths run every end-to-end file, which is the full check/);
});

test('an end-to-end file runs itself; a deleted one runs nothing', () => {
  assert.deepEqual(scopeOf(pr('M test/e2e-say.test.ts|D test/e2e-gone.test.ts|M docs/x.md'), decl, noMap).need, { kind: 'quick', e2e: ['test/e2e-say.test.ts'] });
});

test('a test the change deletes is not run, even where the map says it ran the changed code; a renamed one runs by its new name', () => {
  const m: MapState = { kind: 'ok', map: mapOf({}) };
  const gone = scopeOf([...edit([{ start: 22, end: 25 }]), { path: 'test/e2e-b.test.ts', status: 'D', spans: null }], decl, m);
  assert.deepEqual(gone.need, { kind: 'quick', e2e: [] }, 'its sole covering test is gone');
  assert.ok(gone.reasons.every((r) => !r.e2e.includes('test/e2e-b.test.ts')), 'nor does a reason name it');
  const renamed = scopeOf([...edit([{ start: 22, end: 25 }]), { path: 'test/e2e-b.test.ts', status: 'D', spans: null }, { path: 'test/e2e-b2.test.ts', status: 'A', spans: null }], decl, m);
  assert.deepEqual(renamed.need, { kind: 'quick', e2e: ['test/e2e-b2.test.ts'] });
  // Every test still there, with the deleted one gone: the full check.
  const rest = scopeOf([...edit([{ start: 45, end: 45 }]), { path: 'test/e2e-d.test.ts', status: 'D', spans: null }], decl, m);
  assert.equal(rest.need.kind, 'full');
});

test('a function a span changes is the innermost holding it; a span outside every function changes the top level', () => {
  const fns: [number, number, number[]][] = [[0, 100, [0]], [10, 40, [1]], [20, 30, [2]]];
  const at = (start: number, end: number) => changedFunctions(fns, { start, end }).map((f) => `${f[0]}-${f[1]}`);
  assert.deepEqual(at(21, 22), ['20-30']);
  assert.deepEqual(at(11, 12), ['10-40']);
  assert.deepEqual(at(5, 15), ['0-100', '10-40']);
  assert.deepEqual(at(0, 0), ['0-100'], 'an insertion before the first line');
  assert.deepEqual(at(30, 30), ['10-40'], 'a point at a nested function\'s end is its parent\'s');
});

test('hunks from git diff -U0 become spans of whole lines in the base text', () => {
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts',
    '@@ -2 +2 @@', '-b', '+B', '@@ -3,0 +4,2 @@', '+x', '+y', '@@ -5,2 +6 @@', '-e', '-f', '+ef',
    'diff --git a/img.png b/img.png', 'Binary files a/img.png and b/img.png differ',
  ].join('\n');
  const h = parseHunks(diff);
  assert.deepEqual(h.get('src/a.ts'), { hunks: [{ start: 2, count: 1 }, { start: 3, count: 0 }, { start: 5, count: 2 }], binary: false });
  assert.equal(h.get('img.png')?.binary, true);
  const text = 'a\nb\nc\nd\ne\nf\n';
  assert.deepEqual(hunkSpans(text, h.get('src/a.ts')!.hunks), [{ start: 2, end: 4 }, { start: 6, end: 6 }, { start: 8, end: 12 }]);
});

test('the declaration says what is wrong with it', () => {
  assert.match((parseScopeDecl('{') as { error: string }).error, /is not JSON/);
  assert.match((parseScopeDecl('{"classes": []}') as { error: string }).error, /names no quick command/);
  assert.match((parseScopeDecl('{"quick": "x", "classes": [{"name": "a", "check": "some", "paths": []}]}') as { error: string }).error, /"check" \(full, quick, self, map\)/);
});

const C = 'a'.repeat(40);
const run = (o: Partial<CheckRecord>): CheckRecord => ({
  commit: C, clean: true, unclean: null, result: 'pass', exit: 0, signal: null, command: 'npm run check', started_at: '2026-12-04T10:00:00.000Z',
  finished_at: '2026-12-04T10:09:12.000Z', duration_ms: 552_000, log: '/r/1.log', task: 'demo.1', by: 'demo.1.reviewer', ...o,
});
const quickRun = (e2e: string[], o: Partial<CheckRecord> = {}) => run({ scope: { kind: 'quick', e2e }, command: `npm run check:quick -- ${e2e.join(' ')}`.trim(), duration_ms: 61_000, ...o });

test('a full run covers any need; a quick run covers a quick need whose files it ran; a record from before scopes was full', () => {
  const need = { kind: 'quick' as const, e2e: ['test/e2e-a.test.ts'] };
  assert.ok(covers({ kind: 'full' }, { kind: 'full' }) && covers({ kind: 'full' }, need));
  assert.ok(covers({ kind: 'quick', e2e: ['test/e2e-a.test.ts', 'test/e2e-b.test.ts'] }, need));
  assert.ok(!covers({ kind: 'quick', e2e: [] }, need) && !covers({ kind: 'quick', e2e: ['test/e2e-a.test.ts'] }, { kind: 'full' }));
  assert.deepEqual(scopeRan(run({})), { kind: 'full' });
  // The latest clean run that covers the need counts, whatever ran after it with a smaller scope.
  const later = quickRun([], { started_at: '2026-12-04T11:00:00.000Z', result: 'fail', exit: 1 });
  assert.equal(standingFor([run({}), later], need).kind, 'passed');
  assert.equal(standingFor([run({}), later], { kind: 'quick', e2e: [] }).kind, 'failed');
  assert.equal(standingFor([quickRun([])], need).kind, 'none');
});

const nvQuick: NeedView = { need: { kind: 'quick', e2e: ['test/e2e-say.test.ts'] }, baseRef: 'main', base: 'b'.repeat(40), why: ['code (changed code run by 1 end-to-end file): src/say.ts'] };
const nvFull: NeedView = { need: { kind: 'full' }, baseRef: 'main', base: 'b'.repeat(40), why: ['test runner and its helpers (always the full check): test/run.ts'] };

test('submit says what the commit\'s change needs and whether a recorded run covers it', () => {
  assert.equal(needCommand('demo.1', nvQuick), 'callboard check --task demo.1 --quick --base main', 'a quick need names the base it was measured against');
  assert.equal(needCommand('demo.1', { ...nvQuick, baseRef: 'release-2' }), 'callboard check --task demo.1 --quick --base release-2');
  assert.equal(needCommand('demo.1', { ...nvQuick, at: 'd'.repeat(40) }), `callboard check --task demo.1 --quick --base ${'d'.repeat(40)}`, 'measured from a PR\'s polled base: that commit');
  assert.equal(needCommand('demo.1', nvFull), 'callboard check --task demo.1');
  const covered = submitCheckLine(C, standingFor([quickRun(['test/e2e-say.test.ts'])], nvQuick.need), 'npm run check', nvQuick, 'demo.1');
  assert.match(covered, /^a{12}: its change against main needs the quick check with 1 end-to-end file \(code \(changed code run by 1 end-to-end file\): src\/say\.ts\)\. A recorded check covers it: `npm run check:quick -- test\/e2e-say\.test\.ts` passed on a clean tree \(exit 0, 1m 01s, finished .*, quick check with 1 end-to-end file, run by demo\.1\.reviewer\).*The review request shows it\.$/);
  const short = submitCheckLine(C, standingFor([quickRun([])], nvFull.need), 'npm run check', nvFull, 'demo.1');
  assert.match(short, /needs the full check \(test runner .*\)\. No recorded check covers it\. The reviewer runs no tests, .*record a check of this commit \(callboard check --task demo\.1\)/);
});

const t: TaskCtx = { taskId: 'demo.1', title: 'Demo', initiative: 'Demo', goal: 'g', branch: 'feat/demo', base: 'main', brief: 'b', prefs: [], journal: false, check: 'npm run check' };

test('the review request says what the change needs and which recorded run covers it, and asks for none', () => {
  const covered = reviewCheckLine({ ...t, need: nvQuick }, C, standingFor([quickRun(['test/e2e-say.test.ts'])], nvQuick.need));
  assert.match(covered, /^a{12}: its change against main needs the quick check with 1 end-to-end file .*A recorded check covers it: [^\n]*\n$/);
  const open = reviewCheckLine({ ...t, need: nvFull }, C, standingFor([quickRun([])], nvFull.need));
  assert.match(open, /needs the full check .*No recorded check covers it\. The author's evidence is then in the submission's note or their round\.\n$/);
});

test('status\'s Check line says what the PR\'s change needs, and reuses only a run that covers it', () => {
  const pr = { kind: 'pr' as const, number: 4, repo: 'acme/demo', head: C, base: 'd'.repeat(40), baseRef: 'main', polledAt: '2026-12-04T12:00:00Z', contained: true };
  const reused = mergeCheckLine(pr, standingFor([quickRun(['test/e2e-say.test.ts'])], nvQuick.need), nvQuick);
  assert.match(reused, /^a{12} \(PR #4's head as polled at 2026-12-04T12:00:00Z\): its change against main needs the quick check with 1 end-to-end file .*\. `npm run check:quick -- test\/e2e-say\.test\.ts` passed on a clean tree .*so the check before merging may reuse this run if both still hold when you merge/);
  const notCovered = mergeCheckLine(pr, standingFor([quickRun([])], nvFull.need), nvFull);
  assert.match(notCovered, /needs the full check .*no recorded check covers it\. The check before merging runs the full check \(callboard check --task <task>\)\.$/);
  assert.match(mergeCheckLine({ ...pr, contained: false }, standingFor([run({})], nvQuick.need), nvQuick), /so the check before merging runs the quick check with 1 end-to-end file on the merged tree\.$/);
  // A quick scope was measured from the polled base, so reusing the run needs that same base; a full run covers any base that the head contains.
  assert.match(reused, /gh pr view 4 --json headRefOid,baseRefName must show headRefOid a{40} and baseRefName main, and gh api repos\/acme\/demo\/git\/ref\/heads\/main --jq \.object\.sha must show d{40}\. If the base moved, wait for the next poll, which measures what the change needs from the new base\.$/);
  assert.match(mergeCheckLine(pr, standingFor([run({})], nvFull.need), nvFull), /gh pr view 4 --json headRefOid,baseRefName must show headRefOid a{40} and baseRefName main, and git merge-base --is-ancestor <the commit gh api repos\/acme\/demo\/git\/ref\/heads\/main --jq \.object\.sha shows> a{12} must succeed\.$/);
  assert.match(mergeCheckLine(pr, standingFor([run({})], nvQuick.need), { ...nvQuick, at: 'd'.repeat(40) }), /its change against main at d{12} needs/);
  assert.match(mergeCheckLine({ ...pr, baseRef: 'release-$series' }, standingFor([run({})], nvFull.need), nvFull), /baseRefName release-\$series, and git merge-base --is-ancestor <the commit gh api repos\/acme\/demo\/git\/ref\/heads\/release-%24series --jq \.object\.sha shows> a{12} must succeed\.$/);
});

const UNIT = ['test/cli-c.test.ts', 'test/reads.test.ts', 'test/runs.test.ts', 'test/x.test.ts'];
/** A declaration whose docs name the one test that reads them. */
const narrow = parseScopeDecl(JSON.stringify({
  quick: 'npm run check:quick --',
  unit: ['test/*.test.ts', '!test/e2e-*.test.ts'],
  classes: [
    { name: 'docs', check: 'quick', paths: ['docs/**', '**/*.md', '!src/**', '!test/**'], tests: ['test/reads.test.ts'] },
    { name: 'end-to-end test', check: 'self', paths: ['test/e2e-*.test.ts'] },
    { name: 'unit or CLI test', check: 'quick', paths: ['test/*.test.ts'] },
    { name: 'code', check: 'map', paths: ['src/**/*.ts', 'test/**/*.ts'] },
  ],
})) as ScopeDecl;
const without = (...ran: string[]) => UNIT.filter((f) => !ran.includes(f));

test('a docs-only change leaves out every unit and CLI file but those its class says read docs, and says why', () => {
  const s = scopeOf(pr('M docs/a.md|D README.md'), narrow, noMap, UNIT);
  assert.deepEqual(s.need, { kind: 'quick', e2e: [], left: without('test/reads.test.ts') });
  assert.deepEqual(s.left, [{ why: 'the change touches only docs, which they do not read', files: without('test/reads.test.ts') }]);
  assert.deepEqual(reasonLines(s.reasons), ['docs (no end-to-end file; the unit and CLI files that read it): docs/a.md, README.md']);
  assert.equal(needWords(s.need), 'the quick check, with no end-to-end file, leaving out 3 unit and CLI files');
});

test('a test the docs-only change also touches runs, a path of any other class runs every file, and so does a change nothing can tell of', () => {
  const left = (list: string, d = narrow) => scopeOf(pr(list), d, noMap, UNIT).left.flatMap((l) => l.files);
  assert.deepEqual(left('M docs/a.md|A test/x.test.ts'), [], 'a changed test is of a class that names no tests: every file');
  assert.deepEqual(left('M docs/a.md|M src/a.ts'), []);
  assert.deepEqual(left('M docs/a.md|M package.json'), [], 'in no class');
  assert.deepEqual(left(''), [], 'no change');
  assert.deepEqual(left('M docs/a.md', { ...narrow, unit: undefined }), [], 'nothing says which files are unit files');
});

test('a run that left files out covers only a need that leaves them out too', () => {
  const need = (left?: string[]) => ({ kind: 'quick' as const, e2e: [], ...(left ? { left } : {}) });
  assert.ok(covers(need(['test/a.test.ts']), need(['test/a.test.ts', 'test/b.test.ts'])));
  assert.ok(!covers(need(['test/a.test.ts']), need()), 'the need has every file run');
  assert.ok(!covers(need(['test/a.test.ts', 'test/b.test.ts']), need(['test/a.test.ts'])));
  assert.ok(covers(need(), need(['test/a.test.ts'])), 'a run of every file covers any');
  assert.ok(!covers(need(['test/a.test.ts']), { kind: 'full' }));
});

const apart = parseScopeDecl(JSON.stringify({ ...narrow, apart: [{ name: 'tests of the runner', tests: ['test/runs.test.ts'], covers: ['test/run.ts', 'src/spawn.ts'] }] })) as ScopeDecl;

test('tests of a set run only when the change touches what the set covers or the tests themselves; the others run as ever', () => {
  const scope = (list: string) => scopeOf(pr(list), apart, noMap, UNIT);
  const s = scope('M src/a.ts');
  assert.deepEqual(s.left, [{ why: 'tests of the runner: the change touches nothing they cover', files: ['test/runs.test.ts'] }]);
  assert.equal(s.need.kind, 'full', 'the map decides that, as before');
  assert.deepEqual(scope('M test/x.test.ts').need, { kind: 'quick', e2e: [], left: ['test/runs.test.ts'] });
  for (const list of ['M src/a.ts|M src/spawn.ts', 'M test/run.ts', 'M test/runs.test.ts', 'M package.json|M src/a.ts', '']) assert.deepEqual(scope(list).left, [], list);
  // With docs only, its own reason, and the others theirs.
  assert.deepEqual(scope('M docs/a.md').left, [
    { why: 'tests of the runner: the change touches nothing they cover', files: ['test/runs.test.ts'] },
    { why: 'the change touches only docs, which they do not read', files: ['test/cli-c.test.ts', 'test/x.test.ts'] },
  ]);
  assert.deepEqual(scope('M docs/a.md|M test/runs.test.ts').left, [], 'a test file is of a class that names no readers, so every file runs');
});

test('a set names its tests and what they cover, each in a list', () => {
  const bad = (x: unknown) => (parseScopeDecl(JSON.stringify({ quick: 'x', unit: ['test/*'], apart: x, classes: [] })) as { error: string }).error;
  assert.match(bad({}), /"apart"/);
  assert.match(bad([{ name: 'a', tests: ['test/a.test.ts'] }]), /"covers"/);
});

test('what a test reads is held against the declaration: a set\'s test may read what the set covers and itself, any other a class\'s files only where the class names it', () => {
  const said = (reads: Record<string, string[]>) => undeclaredReads(new Map(Object.entries(reads).map(([k, v]) => [k, new Set(v)])), apart).map((l) => l.replace(/:.*/s, ''));
  assert.deepEqual(said({
    'test/runs.test.ts': ['test/runs.test.ts', 'test/run.ts', 'src/spawn.ts'],
    'test/reads.test.ts': ['docs/a.md', 'docs/', 'README.md', 'src/a.ts'],
    'test/x.test.ts': ['src/a.ts', 'src/', 'package.json', 'test/run.ts'],
  }), []);
  assert.deepEqual(said({ 'test/runs.test.ts': ['src/a.ts', 'src/spawn.ts', 'src/', 'git show'] }), [
    'test/runs.test.ts reads any file (git show), of the class docs in check-scope.json, whose "tests" does not name it',
    'test/runs.test.ts reads any file (git show), src/, src/a.ts, which "covers" of tests of the runner in check-scope.json does not take in',
  ]);
  assert.deepEqual(said({ 'test/x.test.ts': ['./', 'docs/b.md'] }), ['test/x.test.ts reads ./, docs/b.md, of the class docs in check-scope.json, whose "tests" does not name it']);
});

test('a set may cover the listing of every directory under one, which covers no file there', () => {
  const runs = (read: string) => undeclaredReads(new Map([['test/runner.test.ts', new Set([read])]]), decl).length;
  for (const d of ['test/', 'test/sim/', 'test/publishing/deep/']) assert.equal(runs(d), 0, d);
  for (const d of ['src/', 'test/sim/world.ts', 'test/publishing/helper.ts']) assert.equal(runs(d), 1, d);
  const sets = (path: string) => decl.apart!.filter((a) => matches(path, a.covers)).length;
  assert.deepEqual([sets('test/base.ts'), sets('test/sim/world.ts'), sets('test/publishing/pass.test.ts')], [2, 0, 0], 'a change to a file there runs none of them');
});

test('an end-to-end test may not read a class\'s files even where the class names it, as the quick check runs none for them; it is told to read a fixture', () => {
  const named = { ...narrow, classes: narrow.classes.map((c) => (c.tests ? { ...c, tests: [...c.tests, 'test/e2e-read.test.ts'] } : c)) };
  assert.deepEqual(scopeOf(pr('M docs/a.md'), named, noMap, UNIT).need, { kind: 'quick', e2e: [], left: without('test/reads.test.ts') }, 'naming it does not run it');
  for (const d of [narrow, named]) {
    const said = undeclaredReads(new Map([['test/e2e-read.test.ts', new Set(['docs/a.md'])], ['test/reads.test.ts', new Set(['docs/a.md'])]]), d);
    assert.equal(said.length, 1, said.join('\n'));
    assert.match(said[0]!, /^test\/e2e-read\.test\.ts reads docs\/a\.md, of the class docs in check-scope\.json: .*no end-to-end file.*fixture/);
    assert.doesNotMatch(said[0]!, /Name the test/);
  }
});

test('a class may name the tests that read it only as a list of paths, on a quick class', () => {
  const bad = (c: object) => (parseScopeDecl(JSON.stringify({ quick: 'x', unit: ['test/*'], classes: [{ name: 'a', paths: ['a'], ...c }] })) as { error: string }).error;
  assert.match(bad({ check: 'quick', tests: 'test/a.test.ts' }), /"tests"/);
  assert.match(bad({ check: 'map', tests: ['test/a.test.ts'] }), /"tests"/);
});

test('every test file this repository\'s declaration names is there, and is a unit or CLI file', () => {
  const named = [...decl.classes.flatMap((c) => c.tests ?? []), ...(decl.apart ?? []).flatMap((a) => a.tests)];
  assert.ok(named.length > 0);
  for (const f of named) assert.ok(existsSync(join(ROOT, f)) && isUnit(f, decl), f);
});

test("this repository's limits on a file's CPU time are read, and name files that are there", () => {
  const l = asCpuLimits(readFileSync(join(ROOT, CPU_LIMITS_FILE), 'utf8'));
  for (const f of Object.keys(l.files)) assert.ok(existsSync(join(ROOT, f)), f);
});
