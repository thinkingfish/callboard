// What a forced push of a rebased branch may never do: move a protected
// branch, reach another place than the repository that was checked, or use a
// permission given for something else; and a kill part way through a rebase's
// writes (test/stack.ts sets the stack up).
import assert from 'node:assert/strict';
import { exec, merge, onTwo, rebase, runOnTwo, type Two } from './stack.ts';

const ticks = (s: Two, n = 3) => { for (let i = 0; i < n; i++) s.e.cb('tick'); };
const tip = (s: Two, branch = 'feat/two') => s.e.git('rev-parse', branch);
/** demo.1 converges on another commit, and demo.2 is rebased onto it: its push has to be forced. */
function rebased(s: Two, text = '1 again\n', cut = s.cut): string {
  const next = s.a.commit('one.md', text);
  s.a.submit();
  s.a.review('converged');
  ticks(s, 1);
  rebase(s, s.b, next, cut);
  return next;
}
const publish = (s: Two) => s.e.cb('attention').split(/\n(?=\d+\. )/).filter((item) => item.includes('[publish]')).join('\n');

onTwo('a branch made the default branch since Callboard pushed it is not rewritten', (s) => {
  const was = s.there('feat/two');
  s.gh.defaultBranch('feat/two');
  rebased(s);
  ticks(s);
  assert.equal(s.there('feat/two'), was);
  assert.match(publish(s), /feat\/two is the default branch of acme\/demo, which Callboard never rewrites/);
  assert.doesNotMatch(publish(s), /--over/);
});

onTwo('where GitHub does not say which branch is the default, nothing is forced', (s) => {
  const was = s.there('feat/two');
  s.gh.defaultBranch(null);
  rebased(s);
  ticks(s);
  assert.equal(s.there('feat/two'), was);
  assert.match(publish(s), /GitHub does not say which branch of acme\/demo is the default/);
});

onTwo("a branch that is the base its task's work merges into is not rewritten", (s) => {
  const was = s.there('feat/two');
  rebased(s);
  exec(s.e, "UPDATE tasks SET base = 'feat/two' WHERE id = 'demo.2'");
  ticks(s);
  assert.equal(s.there('feat/two'), was);
});

onTwo('a mirror on this machine that origin also pushes to is not rewritten', (s) => {
  const mirror = `${s.e.dir}/mirror.git`;
  s.e.git('clone', '-q', '--bare', s.gh.remote, mirror);
  const url = s.e.git('remote', 'get-url', 'origin');
  s.e.git('remote', 'set-url', '--push', 'origin', url);
  s.e.git('remote', 'set-url', '--add', '--push', 'origin', mirror);
  const was = s.there('feat/two');
  rebased(s);
  ticks(s);
  assert.equal(s.e.git('--git-dir', mirror, 'rev-parse', 'feat/two'), was);
  assert.equal(s.there('feat/two'), was);
  assert.match(publish(s), /origin also pushes to .*mirror\.git/);
  s.e.git('config', '--unset-all', 'remote.origin.pushurl');
  s.e.cb('pr', 'retry', 'demo.2');
  ticks(s);
  assert.equal(s.there('feat/two'), tip(s));
});

/** Someone else's commit on demo.2's branch on GitHub. */
function theirs(s: Two): string {
  const c = s.e.git('commit-tree', '-p', 'feat/two', '-m', 'Theirs', 'feat/two^{tree}');
  s.e.git('push', '-q', s.gh.remote, `${c}:refs/heads/feat/two`);
  return c;
}

onTwo('leave to replace a commit is for the repository it was asked about', (s) => {
  // With an approval: without one, the setting that opens drafts is held where origin changed.
  s.e.cb('answer', `Q${s.b.askPrBody().id}`, '--approve');
  ticks(s, 1);
  exec(s.e, "DELETE FROM draft_prs WHERE task_id = 'demo.2'; DELETE FROM prs WHERE task_id = 'demo.2'");
  s.gh.remove(8);
  s.gh.failCreate('HTTP 502');
  const c = theirs(s);
  rebased(s);
  ticks(s);
  s.e.cb('pr', 'retry', 'demo.2', '--over', c);
  s.e.git('remote', 'set-url', 'origin', 'git@github.com:acme/fork.git');
  ticks(s);
  assert.equal(s.there('feat/two'), c);
});

onTwo('leave to replace a commit is for the commit that was to replace it', (s) => {
  const c = theirs(s);
  const next = rebased(s);
  ticks(s);
  s.e.cb('pr', 'retry', 'demo.2', '--over', c);
  // Before that push, the task below changes again.
  const last = s.a.commit('one.md', '1, a third time\n');
  s.a.submit();
  s.a.review('converged');
  ticks(s, 1);
  if (s.there('feat/two') !== c) s.e.git('push', '-qf', s.gh.remote, `${c}:refs/heads/feat/two`);
  rebase(s, s.b, last, next);
  ticks(s);
  assert.equal(s.there('feat/two'), c);
  assert.match(publish(s), new RegExp(`--over ${c.slice(0, 10)}`));
});

onTwo('killed as it sets the new base, and again as it forces the push, Callboard ends where it would have', (s, t) => {
  s.gh.real(t);
  const squash = merge(s, 7, 'feat/demo');
  const killed = (role: string) => {
    for (let i = 0; i < 6; i++) if (s.e.cbRaw({ CALLBOARD_CRASH_AT: 'after-write-start', CALLBOARD_CRASH_ROLE: role }, 'tick').status === 70) return;
    assert.fail(`no write of ${role} was started`);
  };
  killed('retarget');
  ticks(s);
  assert.equal(s.gh.view(8)['baseRefName'], 'main');
  rebase(s, s.b, squash, s.cut);
  killed('push');
  ticks(s);
  assert.equal(s.there('feat/two'), tip(s));
  assert.deepEqual(s.shown(8), ['two.md']);
  assert.equal(s.gh.calls().filter((c) => /^pr edit .*--base /.test(c)).length, 1);
  assert.doesNotMatch(publish(s), /publish/);
});

runOnTwo();
