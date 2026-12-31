// The overview of a stack through the console's server: the board says where a
// PR stands in its stack, the page is served for a task of the console's
// workspace alone, and showing a version is the developer's read of it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { ROOT, waitFor, type Env } from './helpers.ts';
import { noSockets } from './sockets.ts';
import { SVG, overviewWorld, page } from './overviews.ts';

const procs: ChildProcess[] = [];
after(() => procs.forEach((p) => p.kill('SIGKILL')));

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
    // A connection of its own: the commands between two requests hold this process past the console's keep-alive window.
    const req = request({ agent: false, host: '127.0.0.1', port: c.port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (d) => (text += d));
      res.on('end', () => ok({ status: res.statusCode!, json: JSON.parse(text) as Record<string, unknown> }));
    });
    req.on('error', fail);
    req.end(data);
  });
}

test('the console serves the overview of a task of its workspace, and a version shown is a version read', async (t) => {
  if (noSockets(t)) return;
  const w = overviewWorld(t, 2);
  const { e } = w;
  w.tick();
  w.later(11);
  assert.equal(w.submit(page(['demo.1', 'demo.2'], { design: 'Drawn apart.' }), { svg: SVG }).status, 0);
  e.cb('workspace', 'set', 'globex', '--fake', e.profile('globex'));
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/alone', '--title', 'Alone', '--brief', 'x');

  const c = await startConsole(e, '--workspace', 'acme');
  const board = (await http(c, 'GET', '/api/board')).json as { tasks: { id: string; stack: { id: string; place: string; version: number | null; changed: boolean; state: string } | null }[] };
  const of = (id: string) => board.tasks.find((x) => x.id === id)!.stack;
  assert.deepEqual({ ...of('demo.2')!, place: '', state: '' }, { id: 'O1', place: '', state: '', version: 1, changed: false });
  assert.match(of('demo.2')!.place, /^In the stack, 2 of 2: on "part 1" \(not started\); adds "part 2"\. Overview: s$/);
  assert.equal(of('demo.3'), null);

  const got = await http(c, 'GET', '/api/stack?task=demo.2');
  assert.equal(got.status, 200);
  const stack = got.json['stack'] as { version: number; svg: string; text: string; order: string[] };
  assert.deepEqual([stack.version, stack.svg], [1, SVG]);
  assert.match(stack.order.join('\n'), /demo\.2 .*← this PR/);
  assert.equal(w.overview()!.read_version, null, 'fetching it is no read');
  const acted = await http(c, 'POST', '/api/action', { cmd: 'stack', args: ['read', 'demo.2', 'O1', '1'] });
  assert.equal(acted.json['ok'], true, JSON.stringify(acted.json));
  assert.equal(w.overview()!.read_version, 1);

  assert.equal((await http(c, 'POST', '/api/action', { cmd: 'stack', args: ['read', 'demo.2', '1'] })).status, 400, 'a read names its overview');

  // The PR of demo.1 gets a revision that converges: nothing in the order, the version, or the work moves, and its entry is no longer checked.
  const s = w.converge(1, 'one.txt', 'one\n');
  w.e.cb('stack', 'ask', 'demo.1');
  w.tick();
  assert.equal(w.overview()!.work, 'given');
  assert.equal(w.same().status, 0);
  const now = async () => {
    const tasks = ((await http(c, 'GET', '/api/board')).json as typeof board).tasks;
    const shown = (await http(c, 'GET', '/api/stack?task=demo.2')).json['stack'] as { version: number; text: string; order: string[]; work: string | null };
    return { state: tasks.find((x) => x.id === 'demo.2')!.stack!.state, planned: /- demo\.1 \(.*as planned/.test(shown.text), rest: [shown.version, shown.order, shown.work] };
  };
  const before = await now();
  assert.equal(before.planned, false);
  s.commit('one.txt', 'one, again\n');
  s.submit();
  s.review('converged');
  w.tick();
  const after = await now();
  assert.deepEqual(after.rest, before.rest);
  assert.equal(after.planned, true);
  assert.notEqual(after.state, before.state, 'so a page that shows it reads it again');

  assert.equal((await http(c, 'GET', '/api/stack?task=demo.3')).status, 404);
  assert.equal((await http(c, 'GET', '/api/stack?task=../x')).status, 400);
  assert.equal((await http(c, 'POST', '/api/action', { cmd: 'stack', args: ['submit', 'demo.2'] })).status, 400, "an agent's command is not the console's");

  const other = await startConsole(e, '--workspace', 'globex');
  assert.equal((await http(other, 'GET', '/api/stack?task=demo.2')).status, 404);
  assert.match(String((await http(other, 'POST', '/api/action', { cmd: 'stack', args: ['ask', 'demo.2'] })).json['error']), /no task demo\.2 for workspace globex/);
  assert.match(String((await http(other, 'POST', '/api/action', { cmd: 'advisor', args: ['consult', 'overview:O1', '--question=Why?'] })).json['error']), /no overview O1 for workspace globex/);
});
