// The console's record of itself (src/consolelog.ts), as its server keeps
// it, with no session running: each action from its request to its
// command's exit, with the tick lock it waited for and the action ahead of
// it on the same thing; Cancel, before and after the console has the
// action; an action stopped once it has run too long; the version a page
// was served with and the one the event stream says; and GET /api/health,
// which the console health view reads. The page's side is in
// test/console-page.test.ts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { execFileSync } from '../src/spawn.ts';
import { once } from 'node:events';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, advance, basicInitiative, clockNow, consoleRequest, setup, tickLockHolder, waitFor, type Env } from './helpers.ts';
import { noSockets } from './sockets.ts';

const procs: ChildProcess[] = [];
after(() => procs.forEach((p) => p.kill()));

interface Console {
  port: number;
  token: string;
}

/** Runs `callboard console` and waits for the URL it prints. */
async function startConsole(e: Env): Promise<Console> {
  const proc = spawn(join(ROOT, 'bin', 'callboard'), ['console'], { env: { ...e.env }, stdio: ['ignore', 'pipe', 'pipe'] });
  procs.push(proc);
  e.stopFirst(() => proc.kill('SIGKILL'));
  let out = '';
  let exited: number | null | undefined;
  proc.stdout!.on('data', (d: Buffer) => (out += d.toString()));
  proc.stderr!.on('data', (d: Buffer) => (out += d.toString()));
  proc.on('exit', (code) => (exited = code));
  const m = await waitFor('the console URL', () => {
    if (exited !== undefined) throw new Error(`console exited ${exited}:\n${out}`);
    return /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([\w-]+)/.exec(out);
  }, { env: e });
  return { port: Number(m[1]), token: m[2]! };
}

function http(c: Console, method: string, path: string, body?: unknown): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = { Host: `127.0.0.1:${c.port}`, 'X-Callboard-Token': c.token };
  if (body !== undefined) Object.assign(headers, { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${c.port}` });
  return new Promise((ok, fail) => {
    const req = consoleRequest(c.port, { method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => ok({ status: res.statusCode!, body: text }));
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

interface Reply {
  status: number;
  ok: boolean;
  id?: string;
  state?: string;
  output?: string;
  error?: string;
  detail?: string;
  action?: { ok: boolean; id: string; state: string; command: string; output: string };
}

const post = async (c: Console, path: string, body: unknown): Promise<Reply> => {
  const r = await http(c, 'POST', path, body);
  return { status: r.status, ...(JSON.parse(r.body) as Omit<Reply, 'status'>) };
};
const action = (c: Console, cmd: string, args: string[], id?: string) => post(c, '/api/action', { cmd, args, ...(id ? { id } : {}) });
const cancel = (c: Console, id: string) => post(c, '/api/cancel', { id });

interface Wait { kind: string; since: number; until: number | null; detail: string; behind?: string; holder?: { pid: number; what: string | null } | null }
interface Entry {
  id: string; command: string; target: string; state: string; receivedAt: number; startedAt: number | null; finishedAt: number | null;
  pid: number | null; exit: number | null; waits: Wait[]; output: string; stopping: string | null;
}
interface Health {
  ok: boolean;
  now: number;
  server: { pid: number; startedAt: number; version: { id: string; commit: string; page: string }; pages: number; client: string | null };
  requests: { inFlight: { route: string }[]; slow: unknown[] };
  stalls: unknown[];
  actions: Entry[];
  watcher: { pid: number | null; lastPass: string | null; stale: boolean; why: string | null };
  tickLock: { pid: number; what: string | null; text: string; stuck: boolean } | null;
  waiting: number;
}

const health = async (c: Console): Promise<Health> => JSON.parse((await http(c, 'GET', '/api/health')).body) as Health;

/** Asks GET /api/health until pred holds of it; returns what it returned. */
async function healthUntil<T>(c: Console, what: string, pred: (h: Health) => T): Promise<Exclude<T, false | null | undefined | 0 | ''>> {
  const end = Date.now() + 60_000;
  let last: Health | null = null;
  for (;;) {
    last = await health(c);
    const v = pred(last);
    if (v) return v as Exclude<T, false | null | undefined | 0 | ''>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}; last health: ${JSON.stringify(last).slice(0, 3000)}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** The event stream's events, by name, as they come. */
function subscribe(c: Console): { events: { name: string; data: unknown }[]; close: () => void } {
  const events: { name: string; data: unknown }[] = [];
  let buf = '';
  const req = consoleRequest(c.port, { path: `/events?token=${c.token}` }, (res) => {
    res.setEncoding('utf8');
    res.on('data', (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const name = /^event: (.*)$/m.exec(ev)?.[1];
        const data = /^data: (.*)$/m.exec(ev)?.[1];
        if (name && data) events.push({ name, data: JSON.parse(data) as unknown });
      }
    });
  });
  req.end();
  return { events, close: () => req.destroy() };
}

test('the page and the event stream carry the version of Callboard that serves them, as the health view does', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e);
  const h = await health(c);
  assert.equal(h.ok, true);
  // The commit of the checkout the console runs from.
  const commit = execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { cwd: ROOT, encoding: 'utf8', env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))) }).trim();
  assert.equal(h.server.version.commit, commit);
  assert.match(h.server.version.page, /^[0-9a-f]{12}$/);
  // The page carries it, for comparing with the event stream's after a reconnect.
  const page = (await http(c, 'GET', `/?token=${c.token}`)).body;
  const served = JSON.parse(/const PAGE_VERSION = (\{.*?\});/.exec(page)![1]!) as { id: string };
  assert.equal(served.id, h.server.version.id);
  const sse = subscribe(c);
  t.after(() => sse.close());
  const hello = await waitFor('the hello event', () => sse.events.find((x) => x.name === 'hello'), { env: e });
  assert.deepEqual((hello.data as { version: unknown }).version, h.server.version);
  assert.equal((hello.data as { pid: number }).pid, h.server.pid);
  // The health view's other parts: nothing runs, so no watcher and a free tick lock; this request is in flight.
  assert.equal(h.watcher.pid, null);
  assert.equal(h.tickLock, null);
  assert.ok(h.requests.inFlight.some((r) => r.route === 'GET /api/health'), JSON.stringify(h.requests));
  assert.ok(!JSON.stringify(h).includes(c.token), 'the token is never in the health view');
  assert.equal((await health(c)).server.pages, 1, 'the open event stream counts as a page');
});

test('each action is logged from its request to its exit; a refused one too, and an id is used once', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e);
  const sse = subscribe(c);
  t.after(() => sse.close());
  const ok = await action(c, 'delivery', ['on', 'demo'], 'act-1');
  assert.equal(ok.ok, true, ok.output);
  assert.equal(ok.id, 'act-1');
  assert.equal(ok.state, 'done');
  const h = await health(c);
  const a = h.actions.find((x) => x.id === 'act-1')!;
  assert.equal(a.command, 'callboard delivery on demo');
  assert.equal(a.target, 'demo');
  assert.equal(a.state, 'done');
  assert.equal(a.exit, 0);
  assert.deepEqual(a.waits, []);
  assert.ok(a.receivedAt <= a.startedAt! && a.startedAt! <= a.finishedAt!, JSON.stringify(a));
  assert.ok(a.pid! > 0);
  assert.match(a.output, /delivery on for demo/);

  // Refused: logged, without running anything.
  const bad = await action(c, 'bogus', [], 'act-2');
  assert.equal(bad.status, 400);
  assert.equal(bad.state, 'refused');
  const refused = (await health(c)).actions.find((x) => x.id === 'act-2')!;
  assert.equal(refused.state, 'refused');
  assert.equal(refused.startedAt, null);
  assert.match(refused.output, /the console does not run "bogus"/);
  // The page hears it once, ended, with why: a dialog settles on its first word that an action ended.
  const heard = () => sse.events.filter((x) => x.name === 'action' && (x.data as Entry).id === 'act-2');
  await waitFor('the refusal on the event stream', () => heard().length, { env: e });
  const told = heard();
  assert.deepEqual(told.map((x) => [(x.data as Entry).state, (x.data as Entry).output]), [['refused', refused.output]]);

  // The same id again is refused, so a dialog never follows another action's log.
  const again = await action(c, 'delivery', ['off', 'demo'], 'act-1');
  assert.equal(again.status, 409);
  assert.match(again.error!, /already has an action act-1/);
  // Without an id, the console makes one.
  const plain = await action(c, 'delivery', ['off', 'demo']);
  assert.equal(plain.ok, true);
  assert.match(plain.id!, /^[0-9a-f]{16}$/);
  assert.deepEqual((await health(c)).actions.slice(0, 3).map((x) => x.id), [plain.id, 'act-2', 'act-1'], 'newest first');
});

test('an action says it waits for the tick lock and who holds it; one on the same thing queues behind it; Cancel drops it, and refuses one not yet received', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e);
  const sse = subscribe(c);
  t.after(() => sse.close());
  const holder = await tickLockHolder(e, "a watcher's pass", Date.now());

  // park brings sessions up to date first, under the tick lock: it waits for the holder.
  const first = action(c, 'park', ['demo.1'], 'act-a');
  const waiting = await healthUntil(c, 'park waiting for the tick lock', (h) => {
    const a = h.actions.find((x) => x.id === 'act-a');
    return a && a.state === 'running' && a.waits.find((w) => w.kind === 'tick-lock' && w.until === null);
  });
  assert.equal(waiting.holder!.pid, holder.pid);
  assert.equal(waiting.holder!.what, "a watcher's pass");
  assert.equal(waiting.detail, `callboard process ${holder.pid} (a watcher's pass)`);
  const h = await health(c);
  assert.equal(h.tickLock!.pid, holder.pid);
  assert.ok(h.waiting >= 1, 'the health view counts the command waiting for the lock');
  // The page heard it as it happened.
  assert.ok(sse.events.some((x) => x.name === 'action' && (x.data as Entry).id === 'act-a' && (x.data as Entry).waits.some((w) => w.kind === 'tick-lock')));

  // A second action on the same task waits behind the first, and says which.
  const second = action(c, 'park', ['demo.1', '--reason=again'], 'act-b');
  const queued = await healthUntil(c, 'the second park queued', (x) => {
    const b = x.actions.find((y) => y.id === 'act-b');
    return b && b.state === 'queued' && b.waits[0];
  });
  assert.equal(queued.kind, 'queue');
  assert.equal(queued.behind, 'act-a');
  assert.equal(queued.detail, 'callboard park demo.1');
  // Cancelled while queued: its command never starts.
  const cb = await cancel(c, 'act-b');
  assert.equal(cb.state, 'queued');
  assert.match(cb.detail!, /dropped from the queue/);
  const b = await second;
  assert.equal(b.ok, false);
  assert.equal(b.state, 'cancelled');
  assert.match(b.output!, /cancelled before its command started; nothing was run/);
  assert.equal((await health(c)).actions.find((x) => x.id === 'act-b')!.startedAt, null);
  // One that comes after the cancelled one still waits for the first, which still runs, and names it.
  const third = action(c, 'park', ['demo.1', '--reason=third'], 'act-d');
  const behindFirst = await healthUntil(c, 'the third park queued', (x) => {
    const d = x.actions.find((y) => y.id === 'act-d');
    return d && d.state === 'queued' && d.waits[0];
  });
  assert.equal(behindFirst.behind, 'act-a');

  // Cancelled before the console has it (the browser may still hold the request): refused when it comes.
  const early = await cancel(c, 'act-c');
  assert.equal(early.state, 'not-received');
  const late = await action(c, 'delivery', ['on', 'demo'], 'act-c');
  assert.equal(late.status, 409);
  assert.equal(late.state, 'refused');
  assert.match(late.error!, /you cancelled this before the console received it, so it was not run/);

  // The holder lets go: the first goes on, and its wait has an end.
  holder.kill('SIGKILL');
  const a = await first;
  assert.ok(a.state === 'done' || a.state === 'failed', JSON.stringify(a));
  const done = (await health(c)).actions.find((x) => x.id === 'act-a')!;
  assert.ok(done.waits.every((w) => w.until !== null), JSON.stringify(done.waits));
  assert.equal(done.exit, a.state === 'done' ? 0 : done.exit);
  const ended = await cancel(c, 'act-a');
  assert.match(ended.detail!, /it had already ended/);
  // With how it ended, as its reply said it, for a page that did not hear.
  assert.deepEqual(ended.action, { ok: a.ok, id: 'act-a', state: a.state, command: done.command, output: done.output });
  // The third ran only after the first ended.
  await third;
  const d = (await health(c)).actions.find((x) => x.id === 'act-d')!;
  assert.ok(d.startedAt! >= done.finishedAt!, JSON.stringify({ d, done }));
  assert.ok(d.waits[0]!.until !== null);
});

test('a command stopped once it has run 5 min on Callboard\'s clock is timed out; one cancelled while it runs is stopped', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  const c = await startConsole(e);
  await tickLockHolder(e, "a watcher's pass", Date.now());

  const slow = action(c, 'park', ['demo.1'], 'act-t');
  const pid = await healthUntil(c, 'park waiting for the tick lock', (h) => {
    const a = h.actions.find((x) => x.id === 'act-t');
    return a && a.waits.some((w) => w.kind === 'tick-lock' && w.until === null) && a.pid;
  });
  // Held where it is, so moving the clock on does not end its own wait first.
  process.kill(pid, 'SIGSTOP');
  try {
    advance(e, 301_000);
    await healthUntil(c, 'the console stopping it', (h) => h.actions.find((x) => x.id === 'act-t')?.stopping === 'timeout');
  } finally {
    process.kill(pid, 'SIGCONT');
  }
  const timedOut = await slow;
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.state, 'timed-out');
  assert.match(timedOut.output!, /^callboard park demo\.1 did not finish within 5 min, so the console stopped it\./);

  const running = action(c, 'close', ['demo.1'], 'act-k');
  await healthUntil(c, 'close waiting for the tick lock', (h) => h.actions.find((x) => x.id === 'act-k')?.waits.some((w) => w.kind === 'tick-lock' && w.until === null));
  const ck = await cancel(c, 'act-k');
  assert.match(ck.detail!, /its command is being stopped/);
  const stopped = await running;
  assert.equal(stopped.state, 'cancelled');
  assert.match(stopped.output!, /^stopped while it ran\./);
  assert.equal((await health(c)).actions.find((x) => x.id === 'act-k')!.stopping, 'cancel');
});

test('the health view gives a stuck holder of the tick lock its own warning, and never also says to wait for it', async (t) => {
  if (noSockets(t)) return;
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', 'demo.1', '--template', 'fakepair');
  e.cb('tick');
  const db = new DatabaseSync(join(e.home, 'callboard.db'), { timeout: 5000 });
  db.prepare("INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at) VALUES (1, 'demo.1.author', 'confirmed', 'gone', ?)").run(new Date(clockNow(e)).toISOString());
  db.prepare("UPDATE participants SET status = 'running' WHERE id = 'demo.1.author'").run();
  db.close();
  for (const [lock, what, ...step] of [['watch.lock', 'callboard watch'], ['tick.lock', 'callboard tick', 'reading a pull request from GitHub', 'PR #12 of demo.3']] as const) {
    const p = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(ROOT, 'test', 'lock-holder.ts'), 'hold', lock, what, ...step], { env: e.env, stdio: ['ignore', 'pipe', 'inherit'] });
    e.stopFirst(() => p.kill('SIGKILL'));
    await once(p.stdout!, 'data');
  }
  const c = await startConsole(e);
  advance(e, 70_000);
  const slow = await health(c);
  assert.equal(slow.tickLock!.stuck, false);
  assert.match(slow.watcher.why!, /waits for callboard process \d+ \(callboard tick\).*Nothing to do yet/);
  advance(e, 110_000);
  const stuck = await health(c);
  assert.equal(stuck.tickLock!.stuck, true);
  assert.equal(stuck.watcher.stale, true);
  assert.equal(stuck.watcher.why, null);
});
