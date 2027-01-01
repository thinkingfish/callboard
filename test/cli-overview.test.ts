// The overview of a stack over its life: when a session is asked for one,
// what it is given and answers for, and how the developer reads it
// (docs/journal/2026-12-30-stack-briefings.md). No session starts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, rows } from './helpers.ts';
import { rebase } from './stack.ts';
import { SVG, brief, linkOf, overviewWorld, page } from './overviews.ts';

const TWO = ['demo.1', 'demo.2'];

test('a planned stack gets its overview once the plan is still for ten minutes, from the briefs', (t) => {
  const w = overviewWorld(t, 2);
  w.tick();
  assert.equal(w.overview()?.status, 'open');
  assert.match(w.e.cb('stack', 'show', 'demo.2'), /not written yet/);
  w.later(9);
  assert.deepEqual(w.given(), { own: 0, after: 0 });
  w.later(2);
  assert.deepEqual(w.given(), { own: 1, after: 0 });
  assert.equal(w.overview()!.case_task, 'demo.1', 'the lowest open task, as none has a change');
  const p = w.prompts();
  assert.equal(p.length, 1);
  assert.match(p[0]!.prompt, /callboard stack submit --from V1 /);
  assert.match(p[0]!.prompt, /stack\/index\.md/);
  assert.match(w.file('index.md'), /demo\.2/);
  assert.equal(w.file('demo.2/brief.md').trim(), 'Go on.');
  assert.match(w.file('members.md'), /demo\.1[\s\S]*demo\.2/);
});

test('a stack that is still being arranged waits an hour at most, and starts one session however many links are made', (t) => {
  const w = overviewWorld(t, 6);
  w.tick();
  for (let i = 0; i < 5; i++) {
    linkOf(w.e, 'demo.6', `demo.${i === 4 ? 4 : i + 1}`);
    if (i === 3) w.e.cb('task', 'after', 'demo.6', '--clear', 'demo.1');
    w.later(8);
  }
  assert.deepEqual(w.given(), { own: 0, after: 0 }, 'each change starts the ten minutes anew');
  w.e.cb('task', 'brief', 'demo.6', '--brief', 'Go on, twice.');
  w.later(8);
  w.e.cb('task', 'brief', 'demo.6', '--brief', 'Go on, three times.');
  w.later(8);
  w.e.cb('task', 'brief', 'demo.6', '--brief', 'Go on, four times.');
  w.later(8);
  assert.deepEqual(w.given(), { own: 1, after: 0 }, 'an hour after the first link, it is due however new the last change is');
});

test('a move in the queue does not start the ten minutes anew', (t) => {
  const w = overviewWorld(t, 2);
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/alone', '--title', 'Alone', '--brief', 'x');
  w.tick();
  w.later(8);
  w.e.cb('task', 'move', 'demo.2', 'last');
  w.later(3);
  assert.deepEqual(w.given(), { own: 1, after: 0 });
});

test('a stack grown from a task that has started is due at once', (t) => {
  const w = overviewWorld(t, 1);
  w.converge(1, 'one.txt', 'one\n');
  w.tick();
  assert.equal(w.overview(), undefined, 'a task alone has none');
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/two', '--title', 'Task 2', '--brief', 'Go on.', '--after', 'demo.1');
  w.tick();
  assert.equal(w.given().own, 1);
  assert.match(w.file('demo.1/change.patch'), /one\.txt/);
});

test('the overview handed in is what the developer reads, with the order drawn above it, and their read is recorded', (t) => {
  const w = overviewWorld(t, 2);
  w.written(TWO);
  const { e } = w;
  e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'stack', 'show', 'demo.1');
  assert.equal(w.overview()!.read_version, null, "an agent's read is not theirs");
  const text = e.cb('stack', 'show', 'demo.2');
  assert.match(text, /Work that builds on other work starts/);
  assert.match(text, /main\n└─ demo\.1 +part 1 +not started\n +└─ demo\.2 +part 2 +not started +← this PR/);
  assert.match(text, /queue \(demo\.1\) -> branch \(demo\.2\)/);
  assert.equal(w.overview()!.read_version, 1);
  assert.match(e.cb('stack', 'show', 'demo.2'), /^In the stack, 2 of 2: on "part 1" \(not started\); adds "part 2"\./m);
});

test('an answer that names no reading, breaks the form, or comes from another session is refused', (t) => {
  const w = overviewWorld(t, 2);
  w.tick();
  w.later(11);
  assert.notEqual(w.submit(page(['demo.1'])).status, 0, 'demo.2 has no entry');
  assert.equal(w.versions().length, 0);
  w.submit(page(TWO), { from: 9 });
  w.submit(page(TWO), { seat: 'demo.1.author' });
  w.same();
  assert.equal(w.versions().length, 0, 'and there is nothing yet for "same" to keep');
  assert.equal(w.overview()!.work, 'given');
  assert.equal(w.submit(page(TWO)).status, 0);
  assert.equal(w.versions().length, 1);
});

test('what changed since the developer read it opens the page, by section, with the reason', (t) => {
  const w = overviewWorld(t, 2);
  w.written(TWO);
  w.e.cb('stack', 'show', 'demo.1');
  w.e.cb('stack', 'ask', 'demo.1');
  w.tick();
  const r = w.submit(page(TWO, { purpose: 'Work that builds on other work starts early.' }), { why: 'The purpose was too long.' });
  assert.equal(r.status, 0, r.out);
  assert.equal(w.versions().length, 2);
  const text = w.e.cb('stack', 'show', 'demo.1');
  assert.match(text, /What changed since you read it[\s\S]*The purpose was too long\.[\s\S]*- Work that builds on other work starts before that is merged\.[\s\S]*\+ Work that builds on other work starts early\./);
  assert.doesNotMatch(w.e.cb('stack', 'show', 'demo.1'), /What changed since/);
  assert.match(w.e.cb('stack', 'show', 'demo.1', '--since', '1'), /The purpose was too long\./);
});

test('only what a session was given counts as taken in: a commit, a brief, or a plan since stays marked, after submit and after same', (t) => {
  const w = overviewWorld(t, 3);
  w.converge(1, 'one.txt', 'one\n');
  w.tick();
  w.converge(1, 'one.txt', 'one, again\n');
  assert.equal(w.submit(page(['demo.1', 'demo.2', 'demo.3'])).status, 0);
  assert.match(w.e.cb('stack', 'show', 'demo.1'), /adds "part 1", as planned/, 'the commit came after the reading');

  brief(w, 'demo.1', null); // Its session is then free to read the latest commit.
  w.e.cb('stack', 'ask', 'demo.1');
  w.tick();
  w.e.cb('task', 'brief', 'demo.3', '--brief', 'Something else now.');
  w.tick();
  const kept = w.same();
  assert.equal(kept.status, 0, kept.out);
  assert.equal(w.versions().length, 1);
  assert.doesNotMatch(w.e.cb('stack', 'show', 'demo.1'), /as planned/, 'that reading held the commit');
  const before = w.given().own;
  w.later(61);
  assert.equal(w.given().own, before + 1, 'the brief is still to be taken in');
  assert.match(w.file('index.md'), /demo\.3[\s\S]*NEW since the overview: [^\n]*brief/);
  w.same();
  w.later(61);
  assert.equal(w.given().own, before + 1, 'and then nothing is');
});

test('a plan that converges while a session has the overview stays to be taken in', (t) => {
  const w = overviewWorld(t, 2);
  const s = w.start(1);
  s.commit('plan.md', 'The first plan.\n');
  s.submit({ plan: true, inputs: ['plan.md'] });
  s.review('converged');
  w.tick();
  assert.equal(w.overview()!.work, 'given');
  assert.match(w.file('demo.1/plan.md'), /The first plan/);
  s.commit('plan.md', 'The second plan.\n');
  s.submit({ plan: true, inputs: ['plan.md'] });
  s.review('converged');
  assert.equal(w.submit(page(TWO)).status, 0);
  const own = w.given().own;
  w.later(61);
  assert.equal(w.given().own, own + 1, 'the second plan is still to be taken in');
  assert.match(w.file('index.md'), /NEW since the overview: its plan/);
  assert.match(w.file('demo.1/plan.md'), /The second plan/);
  w.same();
  w.later(61);
  w.later(61);
  assert.equal(w.given().own, own + 1);
});

test('an overview that lacks a member cannot be kept: a task that joined needs its entry', (t) => {
  const w = overviewWorld(t, 2);
  w.written(TWO);
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/three', '--title', 'Third', '--brief', 'x', '--after', 'demo.2');
  w.later(61);
  w.later(11);
  assert.equal(w.overview()!.work, 'given');
  const kept = w.same();
  assert.notEqual(kept.status, 0);
  assert.match(kept.out, /there is no item for demo\.3[\s\S]*callboard stack submit/);
  assert.equal(w.overview()!.work, 'given', 'its session still has it');
  assert.equal(w.submit(page([...TWO, 'demo.3']), { why: 'demo.3 joined.' }).status, 0);
  w.e.cb('stack', 'ask', 'demo.1');
  w.tick();
  assert.equal(w.same().status, 0, 'one that has them all can');
});

test('a member too large for the index is taken in all the same, and no session starts for it again', (t) => {
  const w = overviewWorld(t, 2);
  const s = w.start(2);
  for (let i = 0; i < 30; i++) s.commit(`${Array(4).fill('d'.repeat(200)).join('/')}/${i}.txt`, `${i}\n`);
  s.submit(); // Not converged, so a session reads demo.1's case.
  w.written(TWO);
  const own = w.given().own;
  for (let i = 0; i < 4; i++) w.later(61);
  assert.equal(w.given().own, own);
  assert.doesNotMatch(w.e.cb('stack', 'show', 'demo.1'), /as planned/);
});

for (const kind of ['question', 'look'] as const) {
  test(`a ${kind} on the task whose case an overview's session reads does not wait for the overview`, (t) => {
    const w = overviewWorld(t, 2);
    w.e.cb('pref', 'set', '--workspace', 'acme', 'advisor.max-sessions', '1');
    const s = w.converge(1, 'one.txt', 'one\n');
    w.sql("UPDATE briefings SET status = 'skipped', advisor = NULL");
    w.sql('DELETE FROM advisor_sessions');
    w.sql("UPDATE overviews SET work = 'due', why = 'changed', advisor = NULL, due_at = created_at");
    w.tick();
    assert.equal(w.overview()!.case_task, 'demo.1');
    assert.equal(w.overview()!.work, 'given');
    // Its session has the prompt, and works on it.
    w.sql("UPDATE handoffs SET status = 'sent' WHERE kind = 'advisor-overview'");
    const at = () => rows<{ item: string }>(w.e, 'SELECT item FROM advisor_sessions')[0]!.item;
    assert.match(at(), /^overview:/);
    if (kind === 'question') w.e.cb('advisor', 'consult', 'brief:demo.1', 'Why?');
    else s.askPrBody('## TL;DR\nIt is 40% faster.\n'); // A figure: a skipped change's text gets a look.
    w.tick();
    if (kind === 'question') assert.equal(w.overview()!.work, 'due', 'the overview waits'); // Asking for the text ran a pass already.
    assert.match(at(), kind === 'question' ? /^brief:demo\.1$/ : /^pr-body:/, 'a fresh session, not the busy one');
    // The overview goes behind that, and then behind the next question too.
    w.tick();
    assert.equal(w.overview()!.work, 'given');
    w.e.cb('advisor', 'consult', 'brief:demo.1', 'And why now?');
    w.tick();
    w.tick();
    const waiting = rows<{ kind: string }>(w.e, "SELECT kind FROM handoffs WHERE to_participant LIKE 'advisor-%' AND status = 'pending' ORDER BY id").map((h) => h.kind);
    assert.deepEqual(waiting, [kind === 'question' ? 'advisor-consult' : 'advisor-check', 'advisor-consult', 'advisor-overview']);
  });
}

test('after a briefing of a member, its session checks the overview, once the points are closed', (t) => {
  const w = overviewWorld(t, 2);
  const s = w.converge(1, 'one.txt', 'one\n');
  w.written(TWO);
  w.tick();
  const b = brief(w, 'demo.1', null);
  const own = w.given().own;
  w.later(5);
  assert.equal(w.given().after, 0, 'the question for the text may still wait for this session');
  s.askPrBody('## TL;DR\nOne.\n');
  w.tick();
  const k = rows<{ id: number; advisor: string }>(w.e, "SELECT id, advisor FROM advisor_checks WHERE purpose = 'look' ORDER BY id DESC LIMIT 1")[0]!;
  assert.equal(w.given().after, 0);
  w.advisor(['advisor', 'checked', `K${k.id}`, '--none'], k.advisor);
  w.tick();
  assert.deepEqual(w.given(), { own, after: 1 });
  assert.equal(w.prompts().at(-1)!.to, rows<{ advisor: string }>(w.e, 'SELECT advisor FROM briefings WHERE id = ?', b)[0]!.advisor, 'the session that wrote the briefing');
  assert.equal(w.same().status, 0);
  w.later(120);
  assert.deepEqual(w.given(), { own, after: 1 }, 'one check a briefing');
});

test('a briefing whose session is gone by then makes an update due, under the hourly limit', (t) => {
  const w = overviewWorld(t, 2);
  const s = w.converge(1, 'one.txt', 'one\n');
  w.written(TWO);
  w.converge(1, 'one.txt', 'one, again\n');
  w.tick();
  brief(w, 'demo.1', null);
  w.sql("DELETE FROM launch_waits WHERE participant_id LIKE 'advisor-%'");
  w.sql("UPDATE participants SET status = 'ended' WHERE id LIKE 'advisor-%'");
  s.askPrBody('## TL;DR\nOne.\n');
  w.later(16);
  const own = w.given().own;
  assert.equal(w.given().after, 0);
  w.later(61);
  assert.deepEqual(w.given(), { own: own + 1, after: 0 });
});

test('no session starts for a clean rebase, a poll, or time alone, and the rebased change is still the one checked', (t) => {
  const w = overviewWorld(t, 2);
  const a = w.converge(1, 'one.txt', 'one\n');
  const cut = w.e.git('rev-parse', a.branch);
  w.gh.createNumber(8);
  const b = w.converge(2, 'two.txt', 'two\n');
  w.written(TWO);
  w.e.cb('stack', 'ask', 'demo.2');
  w.tick();
  w.same();
  assert.doesNotMatch(w.e.cb('stack', 'show', 'demo.2'), /as planned/);
  const seen = () => rows<{ commit_sha: string; change_id: string }>(w.e, "SELECT commit_sha, change_id FROM overview_tasks WHERE task_id = 'demo.2'")[0]!;
  const before = { ...seen(), given: w.given().own };
  assert.equal(before.commit_sha, w.e.git('rev-parse', b.branch));

  // demo.1 changes above the lines demo.2 has, so demo.2 stands elsewhere and says the same.
  a.commit('one.txt', 'one, again\n');
  a.submit();
  a.review('converged');
  w.sql("UPDATE overview_tasks SET taken_change = change_id WHERE task_id = 'demo.1'");
  const to = rebase(w, b, a.branch, cut);
  b.review('converged');
  w.tick();
  assert.notEqual(to, before.commit_sha);
  assert.equal(seen().commit_sha, to, 'the new commit was read');
  assert.equal(seen().change_id, before.change_id);
  const shown = w.e.cb('stack', 'show', 'demo.2');
  assert.doesNotMatch(shown.split('\n').find((l) => l.includes('- demo.2 ('))!, /as planned/);
  w.sql('UPDATE overview_tasks SET owes = 0');
  w.sql('UPDATE overview_tasks SET briefing_id = 1000000');
  for (let i = 0; i < 4; i++) w.later(61);
  assert.equal(w.given().own, before.given);
});

test('two overviews that a link joins go on as the older one, and an answer for the other is asked for again', (t) => {
  const w = overviewWorld(t, 2);
  const add = (branch: string, ...after: string[]) => w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', branch, '--title', branch, '--brief', 'x', ...after);
  w.written(TWO);
  add('feat/a');
  add('feat/b', '--after', 'demo.3');
  w.tick();
  w.later(11);
  const second = w.overviews()[1]!;
  assert.equal(second.work, 'given');
  linkOf(w.e, 'demo.3', 'demo.2');
  w.submit(page(['demo.3', 'demo.4']), { seat: second.advisor! });
  assert.equal(w.overviews()[1]!.status, 'replaced');
  assert.equal(w.overviews()[1]!.replaced_by, w.overviews()[0]!.id);
  assert.equal(w.versions().length, 1);
  assert.equal(w.overview()!.advisor, second.advisor);
  assert.match(w.prompts().at(-1)!.prompt, /joined/);
  const all = ['demo.1', 'demo.2', 'demo.3', 'demo.4'];
  assert.equal(w.submit(page(all), { seat: second.advisor! }).status, 0);
  assert.equal(w.versions().length, 2);
});

test('a read of an overview that another replaced is no read of the one in its place, though the version is the same', (t) => {
  const w = overviewWorld(t, 2);
  w.written(TWO);
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/x', '--title', 'X', '--brief', 'x');
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/y', '--title', 'Y', '--brief', 'y', '--after', 'demo.3');
  w.sql("UPDATE overviews SET own_at = NULL");
  w.tick();
  w.later(11);
  const o2 = w.overviews()[1]!;
  assert.equal(o2.work, 'given');
  assert.equal(w.submit(page(['demo.3', 'demo.4']), { seat: o2.advisor! }).status, 0);
  linkOf(w.e, 'demo.3', 'demo.2');
  w.tick();
  assert.equal(w.overviews()[1]!.status, 'replaced');
  // The console showed O2 before the link, and its read arrives after.
  const late = w.e.cbRaw({}, 'stack', 'read', 'demo.4', 'O2', '1');
  assert.notEqual(late.status, 0);
  assert.match(late.out, /O2 is not the overview of demo\.4's stack now: that is O1/);
  assert.equal(w.overview()!.read_version, null);
  assert.equal(w.e.cbRaw({}, 'stack', 'read', 'demo.4', 'O1', '1').status, 0);
  assert.equal(w.overview()!.read_version, 1);
});

test('a task moved to another stack between two passes shows that stack, and the one it left ends', (t) => {
  const w = overviewWorld(t, 2);
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/x', '--title', 'X', '--brief', 'x');
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/y', '--title', 'Y', '--brief', 'y', '--after', 'demo.3');
  w.tick();
  assert.deepEqual(w.overviews().map((o) => o.status), ['open', 'open']);
  w.e.cb('task', 'after', 'demo.4', '--clear', 'demo.3');
  linkOf(w.e, 'demo.4', 'demo.2');
  w.tick();
  assert.deepEqual(w.overviews().map((o) => o.status), ['open', 'ended']);
  const shown = w.e.cb('stack', 'show', 'demo.4');
  assert.match(shown, /demo\.1[\s\S]*demo\.2[\s\S]*demo\.4/);
  assert.doesNotMatch(shown, /demo\.3/);
  assert.match(w.e.cbRaw({}, 'stack', 'show', 'demo.3').out, /demo\.3 is in no stack/);
});

test('it ends with its last open member: the texts and the readings go, and the rows stay', (t) => {
  const w = overviewWorld(t, 2);
  w.written(TWO);
  w.e.cb('close', 'demo.2', '--abandon', '--reason', 'no');
  w.tick();
  assert.equal(w.overview()?.status, 'open', 'demo.1 is still open');
  w.e.cb('close', 'demo.1', '--abandon', '--reason', 'no');
  w.tick();
  assert.equal(w.overview(), undefined);
  assert.deepEqual(w.versions().map((v) => v.text), [null]);
  assert.equal(w.readings().length, 0);
});

test('a question or a briefing takes the session of an overview when the pool is full', (t) => {
  const w = overviewWorld(t, 2, { max: 1 });
  w.tick();
  w.later(11);
  assert.equal(w.overview()!.work, 'given');
  w.e.cb('task', 'add', 'demo', '--repo', w.e.repo, '--branch', 'feat/alone', '--title', 'Alone', '--brief', 'x');
  w.e.cb('advisor', 'consult', 'brief:demo.3', 'Why?');
  w.tick();
  assert.equal(rows<{ advisor: string | null }>(w.e, 'SELECT advisor FROM advisor_consults')[0]!.advisor, 'advisor-acme.advisor');
  assert.equal(w.overview()!.work, 'due', 'and the overview waits again');
  assert.doesNotMatch(w.e.cb('attention'), /advisor-full/);
});

test('the developer can ask for an update at once, and call one off', (t) => {
  const w = overviewWorld(t, 2);
  w.tick();
  w.e.cb('stack', 'ask', 'demo.2');
  w.tick();
  assert.equal(w.given().own, 1);
  assert.match(w.e.cb('stack', 'skip', 'demo.1'), /called off/);
  assert.equal(w.overview()!.work, null);
  w.tick();
  assert.equal(w.given().own, 1);
  assert.notEqual(w.e.cbRaw({ CALLBOARD_PARTICIPANT: 'demo.1.author' }, 'stack', 'ask', 'demo.1').status, 0, 'an agent cannot');
});

test('with the advisor off, none is written and nothing says that one is to come', (t) => {
  const w = overviewWorld(t, 2);
  w.e.cb('pref', 'set', '--workspace', 'acme', 'advisor', 'off');
  w.tick();
  w.later(61);
  assert.deepEqual(w.given(), { own: 0, after: 0 });
  assert.doesNotMatch(w.e.cb('attention'), /overview/i);
});

test('an SVG is taken with the text, refused for what it holds, and shown by its path, its address, and timg where that is installed', (t) => {
  const w = overviewWorld(t, 2);
  w.tick();
  w.later(11);
  const text = page(TWO, { design: 'Drawn apart.' });
  const bad = w.submit(text, { svg: SVG.replace('<text', '<script>1</script><text') });
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /<script>/);
  assert.notEqual(w.submit(page(TWO), { svg: SVG }).status, 0, 'one diagram, not two');
  assert.equal(w.submit(text, { svg: SVG }).status, 0);
  const shown = w.e.cb('stack', 'show', 'demo.1');
  const path = /(\S+\.svg)/.exec(shown)?.[1];
  assert.ok(path && existsSync(path), shown);
  assert.equal(readFileSync(path, 'utf8'), SVG);

  // On a terminal, timg draws it; one that cannot draw an SVG leaves the path.
  const bin = join(w.e.dir, 'gh-bin');
  const log = join(w.e.dir, 'timg.log');
  const timg = (code: number) => writeFileSync(join(bin, 'timg'), `#!/bin/sh\necho "$*" >> ${log}\nexit ${code}\n`, { mode: 0o755 });
  timg(0);
  w.e.cb('stack', 'show', 'demo.1');
  assert.equal(existsSync(log), false, 'output that is no terminal gets none');
  w.e.cbRaw({ CALLBOARD_TEST_TTY: '1' }, 'stack', 'show', 'demo.1');
  assert.equal(readFileSync(log, 'utf8').trim(), path);
  timg(1);
  const failed = w.e.cbRaw({ CALLBOARD_TEST_TTY: '1' }, 'stack', 'show', 'demo.1');
  assert.equal(failed.status, 0);
  assert.match(failed.out, /timg could not draw it/);
});

test('a task in no stack has nothing of this in its case, its prompt, or its attention', (t) => {
  const w = overviewWorld(t, 1);
  w.converge(1, 'one.txt', 'one\n');
  w.tick();
  const dir = join(w.e.home, 'advisors', 'acme', 'cases', 'demo.1');
  assert.ok(existsSync(join(dir, 'case.md')));
  assert.equal(existsSync(join(dir, 'stack')), false);
  assert.doesNotMatch(readFileSync(join(dir, 'case.md'), 'utf8'), /The stack/);
  assert.notEqual(w.e.cbRaw({}, 'stack', 'show', 'demo.1').status, 0);
});

test('a case lists a journal entry whose name git quotes', (t) => {
  const w = overviewWorld(t, 1);
  w.converge(1, 'docs/journal/2026-12-01-é.md', '# É\n');
  w.tick();
  assert.match(readFileSync(join(w.e.home, 'advisors', 'acme', 'cases', 'demo.1', 'case.md'), 'utf8'), /^- \/.*\/docs\/journal\/2026-12-01-é\.md$/m);
});

test('a linked task of another workspace is no member, and is not named', (t) => {
  const w = overviewWorld(t, 2);
  w.sql("INSERT INTO clients (name) VALUES ('other')");
  w.sql("INSERT INTO initiatives (id, name, client, lifecycle, created_at) VALUES ('hidden', 'Hidden', 'other', 'active', '2026-12-01T09:00:00.000Z')");
  w.sql("INSERT INTO tasks (id, initiative_id, repo, branch, base, title, created_at) VALUES ('hidden.1', 'hidden', ?, 'secret', 'main', 'Secret plan', '2026-12-01T09:00:00.000Z')", w.e.repo);
  w.sql("INSERT INTO task_after (task_id, after, at) VALUES ('demo.2', 'hidden.1', '2026-12-01T09:00:00.000Z')");
  w.tick();
  w.later(11);
  assert.deepEqual(rows<{ task_id: string }>(w.e, 'SELECT task_id FROM overview_tasks ORDER BY task_id').map((r) => r.task_id), TWO);
  const all = w.file('index.md') + w.file('members.md') + w.e.cb('stack', 'show', 'demo.2');
  assert.doesNotMatch(all, /hidden|secret/i);
  assert.match(w.file('index.md'), /a task of another workspace/);
});

test('the time an advance skips counts, however few passes ran', (t) => {
  const w = overviewWorld(t, 2);
  w.tick();
  advance(w.e, 3 * 60 * 60_000);
  w.tick();
  assert.equal(w.given().own, 1);
});
