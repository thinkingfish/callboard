// callboard console with sessions running: live updates over Server-Sent
// Events after a tick; a developer action run as its CLI command; typing
// into a session, which must engage the typed-prompt hold because the
// console's text carries no Callboard nonce; a PR body approved from the
// console; a task started from the repositories view; and the tmux-server
// setting followed. No browser: the endpoints are tested over HTTP. The
// console's server alone is in test/cli-console.test.ts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { type IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import { AUTHOR_STD, ROOT, agentDid, basicInitiative, consoleRequest, killServer, rows, setup, waitFor, waitForScreen, type Env } from './helpers.ts';

const procs: ChildProcess[] = [];
after(() => procs.forEach((p) => p.kill()));

interface Console {
  port: number;
  token: string;
  proc: ChildProcess;
}

function childEnv(e: Env): NodeJS.ProcessEnv {
  return { ...e.env };
}

/** Runs `callboard <args>` and waits for the console URL it prints. */
async function startConsole(e: Env, ...args: string[]): Promise<Console> {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), args, { env: childEnv(e), stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(proc);
  // Before the test's home goes, or a watcher's next pass recreates it.
  e.stopFirst(() => proc.kill('SIGKILL'));
  let out = '';
  let exited: number | null | undefined;
  const look = (d: Buffer) => (out += d.toString());
  proc.stdout!.on('data', look);
  proc.stderr!.on('data', look);
  proc.on('exit', (code) => (exited = code));
  const m = await waitFor('the console URL', () => {
    if (exited !== undefined) throw new Error(`console exited ${exited}:\n${out}`);
    return /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out);
  }, { env: e });
  return { port: Number(m[1]), token: m[2]!, proc };
}

interface Res {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function http(c: Console, method: string, path: string, o: { headers?: Record<string, string>; body?: unknown; token?: boolean } = {}): Promise<Res> {
  const headers: Record<string, string> = { Host: `127.0.0.1:${c.port}`, ...(o.token === false ? {} : { 'X-Callboard-Token': c.token }), ...o.headers };
  const data = o.body === undefined ? undefined : JSON.stringify(o.body);
  if (data !== undefined && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';
  return new Promise((ok, fail) => {
    const req = consoleRequest(c.port, { method, path, headers }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => ok({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on('error', fail);
    req.end(data);
  });
}

const action = (c: Console, cmd: string, args: string[]) =>
  http(c, 'POST', '/api/action', { body: { cmd, args }, headers: { Origin: `http://127.0.0.1:${c.port}` } }).then((r) => ({ status: r.status, ...(JSON.parse(r.body) as { ok: boolean; output?: string; error?: string }) }));

/** A Server-Sent Events subscription: every board pushed, and a wait for one that matches. */
function subscribe(c: Console): { boards: Board[]; until: (pred: (b: Board) => boolean, what: string) => Promise<Board>; close: () => void } {
  const boards: Board[] = [];
  let buf = '';
  const req = consoleRequest(c.port, { path: `/events?token=${c.token}` }, (res) => {
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /text\/event-stream/);
    res.setEncoding('utf8');
    res.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const name = /^event: (.*)$/m.exec(ev)?.[1];
        const data = /^data: (.*)$/m.exec(ev)?.[1];
        if (name !== 'board' || !data) continue;
        const b = JSON.parse(data) as Board;
        boards.push(b);
      }
    });
  });
  req.end();
  return {
    boards,
    until: async (pred, what) => {
      try {
        return await waitFor(`a board with ${what}`, () => boards.find(pred));
      } catch (err) {
        throw new Error(`${(err as Error).message}; last board: ${JSON.stringify(boards.at(-1))?.slice(0, 2000)}`);
      }
    },
    close: () => req.destroy(),
  };
}

interface Board {
  streams: { id: string }[];
  tasks: { id: string; sessions: { id: string; typed: unknown; release: string | null; canType: boolean }[] }[];
  attention: { key: string; kind: string; task: string; act: { command: string | null }; question: { id: number; kind: string; asker: string | null; doc: { path: string; text: string } | null } | null; participant?: string | null; attach: { command: string | null; note: string } | null }[];
  counts: { decisions: number; typed: number };
}

test('live: a question arrives after a tick, is answered from the console, and typing into a session holds it', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [{ ask: 'Per request or per operation?' }] }, AUTHOR_STD[1]],
    reviewer: [],
  });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);

  const c = await startConsole(e, 'console');
  const sse = subscribe(c);
  const first = await sse.until(() => true, 'a first board');
  assert.equal(first.counts.decisions, 0);

  // The author asks; the board shows the decision only once a tick has ingested it.
  await e.tickUntil('the open question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length > 0);
  const asked = await sse.until((b) => b.attention.some((i) => i.kind === 'decision'), 'the decision item');
  const item = asked.attention.find((i) => i.kind === 'decision')!;
  assert.equal(item.task, task);
  assert.equal(item.act.command, 'answer Q1 ', 'a puts the answer command on the command line');
  assert.equal(asked.counts.decisions, 1);

  // Answering runs callboard answer.
  const answered = await action(c, 'answer', ['Q1', 'per request']);
  assert.equal(answered.ok, true, answered.output ?? answered.error);
  assert.match(answered.output!, /Q1 answered; Callboard delivers it to the asker/);
  assert.deepEqual(rows(e, 'SELECT status, answer, answered_via FROM questions WHERE id = 1').map((r) => ({ ...(r as object) })), [{ status: 'answered', answer: 'per request', answered_via: 'callboard' }]);
  await sse.until((b) => b.counts.decisions === 0, 'the decision gone');

  // The reviewer has nothing to do yet: it sits idle at its prompt.
  const reviewer = `${task}.reviewer`;
  await e.tickUntil('the reviewer running and idle', () => rows(e, "SELECT 1 FROM participants WHERE id = ? AND status = 'running' AND state = 'idle'", reviewer).length > 0);
  const ref = rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM participants WHERE id = ?', reviewer)[0]!.adapter_ref;
  const ready = await sse.until((b) => !!b.tasks[0]?.sessions.find((s) => s.id === reviewer)?.canType, 'the reviewer open to typing');
  assert.equal(ready.tasks[0]!.sessions.find((s) => s.id === reviewer)!.typed, null);

  // Text that looks like Callboard's own prompt would not hold delivery, so the console refuses it.
  const disguised = await http(c, 'POST', '/api/type', { body: { participant: reviewer, text: '[callboard handoff H1] hi' }, headers: { Origin: `http://127.0.0.1:${c.port}` } });
  assert.equal(disguised.status, 400);
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE participant_id = ? AND event = 'UserPromptSubmit'", reviewer).length, 1, 'only the briefing reached it');

  // Typing: the text goes in by bracketed paste, as if typed in tmux.
  const typed = await http(c, 'POST', '/api/type', { body: { participant: reviewer, text: 'What did the author change?' }, headers: { Origin: `http://127.0.0.1:${c.port}` } });
  assert.equal(typed.status, 200, typed.body);
  await waitForScreen(e, ref, 'the reviewer to answer the typed prompt', (s) => /❯ What did the author change\?\n● ready/.test(s));
  const mirror = JSON.parse((await http(c, 'GET', `/api/screen?participant=${reviewer}`)).body) as { ok: boolean; text: string };
  assert.equal(mirror.ok, true);
  assert.match(mirror.text, /What did the author change\?/);

  // The harness's prompt hook reported a prompt with no nonce: the next pass holds the session.
  await e.tickUntil('the typed prompt recorded', () => rows(e, 'SELECT 1 FROM participants WHERE id = ? AND typed_at IS NOT NULL', reviewer).length > 0);
  const prompts = rows<{ payload: string }>(e, "SELECT payload FROM hook_events WHERE participant_id = ? AND event = 'UserPromptSubmit' ORDER BY at, spool_name", reviewer)
    .map((r) => (JSON.parse(r.payload) as { nonces: string[] }).nonces);
  assert.equal(prompts.length, 2);
  assert.deepEqual(prompts[1], [], "the console's prompt carries no Callboard nonce");
  const held = await sse.until((b) => !!b.tasks[0]?.sessions.find((s) => s.id === reviewer)?.typed, 'the typed hold');
  assert.equal(held.tasks[0]!.sessions.find((s) => s.id === reviewer)!.release, `release ${reviewer}`);
  assert.ok(held.attention.some((i) => i.kind === 'typed' && i.act.command === `release ${reviewer}`));
  assert.equal(held.counts.typed, 1);
  assert.match(e.cb('probe', reviewer), /deliverable now: no \(.*typed into at/);

  // The release button runs callboard release.
  const released = await action(c, 'release', [reviewer]);
  assert.equal(released.ok, true, released.output);
  assert.match(released.output!, /released \(typed into at/);
  await sse.until((b) => b.tasks[0]?.sessions.find((s) => s.id === reviewer)?.typed === null && b.counts.typed === 0, 'the hold released');
  sse.close();
});

test('a PR body asked with --kind pr-body is read, edited, and approved from the console, and the author gets the path of your version', async (t) => {
  const e = setup(t);
  const body = '## TL;DR\n\nAdds the answer dialog.\n';
  const file = join(e.dir, 'pr-body.md');
  const prof = e.profile('acme', {
    author: [
      { match: 'You are the author', do: [{ commit: { file: 'draft.md', text: 'draft\n', message: 'Draft' } }, { submit: { inputs: [] } }] },
      // Asked once the review converged (before that it would wait); the author's file changes after asking.
      { match: 'draft the PR body', do: [{ askDoc: { file, text: body, question: 'PR body ready for feat/demo: the answer dialog' } }, { write: { file, text: 'the author edited the file after asking\n' } }] },
      { match: 'The developer answered', do: [{ quote: '^Answer: ' }] },
    ],
    reviewer: [{ match: 'Review request', do: [{ checkout: '' }, { note: { role: 'reviewer', verdict: 'converged', body: 'Nothing actionable.' } }] }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  // No advisor here: with one, an edited body goes to its check first (test/e2e-advisor-pool.test.ts).
  e.cb('pref', 'set', 'advisor', 'off');
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('delivery', 'on', 'demo');
  e.cb('start', task);
  const c = await startConsole(e, 'console');
  const sse = subscribe(c);

  // The author asks; the board carries the body Callboard copied, which the page renders.
  await e.tickUntil('the open question', () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length > 0);
  const asked = await sse.until((b) => b.attention.some((i) => i.question?.kind === 'pr-body'), 'the PR-body question');
  const q = asked.attention.find((i) => i.question?.kind === 'pr-body')!.question!;
  assert.equal(q.doc!.text, body, 'the copy from when the author asked');
  assert.equal(q.asker, `${task}.author`);

  // The dialog's Approve, with an edited sentence: the console's answer action, the body on stdin.
  const edited = body.replace('Adds the answer dialog.', 'Adds the answer dialog to the console.');
  const r = await action(c, 'answer', [`Q${q.id}`, '--approve', `--body=${edited}`]);
  assert.equal(r.ok, true, r.output ?? r.error);
  const v2 = rows<{ path: string; text: string; by: string }>(e, 'SELECT path, text, by FROM documents WHERE question_id = ? AND version = 2', q.id)[0]!;
  assert.deepEqual({ ...v2 }, { path: join(e.home, 'documents', `Q${q.id}`, 'v2-developer.md'), text: edited, by: 'developer' });
  assert.match(r.output!, /answered/);
  // A form the dialog does not send is refused.
  const bad = await action(c, 'answer', [`Q${q.id}`, '--approve', '--force']);
  assert.equal(bad.status, 400);
  await sse.until((b) => !b.attention.some((i) => i.key === `decision:Q${q.id}`), 'the question resolved');

  // The author receives "open it" and the path of your version, in its session, which the console mirrors.
  const ref = rows<{ adapter_ref: string }>(e, 'SELECT adapter_ref FROM participants WHERE id = ?', `${task}.author`)[0]!.adapter_ref;
  await e.tickUntil('the answer sent with the approved body', () => rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE kind = 'answer' AND status = 'sent'").some((h) => h.prompt.includes(`Answer: open it. Use the body at ${v2.path} exactly`)));
  await waitForScreen(e, ref, 'the answer on the author\'s screen', (s) => s.includes(`● Answer: open it. Use the body at ${v2.path} exactly`));
  const mirror = JSON.parse((await http(c, 'GET', `/api/screen?participant=${task}.author`)).body) as { ok: boolean; text: string };
  assert.match(mirror.text, /v2-developer\.md exactly/);
  sse.close();
});

// Needs a server of the test's own to move to; on the shared default server there is none.
const shared = process.env['CALLBOARD_TEST_SHARED_TMUX'] === '1' && 'runs only on a tmux server of its own';

test('a watcher and console started before the tmux-server setting changes follow it to the new server', { skip: shared }, async (t) => {
  const e = setup(t);
  // Without the variable, Callboard here takes its server from the setting
  // alone, as it does outside tests. The setting names the test's own server
  // only after the watcher has started.
  delete e.env['CALLBOARD_TMUX_SERVER'];
  const old = `${e.server}-old`;
  e.stopFirst(() => killServer(old));
  const prof = e.profile('acme');
  basicInitiative(e, { profileDir: prof });
  e.cb('config', 'set', 'tmux-server', old);
  const c = await startConsole(e, 'watch', '--interval', '1', '--console');
  assert.match(e.cb('config', 'set', 'tmux-server', e.server), new RegExp(`tmux -L ${e.server}`));
  e.cb('plan', 'demo.1', '--template', 'fakepair', '--role', 'author');
  e.cb('start', 'demo.1');
  assert.equal(e.sessions().length, 1, 'the session starts on the new server');
  // The watcher's passes confirm it there, which they could not on the old server.
  await waitFor('the watcher confirming the author running', () => rows(e, "SELECT 1 FROM participants WHERE id = 'demo.1.author' AND status = 'running'").length === 1, { env: e });
  await waitFor('the author started', () => agentDid(prof, 'started'), { env: e });
  const screen = await http(c, 'GET', '/api/screen?participant=demo.1.author');
  assert.equal(screen.status, 200, screen.body);
  assert.match((JSON.parse(screen.body) as { text: string }).text, /fake-agent/);
});

const getJson = async <T>(c: Console, path: string): Promise<{ status: number } & T> => {
  const r = await http(c, 'GET', path);
  return { status: r.status, ...(JSON.parse(r.body) as T) };
};

test('from the repositories view: a pair task is added, planned, and started, another is queued behind it, and the queued one\'s brief is edited', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme', { author: AUTHOR_STD }) });
  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as {
    templates: { name: string; shape: string }[]; clients: { name: string; profiles: { harness: string; profile: string }[] }[];
    repos: { path: string; defaultBranch: string; quiet: boolean }[];
  };
  assert.ok(board.templates.some((x) => x.name === 'fakepair' && x.shape === 'pair'));
  assert.deepEqual(board.clients, [{ name: 'acme', color: 'blue', profiles: [{ harness: 'fake', profile: join(e.dir, 'profile-acme') }] }]);
  assert.deepEqual(board.repos.map((r) => [r.path, r.defaultBranch, r.quiet]), [[e.repo, 'main', false]]);

  // The branch: named from the title, and checked to be free.
  const q = (s: string) => encodeURIComponent(s);
  const named = await getJson<{ name: string; where: string | null; suggested: boolean }>(c, `/api/branch?repo=${q(e.repo)}&title=${q('Adds the form to the console')}&initiative=demo`);
  assert.deepEqual([named.name, named.where, named.suggested], ['adds-the-form', null, true]);
  e.git('branch', 'taken');
  assert.equal((await getJson<{ where: string }>(c, `/api/branch?repo=${q(e.repo)}&name=taken`)).where, 'here');
  // demo.1 is queued on feat/demo, which git does not have yet: still not free.
  assert.equal((await getJson<{ where: string }>(c, `/api/branch?repo=${q(e.repo)}&name=feat/demo`)).where, "as demo.1's branch");
  // feat-demo would share demo.1's worktree directories (I57).
  assert.equal((await getJson<{ where: string }>(c, `/api/branch?repo=${q(e.repo)}&name=feat-demo`)).where, "as the name of demo.1's worktree directories");
  assert.equal((await getJson<{ valid: boolean }>(c, `/api/branch?repo=${q(e.repo)}&name=${q('bad..name')}`)).valid, false);

  // Add and plan, then Start now.
  const add = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=adds-the-form', '--base=main', '--template=fakepair', '--brief=Build the form.\nWith two lines.', '--title=Adds the form to the console']);
  assert.equal(add.ok, true, add.output);
  assert.match(add.output!, /^task demo\.2 added in /);
  assert.deepEqual({ ...rows<object>(e, "SELECT brief, title, template FROM tasks WHERE id = 'demo.2'")[0] }, { brief: 'Build the form.\nWith two lines.', title: 'Adds the form to the console', template: 'fakepair' });
  const plan = await action(c, 'plan', ['demo.2', '--template=fakepair']);
  assert.equal(plan.ok, true, plan.output);
  assert.match(plan.output!, /Launch plan for demo\.2[\s\S]*Branch adds-the-form in .*: new: starts from (origin\/)?main at [0-9a-f]{10}[\s\S]*workspace profile/);
  const start = await action(c, 'start', ['demo.2']);
  assert.equal(start.ok, true, start.output);
  assert.match(start.output!, /demo\.2\.author: started/);

  // Queue another behind it, and edit its brief while it waits.
  const next = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=next', '--template=fakepair', '--brief=First draft.', '--after=demo.2']);
  assert.match(next.output!, /task demo\.3 added[\s\S]*demo\.3 is queued after demo\.2/);
  assert.equal((await action(c, 'plan', ['demo.3', '--template=fakepair'])).ok, true);
  const edit = await action(c, 'task', ['brief', 'demo.3', '--brief=Second draft.']);
  assert.equal(edit.ok, true, edit.output);
  assert.equal(rows<{ brief: string }>(e, "SELECT brief FROM tasks WHERE id = 'demo.3'")[0]!.brief, 'Second draft.');
  const after = JSON.parse((await http(c, 'GET', '/api/board')).body) as { tasks: { id: string; brief: string | null }[] };
  assert.equal(after.tasks.find((x) => x.id === 'demo.3')!.brief, 'Second draft.');
  assert.equal(after.tasks.find((x) => x.id === 'demo.2')!.brief, null, 'a started task\'s brief is not offered for editing');
  // The started one's brief is the exchange's.
  const refused = await action(c, 'task', ['brief', 'demo.2', '--brief=Changed.']);
  assert.equal(refused.ok, false);
  assert.match(refused.output!, /demo\.2's brief can no longer change: demo\.2\.author has started/);
  assert.equal((await action(c, 'task', ['title', 'demo.2', 'Lets', 'you', 'start', 'tasks'])).ok, true);
  assert.equal(rows<{ title: string }>(e, "SELECT title FROM tasks WHERE id = 'demo.2'")[0]!.title, 'Lets you start tasks');

  // Hold and release the queued one through the action list.
  const held = await action(c, 'task', ['hold', 'demo.3']);
  assert.equal(held.ok, true, held.output);
  assert.match(held.output!, /demo\.3 is held/);
  const heldBoard = JSON.parse((await http(c, 'GET', '/api/board')).body) as { tasks: { id: string; stage: string }[] };
  assert.equal(heldBoard.tasks.find((x) => x.id === 'demo.3')!.stage, 'planned after demo.2, held, not started');
  assert.match((await action(c, 'task', ['unhold', 'demo.3'])).output!, /demo\.3 is released; it still waits for demo\.2/);
  assert.equal((await action(c, 'task', ['hold', 'demo.3', 'extra'])).status, 400);

  // The form adds a task held: a delegate with ready cannot plan or start it while you read its plan; Queue releases it.
  e.cb('delegate', 'add', 'claude-lead', '--what', 'ready', '--initiative', 'demo');
  const form = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=form-held', '--template=fakepair', '--hold=yes', '--brief=Held while read.']);
  assert.match(form.output!, /demo\.4 is queued and held/);
  assert.equal((await action(c, 'plan', ['demo.4', '--template=fakepair'])).ok, true);
  const early = e.cbRaw({}, 'start', 'demo.4', '--as', 'claude-lead');
  assert.equal(early.status, 2, early.out);
  assert.match(early.out, /start: demo\.4 is held/);
  assert.equal(rows(e, "SELECT 1 FROM launches l JOIN participants p ON p.id = l.participant_id WHERE p.task_id = 'demo.4'").length, 0);
  assert.match((await action(c, 'task', ['unhold', 'demo.4'])).output!, /demo\.4 is released and \[ready\]/);
  assert.match(e.cb('delegated'), /\[ready\] Initiative demo · demo\.4/);
  assert.equal((await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=form-bad', '--hold=no'])).status, 400);
  e.cb('delegate', 'rm', 'claude-lead', '--what', 'ready');

  // Discard: a task no session has worked on goes; a flag the action list does not know is refused before anything runs.
  await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=throwaway', '--brief=x']);
  assert.match((await action(c, 'task', ['discard', 'demo.5'])).output!, /demo\.5 discarded/);
  // A suggestion skips a branch a queued task holds before git has it.
  e.cb('task', 'add', 'demo', '--title', 'Queued before this');
  assert.equal((await getJson<{ name: string }>(c, `/api/branch?repo=${q(e.repo)}&title=${q('Queued before this one')}&initiative=demo`)).name, 'queued-before-this-2');
  const bad = await action(c, 'task', ['add', 'demo', '--repo', e.repo]);
  assert.equal(bad.status, 400);
  assert.match(bad.error!, /task add takes --repo=, --branch=/);
});
