// A submitted HEAD is resolved in the sender's checkout: an author's worktree
// names that worktree's commit. The rest of submit, with no session, is in
// test/cli-submit.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { basicInitiative, rows, setup, type Env } from './helpers.ts';

interface S { revision: string; commit_sha: string; warning: string | null }
const subs = (e: Env) => rows<S>(e, 'SELECT revision, commit_sha, warning FROM submissions ORDER BY id').map((r) => ({ ...r }));
const rejected = (e: Env) => rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals ORDER BY id').map((r) => r.reason);

test('HEAD submitted from the author worktree is that worktree\'s commit; its base is refused', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [{
      match: 'You are the author',
      do: [
        { commit: { file: 'draft.md', text: 'draft v1\n', message: 'draft' } },
        // Both are relative to the worktree's HEAD: HEAD~1 is the branch's base.
        { submit: { inputs: ['spec.md'], revision: 'HEAD' } },
        { submit: { inputs: [], revision: 'HEAD~1' } },
      ],
    }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  await e.tickUntil('a submission and a rejected signal', () => subs(e).length > 0 && rejected(e).length > 0);

  const base = e.git('rev-parse', 'main');
  const tip = e.git('rev-parse', 'feat/demo');
  // The primary checkout is still on main; the worktree's HEAD is the draft.
  assert.equal(e.git('rev-parse', 'HEAD'), base);
  assert.notEqual(tip, base);
  const [s] = subs(e);
  assert.equal(s!.revision, 'HEAD');
  assert.equal(s!.commit_sha, tip);
  assert.equal(s!.warning, null);
  assert.deepEqual(rejected(e), [`submit for ${task}: ${base.slice(0, 7)} ("HEAD~1") is the base of feat/demo; did you mean the branch tip ${tip.slice(0, 7)}?`]);
  assert.equal(subs(e).length, 1);
  // The author, whose session runs, is told in it; the developer has nothing to do about it.
  await e.tickUntil('the author told', () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'signal-rejected' AND status = 'sent' AND to_participant = ?", `${task}.author`).length === 1);
  assert.match(rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'signal-rejected'")[0]!.prompt, /Callboard refused the submission you sent for task [\s\S]*is the base of feat\/demo; did you mean the branch tip/);
  assert.doesNotMatch(e.cb('attention'), /signal-rejected/);
});
