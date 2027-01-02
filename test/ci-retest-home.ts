// What the tests of the runs Callboard asks CI for by itself share
// (the test/cli-ci-retest*.test.ts files) and of the merge line (test/cli-merge-*.test.ts): a home
// with three PRs approved and ready in a repository whose full check CI runs,
// and what moves main, ends a run, and reads what was asked. No session:
// tasks converge seeded, with fake gh answering in this process.
import { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { basicInitiative, clockNow, fakeGh, rows, savedHome, seededPair, setup, type Env, type FakeCiRun, type FakeGh, type Seeded } from './helpers.ts';

export const MIN = 60_000;
export interface Home { e: Env; gh: FakeGh; main: string; heads: string[]; s: Seeded[] }

export const BRANCH = ['', 'feat/demo', 'feat/two', 'feat/three'];
export const ticks = (e: Env, n = 3) => { for (let i = 0; i < n; i++) e.cb('tick'); };
export const checkLine = (e: Env, n: number) => new RegExp(`▸ demo\\.${n} [^▸]*?\\n {4}Check {3}(.*)$`, 'm').exec(e.cb('status'))?.[1] ?? '';
/** callboard merge's rows, as "demo.1: merging next"; one of another workspace by its number alone. */
export const line = (e: Env, ...a: string[]) => [...e.cb('merge', ...a).matchAll(/^ {2}(\d+)\. (?:PR #\d+ \((\S+)\) \S.*? {2})?(.*)$/gm)].map((m) => `${m[2] ?? m[1]}: ${m[3]}`);
export const stageOf = (e: Env, n: number) => new RegExp(`▸ demo\\.${n} [^▸]*?\\n {4}Stage {3}(.*)$`, 'm').exec(e.cb('status'))![1]!;
/** The lint check of PR #n, which is no job of the CI check, as GitHub has it. */
export const lint = (h: Home, n: number, status: 'IN_PROGRESS' | 'COMPLETED', conclusion: string) => h.gh.set(n, {
  statusCheckRollup: [...(h.gh.view(n)['statusCheckRollup'] as Record<string, unknown>[]).filter((c) => c['name'] !== 'lint'),
    { __typename: 'CheckRun', name: 'lint', detailsUrl: 'https://github.com/acme/demo/actions/runs/4241/job/1', status, conclusion }],
});
/** What a command that must fail says. */
export const refused = (e: Env, ...a: string[]) => {
  const r = e.cbRaw({}, ...a);
  if (r.status === 0) throw new Error(`callboard ${a.join(' ')} went through: ${r.out}`);
  return r.out;
};
export const ciItems = (e: Env) => e.cb('attention').match(/^.*\[ci\][\s\S]*?(?=\n\s*\n|(?![\s\S]))/gm) ?? [];
export const prompts = (e: Env, task = 'demo.1') => rows<{ prompt: string; status: string }>(e, "SELECT prompt, status FROM handoffs WHERE kind = 'checks' AND task_id = ? ORDER BY id", task);
/** What Callboard asked CI for, oldest first: "demo on <base>" or "two on <base> after <commit>", with short commits. */
export const asked = (gh: FakeGh) => gh.asked().map((a) => `${a.ref.replace('feat/', '')} on ${a.inputs['base']!.slice(0, 7)}${a.inputs['after'] ? ` after ${a.inputs['after'].slice(0, 7)}` : ''}`);
export const on = (branch: string, base: string, after?: string) => `${branch} on ${base.slice(0, 7)}${after ? ` after ${after.slice(0, 7)}` : ''}`;

/** The PR of demo.<n> as GitHub has it, with its own run of CI on it: by default a pass on the main it was pushed on. */
export function own(h: Home, n: number, o: { base?: string; result?: 'passed' | 'failed' | 'running'; run?: number; ci?: Partial<FakeCiRun>; mergeable?: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN'; baseRef?: string } = {}): void {
  const head = h.heads[n]!;
  const run = o.run ?? n;
  const was = h.gh.view(n);
  h.gh.pr(n, {
    head, headRef: BRANCH[n], checks: 'passing', mergeable: o.mergeable ?? 'MERGEABLE', ...(o.baseRef ? { baseRef: o.baseRef } : {}),
    ci: { run, checked: { head, base: o.base ?? h.main }, jobs: [{ id: run * 10, name: 'build', result: o.result ?? 'passed', minutes: 5 }], ...o.ci },
  });
  h.gh.set(n, { title: was.title, body: was.body, isDraft: was['isDraft'] ?? false });
}

/** Ends a run Callboard asked for: its notice names what was asked, with the tree a stacked one's first merge gave. */
export function end(h: Home, i: number, result: 'passed' | 'failed' | 'cancelled' = 'passed', o: { tree?: string; ci?: Partial<FakeCiRun> } = {}): void {
  const a = h.gh.asked()[i]!;
  const head = h.heads[BRANCH.indexOf(a.ref)]!;
  h.gh.run({ run: a.id, checked: { head, base: a.inputs['base']!, ...(a.inputs['after'] ? { after: a.inputs['after'], tree: o.tree ?? 'f'.repeat(40) } : {}) }, jobs: [{ id: a.id * 10, name: 'build', result, minutes: 5 }], ...o.ci });
}

/** Main moves on GitHub to a new commit on top of `from`, with that tree. */
export function mainMoves(h: Home, from = h.main, tree = `${h.main}^{tree}`): string {
  const { e } = h;
  const moved = e.git('commit-tree', '-p', from, '-m', `main moves on ${Math.random()}`, e.git('rev-parse', tree));
  e.git('push', '-q', 'origin', `+${moved}:refs/heads/main`);
  return moved;
}

/** The tree that PR #n merged into a commit gives. */
export const mergedTree = (h: Home, n: number, base: string) => h.e.git('merge-tree', '--write-tree', base, h.heads[n]!).split('\n')[0]!;

/** PR #n merges by squash on GitHub: main's new commit. */
export function squash(h: Home, n: number, base: string): string {
  const moved = mainMoves(h, base, mergedTree(h, n, base));
  h.gh.set(n, { state: 'MERGED', mergedAt: '2026-11-29T12:00:00Z', mergeCommit: { oid: moved } });
  return moved;
}

/** Changes the home's database as something no command here can bring about would leave it. */
export function inDb(e: Env, sql: string): void {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}

/** Parks a task as a park that has ended its sessions leaves it: these have none for the command to end. */
export const parked = (e: Env, task: string) => inDb(e, `UPDATE tasks SET parked_at = '${new Date(clockNow(e)).toISOString()}' WHERE id = '${task}'`);

/** Keeps PR #n out of what is ready: a draft again. */
export const draft = (h: Home, ...ns: number[]) => { for (const n of ns) h.gh.set(n, { isDraft: true }); };

/** What a read of a PR that hangs says once GitHub answers it. */
export const ANSWERS: [string, (h: Home, n: number) => void, boolean][] = [
  ['a new head', (h, n) => h.gh.set(n, { headRefOid: h.heads[3]! }), false],
  ['a close', (h, n) => h.gh.set(n, { state: 'CLOSED' }), false],
  ['nothing new', () => {}, true],
];
export const POLL = (n: number) => `pr view https://github.com/acme/demo/pull/${n}`;
export const dispatches = (h: Home) => h.gh.calls().filter((c) => /\/dispatches /.test(c)).length;
export const unsent = (h: Home) => rows<{ after: string | null }>(h.e, 'SELECT after_commit AS after FROM ci_runs WHERE sent_at IS NULL AND outcome IS NULL');
export const answered = (h: Home, n: number) => h.e.tickUntil('the poll', () => rows(h.e, 'SELECT 1 FROM prs WHERE number = ? AND poll_started_at IS NULL AND error IS NULL', n).length === 1);

/**
 * One request of #2's is under way and the other waits unsent for it, while a
 * read of PR #n hangs: for n = 2 the ordinary one waits, and for n = 1 the
 * stacked one, whose first PR that is. change is what GitHub has by then.
 */
export async function oneWaits(h: Home, n: 1 | 2, change: () => void): Promise<string> {
  const { e, gh } = h;
  draft(h, 2, 3);
  const moved = mainMoves(h);
  own(h, 1, { base: moved, run: 11 });
  own(h, 2);
  ticks(e);
  assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 0);
  // #2 is ready with no poll due, so one pass asks for both.
  gh.set(2, { isDraft: false });
  inDb(e, `UPDATE prs SET due_at = '${new Date(clockNow(e) + 60 * MIN).toISOString()}'; UPDATE prs SET draft = 0 WHERE number = 2`);
  // Before a request is sent, GitHub is asked whether its PRs are open, #2 first for both. Held there, neither goes; then the ordinary one is out of the way until the stacked one is sent.
  gh.hold(POLL(2));
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '300';
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM ci_runs').length, 2);
  assert.equal(unsent(h).length, 2);
  inDb(e, "UPDATE ci_runs SET outcome = 'lost' WHERE after_commit IS NULL");
  gh.hold('api repos/acme/demo/actions/workflows');
  await e.tickUntil('the stacked one on its way', () => rows(e, 'SELECT 1 FROM ci_runs WHERE after_commit IS NOT NULL AND sent_at IS NOT NULL').length === 1);
  inDb(e, 'UPDATE ci_runs SET outcome = NULL WHERE after_commit IS NULL');
  assert.deepEqual(unsent(h).map((r) => r.after), [null]);
  if (n === 1) {
    // The other way round: the ordinary one is on its way, and the stacked one waits.
    inDb(e, `UPDATE ci_runs SET after_task = iif(sent_at IS NULL, 'demo.1', NULL), after_commit = iif(sent_at IS NULL, '${h.heads[1]!}', NULL)`);
  }
  change();
  // The first call goes on, and the poll hangs.
  gh.hold(POLL(n));
  inDb(e, 'UPDATE prs SET due_at = asked.at FROM (SELECT MIN(asked_at) AS at FROM ci_runs) AS asked');
  await e.tickUntil('the first request answered', () => rows(e, 'SELECT 1 FROM ci_runs WHERE run IS NOT NULL').length === 1);
  assert.equal(rows(e, "SELECT 1 FROM prs WHERE number = ? AND poll_started_at IS NOT NULL AND state = 'OPEN'", n).length, 1);
  return moved;
}

export interface Case { name: string; fn: (h: Home) => void | Promise<void> }

/** One long preparation, put back before each case: three PRs, #1, #2 and #3, approved in that order and ready, each passed by its own run on main. */
export async function runReady(t: TestContext, cases: Case[]): Promise<void> {
  const e = setup(t);
  writeFileSync(join(e.repo, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { check: 'true' } }));
  e.git('add', '.');
  e.git('commit', '-qm', 'Declare the check');
  const gh = fakeGh(e, { here: true });
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  e.cb('pref', 'set', '--repo', e.repo, 'pr.draft-at-convergence', 'on');
  e.cb('pref', 'set', '--repo', e.repo, 'check.full', 'ci', '--because', 'CI is free here');
  e.git('push', '-q', 'origin', 'main');
  const h: Home = { e, gh, main: e.git('rev-parse', 'main'), heads: [''], s: [] };
  for (const n of [1, 2, 3]) {
    if (n > 1) e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', BRANCH[n]!, '--title', BRANCH[n]!, '--brief', 'x');
    gh.createNumber(n);
    const s = seededPair(e, `demo.${n}`);
    h.heads.push(s.commit(`file-${n}.txt`, `v${n}\n`));
    s.submit();
    s.review('converged');
    await e.tickUntil('the draft', () => rows(e, 'SELECT 1 FROM prs WHERE number = ?', n).length === 1);
    own(h, n);
    await e.tickUntil('the PR-body prompt', () => rows(e, "SELECT 1 FROM handoffs WHERE task_id = ? AND kind = 'pr-body'", `demo.${n}`).length === 1);
    e.cb('answer', `Q${s.askPrBody().id}`, '--approve');
    // The last is not polled as ready yet, so each case starts before anything is asked for.
    if (n === 3) break;
    await e.tickUntil('the approved PR', () => gh.view(n)['isDraft'] === false);
    h.s.push(s);
    draft(h, n);
    e.cb('tick');
  }
  await e.tickUntil('the last approved PR', () => gh.view(3)['isDraft'] === false);
  for (const n of [1, 2, 3]) gh.set(n, { isDraft: false });
  const restore = savedHome(t, e);
  for (const x of cases) {
    await t.test(x.name, async () => {
      restore();
      await x.fn(h);
    });
  }
}
