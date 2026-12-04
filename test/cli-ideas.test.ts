// The developer's ideas from the CLI: add, edit, label, split, queue (twice,
// two linked tasks), the shown status from the tasks, done, drop, and reopen;
// an agent's proposal, in its own workspace only; and the console's ideas,
// kept to its --workspace, with its actions run as callboard idea.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { request } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, basicInitiative, rows, setup, waitFor, type Env } from './helpers.ts';

const procs: ChildProcess[] = [];
after(() => procs.forEach((p) => p.kill()));

interface IdeaRow { id: number; client: string; initiative: string | null; title: string; brief: string | null; brief_path: string | null; status: string; drop_reason: string | null; proposed_by: string | null; parent: number | null; source: string | null; blocker_kind: string; blocker_ref: string | null; blocker: string | null; first_discussed: string }
const idea = (e: Env, n: number) => rows<IdeaRow>(e, 'SELECT * FROM ideas WHERE id = ?', n)[0]!;

test('the developer adds, edits, labels, splits, queues, finishes, and drops ideas; the list shows each one\'s status from its tasks', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  // With one workspace, an idea is that workspace's; first discussed defaults to today.
  assert.match(e.cb('idea', 'add', 'Lets you choose work from one list', '--source', 'a conversation'), /^idea I1 added for workspace acme: Lets you choose work from one list/);
  assert.equal(idea(e, 1).client, 'acme');
  assert.match(idea(e, 1).first_discussed, /^\d{4}-\d{2}-\d{2}$/);
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, '# Ideas tab\n\nShow the ideas in the console.\n');
  e.cb('idea', 'add', 'Shows your ideas in the console', '--initiative', 'demo', '--brief-file', brief, '--first-discussed', '2026-11-02',
    '--blocker-kind', 'decision', '--blocker', 'which tab it goes after');
  assert.deepEqual([idea(e, 2).initiative, idea(e, 2).brief, idea(e, 2).blocker_kind, idea(e, 2).blocker], ['demo', '# Ideas tab\n\nShow the ideas in the console.\n', 'decision', 'which tab it goes after']);
  // Refusals say what to do.
  assert.match(e.cbRaw({}, 'idea', 'add', 'x', '--blocker-kind', 'task').out, /a blocker of kind task names the task: --blocker-ref <task>/);
  assert.match(e.cbRaw({}, 'idea', 'add', 'x', '--blocker-kind', 'decision').out, /say what it waits for: --blocker "<text>", the decision you have to make/);
  assert.match(e.cbRaw({}, 'idea', 'add', 'x', '--first-discussed', '2026-02-30').out, /first discussed is a date like 2026-11-30, not 2026-02-30/);
  assert.match(e.cbRaw({}, 'idea', 'add', 'x', '--brief-path', join(e.dir, 'nope.md')).out, /no file at .*nope\.md: --brief-path names the design document/);

  // Edit: the title, a blocker on a task, and the brief as a document; the event keeps the old values.
  writeFileSync(join(e.dir, 'design.md'), '# Design\n\nThe whole design.\n');
  assert.match(e.cb('idea', 'edit', 'I1', 'Lets you choose the next work from one list', '--blocker-kind', 'task', '--blocker-ref', task, '--brief-path', join(e.dir, 'design.md')),
    /I1 changed: title, brief path, blocker kind, blocker ref/);
  assert.deepEqual([idea(e, 1).title, idea(e, 1).blocker_ref, idea(e, 1).brief_path], ['Lets you choose the next work from one list', task, join(e.dir, 'design.md')]);
  assert.match(rows<{ detail: string }>(e, "SELECT detail FROM events WHERE kind = 'idea' ORDER BY id DESC LIMIT 1")[0]!.detail, /title was "Lets you choose work from one list"/);
  assert.match(e.cb('idea', 'edit', 'I1', '--blocker-kind', 'none'), /I1 changed: blocker kind, blocker ref/);
  assert.equal(e.cb('idea', 'edit', 'I1', '--source', 'a conversation').trim(), 'I1 is unchanged');

  // Labels: any number, added and taken off.
  assert.match(e.cb('idea', 'label', 'I2', 'soon', 'console'), /I2 labels: console, soon/);
  assert.match(e.cb('idea', 'label', 'I2', 'console', '--remove'), /I2 labels: soon/);
  assert.match(e.cbRaw({}, 'idea', 'label', 'I2', 'two words').out, /"two words": a label is one word/);

  // Split: stages under I1, with its workspace, initiative, first discussed day, and source.
  assert.match(e.cb('idea', 'split', 'I1', 'Keeps the ideas', 'Shows them'), /I1 split into I3, I4/);
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT id, parent, source, first_discussed = (SELECT first_discussed FROM ideas WHERE id = 1) AS same FROM ideas WHERE parent = 1 ORDER BY id').map((r) => ({ ...r })),
    [{ id: 3, parent: 1, source: 'a conversation', same: 1 }, { id: 4, parent: 1, source: 'a conversation', same: 1 }]);

  // Queue twice: two tasks, each linked, the idea's title and brief as their defaults.
  const q1 = e.cb('idea', 'queue', 'I2', '--branch', 'feat/ideas-tab');
  assert.match(q1, /task demo\.2 added/);
  assert.match(q1, /demo\.2 is linked to idea I2: callboard idea show I2 lists its tasks/);
  e.cb('idea', 'queue', 'I2', '--branch', 'feat/ideas-tab-2', '--title', 'Filters the ideas tab');
  assert.deepEqual(rows<Record<string, unknown>>(e, "SELECT id, idea, title, brief FROM tasks WHERE idea IS NOT NULL ORDER BY id").map((r) => ({ ...r })), [
    { id: 'demo.2', idea: 2, title: 'Shows your ideas in the console', brief: '# Ideas tab\n\nShow the ideas in the console.\n' },
    { id: 'demo.3', idea: 2, title: 'Filters the ideas tab', brief: '# Ideas tab\n\nShow the ideas in the console.\n' },
  ]);
  // A brief that is a document: the task's brief is its text, read when the task is added. A stage names no initiative: --initiative does.
  assert.match(e.cbRaw({}, 'idea', 'queue', 'I3').out, /I3 names no initiative, so name the one the task goes in: callboard idea queue I3 --initiative I \(workspace acme's: demo\)/);
  e.cb('idea', 'queue', 'I1', '--initiative', 'demo', '--branch', 'feat/one-list');
  assert.equal(rows<{ brief: string }>(e, "SELECT brief FROM tasks WHERE idea = 1")[0]!.brief, '# Design\n\nThe whole design.\n');

  // The shown status: in progress while a task is open, with the tasks' progress; a parent shows its stages'.
  let list = e.cb('idea', 'list');
  assert.match(list, /I2 {2}in progress {2}2026-11-02 {2}Shows your ideas in the console\n {4}2 tasks: 2 queued · needs you: which tab it goes after · \[soon\]/);
  assert.match(list, /I1 {2}in progress .* Lets you choose the next work from one list\n {4}1 task: 1 queued; 2 stages: 2 open · from a conversation/);
  // Newest first discussed first: I2, discussed on 2026-11-02, comes last.
  assert.deepEqual([...list.matchAll(/^I(\d+) /gm)].map((m) => m[1]), ['4', '3', '1', '2']);
  // Closed tasks never make it done: it is open again, with its progress.
  e.cb('close', 'demo.2', '--abandon', '--reason', 'tried another way');
  e.cb('close', 'demo.3', '--abandon', '--reason', 'tried another way');
  list = e.cb('idea', 'list');
  assert.match(list, /I2 {2}open {9}2026-11-02 {2}Shows your ideas in the console\n {4}2 tasks: 2 abandoned/);
  assert.match(e.cb('idea', 'show', 'I2'), /tasks {11}demo\.2 Shows your ideas in… · closed \(abandoned\) · Shows your ideas in the console\n {16}demo\.3 Filters the ideas tab · closed \(abandoned\)\n/);

  // Done is yours to mark; dropped keeps its reason; both hidden unless asked; reopen brings one back.
  assert.match(e.cb('idea', 'done', 'I2'), /^I2 is done$/m);
  assert.match(e.cb('idea', 'done', 'I1'), /I1 is done; its task demo\.4 is still open/);
  assert.match(e.cbRaw({}, 'idea', 'drop', 'I4').out, /usage: idea drop I<n> --reason "<why>"/);
  assert.match(e.cb('idea', 'drop', 'I4', '--reason', 'folded into I3'), /I4 dropped/);
  assert.equal(idea(e, 4).drop_reason, 'folded into I3');
  assert.deepEqual([...e.cb('idea', 'list').matchAll(/^I(\d+) /gm)].map((m) => m[1]), ['3']);
  assert.deepEqual([...e.cb('idea', 'list', '--all').matchAll(/^I(\d+) /gm)].map((m) => m[1]), ['4', '3', '1', '2']);
  assert.deepEqual([...e.cb('idea', 'list', '--status', 'done,dropped').matchAll(/^I(\d+) /gm)].map((m) => m[1]), ['4', '1', '2']);
  assert.deepEqual([...e.cb('idea', 'list', '--all', '--label', 'soon').matchAll(/^I(\d+) /gm)].map((m) => m[1]), ['2']);
  assert.match(e.cb('idea', 'list', '--all'), /I4 {2}dropped .*\n.*dropped because: folded into I3/);
  assert.match(e.cbRaw({}, 'idea', 'queue', 'I2').out, /I2 is done: callboard idea reopen I2 first, then queue it/);
  assert.match(e.cb('idea', 'reopen', 'I2'), /I2 is open again/);
  assert.match(e.cb('idea', 'show', 'I1'), /status {10}done\n[\s\S]*stages {10}I3, I4/);

  // An idea labeled docs, such as the advisor's note for the docs, is queued as a docs task unless --template names another.
  e.cb('idea', 'add', 'Explains the ideas tab to new users', '--initiative', 'demo');
  e.cb('idea', 'label', 'I5', 'docs');
  assert.match(e.cb('idea', 'queue', 'I5', '--branch', 'docs/ideas-tab', '--reader', 'a new user who wants to queue work'),
    /demo\.\d+ is planned from template docs \(its idea is labeled docs; --template names another\) when you run callboard plan/);
  e.cb('idea', 'queue', 'I5', '--branch', 'docs/ideas-tab-pair', '--template', 'pair');
  assert.deepEqual(rows<{ template: string }>(e, 'SELECT template FROM tasks WHERE idea = 5 ORDER BY id').map((r) => r.template), ['docs', 'pair']);
});

test('an agent proposes an idea in its own workspace, which the developer accepts or drops; another workspace is refused', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'other', '--workspace', 'globex', '--name', 'Other', '--repo', e.repo);
  e.cb('task', 'add', 'other', '--branch', 'feat/other', '--brief', 'x');
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('idea', 'add', 'A globex idea', '--workspace', 'globex');
  const as = { CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task };
  writeFileSync(join(e.dir, 'note.md'), 'Found while reviewing: the list should page.\n');

  // Its own task: queued in the spool, then a proposed idea in its workspace, with the agent and the task as its source.
  const ok = e.cbRaw(as, 'idea', 'propose', '--task', task, 'Pages the ideas list', '--note-file', join(e.dir, 'note.md'));
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /proposed from demo\.1; Callboard adds it to the developer's ideas on its next pass, for the developer to accept or drop\. Keep working on demo\.1, and leave this out of the PR body/);
  // Another task, and so another workspace: refused when it runs.
  const other = e.cbRaw(as, 'idea', 'propose', '--task', 'other.1', 'Something for globex');
  assert.equal(other.status, 2);
  assert.match(other.out, /a session sends signals only for its own task, demo\.1/);
  // Every other idea command is the developer's.
  assert.match(e.cbRaw(as, 'idea', 'add', 'x').out, /idea add: this is the developer's action/);
  assert.match(e.cbRaw(as, 'idea', 'accept', 'I2').out, /idea accept: this is the developer's action/);
  e.cb('tick');
  const p = idea(e, 2);
  assert.deepEqual([p.client, p.initiative, p.title, p.status, p.proposed_by, p.source, p.brief],
    ['acme', 'demo', 'Pages the ideas list', 'proposed', 'fake-author', 'proposed by fake-author (author on demo.1)', 'Found while reviewing: the list should page.\n']);
  assert.equal(rows(e, 'SELECT 1 FROM ideas').length, 2, 'nothing proposed for globex');
  // The agent sees its own workspace's ideas only; proposed ones come first.
  const seen = e.cbRaw(as, 'idea', 'list');
  assert.match(seen.out, /^I2 {2}proposed by fake-author/);
  assert.doesNotMatch(seen.out, /globex/);
  // A signal that names a task whose session it did not come from is rejected when Callboard reads it.
  const sneaky = e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: 'other.1' }, 'idea', 'propose', '--task', 'other.1', 'Sneaky');
  assert.equal(sneaky.status, 0, sneaky.out);
  e.cb('tick');
  assert.equal(rows(e, 'SELECT 1 FROM ideas').length, 2);
  const rejected = rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals').map((x) => x.reason);
  assert.ok(rejected.some((x) => /idea for other\.1 came from demo\.1\.author, a session of task demo\.1/.test(x)), rejected.join('\n'));

  // Proposed ideas are not in attention; the developer accepts one, which makes it open.
  assert.doesNotMatch(e.cb('attention'), /Pages the ideas list/);
  assert.match(e.cbRaw({}, 'idea', 'done', 'I2').out, /I2 is proposed: accept it first/);
  assert.match(e.cbRaw({}, 'idea', 'queue', 'I2').out, /I2 is proposed: accept it first \(callboard idea accept I2\), then queue it/);
  assert.match(e.cb('idea', 'accept', 'I2'), /I2 accepted: it is open/);
  e.cbRaw(as, 'idea', 'propose', '--task', task, 'Exports the ideas');
  e.cb('tick');
  assert.match(e.cb('idea', 'drop', 'I3', '--reason', 'not needed: the list is enough'), /I3 dropped/);
  assert.deepEqual([idea(e, 3).status, idea(e, 3).drop_reason], ['dropped', 'not needed: the list is enough']);
});

test('idea answer keeps the answer with the question and clears it; with --queue it adds the task first; only an open idea that needs you takes one', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('idea', 'add', 'Starts the ideas tab', '--initiative', 'demo', '--blocker-kind', 'decision', '--blocker', 'your go to start it');
  e.cb('idea', 'add', 'Pages the list', '--initiative', 'demo', '--blocker-kind', 'decision', '--blocker', 'how many per page');
  e.cb('idea', 'add', 'A stage with no initiative', '--blocker-kind', 'decision', '--blocker', 'which initiative');
  e.cb('idea', 'add', 'Waits on a task', '--blocker-kind', 'task', '--blocker-ref', task);
  const answers = (n: number) => rows<{ question: string; answer: string }>(e, 'SELECT question, answer FROM idea_answers WHERE idea_id = ? ORDER BY id', n).map((r) => [r.question, r.answer]);

  assert.match(e.cb('idea', 'answer', 'I1', 'Go,', 'after', '#41', 'merges.'), /^I1 answered: it needs you no longer\. callboard idea show I1 shows your answers/);
  assert.deepEqual(answers(1), [['your go to start it', 'Go, after #41 merges.']]);
  assert.deepEqual([idea(e, 1).blocker_kind, idea(e, 1).blocker], ['none', null]);
  assert.match(e.cb('idea', 'show', 'I1'), /answers {9}[\d-]+ [\d:]+ · you were asked: your go to start it\n {16}→ Go, after #41 merges\./);
  assert.match(e.cb('idea', 'list'), /I1 .* Starts the ideas tab(\n|$)/);
  // Answered, it has no question left; nor has an idea blocked on a task.
  assert.match(e.cbRaw({}, 'idea', 'answer', 'I1', 'again').out, /I1 waits on nothing, so it has no question for you/);
  assert.match(e.cbRaw({}, 'idea', 'answer', 'I4', 'x').out, /I4 waits on demo\.1, so it has no question for you/);
  assert.match(e.cbRaw({}, 'idea', 'answer', 'I2').out, /usage: idea answer I<n> "<text>" \| --answer-file F/);
  assert.match(e.cbRaw({}, 'idea', 'answer', 'I2', '--reason', 'x').out, /--reason: idea answer takes --answer-file and --question, and --queue after the answer; an answer that starts with a dash goes after --/);

  // --question: only while it still asks that; otherwise nothing changes, and with --queue no task is added.
  const stale = e.cbRaw({}, 'idea', 'answer', 'I2', 'Fifty', '--question', 'how big a page', '--queue', '--branch', 'feat/pages', '--template', 'fakepair');
  assert.equal(stale.status, 2);
  assert.match(stale.out, /I2 no longer asks "how big a page": it asks "how many per page" now, so nothing was changed\. Read it again \(callboard idea show I2\)/);
  assert.match(e.cbRaw({}, 'idea', 'drop', 'I2', '--reason', 'x', '--question', 'how big a page').out, /I2 no longer asks "how big a page"/);
  assert.equal(idea(e, 2).status, 'open');
  // An answer too long for Callboard is refused before the task is added.
  const long = e.cbIn('x'.repeat(64 * 1024 + 1), {}, 'idea', 'answer', 'I2', '--answer-file', '-', '--queue', '--branch', 'feat/pages', '--template', 'fakepair');
  assert.equal(long.status, 2);
  assert.match(long.out, /the answer is 65537 bytes; keep it to 65536/);
  assert.deepEqual([rows(e, 'SELECT 1 FROM tasks WHERE idea IS NOT NULL').length, answers(2), idea(e, 2).blocker_kind], [0, [], 'decision']);

  // --queue: the task, linked, then the answer.
  const out = e.cb('idea', 'answer', 'I2', 'Fifty', '--question', 'how many per page', '--queue', '--branch', 'feat/pages', '--template', 'fakepair');
  assert.match(out, /task demo\.2 added[\s\S]*demo\.2 is linked to idea I2[\s\S]*I2 answered: it needs you no longer/);
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT id, idea, title FROM tasks WHERE idea IS NOT NULL').map((r) => ({ ...r })), [{ id: 'demo.2', idea: 2, title: 'Pages the list' }]);
  assert.deepEqual(answers(2), [['how many per page', 'Fifty']]);
  // A task add that is refused leaves the idea as it was, so the same command can run again.
  const refused = e.cbRaw({}, 'idea', 'answer', 'I3', 'demo', '--queue', '--branch', 'feat/stage');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /I3 names no initiative, so name the one the task goes in: callboard idea answer I3 "<text>" --queue --initiative I \(workspace acme's: demo\)/);
  assert.deepEqual([answers(3), idea(e, 3).blocker_kind], [[], 'decision']);
  // From a file, or stdin; an answer that starts with a dash goes after --.
  const r = e.cbIn('- keep it in demo\n- one task\n', {}, 'idea', 'answer', 'I3', '--answer-file', '-');
  assert.equal(r.status, 0, r.out);
  assert.deepEqual(answers(3), [['which initiative', '- keep it in demo\n- one task']]);
  e.cb('idea', 'edit', 'I3', '--blocker-kind', 'decision', '--blocker', 'which repository');
  e.cb('idea', 'answer', 'I3', '--', '-the app one');
  assert.deepEqual(answers(3).at(-1), ['which repository', '-the app one']);
  // The developer's command: an agent cannot answer for them.
  e.cb('plan', task, '--template', 'fakepair');
  assert.match(e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author`, CALLBOARD_TASK: task }, 'idea', 'answer', 'I4', 'x').out, /idea answer: this is the developer's action/);
});

// ---------------------------------------------------------------- the console

interface Console { port: number; token: string }

async function startConsole(e: Env, ...args: string[]): Promise<Console> {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), ['console', ...args], { env: e.env, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(proc);
  e.stopFirst(() => proc.kill('SIGKILL'));
  let out = '';
  proc.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  const m = await waitFor('the console URL', () => /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out), { env: e });
  return { port: Number(m[1]), token: m[2]! };
}

function http(c: Console, method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
  const data = body === undefined ? undefined : JSON.stringify(body);
  const headers: Record<string, string> = { Host: `127.0.0.1:${c.port}`, 'X-Callboard-Token': c.token, ...(data ? { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${c.port}` } : {}) };
  return new Promise((ok, fail) => {
    const req = request({ host: '127.0.0.1', port: c.port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => ok({ status: res.statusCode!, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on('error', fail);
    req.end(data);
  });
}

const act = (c: Console, cmd: string, args: string[]) => http(c, 'POST', '/api/action', { cmd, args });

test('the console shows only its workspace\'s ideas, reads one with its brief, and runs the ideas view\'s actions as callboard idea', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, '# Tab\n\nAn ideas tab.\n');
  e.cb('idea', 'add', 'Shows ideas in the console', '--initiative', 'demo', '--brief-file', brief);
  e.cb('idea', 'add', 'Hush secret idea', '--workspace', 'globex', '--blocker-kind', 'decision', '--blocker', 'a secret question');

  const c = await startConsole(e, '--workspace', 'acme');
  const board = (await http(c, 'GET', '/api/board')).json as { ideas: { id: string; title: string; brief: string | null; hasBrief: boolean }[]; counts: { proposed: number } };
  assert.deepEqual(board.ideas.map((i) => [i.id, i.title, i.brief, i.hasBrief]), [['I1', 'Shows ideas in the console', null, true]], 'the board carries no brief text and no other workspace\'s idea');
  assert.equal(board.counts.proposed, 0);
  // One idea, with its brief; another workspace's is refused as one that does not exist.
  const one = await http(c, 'GET', '/api/idea?id=I1');
  assert.equal(one.status, 200);
  assert.equal((one.json['idea'] as { brief: string }).brief, '# Tab\n\nAn ideas tab.\n');
  for (const id of ['I2', 'I9']) {
    const r = await http(c, 'GET', `/api/idea?id=${id}`);
    assert.equal(r.status, 404);
    assert.equal(r.json['error'], `no idea ${id} for workspace acme`);
  }
  assert.equal((await act(c, 'idea', ['drop', 'I2', '--reason=leak'])).status, 404);
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM ideas WHERE id = 2')[0]!.status, 'open');

  // The view's actions, each the CLI command of the same name.
  let r = await act(c, 'idea', ['label', 'I1', 'soon', 'console']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.equal(r.json['command'], 'callboard idea label I1 soon console');
  r = await act(c, 'idea', ['edit', 'I1', '--title=-Shows ideas, first', '--brief=# Tab\n\nAn ideas tab, with filters.\n', '--blocker-kind=decision', '--blocker=which order']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT title, brief, blocker_kind, blocker FROM ideas WHERE id = 1').map((x) => ({ ...x })),
    [{ title: '-Shows ideas, first', brief: '# Tab\n\nAn ideas tab, with filters.\n', blocker_kind: 'decision', blocker: 'which order' }]);
  // Answer: the dialog's text reaches the CLI on stdin; the tab counts the ideas that need you, its workspace's only.
  const needing = async () => ((await http(c, 'GET', '/api/board')).json as { counts: { needsYou: number } }).counts.needsYou;
  assert.equal(await needing(), 1);
  assert.equal((await act(c, 'idea', ['answer', 'I2', 'leak'])).status, 404, 'another workspace\'s idea cannot be answered here');
  assert.equal((await act(c, 'idea', ['answer', 'I1'])).status, 400, 'an answer needs its text');
  r = await act(c, 'idea', ['answer', 'I1', '-By status, then\nby age.']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.equal(r.json['command'], 'callboard idea answer I1 --answer-file -');
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT idea_id, question, answer FROM idea_answers ORDER BY id').map((x) => ({ ...x })),
    [{ idea_id: 1, question: 'which order', answer: '-By status, then\nby age.' }]);
  assert.equal(await needing(), 0);
  const answered = ((await http(c, 'GET', '/api/board')).json as { ideas: { id: string; blockerKind: string; answers: { question: string; answer: string }[] }[] }).ideas.find((i) => i.id === 'I1')!;
  assert.deepEqual([answered.blockerKind, answered.answers.map((a) => [a.question, a.answer])], ['none', [['which order', '-By status, then\nby age.']]]);
  // The dialog's question goes with its answer or drop: once the idea asks another, Callboard refuses it.
  e.cb('idea', 'edit', 'I1', '--blocker-kind', 'decision', '--blocker', 'which colour');
  for (const args of [['answer', 'I1', 'Blue.', '--question=which order'], ['drop', 'I1', '--reason=not needed', '--question=which order']]) {
    r = await act(c, 'idea', args);
    assert.equal(r.json['ok'], false, JSON.stringify(r.json));
    assert.match(String(r.json['output']), /I1 no longer asks "which order": it asks "which colour" now, so nothing was changed/);
  }
  r = await act(c, 'idea', ['answer', 'I1', 'Blue.', '--question=which colour']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.equal(r.json['command'], 'callboard idea answer I1 --answer-file - --question "which colour"');
  r = await act(c, 'idea', ['split', 'I1', 'The table', 'The filters']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.equal(rows(e, 'SELECT 1 FROM ideas WHERE parent = 1').length, 2);
  // Queue: the new-task form runs task add with --idea; another workspace's idea is refused before anything runs.
  r = await act(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=feat/tab', '--template=fakepair', '--brief=Build the tab.', '--idea=I1']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.match(String(r.json['output']), /demo\.2 is linked to idea I1/);
  const leak = await act(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=feat/leak', '--brief=x', '--idea=I2']);
  assert.equal(leak.status, 404);
  assert.equal(leak.json['error'], 'no idea I2 for workspace acme');
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT id, idea FROM tasks WHERE idea IS NOT NULL').map((x) => ({ ...x })), [{ id: 'demo.2', idea: 1 }]);
  const after1 = (await http(c, 'GET', '/api/board')).json as { ideas: { id: string; shown: string; progress: string; labels: string[] }[] };
  assert.deepEqual(after1.ideas.find((i) => i.id === 'I1'), { ...after1.ideas.find((i) => i.id === 'I1'), shown: 'in progress', progress: '1 task: 1 queued; 2 stages: 2 open', labels: ['console', 'soon'] });
  r = await act(c, 'idea', ['done', 'I1']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  r = await act(c, 'idea', ['drop', 'I3', '--reason=folded into I4']);
  assert.equal(r.json['ok'], true, JSON.stringify(r.json));
  assert.deepEqual(rows<Record<string, unknown>>(e, 'SELECT id, status, drop_reason FROM ideas ORDER BY id').map((x) => ({ ...x })), [
    { id: 1, status: 'done', drop_reason: null }, { id: 2, status: 'open', drop_reason: null },
    { id: 3, status: 'dropped', drop_reason: 'folded into I4' }, { id: 4, status: 'open', drop_reason: null },
  ]);
  assert.equal((await act(c, 'idea', ['drop', 'I4'])).status, 400, 'a drop needs its reason');
  assert.equal((await act(c, 'idea', ['rank', 'I4', '1'])).status, 400);
});
