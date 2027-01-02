// callboard console's server, with no session running: the token, Host, and
// Origin rules; a request made after the test's own process held its event
// loop past the console's keep-alive window; a board build that does not
// finish, which holds up no request; GET /api/board alone; the --workspace
// filter; delegated items, the relays of shadow mode, the approval dialog's
// diff, the new-task form, the repositories view, and the advisor beside
// what you read; watch --console, and a restarted console's URL. No browser:
// the endpoints are tested over HTTP, and the page's script with node
// --check. The console with sessions running is in test/e2e-console.test.ts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { execFileSync } from '../src/spawn.ts';
import { type IncomingHttpHeaders } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WORKER_GATE } from '../src/consoleworker.ts';
import { testRoot } from './base.ts';
import { AUTHOR_STD, ROOT, advance, basicInitiative, clockNow, consoleRequest, fakeGh, frozenClock, rows, setup, waitFor, type Env } from './helpers.ts';
import { noSockets } from './sockets.ts';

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
  if (noSockets(t)) return;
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

test("a request made after the test's own process was held past the console's keep-alive window gets its answer, not a reset connection", async (t) => {
  if (noSockets(t)) return;
  // A test runs `callboard tick` and its kin in its own process: on a busy
  // machine one can hold the event loop for longer than the console keeps
  // an idle connection open (Node's 5 s keepAliveTimeout, plus its 1 s
  // buffer). Held here on purpose, without using the CPU.
  const e = setup(t);
  const c = await startConsole(e, 'console');
  assert.equal((await http(c, 'GET', '/api/health')).status, 200);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 7_000);
  assert.equal((await http(c, 'GET', '/api/health')).status, 200);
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
  if (noSockets(t)) return;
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

  // The page hears how old its board is once it is old, and how long the build has run.
  assert.deepEqual(sse.states.filter((s) => s.age !== null), [], 'a build that is only slow says nothing');
  advance(e, 25_000);
  const slow = await waitFor('a state that says the board is old', () => sse.states.find((s) => s.age !== null), { env: e });
  assert.ok(slow.age! > 30 && slow.building! >= 25, JSON.stringify(slow));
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

/** How the board stands now, as a page that opens hears it first. */
async function stateNow(c: Console, e: Env): Promise<BoardState> {
  const s = subscribe(c);
  const st = await waitFor('the state a page starts with', () => s.states[0], { env: e });
  s.close();
  return st;
}

test('builds of 4 s one after another, with changes that never stop, show no notice and leave a pause between them; once builds stop, the notice shows until a fresh board comes', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const gates = join(e.dir, 'gates');
  mkdirSync(gates);
  const gate = join(gates, 'board');
  const waiting = () => existsSync(join(gates, 'board.waiting'));
  const passed = () => (existsSync(`${gate}.passed`) ? readFileSync(`${gate}.passed`, 'utf8').split('\n').filter(Boolean).length : 0);
  const c = await startConsoleWith(e, { [WORKER_GATE]: gates }, 'console');
  const sse = subscribe(c);
  let paused = 0;
  /** One build that takes 4 s: it waits at the gate meanwhile. */
  const slowBuild = async (n: number) => {
    const retitled = `Title ${n}`;
    e.cb('task', 'title', task, retitled);
    // The last build's pause: no build starts until it is over.
    if (n > 1 && !waiting()) paused++;
    await waitFor(`build ${n} at its gate`, () => {
      if (waiting()) return true;
      advance(e, 500);
      return false;
    }, { env: e });
    advance(e, 4_000);
    const st = await stateNow(c, e);
    assert.deepEqual({ age: st.age, error: st.error }, { age: null, error: null }, `build ${n}, ${JSON.stringify(st)}`);
    const before = passed();
    writeFileSync(gate, '');
    await waitFor(`build ${n} past its gate`, () => passed() > before, { env: e });
    rmSync(gate);
    await sse.until((b) => b.tasks.some((x) => x.title === retitled), retitled);
  };
  for (let n = 1; n <= 8; n++) await slowBuild(n);
  assert.deepEqual(sse.states.filter((s) => s.age !== null), [], 'no notice came at any time');
  assert.ok(paused >= 6, `a pause followed ${paused} of 7 builds`);

  // Builds stop: the next one never passes its gate.
  await waitFor('the next build at its gate', () => waiting() || (advance(e, 1_000), false), { env: e });
  advance(e, 31_000);
  const old = await stateNow(c, e);
  assert.ok(old.age !== null && old.age > 30, JSON.stringify(old));
  writeFileSync(gate, '');
  // That build took over 30 s, so a board as slow to come would be old again at once: the notice goes with the next quick one.
  await waitFor('a state with no notice', () => {
    if (sse.states.at(-1)!.age === null) return true;
    advance(e, 1_000);
    return false;
  }, { env: e });
  sse.close();
});

test("a page's own action and a request that waits for the board skip the pause between builds", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  const gates = join(e.dir, 'gates');
  mkdirSync(gates);
  const gate = join(gates, 'board');
  const clock = frozenClock(t, e.dir);
  const c = await startConsoleWith(e, { [WORKER_GATE]: gates }, 'console');
  const sse = subscribe(c);
  const at = (what: string) => waitFor(what, () => existsSync(join(gates, 'board.waiting')), { env: e });
  await at('the first build at its gate');
  clock.advance(4_000);
  writeFileSync(gate, '');
  await sse.until((b) => b.tasks.length > 0, 'the first board');
  // The clock stands still from here: a build that waited out a pause would never start.
  assert.equal((await action(c, 'task', ['title', task, 'By the page'])).ok, true);
  await sse.until((b) => b.tasks.some((x) => x.title === 'By the page'), "the page's own change");
  e.cb('task', 'title', task, 'By a command');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as { streams: { id: string; tasks: string[]; counts: [string, number][] }[]; tasks: { title: string }[] };
  assert.ok(board.tasks.some((x) => x.title === 'By a command'));
  sse.close();
  // The title line of the initiative counts what callboard initiative list does.
  const open = board.streams.find((x) => x.id === 'demo')!;
  assert.equal(open.counts.reduce((n, [, k]) => n + k, 0), open.tasks.length);
  assert.match(e.cb('initiative', 'list'), new RegExp(`^demo .* ${open.tasks.length} open task`, 'm'));
});

test('a script that only asks GET /api/board sees a change outside the database once its board is 10 s old', async (t) => {
  if (noSockets(t)) return;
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

test('with --workspace, nothing about another workspace reaches the page', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'hush-branch', '--title', 'Hush title');
  e.cb('plan', 'hush.1', '--template', 'fakepair');
  e.cb('ask', '--task', 'hush.1', '--as', 'fake-author', 'Hush question?');
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  tick(e);
  // A call by each workspace's author, as the watcher keeps them (written directly here).
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, task, model] of [[901, 'demo.1', 'claude-opus-5-5'], [902, 'hush.1', 'hush-model']] as const) {
    db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (?, ?, 'ended', 'r', '2026-11-30T10:00:00.000Z')").run(n, `${task}.author`);
    db.prepare("INSERT INTO usage_calls (key, launch_id, path, main, at, model, input, output) VALUES (?, ?, '/t.jsonl', 1, '2026-11-30T10:00:00.000Z', ?, 1000, 10)").run(`k${n}`, n, model);
  }
  db.close();

  const all = await startConsole(e, 'console');
  const usage = JSON.parse((await http(all, 'GET', '/api/usage?by=workspace&by=model&since=all')).body) as { usage: { estimate: boolean; rows: { keys: string[] }[] } };
  assert.equal(usage.usage.estimate, true);
  assert.deepEqual(usage.usage.rows.map((r) => r.keys), [['acme'], ['acme', 'claude-opus-5-5'], ['globex'], ['globex', 'hush-model']], 'every workspace\'s usage without --workspace');
  const pv = JSON.parse((await http(all, 'GET', '/api/usage?rows=workspace&cols=model&measure=calls&where=workspace%3Dacme&since=all')).body) as { usage: { colKeys: string[]; rows: { keys: string[]; cells: { calls: number }[] }[] } };
  assert.deepEqual([pv.usage.colKeys, pv.usage.rows.map((r) => [r.keys, r.cells.map((c) => c.calls)])], [['claude-opus-5-5'], [[['acme'], [1]]]], 'a pivot, filtered');
  // client, the name the workspace dimension had, gives the same pivots, in the rows, the columns, and a filter.
  const same = async (now: string, old: string) => assert.deepEqual(JSON.parse((await http(all, 'GET', old)).body), JSON.parse((await http(all, 'GET', now)).body), old);
  await same('/api/usage?rows=workspace&cols=model&measure=calls&where=workspace%3Dacme&since=all', '/api/usage?rows=client&cols=model&measure=calls&where=client%3Dacme&since=all');
  await same('/api/usage?rows=model&cols=workspace&measure=calls&since=all', '/api/usage?rows=model&cols=client&measure=calls&since=all');
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&measure=money')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&measure=coverage')).status, 400, 'coverage needs a skill');
  assert.equal((await http(all, 'GET', '/api/usage?rows=task&where=size%3D1')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?by=size')).status, 400);
  assert.equal((await http(all, 'GET', '/api/usage?by=task&since=yesterday')).status, 400);
  const everything = (await http(all, 'GET', '/api/board')).body;
  assert.match(everything, /hush\.1/, 'without --workspace the console shows every workspace');

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  // Without the test's own directory, whose random name can hold a short word.
  const board = (await http(c, 'GET', '/api/board')).body.replaceAll(e.dir, '');
  for (const secret of ['hush', 'Hush', 'globex']) assert.ok(!board.includes(secret), `the board names ${secret}`);
  const mine = (await http(c, 'GET', '/api/usage?by=task&by=model&since=all')).body.replaceAll(e.dir, '');
  assert.match(mine, /demo\.1/);
  for (const secret of ['hush', 'globex']) assert.ok(!mine.includes(secret), `the usage names ${secret}`);
  const sse = subscribe(c);
  const pushed = await sse.until((b) => b.streams.length > 0, 'a first board');
  sse.close();
  assert.ok(!JSON.stringify(pushed).replaceAll(e.dir, '').includes('hush'));

  // Acting on another workspace's task looks the same as acting on no task at all.
  const theirs = await action(c, 'ack', ['hush.1']);
  const none = await action(c, 'ack', ['nope.9']);
  assert.equal(theirs.status, 404);
  assert.equal(theirs.error, 'no task hush.1 for workspace acme');
  assert.equal(none.error, 'no task nope.9 for workspace acme');
  assert.equal((await action(c, 'answer', ['Q1', 'leak?'])).status, 404);
  assert.equal(rows<{ status: string }>(e, 'SELECT status FROM questions WHERE id = 1')[0]!.status, 'open');
  const screen = await http(c, 'GET', '/api/screen?participant=hush.1.author');
  assert.equal(screen.status, 404);
});

test("a message an agent asked to relay reaches the page, and :message delivers it, edited, or declines it, only within --workspace", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Two', '--brief', 'x');
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  for (const task of ['demo.1', 'demo.2']) e.cb('plan', task, '--template', 'fakepair');
  const sender = { CALLBOARD_PARTICIPANT: 'demo.1.author', CALLBOARD_TASK: 'demo.1', CALLBOARD_LAUNCH: '1' };
  for (const text of ['Rebase feat/two onto feat/demo.', 'Also: the config moved.']) assert.equal(e.cbRaw(sender, 'message', 'send', '--task', 'demo.1', '--to', 'demo.2.author', text).status, 0);
  tick(e);

  // Another workspace's console cannot act on it, or tell it exists.
  const other = await startConsole(e, 'console', '--workspace', 'globex');
  assert.equal((await action(other, 'message', ['deliver', 'X1'])).error, 'no message X1 for workspace globex');
  assert.equal((await action(other, 'message', ['decline', 'X9'])).error, 'no message X9 for workspace globex');

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const b = JSON.parse((await http(c, 'GET', '/api/board')).body) as { attention: { key: string; kind: string; act: { command: string }; message: { id: number; to: string; toAgent: string; toState: string; text: string } }[] };
  const i = b.attention.find((x) => x.key === 'message:X1')!;
  assert.deepEqual([i.kind, i.act.command, i.message.to, i.message.toAgent, i.message.toState, i.message.text], ['message', 'message deliver X1', 'demo.2.author', 'fake-author', 'planned', 'Rebase feat/two onto feat/demo.']);

  // Deliver with your edit: it reaches the CLI on stdin, and waits for the session that has not started.
  const r = await action(c, 'message', ['deliver', 'X1', '--text=Rebase feat/two onto feat/demo\'s new head.']);
  assert.ok(r.ok, r.output ?? r.error);
  assert.match(r.output!, /X1 waits for demo\.2\.author/);
  assert.deepEqual({ ...rows<{ status: string; sent_text: string }>(e, 'SELECT status, sent_text FROM messages WHERE id = 1')[0] }, { status: 'delivering', sent_text: "Rebase feat/two onto feat/demo's new head." });
  const d = await action(c, 'message', ['decline', 'X2', 'not', 'needed']);
  assert.ok(d.ok, d.output ?? d.error);
  assert.deepEqual({ ...rows<{ status: string; reason: string }>(e, 'SELECT status, reason FROM messages WHERE id = 2')[0] }, { status: 'declined', reason: 'not needed' });
  assert.equal((await action(c, 'message', ['send', 'X2'])).status, 400, 'send is an agent\'s signal');
});

test('delegated items reach the page with their notes, and take takes one back, only within --workspace', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/a', '--title', 'Task A');
  e.git('branch', 'feat/a');
  e.cb('assign', 'demo.2', '--role', 'reviewer', '--agent', 'rev-demo', '--harness', 'codex', '--profile', e.dir);
  e.cb('assign', 'demo.2', '--role', 'author', '--agent', 'claude-author', '--harness', 'claude', '--profile', e.dir);
  e.git('review-note', '--as', 'rev-demo', '--role', 'reviewer', '--verdict', 'converged', '--branch', 'feat/a', '-m', 'Nothing actionable.');
  e.cb('delegate', 'add', 'lead', '--what', 'converged', '--initiative', 'demo');
  tick(e);
  e.cb('note', 'demo.2', 'drafting the PR body', '--as', 'lead');

  // Another workspace's console cannot take it back, by task or by item, and cannot tell it exists.
  const other = await startConsole(e, 'console', '--workspace', 'globex');
  assert.equal((await action(other, 'take', ['demo.2'])).error, 'no task demo.2 for workspace globex');
  assert.equal((await action(other, 'take', ['converged:demo.2:1'])).error, 'no attention item converged:demo.2:1 for workspace globex');
  assert.equal((await action(other, 'take', ['converged:nope.9:1'])).error, 'no attention item converged:nope.9:1 for workspace globex');

  const c = await startConsole(e, 'console', '--workspace', 'acme');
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

test("the console moves a task in its initiative's queue and edits the initiative, only within --workspace", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'b2', '--title', 'Two');
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--branch', 'h1', '--title', 'Hush');
  const c = await startConsole(e, 'console', '--workspace', 'acme');

  const moved = await action(c, 'task', ['move', 'demo.2', 'before', 'demo.1']);
  assert.ok(moved.ok, moved.output ?? moved.error);
  assert.match(moved.output!, /demo\.2 is 1st in the queue of demo/);
  assert.match(e.cb('status', '--workspace', 'acme'), /▸ demo\.2[\s\S]*▸ demo\.1/);
  for (const bad of [['first', 'demo.1'], ['behind'], ['sideways'], ['before', 'demo.1', 'x']]) {
    assert.equal((await action(c, 'task', ['move', 'demo.2', ...bad])).status, 400, bad.join(' '));
  }
  // Another workspace's task or initiative is refused as one that does not exist, wherever it is named.
  assert.equal((await action(c, 'task', ['move', 'demo.2', 'behind', 'hush.1'])).error, 'no task hush.1 for workspace acme');
  assert.equal((await action(c, 'task', ['move', 'demo.2', 'behind', '--force'])).error, 'no task --force for workspace acme');
  assert.equal((await action(c, 'task', ['move', 'hush.1', 'first'])).error, 'no task hush.1 for workspace acme');
  assert.equal((await action(c, 'initiative', ['edit', 'hush', '--name=Loud'])).error, 'no workstream hush for workspace acme');

  const edited = await action(c, 'initiative', ['edit', 'demo', '--name=-- Queue', '--goal=']);
  assert.ok(edited.ok, edited.output ?? edited.error);
  assert.deepEqual(rows<{ id: string; name: string; goal: string }>(e, 'SELECT id, name, goal FROM initiatives ORDER BY id').map((r) => ({ ...r })),
    [{ id: 'demo', name: '-- Queue', goal: '' }, { id: 'hush', name: 'Hush', goal: '' }]);
  assert.equal((await action(c, 'initiative', ['edit', 'demo'])).status, 400);
  assert.equal((await action(c, 'initiative', ['edit', 'demo', '--delivery=on'])).status, 400);
});

test('a console of one workspace moves a PR in the merge line, and neither its reply nor the log names another workspace\'s PR', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--branch', 'h1', '--title', 'Hush secret');
  e.cb('task', 'add', 'hush', '--branch', 'h2', '--title', 'Hush below');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  for (const [n, id, at] of [[41, 'hush.1', '10'], [42, 'demo.1', '11'], [43, 'hush.2', '12']] as const) {
    db.prepare("INSERT INTO prs (task_id, repo, number, url, state, base_ref, recorded_at) VALUES (?, 'acme/demo', ?, ?, 'OPEN', 'main', '2026-11-29T09:00:00Z')").run(id, n, `https://github.com/acme/demo/pull/${n}`);
    const qn = Number(db.prepare("INSERT INTO questions (task_id, kind, text, status, created_at, answered_at) VALUES (?, 'pr-body', 'ok?', 'answered', ?, ?)").run(id, `2026-11-29T${at}:00:00Z`, `2026-11-29T${at}:00:00Z`).lastInsertRowid);
    const doc = Number(db.prepare("INSERT INTO documents (question_id, version, by, path, text, created_at) VALUES (?, 1, 'agent', 'body.md', 'A body', ?)").run(qn, `2026-11-29T${at}:00:00Z`).lastInsertRowid);
    db.prepare('UPDATE questions SET approved_doc = ? WHERE id = ?').run(doc, qn);
  }
  // The task moved builds on one of the other workspace's.
  db.prepare("INSERT INTO task_after (task_id, after, at) VALUES ('demo.1', 'hush.2', '2026-11-29T12:00:00Z')").run();
  db.close();
  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const moved = await action(c, 'merge', ['first', 'demo.1']);
  assert.ok(moved.ok, moved.output ?? moved.error);
  assert.match(moved.output!, /^Moved PR #42 \(demo\.1\) to the front/);
  assert.match(moved.output!, /\n {2}1\. a PR of another workspace\n {2}2\. PR #42 .*\n {2}3\. a PR of another workspace/);
  const log = rows<{ detail: string }>(e, "SELECT detail FROM events WHERE task_id = 'demo.1' AND kind = 'merge-first'").map((r) => r.detail).join('\n');
  assert.match(log, /with a PR of another workspace, past 1 PR by the developer/);
  for (const said of [moved.output!, log]) assert.doesNotMatch(said, /hush|#41|#43|Hush/);
  assert.equal((await action(c, 'merge', ['first', 'hush.1'])).error, 'no task hush.1 for workspace acme');
});

test("a delegate's question that names no task is answered from its workspace's console, and its standing instructions show beside its items, only within --workspace", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('task', 'hold', 'demo.1');
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('delegate', 'add', 'claude-lead', '--what', 'converged', '--workspace', 'acme');
  e.cb('delegate', 'add', 'hush-lead', '--what', 'converged', '--workspace', 'globex');
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, '# Draft brief\n\nAdd the thing.\n');
  e.cb('ask', 'Add the draft brief?', '--file', brief, '--as', 'claude-lead');
  e.cb('ask', 'HUSH-QUESTION?', '--as', 'hush-lead');
  e.cb('ask', 'Which design?', '--as', 'claude-lead');
  e.cb('instruction', 'add', '--agent', 'claude-lead', '--kind', 'grant', '--topic', 'Merging', 'Merge once CI passes.', '--because', 'merge when green', '--on', '2026-12-04');
  e.cb('instruction', 'add', '--agent', 'hush-lead', '--kind', 'rule', '--topic', 'HUSH-TOPIC', 'HUSH-TEXT');
  // The use is dated by Callboard's clock, frozen so that the date read
  // here is the one it recorded, even in a run that crosses midnight (UTC).
  frozenClock(t, e.dir);
  e.cb('instruction', 'use', 'G1', '--as', 'claude-lead');
  const usedOn = new Date(clockNow(e)).toISOString().slice(0, 10);
  e.cb('worknote', 'add', 'Follow the nightly run', '--as', 'claude-lead');
  tick(e);

  // Another workspace's console refuses each, as one that does not exist.
  const other = await startConsole(e, 'console', '--workspace', 'globex');
  assert.equal((await action(other, 'answer', ['Q1', 'yes'])).error, 'no question Q1 for workspace globex');
  assert.equal((await action(other, 'answered', ['Q1'])).error, 'no question Q1 for workspace globex');
  assert.equal((await action(other, 'instruction', ['end', 'G1'])).error, 'no instruction G1 for workspace globex');
  assert.equal((await action(other, 'instruction', ['end', 'G99'])).error, 'no instruction G99 for workspace globex');

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  type Pane = { agent: string; client: string; instructions: { ref: string; kind: string; topic: string; source: string; sourceOn: string; uses: string }[]; ended: number; openNotes: number; handoff: string };
  const b = JSON.parse((await http(c, 'GET', '/api/board')).body) as {
    standing: Pane[];
    attention: { key: string; initiative: string; question: { text: string; delegate: string | null; files: { source: string; path: string; text: string }[] } | null }[];
  };
  assert.doesNotMatch(JSON.stringify(b), /HUSH-|hush-lead/);
  assert.deepEqual(b.standing.map((p) => [p.agent, p.client, p.instructions.map((i) => `${i.ref} ${i.kind} ${i.topic} "${i.source}" ${i.sourceOn}: ${i.uses}`), p.ended, p.openNotes, p.handoff]),
    [['claude-lead', 'acme', [`G1 grant Merging "merge when green" 2026-12-04: used once, last ${usedOn}`], 0, 1, 'callboard delegate handoff claude-lead']]);
  const item = b.attention.find((i) => i.key === 'decision:Q1')!;
  assert.equal(item.initiative, 'Delegate claude-lead of acme');
  assert.equal(item.question!.delegate, 'claude-lead');
  assert.deepEqual(item.question!.files.map((f) => [f.source, f.text]), [[brief, '# Draft brief\n\nAdd the thing.\n']]);

  // The approval's flags reach callboard answer, which says what they go with; any other is refused here.
  assert.match((await action(c, 'answer', ['Q1', '--approve', '--draft'])).output!, /Q1 carries no document to approve/);
  assert.match((await action(c, 'answer', ['Q1', '--approve', '--ready'])).output!, /Q1 carries no document to approve/);
  let r = await action(c, 'answer', ['Q1', 'Yes, add it.']);
  assert.ok(r.ok, r.error ?? r.output);
  assert.match(r.output!, /Q1 answered; claude-lead reads it in callboard delegate handoff --as claude-lead --workspace acme/);
  r = await action(c, 'instruction', ['end', 'G1', 'that', 'was', 'for', 'December']);
  assert.ok(r.ok, r.error ?? r.output);
  assert.deepEqual(rows<{ by: string; because: string }>(e, "SELECT by, because FROM standing_log WHERE action = 'end'").map((x) => ({ ...x })), [{ by: 'developer', because: 'that was for December' }]);
  // The approval dialog's diff is a PR body's: a question with no task has none.
  const diff = await http(c, 'GET', '/api/diff?question=3');
  assert.equal(diff.status, 404);
  assert.match(diff.body, /Q3 carries no PR body/);

  // The developer's console reaches every workspace's.
  const all = await startConsole(e, 'console');
  r = await action(all, 'answered', ['Q3']);
  assert.ok(r.ok, r.error ?? r.output);
  assert.deepEqual(rows<{ id: number; status: string }>(e, 'SELECT id, status FROM questions ORDER BY id').map((x) => [x.id, x.status]), [[1, 'answered'], [2, 'open'], [3, 'answered']]);
});

test('with delivery off, attention shows the relay and its commands; the shadow view and its marks are gone', async (t) => {
  if (noSockets(t)) return;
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

  const c = await startConsole(e, 'console', '--workspace', 'acme');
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

test("the approval dialog's diff: the change at the commit the body was asked for, only within --workspace, and what is said when there is none", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush Project', '--goal', 'Hush goal', '--repo', e.repo);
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
  writeFileSync(file, '## TL;DR\n\nRevises the spec.\n');
  e.cb('ask', '--task', 'demo.2', '--kind', 'pr-body', '--title', 'Add the answer dialog', '--file', file, '--as', 'claude-author', 'PR body ready for feat/a');
  // Another workspace's question, and one on a task whose review has not converged.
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

  const c = await startConsole(e, 'console', '--workspace', 'acme');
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

  // Another workspace's question is refused as one that does not exist.
  for (const id of [theirs!.id, 999]) {
    const r = await http(c, 'GET', `/api/diff?question=${id}`);
    assert.equal(r.status, 404);
    assert.equal((JSON.parse(r.body) as { error: string }).error, `no question Q${id} for workspace acme`);
  }
  assert.equal((await http(c, 'GET', '/api/diff?question=x')).status, 400);
});

test('watch --console serves the console from the watcher, which holds the watcher lock', async (t) => {
  if (noSockets(t)) return;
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
  if (noSockets(t)) return;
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
  // Its own port for a console narrowed to one workspace, beside the first.
  const acme = await startConsole(e, 'console', '--workspace', 'acme');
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

test('with --workspace, the new-task form offers only that workspace\'s initiatives and repositories, and search leaves out another workspace\'s', async (t) => {
  if (noSockets(t)) return;
  // The search reads whole paths, and a random directory name can hold what it looks for (this one always does), but not a slash.
  const e = setup(t, { tries: [mkdtempSync(join(testRoot(), 'cb-e2e-fre-globex-theirs-'))] });
  basicInitiative(e, { profileDir: e.profile('acme') });
  // Under one root: a repository globex uses, one no initiative uses, and one deeper than two levels.
  const root = join(e.dir, 'work');
  const theirs = join(root, 'theirs');
  const free = join(root, 'team', 'free');
  const deep = join(root, 'a', 'b', 'deep');
  for (const r of [theirs, free, deep]) execFileSync('git', ['init', '-q', '-b', 'main', r]);
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush', '--repo', theirs);
  e.cb('pref', 'set', 'repos.roots', root);

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const b = JSON.parse((await http(c, 'GET', '/api/board')).body) as { streams: { id: string }[]; clients: { name: string }[]; repos: { path: string }[] };
  assert.deepEqual(b.streams.map((s) => s.id), ['demo']);
  assert.deepEqual(b.clients.map((x) => x.name), ['acme']);
  const said = JSON.stringify(b).replaceAll(e.dir, '');
  assert.ok(!said.includes('hush') && !said.includes('globex'));

  const found = await getJson<{ results: { path: string; known: boolean; initiatives: { id: string; client: string }[] }[]; roots: string[] }>(c, '/api/repos?q=');
  const paths = found.results.map((r) => r.path);
  assert.ok(paths.includes(e.repo) && paths.some((p) => p.endsWith('/team/free')), JSON.stringify(paths));
  assert.ok(!paths.some((p) => p.endsWith('/theirs') || p.endsWith('/deep')), 'another workspace\'s repository, and one too deep, are left out');
  assert.deepEqual(found.roots, [root]);
  assert.deepEqual((await getJson<{ results: { path: string }[] }>(c, '/api/repos?q=team/fre')).results.map((r) => r.path.split('/').pop()), ['free']);
  // Without --workspace, the developer's console finds globex's repository too, with its workspace.
  const all = await startConsole(e, 'console');
  const hit = (await getJson<{ results: { path: string; initiatives: { id: string; client: string }[] }[] }>(all, '/api/repos?q=work/theirs')).results;
  assert.deepEqual(hit.map((r) => r.initiatives), [[{ id: 'hush', client: 'globex', active: true }]]);

  // Another workspace's initiative, repository, or workspace is refused as one that does not exist.
  const ini = await action(c, 'task', ['add', 'hush', `--repo=${theirs}`, '--branch=x', '--brief=x']);
  assert.equal(ini.status, 404);
  assert.equal(ini.error, 'no workstream hush for workspace acme');
  const repo = await action(c, 'task', ['add', 'demo', `--repo=${theirs}`, '--branch=x', '--brief=x']);
  assert.equal(repo.status, 404);
  assert.match(repo.error!, /^no repository .*theirs for workspace acme$/);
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
  assert.equal((await action(c, 'initiative', ['add', 'mine', '--workspace=globex', '--name=Mine'])).error, 'no workspace globex for workspace acme');
  assert.equal((await http(c, 'GET', `/api/branch?repo=${encodeURIComponent(theirs)}&name=x`)).status, 404);
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE id LIKE 'hush.%' OR branch = 'x'").length, 0);

  // A repository both workspaces' initiatives use: refused whether named or left for task add to default to.
  const shared = join(e.dir, 'shared');
  execFileSync('git', ['init', '-q', '-b', 'main', shared]);
  e.cb('initiative', 'add', 'pair', '--workspace', 'acme', '--name', 'Pair', '--repo', shared);
  e.cb('initiative', 'add', 'gpair', '--workspace', 'globex', '--name', 'G pair', '--repo', shared);
  const named = await action(c, 'task', ['add', 'pair', `--repo=${shared}`, '--branch=x', '--brief=x']);
  const defaulted = await action(c, 'task', ['add', 'pair', '--branch=x', '--brief=x']);
  assert.equal(named.status, 404);
  assert.deepEqual([defaulted.status, defaulted.error], [named.status, named.error], 'the default repository gets the same check as a named one');
  assert.equal(rows(e, "SELECT 1 FROM tasks WHERE initiative_id = 'pair'").length, 0);

  // A new initiative of this workspace, in a repository no initiative used.
  const made = await action(c, 'initiative', ['add', 'tools', '--workspace=acme', '--name=Tools', `--repo=${free}`]);
  assert.equal(made.ok, true, made.output);
  // --client=, the name --workspace= had, is the same flag: alone it is checked like it, and with --workspace= it is named twice, in either order.
  assert.equal((await action(c, 'initiative', ['add', 'old', '--client=globex', '--name=Old'])).error, 'no workspace globex for workspace acme');
  for (const both of [['--workspace=acme', '--client=globex'], ['--client=acme', '--workspace=globex']]) {
    const r = await action(c, 'initiative', ['add', 'both', ...both, '--name=Both']);
    assert.deepEqual([r.status, r.error], [400, '--workspace is given twice'], both.join(' '));
  }
  assert.equal((await action(c, 'initiative', ['add', 'old', '--client=acme', '--name=Old'])).ok, true);
  assert.deepEqual(rows<{ id: string; client: string }>(e, "SELECT id, client FROM initiatives WHERE id IN ('old', 'both')").map((r) => ({ ...r })), [{ id: 'old', client: 'acme' }]);
  assert.match((await action(c, 'task', ['add', 'tools', '--branch=first', '--brief=Start.'])).output!, /task tools\.1 added in .*free/);
});

test('the repositories view shows your pull requests and those you review, in two sections, and asks GitHub for no others', async (t) => {
  if (noSockets(t)) return;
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

test("the advisor beside what you read: your question about an item, the memory view, and a started task's brief, only within --workspace", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('initiative', 'add', 'hush', '--workspace', 'globex', '--name', 'Hush Project', '--repo', e.repo);
  e.cb('task', 'add', 'hush', '--repo', e.repo, '--branch', 'hush-branch', '--title', 'Hush title', '--brief', 'Hush brief.');
  e.cb('idea', 'add', 'Keep ideas in a table', '--workspace', 'acme');
  e.cb('idea', 'add', 'Hush idea', '--workspace', 'globex');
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

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const mem = await getJson<{ ok: boolean; memory: { client: string; notes: { text: string }[]; log: { because: string; during: string }[]; waiting: { text: string; source: string }[] } }>(c, '/api/memory');
  assert.equal(mem.status, 200);
  assert.deepEqual([mem.memory.client, mem.memory.notes.map((n) => n.text), mem.memory.log.map((l) => `${l.because} · ${l.during}`)],
    ['acme', ['Asks how a limit was chosen.'], ['the developer said so · answering your questions about idea I1']]);
  assert.deepEqual(mem.memory.waiting.map((x) => `${x.source}: ${x.text}`), [`developer: P1, from the developer's own words, "three, never five", via advisor-acme.advisor: add decided [retries] Three tries, never five. Because: the developer said so`]);
  const theirs = await getJson<{ error: string }>(c, '/api/memory?workspace=globex');
  assert.deepEqual([theirs.status, theirs.error], [404, 'no workspace globex for workspace acme']);
  // client=, the name workspace= had, still names one.
  const old = await getJson<{ error: string }>(c, '/api/memory?client=globex');
  assert.deepEqual([old.status, old.error], [404, 'no workspace globex for workspace acme']);

  // A task's brief, to read once it has started; another workspace's is not there.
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
  // Another workspace's item is refused as one that does not exist.
  const hush = await action(c, 'advisor', ['consult', 'idea:I2', '--question=leak?']);
  assert.deepEqual([hush.status, hush.error], [404, 'no idea I2 for workspace acme']);
  assert.equal((await action(c, 'advisor', ['consult', 'brief:hush.1', '--question=leak?'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'hush.1'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'hush.1', 'B1'])).status, 404);
  assert.equal((await action(c, 'briefing', ['read', 'demo.1', '1'])).status, 400, 'the briefing is named B<n>');
  assert.equal((await action(c, 'briefing', ['ask', 'hush.1'])).status, 404);
  const none = await action(c, 'advisor', ['consult', 'briefing:demo.1', '--question=Why?']);
  assert.equal(none.ok, true, 'a task can be asked about with no briefing');
  assert.equal((await action(c, 'advisor', ['consult', 'idea:I1'])).status, 400, 'a question is needed');
  assert.equal((await action(c, 'advisor', ['restart', '--workspace', 'acme'])).status, 400, 'only consult and free run from the console');
  // Freeing an advisor session: another workspace's is refused as one that does not exist.
  assert.deepEqual(await action(c, 'advisor', ['free', 'advisor-hush.advisor']).then((r) => [r.status, r.error]), [404, 'no participant advisor-hush.advisor for workspace acme']);
  assert.equal((await action(c, 'advisor', ['free', 'a b'])).status, 400);
  assert.equal(rows(e, 'SELECT 1 FROM advisor_consults').length, 2);
});

test("the day's digest reaches the page on its [digest] item; the console records your read and your docs answers, only within --workspace", async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  // Two digests, written directly: acme's carries a docs task, globex's is another workspace's.
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'docs-branch', '--title', 'Lanes docs');
  const db = new DatabaseSync(join(e.home, 'callboard.db'));
  db.prepare("UPDATE tasks SET template = 'docs', closed_at = '2026-12-15T12:00:00.000Z', outcome = 'converged' WHERE id = 'demo.1'").run();
  db.prepare("INSERT INTO docs_converged (task_id, round, at) VALUES ('demo.1', 2, '2026-12-15T11:00:00.000Z')").run();
  const body = (id: string, docs: boolean) => JSON.stringify({ tasks: [{ id, title: 'Lanes docs', outcome: 'converged', merged: false, closed: true, pr: null, docs: docs ? { readers: [] } : null, briefing: null }], drift: [], ideas: [], writerWait: [] });
  const ins = db.prepare("INSERT INTO digests (client, day, since, until, body, written_at) VALUES (?, '2026-12-15', '2026-12-14T18:00:00.000Z', '2026-12-15T18:00:00.000Z', ?, '2026-12-15T18:00:00.000Z')");
  ins.run('acme', body('demo.1', true));
  ins.run('globex', body('hush.1', false));
  db.close();

  const c = await startConsole(e, 'console', '--workspace', 'acme');
  const board = JSON.parse((await http(c, 'GET', '/api/board')).body) as { attention: { kind: string; key: string; digest: { id: number; client: string; day: string; markdown: string; docs: { task: string; title: string; read: string | null }[] } | null }[] };
  const items = board.attention.filter((i) => i.kind === 'digest');
  assert.deepEqual(items.map((i) => i.key), ['digest:D1'], "another workspace's digest is not on the page");
  const dg = items[0]!.digest!;
  assert.deepEqual([dg.id, dg.client, dg.day, dg.docs], [1, 'acme', '2026-12-15', [{ task: 'demo.1', title: 'Lanes docs', read: null }]]);
  assert.match(dg.markdown, /demo\.1 "Lanes docs" closed/);

  assert.equal((await action(c, 'digest', ['read', 'D2'])).status, 404, "another workspace's digest is refused as one that does not exist");
  assert.equal((await action(c, 'digest', ['skip', 'D2'])).status, 404);
  assert.equal((await action(c, 'digest', ['helped', 'D2', 'hush.1=yes'])).status, 404);
  assert.equal((await action(c, 'digest', ['show', 'D1'])).status, 400, 'the page reads it with read');
  assert.equal((await action(c, 'digest', ['helped', 'D1', '--note=x'])).status, 400);
  const helped = await action(c, 'digest', ['helped', 'D1', 'demo.1=partly']);
  assert.equal(helped.ok, true, helped.output);
  assert.match(helped.output!, /D1: recorded 1 read: demo\.1 partly/);
  assert.deepEqual(rows<{ task_id: string; helped: string }>(e, 'SELECT task_id, helped FROM docs_reads').map((x) => ({ ...x })), [{ task_id: 'demo.1', helped: 'partly' }]);
  const read = await action(c, 'digest', ['read', 'D1']);
  assert.equal(read.ok, true, read.output);
  assert.deepEqual(rows<{ reads: number }>(e, "SELECT reads FROM digests WHERE client = 'acme'").map((x) => x.reads), [1]);
  const after = JSON.parse((await http(c, 'GET', '/api/board')).body) as typeof board;
  assert.deepEqual(after.attention.filter((i) => i.kind === 'digest'), [], 'read, it leaves attention');
  // Read, the page still has it by its number, as after a reload; another workspace's is refused as one that does not exist.
  const again = await getJson<{ digest: { id: number; read: boolean; markdown: string; docs: { read: string | null }[] } }>(c, '/api/digest?id=1');
  assert.deepEqual([again.status, again.digest.id, again.digest.read, again.digest.docs.map((x) => x.read)], [200, 1, true, ['partly']]);
  assert.match(again.digest.markdown, /demo\.1 "Lanes docs" closed/);
  assert.deepEqual(rows<{ reads: number }>(e, "SELECT reads FROM digests WHERE client = 'acme'").map((x) => x.reads), [1], 'fetching it is no read');
  const theirs = await getJson<{ error: string }>(c, '/api/digest?id=2');
  assert.deepEqual([theirs.status, theirs.error], [404, 'no digest D2 for workspace acme']);
  assert.equal((await getJson(c, '/api/digest?id=9')).status, 404);
  assert.equal((await getJson(c, '/api/digest?id=1x')).status, 400);
});
