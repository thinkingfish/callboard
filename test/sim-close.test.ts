// Closing and reopening in the simulator (invariant 5, test/sim/closing.ts):
// named scenarios, each of a bug that was fixed or found here. Every invariant
// is checked after each event; a scenario drives the run itself
// (test/sim/drive.ts) and also asserts what the developer sees. Seeds are in
// test/sim-close-seeds.test.ts;
// npm run sim -- --closing --seeds N explores more.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { all, one } from '../src/store.ts';
import type { ClosingConfig } from './sim/closing.ts';
import { Drive } from './sim/drive.ts';
import { typedHold } from './sim/invariants.ts';
import { knownIssue } from './sim/known.ts';
import type { Role } from './sim/harness.ts';
import type { Ev } from './sim/scheduler.ts';

const ownTurn = (who: Role): Ev[] => [{ k: 'own-turn', who }, { k: 'actor', who }];
const worktree = (d: Drive, who: Role) => d.w.actorOf(who)!.cwd;
const idle = (d: Drive) => (['author', 'reviewer'] as const).every((who) => d.status(who).state === 'idle' && !d.w.actorOf(who)!.busy);
const waitsOnAuthor = /Callboard closes demo\.1 once nothing waits on its close: it waits on demo\.1\.author \(claude-author\) to be ready for \/exit: [^.;]+\. → nothing: Callboard closes it once that ends \(callboard close demo\.1 says what closing it now would take\)/;

/** The sessions finish their turns, over as many passes as Callboard has prompts for them (the PR body's goes at once), and Callboard has seen both idle. */
function settled(d: Drive): Drive {
  for (let i = 0; i < 8 && !idle(d); i++) {
    for (const who of ['author', 'reviewer'] as const) d.finishTurn(who);
    d.tick();
  }
  assert.ok(idle(d), 'both sessions idle');
  return d;
}

/** The review converged, and both sessions are idle at their prompts. */
function converged(t: TestContext, closing: Partial<ClosingConfig> = {}): Drive {
  const d = new Drive(t, { closing });
  d.until('the review to converge', () => d.w.snapshot()?.prediction.next === 'converged');
  return settled(d);
}

/** The task's PR opened and merged; the watcher has seen it, and the author, told of it, works on its turn. */
function merged(t: TestContext): Drive {
  const d = new Drive(t, { prFlow: true });
  d.until('the PR to open', () => !!one(d.w.db, 'SELECT 1 FROM prs'));
  // The author takes the prompt on it, and a poll sees it open, before the developer merges it.
  settled(d);
  d.do({ k: 'jump', ms: 61_000 });
  d.tick();
  settled(d);
  d.dev({ act: 'merge' });
  const state = () => one<{ state: string }>(d.w.db, 'SELECT state FROM prs')!.state;
  for (let i = 0; i < 6 && !(state() === 'MERGED' && d.w.actorOf('author')!.busy); i++) {
    d.tick();
    if (state() !== 'MERGED') d.do({ k: 'jump', ms: 61_000 });
  }
  assert.ok(d.w.actorOf('author')!.busy, 'the author has its turn on the merge');
  d.do({ k: 'actor', who: 'author' });
  return d;
}

/**
 * A park asked both sessions for a note after the close had found them ready
 * for /exit, and they are writing it: the close leaves them running. The
 * branch is in main, so nothing is lost with their worktrees.
 */
function closedMidPark(t: TestContext): Drive {
  const d = converged(t);
  d.dev({ act: 'by-hand' });
  d.dev({ act: 'close' }, { 'close-checked': [{ k: 'dev', a: { act: 'park', now: false } }, { k: 'actor', who: 'author' }, { k: 'actor', who: 'reviewer' }] });
  assert.ok(d.task().closed_at, 'the close went on');
  assert.match(d.w.printed, /demo\.1\.author \([^)]*\): not ended: claude-author is working/);
  assert.deepEqual(d.sessions(), ['author', 'reviewer'], 'both were in a turn, and were left running');
  d.tick();
  assert.deepEqual(d.sessions(), ['author', 'reviewer'], 'still working: not ended');
  assert.deepEqual(d.items(), [], 'nothing for the developer to do while they finish their turns');
  return d;
}

const notes = (d: Drive) => all<{ text: string }>(d.w.db, 'SELECT text FROM handoff_notes ORDER BY id').map((x) => x.text.trim());

test('a merged task waits for the acknowledgment, then for its author to finish its turn; then the watcher closes it', (t) => {
  const d = merged(t);
  for (let i = 0; i < 2; i++) d.tick();
  d.finishTurn('author');
  d.tick();
  assert.deepEqual([d.task().closed_at, d.sessions()], [null, ['author', 'reviewer']], 'idle, but not acknowledged: not closed');
  d.do({ k: 'own-turn', who: 'author' });
  d.do({ k: 'actor', who: 'author' });
  d.dev({ act: 'ack' });
  d.tick();
  assert.equal(d.task().closed_at, null, 'not closed while its author works');
  assert.match(d.text(), waitsOnAuthor);
  assert.doesNotMatch(d.text(), /acknowledgment|docs/, 'only what still waits');
  d.finishTurn('author');
  d.until('the task closed', () => !!d.task().closed_at);
  assert.deepEqual(d.sessions(), []);
  assert.match(d.history(), /session-ended[^\n]*L1 author[^\n]*\/exit typed/);
  d.end();
});

test('a merged task whose author turns busy after the close checked it stays open until the author is idle, then the watcher closes it (#126)', (t) => {
  const d = merged(t);
  d.finishTurn('author');
  d.dev({ act: 'ack' });
  d.tick({ 'close-checked': ownTurn('author') });
  assert.equal(d.task().closed_at, null, 'not closed while its author works');
  assert.ok(d.sessions().includes('author'), 'the working author is left alone');
  assert.equal(d.events('session-left'), 0, 'nothing is left running');
  d.tick();
  assert.equal(d.task().closed_at, null, 'still not closed while its author works');
  assert.doesNotMatch(d.text(), /close-left/);
  assert.match(d.text(), waitsOnAuthor);
  d.finishTurn('author');
  d.until('the task closed', () => !!d.task().closed_at);
  assert.deepEqual(d.sessions(), []);
  assert.match(d.history(), /session-ended[^\n]*L1 author[^\n]*\/exit typed/);
  assert.doesNotMatch(d.text(), /close-left/);
  d.end();
});

test('a task closed while its sessions write a park\'s notes: once the notes are in, the next pass ends the sessions and finishes the close (#169)', (t) => {
  const d = closedMidPark(t);
  const trees = [worktree(d, 'author'), worktree(d, 'reviewer')];
  d.finishTurn('author');
  d.finishTurn('reviewer');
  d.tick();
  assert.deepEqual(d.sessions(), [], 'the pass ends the sessions the close left');
  assert.equal(d.status('author').status, 'ended');
  assert.deepEqual(trees.filter((x) => existsSync(x)), [], 'their clean worktrees are removed, as by any close');
  assert.match(d.history(), /session-ended[^\n]*L1 author[^\n]*\/exit typed/);
  assert.deepEqual(notes(d).sort(), ['NOTE-author', 'NOTE-reviewer'], 'the notes they were asked for are kept, not refused');
  assert.equal(one(d.w.db, 'SELECT 1 FROM rejected_signals'), undefined);
  assert.deepEqual(d.items(), []);
  assert.doesNotMatch(d.text(), /close-left|signal-rejected/);
  d.end();
});

test('a task closed while being parked and then reopened starts fresh sessions that no park asks for a note or ends (#176)', (t) => {
  const d = closedMidPark(t);
  d.finishTurn('author');
  d.finishTurn('reviewer');
  d.tick();
  const asked = () => all(d.w.db, "SELECT 1 FROM handoffs WHERE kind = 'park-note'").length;
  const before = asked();
  d.dev({ act: 'reopen' });
  d.dev({ act: 'start' });
  d.until('both fresh sessions idle', () => idle(d) && d.status('author').status === 'running');
  for (let i = 0; i < 2; i++) d.tick();
  assert.equal(asked(), before, 'no fresh session is asked for a note');
  assert.deepEqual(d.sessions(), ['author', 'reviewer'], 'both fresh sessions run on');
  assert.equal(d.task().parked_at, null);
  assert.doesNotMatch(d.w.dev(['status']).out, /parked/);
});

test('a left session of a closed task that never ends its turn is listed as [close-left] once park-timeout has passed, and not before', (t) => {
  const d = closedMidPark(t);
  d.do({ k: 'jump', ms: 500_000 });
  d.tick();
  assert.deepEqual(d.items(), [], 'nothing for the developer to do while it finishes its turn');
  d.do({ k: 'jump', ms: 101_000 });
  d.tick();
  assert.match(d.text(), /\[close-left\][^→]*demo\.1 is closed, but claude-author is still running \(claude-author is working\)\. Callboard ends it once it is idle/);
});

test('a session a close left running that the developer types into is not ended until they release it', (t) => {
  const d = closedMidPark(t);
  d.finishTurn('author');
  d.finishTurn('reviewer');
  d.dev({ act: 'type', who: 'author' });
  d.finishTurn('author');
  d.tick();
  assert.deepEqual(d.sessions(), ['author'], 'the developer is using it');
  assert.match(d.text(), /\[close-left\][^→]*was typed into[^→]*→[^→]*callboard release demo\.1\.author/);
  d.dev({ act: 'release', who: 'author' });
  d.tick();
  assert.equal(d.status('author').status, 'ended');
  assert.deepEqual(d.items(), []);
  d.end();
});

test('a session a close left running that exits later is cleaned up by the next pass: its tmux session and clean worktree go, once', (t) => {
  const d = converged(t);
  d.dev({ act: 'by-hand' });
  const tree = worktree(d, 'author');
  d.w.actorOf('author')!.ignoreExit = true;
  d.dev({ act: 'close' });
  assert.deepEqual(d.sessions(), ['author']);
  assert.ok(existsSync(tree), 'its worktree stays while it runs');
  assert.match(d.w.printed, /\/exit typed; no exit within 15s; left running/);
  assert.match(d.w.printed, /worktree [^\n]*: kept; demo\.1\.author's session was not ended/);
  d.dev({ act: 'exit', who: 'author' });
  d.finishTurn('author');
  assert.match(d.text(), /demo\.1 is closed; claude-author has since exited\. Callboard finishes the close on its next pass: it removes the tmux session, and the worktree when that loses nothing\. → nothing or finish the close now: callboard close demo\.1/);
  d.tick();
  assert.equal(d.status('author').status, 'ended');
  assert.deepEqual(d.sessions(), [], 'the dead tmux session is killed');
  assert.ok(!existsSync(tree), 'the clean worktree, its commit in main, is removed');
  assert.match(d.history(), /session-ended[^\n]*the harness had already exited; tmux session killed/);
  assert.match(d.history(), /worktree-removed/);
  assert.doesNotMatch(d.text(), /close-left/);
  d.tick();
  assert.equal(d.events('session-ended'), 2, 'each session ended once');
  d.end();
});

test('of two sessions a close left running, one exits: the other keeps its session and worktree over a pass; the pass after it exits cleans up both', (t) => {
  const d = converged(t);
  d.dev({ act: 'by-hand' });
  const trees = [worktree(d, 'author'), worktree(d, 'reviewer')];
  for (const who of ['author', 'reviewer'] as const) d.w.actorOf(who)!.ignoreExit = true;
  d.dev({ act: 'close' });
  d.dev({ act: 'exit', who: 'author' });
  d.finishTurn('author');
  d.tick();
  assert.ok(d.w.actorOf('reviewer')!.alive);
  assert.ok(existsSync(trees[1]!), 'the running reviewer keeps its worktree');
  assert.match(d.text(), /\[close-left\][^→]*claude-reviewer is still running/);
  d.dev({ act: 'exit', who: 'reviewer' });
  d.finishTurn('reviewer');
  d.tick();
  assert.deepEqual(d.sessions(), []);
  assert.deepEqual(trees.filter((x) => existsSync(x)), []);
  d.end();
});

test('a pass while a close waits on its sessions lists nothing as left over', (t) => {
  const d = converged(t);
  let passed = 0;
  d.dev({ act: 'close' }, (point) => {
    // Once /exit is typed, while the session has yet to exit.
    if (point !== 'sleep' || !d.events('exit-typed')) return [];
    if (!passed++) return [{ k: 'tick' }];
    return d.exits();
  });
  assert.ok(passed > 0, 'a pass ran inside the close');
  assert.deepEqual(d.sessions(), []);
  assert.doesNotMatch(d.text(), /close-left/);
  d.end();
});

test('a close keeps a worktree with uncommitted files, and one whose commit is nowhere else', (t) => {
  const d = converged(t);
  const [author, reviewer] = [worktree(d, 'author'), worktree(d, 'reviewer')];
  d.dev({ act: 'by-hand' });
  // The author leaves a file; the reviewer's checkout moves to a commit of its own.
  writeFileSync(join(author, 'scratch.txt'), 'not committed\n');
  d.w.git(reviewer, ['commit', '-q', '--allow-empty', '-m', 'Nowhere else']);
  for (const x of [author, reviewer]) d.w.wrote(x);
  d.dev({ act: 'close' });
  assert.deepEqual(d.sessions(), []);
  assert.ok(existsSync(join(author, 'scratch.txt')));
  assert.ok(existsSync(reviewer));
  d.end();
});

test('"close it" waits for a busy author without reaching it as work, and closes nothing after a reopen (#176)', (t) => {
  const d = new Drive(t);
  d.until('the review to begin', () => d.w.actorOf('reviewer')!.busy && !d.w.actorOf('author')!.busy);
  d.dev({ act: 'by-hand' });
  d.until('the decision on a branch with nothing beyond main', () => !!one(d.w.db, "SELECT 1 FROM questions WHERE kind = 'no-pr'") && idle(d));
  d.do({ k: 'own-turn', who: 'author' });
  d.do({ k: 'actor', who: 'author' });
  d.dev({ act: 'answer', q: one<{ id: number }>(d.w.db, "SELECT id FROM questions WHERE kind = 'no-pr'")!.id });
  d.tick();
  assert.equal(d.task().closed_at, null, 'not closed while its author works');
  d.finishTurn('author');
  d.until('the task closed', () => !!d.task().closed_at);
  assert.deepEqual(d.sessions(), []);
  d.dev({ act: 'reopen' });
  d.tick();
  assert.equal(d.task().closed_at, null, 'the answer from before the reopen closes nothing');
  d.dev({ act: 'start' });
  d.until('both fresh sessions idle', () => idle(d) && d.status('author').status === 'running');
  for (let i = 0; i < 2; i++) d.tick();
  assert.equal(d.task().closed_at, null, 'nor later');
  assert.equal(one(d.w.db, "SELECT 1 FROM handoffs WHERE prompt LIKE '%close it%' AND kind = 'answer'"), undefined);
});

test('a reopened task whose PR merged stays open', (t) => {
  const d = merged(t);
  d.dev({ act: 'ack' });
  d.finishTurn('author');
  d.until('the task closed', () => !!d.task().closed_at);
  d.dev({ act: 'reopen' });
  assert.equal(d.task().closed_at, null);
  d.tick();
  assert.equal(d.task().closed_at, null);
});

test('a session typed into after a close typed /exit into it is held once the task is reopened', { todo: 'I401: the reopen forgets the typing' }, (t) => {
  const d = converged(t);
  d.w.actorOf('author')!.ignoreExit = true;
  d.dev({ act: 'close' });
  d.dev({ act: 'type', who: 'author' });
  d.finishTurn('author');
  d.tick();
  d.dev({ act: 'reopen' });
  d.dev({ act: 'close' });
});

/** The known issue it would be if Callboard typed /exit into the author now, over the developer's typing; undefined for a new failure. */
function lostHold(d: Drive): string | undefined {
  const a = d.w.actorOf('author')!;
  const vs = typedHold(d.w, { seq: d.w.seq(), ref: a.ref, launchId: a.launchId, participant: a.caller.participant, text: '/exit', handoff: null, knownSeq: d.w.known(), inputBefore: '', accepted: true, problems: [] });
  assert.equal(vs.length, 1, 'the hold is broken, known or not');
  return knownIssue(vs[0]!.inv, vs[0]!.text)?.id;
}

test('only typing after a taken /exit, with a reopen since, is known issue I401: any other lost hold is a new failure', (t) => {
  const never = closedMidPark(t);
  never.finishTurn('author');
  never.dev({ act: 'type', who: 'author' });
  never.finishTurn('author');
  never.tick();
  assert.equal(lostHold(never), undefined, 'the close typed no /exit, and nobody reopened the task');
  never.dev({ act: 'reopen' });
  assert.equal(lostHold(never), undefined, 'reopened, but the typing came before any /exit');
});

test('typing after a taken /exit is known issue I401 only once the task is reopened', (t) => {
  const d = converged(t);
  d.w.actorOf('author')!.ignoreExit = true;
  d.dev({ act: 'close' });
  d.dev({ act: 'type', who: 'author' });
  d.finishTurn('author');
  d.tick();
  assert.equal(lostHold(d), undefined, 'not reopened');
  d.dev({ act: 'reopen' });
  assert.equal(lostHold(d), 'I401');
});

test('closing a reopened task that was not started again leaves how its sessions ended as recorded', { todo: 'I400: they are recorded as ended again' }, (t) => {
  const d = converged(t);
  d.dev({ act: 'close' });
  d.dev({ act: 'reopen' });
  d.dev({ act: 'close' });
  d.tick();
  d.end();
});

test('a branch merged by hand into a main origin does not have brings no private name to a public origin', { todo: 'I399: the scan leaves out what the local main holds' }, (t) => {
  const d = new Drive(t, { prFlow: true, privateName: 'Zanzibar', findingsRounds: 1 });
  d.until('the review to begin', () => d.w.actorOf('reviewer')!.busy && !d.w.actorOf('author')!.busy);
  d.dev({ act: 'by-hand' });
  d.until('the PR to open', () => !!one(d.w.db, 'SELECT 1 FROM prs'));
});

test('a question that waits for the advisor as its task closes waits for nobody, and a reopened task takes its wait up again within its limit', (t) => {
  const d = new Drive(t, { prFlow: true });
  const question = () => one<{ status: string; advice: string | null }>(d.w.db, "SELECT status, advice FROM questions WHERE task_id = ? AND kind = 'pr-body' ORDER BY id DESC LIMIT 1", d.w.taskId);
  d.until('the PR text to wait for the advisor', () => question()?.status === 'waiting' && question()!.advice === 'advisor');
  settled(d);
  assert.deepEqual({ ...question()! }, { status: 'waiting', advice: 'advisor' });
  d.dev({ act: 'close' });
  assert.ok(d.task().closed_at, 'closed');
  d.do({ k: 'jump', ms: 16 * 60_000 });
  d.tick();
  assert.equal(question()!.status, 'waiting', 'no pass settles a question of a closed task');
  assert.ok(!d.items().some((i) => i.kind === 'decision'), 'nor does it ask anything of the developer');
  d.dev({ act: 'reopen' });
  d.tick();
  assert.notEqual(question()!.advice, 'advisor', 'its 15 minutes passed: the first pass after the reopening lets it go');
});
