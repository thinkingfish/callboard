// What a stack's upper PR comes to when a write's answer is lost, or when
// GitHub or someone else made the change first (test/stack.ts sets it up).
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkBase } from '../src/cut.ts';
import { openDb } from '../src/db.ts';
import { stackRange } from '../src/stackwork.ts';
import { q } from '../src/store.ts';
import { merge, onTwo, rebase, runOnTwo, type Stack } from './stack.ts';

const ticks = (s: Stack, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
const rebases = (s: Stack) => s.gh.calls().filter((c) => /^pr edit .*--base /.test(c)).length;

for (const point of ['edit', 'edit-before'] as const) {
  onTwo(`a new base whose answer was lost ${point === 'edit' ? 'once GitHub took it' : 'before GitHub took it'} is set, and the rebased commit is pushed`, (s, t) => {
    s.gh.real(t);
    const squash = merge(s, 7, 'feat/demo');
    s.gh.lose(point);
    ticks(s);
    assert.equal(s.gh.view(8)['baseRefName'], 'main');
    rebase(s, s.b, squash, s.cut);
    ticks(s);
    assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
    assert.deepEqual(s.shown(8), ['two.md']);
  });
}

onTwo('a PR that GitHub moved to the base itself is not moved again', (s) => {
  const squash = merge(s, 7, 'feat/demo');
  s.gh.set(8, { baseRefName: 'main' });
  ticks(s);
  rebase(s, s.b, squash, s.cut);
  ticks(s);
  assert.equal(rebases(s), 0);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  assert.doesNotMatch(s.e.cb('attention'), /\[publish\]/);
});

onTwo('a base that someone else chose for the PR stays, and the developer is told', (s) => {
  s.e.git('push', '-q', s.gh.remote, 'main:refs/heads/release');
  s.gh.set(8, { baseRefName: 'release' });
  merge(s, 7, 'feat/demo');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'release');
  assert.match(s.e.cb('attention'), /\[publish\][\s\S]*PR #8 merges into release, which someone chose, not main, so Callboard left it as it is/);
});

onTwo('a forced push whose answer was lost is taken as done, and is not repeated', (s) => {
  const ssh = join(s.e.dir, 'ssh');
  const was = readFileSync(ssh, 'utf8');
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  ticks(s);
  rebase(s, s.b, next, s.cut);
  // The branch moves, and then the connection drops.
  writeFileSync(ssh, was.replace(/^exec (.*)$/m, 'case "$last" in *receive-pack*) $1; exit 1;; esac\nexec $1'));
  chmodSync(ssh, 0o755);
  s.e.cb('tick');
  writeFileSync(ssh, was);
  ticks(s, 2);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
  assert.doesNotMatch(s.e.cb('attention'), /\[publish\]/);
});

onTwo('a commit that someone else pushed first is not replaced after a rebase, unless the developer says so', (s) => {
  // demo.2's next commit reaches GitHub from another checkout before Callboard pushes it.
  const same = s.b.commit('two.md', '2 again\n');
  s.b.submit();
  s.e.git('push', '-q', s.gh.remote, `${same}:refs/heads/feat/two`);
  s.b.review('converged');
  ticks(s);
  const next = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  ticks(s);
  rebase(s, s.b, next, s.cut);
  ticks(s);
  assert.equal(s.there('feat/two'), same);
  assert.match(s.e.cb('attention'), new RegExp(`callboard pr retry demo\\.2 --over ${same.slice(0, 10)}`));
  s.e.cb('pr', 'retry', 'demo.2', '--over', same);
  ticks(s);
  assert.equal(s.there('feat/two'), s.e.git('rev-parse', 'feat/two'));
});

onTwo('the commits to rewrite for a private name are the branch\'s own, not those of the task below', (s) => {
  s.e.cb('pref', 'set', '--workspace', 'acme', 'privacy.names', 'Umbrella');
  s.b.commit('two.md', 'for Umbrella\n');
  const { status, out } = s.e.cbAt(s.b.worktree, 'private-check', '--task', 'demo.2');
  assert.equal(status, 1, out);
  assert.ok(out.includes(`git reset --soft ${s.cut.slice(0, 12)} and commit again`), out);
  assert.doesNotMatch(out, /reset --soft main/);
});

onTwo('once the task below merged and the branch is rebased, its files are not taken for changes since the approved text', (s) => {
  s.e.cb('answer', `Q${s.b.askPrBody().id}`, '--approve');
  ticks(s, 2);
  const old = s.e.git('rev-parse', 'feat/two');
  const squash = merge(s, 7, 'feat/demo');
  ticks(s, 2);
  rebase(s, s.b, squash, s.cut);
  ticks(s, 4);
  const now = s.e.git('rev-parse', 'feat/two');
  assert.match(s.e.cb('log', 'demo.2'), /demo\.2 stands on its own base/);
  const item = s.e.cb('attention').split('\n').find((l) => l.includes('Task demo.2 ')) ?? '';
  assert.match(item, /converged/);
  assert.doesNotMatch(item, /differs since/);
  const db = openDb(join(s.e.home, 'callboard.db'));
  try {
    const c = (x: string) => x.slice(0, 12);
    assert.equal(stackRange(db, q.task(db, 'demo.2')!, old, now), `git range-diff ${c(s.cut)}..${c(old)} ${c(squash)}..${c(now)}`);
  } finally {
    db.close();
  }
});

onTwo('an approved text stands through a rebase, and the developer is told which files of the change differ since only where some do', (s) => {
  s.e.cb('answer', `Q${s.b.askPrBody().id}`, '--approve');
  ticks(s, 2);
  const item = () => s.e.cb('attention').split('\n').find((l) => l.includes('Task demo.2 ')) ?? '';
  const clean = s.a.commit('one.md', '1 again\n');
  s.a.submit();
  s.a.review('converged');
  ticks(s, 1);
  rebase(s, s.b, clean, s.cut);
  ticks(s, 2);
  assert.match(item(), /converged/);
  assert.doesNotMatch(item(), /you approved/);
  const other = s.a.commit('three.md', 'below\n');
  s.a.submit();
  s.a.review('converged');
  ticks(s, 1);
  s.b.commit('two.md', '2, on three\n');
  rebase(s, s.b, other, clean);
  s.b.review('converged');
  ticks(s, 2);
  assert.match(item(), /The title and body you approved in Q\d+ still stand; its own change differs since then in "two\.md"\./);
});

onTwo('a check in a sandbox, which cannot read the database, measures from where the branch starts', (s) => {
  ticks(s, 1);
  assert.equal(checkBase(s.b.worktree, 'demo.2'), s.cut);
});

runOnTwo();
