// A command Codex's automatic approval review rejected, read from the
// session's rollout, and what [stopped] and [writer-waiting] say of it. The
// lines are as Codex 0.177.4 and 0.179.0 wrote them, with other commands.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readOne } from '../src/agents.ts';
import { tick } from '../src/engine.ts';
import { nowMs } from '../src/clock.ts';
import { codexDenialLine, deniedText, newDenials, type Denials } from '../src/denials.ts';
import { q, run } from '../src/store.ts';
import { attention } from '../src/view.ts';
import type { Cleanup } from './helpers.ts';
import { stubWorld } from './stub-sessions.ts';

const RISK = (reason: string) => `This action was rejected due to unacceptable risk.\\nReason: ${reason}\\nDo not bypass this rejection through a workaround or indirect execution.`;
const LATE = 'The automatic permission approval review did not finish before its deadline. Do not assume the action is unsafe based on the timeout alone. You may retry once, or ask the user for guidance or explicit approval.';
/** What the script's output says of a rejected command: Rust's debug form of an error whose text is one too. */
const rejected = (why: string) => `Script error:\nexec_command failed: CreateProcess { message: "Rejected(\\"${why.replaceAll('\\n', '\\\\n').replaceAll('"', '\\\\\\"')}\\")" }`;

const line = (type: string, payload: object) => JSON.stringify({ timestamp: new Date(nowMs()).toISOString(), type, payload });
const starts = () => line('event_msg', { type: 'task_started', turn_id: 't' });
const exec = (id: string, input: string) => line('response_item', { type: 'custom_tool_call', status: 'completed', call_id: id, name: 'exec', input });
const wait = (id: string, cell: string) => line('response_item', { type: 'function_call', call_id: id, name: 'wait', arguments: JSON.stringify({ cell_id: cell, yield_time_ms: 60000 }) });
const output = (id: string, head: string, text: string, type = 'custom_tool_call_output') =>
  line('response_item', { type, call_id: id, output: [{ type: 'input_text', text: `${head}\nWall time 4.7 seconds\nOutput:\n` }, { type: 'input_text', text }] });
const run1 = (cmd: string) => `text(await tools.exec_command({cmd:${cmd},sandbox_permissions:"require_escalated",justification:"May I?"}))\n`;

const read = (...lines: string[]): Denials => {
  const s = newDenials();
  for (const l of lines) codexDenialLine(s, l);
  return s;
};
const said = (s: Denials) => s.denied && deniedText(s.denied);

test('a rejected command is named with the reason the review gave, and a review that ran out of time says so', () => {
  const close = exec('c1', run1('`gh pr close 7 --comment "done"`'));
  assert.equal(said(read(starts(), close, output('c1', 'Script failed', rejected(RISK('The briefing says "never" close.'))))),
    'Codex\'s approval review rejected a command in that turn, so it did not run: gh pr close 7 --comment "done". The reason it gave: The briefing says "never" close.');
  assert.equal(said(read(starts(), close, output('c1', 'Script failed', rejected(LATE)))),
    'Codex\'s approval review did not finish in time for a command in that turn, so it did not run: gh pr close 7 --comment "done".');
});

test('a command whose review took a while is rejected in the output of a later wait on its script', () => {
  const s = read(starts(), exec('c1', run1("'git push'")), output('c1', 'Script running with cell ID 28', ''), exec('c2', run1('"ls"')), output('c2', 'Script completed', 'x'),
    wait('w1', '28'), output('w1', 'Script running with cell ID 28', '', 'function_call_output'),
    wait('w2', '28'), output('w2', 'Script failed', rejected(LATE), 'function_call_output'));
  assert.match(said(s)!, /did not run: git push\.$/);
});

test('a script that ended takes no other script of the same command with it: the one that runs on is rejected later', () => {
  const s = read(starts(), exec('c1', run1('"git push"')), output('c1', 'Script running with cell ID 28', ''),
    exec('c2', run1('"git push"')), output('c2', 'Script completed', ''),
    wait('w1', '28'), output('w1', 'Script failed', rejected(LATE), 'function_call_output'));
  assert.match(said(s)!, /did not run: git push\.$/);
});

test('two commands that differ only past what is shown are two: one that ran does not stand for the other', () => {
  const long = `echo ${'x'.repeat(300)}`;
  const s = read(starts(), exec('c1', run1(`"${long} one"`)), output('c1', 'Script failed', rejected(LATE)), exec('c2', run1(`"${long} two"`)), output('c2', 'Script completed', ''));
  assert.match(said(s) ?? '', /did not run: echo x+…$/);
});

test('a command a script puts together is the script: its first part alone names nothing', () => {
  for (const [no, yes] of [['"git " + "push"', '"git " + "status"'], ['`git ${what}`', '`git ${other}`'], ['verb', 'verb2']] as const) {
    const denied = [starts(), exec('c1', run1(no)), output('c1', 'Script failed', rejected(LATE))];
    const shown = `did not run: text(await tools.exec_command({cmd:${no},`;
    assert.ok(said(read(...denied))!.includes(shown), said(read(...denied))!);
    assert.ok(said(read(...denied, exec('c2', run1(yes)), output('c2', 'Script completed', '')))?.includes(shown), `${yes} ran, and ${no} did not`);
  }
  // Beside a command that is named whole, one that is not leaves it open which was rejected.
  const two = 'await tools.exec_command({cmd:"ls"}); await tools.exec_command({cmd: "git " + verb})';
  assert.match(said(read(starts(), exec('c1', two), output('c1', 'Script failed', rejected(LATE))))!, /did not run: await tools/);
});

test('a script that names its command another way is quoted itself, shortened', () => {
  const s = read(starts(), exec('c1', `await eval(load('esc'))('git push',{why:"${'x'.repeat(400)}"})`), output('c1', 'Script failed', rejected(LATE)));
  const t = said(s)!;
  assert.match(t, /did not run: await eval\(load\('esc'\)\)\('git push'/);
  assert.ok(t.length < 350, t);
});

test('text that quotes a rejection is none; the same command run since, or a new turn, leaves none', () => {
  const quoted = rejected(RISK('No.'));
  assert.equal(said(read(starts(), exec('c1', run1('"cat notes"')), output('c1', 'Script completed', quoted))), null);
  assert.equal(said(read(starts(), exec('c1', run1('"cat notes"')), output('c1', 'Script failed', `grep: 1\n${quoted}`))), null);
  const denied = [starts(), exec('c1', run1('"git push"')), output('c1', 'Script failed', rejected(LATE))];
  assert.notEqual(said(read(...denied)), null);
  assert.notEqual(said(read(...denied, exec('c2', run1('"ls"')), output('c2', 'Script completed', ''))), null, 'another command');
  assert.equal(said(read(...denied, exec('c2', run1('"git push"')), output('c2', 'Script completed', ''))), null);
  assert.equal(said(read(...denied, starts())), null);
});

/** A solo task whose Codex worker stopped on its briefing, with what its rollout holds read as the watcher reads it. */
function stopped(t: Cleanup, ...lines: string[]): string {
  const w = stubWorld(t);
  const { db } = w;
  const at = () => new Date(nowMs()).toISOString();
  const log = join(w.profile, 's1.jsonl');
  writeFileSync(log, '');
  run(db, "INSERT INTO tasks (id, initiative_id, repo, branch, title, created_at) VALUES ('demo.1', 'demo', ?, 'feat/one', 'A chore', ?)", w.repo, at());
  run(db, `INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, profile, status, state, state_at, adapter_ref, adapter_tag, harness_session, verified)
    VALUES ('demo.1.worker', 'demo.1', 'worker', 'codex', ?, 'codex-worker', ?, 'running', 'idle', ?, 'r1', 'tag', 's1', 1)`, w.repo, w.profile, at());
  run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, harness_session, requested_at, started_at) VALUES (1, 'demo.1.worker', 'confirmed', 'r1', 's1', ?, ?)", at(), at());
  w.panes.set('r1', { launchId: 1, alive: true, screen: '❯', argv: [] });
  for (const l of lines) appendFileSync(log, `${l}\n`);
  readOne(db, q.latestLaunch(db, 'demo.1.worker')!, q.participant(db, 'demo.1.worker')!, { path: log, main: true });
  w.advance(1000);
  run(db, "INSERT INTO hook_events (spool_name, at, launch_id, participant_id, harness, event, session_id, payload) VALUES ('h1', ?, 1, 'demo.1.worker', 'codex', 'agent-turn-complete', 's1', ?)", at(), JSON.stringify({ nonces: ['[callboard launch L1]'] }));
  tick(w.c);
  w.advance(60 * 60_000);
  return attention(w.c).find((i) => i.kind === 'stopped')!.text;
}

test('[stopped] names the command that was rejected in the turn it stopped on', (t) => {
  const denied = [starts(), exec('c1', run1('`git push`')), output('c1', 'Script failed', rejected(RISK('Nobody asked for it.')))];
  assert.match(stopped(t, ...denied),
    /since it\. Codex's approval review rejected a command in that turn, so it did not run: git push\. The reason it gave: Nobody asked for it\. It may have asked something in its session/);
  assert.doesNotMatch(stopped(t, starts()), /approval review/);
});
