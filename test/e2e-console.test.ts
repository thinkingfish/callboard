// callboard console: the token, Host, and Origin rules; the --client filter;
// live updates over Server-Sent Events after a tick; a developer action run
// as its CLI command; and typing into a session, which must engage the
// typed-prompt hold because the console's text carries no Callboard nonce.
// No browser: the endpoints are tested over HTTP, and the page's script with
// node --check.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { request, type IncomingHttpHeaders } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTHOR_STD, ROOT, basicInitiative, rows, setup, waitForScreen, type Env } from './helpers.ts';

const envs: Env[] = [];
const procs: ChildProcess[] = [];
after(() => {
  procs.forEach((p) => p.kill());
  envs.forEach((e) => e.cleanup());
});

interface Console {
  port: number;
  token: string;
  proc: ChildProcess;
}

function childEnv(e: Env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CALLBOARD_HOME: e.home };
  for (const k of ['CALLBOARD_PARTICIPANT', 'CALLBOARD_TASK', 'CALLBOARD_LAUNCH']) delete env[k];
  return env;
}

/** Runs `callboard <args>` and waits for the console URL it prints. */
function startConsole(e: Env, ...args: string[]): Promise<Console> {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), args, { env: childEnv(e), stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(proc);
  let out = '';
  return new Promise((ok, fail) => {
    const timer = setTimeout(() => fail(new Error(`no console URL within 15s:\n${out}`)), 15_000);
    const look = (d: Buffer) => {
      out += d.toString();
      const m = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out);
      if (m) {
        clearTimeout(timer);
        ok({ port: Number(m[1]), token: m[2]!, proc });
      }
    };
    proc.stdout!.on('data', look);
    proc.stderr!.on('data', look);
    proc.on('exit', (code) => fail(new Error(`console exited ${code}:\n${out}`)));
  });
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
    const req = request({ host: '127.0.0.1', port: c.port, method, path, headers }, (res) => {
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
function subscribe(c: Console): { boards: Board[]; until: (pred: (b: Board) => boolean, what: string, ms?: number) => Promise<Board>; close: () => void } {
  const boards: Board[] = [];
  const waiters: { pred: (b: Board) => boolean; ok: (b: Board) => void }[] = [];
  let buf = '';
  const req = request({ host: '127.0.0.1', port: c.port, path: `/events?token=${c.token}` }, (res) => {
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
        for (const w of [...waiters]) if (w.pred(b)) { waiters.splice(waiters.indexOf(w), 1); w.ok(b); }
      }
    });
  });
  req.end();
  return {
    boards,
    until: (pred, what, ms = 30_000) => {
      const hit = boards.find(pred);
      if (hit) return Promise.resolve(hit);
      return new Promise((ok, fail) => {
        const timer = setTimeout(() => fail(new Error(`no board with ${what} within ${ms}ms; last: ${JSON.stringify(boards.at(-1))?.slice(0, 2000)}`)), ms);
        waiters.push({ pred, ok: (b) => { clearTimeout(timer); ok(b); } });
      });
    },
    close: () => req.destroy(),
  };
}

interface Board {
  streams: { id: string }[];
  tasks: { id: string; sessions: { id: string; typed: unknown; release: string | null; canType: boolean }[] }[];
  attention: { key: string; kind: string; task: string; act: { command: string | null } }[];
  counts: { decisions: number; typed: number };
}

const tick = (e: Env) => e.cb('tick');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function tickUntil(e: Env, pred: () => boolean, ms = 30_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    tick(e);
    if (pred()) return;
    if (Date.now() > end) throw new Error(`condition not met within ${ms}ms\n${e.cb('status')}`);
    await sleep(400);
  }
}

test('every request needs the token and this host; a state change from a foreign origin is refused', async () => {
  const e = setup();
  envs.push(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e, 'console');

  // The page itself, the board, and the event stream all need the token.
  assert.equal((await http(c, 'GET', '/', { token: false })).status, 403);
  assert.equal((await http(c, 'GET', '/?token=wrong', { token: false })).status, 403);
  assert.equal((await http(c, 'GET', `/events`, { token: false })).status, 403);
  assert.equal((await http(c, 'GET', `/api/board`, { headers: { 'X-Callboard-Token': `${c.token}x` } })).status, 403);
  const page = await http(c, 'GET', `/?token=${c.token}`, { token: false });
  assert.equal(page.status, 200);
  assert.match(String(page.headers['content-security-policy']), /script-src 'nonce-[^']+'/);
  assert.equal(page.headers['referrer-policy'], 'no-referrer');
  // The page's script parses, and it never builds markup from strings.
  const script = /<script nonce="[^"]+">([\s\S]*)<\/script>/.exec(page.body)?.[1];
  assert.ok(script, 'the page has its script, with the nonce the policy names');
  assert.doesNotMatch(script, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const file = join(mkdtempSync(join(tmpdir(), 'cb-page-')), 'page.js');
  writeFileSync(file, script);
  execFileSync(process.execPath, ['--check', file]);

  // A DNS-rebinding page reaches 127.0.0.1 under its own name: refused even with the token.
  assert.equal((await http(c, 'GET', '/api/board', { headers: { Host: `evil.example:${c.port}` } })).status, 403);

  // A foreign Origin cannot change anything, even with the token; nor can a form post.
  const before = rows<{ delivery: number }>(e, "SELECT delivery FROM initiatives WHERE id = 'demo'")[0]!.delivery;
  const foreign = await http(c, 'POST', '/api/action', { body: { cmd: 'delivery', args: ['on', 'demo'] }, headers: { Origin: 'http://evil.example' } });
  assert.equal(foreign.status, 403);
  const form = await http(c, 'POST', '/api/action', { body: { cmd: 'delivery', args: ['on', 'demo'] }, headers: { 'Content-Type': 'text/plain', Origin: `http://127.0.0.1:${c.port}` } });
  assert.equal(form.status, 415);
  assert.equal(rows<{ delivery: number }>(e, "SELECT delivery FROM initiatives WHERE id = 'demo'")[0]!.delivery, before, 'nothing changed');

  // From the page's own origin, the same action runs the CLI command.
  const ok = await action(c, 'delivery', ['on', 'demo']);
  assert.equal(ok.ok, true, ok.output ?? ok.error);
  assert.match(ok.output!, /delivery on for demo/);
  assert.equal(rows<{ delivery: number }>(e, "SELECT delivery FROM initiatives WHERE id = 'demo'")[0]!.delivery, 1);

  // Only developer actions: an agent's signal is not one.
  const submit = await action(c, 'submit', ['--task', 'demo.1', '--revision', 'HEAD']);
  assert.equal(submit.status, 400);
  assert.match(submit.error!, /does not run "submit"/);

  // The console reads; it never takes the tick lock, so a tick runs beside it.
  assert.equal(existsSync(join(e.home, 'tick.lock')), false);
  tick(e);
});

test('with --client, nothing about another client reaches the page', async () => {
  const e = setup();
  envs.push(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'hush-branch', '--title', 'Hush title');
  e.cb('plan', 'hush.1', '--template', 'fakepair');
  e.cb('ask', '--task', 'hush.1', '--as', 'fake-author', 'Hush question?');
  tick(e);

  const all = await startConsole(e, 'console');
  const everything = (await http(all, 'GET', '/api/board')).body;
  assert.match(everything, /hush\.1/, 'without --client the console shows every client');

  const c = await startConsole(e, 'console', '--client', 'acme');
  const board = (await http(c, 'GET', '/api/board')).body;
  for (const secret of ['hush', 'Hush', 'globex']) assert.ok(!board.includes(secret), `the board names ${secret}`);
  const sse = subscribe(c);
  const pushed = await sse.until((b) => b.streams.length > 0, 'a first board');
  sse.close();
  assert.ok(!JSON.stringify(pushed).includes('hush'));

  // Acting on another client's task looks the same as acting on no task at all.
  const theirs = await action(c, 'ack', ['hush.1']);
  const none = await action(c, 'ack', ['nope.9']);
  assert.equal(theirs.status, 404);
  assert.equal(theirs.error, 'no task hush.1 for client acme');
  assert.equal(none.error, 'no task nope.9 for client acme');
  assert.equal((await action(c, 'answer', ['Q1', 'leak?'])).status, 404);
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = 1')[0]!.status, 'open');
  const screen = await http(c, 'GET', '/api/screen?participant=hush.1.author');
  assert.equal(screen.status, 404);
});

test('live: a question arrives after a tick, is answered from the console, and typing into a session holds it', async () => {
  const e = setup();
  envs.push(e);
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
  await tickUntil(e, () => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length > 0);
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
  await tickUntil(e, () => rows(e, "SELECT 1 FROM participants WHERE id = ? AND status = 'running' AND state = 'idle'", reviewer).length > 0);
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
  waitForScreen(ref, (s) => /❯ What did the author change\?\n● ready/.test(s));
  const mirror = JSON.parse((await http(c, 'GET', `/api/screen?participant=${reviewer}`)).body) as { ok: boolean; text: string };
  assert.equal(mirror.ok, true);
  assert.match(mirror.text, /What did the author change\?/);

  // The harness's prompt hook reported a prompt with no nonce: the next pass holds the session.
  await tickUntil(e, () => rows(e, 'SELECT 1 FROM participants WHERE id = ? AND typed_at IS NOT NULL', reviewer).length > 0);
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

test('watch --console serves the console from the watcher, which holds the tick lock', async () => {
  const e = setup();
  envs.push(e);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e, 'watch', '--interval', '1', '--console');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as Board;
  assert.deepEqual(board.streams.map((s) => s.id), ['demo']);
  // The watcher's passes go on while it serves: a signal is taken in. (A
  // queued task records no prediction, so that is no evidence.)
  e.cb('ask', '--task', 'demo.1', 'Is the watcher ticking?');
  const end = Date.now() + 15_000;
  while (!rows(e, 'SELECT 1 FROM questions').length && Date.now() < end) await sleep(200);
  assert.ok(rows(e, 'SELECT 1 FROM questions').length > 0, 'the watcher ticked');
  assert.equal(readFileSync(join(e.home, 'tick.lock'), 'utf8'), String(c.proc.pid), 'the watcher holds the lock; its console takes none of its own');
  c.proc.kill();
});
