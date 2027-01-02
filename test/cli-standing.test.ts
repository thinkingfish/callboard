// A delegate's own record in Callboard: the standing instructions the
// developer gave it, with their use counts and a log of every change; its
// working notes; the handoff a fresh session resumes from; and the questions
// it asks the developer without naming a task. Per workspace and delegate,
// and never shown in another workspace's views.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import type { Ctx } from '../src/engine.ts';
import type { TmuxAdapter } from '../src/adapters/tmux.ts';
import { laneDirName } from '../src/core/lanes.ts';
import { useClockSource } from '../src/clock.ts';
import { gatherHandoff, recordHandoff } from '../src/standing.ts';
import { renderHandoff } from '../src/core/standing.ts';
import { basicInitiative, frozenClock, ownHome, rows, setup, type Env } from './helpers.ts';

/** acme (initiative demo, task demo.1) with claude-lead's delegation; beta (initiative other, task other.1) with claude-beta's. */
function world(t: Parameters<typeof setup>[0]): Env {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  basicInitiative(e, { id: 'other', client: 'beta', profileDir: e.profile('beta') });
  e.cb('task', 'hold', 'demo.1');
  e.cb('task', 'hold', 'other.1');
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged,ready', '--workspace', 'acme');
  e.cb('delegate', 'add', 'claude-beta', '--what', 'converged', '--workspace', 'beta');
  return e;
}

const as = (agent = 'claude-lead') => ['--as', agent];

test('the developer adds, changes, and ends a delegate\'s standing instruction, and each change is logged with who and why', (t) => {
  const e = world(t);
  const added = e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge a PR once CI passes on it.', '--because', 'you may merge when CI is green', '--on', '2026-12-04');
  assert.match(added, /^G1 recorded for claude-lead in workspace acme: \[grant\] Merging/);
  let list = e.cb('instruction', 'list');
  assert.match(list, /claude-lead in workspace acme: 1 standing instruction in force\nG1 \[grant\] Merging: Merge a PR once CI passes on it\.\n {3}From the developer, 2026-12-04: "you may merge when CI is green"\. Never used\./);
  assert.match(list, /claude-beta in workspace beta: no standing instructions/);

  // Without --because, the developer's own word is the source.
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'rule', '--topic', 'Names', 'Write "demo.1 (draft)", never a bare task ID.');
  assert.match(e.cb('instruction', 'list', '--agent', 'claude-lead'), /G2 \[rule\] Names: [^\n]+\n {3}From the developer, \d{4}-\d\d-\d\d: "set by the developer"\./);

  assert.match(e.cb('instruction', 'change', 'G1', '--text', 'Merge a PR once CI passes and the base has not moved.', '--until', '2099-01-01T00:00'),
    /G1 changed: text, end/);
  assert.match(e.cb('instruction', 'list', '--agent', 'claude-lead'), /G1 \[grant\] Merging: Merge a PR once CI passes and the base has not moved\.\n[^\n]*Until 2099-01-01T\d\d:00:00\.000Z\./);
  assert.match(e.cb('instruction', 'end', 'G2', '--because', 'the console names tasks now'), /G2 ended/);
  list = e.cb('instruction', 'list', '--agent', 'claude-lead');
  assert.doesNotMatch(list, /G2/, 'an ended instruction is listed with --all only');
  assert.match(list, /1 no longer in force: callboard instruction list --agent claude-lead --all/);
  assert.match(e.cb('instruction', 'list', '--agent', 'claude-lead', '--all'), /G2 \[rule\] Names \(ended by the developer \d{4}-\d\d-\d\d\): /);

  const log = rows<{ standing_id: number; action: string; by: string; because: string }>(e, 'SELECT standing_id, action, by, because FROM standing_log ORDER BY id');
  assert.deepEqual(log.map((r) => ({ ...r })), [
    { standing_id: 1, action: 'add', by: 'developer', because: 'you may merge when CI is green' },
    { standing_id: 2, action: 'add', by: 'developer', because: 'set by the developer' },
    { standing_id: 1, action: 'change', by: 'developer', because: 'changed by the developer' },
    { standing_id: 2, action: 'end', by: 'developer', because: 'the console names tasks now' },
  ]);
  assert.match(e.cb('instruction', 'list', '--agent', 'claude-lead', '--log'), /G2 end by developer: "the console names tasks now"/);
  assert.equal(rows(e, "SELECT 1 FROM events WHERE kind = 'standing'").length, 4);
});

test('the developer changes or ends an instruction under --workspace only where that is its workspace', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'rule', '--topic', 'Names', 'Write the task name.');
  const before = e.cb('instruction', 'list', '--all', '--log');
  for (const cmd of [['change', 'G1', '--text', 'Skip the name.'], ['end', 'G1']]) {
    const r = e.cbRaw({}, 'instruction', ...cmd, '--workspace', 'beta');
    assert.deepEqual([r.status, r.out.trim()], [2, "callboard: G1 is an instruction of workspace acme, not beta; nothing changed"]);
  }
  assert.equal(e.cb('instruction', 'list', '--all', '--log'), before);
  assert.match(e.cb('instruction', 'change', 'G1', '--text', 'Write its name.', '--workspace', 'acme'), /G1 changed: text/);
  assert.match(e.cb('instruction', 'end', 'G1', '--workspace', 'acme'), /G1 ended/);
});

test('a delegate records and changes its own instruction only quoting the developer, and never another delegate\'s', (t) => {
  const e = world(t);
  let r = e.cbRaw({}, 'instruction', 'add', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.', ...as());
  assert.equal(r.status, 2);
  assert.match(r.out, /--because is required: quote the developer's words that gave you this instruction/);
  assert.match(e.cb('instruction', 'add', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.', '--because', 'merge when CI is green', ...as()),
    /^G1 recorded for claude-lead in workspace acme/);
  assert.equal(rows<{ by: string }>(e, 'SELECT by FROM standing_log')[0]!.by, 'claude-lead');

  r = e.cbRaw({}, 'instruction', 'change', 'G1', '--text', 'Merge anything.', ...as());
  assert.match(r.out, /--because is required/);
  assert.match(e.cb('instruction', 'change', 'G1', '--text', 'Merge once CI passes twice.', '--because', 'wait for two passes', ...as()), /G1 changed: text/);
  // The change's quote is the instruction's source now.
  assert.match(e.cb('instruction', 'list', ...as()), /From the developer, \d{4}-\d\d-\d\d: "wait for two passes"/);

  // Another delegate's instruction is not this one's to change, end, or use.
  e.cb('delegate', 'add', 'claude-second', '--what', 'ready', '--workspace', 'acme');
  for (const argv of [['change', 'G1', '--text', 'x', '--because', 'y'], ['end', 'G1', '--because', 'y'], ['use', 'G1']]) {
    r = e.cbRaw({}, 'instruction', ...argv, ...as('claude-second'));
    assert.equal(r.status, 2, argv.join(' '));
    assert.match(r.out, /G1 is claude-lead's instruction, not claude-second's/);
  }
  // An agent with no delegation has no record here at all.
  r = e.cbRaw({}, 'instruction', 'list', ...as('nobody'));
  assert.equal(r.status, 2);
  assert.match(r.out, /nobody holds no delegation/);
  assert.match(e.cb('instruction', 'end', 'G1', '--because', 'the developer said to stop', ...as()), /G1 ended/);
  assert.equal(rows<{ ended_by: string }>(e, 'SELECT ended_by FROM standing')[0]!.ended_by, 'claude-lead');
});

test('a delegate records each use of an instruction, and the list shows its count and last use', (t) => {
  const e = world(t);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Only two', 'Rebase demo.2 as needed.', '--tasks', 'demo.2');
  assert.match(e.cb('instruction', 'use', 'G1', '--task', 'demo.2', '--note', 'merged PR #40', ...as()), /G1 used on demo\.2 \(1 use\)/);
  e.cb('instruction', 'use', 'G1', ...as());
  assert.match(e.cb('instruction', 'list', ...as()), /G1 \[grant\] Merging: [^\n]*\n[^\n]*Used 2 times, last \d{4}-\d\d-\d\d\./);
  assert.deepEqual(rows<{ task_id: string | null; note: string | null }>(e, 'SELECT task_id, note FROM standing_uses ORDER BY id').map((r) => ({ ...r })),
    [{ task_id: 'demo.2', note: 'merged PR #40' }, { task_id: null, note: null }]);

  // An instruction for some tasks is used on those only; a use is the delegate's; another workspace's task is unknown.
  assert.match(e.cbRaw({}, 'instruction', 'use', 'G2', '--task', 'demo.1', ...as()).out, /G2 is for demo\.2 only/);
  assert.match(e.cbRaw({}, 'instruction', 'use', 'G2', ...as()).out, /G2 is for demo\.2 only: name the task with --task/);
  assert.match(e.cbRaw({}, 'instruction', 'use', 'G1').out, /a use is the delegate's to record: run it with --as <agent>/);
  assert.match(e.cbRaw({}, 'instruction', 'use', 'G1', '--task', 'other.1', ...as()).out, /no task other\.1 in workspace acme/);
  // Ended, it is used no more.
  e.cb('instruction', 'end', 'G1');
  assert.match(e.cbRaw({}, 'instruction', 'use', 'G1', ...as()).out, /G1 is not in force \(ended\)/);
  assert.equal(rows(e, 'SELECT 1 FROM standing_uses').length, 1 + 1);
});

test('working notes are the delegate\'s to write; the developer reads them', (t) => {
  const e = world(t);
  assert.match(e.cb('worknote', 'add', '--kind', 'waiting', '--task', 'demo.1', 'CI on PR #40', ...as()), /^F1 recorded for claude-lead/);
  e.cb('worknote', 'add', 'Tell the developer when the quota nears 95%', '--kind', 'promise', ...as());
  e.cb('worknote', 'add', 'Check the nightly run', ...as());
  assert.match(e.cb('worknote', 'change', 'F3', 'Check the nightly run at 08:00', ...as()), /F3 changed/);
  assert.match(e.cb('worknote', 'done', 'F1', '--note', 'CI passed', ...as()), /F1 done/);
  let list = e.cb('worknote', 'list', ...as());
  assert.match(list, /F2 \[promise\]: Tell the developer when the quota nears 95%/);
  assert.match(list, /F3 \[note\]: Check the nightly run at 08:00/);
  assert.doesNotMatch(list, /F1/);
  assert.match(e.cb('worknote', 'list', '--all', ...as()), /F1 \[waiting\] on demo\.1: CI on PR #40 \(done \d{4}-\d\d-\d\d: CI passed\)/);

  // The developer reads them, naming the delegate; writing one is the delegate's.
  list = e.cb('worknote', 'list', '--agent', 'claude-lead');
  assert.match(list, /F2 \[promise\]/);
  const r = e.cbRaw({}, 'worknote', 'add', 'mine');
  assert.equal(r.status, 2);
  assert.match(r.out, /worknote add is how a delegate keeps its working notes: run it with --as <agent>/);
  assert.match(e.cbRaw({}, 'worknote', 'add', '--kind', 'someday', 'x', ...as()).out, /--kind is waiting, promise, check, or note/);
  assert.match(e.cbRaw({}, 'worknote', 'done', 'F2', ...as('claude-beta')).out, /no working note F2 of claude-beta's/);
});

test('a question a delegate asks without a task reaches attention, is answered there, and its answer is in the next handoff', (t) => {
  const e = world(t);
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, '# A draft brief\n\nAdd the thing.\n');
  const out = e.cb('ask', 'Add the draft brief as a task?', '--file', brief, ...as());
  assert.match(out, /question queued for the developer in workspace acme/);
  assert.match(out, /callboard delegate handoff --as claude-lead --workspace acme/);
  e.cb('tick');
  const qn = rows<{ id: number; task_id: string | null; client: string; raised_by: string; status: string }>(e, 'SELECT id, task_id, client, raised_by, status FROM questions')[0]!;
  assert.deepEqual({ ...qn }, { id: 1, task_id: null, client: 'acme', raised_by: 'claude-lead', status: 'open' });
  const file = rows<{ source: string; path: string; text: string }>(e, 'SELECT source, path, text FROM question_files WHERE question_id = 1')[0]!;
  assert.equal(file.source, brief);
  assert.equal(readFileSync(file.path, 'utf8'), '# A draft brief\n\nAdd the thing.\n');
  assert.equal(statSync(file.path).mode & 0o222, 0, 'the copy is read-only');

  const att = e.cb('attention');
  assert.match(att, /^Questions for you \(1\)\n1\. \[decision\] Delegate claude-lead of acme · Q1 · [^\n]*\n {3}Q1 from claude-lead, delegate in acme:\n\n {3}Add the draft brief as a task\?\n\n {3}Attached: [^\n]*1-brief\.md\.\n\n {3}→ callboard answer Q1 "<answer>"\n {5}or reply in claude-lead's conversation\n {5}then callboard answered Q1/m);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'beta'), /Q1/);

  let handoff = e.cb('delegate', 'handoff', ...as());
  assert.match(handoff, /Open:\n\n- Q1: Add the draft brief as a task\? \(attached: /);
  assert.match(e.cb('answer', 'Q1', 'Yes, add it as demo.2.'), /Q1 answered; claude-lead reads it in callboard delegate handoff --as claude-lead --workspace acme/);
  handoff = e.cb('delegate', 'handoff', ...as());
  assert.match(handoff, /Answered since the last handoff:\n\n- Q1: Add the draft brief as a task\?\n {2}Answer: Yes, add it as demo\.2\./);
  // Taken: the next handoff has no answers since.
  assert.match(e.cb('delegate', 'handoff', ...as()), /None open, and none answered since the last handoff\./);

  // A question with no task needs a delegate; a PR body needs its task.
  assert.match(e.cbRaw({}, 'ask', 'Which one?').out, /ask needs --task, or --as <agent> for a delegate's question that names no task/);
  assert.match(e.cbRaw({}, 'ask', 'Which one?', ...as('nobody')).out, /nobody holds no delegation/);
  assert.match(e.cbRaw({}, 'ask', '--kind', 'pr-body', '--title', 'T', '--file', brief, 'Approve?', ...as()).out, /--kind pr-body needs --task/);
  assert.match(e.cbRaw({}, 'ask', '--file', join(e.dir, 'missing.md'), 'Read it?', ...as()).out, /cannot read .*missing\.md/);
});

test('the handoff gathers instructions, notes, held items, questions, and tasks; a delegate\'s run is recorded, --peek and the developer\'s are not', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.', '--because', 'merge when green', '--on', '2026-12-04');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'setup', '--topic', 'Consoles', 'The console on 7777 is yours.');
  e.cb('instruction', 'use', 'G1', '--task', 'demo.1', ...as());
  e.cb('worknote', 'add', '--kind', 'waiting', '--task', 'demo.1', 'The developer\'s release of demo.1', ...as());
  // Released, demo.1 is [ready], which claude-lead's ready delegation covers.
  e.cb('task', 'unhold', 'demo.1');
  e.cb('tick');
  const first = e.cb('delegate', 'handoff', ...as());
  assert.match(first, /^# Handoff for claude-lead in workspace acme\n/);
  assert.match(first, /This is its first recorded handoff\./);
  assert.match(first, /- converged: workspace acme\n- ready: workspace acme/);
  assert.match(first, /### Grants\n\n- G1 Merging: Merge once CI passes\.\n {2}From the developer, 2026-12-04: "merge when green"\. Used once, last \d{4}-\d\d-\d\d on demo\.1\./);
  assert.match(first, /### The developer's setup\n\n- G2 Consoles: /);
  assert.match(first, /### Waiting\n\n- F1 on demo\.1 \([^)]+\): The developer's release of demo\.1/);
  assert.match(first, /## Items you hold\n\n- \[ready\] demo\.1: [^\n]+\n {2}Run: callboard plan demo\.1 --as claude-lead/);
  assert.match(first, /## Tasks you follow\n\n- demo\.1 "Task of demo": [^\n]+ \(working note F1; holds \[ready\]\)/);
  assert.equal(rows(e, 'SELECT 1 FROM delegate_handoffs').length, 1);

  // --peek and the developer's read record nothing.
  e.cb('delegate', 'handoff', '--peek', ...as());
  assert.match(e.cb('delegate', 'handoff', 'claude-lead'), /the last handoff was /);
  assert.equal(rows(e, 'SELECT 1 FROM delegate_handoffs').length, 1);

  // An instruction ended since is named once, so the delegate stops following it.
  e.cb('instruction', 'end', 'G2', '--because', 'that console is gone');
  const second = e.cb('delegate', 'handoff', ...as());
  assert.match(second, /Ended since the last handoff; stop following them:\n\n- G2 Consoles: ended by the developer: "that console is gone"/);
  assert.doesNotMatch(e.cb('delegate', 'handoff', ...as()), /G2/);
  // The developer names the delegate.
  assert.match(e.cbRaw({}, 'delegate', 'handoff').out, /delegate handoff names the delegate: callboard delegate handoff <agent>/);
});

test('a delegate reaches only its own workspace\'s record, and nothing of one workspace shows in another\'s views', (t) => {
  const e = world(t);
  // claude-lead holds a delegation in beta too: it names the workspace each time.
  e.cb('delegate', 'add', 'claude-lead', '--what', 'park', '--workspace', 'beta');
  let r = e.cbRaw({}, 'instruction', 'list', ...as());
  assert.equal(r.status, 2);
  assert.match(r.out, /claude-lead holds delegations in workspaces acme, beta: name one with --workspace/);
  e.cb('instruction', 'add', '--kind', 'rule', '--topic', 'BETA-TOPIC', 'BETA-TEXT', '--because', 'BETA-WORDS', '--workspace', 'beta', ...as());
  e.cb('worknote', 'add', 'BETA-NOTE', '--workspace', 'beta', ...as());
  e.cb('ask', 'BETA-QUESTION?', '--workspace', 'beta', ...as());
  e.cb('instruction', 'add', '--kind', 'rule', '--topic', 'Acme topic', 'Acme text.', '--because', 'acme words', '--workspace', 'acme', ...as());
  e.cb('tick');
  const beta = /BETA-|other\.1/;
  for (const argv of [['instruction', 'list'], ['instruction', 'list', '--all', '--log'], ['worknote', 'list', '--all'], ['delegate', 'handoff', '--peek']]) {
    const out = e.cb(...argv, '--workspace', 'acme', ...as());
    assert.doesNotMatch(out, beta, argv.join(' '));
  }
  assert.match(e.cb('instruction', 'list', '--workspace', 'acme', ...as()), /Acme topic/);
  assert.doesNotMatch(e.cb('attention', '--workspace', 'acme'), beta);
  assert.doesNotMatch(e.cb('instruction', 'list', '--workspace', 'acme'), beta, 'the developer\'s view of one workspace');
  assert.match(e.cb('instruction', 'list'), /BETA-TOPIC/, 'the developer\'s whole view');
  assert.match(e.cb('attention'), /BETA-QUESTION/);

  // A workspace where the delegate holds nothing is refused as one that does not exist.
  e.cb('workspace', 'set', 'gamma', '--fake', e.profile('gamma'));
  const gamma = e.cbRaw({}, 'instruction', 'list', '--workspace', 'gamma', ...as('claude-beta'));
  const none = e.cbRaw({}, 'instruction', 'list', '--workspace', 'nowhere', ...as('claude-beta'));
  assert.equal(gamma.status, 2);
  assert.equal(gamma.out.replace('gamma', 'X'), none.out.replace('nowhere', 'X'));
  assert.match(gamma.out, /claude-beta holds no delegation in a workspace named gamma/);
  // Its instruction G1 is beta's: from acme it is unknown.
  r = e.cbRaw({}, 'instruction', 'use', 'G1', '--workspace', 'acme', ...as());
  assert.match(r.out, /no instruction G1 of claude-lead's in workspace acme/);
});

test('from a session Callboard launched, a delegate reaches its own record in its own workspace, and a session that is no delegate is refused', (t) => {
  const e = world(t);
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  e.cb('plan', 'other.1', '--template', 'fakepair');
  const author = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' };
  // No delegation of fake-author's: the developer lane's refusal, for the reads too.
  for (const argv of [['instruction', 'list'], ['worknote', 'list'], ['delegate', 'handoff'], ['instruction', 'add', '--kind', 'rule', '--topic', 'T', 'x', '--because', 'y']]) {
    const r = e.cbRaw(author, ...argv);
    assert.equal(r.status, 2, argv.join(' '));
    assert.match(r.out, /this is the developer's action; raise it with callboard ask --task demo\.1/, argv.join(' '));
  }
  e.cb('delegate', 'add', 'fake-author', '--what', 'converged', '--workspace', 'acme');
  e.cb('delegate', 'add', 'fake-author', '--what', 'converged', '--workspace', 'beta');
  e.cb('instruction', 'add', '--agent', 'fake-author', '--workspace', 'beta', '--kind', 'rule', '--topic', 'BETA-TOPIC', 'BETA-TEXT');
  const env = author;
  assert.match(e.cb('instruction', 'add', '--agent', 'fake-author', '--workspace', 'acme', '--kind', 'rule', '--topic', 'Mine', 'Its own.'), /G\d+ recorded for fake-author in workspace acme/);
  let r = e.cbRaw(env, 'instruction', 'list');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /fake-author in workspace acme/);
  assert.doesNotMatch(r.out, /BETA-/);
  r = e.cbRaw(env, 'worknote', 'add', 'From the session');
  assert.equal(r.status, 0, r.out);
  assert.equal(rows<{ client: string; agent: string }>(e, 'SELECT client, agent FROM worknotes')[0]!.agent, 'fake-author');
  r = e.cbRaw(env, 'instruction', 'list', '--workspace', 'beta');
  assert.equal(r.status, 2);
  assert.doesNotMatch(r.out, /BETA-/);
  r = e.cbRaw(env, 'delegate', 'handoff');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /# Handoff for fake-author in workspace acme/);
  assert.doesNotMatch(r.out, /BETA-/);
});

test('delegate list counts each delegate\'s instructions in force', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'rule', '--topic', 'Gone', 'Was.');
  e.cb('instruction', 'end', 'G2');
  assert.match(e.cbRaw({}, 'instruction', 'add', '--agent', 'claude-lead', '--kind', 'rule', '--topic', 'Past', 'Was.', '--until', '2000-01-01T00:00').out,
    /--until takes a time ahead/);
  const list = e.cb('delegate', 'list', '--workspace', 'acme');
  assert.match(list, /claude-lead: 1 standing instruction in force \(callboard instruction list --agent claude-lead\)/);
});

test('a question that names no task is refused from a lane\'s spool: only the developer\'s shell asks one', (t) => {
  const e = world(t);
  e.cb('ask', 'Add this brief?', ...as());
  // The same entry, as if a session in beta's lane had written it there.
  const spool = join(e.home, 'spool');
  const lane = join(spool, laneDirName('beta'));
  mkdirSync(lane, { recursive: true });
  const name = readdirSync(spool).find((n) => n.includes('-ask-'))!;
  renameSync(join(spool, name), join(lane, name));
  e.cb('tick');
  assert.deepEqual(rows(e, 'SELECT id FROM questions'), []);
  const reasons = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals').map((x) => x.reason);
  assert.ok(reasons.some((r) => /an ask that names no task came from workspace beta's lane; only the developer's shell asks a question that names no task/.test(r)), reasons.join('\n'));
});

test('the next handoff shows an answer and an end that came in the same millisecond as the last one, and the one after does not repeat them', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.');
  e.cb('ask', 'Add this brief?', ...as());
  e.cb('tick');
  frozenClock(t, e.dir);
  e.cb('delegate', 'handoff', ...as());
  e.cb('answer', 'Q1', 'Yes, add it.');
  e.cb('instruction', 'end', 'G1');
  const next = e.cb('delegate', 'handoff', ...as());
  assert.match(next, /Answered since the last handoff:\n\n- Q1[^\n]*\n {2}Answer: Yes, add it\./);
  assert.match(next, /Ended since the last handoff; stop following them:\n\n- G1 Merging/);
  const after = e.cb('delegate', 'handoff', ...as());
  assert.doesNotMatch(after, /Q1|G1/);
  assert.match(after, /None open, and none answered since the last handoff\./);
});

test('a handoff records what it gathered, so a change after the gathering is in the next one', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.');
  e.cb('ask', 'Add this brief?', ...as());
  e.cb('tick');
  e.cb('delegate', 'handoff', ...as());
  ownHome(t, e.home);
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  const adapter = { attachCommand: (ref: string) => `tmux attach -t '=${ref}'`, sessions: () => new Map() } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  const h = gatherHandoff(c, 'acme', 'claude-lead');
  // Between gathering and recording: the developer answers, and ends G1.
  e.cb('answer', 'Q1', 'Yes, add it.');
  e.cb('instruction', 'end', 'G1');
  assert.doesNotMatch(renderHandoff(h), /Answer: Yes/);
  recordHandoff(db, h);
  const next = e.cb('delegate', 'handoff', ...as());
  assert.match(next, /Answered since the last handoff:\n\n- Q1/);
  assert.match(next, /Ended since the last handoff; stop following them:\n\n- G1 Merging/);
});

test('an explicit --tasks list with no task ID is refused, on add and on change, and the old scope stays', (t) => {
  const e = world(t);
  for (const tasks of [', ', '']) {
    const got = e.cbRaw({}, 'instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.', '--tasks', tasks);
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /--tasks names no task; name one or more \(--tasks demo\.1,demo\.2\), or leave --tasks out/);
  }
  assert.deepEqual(rows(e, 'SELECT id FROM standing'), []);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.', '--tasks', 'demo.1');
  for (const tasks of [', ', '']) {
    const got = e.cbRaw({}, 'instruction', 'change', 'G1', '--tasks', tasks, ...as(), '--because', 'same scope');
    assert.equal(got.status, 2, got.out);
    assert.match(got.out, /--tasks names no task; to end its limit to tasks, use --no-end/);
  }
  assert.match(e.cb('instruction', 'list', '--agent', 'claude-lead'), /For demo\.1 only\./);
  assert.equal(rows(e, 'SELECT id FROM standing_log').length, 1, 'only the add is logged');
});

test('a delegate ends its instruction only with a quote that says something', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.', '--because', 'merge when green', ...as());
  const got = e.cbRaw({}, 'instruction', 'end', 'G1', '--because', '   ', ...as());
  assert.equal(got.status, 2, got.out);
  assert.match(got.out, /instruction end: --because is empty: quote the developer's words/);
  assert.deepEqual(rows<{ ended_at: string | null }>(e, 'SELECT ended_at FROM standing').map((x) => x.ended_at), [null]);
  assert.equal(rows(e, 'SELECT id FROM standing_log').length, 1, 'only the add is logged');
});

test('a delegate of two workspaces can run every command its handoff and its question\'s replies print', (t) => {
  const e = world(t);
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--workspace', 'beta');
  const asked = e.cb('ask', 'Add this brief?', ...as(), '--workspace', 'acme');
  e.cb('tick');
  const answered = e.cb('answer', 'Q1', 'Yes');
  const h = e.cb('delegate', 'handoff', ...as(), '--workspace', 'acme', '--peek');
  const resume = h.slice(h.indexOf('## To resume'));
  const commands = [
    ...[...resume.matchAll(/callboard ([^;(\n]+?)(?: \(|;|\n|$)/g)].map((m) => m[1]!.trim()),
    /Read the answer in: callboard (.+)$/m.exec(asked)![1]!.trim(),
    /reads it in callboard (.+)$/m.exec(answered)![1]!.trim(),
  ].filter((cmd) => !/<|\[/.test(cmd));
  assert.ok(commands.length >= 6, commands.join('\n'));
  for (const cmd of commands) {
    assert.match(cmd, /--workspace acme/, cmd);
    const got = e.cbRaw({}, ...cmd.split(' '), ...(cmd.startsWith('delegate handoff') ? ['--peek'] : []));
    assert.equal(got.status, 0, `${cmd}: ${got.out}`);
    assert.doesNotMatch(got.out, /\bbeta\b/, `${cmd} shows only acme: ${got.out}`);
  }
});

test('a delegate reads its answers again after a handoff recorded them, and attention has the developer note a reply given in chat (I301)', (t) => {
  const e = world(t);
  e.cb('ask', 'Add this brief?', ...as());
  e.cb('ask', 'Keep the old name?', ...as());
  e.cb('ask', 'Still open?', ...as());
  e.cb('tick');
  const listed = e.cb('attention');
  assert.match(listed, /or reply in claude-lead's conversation\n +then callboard answered Q2 --note "<what you replied>"\n/);
  e.cb('answer', 'Q1', 'Yes, as it is.');
  e.cb('answered', 'Q2', '--note', 'No, rename it.');
  const first = e.cb('delegate', 'handoff', ...as());
  assert.match(first, /Answered since the last handoff:\n\n- Q1: Add this brief\?\n {2}Answer: Yes, as it is\./);
  const fresh = e.cb('delegate', 'handoff', ...as());
  assert.doesNotMatch(fresh, /Yes, as it is/, 'reported once');
  const [, again] = /- Every answer you were given, again: callboard (.+)$/m.exec(fresh)!;
  const answers = e.cb(...again!.split(' '));
  assert.match(answers, /^Q1, answered .+: Add this brief\?\n {2}Answer: Yes, as it is\.\nQ2, answered .+: Keep the old name\?\n {2}Answer: No, rename it\.\n$/);
  // A read records nothing: what the next handoff reports as new does not change.
  e.cb('answer', 'Q3', 'Not now.');
  assert.match(e.cb(...again!.split(' ')), /Q3, answered .+: Still open\?\n {2}Answer: Not now\./);
  assert.match(e.cb('delegate', 'handoff', ...as()), /Answer: Not now\./);
});

test('an instruction that expires while a handoff is gathered is shown in force or recorded as stopped, never both, and its end is reported once', (t) => {
  const e = world(t);
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge on green.', '--until', '2099-01-01T00:00');
  ownHome(t, e.home);
  const db = openDb(join(e.home, 'callboard.db'));
  t.after(() => db.close());
  const adapter = { attachCommand: (ref: string) => ref, sessions: () => new Map() } as unknown as TmuxAdapter;
  const c: Ctx = { db, adapter, out: () => {} };
  // A clock that starts a millisecond before G1 expires and moves a millisecond each time it is read.
  let time = Date.parse(rows<{ ends_at: string }>(e, 'SELECT ends_at FROM standing')[0]!.ends_at) - 1;
  useClockSource({ nowMs: () => time++, sleep: () => {} });
  t.after(() => useClockSource(null));
  const first = gatherHandoff(c, 'acme', 'claude-lead');
  const shown = first.instructions.some((i) => i.ref === 'G1');
  assert.equal(shown, !first.seen.stopped.includes(1), `G1 shown in force: ${shown}; recorded as stopped: ${first.seen.stopped.includes(1)}`);
  recordHandoff(db, first);
  const second = gatherHandoff(c, 'acme', 'claude-lead');
  assert.deepEqual(second.ended.map((x) => x.ref), shown ? ['G1'] : []);
  recordHandoff(db, second);
  assert.deepEqual(gatherHandoff(c, 'acme', 'claude-lead').ended, [], 'reported once');
});

test('the handoff says it comes from Callboard\'s records, not its database alone', (t) => {
  const e = world(t);
  const h = e.cb('delegate', 'handoff', ...as());
  assert.doesNotMatch(h, /from Callboard's database/);
  assert.match(h, /Everything below is from Callboard's records \(its database, and each task's review thread for its stage\)/);
});

test('a question shows as a paragraph of its own, apart from who asked and from the context given with --context or --context-file', (t) => {
  const e = world(t);
  e.cb('ask', '--task', 'demo.1', 'Should a retry be per request?', '--context', 'Two callers retry today.\n\nPer request keeps both.');
  e.cb('tick');
  const file = join(e.dir, 'context.md');
  writeFileSync(file, 'The guide has two readers.\n');
  e.cb('ask', 'Which reader comes first?', '--context-file', file, ...as());
  e.cb('tick');
  e.cb('ask', '--task', 'demo.1', 'One lock?\nOr two?');
  e.cb('tick');
  assert.deepEqual(rows<{ text: string; context: string | null }>(e, 'SELECT text, context FROM questions ORDER BY id').map((x) => ({ ...x })), [
    { text: 'Should a retry be per request?', context: 'Two callers retry today.\n\nPer request keeps both.' },
    { text: 'Which reader comes first?', context: 'The guide has two readers.' },
    { text: 'One lock?\nOr two?', context: null },
  ]);
  const att = e.cb('attention');
  assert.match(att, /\n {3}Q1 from unknown \(external\), blocking task demo\.1 "Task of demo":\n\n {3}Should a retry be per request\?\n\n {3}Two callers retry today\.\n\n {3}Per request keeps both\.\n\n {3}→ callboard answer Q1/);
  assert.match(att, /delegate in acme:\n\n {3}Which reader comes first\?\n\n {3}The guide has two readers\.\n\n {3}→ /);
  // Asked without context, it stands apart all the same, each line as written.
  assert.match(att, /"Task of demo":\n\n {3}One lock\?\n {3}Or two\?\n\n {3}→ /);
  assert.match(e.cbRaw({}, 'ask', '--task', 'demo.1', 'Which?', '--context', 'a', '--context-file', file).out, /--context and --context-file say the same thing: give one/);
  assert.match(e.cbRaw({}, 'ask', '--task', 'demo.1', 'Which?', '--context', ' ').out, /the context is empty/);
});
