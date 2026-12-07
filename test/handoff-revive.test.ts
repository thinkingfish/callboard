// A handoff cancelled when the prediction moved away from its trigger can be
// current again after a developer's decision: the cap lowered and raised
// again, or a verdict changed and changed back. The pure-core enumeration
// (test/sim-predict.test.ts, trigger-single-use) found both for review
// turns; review found the same for the follow-up after convergence. The
// handoff was never sent, so it goes back to pending; it is still delivered
// at most once, and a handoff that was sent stays sent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from '../src/spawn.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openDb, type DB } from '../src/db.ts';
import { all, run } from '../src/store.ts';
import { tick, type Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { tempDir, type Cleanup } from './helpers.ts';

const INSTALL = resolve(import.meta.dirname, '../bridge/install.sh');

/**
 * A delivery-on pair task whose sessions were started elsewhere, so
 * Callboard never types into them: every handoff stays pending, or is
 * cancelled, and none is sent.
 */
function world(tc: Cleanup): { c: Ctx; note: (...a: string[]) => void } {
  const home = tempDir(tc);
  // The pass's sweep reads the temp directory: this test's own, until it ends.
  const saved = { home: process.env['CALLBOARD_HOME'], tmp: process.env['TMPDIR'] };
  tc.after(() => {
    for (const [k, v] of [['CALLBOARD_HOME', saved.home], ['TMPDIR', saved.tmp]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env['CALLBOARD_HOME'] = home;
  process.env['TMPDIR'] = home;
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete process.env[k];
  const repo = join(home, 'repo');
  mkdirSync(repo);
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, stdio: 'pipe' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 'T');
  writeFileSync(join(repo, 'a.txt'), 'a\n');
  g('add', '.');
  g('commit', '-qm', 'init');
  g('checkout', '-qb', 'feat/demo');
  // A commit beyond main: a branch with none converges to the no-PR decision instead of a follow-up.
  writeFileSync(join(repo, 'b.txt'), 'b\n');
  g('add', '.');
  g('commit', '-qm', 'Add b');
  execFileSync('bash', [INSTALL], { cwd: repo, stdio: 'pipe' });
  const db: DB = openDb(join(home, 'callboard.db'));
  const t = '2026-01-01T00:00:00.000Z';
  run(db, "INSERT INTO clients (name) VALUES ('acme')");
  run(db, "INSERT INTO initiatives (id, name, client, delivery, created_at) VALUES ('demo', 'Demo', 'acme', 1, ?)", t);
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, cap, created_at) VALUES ('demo.1', 'demo', ?, 'feat/demo', 2, ?)", repo, t);
  for (const [role, harness, agent] of [['author', 'claude', 'claude-author'], ['reviewer', 'codex', 'codex-reviewer']] as const) {
    run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status)
             VALUES (?, 'demo.1', ?, ?, ?, ?, '/p', 'external')`, `demo.1.${role}`, role, harness, repo, agent);
  }
  const adapter = {
    inspect: () => null,
    status: () => null,
    deliver: () => assert.fail('nothing is typed into a session started elsewhere'),
    attachCommand: (ref: string) => `tmux attach -t '=${ref}'`,
    sessions: () => new Map(),
  } as unknown as TmuxAdapter;
  const note = (...a: string[]) => g('review-note', '--as', 'codex-reviewer', '--role', 'reviewer', ...a);
  return { c: { db, adapter, out: () => {} }, note };
}

function handoffs(c: Ctx) {
  return all<{ id: number; trigger_key: string; status: string }>(c.db, 'SELECT id, trigger_key, status FROM handoffs ORDER BY id').map((h) => ({ ...h }));
}

test('lowering the cap and raising it again puts the cancelled handoff back to pending', (t) => {
  const { c, note } = world(t);
  note('--verdict', 'findings', '-m', 'Findings\n\n1. a.txt:1 bad');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'pending' }]);
  run(c.db, "UPDATE tasks SET cap = 1 WHERE id = 'demo.1'");
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'cancelled' }], 'the cap holds the task');
  run(c.db, "UPDATE tasks SET cap = 2 WHERE id = 'demo.1'");
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'pending' }], 'the same handoff, pending again');
  const ev = all<{ kind: string }>(c.db, "SELECT kind FROM events WHERE kind = 'handoff-revived'");
  assert.equal(ev.length, 1);
});

test('changing a verdict and changing it back puts the cancelled handoff back to pending', (t) => {
  const { c, note } = world(t);
  note('-m', 'Looks fine, I think.');
  tick(c);
  assert.deepEqual(handoffs(c), [], 'no verdict: the task holds for the developer');
  const verdict = (v: string) => run(c.db, "INSERT OR REPLACE INTO verdict_overrides (task_id, n, verdict, at) VALUES ('demo.1', 1, ?, '2026-01-01T00:00:01Z')", v);
  verdict('findings');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'pending' }]);
  verdict('converged');
  tick(c);
  // Converged: the author is told the next step after convergence instead.
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'cancelled' }, { id: 2, trigger_key: 'converged:1', status: 'pending' }]);
  verdict('findings');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'pending' }, { id: 2, trigger_key: 'converged:1', status: 'cancelled' }]);
});

test('changing a verdict to converged, away, and back puts the cancelled convergence follow-up back to pending', (t) => {
  const { c, note } = world(t);
  note('-m', 'Looks fine, I think.');
  tick(c);
  const verdict = (v: string) => run(c.db, "INSERT OR REPLACE INTO verdict_overrides (task_id, n, verdict, at) VALUES ('demo.1', 1, ?, '2026-01-01T00:00:01Z')", v);
  verdict('converged');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'converged:1', status: 'pending' }]);
  verdict('findings');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'converged:1', status: 'cancelled' }, { id: 2, trigger_key: 'round:1', status: 'pending' }]);
  verdict('converged');
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'converged:1', status: 'pending' }, { id: 2, trigger_key: 'round:1', status: 'cancelled' }]);
});

test('a handoff that was sent is never put back to pending', (t) => {
  const { c, note } = world(t);
  note('--verdict', 'findings', '-m', 'Findings\n\n1. a.txt:1 bad');
  tick(c);
  // As if delivered: sent, then the prediction moves away and comes back.
  run(c.db, "UPDATE handoffs SET status = 'sent', sent_at = '2026-01-01T00:00:02Z' WHERE id = 1");
  run(c.db, "UPDATE tasks SET cap = 1 WHERE id = 'demo.1'");
  tick(c);
  run(c.db, "UPDATE tasks SET cap = 2 WHERE id = 'demo.1'");
  tick(c);
  assert.deepEqual(handoffs(c), [{ id: 1, trigger_key: 'round:1', status: 'sent' }]);
});

test('a catch-up handoff carries the tip it asks the reviewer to review, created and revived', (t) => {
  const { c, note } = world(t);
  const repo = all<{ repo: string }>(c.db, "SELECT repo FROM tasks WHERE id = 'demo.1'")[0]!.repo;
  const g = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const reviewed = g('rev-parse', 'HEAD');
  g('commit', '-q', '--allow-empty', '-m', 'pushed during the review');
  const tip = g('rev-parse', 'HEAD');
  // The round names the commit it reviewed; the branch had moved past it.
  note('--commit', reviewed, '--verdict', 'converged', '-m', 'Nothing actionable.');
  const catchUp = () => all<{ status: string; commit_sha: string }>(c.db, "SELECT status, commit_sha FROM handoffs WHERE trigger_key = 'round:1:catch-up'").map((h) => ({ ...h }));
  tick(c);
  assert.deepEqual(catchUp(), [{ status: 'pending', commit_sha: tip }]);
  run(c.db, "UPDATE tasks SET cap = 1 WHERE id = 'demo.1'");
  tick(c);
  assert.deepEqual(catchUp(), [{ status: 'cancelled', commit_sha: tip }], 'the cap holds the task');
  run(c.db, "UPDATE handoffs SET commit_sha = NULL WHERE trigger_key = 'round:1:catch-up'");
  run(c.db, "UPDATE tasks SET cap = 2 WHERE id = 'demo.1'");
  tick(c);
  assert.deepEqual(catchUp(), [{ status: 'pending', commit_sha: tip }], 'revived with the tip again');
});
