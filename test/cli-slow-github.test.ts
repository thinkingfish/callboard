// GitHub answering slowly, or never: a pass does not wait for it beyond a few
// seconds, and attention tells a slow pass from a stopped watcher and from a
// stuck lock holder. A push, a PR, or an edit whose answer comes passes later,
// or is lost, happens once, and never over text someone else wrote.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { useProcDir } from '../src/github.ts';
import { ROOT, advance, basicInitiative, clockNow, fakeGh, processesOf, rows, savedHome, seededConverged, seededPair, setup, waitFor, type Env, type FakeGh } from './helpers.ts';

/** Three tasks more, each with an open PR that is due. */
function openPrs(e: Env, gh: FakeGh): void {
  for (const n of [2, 3, 4]) {
    e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', `feat/pr-${n}`, '--title', `PR ${n}`, '--brief', 'Write it.');
    gh.pr(n, { head: e.git('rev-parse', 'main') });
    e.cb('pr', '--task', `demo.${n}`, '--url', `https://github.com/acme/demo/pull/${n}`);
  }
}

test('a handoff does not wait for every slow poll: a pass gives GitHub a few seconds in all', (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  openPrs(e, gh);
  const s = seededPair(e, task);
  s.commit('draft.md', 'draft\n');
  s.submit();
  delete e.env['CALLBOARD_GITHUB_WAIT_MS'];
  gh.slow(3000);
  const began = performance.now();
  e.cb('tick');
  const took = performance.now() - began;
  assert.deepEqual(rows<{ to_participant: string }>(e, "SELECT to_participant FROM handoffs WHERE task_id = 'demo.1'").map((h) => h.to_participant), ['demo.1.reviewer'], 'the review request is made');
  assert.ok(took < 8000, `the pass took ${Math.round(took)} ms with three PRs due and gh taking 3 s a call`);
});

/** A watcher in a pass that waits on gh, while a session is recorded as running. */
async function slowWatcher(e: Env): Promise<FakeGh> {
  const gh = fakeGh(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  openPrs(e, gh);
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  delete e.env['CALLBOARD_GITHUB_WAIT_MS'];
  gh.slow(4000);
  const w = spawn(join(ROOT, 'bin', 'callboard'), ['watch', '--interval', '1'], { cwd: e.repo, env: e.env, stdio: 'ignore' });
  e.stopFirst(() => w.kill('SIGKILL'));
  await waitFor('the pass to call gh', () => gh.calls().length > 0, { env: e });
  // Written once the pass is past its look at the sessions, which would find this one gone.
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (1, 'demo.1.author', 'confirmed', 'gone', ?)").run(new Date(clockNow(e)).toISOString());
  db.prepare("UPDATE participants SET status = 'running' WHERE id = 'demo.1.author'").run();
  db.close();
  return gh;
}

test('a watcher in a slow pass is not said to be stopped', async (t) => {
  const e = setup(t);
  await slowWatcher(e);
  advance(e, 70_000);
  assert.doesNotMatch(e.cb('attention'), /The watcher is not running|tmux new-session/);
});

test('a slow pass that still moves is not said to be stuck, and no kill is suggested', async (t) => {
  const e = setup(t);
  const gh = await slowWatcher(e);
  advance(e, 150_000);
  // gh goes on answering: the pass moves, however long it has taken.
  const calls = gh.calls().length;
  await waitFor('another gh call', () => gh.calls().length > calls, { env: e });
  assert.doesNotMatch(e.cb('attention'), /may be stuck|kill \d+/);
});

/** A process that holds a lock until it is stopped, as the watcher or a command does. */
async function holding(e: Env, lock: 'watch.lock' | 'tick.lock', what: string, step: string[] = []): Promise<number> {
  const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'hold', lock, what, ...step], { env: e.env, stdio: ['ignore', 'pipe', 'inherit'] });
  e.stopFirst(() => p.kill('SIGKILL'));
  await once(p.stdout!, 'data');
  return p.pid!;
}

/** demo.1 with a session recorded as running, and a last pass 70 s ago. */
function stalePass(e: Env): void {
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  e.cb('tick');
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (1, 'demo.1.author', 'confirmed', 'gone', ?)").run(new Date(clockNow(e)).toISOString());
  db.prepare("UPDATE participants SET status = 'running' WHERE id = 'demo.1.author'").run();
  db.close();
}

const STEP = ['reading a pull request from GitHub', 'PR #12 of demo.3'];
const START = /start it, for example in tmux/;

test('[watcher] with a watcher and nobody at work: it runs, and has ended no pass; no second one is suggested', async (t) => {
  const e = setup(t);
  stalePass(e);
  const pid = await holding(e, 'watch.lock', 'callboard watch');
  advance(e, 70_000);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[watcher\\][^\\n]*\\n {3}The watcher \\(callboard process ${pid}\\) is running, but has ended no pass lately`));
  assert.match(att, /→ look at the terminal it runs in/);
  assert.doesNotMatch(att, START);
});

test('[watcher] with a command at work: a waiting watcher is told from none, the command is named, and a scoped view names no task', async (t) => {
  const e = setup(t);
  stalePass(e);
  advance(e, 70_000);
  const tick = await holding(e, 'tick.lock', 'callboard tick', STEP);
  // No watcher: said, though a command works.
  const alone = e.cb('attention');
  assert.match(alone, new RegExp(`The watcher is not running: [^\\n]*Callboard process ${tick} \\(callboard tick\\) has worked for \\d+s\\. It is reading a pull request from GitHub \\(PR #12 of demo\\.3\\), for \\d+s\\. No pass follows it until a watcher runs\\.`));
  assert.match(alone, START);
  assert.doesNotMatch(alone, /kill \d+/);
  const watcher = await holding(e, 'watch.lock', 'callboard watch');
  const waiting = e.cb('attention');
  assert.match(waiting, new RegExp(`The watcher \\(callboard process ${watcher}\\) waits for callboard process ${tick} \\(callboard tick\\), which has worked for`));
  assert.match(waiting, /→ nothing to do yet/);
  assert.doesNotMatch(waiting, /The watcher is not running|kill \d+|tmux new-session/);
  const scoped = e.cb('attention', '--workspace', 'acme');
  assert.match(scoped, /It is reading a pull request from GitHub, for/);
  assert.doesNotMatch(scoped, /PR #12/);
  assert.match(e.cb('status'), /^! The watcher [^\n]*waits for[^\n]*\n {2}Nothing to do yet/m);
});

test('[lock] for a holder whose step has not changed for two minutes: it names the step, suggests the kill, and says when no watcher runs', async (t) => {
  const e = setup(t);
  stalePass(e);
  const tick = await holding(e, 'tick.lock', 'callboard tick', STEP);
  advance(e, 110_000);
  assert.doesNotMatch(e.cb('attention'), /\[lock\]/, 'a step may take a while');
  advance(e, 15_000);
  const att = e.cb('attention');
  assert.match(att, new RegExp(`\\[lock\\][^\\n]*\\n {3}The tick lock has been held for 2m \\d\\ds by callboard process ${tick} \\(callboard tick\\), and nothing has moved for 2m \\d\\ds [^\\n]*: its last step was reading a pull request from GitHub \\(PR #12 of demo\\.3\\)\\. It may be stuck\\.`));
  assert.match(att, /No watcher runs either/);
  assert.match(att, new RegExp(`→ free it, if process ${tick} is stuck: kill ${tick}`));
  assert.doesNotMatch(e.cb('attention', '--workspace', 'acme'), /PR #12/);
  await holding(e, 'watch.lock', 'callboard watch');
  assert.doesNotMatch(e.cb('attention'), /No watcher runs either/);
});

const pr = (e: Env, task: string) => rows<{ state: string | null; polled_at: string | null; poll_started_at: string | null; body: string | null; url: string; number: number; body_question: number | null }>(e, 'SELECT * FROM prs WHERE task_id = ?', task)[0];

test('a poll answered passes later keeps the time it began, and one overtaken by a push is read again', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  gh.pr(5, { head: e.git('rev-parse', 'main') });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/5');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '50';
  gh.hold('');
  e.cb('tick');
  const began = pr(e, task)!.poll_started_at;
  assert.ok(began, 'the poll is under way');
  assert.equal(pr(e, task)!.polled_at, null, 'and nothing is stored yet');
  // Real minutes on Callboard's clock pass before the answers are taken in: fewer than a call may take.
  advance(e, 20_000);
  gh.hold(null);
  await e.tickUntil('the poll to be stored', () => pr(e, task)!.polled_at);
  assert.equal(pr(e, task)!.polled_at, began, 'its data is as old as its first call');
  assert.equal(pr(e, task)!.state, 'OPEN');

  advance(e, 121_000);
  gh.hold('');
  e.cb('tick');
  const second = pr(e, task)!.poll_started_at;
  assert.ok(second && second > began);
  e.git('update-ref', 'refs/remotes/origin/feat/demo', e.git('rev-parse', 'main'));
  advance(e, 1000);
  e.cb('tick');
  assert.ok(pr(e, task)!.poll_started_at! > second, 'the task pushed: what the first read brings may be from before it');
});

/**
 * The tests of a write to GitHub, each with the state it starts from: demo.1
 * converged with its PR body asked for (asked), or its PR #7 open (open).
 * One test at the end makes both once and puts the state back before each
 * (savedHome), as converging and opening is most of what each would do.
 */
const writes: { state: 'asked' | 'open'; name: string; fn: (w: Writes, t: TestContext) => void | Promise<void> }[] = [];
type Writes = { e: Env } & ReturnType<typeof converged> & Awaited<ReturnType<typeof withNewBody>>;
function from(state: 'asked' | 'open', name: string, fn: (w: Writes, t: TestContext) => void | Promise<void>): void {
  writes.push({ state, name, fn });
}

/** demo.1 converged with its PR body asked for; approve() answers it. */
function converged(e: Env): { gh: FakeGh; task: string; commit: string; approve: () => void } {
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('config', 'set', 'pr-poll', '0');
  const s = seededConverged(e, { task, prBody: true });
  e.cb('tick');
  const q = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0]!.id;
  return { gh, task, commit: e.git('rev-parse', s.branch), approve: () => e.cb('answer', `Q${q}`, 'open it') };
}

const creates = (gh: FakeGh) => gh.calls().filter((x) => x.startsWith('pr create')).length;
const edits = (gh: FakeGh) => gh.calls().filter((x) => x.startsWith('pr edit')).length;
const done = (e: Env, step: string) => rows(e, "SELECT 1 FROM publishes WHERE step = ? AND status = 'done'", step).length;
const items = (e: Env) => e.cb('attention');
/** Whether a write of Callboard's is under way. */
const writing = (e: Env, step: string) => rows(e, 'SELECT 1 FROM github_calls WHERE step = ?', step).length > 0;
const COMMANDS = { open: 'pr create', body: 'pr edit' } as const;
/**
 * Ticks until the write is under way, its gh held so that it cannot end in
 * the pass that starts it, however late that pass runs again. Then lets it go
 * and waits, without a tick, until what holds: a tick could take the answer
 * in before the test has set what the next one is to find.
 */
async function writeUntil(e: Env, gh: FakeGh, step: keyof typeof COMMANDS, what: string, holds: () => unknown): Promise<void> {
  assert.equal(e.env['CALLBOARD_GITHUB_WAIT_MS'], '0');
  gh.hold(COMMANDS[step]);
  await e.tickUntil(`the ${step} to be under way`, () => writing(e, step));
  gh.hold(null);
  await waitFor(what, holds, { env: e });
}

from('asked', 'a push and a PR that take many passes happen once each, though the task closes meanwhile', async ({ e, gh, task, approve }, t) => {
  approve();
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '20';
  gh.slow(400);
  gh.hold('pr create');
  await e.tickUntil('the open to be under way', () => writing(e, 'open'));
  assert.equal(pr(e, task), undefined);
  for (let i = 0; i < 3; i++) e.cb('tick');
  // Closed while GitHub works on it: what it opens is recorded all the same.
  e.cb('close', task);
  gh.hold(null);
  await e.tickUntil('the PR recorded', () => pr(e, task));
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(creates(gh), 1);
  assert.deepEqual([done(e, 'push'), done(e, 'open')], [1, 1]);
  assert.deepEqual(readdirSync(join(e.home, 'github')).filter((d) => !rows(e, 'SELECT 1 FROM github_calls WHERE id = ?', Number(d)).length), [], 'no files of a settled call are left');
});

for (const [how, lose] of [
  ['its process killed', (gh: FakeGh) => gh.lose('create')],
  ['a failure said after GitHub took it', (gh: FakeGh) => gh.failAfter('create', 'net/http: TLS handshake timeout')],
] as const) {
  from('asked', `a PR GitHub opened, its answer lost (${how}), is found and recorded, not opened again`, async ({ e, gh, task, approve }, t) => {
    approve();
    lose(gh);
    await e.tickUntil('the PR recorded', () => pr(e, task));
    for (let i = 0; i < 3; i++) e.cb('tick');
    assert.equal(creates(gh), 1);
    assert.equal(done(e, 'open'), 1);
    assert.doesNotMatch(items(e), /\[publish\]/);
  });
}

from('asked', 'a PR whose answer was lost and that someone closed before the recovery is recorded as closed, and no second one opens', async ({ e, gh, task, approve }, t) => {
  approve();
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  gh.lose('create');
  await writeUntil(e, gh, 'open', 'GitHub to open the PR', () => gh.view(7).title);
  gh.set(7, { state: 'CLOSED' });
  await e.tickUntil('the PR read', () => pr(e, task)?.state === 'CLOSED');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(creates(gh), 1);
  assert.match(items(e), /\[pr-closed\]/);
});

from('asked', 'with another PR from the branch, or none listed, a lost open asks: nothing is taken over, and a second create waits for the retry', async ({ e, gh, task, commit, approve }, t) => {
  approve();
  // The connection fails before GitHub has it, and someone opens one by hand before Callboard looks.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  gh.failCreate('HTTP 502: Bad Gateway');
  await writeUntil(e, gh, 'open', 'the create to fail', () => creates(gh) === 1);
  gh.pr(9, { head: commit });
  gh.set(9, { title: 'By hand', body: 'My own words.\n' });
  await e.tickUntil('the question to the developer', () => /\[publish\]/.test(items(e)));
  assert.match(items(e), /PR #9 was opened from feat\/demo since, and Callboard cannot tell that it is its own, so it changed nothing there/);
  assert.match(items(e), /callboard pr --task demo\.1 --url https:\/\/github\.com\/acme\/demo\/pull\/9/);
  gh.failCreate(null);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(pr(e, task), undefined);
  assert.deepEqual([gh.view(9).title, gh.view(9).body], ['By hand', 'My own words.\n']);
  assert.equal(creates(gh), 1, 'not made again by itself');
  // A retry compares with the first attempt's number, so the PR by hand still stops it.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(creates(gh), 1);
  // Without that PR, the retry opens Callboard's.
  gh.remove(9);
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(creates(gh), 2);
  assert.equal(pr(e, task)!.number, 7);
});

from('asked', 'a push whose process was killed is pushed again, and the PR opens once', async ({ e, gh, task, commit, approve }, t) => {
  approve();
  e.cb('delivery', 'on', 'demo');
  // The push was recorded, and its process never started: the watcher died in between.
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO github_calls (key, task_id, step, what, ctx_json, started_at) VALUES ('write|demo.1', 'demo.1', 'push', 'pushing', ?, ?)")
    .run(JSON.stringify({ commit, slug: 'acme/demo', local: true }), new Date(clockNow(e)).toISOString());
  db.close();
  e.cb('tick');
  assert.equal(creates(gh), 0, 'nothing else is published while its outcome is not known');
  advance(e, 11_000);
  await e.tickUntil('the PR', () => pr(e, task));
  assert.deepEqual([done(e, 'push'), done(e, 'open'), creates(gh)], [1, 1, 1]);
});

/** Opens demo.1's PR #7: its body now, and what approves a new one, whose edit has not gone yet. */
async function withNewBody(e: Env, { gh, task, approve }: ReturnType<typeof converged>): Promise<{ old: string; approveNew: (text: string) => number }> {
  approve();
  await e.tickUntil('the PR', () => pr(e, task)?.state === 'OPEN');
  return {
    old: gh.view(7).body!,
    approveNew(text) {
      const file = join(e.dir, `body-${text.length}.md`);
      writeFileSync(file, text);
      e.cb('ask', '--task', task, '--kind', 'pr-body', '--title', 'Add the draft', '--file', file, 'Approve the new body?');
      e.cb('tick');
      const id = rows<{ id: number }>(e, "SELECT id FROM questions WHERE kind = 'pr-body' AND status = 'open'")[0]!.id;
      e.cb('answer', `Q${id}`, '--approve');
      return id;
    },
  };
}

from('open', 'an edit GitHub took, its answer lost, is done: no second edit', async ({ e, gh, task, approveNew }, t) => {
  gh.lose('edit');
  const q = approveNew('## TL;DR\n\nThe new body.\n');
  await e.tickUntil('the edit recorded', () => pr(e, task)!.body_question === q);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(edits(gh), 1);
  assert.equal(gh.view(7).body, '## TL;DR\n\nThe new body.\n');
  assert.doesNotMatch(items(e), /\[publish\]|\[pr-body-edited\]/);
});

from('open', "a collaborator's edit made after a lost one stays, and the developer is offered both, a newer approval waiting behind it", async ({ e, gh, task, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  gh.lose('edit');
  approveNew('## TL;DR\n\nThe new body.\n');
  await writeUntil(e, gh, 'body', 'GitHub to take the edit', () => gh.view(7).body === '## TL;DR\n\nThe new body.\n');
  gh.editBody(7, 'A collaborator wrote this.\n');
  // The recovery's read is not answered before the newer approval is given.
  gh.hold('pr view');
  const newer = approveNew('## TL;DR\n\nA newer body yet.\n');
  gh.hold(null);
  await e.tickUntil('the choice', () => /\[pr-body-edited\]/.test(items(e)));
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(gh.view(7).body, 'A collaborator wrote this.\n');
  assert.equal(edits(gh), 1);
  assert.match(items(e), /callboard pr restore demo\.1\n {5}or keep GitHub's/);
  assert.match(items(e), /\[publish\][^\n]*\n[^\n]*someone edited PR #7's title or body on GitHub since/);
  // The developer has seen that edit: the retry puts the newer approval over it.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('pr', 'retry', task);
  await e.tickUntil('the newer body', () => pr(e, task)!.body_question === newer);
  assert.equal(gh.view(7).body, '## TL;DR\n\nA newer body yet.\n');
});

from('open', 'an edit that never arrived is not sent again by itself, nor by a retry over an edit made after the recovery read', async ({ e, gh, task, old, approveNew }, t) => {
  gh.lose('edit-before');
  approveNew('## TL;DR\n\nThe new body.\n');
  // Its answer, and the recovery's read of the old text, come in passes after they were asked for.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  const recovery = () => rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE key LIKE 'settle:%'")[0];
  await writeUntil(e, gh, 'body', 'the edit to be lost', () => edits(gh) === 1 && !processesOf(e.home).some((p) => p.cmd.includes('ghwrite')));
  gh.hold('pr view');
  const read = await e.tickUntil('the recovery read', recovery);
  gh.hold(null);
  await waitFor('its answer', () => existsSync(join(e.home, 'github', String(read.id), 'status')), { env: e });
  assert.equal(JSON.parse(readFileSync(join(e.home, 'github', String(read.id), 'out'), 'utf8')).body, old);
  gh.editBody(7, 'A collaborator wrote this.\n');
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(edits(gh), 1, 'the one that was lost');
  assert.equal(gh.view(7).body, 'A collaborator wrote this.\n');
  assert.match(items(e), /\[publish\]/);
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(edits(gh), 1, 'the retry found the edit, and wrote nothing');
  assert.equal(gh.view(7).body, 'A collaborator wrote this.\n');
  assert.match(items(e), /\[pr-body-edited\]/);
});

from('open', 'an edit that never arrived, and nobody else touched, goes once on the retry', async ({ e, gh, task, old, approveNew }, t) => {
  gh.lose('edit-before');
  const q = approveNew('## TL;DR\n\nThe new body.\n');
  await e.tickUntil('the failure', () => /\[publish\]/.test(items(e)));
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(gh.view(7).body, old);
  e.cb('pr', 'retry', task);
  e.cb('tick');
  assert.equal(gh.view(7).body, '## TL;DR\n\nThe new body.\n');
  assert.equal(pr(e, task)!.body_question, q);
  assert.equal(edits(gh), 2);
});

test('while GitHub has not said whether the repository is public, nothing is checked, published, or cancelled, and the check is made once it has', async (t) => {
  const e = setup(t);
  const gh = fakeGh(e);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', 'privacy.names', 'Zanzibar', '--workspace', 'acme');
  const s = seededPair(e, task);
  s.commit('draft.md', 'For Zanzibar.\n');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  gh.hold('');
  s.submit();
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM submissions').length, 1, 'the submission is taken in');
  assert.equal(rows(e, 'SELECT 1 FROM private_checks').length, 0);
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE to_participant = 'demo.1.reviewer'").length, 1, 'and its review goes on');
  gh.hold(null);
  await e.tickUntil('the check', () => rows(e, 'SELECT 1 FROM private_checks').length === 1);
  assert.match(items(e), /\[private-name\]/);
  assert.equal(rows(e, "SELECT 1 FROM settings WHERE key LIKE 'private-check-owed:%'").length, 0);
});

/** The processes of an edit under way: the wrapper, the child that checks and writes, and its gh. */
const editing = (e: Env) => processesOf(e.home).filter((p) => /ghwrite|pr edit/.test(p.cmd));

/** Ticks until the edit is under way and its gh runs, held before it writes; the edit's wrapper. */
async function heldEdit(e: Env, gh: FakeGh): Promise<number> {
  gh.hold('pr edit');
  await e.tickUntil('the edit to be under way', () => writing(e, 'body'));
  await waitFor('gh pr edit to start', () => edits(gh) === 1, { env: e });
  const id = rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE step = 'body'")[0]!.id;
  return Number(readFileSync(join(e.home, 'github', String(id), 'pid'), 'utf8').trim());
}

from('open', 'a write whose wrapper alone died still counts as under way while gh runs: nothing settles before it ends, and it lands on no later edit of Callboard\'s', async ({ e, gh, task, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  const q = approveNew('## TL;DR\n\nThe new body.\n');
  const pid = await heldEdit(e, gh);
  assert.ok(processesOf(e.home).some((p) => p.pid === pid && p.cmd.includes('ghwrite')), 'the wrapper');
  process.kill(pid, 'SIGKILL');
  // Time enough for a read of the PR, were one to be taken for the outcome.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('tick');
  assert.ok(gh.view(7).body !== '## TL;DR\n\nThe new body.\n', 'gh has not written yet');
  assert.ok(writing(e, 'body'), 'so its write is not settled');
  gh.hold(null);
  await e.tickUntil('the edit recorded', () => pr(e, task)!.body_question === q);
  assert.equal(gh.view(7).body, '## TL;DR\n\nThe new body.\n');
  assert.equal(edits(gh), 1);
});

/** A process directory that shows only these processes (and the reader's own), for as long as the test runs. */
function procOf(t: TestContext, e: Env, pids: number[]): string {
  const dir = join(e.dir, 'proc');
  mkdirSync(dir);
  symlinkSync('/proc/self', join(dir, 'self'));
  for (const p of pids) symlinkSync(`/proc/${p}`, join(dir, String(p)));
  useProcDir(dir);
  t.after(() => useProcDir(null));
  return dir;
}

from('open', 'a gh the write starts while Callboard ends it is ended in the same pass', async ({ e, gh, old, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  approveNew('## TL;DR\n\nThe new body.\n');
  await heldEdit(e, gh);
  const late = editing(e).filter((p) => !p.cmd.includes('ghwrite')).map((p) => p.pid);
  assert.equal(late.length, 1, 'gh pr edit');
  // It is not there when Callboard lists the write's processes, and is once Callboard stops the first of them.
  const dir = procOf(t, e, editing(e).map((p) => p.pid).filter((p) => !late.includes(p)));
  const kill = process.kill;
  const stopped: number[] = [];
  process.kill = ((pid: number, signal?: string | number) => {
    if (signal === 'SIGKILL') {
      if (!stopped.length) symlinkSync(`/proc/${late[0]}`, join(dir, String(late[0])));
      stopped.push(pid);
    }
    return kill.call(process, pid, signal);
  }) as typeof process.kill;
  t.after(() => {
    process.kill = kill;
  });
  advance(e, 121_000);
  e.cb('tick');
  assert.ok(stopped.includes(late[0]!), 'it would go on to write');
  gh.hold(null);
  await e.tickUntil('the failure', () => /\[github\]/.test(items(e)));
  assert.equal(gh.view(7).body, old);
});

from('open', 'a write is not settled while a process of it cannot be told, in the midst of its exec', async ({ e, gh, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  approveNew('## TL;DR\n\nThe new body.\n');
  const wrapper = await heldEdit(e, gh);
  for (const p of editing(e)) process.kill(p.pid, 'SIGKILL');
  await waitFor('its processes to end', () => !editing(e).length, { env: e });
  // One more, in the wrapper's session: alive, with no environment to read yet.
  const dir = procOf(t, e, []);
  const starting = join(dir, '424242');
  mkdirSync(starting);
  writeFileSync(join(starting, 'environ'), '');
  writeFileSync(join(starting, 'stat'), `424242 (gh (x) y) R 1 ${wrapper} ${wrapper} 0 -1`);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(writing(e, 'body'), 'it may still write');
  // Ended, and not yet reaped: no longer.
  writeFileSync(join(starting, 'stat'), `424242 (gh (x) y) Z 1 ${wrapper} ${wrapper} 0 -1`);
  gh.hold(null);
  await e.tickUntil('it to be settled', () => !writing(e, 'body'));
});

from('open', 'a process that never shows an environment, in the session of a write past its limit, is never signalled: the developer is asked, and a process of the write itself still holds it', async ({ e, gh, task, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  approveNew('## TL;DR\n\nThe new body.\n');
  const wrapper = await heldEdit(e, gh);
  const id = rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE step = 'body'")[0]!.id;
  for (const p of editing(e)) process.kill(p.pid, 'SIGKILL');
  await waitFor('its processes to end', () => !editing(e).length, { env: e });
  gh.hold(null);
  // The write's session number is another job's now, whose process was started with no environment (env -i).
  const dir = procOf(t, e, []);
  const show = (pid: number, environ: string) => {
    mkdirSync(join(dir, String(pid)));
    writeFileSync(join(dir, String(pid), 'environ'), environ);
    writeFileSync(join(dir, String(pid), 'stat'), `${pid} (sleep) S 1 ${wrapper} ${wrapper} 0 -1`);
  };
  const [other, own] = [424242, 424243];
  show(other, '');
  const sent: number[] = [];
  const kill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (pid !== other && pid !== own) return kill.call(process, pid, signal);
    if (signal !== 0) sent.push(pid);
    return true;
  }) as typeof process.kill;
  t.after(() => {
    process.kill = kill;
  });
  e.cb('tick');
  assert.doesNotMatch(items(e), /\[publish\]/, 'it may only be in its exec');
  advance(e, 121_000);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(writing(e, 'body'), 'its outcome is not known');
  const att = items(e);
  assert.match(att, new RegExp(`Callboard cannot tell whether setting the title and body of PR #7 of demo\\.1, begun [^\\n]*, still runs in session ${wrapper}, so it stops nothing and publishes nothing else for demo\\.1 meanwhile\\.`));
  assert.match(att, new RegExp(`→ see what runs there: ps -o pid,lstart,command -g ${wrapper}\\n {5}once none of the processes it lists is Callboard's git, gh, or ghwrite\\.ts: callboard pr retry demo\\.1`));
  // A process shown to be the write's holds it, whatever the developer says of the other, before that or after.
  const mark = `CALLBOARD_GITHUB_CALL=${join(e.home, 'github', String(id))}\0`;
  show(own, mark);
  assert.match(e.cb('pr', 'retry', task), /nothing it could not publish/);
  rmSync(join(dir, String(own)), { recursive: true });
  assert.deepEqual(sent, []);
  assert.match(e.cb('pr', 'retry', task), /tries again on its next pass/);
  show(own, mark);
  for (let i = 0; i < 2; i++) e.cb('tick');
  assert.ok(writing(e, 'body'), 'it may still write');
  assert.ok(sent.length > 0 && sent.every((p) => p === own), 'only the write\'s own process is signalled');
  // It ended: the write is settled, though the other job goes on.
  rmSync(join(dir, String(own)), { recursive: true });
  await e.tickUntil('it to be settled', () => !writing(e, 'body'));
});

from('open', 'a write past its limit is ended, whole, before it is settled', async ({ e, gh, old, approveNew }, t) => {
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  approveNew('## TL;DR\n\nThe new body.\n');
  await heldEdit(e, gh);
  advance(e, 121_000);
  e.cb('tick');
  await waitFor('the write to be ended', () => !editing(e).length, { env: e });
  gh.hold(null);
  await e.tickUntil('the failure', () => /\[github\]/.test(items(e)));
  assert.match(items(e), /gh pr edit did not answer in 120 seconds/);
  assert.equal(gh.view(7).body, old);
  // GitHub gave no answer, so it is tried again by itself.
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  advance(e, 61_000);
  await e.tickUntil('the new body', () => gh.view(7).body === '## TL;DR\n\nThe new body.\n');
});

for (const lost of [false, true]) {
  from('asked', `a PR recorded by hand while Callboard's own open was under way stays the task's, and the one opened is shown (${lost ? 'its answer lost' : 'its answer on file'})`, async ({ e, gh, task, commit, approve }, t) => {
    approve();
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
    if (lost) gh.failAfter('create', 'net/http: TLS handshake timeout');
    await writeUntil(e, gh, 'open', 'GitHub to open #7', () => gh.view(7).title);
    const id = rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE step = 'open'")[0]!.id;
    await waitFor('its answer on file', () => existsSync(join(e.home, 'github', String(id), 'status')), { env: e });
    gh.pr(33, { head: commit, headRef: 'other' });
    e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/33');
    e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
    for (let i = 0; i < 3; i++) e.cb('tick');
    assert.equal(pr(e, task)!.number, 33);
    const att = items(e);
    assert.match(att, /\[publish\][^\n]*\n {3}Callboard opened PR #7 \(https:\/\/github\.com\/acme\/demo\/pull\/7\) for feat\/demo, but PR #33 was recorded for demo\.1 meanwhile, so #33 stays the task's\./);
    assert.match(att, /→ close #7 if it is not wanted: gh pr close https:\/\/github\.com\/acme\/demo\/pull\/7\n {5}or follow it instead: callboard pr --task demo\.1 --url https:\/\/github\.com\/acme\/demo\/pull\/7\n {5}To clear this: callboard pr retry demo\.1/);
    e.cb('pr', 'retry', task);
    e.cb('tick');
    assert.doesNotMatch(items(e), /\[publish\]/);
    assert.equal(creates(gh), 1);
    assert.equal(pr(e, task)!.number, 33);
  });
}

from('asked', 'where processes cannot be read, a stale write whose group number is in use is never signalled: the write stays guarded, and the developer is asked', ({ e, gh, task, commit, approve }, t) => {
  // A reboot left a push behind, and its group's number belongs to some other job now.
  const group = 424242;
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  const id = Number(db.prepare("INSERT INTO github_calls (key, task_id, step, what, ctx_json, started_at) VALUES ('write|demo.1', 'demo.1', 'push', 'pushing it', ?, ?)")
    .run(JSON.stringify({ commit, slug: 'acme/demo', local: true }), new Date(clockNow(e)).toISOString()).lastInsertRowid);
  db.close();
  mkdirSync(join(e.home, 'github', String(id)), { recursive: true });
  writeFileSync(join(e.home, 'github', String(id), 'pid'), `${group}\n`);
  const sent: [number, string | number | undefined][] = [];
  const kill = process.kill;
  process.kill = ((pid: number, signal?: string | number) => {
    if (Math.abs(pid) !== group) return kill.call(process, pid, signal);
    sent.push([pid, signal]);
    return true;
  }) as typeof process.kill;
  useProcDir(join(e.dir, 'no-proc'));
  t.after(() => {
    process.kill = kill;
    useProcDir(null);
  });
  approve();
  advance(e, 121_000);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.ok(sent.length > 0, 'it was looked at');
  assert.deepEqual(sent.filter(([, s]) => s !== 0), [], 'and sent no signal');
  assert.ok(writing(e, 'push'), 'its outcome is not known');
  assert.equal(creates(gh), 0, 'so nothing else is published');
  const att = items(e);
  assert.match(att, /\[publish\][^\n]*\n {3}Callboard cannot tell whether pushing it, begun [^\n]*, still runs as process group 424242, so it stops nothing and publishes nothing else for demo\.1 meanwhile\./);
  assert.match(att, /→ see what runs there: ps -o pid,lstart,command -g 424242\n {5}once none of the processes it lists is Callboard's git, gh, or ghwrite\.ts: callboard pr retry demo\.1/);
  // The developer says it is gone: it is settled as any lost push, and the PR opens.
  e.cb('pr', 'retry', task);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.deepEqual(sent.filter(([, s]) => s !== 0), []);
  assert.equal(creates(gh), 1);
  assert.doesNotMatch(items(e), /\[publish\]/);
});

from('asked', 'the PR Callboard opened, recorded by hand in another spelling of its URL, is no conflict', async ({ e, gh, task, approve }, t) => {
  approve();
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  await writeUntil(e, gh, 'open', 'GitHub to open #7', () => gh.view(7).title);
  const id = rows<{ id: number }>(e, "SELECT id FROM github_calls WHERE step = 'open'")[0]!.id;
  await waitFor('its answer on file', () => existsSync(join(e.home, 'github', String(id), 'status')), { env: e });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/7/#issuecomment-123');
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('tick');
  assert.doesNotMatch(items(e), /\[publish\]|gh pr close/);
  assert.equal(pr(e, task)!.number, 7);
  assert.equal(done(e, 'open'), 1);
});

from('asked', 'following the opened PR from the conflict item, by another spelling of its URL, clears the item', async ({ e, gh, task, commit, approve }, t) => {
  approve();
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '0';
  await writeUntil(e, gh, 'open', 'GitHub to open #7', () => gh.view(7).title);
  gh.pr(33, { head: commit, headRef: 'other' });
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/33');
  await e.tickUntil('the conflict', () => /gh pr close/.test(items(e)));
  e.env['CALLBOARD_GITHUB_WAIT_MS'] = '60000';
  e.cb('pr', '--task', task, '--url', 'https://github.com/acme/demo/pull/7/#issuecomment-123');
  e.cb('tick');
  assert.equal(pr(e, task)!.number, 7);
  assert.doesNotMatch(items(e), /\[publish\]|gh pr close/);
});

test('a write to GitHub', async (t) => {
  const e = setup(t);
  const task = converged(e);
  const asked = savedHome(t, e);
  const body = await withNewBody(e, task);
  const states = { asked, open: savedHome(t, e) };
  for (const x of writes) {
    await t.test(x.name, async (st) => {
      states[x.state]();
      await x.fn({ e, ...task, ...body }, st);
    });
  }
});
