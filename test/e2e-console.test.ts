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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WORKER_GATE } from '../src/consoleworker.ts';
import { AUTHOR_STD, ROOT, advance, agentDid, basicInitiative, fakeGh, killServer, rows, setup, waitFor, waitForScreen, type Env } from './helpers.ts';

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
function startConsole(e: Env, ...args: string[]): Promise<Console> {
  return startConsoleWith(e, {}, ...args);
}

/** startConsole with more in its environment. */
async function startConsoleWith(e: Env, env: NodeJS.ProcessEnv, ...args: string[]): Promise<Console> {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), args, { env: { ...childEnv(e), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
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

/** How the console says its board stands (its state event). */
interface BoardState {
  building: number | null;
  age: number | null;
  error: string | null;
  restarted: string | null;
}

/** A Server-Sent Events subscription: every board and state pushed, and a wait for a board that matches. */
function subscribe(c: Console): { boards: Board[]; states: BoardState[]; until: (pred: (b: Board) => boolean, what: string) => Promise<Board>; close: () => void } {
  const boards: Board[] = [];
  const states: BoardState[] = [];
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
        if (name === 'state' && data) states.push(JSON.parse(data) as BoardState);
        if (name !== 'board' || !data) continue;
        const b = JSON.parse(data) as Board;
        boards.push(b);
      }
    });
  });
  req.end();
  return {
    boards,
    states,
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
  tasks: { id: string; title: string; sessions: { id: string; typed: unknown; release: string | null; canType: boolean }[] }[];
  attention: { key: string; kind: string; task: string; act: { command: string | null }; question: { id: number; kind: string; asker: string | null; doc: { path: string; text: string } | null } | null; participant?: string | null; attach: { command: string | null; note: string } | null }[];
  counts: { decisions: number; typed: number };
}

const tick = (e: Env) => e.cb('tick');

test('every request needs the token and this host; a state change from a foreign origin is refused', async (t) => {
  const e = setup(t);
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
  const file = join(e.dir, 'page.js');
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

  // ack and close take the report the dialog shows (--report=R<n>), which the CLI checks; nothing else.
  const bound = await action(c, 'ack', ['demo.1', '--report=R7']);
  assert.equal(bound.ok, false);
  assert.match(bound.output ?? bound.error ?? '', /demo\.1 has no report R7; nothing acknowledged/);
  for (const [cmd, args] of [['ack', ['demo.1', '--force']], ['ack', ['demo.1', '--report=7']], ['close', ['demo.1', '--report=R1; rm']]] as const) {
    assert.equal((await action(c, cmd, [...args])).status, 400, `${cmd} ${args.join(' ')} is refused`);
  }

  // The console reads; it never takes the tick lock, so a tick runs beside it.
  assert.equal(existsSync(join(e.home, 'tick.lock')), false);
  tick(e);
});

/** The process's children that exited and were not reaped: what an event loop that never runs leaves behind. */
function zombies(pid: number): string[] {
  const out: string[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try {
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const [state, ppid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      if (state === 'Z' && Number(ppid) === pid) out.push(stat.slice(0, stat.lastIndexOf(')') + 1));
    } catch {
      /* it went */
    }
  }
  return out;
}

/** A request that must answer while a board build is held: one that waits on the build fails here, not at the test's timeout. */
function prompt<T>(what: string, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<never>((_, fail) => setTimeout(() => fail(new Error(`${what} did not answer while the board build was held`)), 30_000).unref())]);
}

test('a board build that does not finish holds up no request: the page, the usage, and actions answer, and the page says how old its board is', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // The console's workers wait at these gates (src/consoleworker.ts); both open to start with.
  const gates = join(e.dir, 'gates');
  mkdirSync(gates);
  const gate = (name: string) => join(gates, name);
  const passed = (role: string) => (existsSync(gate(`${role}.passed`)) ? readFileSync(gate(`${role}.passed`), 'utf8').split('\n').filter(Boolean).length : 0);
  const titleOf = (b: Board) => b.tasks.find((x) => x.id === 'demo.2')?.title;
  writeFileSync(gate('board'), '');
  writeFileSync(gate('usage'), '');
  const c = await startConsoleWith(e, { [WORKER_GATE]: gates }, 'console');
  const sse = subscribe(c);
  await sse.until((b) => b.streams.some((s) => s.id === 'demo'), 'the workstream');

  // Hold the board's builds: the next one waits at the gate before it reads anything.
  rmSync(gate('board'));
  advance(e, 11_000);
  await waitFor('a board build waiting at its gate', () => existsSync(gate('board.waiting')), { env: e });
  const shown = sse.boards.length;

  // Meanwhile the page, the usage pane, and actions all answer.
  const page = await prompt('the page', http(c, 'GET', `/?token=${c.token}`, { token: false }));
  assert.equal(page.status, 200);
  const usage = await prompt('the usage', http(c, 'GET', '/api/usage?rows=task&since=all'));
  assert.equal(usage.status, 200, usage.body);
  assert.equal((JSON.parse(usage.body) as { ok: boolean }).ok, true);
  const add = await prompt('task add', action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=while-held', '--template=fakepair', '--title=Added while the board was held']));
  assert.equal(add.ok, true, add.output);
  // The action's command exited, and the console reaped it.
  await waitFor('no unreaped children of the console', () => zombies(c.proc.pid!).length === 0, { env: e });
  assert.equal(sse.boards.length, shown, 'no board came while the build was held');

  // The page hears how old its board is once the build has run a while.
  advance(e, 5_000);
  const slow = await waitFor('a state that says the build is slow', () => sse.states.find((s) => s.building !== null && s.building >= 3), { env: e });
  assert.ok(slow.age !== null && slow.age >= 5, JSON.stringify(slow));
  assert.equal(slow.error, null);

  // The worker stops: the console says so and starts another, whose build covers the task added and waits at the gate too.
  writeFileSync(gate('board.exit'), '');
  const stopped = await waitFor('a state that says the worker stopped', () => sse.states.find((s) => s.restarted !== null), { env: e });
  assert.match(stopped.restarted!, /exited with code 3/);
  await waitFor('the new board worker waiting at its gate', () => existsSync(gate('board.waiting')), { env: e });

  // GET /api/board joins the build that covers the added task, rather than answering with the board from before it.
  const joined = http(c, 'GET', '/api/board');
  writeFileSync(gate('board'), '');
  const current = await prompt('the board request', joined);
  assert.equal(current.status, 200, current.body);
  assert.equal(titleOf(JSON.parse(current.body) as Board), 'Added while the board was held');
  await sse.until((b) => titleOf(b) === 'Added while the board was held', 'the task added while the build was held');

  // A request whose changes no build covers in time says so, rather than answering with an older board.
  rmSync(gate('board'));
  assert.equal((await prompt('task title', action(c, 'task', ['title', 'demo.2', 'Retitled while held']))).ok, true);
  let late: Res | null = null;
  void http(c, 'GET', '/api/board').then((r) => (late = r));
  await waitFor('the board request past its deadline', () => {
    if (!late) advance(e, 16_000);
    return late;
  }, { env: e });
  assert.equal(late!.status, 503, late!.body);
  assert.match((JSON.parse(late!.body) as { error: string }).error, /^the board does not show yet what changed before this request: no build covering it finished within 15s$/);
  writeFileSync(gate('board'), '');
  await sse.until((b) => titleOf(b) === 'Retitled while held', 'the title set while the build was held');
  await waitFor('a state with no build running', () => {
    const s = sse.states.at(-1);
    return s && s.building === null && s.error === null;
  }, { env: e });

  // Changes while a build that already has its answer is held: once it answers, one more build follows, with the last of them.
  writeFileSync(gate('board.held'), '');
  advance(e, 11_000);
  await waitFor('a board build holding its answer', () => existsSync(gate('board.held.waiting')), { env: e });
  const before = passed('board');
  for (const title of ['First retitle', 'Second retitle', 'Third retitle']) {
    assert.equal((await prompt('task title', action(c, 'task', ['title', 'demo.2', title]))).ok, true);
  }
  rmSync(gate('board.held'));
  await sse.until((b) => titleOf(b) === 'Third retitle', 'the last title set while the answer was held');
  assert.equal(passed('board') - before, 1, 'one build after the held one, not one for each change');
  assert.ok(!sse.boards.some((b) => titleOf(b) === 'First retitle' || titleOf(b) === 'Second retitle'), 'no build ran for the titles in between');

  // A usage read that takes too long answers with an error, and the next one is served by a new worker.
  rmSync(gate('usage'));
  const slowUsage = http(c, 'GET', '/api/usage?rows=task&since=all');
  await waitFor('a usage read waiting at its gate', () => existsSync(gate('usage.waiting')), { env: e });
  advance(e, 21_000);
  const timedOut = await prompt('the usage read past its deadline', slowUsage);
  assert.equal(timedOut.status, 504, timedOut.body);
  assert.match((JSON.parse(timedOut.body) as { error: string }).error, /reading the usage took longer than 20s, so Callboard stopped it: choose a shorter range or fewer dimensions/);
  writeFileSync(gate('usage'), '');
  assert.equal((await prompt('the next usage read', http(c, 'GET', '/api/usage?rows=task&since=all'))).status, 200);
  sse.close();
});

test('a script that only asks GET /api/board sees a change outside the database once its board is 10 s old', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // No event stream: nothing but these requests asks the console for a board.
  const c = await startConsole(e, 'console');
  const remotes = async () => {
    const r = await http(c, 'GET', '/api/board');
    assert.equal(r.status, 200, r.body);
    return (JSON.parse(r.body) as { repos: { path: string; remote: string | null }[] }).repos.find((x) => x.path === e.repo)?.remote;
  };
  assert.equal(await remotes(), null);
  // git changes, and the database does not: the board takes it in once it is as old as the page's would be rebuilt.
  e.git('remote', 'add', 'origin', 'https://example.org/new.git');
  advance(e, 11_000);
  assert.equal(await remotes(), 'example.org/new');
});

test('with --client, nothing about another client reaches the page', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'hush-branch', '--title', 'Hush title');
  e.cb('plan', 'hush.1', '--template', 'fakepair');
  e.cb('ask', '--task', 'hush.1', '--as', 'fake-author', 'Hush question?');
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  tick(e);
  // A call by each client's author, as the watcher keeps them (written directly here).
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, task, model] of [[901, 'demo.1', 'claude-opus-5-5'], [902, 'hush.1', 'hush-model']] as const) {
    db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'r', '2026-11-30T10:00:00.000Z')").run(n, `${task}.author`);
    db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, ?, '/t.jsonl', 1, '2026-11-30T10:00:00.000Z', ?, 1000, 10)").run(`k${n}`, n, model);
  }
  db.close();

  const all = await startConsole(e, 'console');
  const usage = JSON.parse((await http(all, 'GET', '/api/usage?by=client&by=model&since=all')).body) as { usage: { estimate: boolean; rows: { keys: string[] }[] } };
  assert.equal(usage.usage.estimate, true);
  assert.deepEqual(usage.usage.rows.map((r) => r.keys), [['acme'], ['acme', 'claude-opus-5-5'], ['globex'], ['globex', 'hush-model']], 'every client\'s usage without --client');
  const pv = JSON.parse((await http(all, 'GET', '/api/usage?rows=client&cols=model&measure=calls&where=client%3Dacme&since=all')).body) as { usage: { colKeys: string[]; rows: { keys: string[]; cells: { calls: number }[] }[] } };
  assert.deepEqual([pv.usage.colKeys, pv.usage.rows.map((r) => [r.keys, r.cells.map((c) => c.calls)])], [['claude-opus-5-5'], [[['acme'], [1]]]], 'a pivot, filtered');
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&measure=money')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&measure=coverage')).status, 400, 'coverage needs a skill');
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&where=size%3D1')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?by=size')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?by=task&since=yesterday')).status, 400);
  const everything = (await http(all, 'GET', '/api/board')).body;
  assert.match(everything, /hush\.1/, 'without --client the console shows every client');

  const c = await startConsole(e, 'console', '--client', 'acme');
  const board = (await http(c, 'GET', '/api/board')).body;
  for (const secret of ['hush', 'Hush', 'globex']) assert.ok(!board.includes(secret), `the board names ${secret}`);
  const mine = (await http(c, 'GET', '/api/usage?by=task&by=model&since=all')).body;
  assert.match(mine, /demo\.1/);
  for (const secret of ['hush', 'globex']) assert.ok(!mine.includes(secret), `the usage names ${secret}`);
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

test('delegated items reach the page with their notes, and take takes one back, only within --client', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/a', '--title', 'Task A');
  e.git('branch', 'feat/a');
  e.cb('assign', 'demo.2', '--role', 'reviewer', '--agent', 'rev-demo', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', 'demo.2', '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/a', '-m', 'Nothing actionable.');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  tick(e);
  e.cb('note', 'demo.2', 'drafting the PR body', '--as', 'lead');

  // Another client's console cannot take it back, by task or by item, and cannot tell it exists.
  const other = await startConsole(e, 'console', '--client', 'globex');
  assert.equal((await action(other, 'take', ['demo.2'])).error, 'no task demo.2 for client globex');
  assert.equal((await action(other, 'take', ['converged:demo.2:1'])).error, 'no attention item converged:demo.2:1 for client globex');
  assert.equal((await action(other, 'take', ['converged:nope.9:1'])).error, 'no attention item converged:nope.9:1 for client globex');

  const c = await startConsole(e, 'console', '--client', 'acme');
  const b = JSON.parse((await http(c, 'GET', '/api/board')).body) as { counts: { attention: number; delegated: number; nearStale: number }; delegatedSummary: string; attention: { key: string; notes: { text: string }[]; takeRef: string; delegated: { leftMin: number; command: string } }[] };
  assert.equal(b.counts.delegated, 1);
  assert.equal(b.counts.nearStale, 0);
  assert.equal(b.delegatedSummary, '1 delegated to lead');
  const i = b.attention.find((x) => x.key === 'converged:demo.2:1')!;
  assert.deepEqual(i.notes.map((n) => n.text), ['drafting the PR body']);
  assert.equal(i.takeRef, 'demo.2');
  assert.ok(i.delegated.leftMin >= 29);
  assert.match(i.delegated.command, /^callboard ack demo\.2 --as lead/);

  const r = await action(c, 'take', [i.key]);
  assert.ok(r.ok, r.output);
  assert.match(r.output!, /\[converged\] demo\.2: taken back from lead/);
  assert.equal(rows(e, 'SELECT 1 FROM take_backs').length, 1);
});

test('with delivery off, attention shows the relay and its commands; the shadow view and its marks are gone', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme');
  basicInitiative(e, { profileDir: prof });
  e.cb('assign', 'demo.1', '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', prof);
  e.cb('assign', 'demo.1', '--role', 'reviewer', '--agent', 'codex-reviewer', '--harness', 'codex', '--profile', prof);
  e.git('checkout', '-qb', 'feat/demo');
  e.git('commit', '-q', '--allow-empty', '-m', 'work');
  tick(e);
  e.cb('submit', '--task', 'demo.1', '--revision', 'HEAD', '--as', 'claude-author');
  tick(e);
  assert.ok(rows(e, "SELECT 1 FROM predictions WHERE task_id = 'demo.1'").length > 0, 'predictions are still recorded');

  const c = await startConsole(e, 'console', '--client', 'acme');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as Board & Record<string, unknown> & { counts: Record<string, number> };
  // The relay is an attention item; a shows its shell command, which names the new commands.
  const relay = board.attention.find((i) => i.kind === 'relay')! as Board['attention'][number] & { act: { run: string | null } };
  assert.equal(relay.key, 'relay:demo.1:submission:1');
  assert.equal(relay.act.run, "callboard relay show demo.1, paste it into codex-reviewer's session, then: callboard relay done demo.1 submission:1");
  // A dialog opened on it (b) names the reviewer's session, whose turn it is, not the author's.
  assert.equal(relay.participant, 'demo.1.reviewer');
  assert.match(relay.attach!.note, /^reviewer codex-reviewer is an external session/);
  // Nothing of the shadow view is left on the board, the server, or its actions.
  assert.deepEqual(['shadow', 'shadowAll'].filter((k) => k in board), []);
  assert.deepEqual(['shadow', 'shadowHidden'].filter((k) => k in board.counts), []);
  assert.equal((await http(c, 'GET', '/api/shadow?task=demo.1')).status, 404);
  const mark = await action(c, 'shadow', ['mark', 'P1', 'right']);
  assert.equal(mark.status, 400);
  assert.match(mark.error!, /^the console does not run "shadow"/);
});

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
  const body = '## Summary\n\nAdds the answer dialog.\n';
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

test("the approval dialog's diff: the change at the commit the body was asked for, only within --client, and what is said when there is none", async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  const commitOn = (branch: string, files: Record<string, string>, message: string) => {
    e.git('checkout', '-q', branch);
    for (const [f, text] of Object.entries(files)) writeFileSync(join(e.repo, f), text);
    e.git('add', '.');
    e.git('commit', '-qm', message);
    const sha = e.git('rev-parse', 'HEAD');
    e.git('checkout', '-q', 'main');
    return sha;
  };
  // demo.2 changes the spec and a lockfile on feat/a; main moves on meanwhile, and the diff leaves that out.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/a', '--title', 'Task A');
  e.git('branch', 'feat/a');
  const asked = commitOn('feat/a', { 'spec.md': 'milestone spec, revised\n', 'package-lock.json': '{}\n' }, 'revise the spec');
  const fork = e.git('merge-base', 'main', 'feat/a');
  commitOn('main', { 'other.md': 'only on main\n' }, 'main moves on');
  e.cb('assign', 'demo.2', '--role', 'reviewer', '--agent', 'rev-demo', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', 'demo.2', '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/a', '-m', 'Nothing actionable.');
  const file = join(e.dir, 'pr-body.md');
  writeFileSync(file, '## Summary\n\nRevises the spec.\n');
  e.cb('ask', '--task', 'demo.2', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, '--as', 'claude-author', 'PR body ready for feat/a');
  // Another client's question, and one on a task whose review has not converged.
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'feat/h', '--title', 'Hush task');
  e.cb('ask', '--task', 'hush.1', 'Which name?');
  e.cb('ask', '--task', 'demo.1', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, 'PR body ready for feat/demo');
  e.cb('tick');
  const qs = rows<{ id: number; task_id: string; commit_sha: string | null }>(e, 'SELECT id, task_id, commit_sha FROM questions ORDER BY id');
  const [q1, theirs, early] = qs;
  assert.deepEqual(qs.map((x) => [x.task_id, x.commit_sha]), [['demo.2', asked], ['hush.1', null], ['demo.1', null]], 'the converged commit is recorded with a PR-body question');
  // After the question, the branch moves on and converges again: the body is still for the commit it was asked about.
  const later = commitOn('feat/a', { 'later.md': 'after the question\n' }, 'after the question');
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/a', '-m', 'Still nothing actionable.');

  const c = await startConsole(e, 'console', '--client', 'acme');
  type Change = { ok: boolean; task: string; commit: string | null; recorded: boolean; round: number | null; base: string; mergeBase: string; missing: string | null; command: string; cut: boolean; error?: string;
    files: { path: string; status: string; added: number; removed: number; generated: boolean; header: string[]; lines: string[] }[] };
  const change = async (id: number) => JSON.parse((await http(c, 'GET', `/api/diff?question=${id}`)).body) as Change;
  let d = await change(q1!.id);
  assert.equal(d.ok, true, d.error);
  assert.deepEqual([d.task, d.commit, d.recorded, d.round, d.base, d.mergeBase, d.missing, d.cut], ['demo.2', asked, true, 1, 'main', fork, null, false]);
  assert.deepEqual(d.files.map((f) => [f.path, f.status, f.added, f.removed, f.generated]), [['package-lock.json', 'added', 1, 0, true], ['spec.md', 'modified', 1, 1, false]]);
  assert.deepEqual(d.files[1]!.header.slice(0, 1), ['diff --git a/spec.md b/spec.md']);
  assert.deepEqual(d.files[1]!.lines, ['@@ -1 +1 @@', '-milestone spec', '+milestone spec, revised']);
  assert.equal(d.command, `git -C ${e.repo} diff ${fork.slice(0, 12)} ${asked.slice(0, 12)}`);

  // A question asked before Callboard recorded the commit: the latest converged commit.
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare('UPDATE questions SET commit_sha = NULL WHERE id = ?').run(q1!.id);
  d = await change(q1!.id);
  assert.deepEqual([d.commit, d.recorded, d.round], [later, false, 2]);
  assert.deepEqual(d.files.map((f) => f.path), ['later.md', 'package-lock.json', 'spec.md']);

  // A commit the repository no longer has is said in place of the diff.
  const gone = 'e'.repeat(40);
  db.prepare('UPDATE questions SET commit_sha = ? WHERE id = ?').run(gone, q1!.id);
  db.close();
  d = await change(q1!.id);
  assert.equal(d.ok, true);
  assert.equal(d.missing, `Commit ${gone.slice(0, 12)} is not in ${e.repo}, so its change cannot be shown. Its branch may have been deleted.`);
  assert.equal(d.files, undefined);
  // A task whose review has not converged has no reviewed commit to show.
  assert.match((await change(early!.id)).missing!, /^The review of demo\.1 has not converged/);

  // Another client's question is refused as one that does not exist.
  for (const id of [theirs!.id, 999]) {
    const r = await http(c, 'GET', `/api/diff?question=${id}`);
    assert.equal(r.status, 404);
    assert.equal((JSON.parse(r.body) as { error: string }).error, `no question Q${id} for client acme`);
  }
  assert.equal((await http(c, 'GET', '/api/diff?question=x')).status, 400);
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

test('watch --console serves the console from the watcher, which holds the watcher lock', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e, 'watch', '--interval', '1', '--console');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as Board;
  assert.deepEqual(board.streams.map((s) => s.id), ['demo']);
  // The watcher's passes go on while it serves: a signal is taken in. (A
  // queued task records no prediction, so that is no evidence.)
  e.cb('ask', '--task', 'demo.1', 'Is the watcher ticking?');
  await waitFor('the watcher to take in the question', () => rows(e, 'SELECT 1 FROM questions').length > 0, { env: e });
  assert.equal(readFileSync(join(e.home, 'watch.lock'), 'utf8').split('\n')[0], String(c.proc.pid), 'the watcher holds the watcher lock; its console takes no lock of its own');
  c.proc.kill();
});

test('a restarted console keeps its URL, so an open page reconnects; --new-token replaces the token', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const stop = (c: Console) => new Promise<void>((done) => { c.proc.once('exit', () => done()); c.proc.kill(); });

  const first = await startConsole(e, 'console');
  const state = join(e.home, 'console.json');
  assert.equal(statSync(state).mode & 0o777, 0o600, 'only the developer can read the token');
  assert.deepEqual(JSON.parse(readFileSync(state, 'utf8')), { token: first.token, ports: { '*': first.port } });
  await stop(first);

  // Started again: the same port and token, so the URL the page holds still works.
  const second = await startConsole(e, 'console');
  assert.deepEqual({ port: second.port, token: second.token }, { port: first.port, token: first.token });
  assert.equal((await http(second, 'GET', '/api/board')).status, 200);
  // Its own port for a console narrowed to one client, beside the first.
  const acme = await startConsole(e, 'console', '--client', 'acme');
  assert.notEqual(acme.port, second.port);
  assert.equal(acme.token, first.token);
  await stop(acme);
  await stop(second);

  // --new-token: the old URL's token is refused from then on, which the page shows as a lost connection.
  const third = await startConsole(e, 'console', '--new-token');
  assert.equal(third.port, first.port);
  assert.notEqual(third.token, first.token);
  assert.equal((await http(third, 'GET', '/events', { headers: { 'X-Callboard-Token': first.token } })).status, 403);
  assert.equal((await http(third, 'GET', '/api/board')).status, 200);
  assert.equal(statSync(state).mode & 0o777, 0o600);
  assert.equal(JSON.parse(readFileSync(state, 'utf8')).token, third.token);
  await stop(third);
});

const getJson = async <T>(c: Console, path: string): Promise<{ status: number } & T> => {
  const r = await http(c, 'GET', path);
  return { status: r.status, ...(JSON.parse(r.body) as T) };
};

test('from the repositories view: a pair task is added, planned, and started, another is queued behind it, and the queued one\'s brief is edited', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme', { author: AUTHOR_STD }) });
  const c = await startConsole(e, 'console', '--client', 'acme');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as {
    templates: { name: string; shape: string }[]; clients: { name: string; profiles: { harness: string; profile: string }[] }[];
    repos: { path: string; defaultBranch: string; quiet: boolean }[];
  };
  assert.ok(board.templates.some((x) => x.name === 'fakepair' && x.shape === 'pair'));
  assert.deepEqual(board.clients, [{ name: 'acme', profiles: [{ harness: 'fake', profile: join(e.dir, 'profile-acme') }] }]);
  assert.deepEqual(board.repos.map((r) => [r.path, r.defaultBranch, r.quiet]), [[e.repo, 'main', false]]);

  // The branch: named from the title, and checked to be free.
  const q = (s: string) => encodeURIComponent(s);
  const named = await getJson<{ name: string; where: string | null; suggested: boolean }>(c, `/api/branch?repo=${q(e.repo)}&title=${q('Adds the form to the console')}&initiative=demo`);
  assert.deepEqual([named.name, named.where, named.suggested], ['adds-the-form', null, true]);
  e.git('branch', 'taken');
  assert.equal((await getJson<{ where: string }>(c, `/api/branch?repo=${q(e.repo)}&name=taken`)).where, 'here');
  // demo.1 is queued on feat/demo, which git does not have yet: still not free.
  assert.equal((await getJson<{ where: string }>(c, `/api/branch?repo=${q(e.repo)}&name=feat/demo`)).where, "as demo.1's branch");
  assert.equal((await getJson<{ valid: boolean }>(c, `/api/branch?repo=${q(e.repo)}&name=${q('bad..name')}`)).valid, false);

  // Add and plan, then Start now.
  const add = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, '--branch=adds-the-form', '--base=main', '--template=fakepair', '--brief=Build the form.\nWith two lines.', '--title=Adds the form to the console']);
  assert.equal(add.ok, true, add.output);
  assert.match(add.output!, /^task demo\.2 added in /);
  assert.deepEqual({ ...rows<object>(e, "SELECT brief, title, template FROM tasks WHERE id = 'demo.2'")[0] }, { brief: 'Build the form.\nWith two lines.', title: 'Adds the form to the console', template: 'fakepair' });
  const plan = await action(c, 'plan', ['demo.2', '--template=fakepair']);
  assert.equal(plan.ok, true, plan.output);
  assert.match(plan.output!, /Launch plan for demo\.2[\s\S]*Branch adds-the-form in .*: new, made from main[\s\S]*client profile/);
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

test('with --client, the new-task form offers only that client\'s initiatives and repositories, and search leaves out another client\'s', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  // Under one root: a repository globex uses, one no initiative uses, and one deeper than two levels.
  const root = join(e.dir, 'work');
  const theirs = join(root, 'theirs');
  const free = join(root, 'team', 'free');
  const deep = join(root, 'a', 'b', 'deep');
  for (const r of [theirs, free, deep]) execFileSync('git', ['init', '-q', '-b', 'main', r]);
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush', '--repo', theirs);
  e.cb('pref', 'set', 'repos.roots', root);

  const c = await startConsole(e, 'console', '--client', 'acme');
  const b = JSON.parse((await http(c, 'GET', '/api/board')).body) as { streams: { id: string }[]; clients: { name: string }[]; repos: { path: string }[] };
  assert.deepEqual(b.streams.map((s) => s.id), ['demo']);
  assert.deepEqual(b.clients.map((x) => x.name), ['acme']);
  assert.ok(!JSON.stringify(b).includes('hush') && !JSON.stringify(b).includes('globex'));

  const found = await getJson<{ results: { path: string; known: boolean; initiatives: { id: string; client: string }[] }[]; roots: string[] }>(c, '/api/repos?q=');
  const paths = found.results.map((r) => r.path);
  assert.ok(paths.includes(e.repo) && paths.some((p) => p.endsWith('/team/free')), JSON.stringify(paths));
  assert.ok(!paths.some((p) => p.endsWith('/theirs') || p.endsWith('/deep')), 'another client\'s repository, and one too deep, are left out');
  assert.deepEqual(found.roots, [root]);
  assert.deepEqual((await getJson<{ results: { path: string }[] }>(c, '/api/repos?q=fre')).results.map((r) => r.path.split('/').pop()), ['free']);
  // Without --client, the developer's console finds globex's repository too, with its client.
  const all = await startConsole(e, 'console');
  const hit = (await getJson<{ results: { path: string; initiatives: { id: string; client: string }[] }[] }>(all, '/api/repos?q=theirs')).results;
  assert.deepEqual(hit.map((r) => r.initiatives), [[{ id: 'hush', client: 'globex', active: true }]]);

  // Another client's initiative, repository, or client is refused as one that does not exist.
  const ini = await action(c, 'task', ['add', 'hush', `--repo=${theirs}`, '--branch=x', '--brief=x']);
  assert.equal(ini.status, 404);
  assert.equal(ini.error, 'no workstream hush for client acme');
  const repo = await action(c, 'task', ['add', 'demo', `--repo=${theirs}`, '--branch=x', '--brief=x']);
  assert.equal(repo.status, 404);
  assert.match(repo.error!, /^no repository .*theirs for client acme$/);
  // The same repository by a subdirectory, or by a linked worktree: task add would record its root, so it is refused the same way.
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=T', ...a], { cwd, stdio: 'pipe' });
  execFileSync('mkdir', ['-p', join(theirs, 'sub')]);
  git(theirs, 'commit', '-q', '--allow-empty', '-m', 'init');
  const linked = join(e.dir, 'theirs-linked');
  git(theirs, 'worktree', 'add', '-q', '-b', 'side', linked);
  for (const p of [join(theirs, 'sub'), linked]) {
    const r = await action(c, 'task', ['add', 'demo', `--repo=${p}`, '--branch=x', '--brief=x']);
    assert.equal(r.status, 404, p);
    const tr = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, `--track=${p}`, '--branch=x', '--brief=x']);
    assert.equal(tr.status, 404, `--track ${p}`);
    assert.equal((await http(c, 'GET', `/api/branch?repo=${encodeURIComponent(p)}&name=x`)).status, 404, `/api/branch ${p}`);
  }
  const track = await action(c, 'task', ['add', 'demo', `--repo=${e.repo}`, `--track=${theirs}`, '--branch=x', '--brief=x']);
  assert.equal(track.status, 404);
  assert.equal((await action(c, 'initiative', ['add', 'mine', '--client=globex', '--name=Mine'])).error, 'no client globex for client acme');
  assert.equal((await http(c, 'GET', `/api/branch?repo=${encodeURIComponent(theirs)}&name=x`)).status, 404);
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id LIKE 'hush.%' OR branch = 'x'").length, 0);

  // A repository both clients' initiatives use: refused whether named or left for task add to default to.
  const shared = join(e.dir, 'shared');
  execFileSync('git', ['init', '-q', '-b', 'main', shared]);
  e.cb('initiative', 'add', 'pair', '--client', 'acme', '--name', 'Pair', '--repo', shared);
  e.cb('initiative', 'add', 'gpair', '--client', 'globex', '--name', 'G pair', '--repo', shared);
  const named = await action(c, 'task', ['add', 'pair', `--repo=${shared}`, '--branch=x', '--brief=x']);
  const defaulted = await action(c, 'task', ['add', 'pair', '--branch=x', '--brief=x']);
  assert.equal(named.status, 404);
  assert.deepEqual([defaulted.status, defaulted.error], [named.status, named.error], 'the default repository gets the same check as a named one');
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE initiative_id = 'pair'").length, 0);

  // A new initiative of this client, in a repository no initiative used.
  const made = await action(c, 'initiative', ['add', 'tools', '--client=acme', '--name=Tools', `--repo=${free}`]);
  assert.equal(made.ok, true, made.output);
  assert.match((await action(c, 'task', ['add', 'tools', '--branch=first', '--brief=Start.'])).output!, /task tools\.1 added in .*free/);
});

test('the repositories view shows your pull requests and those you review, in two sections, and asks GitHub for no others', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme', { author: AUTHOR_STD }) });
  const gh = fakeGh(e);
  gh.list([
    // Yours: one more than a section shows. #51 is demo.1's; #1 you also reviewed, so it shows under yours only.
    ...Array.from({ length: 51 }, (_, i) => ({ number: i + 1, author: 'dev', ...(i === 50 ? { branch: 'feat/demo' } : {}), ...(i === 0 ? { reviewedBy: ['dev'] } : {}) })),
    { number: 100, author: 'ana', requested: ['dev'] },
    { number: 101, author: 'bo', reviewedBy: ['dev'], draft: true },
    // In both searches: once.
    { number: 102, author: 'cy', requested: ['dev'], reviewedBy: ['dev'] },
    // Nobody asked you: never shown.
    { number: 200, author: 'ana', requested: ['someone'] },
  ]);
  // One of the review searches fails: yours still shows.
  gh.failList('reviewed-by', 'HTTP 502: Bad Gateway');
  const c = await startConsole(e, 'console');
  type Section = { status: string; note: string; prs: { number: number; task: string | null; draft: boolean }[]; more?: string[] };
  type Prs = { yours: Section; review: Section };
  const prsOf = (b: unknown) => (b as { repos: { prs: Prs }[] }).repos[0]!.prs;
  let prs = prsOf(JSON.parse((await http(c, 'GET', '/api/board')).body));
  assert.deepEqual([prs.yours.status, prs.review.status], ['loading', 'loading']);
  const sub = subscribe(c);
  t.after(() => sub.close());
  const until = async (what: string, pred: (p: Prs) => boolean) => prsOf(await sub.until((b) => pred(prsOf(b)), what));
  prs = await until('both sections answered', (p) => p.yours.status !== 'loading' && p.review.status !== 'loading');
  assert.equal(prs.yours.status, 'ok');
  assert.deepEqual(prs.yours.prs.map((p) => p.number), Array.from({ length: 50 }, (_, i) => 51 - i), 'the newest 50 of yours');
  assert.deepEqual(prs.yours.prs.filter((p) => p.task).map((p) => [p.number, p.task]), [[51, 'demo.1']]);
  assert.deepEqual(prs.yours.more, ['https://github.com/acme/demo/pulls?q=is%3Apr%20is%3Aopen%20author%3A%40me']);
  assert.deepEqual([prs.review.status, prs.review.note, prs.review.prs], ['error', 'gh pr list failed: HTTP 502: Bad Gateway', []]);

  // The search works again: on the next refresh, to review shows each once, and none of yours.
  gh.failList(null);
  advance(e, 61_000);
  prs = await until('the review section answered', (p) => p.review.status === 'ok');
  assert.deepEqual(prs.review.prs.map((p) => [p.number, p.draft]), [[102, false], [101, true], [100, false]]);
  assert.equal(prs.review.more, undefined);
  assert.equal(prs.yours.status, 'ok');

  // Every gh pr list asked for yours or for those you review.
  const lists = gh.calls().filter((x) => x.startsWith('pr list'));
  assert.ok(lists.length >= 5, lists.join('\n'));
  for (const x of lists) assert.match(x, /--author @me|--search (review-requested|reviewed-by):@me -author:@me/);

  // Nothing of yours and nothing to review: each section says so.
  gh.list([{ number: 300, author: 'ana' }]);
  advance(e, 61_000);
  prs = await until('both sections empty', (p) => p.yours.status === 'ok' && !p.yours.prs.length && p.review.status === 'ok' && !p.review.prs.length);
  assert.match(prs.yours.note, /^no open PRs of yours \(from gh \d+s ago\)$/);
  assert.match(prs.review.note, /^no open PRs for you to review \(from gh \d+s ago\)$/);
});

test("the advisor beside what you read: your question about an item, the memory view, and a started task's brief, only within --client", async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('client', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--client', 'globex', '--name', 'Hush Project', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'hush-branch', '--title', 'Hush title', '--brief', 'Hush brief.');
  e.cb('idea', 'add', 'Keep ideas in a table', '--client', 'acme');
  e.cb('idea', 'add', 'Hush idea', '--client', 'globex');
  // What acme's advisor remembers, and one change, as its sessions leave them (written directly here).
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [client, text] of [['acme', 'Asks how a limit was chosen.'], ['globex', 'Hush note.']] as const) {
    const n = db.prepare("INSERT INTO advisor_notes (client, kind, topic, text, created_at, updated_at) VALUES (?, 'asks', 'retries', ?, '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')").run(client, text);
    db.prepare("INSERT INTO advisor_memory_log (client, note_id, action, after, prompted_by, at, item) VALUES (?, ?, 'add', ?, 'the developer said so', '2026-12-01T10:00:00.000Z', 'idea:I1')").run(client, Number(n.lastInsertRowid), `asks [retries] ${text}`);
  }
  // And a proposal waiting for acme's memory-maker, the developer's own words.
  db.prepare(`INSERT INTO advisor_proposals (client, action, kind, topic, text, because, source, words, proposed_by, proposed_at, status)
              VALUES ('acme', 'add', 'decided', 'retries', 'Three tries, never five.', 'the developer said so', 'developer', 'three, never five', 'advisor-acme.advisor', '2026-12-01T11:00:00.000Z', 'waiting')`).run();
  db.close();

  const c = await startConsole(e, 'console', '--client', 'acme');
  const mem = await getJson<{ ok: boolean; memory: { client: string; notes: { text: string }[]; log: { because: string; during: string }[]; waiting: { text: string; source: string }[] } }>(c, '/api/memory');
  assert.equal(mem.status, 200);
  assert.deepEqual([mem.memory.client, mem.memory.notes.map((n) => n.text), mem.memory.log.map((l) => `${l.because} · ${l.during}`)],
    ['acme', ['Asks how a limit was chosen.'], ['the developer said so · answering your questions about idea I1']]);
  assert.deepEqual(mem.memory.waiting.map((x) => `${x.source}: ${x.text}`), [`developer: P1, from the developer's own words, "three, never five", via advisor-acme.advisor: add decided [retries] Three tries, never five. Because: the developer said so`]);
  const theirs = await getJson<{ error: string }>(c, '/api/memory?client=globex');
  assert.deepEqual([theirs.status, theirs.error], [404, 'no client globex for client acme']);

  // A task's brief, to read once it has started; another client's is not there.
  const brief = await getJson<{ brief: string }>(c, '/api/brief?task=demo.1');
  assert.equal(brief.status, 200);
  assert.ok(brief.brief.length > 0);
  assert.equal((await getJson(c, '/api/brief?task=hush.1')).status, 404);

  // A question about an idea goes through callboard advisor consult, with the text on stdin; the board carries it.
  const asked = await action(c, 'advisor', ['consult', 'idea:I1', '--question=Would this need a new table?\nOr two?']);
  assert.equal(asked.ok, true, asked.output);
  assert.match(asked.output!, /^C1 asked about idea:I1\./);
  assert.deepEqual(rows<{ item: string; question: string; status: string }>(e, 'SELECT item, question, status FROM advisor_consults').map((x) => ({ ...x })),
    [{ item: 'idea:I1', question: 'Would this need a new table?\nOr two?', status: 'waiting' }]);
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as { advice: { consults: Record<string, { question: string; status: string }[]> } };
  assert.deepEqual(board.advice.consults['idea:I1']!.map((x) => x.status), ['waiting']);
  // Another client's item is refused as one that does not exist; an item with nothing to read says why.
  const hush = await action(c, 'advisor', ['consult', 'idea:I2', '--question=leak?']);
  assert.deepEqual([hush.status, hush.error], [404, 'no idea I2 for client acme']);
  assert.equal((await action(c, 'advisor', ['consult', 'brief:hush.1', '--question=leak?'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'hush.1'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'hush.1', 'B1'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'demo.1', '1'])).status, 400, 'the briefing is named B<n>');
  const none = await action(c, 'advisor', ['consult', 'briefing:demo.1', '--question=Why?']);
  assert.equal(none.ok, false);
  assert.match(none.output!, /demo\.1 has no briefing to read/);
  assert.equal((await action(c, 'advisor', ['consult', 'idea:I1'])).status, 400, 'a question is needed');
  assert.equal((await action(c, 'advisor', ['restart', '--client', 'acme'])).status, 400, 'only consult and free run from the console');
  // Freeing an advisor session: another client's is refused as one that does not exist.
  assert.deepEqual(await action(c, 'advisor', ['free', 'advisor-hush.advisor']).then((r) => [r.status, r.error]), [404, 'no participant advisor-hush.advisor for client acme']);
  assert.equal((await action(c, 'advisor', ['free', 'a b'])).status, 400);
  assert.equal(rows(e, 'SELECT 1 FROM advisor_consults').length, 1);
});
