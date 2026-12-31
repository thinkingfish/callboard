// What the tests of the runs Callboard asks CI for by itself share
// (test/cli-ci-retest.test.ts, test/cli-ci-retest-stacked.test.ts): a home
// with three PRs approved and ready in a repository whose full check CI runs,
// and what moves main, ends a run, and reads what was asked. No session:
// tasks converge seeded, with fake gh answering in this process.
import { type TestContext } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { basicInitiative, clockNow, fakeGh, rows, savedHome, seededPair, setup, type Env, type FakeCiRun, type FakeGh, type Seeded } from './helpers.ts';

export const MIN = 60_000;
export interface Home { e: Env; gh: FakeGh; main: string; heads: string[]; s: Seeded[] }

export const BRANCH = ['', 'feat/demo', 'feat/two', 'feat/three'];
export const ticks = (e: Env, n = 3) => { for (let i = 0; i < n; i++) e.cb('tick'); };
export const checkLine = (e: Env, n: number) => new RegExp(`▸ demo\\.${n} [^▸]*?\\n {4}Check {3}(.*)$`, 'm').exec(e.cb('status'))?.[1] ?? '';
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
