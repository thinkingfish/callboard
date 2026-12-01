// Briefings too long for the command line, and launches a delegate started.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, agentDid, atPrompt, basicInitiative, rows, setup, waitForScreen, type Env } from './helpers.ts';

interface L { id: number; participant_id: string; status: string; requested_by: string | null; requested_agent: string | null; adapter_ref: string }

const launches = (e: Env, participant: string) => rows<L>(e, 'SELECT * FROM launches WHERE participant_id = ? ORDER BY id', participant);
const status = (e: Env, id: string) => rows<{ status: string }>(e, 'SELECT status FROM participants WHERE id = ?', id)[0]?.status;

test('a 20 KB brief starts both roles: the author\'s first prompt names the file its briefing is in, and close removes it', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  // Over 20 KB, which tmux could not take on the command line; its last line shows the whole brief reached the file.
  const brief = `${Array.from({ length: 400 }, (_, i) => `Requirement ${i + 1}: keep every line of this brief in the briefing.`).join('\n')}\nEND OF BRIEF`;
  assert.ok(Buffer.byteLength(brief) > 20_000);
  const task = basicInitiative(e, { profileDir: prof, brief });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  const start = e.cb('start', task);
  assert.match(start, /demo\.1\.author: started/);
  assert.match(start, /demo\.1\.reviewer: started/);

  // The author's briefing carries the brief, so it goes in a file.
  const [author] = launches(e, `${task}.author`);
  const file = join(e.home, 'briefings', `L${author!.id}.md`);
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^You are the author on Callboard task demo\.1 /, 'the file holds the briefing itself, with no nonce');
  assert.ok(text.includes('END OF BRIEF'), 'the whole brief is in the file');
  assert.ok(text.includes('Who is talking to you:\n- A message that starts with [callboard …] comes from Callboard.'), 'a briefing read from a file still explains the tags');
  // The fake agent records the file its first prompt named before it reads it.
  await e.tickUntil('the author read its briefing file', () => agentDid(prof, 'briefing-file', { role: 'author', detail: file }));
  assert.match(e.cb('log', task), new RegExp(`L${author!.id} author fake .*requested by the developer; briefing \\(\\d+ bytes\\) in ${file.replaceAll('.', '\\.')}`));
  // A reviewer's briefing does not carry the brief: it stays short, and inline.
  const [reviewer] = launches(e, `${task}.reviewer`);
  assert.ok(!existsSync(join(e.home, 'briefings', `L${reviewer!.id}.md`)));
  assert.doesNotMatch(e.cb('log', task), new RegExp(`L${reviewer!.id} reviewer .*; briefing \\(`));

  // Each role works from the file: the review converges as with an inline briefing.
  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
  await e.tickUntil('both roles idle', () => rows(e, "SELECT 1 FROM participants WHERE task_id = ? AND status = 'running' AND state = 'idle'", task).length === 2);
  for (const role of ['author', 'reviewer']) await waitForScreen(e, rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM participants WHERE id = ?', `${task}.${role}`)[0]!.adapter_ref, `the ${role} at its prompt`, atPrompt);
  assert.match(e.cb('status'), /L\d+ confirmed, started by the developer/);

  const out = e.cb('close', task);
  assert.match(out, new RegExp(`briefing file of demo\\.1\\.author \\(L${author!.id}\\): removed ${file.replaceAll('.', '\\.')}`));
  assert.ok(!existsSync(file), 'close removed the briefing file with the temp files');
  assert.ok(!agentDid(prof, 'briefing-file', { role: 'reviewer' }));
});

test('a delegate retries and abandons launches it started, and is refused for the developer\'s', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: [{ match: 'You are the author', do: [{ gate: 'never' }] }] });
  basicInitiative(e, { profileDir: prof });
  // demo.2 waits for demo.1; once demo.1 is closed it is [ready], and the delegate may start it.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two', '--after', 'demo.1');
  e.cb('close', 'demo.1', '--abandon', '--reason', 'not needed');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  writeFileSync(join(prof, 'reviewer.fail'), 'error: model "bogus" is not available for this account');

  e.cb('plan', 'demo.2', '--template', 'fakepair', '--as', 'claude-lead');
  e.cb('start', 'demo.2', '--as', 'claude-lead');
  const [first] = launches(e, 'demo.2.reviewer');
  assert.equal(first!.requested_by, 'delegate');
  assert.equal(first!.requested_agent, 'claude-lead');
  assert.match(e.cb('log', 'demo.2'), new RegExp(`launch-requested\\s+L${first!.id} reviewer fake .*requested by claude-lead under delegation \\(ready\\)`));
  await e.tickUntil('the delegate\'s reviewer launch failed', () => status(e, 'demo.2.reviewer') === 'failed');
  assert.match(e.cb('status'), new RegExp(`L${first!.id} failed \\(.*\\), started by claude-lead under delegation \\(ready\\)`));
  // The failed launch is the delegate's to retry, so attention lists it as delegated, with the command.
  assert.match(e.cb('delegated'), /\[launch-failed\] Initiative demo · demo\.2[\s\S]*callboard retry demo\.2\.reviewer --as claude-lead/);
  assert.match(e.cbRaw({}, 'retry', 'demo.2.reviewer', '--force', '--as', 'claude-lead').out, /retry --force: starting past the memory gate stays the developer's/);

  rmSync(join(prof, 'reviewer.fail'));
  assert.match(e.cb('retry', 'demo.2.reviewer', '--as', 'claude-lead'), /demo\.2\.reviewer: started/);
  const second = launches(e, 'demo.2.reviewer').at(-1)!;
  assert.equal(second.requested_agent, 'claude-lead');
  assert.match(e.cb('log', 'demo.2'), /retry of demo\.2\.reviewer \(started .*\) by claude-lead under delegation \(ready\)/);
  // Its own launch, once it is running, it may also give up, and then retry.
  await e.tickUntil('the retried reviewer running', () => status(e, 'demo.2.reviewer') === 'running');
  assert.match(e.cb('launch', 'abandon', `L${second.id}`, '--as', 'claude-lead'), new RegExp(`L${second.id} abandoned`));
  assert.match(e.cb('log', 'demo.2'), new RegExp(`L${second.id} abandoned by claude-lead under delegation \\(ready\\); session stopped`));
  assert.match(e.cb('log', 'demo.2'), new RegExp(`abandon of L${second.id} by claude-lead under delegation \\(ready\\)`));
  assert.match(e.cb('retry', 'demo.2.reviewer', '--as', 'claude-lead'), /started/);
  const third = launches(e, 'demo.2.reviewer').at(-1)!;
  await e.tickUntil('the third reviewer launch running', () => status(e, 'demo.2.reviewer') === 'running');
  // Abandoning a launch a retry replaced would mark the running role failed: refused, for the delegate's own replacement...
  const stale = e.cbRaw({}, 'launch', 'abandon', `L${second.id}`, '--as', 'claude-lead');
  assert.equal(stale.status, 2, stale.out);
  assert.match(stale.out, new RegExp(`L${second.id} is not demo\\.2\\.reviewer's current launch: L${third.id} \\(confirmed\\) replaced it, so there is nothing to abandon`));
  assert.equal(status(e, 'demo.2.reviewer'), 'running');
  // ...and for the developer's: the developer gives L3 up and retries, and the delegate's launches are all history.
  e.cb('launch', 'abandon', `L${third.id}`);
  assert.match(e.cb('retry', 'demo.2.reviewer'), /started/);
  const fourth = launches(e, 'demo.2.reviewer').at(-1)!;
  assert.equal(fourth.requested_by, 'developer');
  await e.tickUntil('the developer\'s reviewer launch running', () => status(e, 'demo.2.reviewer') === 'running');
  for (const old of [first!, second, third]) {
    assert.match(e.cbRaw({}, 'launch', 'abandon', `L${old.id}`, '--as', 'claude-lead').out, new RegExp(`L${old.id} is not demo\\.2\\.reviewer's current launch: L${fourth.id}`));
  }
  assert.match(e.cbRaw({}, 'launch', 'abandon', `L${third.id}`).out, /is not demo\.2\.reviewer's current launch/, 'the developer is refused too');
  assert.match(e.cbRaw({}, 'retry', 'demo.2.reviewer', '--as', 'claude-lead').out, new RegExp(`L${fourth.id} was started by the developer, so it stays the developer's to retry`));
  assert.equal(status(e, 'demo.2.reviewer'), 'running', 'no refused abandon touched the running role');
  // Only the two abandons that ran are logged: the delegate's of the second launch, and the developer's of the third.
  assert.deepEqual(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'launch-abandoned' ORDER BY id").map((r) => r.detail.split(' by ')[0]),
    [`L${second.id} abandoned`, `L${third.id} abandoned`], 'a refused abandon logs nothing');

  // A task the developer started stays the developer's to retry, and to abandon.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/three', '--title', 'Three', '--after', 'demo.1');
  writeFileSync(join(prof, 'reviewer.fail'), 'error: model "bogus" is not available for this account');
  e.cb('plan', 'demo.3', '--template', 'fakepair');
  e.cb('start', 'demo.3');
  await e.tickUntil('the developer\'s reviewer launch failed', () => status(e, 'demo.3.reviewer') === 'failed');
  const dev = launches(e, 'demo.3.reviewer')[0]!;
  assert.equal(dev.requested_by, 'developer');
  assert.doesNotMatch(e.cb('delegated'), /demo\.3/);
  const refused = e.cbRaw({}, 'retry', 'demo.3.reviewer', '--as', 'claude-lead');
  assert.equal(refused.status, 2, refused.out);
  assert.match(refused.out, new RegExp(`retry: demo\\.3\\.reviewer's L${dev.id} was started by the developer, so it stays the developer's to retry`));
  assert.match(e.cbRaw({}, 'launch', 'abandon', `L${dev.id}`, '--as', 'claude-lead').out, new RegExp(`L${dev.id} was started by the developer, so it stays the developer's to abandon`));
  assert.equal(launches(e, 'demo.3.reviewer').length, 1, 'the refusal launched nothing');
  rmSync(join(prof, 'reviewer.fail'));
  assert.match(e.cb('retry', 'demo.3.reviewer'), /started/);
});
