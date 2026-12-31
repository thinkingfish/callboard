// A briefing of a task in a stack: its points about the stack go to the
// author and the developer and never on the PR, and what may go there names no
// task that has no PR yet (docs/journal/2026-12-30-stack-briefings.md). No
// session starts.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { rows, type Seeded } from './helpers.ts';
import { type OverviewWorld, brief, overviewWorld } from './overviews.ts';

const STACK = '- **[stack]** This change caps the queue at ten, and demo.2 plans for hundreds.\n';
const OTHER = '- The retry has no limit: retry.ts:4.\n';
const points = (...items: string[]) => `## Where I disagree\n\n${items.join('')}`;

interface Asked { w: OverviewWorld; s: Seeded; b: number; qn: number }

/** demo.1 of two, converged, with a briefing, its text asked for, and the look at it clean. */
function asked(t: TestContext, text: string): Asked {
  const w = overviewWorld(t, 2);
  const s = w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  const b = brief(w, 'demo.1', text);
  const qn = s.askPrBody('## TL;DR\nRetries.\n').id;
  look(w, null);
  return { w, s, b, qn };
}

/** The look that waits ends: with these findings, or none. */
function look(w: OverviewWorld, findings: string | null): number {
  const k = rows<{ id: number; advisor: string }>(w.e, "SELECT id, advisor FROM advisor_checks WHERE purpose = 'look' AND status = 'waiting' ORDER BY id DESC LIMIT 1")[0]!;
  const file = join(w.e.dir, 'findings.md');
  if (findings !== null) writeFileSync(file, findings);
  const r = w.advisor(['advisor', 'checked', `K${k.id}`, ...(findings === null ? ['--none'] : ['--file', file])], k.advisor);
  assert.equal(r.status, 0, r.out);
  w.tick();
  return k.id;
}

/** The author answers the points, one line each. */
function settle(w: OverviewWorld, ...lines: string[]): void {
  const file = join(w.e.dir, 'settle.md');
  writeFileSync(file, `${lines.join('\n')}\n`);
  const r = w.e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'advisor', 'settle', '--task', 'demo.1', '--file', file);
  assert.equal(r.status, 0, r.out);
  w.tick();
}

const status = (w: OverviewWorld, qn: number) => rows<{ status: string }>(w.e, 'SELECT status FROM questions WHERE id = ?', qn)[0]!.status;
const comments = (w: OverviewWorld) => w.gh.comments(7).map((c) => c.body).join('\n');

test('a point about the stack goes to the author as any does, is shown to the developer, and is left out of the comment', (t) => {
  const { w, b, qn } = asked(t, points(STACK, OTHER));
  const sent = rows<{ prompt: string }>(w.e, "SELECT prompt FROM handoffs WHERE kind = 'advisor-points'")[0]!.prompt;
  assert.match(sent, new RegExp(`B${b}\\.1: \\*\\*\\[stack\\]\\*\\* This change caps`));
  assert.match(sent, /\[stack\] is about the other PRs of your stack/);
  settle(w, `B${b}.1 kept: demo.2 can raise it`, `B${b}.2 kept: the caller stops it`);
  assert.equal(status(w, qn), 'open');
  const shown = w.e.cb('briefing', 'show', 'demo.1');
  assert.match(shown, /caps the queue at ten[\s\S]*kept: demo\.2 can raise it/);
  const wouldPost = shown.slice(shown.indexOf('would post it'));
  assert.match(wouldPost, /The retry has no limit/);
  assert.doesNotMatch(wouldPost, /\[stack\]|queue at ten/);
  w.e.cb('answer', `Q${qn}`, '--approve', '--briefing', `B${b}`);
  w.tick();
  w.tick();
  assert.match(comments(w), /The retry has no limit/);
  assert.doesNotMatch(comments(w), /\[stack\]|queue at ten|demo\.2/);
});

test('with the other point fixed, the numbers still name the right ones, and nothing is left to post', (t) => {
  const { w, s, b, qn } = asked(t, points(STACK, OTHER));
  settle(w, `B${b}.1 kept: demo.2 can raise it`, `B${b}.2 fixed in text: it says so`);
  const next = s.askPrBody('## TL;DR\nRetries, without a limit.\n').id;
  look(w, null);
  assert.notEqual(next, qn);
  assert.equal(status(w, next), 'open');
  assert.match(w.e.cb('briefing', 'show', 'demo.1'), /caps the queue at ten/, 'the developer still reads it');
  const named = w.e.cbRaw({}, 'answer', `Q${next}`, '--approve', '--briefing', `B${b}`);
  assert.notEqual(named.status, 0);
  assert.match(named.out, /is about the stack, which is never posted; leave the flag out/);
  w.e.cb('answer', `Q${next}`, '--approve');
  w.tick();
  w.tick();
  assert.equal(comments(w), '');
});

test('a briefing with points about the stack alone is before the developer and posts nothing', (t) => {
  const { w, b, qn } = asked(t, points(STACK));
  settle(w, `B${b}.1 kept: demo.2 can raise it`);
  assert.equal(status(w, qn), 'open');
  assert.match(w.e.cb('attention'), /the advisor disagrees: "\[stack\] This change caps the queue/i);
  assert.doesNotMatch(w.e.cb('attention'), /--briefing/, 'nothing of it can be named for the PR');
  assert.match(w.e.cb('briefing', 'show', 'demo.1'), /kept here: [^\n]*about the stack/);
});

test('a point that comes after the 15 minutes, or after the approval, stays off the PR too', (t) => {
  const w = overviewWorld(t, 2);
  const s = w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  const qn = s.askPrBody('## TL;DR\nRetries.\n').id;
  w.later(16);
  assert.equal(status(w, qn), 'open', 'the wait is over');
  const b = brief(w, 'demo.1', points(STACK, OTHER));
  assert.match(w.e.cb('briefing', 'show', 'demo.1'), /caps the queue at ten/);
  w.e.cb('answer', `Q${qn}`, '--approve', '--briefing', `B${b}`);
  w.tick();
  w.tick();
  assert.match(comments(w), /The retry has no limit/);
  assert.doesNotMatch(comments(w), /\[stack\]|queue at ten/);
});

test('the second read may find one, which the developer reads and nothing posts', (t) => {
  const { w, s, b } = asked(t, points(OTHER));
  settle(w, `B${b}.1 fixed in text: it says so`);
  s.askPrBody('## TL;DR\nRetries, without a limit.\n');
  look(w, '- [stack] The text now says that no later PR adds a limit, and demo.2 does.\n');
  assert.match(w.e.cb('attention'), /It found 1 thing/);
  assert.match(w.e.cb('briefing', 'show', 'demo.1'), /no later PR adds a limit/);
  assert.equal(comments(w), '');
});

test('a briefing whose public part names a task with no PR yet is refused, and one in a [stack] point is not', (t) => {
  const w = overviewWorld(t, 2);
  w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  const b = rows<{ id: number; advisor: string }>(w.e, "SELECT id, advisor FROM briefings WHERE task_id = 'demo.1'")[0]!;
  const file = join(w.e.dir, 'briefing.md');
  const submit = (text: string) => {
    writeFileSync(file, text);
    return w.e.cbRaw({ CALLBOARD_PARTICIPANT: b.advisor }, 'briefing', 'submit', '--task', 'demo.1', '--file', file);
  };
  for (const [name, text] of [['demo.2', points('- The limit belongs in demo.2.\n')], ['feat/two', points('- See feat/two.\n')], ['Task 2', '## The bigger picture\n\nIt prepares task 2.\n']] as const) {
    const r = submit(text);
    assert.notEqual(r.status, 0, name);
    assert.match(r.out, new RegExp(`names ${name}, which has no PR yet`));
  }
  // After the name of a remote the repository has, and not after a folder's.
  w.e.git('remote', 'add', 'fork', join(w.e.dir, 'fork.git'));
  assert.match(submit(points('- See fork/feat/two.\n')).out, /names feat\/two, which has no PR yet/);
  // The pass checks it again, for a session that cannot read the database.
  assert.equal(rows(w.e, "SELECT 1 FROM briefings WHERE status = 'written'").length, 0);
  assert.equal(submit(points(STACK, OTHER, '- See src/feat/two.\n')).status, 0);
});

test('a briefing stored while a repository of the stack cannot be read holds a branch after any name, and lets other text through', (t) => {
  const w = overviewWorld(t, 2);
  w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  // demo.2 is in another repository.
  const [there, away] = [join(w.e.dir, 'other'), join(w.e.dir, 'other-away')];
  w.e.git('clone', '-q', w.e.repo, there);
  w.sql("UPDATE tasks SET repo = ? WHERE id = 'demo.2'", there);
  const b = rows<{ id: number; advisor: string }>(w.e, "SELECT id, advisor FROM briefings WHERE task_id = 'demo.1'")[0]!;
  const file = join(w.e.dir, 'briefing.md');
  const submit = (text: string) => {
    writeFileSync(file, text);
    return w.e.cbRaw({ CALLBOARD_PARTICIPANT: b.advisor }, 'briefing', 'submit', '--task', 'demo.1', '--file', file);
  };
  const stored = () => rows<{ text: string | null }>(w.e, "SELECT text FROM briefings WHERE task_id = 'demo.1' AND status = 'written'");
  // The command finds no such remote; by the pass there is one, and the repository is away.
  assert.equal(submit(points('- See fork/feat/two.\n')).status, 0);
  w.e.git('-C', there, 'remote', 'add', 'fork', join(w.e.dir, 'fork.git'));
  renameSync(there, away);
  w.tick();
  assert.deepEqual(stored(), []);
  assert.match(rows<{ reason: string }>(w.e, 'SELECT reason FROM rejected_signals').map((r) => r.reason).join('\n'), /names feat\/two, which has no PR yet/);
  renameSync(away, there);
  w.tick();
  assert.deepEqual(stored(), [], 'nor once the repository is back');
  renameSync(there, away);
  assert.equal(submit(points(OTHER)).status, 0);
  w.tick();
  assert.equal(stored().length, 1);
});

test('a one-word title of a task with no PR never reaches the comment', (t) => {
  const w = overviewWorld(t, 2);
  w.e.cb('task', 'title', 'demo.2', 'Moonbridge');
  const s = w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  const b = rows<{ id: number; advisor: string }>(w.e, "SELECT id, advisor FROM briefings WHERE task_id = 'demo.1'")[0]!;
  const file = join(w.e.dir, 'briefing.md');
  writeFileSync(file, '## The bigger picture\n\nThis prepares Moonbridge.\n');
  const r = w.e.cbRaw({ CALLBOARD_PARTICIPANT: b.advisor }, 'briefing', 'submit', '--task', 'demo.1', '--file', file);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /names Moonbridge, which has no PR yet/);
  brief(w, 'demo.1', '## Where I disagree\n\n- [stack] This prepares Moonbridge.\n\n## The bigger picture\n\nLater work can retry.\n');
  const qn = s.askPrBody('## TL;DR\nRetries.\n').id;
  look(w, null);
  settle(w, `B${b.id}.1 kept: it does`);
  assert.equal(status(w, qn), 'open');
  const shown = w.e.cb('briefing', 'show', 'demo.1');
  const offered = shown.slice(shown.indexOf('would post it'));
  assert.match(offered, /Later work can retry/);
  assert.doesNotMatch(offered, /Moonbridge/);
  w.e.cb('answer', `Q${qn}`, '--approve', '--briefing', `B${b.id}`);
  w.tick();
  w.tick();
  assert.match(comments(w), /Later work can retry/);
  assert.doesNotMatch(comments(w), /Moonbridge/);
});

test('a task in no stack has no point about one', (t) => {
  const w = overviewWorld(t, 1);
  w.converge(1, 'retry.ts', 'one\n');
  w.tick();
  const b = rows<{ advisor: string }>(w.e, "SELECT advisor FROM briefings WHERE task_id = 'demo.1'")[0]!;
  const file = join(w.e.dir, 'briefing.md');
  writeFileSync(file, points(STACK));
  const r = w.e.cbRaw({ CALLBOARD_PARTICIPANT: b.advisor }, 'briefing', 'submit', '--task', 'demo.1', '--file', file);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /demo\.1 is in no stack/);
});

test('the question for the PR text and the briefing give the place in the stack in a line, and how to open the overview', (t) => {
  const { w } = asked(t, points(OTHER));
  const decision = () => { const a = w.e.cb('attention'); return a.slice(a.indexOf('[decision]'), a.indexOf('[converged]')); };
  assert.match(w.e.cb('briefing', 'show', 'demo.1'), /^In the stack, 1 of 2: adds "Task of demo"; later "Task 2" \(not started\)\. The overview is not written yet: callboard stack show demo\.1$/m);
  settle(w, `B${rows<{ id: number }>(w.e, 'SELECT id FROM briefings')[0]!.id}.1 kept: the caller stops it`);
  assert.match(decision(), /In the stack, 1 of 2: [^\n]*callboard stack show demo\.1/);
});
