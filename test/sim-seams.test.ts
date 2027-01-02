// What the simulator replaces in src/ for a run with silence (test/sim/silence.ts):
// the tmux program and the adapter's wait, where the sockets are listed, and
// GitHub's answers, which may come later, with the wait for them.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { githubBudget, githubRead, GithubPending, useAnswers, type Answer } from '../src/github.ts';
import { TmuxAdapter, TmuxUnreachable } from '../src/adapters/tmux.ts';
import { all } from '../src/store.ts';
import { enterWorld, makePaths, openWorldDb, removePaths, SimClock } from './sim/world.ts';
import { tempDir } from './helpers.ts';

/** An adapter on a program that says it has no such session, from a server of its own. */
class Modeled extends TmuxAdapter {
  readonly asked: string[] = [];
  waited = 0;
  protected override client(command: string[]) {
    this.asked.push(command.join(' '));
    const a = command[1];
    const head = '/sim/default\t4242\t1800000001\t7\t0\t\t200\t\t';
    return { status: 0, stdout: a === 'display-message' ? (command.at(-1)!.startsWith('#{socket') ? (this.gone ? '/sim/default\t4242\t\t\t\t\t\t\t' : head) : '') : a === 'capture-pane' ? '❯ \n' : '', stderr: '', pid: 1, output: [], signal: null };
  }
  gone = false;
  protected override wait(ms: number): void {
    this.waited += ms;
  }
}

test('a model of the tmux program answers for it, and the adapter waits as the model does', () => {
  const a = new Modeled();
  const began = performance.now();
  assert.equal(a.settledIdle('s').idle, true);
  assert.equal(a.deliver('s', 'hello').accepted, true);
  assert.equal(a.waited, 1200, 'the settle time and the paste time');
  assert.ok(performance.now() - began < 1000, 'neither is waited out');
  assert.deepEqual(a.asked.map((c) => c.split(' ')[1]).slice(-4), ['load-buffer', 'paste-buffer', 'display-message', 'send-keys']);
});

test('a server replaced at its path is seen in the list of sockets a test gives', (t) => {
  const list = join(tempDir(t), 'unix');
  const was = process.env['CALLBOARD_PROC_NET_UNIX'];
  process.env['CALLBOARD_PROC_NET_UNIX'] = list;
  t.after(() => (was === undefined ? delete process.env['CALLBOARD_PROC_NET_UNIX'] : (process.env['CALLBOARD_PROC_NET_UNIX'] = was)));
  const line = (inode: number) => `0000000000000000: 00000002 00000000 00010000 0001 01 ${inode} /sim/default\n`;
  const a = new Modeled();
  a.gone = true;
  writeFileSync(list, line(1));
  assert.equal(a.inspect('s'), null, 'its one server says there is no such session');
  writeFileSync(list, line(1) + line(2));
  assert.throws(() => a.inspect('s'), TmuxUnreachable, 'another still listens at its path');
});

/** A world whose passes wait for GitHub as the real ones do. */
function world(t: TestContext) {
  const paths = makePaths();
  const clock = new SimClock();
  const leave = enterWorld(paths, clock);
  delete process.env['CALLBOARD_GITHUB_WAIT_MS'];
  const db = openWorldDb();
  t.after(() => {
    useAnswers(null);
    db.close();
    leave();
    removePaths(paths);
  });
  return { db, clock };
}

test("an answer may come later: the pass waits for its budget on the test's clock, and a later pass reads it", (t) => {
  const { db } = world(t);
  let waited = 0;
  let dir: string | null = null;
  useAnswers((_c, d): Answer | 'later' => {
    dir = d;
    return 'later';
  }, (ms) => void (waited += ms));
  const ask = () => githubBudget(db, () => githubRead({ file: 'gh', args: ['api', 'user'] }));
  const began = performance.now();
  assert.throws(ask, GithubPending);
  assert.equal(Math.round(waited), 3000);
  assert.ok(performance.now() - began < 2000, 'in no real time');
  writeFileSync(join(dir!, 'out'), 'answered');
  writeFileSync(join(dir!, 'status'), '0\n');
  assert.equal(ask(), 'answered');
  assert.equal(all(db, 'SELECT 1 FROM github_calls').length, 0);
});

test('an answer that comes while a pass waits ends its wait', (t) => {
  const { db } = world(t);
  let waited = 0;
  let dir = '';
  useAnswers((_c, d) => {
    dir = d!;
    return 'later';
  }, (ms) => {
    waited += ms;
    if (waited > 100) writeFileSync(join(dir, 'status'), '0\n');
  });
  assert.equal(githubBudget(db, () => githubRead({ file: 'gh', args: ['api', 'user'] })), '');
  assert.ok(waited < 200, `waited ${waited} ms`);
});
