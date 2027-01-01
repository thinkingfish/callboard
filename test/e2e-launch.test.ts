// Demos 1 and 4; walkthroughs 1, 15, 21, 22 and 23.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from '../src/spawn.ts';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, advance, agentDid, atPrompt, basicInitiative, openGate, rows, setup, waitFor, waitForScreen } from './helpers.ts';


interface L { id: number; participant_id: string; status: string; cause: string | null; adapter_ref: string }

test('preview starts nothing, roles can be reversed, a missing profile blocks without fallback', (t) => {
  const e = setup(t);
  const acmeClaude = join(e.dir, 'acme-claude');
  const acmeCodex = join(e.dir, 'acme-codex');
  mkdirSync(acmeClaude);
  mkdirSync(acmeCodex);
  e.cb('workspace', 'set', 'acme', '--claude', acmeClaude, '--codex', acmeCodex);
  e.cb('workspace', 'set', 'ghost', '--claude', join(e.dir, 'no-such-profile'), '--codex', acmeCodex);
  e.cb('initiative', 'add', 'one', '--workspace', 'acme', '--name', 'One', '--repo', e.repo);
  e.cb('initiative', 'add', 'two', '--workspace', 'acme', '--name', 'Two', '--repo', e.repo);
  e.cb('initiative', 'add', 'three', '--workspace', 'ghost', '--name', 'Three', '--repo', e.repo);
  e.cb('task', 'add', 'one', '--repo', e.repo, '--branch', 'feat/one');
  e.cb('task', 'add', 'two', '--repo', e.repo, '--branch', 'feat/two');
  e.cb('task', 'add', 'three', '--repo', e.repo, '--branch', 'feat/three');

  const p1 = e.cb('plan', 'one.1', '--reviewer-model', 'gpt-test');
  const p2 = e.cb('plan', 'two.1', '--swap');
  assert.match(p1, /AUTHOR[\s\S]*harness\s+claude[\s\S]*REVIEWER[\s\S]*harness\s+codex/);
  assert.match(p2, /AUTHOR[\s\S]*harness\s+codex[\s\S]*REVIEWER[\s\S]*harness\s+claude/);
  for (const f of ['harness', 'model', 'permission mode', 'worktree', 'agent name', 'workspace profile', 'command']) assert.match(p1, new RegExp(f));
  assert.match(p1, /model\s+gpt-test/);
  assert.match(p1, new RegExp(`CLAUDE_CONFIG_DIR=${acmeClaude}`));
  assert.match(p1, new RegExp(`CODEX_HOME=${acmeCodex}`));
  assert.equal(e.sessions().length, 0, 'previewing starts zero sessions');

  // Missing workspace profile: blocked, called out, and no other profile used.
  const p3 = e.cb('plan', 'three.1');
  assert.match(p3, /workspace profile\s+BLOCKED: profile directory .*no-such-profile.* does not exist/);
  const att = e.cb('attention');
  assert.match(att, /\[profile\].*three\.1[\s\S]*No other profile will be used/);
  // Starting it uses the fake harness for the reviewer, so no real agent CLI runs.
  e.cb('workspace', 'set', 'ghost', '--claude', join(e.dir, 'no-such-profile'), '--codex', acmeCodex, '--fake', e.profile('ghost-fake', {}));
  e.cb('template', 'set', 'claude-fake', '--author', 'claude', '--reviewer', 'fake');
  e.cb('task', 'add', 'three', '--repo', e.repo, '--branch', 'feat/three-b');
  e.cb('plan', 'three.2', '--template', 'claude-fake');
  const start = e.cb('start', 'three.2');
  assert.match(start, /three\.2\.author: blocked: profile directory/);
  assert.equal(e.sessions().filter((s) => s.includes('three')).length, 1, 'only the reviewer, which has a valid binding, starts');
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'three.2.author'").length, 0);
  assert.deepEqual(rows<{ harness: string }>(e, "SELECT harness FROM participants WHERE task_id = 'three.2' AND role = 'reviewer'").map((r) => r.harness), ['fake']);
});

test('a reviewer that failed to start is said to start again by itself while the author works; retry fills only the reviewer', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    // The author works on its draft until the test opens the gate.
    author: [{ match: 'You are the author', do: [{ gate: 'draft' }, { commit: { file: 'draft.md', text: 'v1\n', message: 'draft' } }, { submit: { inputs: [] } }] }, AUTHOR_STD[1]],
    reviewer: REVIEWER_STD,
  });
  writeFileSync(join(prof, 'reviewer.fail'), 'error: model "bogus" is not available for this account');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  // Both launches requested by one Start, before any draft exists.
  assert.equal(rows(e, 'SELECT 1 FROM launches').length, 2);
  await e.tickUntil('a failed launch', () => rows(e, "SELECT 1 FROM launches WHERE status = 'failed'").length > 0);
  assert.equal(rows(e, 'SELECT 1 FROM submissions').length, 0, 'the author is still working');
  // Not an item while Callboard tries again (test/start-again.test.ts); status says when, and how to try now.
  assert.doesNotMatch(e.cb('attention'), /launch-failed/);
  assert.match(e.cb('status'), /model "bogus" is not available[^\n]* · starts again by itself at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d \(try 2 of 4\), or now with: callboard retry demo\.1\.reviewer/);
  openGate(prof, 'draft');

  rmSync(join(prof, 'reviewer.fail'));
  assert.match(e.cb('retry', 'demo.1.reviewer'), /started/);
  await e.tickUntil('the reviewer running', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.reviewer' AND status = 'running'").length > 0);
  assert.doesNotMatch(e.cb('attention'), /launch-failed/);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'demo.1.author'").length, 1, 'author untouched');
});

test('lost startup acknowledgment: unconfirmed, then reconciled without a duplicate', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  writeFileSync(join(prof, 'reviewer.drop'), 'SessionStart');
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  // The author confirms; the reviewer, its SessionStart dropped, cannot.
  await e.tickUntil("the author's launch confirmed", () => rows(e, "SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.role = 'author' AND l.status = 'confirmed'").length === 1
    && rows(e, "SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.role = 'reviewer' AND l.status = 'started'").length === 1);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'launch-unconfirmed'").length, 0);
  // Its screen settles at the prompt, so the timeout finds it idle.
  const ref = rows<{ adapter_ref: string }>(e, "SELECT adapter_ref FROM participants WHERE id = 'demo.1.reviewer'")[0]!.adapter_ref;
  await waitFor("the reviewer's briefing turn to end", () => agentDid(prof, 'turn-end', { role: 'reviewer' }), { env: e });
  await waitForScreen(e, ref, "the reviewer's screen at its prompt", atPrompt);
  // Past launch-timeout (60s by default) on Callboard's clock.
  advance(e, 61_000);
  await e.tickUntil('the launch-unconfirmed event', () => rows(e, "SELECT 1 FROM events WHERE kind = 'launch-unconfirmed'").length > 0);
  assert.match(e.cb('log', task), /launch-unconfirmed .*no startup confirmation after \d+s \(limit 60s\)/);
  await e.tickUntil('the reviewer running', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.reviewer' AND status = 'running'").length > 0);
  assert.match(e.cb('log', task), /startup acknowledgment was missing/);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'demo.1.reviewer'").length, 1);
  assert.equal(e.sessions().filter((s) => s.includes('reviewer')).length, 1);
});

test('interrupted after the reviewer starts: restart reconciles one reviewer; ambiguous evidence holds', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  const r = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-launch', CALLBOARD_CRASH_ROLE: 'reviewer' }, 'start', task);
  assert.equal(r.status, 70);
  assert.match(r.out, /simulated interruption at after-launch \(reviewer\)/);
  assert.equal(rows<L>(e, "SELECT * FROM launches WHERE participant_id = 'demo.1.reviewer'")[0]!.status, 'requested');
  await e.tickUntil('both sessions running', () => rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 2);
  assert.match(e.cb('log', task), /interrupted launch matched surviving session/);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'demo.1.reviewer'").length, 1);
  assert.equal(e.sessions().filter((s) => s.includes('reviewer')).length, 1);

  // Ambiguous: a second task whose surviving session carries different evidence.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/amb');
  e.cb('plan', 'demo.2', '--template', 'fakepair');
  const r2 = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-launch', CALLBOARD_CRASH_ROLE: 'reviewer' }, 'start', 'demo.2');
  assert.equal(r2.status, 70);
  const l = rows<L>(e, "SELECT * FROM launches WHERE participant_id = 'demo.2.reviewer'")[0]!;
  e.tmux('set-option', '-t', l.adapter_ref, '@callboard_launch', '999');
  e.cb('tick');
  assert.equal(rows<L>(e, 'SELECT * FROM launches WHERE id = ?', l.id)[0]!.status, 'ambiguous');
  const att = e.cb('attention');
  assert.match(att, /\[launch-ambiguous\].*demo\.2/);
  assert.match(att, /carries launch 999/);
  assert.match(e.cb('retry', 'demo.2.reviewer'), /refused: launch L\d+ is ambiguous/);
});

test('template on two workspaces, reversed, partial second launch reuses its author', async (t) => {
  const e = setup(t);
  const pa = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const pb = e.profile('bolt', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('workspace', 'set', 'acme', '--fake', pa);
  e.cb('workspace', 'set', 'bolt', '--fake', pb);
  e.cb('initiative', 'add', 'a', '--workspace', 'acme', '--name', 'A', '--repo', e.repo);
  e.cb('initiative', 'add', 'b', '--workspace', 'bolt', '--name', 'B', '--repo', e.repo);
  e.cb('task', 'add', 'a', '--repo', e.repo, '--branch', 'feat/a');
  e.cb('task', 'add', 'b', '--repo', e.repo, '--branch', 'feat/b');
  assert.match(e.cb('plan', 'a.1', '--template', 'fakepair'), new RegExp(`FAKE_PROFILE=${pa}`));
  const planB = e.cb('plan', 'b.1', '--template', 'fakepair', '--swap');
  assert.match(planB, new RegExp(`FAKE_PROFILE=${pb}`));
  assert.doesNotMatch(planB, new RegExp(pa));
  assert.equal(e.sessions().length, 0);
  e.cb('start', 'a.1');
  const r = e.cbRaw({ CALLBOARD_CRASH_AT: 'after-launch', CALLBOARD_CRASH_ROLE: 'author' }, 'start', 'b.1');
  assert.equal(r.status, 70);
  await e.tickUntil('b.1.author running', () => rows(e, "SELECT 1 FROM participants WHERE id = 'b.1.author' AND status = 'running'").length > 0);
  assert.equal(rows(e, "SELECT status FROM participants WHERE id = 'b.1.reviewer'").map((x) => (x as { status: string }).status)[0], 'planned');
  const again = e.cb('start', 'b.1');
  assert.match(again, /b\.1\.author: kept existing running participant/);
  assert.match(again, /b\.1\.reviewer: started/);
  await e.tickUntil('four sessions running', () => rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 4);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'b.1.author'").length, 1);
  const parts = rows<{ id: string; profile: string; verified: number }>(e, 'SELECT id, profile, verified FROM participants ORDER BY id');
  for (const p of parts) assert.equal(p.profile, p.id.startsWith('a.') ? pa : pb);
  assert.ok(parts.every((p) => p.verified === 1));
  spawnSync('true');
});

test('one role alone: an external author is never launched; the reviewer starts by itself', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof });

  // The author is a session started elsewhere; only the reviewer is Callboard's.
  e.cb('assign', task, '--role', 'author', '--agent', 'me-author', '--harness', 'fake', '--profile', prof);
  const plan = e.cb('plan', task, '--template', 'fakepair');
  assert.match(plan, /AUTHOR\s+demo\.1\.author\s+\[external\][\s\S]*Callboard does not launch or deliver to it/);
  assert.match(plan, /REVIEWER\s+demo\.1\.reviewer\s+\[planned\][\s\S]*command/);
  const start = e.cb('start', task);
  assert.match(start, /demo\.1\.author: kept existing external participant/);
  assert.match(start, /demo\.1\.reviewer: started/);
  assert.match(e.cb('start', task, '--role', 'author'), /demo\.1\.author: refused: external session/);
  assert.match(e.cb('retry', 'demo.1.author'), /refused: external session/);
  await e.tickUntil('the reviewer running', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.reviewer' AND status = 'running'").length > 0);
  assert.equal(rows(e, "SELECT 1 FROM launches WHERE participant_id = 'demo.1.author'").length, 0);
  assert.equal(e.sessions().length, 1);

  // Without an assignment, --role plans and starts one role and leaves the other unplanned.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/solo');
  const solo = e.cb('plan', 'demo.2', '--template', 'fakepair', '--role', 'reviewer');
  assert.doesNotMatch(solo, /AUTHOR/);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE task_id = 'demo.2'").length, 1);
  assert.match(e.cb('start', 'demo.2', '--role', 'reviewer'), /demo\.2\.reviewer: started/);
  assert.equal(e.sessions().filter((s) => s.includes('demo-2')).length, 1);
  const st = e.cb('status');
  assert.match(st, /demo\.2[\s\S]*Next\s+nobody, waiting on the developer \(missing-role\): no author is assigned/);
  assert.match(st, /demo\.2[\s\S]*author\s+\(none: callboard plan demo\.2 --role author, or callboard assign\)/);
});

// Without a server of the test's own, the setting would start the session on a real server named work.
const shared = process.env['CALLBOARD_TEST_SHARED_TMUX'] === '1' && 'runs only on a tmux server of its own';
test('the tmux server is a setting, which the variable overrides, and it does not change under running sessions', { skip: shared }, async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  assert.match(e.cb('config', 'show'), new RegExp(`^tmux-server ${e.server}$`, 'm'));
  assert.match(e.cbRaw({}, 'config', 'set', 'tmux-server', 'a/b').out, /"a\/b" is not a tmux socket name/);
  assert.match(e.cb('config', 'set', 'tmux-server', 'work'), new RegExp(`sessions start on tmux server work \\(tmux -L work\\); here CALLBOARD_TMUX_SERVER=${e.server} overrides it`));
  e.cb('plan', 'demo.1', '--template', 'fakepair', '--role', 'author');
  e.cb('start', 'demo.1');
  await e.tickUntil('the author running', () => rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 1);
  // The test's variable wins over the setting: the session runs on the test's own server.
  assert.equal(e.sessions().length, 1);
  const refused = e.cbRaw({}, 'config', 'set', 'tmux-server', 'default');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /tmux-server: 1 Callboard session still running on the current server would be lost to Callboard; close their tasks first/);
  assert.match(e.cb('config', 'set', 'tmux-server', 'work'), /tmux -L work/, 'setting the same server again is harmless');
});
