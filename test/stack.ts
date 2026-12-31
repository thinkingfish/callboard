// A stack of tasks for the tests of tasks that build on each other's branches
// (cli-stack-*.test.ts): real git, with a fake gh and no session.
//
// origin is reached over ssh, by a stand-in for ssh that serves the bare
// repository: a push by a path on this machine never shows who put a commit
// on GitHub, so nothing here pushes that way.
import { test, type TestContext } from 'node:test';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { prepareWorktree } from '../src/launch.ts';
import { q } from '../src/store.ts';
import { basicInitiative, fakeGh, rows, savedHome, seededPair, setup, type Env, type FakeGh, type Seeded } from './helpers.ts';

const ORIGIN = 'git@github.com:acme/demo.git';
const BRANCHES = ['feat/demo', 'feat/two', 'feat/three'];

export interface Stack {
  e: Env;
  gh: FakeGh;
  /** Plans the n-th task and makes its author's worktree as a start does. */
  start: (n: number) => Seeded;
  /** The commit a branch is at on GitHub, or null. */
  there: (branch: string) => string | null;
  /** The files the PR of a task changes, as GitHub shows them: against the merge base with the branch it merges into. */
  shown: (pr: number) => string[];
  ready: () => string[];
  /** Whether origin answers a fetch from now on; a push goes through either way. */
  fetches: (on: boolean) => void;
}

/** demo.1 to demo.<n>, each depending on the one before it, with main on origin; drafts at convergence on unless off is asked. */
export function stack(t: TestContext, n: number, o: { drafts?: 'off'; author?: unknown[] } = {}): Stack {
  const e = setup(t);
  const gh = fakeGh(e, { origin: ORIGIN, here: true });
  e.git('config', '--unset-all', `url.${gh.remote}.pushInsteadOf`);
  const ssh = join(e.dir, 'ssh');
  // git runs it as: ssh [options] git@github.com "git-receive-pack 'acme/demo.git'".
  writeFileSync(ssh, `#!/bin/sh\nfor last; do :; done\ncase "$last" in git-upload-pack*) [ ! -e "$0-no-fetch" ] || exit 1;; esac\nexec git "\${last%% *}" ${JSON.stringify(gh.remote)}\n`.replace('git "${last%% *}"', '"${last%% *}"'), { mode: 0o755 });
  e.git('config', 'core.sshCommand', ssh);
  for (const env of [e.env, process.env]) env['GIT_ALLOW_PROTOCOL'] = 'file:ssh';
  gh.githubAt(gh.remote);
  e.git('push', '-q', gh.remote, 'main');
  basicInitiative(e, { profileDir: e.profile('acme', o.author ? { author: o.author } : undefined) });
  e.cb('config', 'set', 'pr-poll', '0');
  if (!o.drafts) e.cb('pref', 'set', '--workspace', 'acme', 'pr.draft-at-convergence', 'on');
  for (let i = 2; i <= n; i++) e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', BRANCHES[i - 1] ?? `feat/n${i}`, '--title', `Task ${i}`, '--brief', 'Go on.', '--after', `demo.${i - 1}`);
  const git = (...a: string[]) => e.git('--git-dir', gh.remote, ...a);
  const there = (branch: string) => {
    try {
      return git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    } catch {
      return null;
    }
  };
  return {
    e, gh, there,
    start(i) {
      const id = `demo.${i}`;
      e.cb('plan', id, '--template', 'fakepair');
      const db = openDb(join(e.home, 'callboard.db'));
      try {
        prepareWorktree(db, q.task(db, id)!, q.participantsOf(db, id).find((p) => p.role === 'author')!);
      } finally {
        db.close();
      }
      return seededPair(e, id);
    },
    shown(n) {
      const pr = gh.view(n);
      const [base, head] = [`refs/heads/${String(pr['baseRefName'])}`, `refs/heads/${String(pr['headRefName'])}`];
      return git('diff', '--name-only', `${base}...${head}`).split('\n').filter(Boolean);
    },
    fetches: (on) => (on ? rmSync(`${ssh}-no-fetch`, { force: true }) : writeFileSync(`${ssh}-no-fetch`, '')),
    ready: () => [...e.cb('attention').matchAll(/\[ready\] .*? · (demo\.\d)/g)].map((m) => m[1]!),
  };
}

/** What Callboard did for a task, as its log says it. */
export const logOf = (e: Env, task: string) => e.cb('log', task);

/** The author of an upper task rebases it as Callboard asked, and submits that. */
export function rebase(s: Stack, up: Seeded, onto: string, cut: string): string {
  const old = s.e.git('rev-parse', up.branch);
  s.e.git('-C', up.worktree, 'rebase', '-q', '--onto', onto, cut);
  up.submit({ rebaseOf: old });
  return s.e.git('rev-parse', up.branch);
}

/** demo.1 and demo.2 converged, each with its draft open: PRs 7 and 8. cut: the commit of demo.1 that demo.2 started from. */
export type Two = Stack & { a: Seeded; b: Seeded; cut: string };
const onTwos: { name: string; fn: (s: Two, t: TestContext) => void }[] = [];

/** A test that starts from two drafts open. A file's run in one home, each from the same saved state of it, where it calls runOnTwo. */
export function onTwo(name: string, fn: (s: Two, t: TestContext) => void): void {
  onTwos.push({ name, fn });
}

/** The prompts Callboard made for a task's session, of one kind or all, the oldest first. */
export const promptsOf = (e: Env, task: string, kind = '%') =>
  rows<{ kind: string; status: string; prompt: string }>(e, 'SELECT kind, status, prompt FROM handoffs WHERE task_id = ? AND kind LIKE ? ORDER BY id', task, kind);

/** GitHub squash-merges a PR into main, as the branch is there; returns the merge. */
export function merge(s: Stack, n: number, branch: string): string {
  const git = (...a: string[]) => s.e.git('--git-dir', s.gh.remote, ...a);
  const squash = s.e.git('--git-dir', s.gh.remote, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit-tree', '-p', 'main', '-m', `Merged (#${n})`, git('merge-tree', '--write-tree', 'main', branch).split('\n')[0]!);
  git('update-ref', 'refs/heads/main', squash);
  s.gh.set(n, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: squash }, headRefOid: s.there(branch) });
  return squash;
}

/** Runs the tests onTwo took. */
export const runOnTwo = () => test('with two drafts open', async (t) => {
  const s = stack(t, 2);
  const a = s.start(1);
  a.converge({ files: [{ file: 'one.md', text: '1\n' }] });
  const cut = s.e.git('rev-parse', 'feat/demo');
  s.gh.createNumber(8);
  const b = s.start(2);
  b.converge({ files: [{ file: 'two.md', text: '2\n' }] });
  const restore = savedHome(t, s.e);
  for (const x of onTwos) {
    await t.test(x.name, (st) => {
      restore();
      x.fn({ ...s, a, b, cut }, st);
    });
  }
});

/** Changes a row as Callboard would, where the command that does it needs a session. */
export function exec(e: Env, sql: string): void {
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    db.exec(sql);
  } finally {
    db.close();
  }
}
