// The console page's own script, run in a VM with a small DOM stand-in, so
// command dispatch is tested without a browser: which target a command acts
// on when it names none, and that an offered command reaches the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PAGE_PATH } from '../src/console.ts';

class Node {}
class El extends Node {
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  className = '';
  textContent = '';
  hidden = true;
  value = '';
  append(): void {}
  replaceChildren(): void {}
  after(): void {}
  remove(): void {}
  setAttribute(): void {}
  addEventListener(): void {}
  querySelector(): null { return null; }
  querySelectorAll(): El[] { return []; }
  closest(): null { return null; }
  focus(): void {}
  blur(): void {}
  setSelectionRange(): void {}
}

interface Page {
  run: (code: string) => unknown;
  sent: { cmd: string; args: string[] }[];
}

/** Loads the page script; actions are captured instead of posted. */
function loadPage(): Page {
  const html = readFileSync(PAGE_PATH, 'utf8');
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const document = {
    getElementById: () => new El(), createElement: () => new El(), createTextNode: () => new Node(),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, activeElement: null, visibilityState: 'hidden',
  };
  const ctx = vm.createContext({
    document, Node, URLSearchParams, CSS: { escape: (s: string) => s }, navigator: {}, location: { search: '' },
    setInterval: () => 0, EventSource: class {}, fetch: () => Promise.reject(new Error('no network in tests')), console,
  });
  vm.runInContext(script, ctx);
  const sent: Page['sent'] = [];
  // Copied into this realm, so deepEqual compares plain arrays.
  ctx['capture'] = (cmd: string, args: string[]) => sent.push({ cmd: String(cmd), args: Array.from(args, String) });
  vm.runInContext('runAction = (cmd, args) => capture(cmd, args);', ctx);
  return { run: (code) => vm.runInContext(code, ctx), sent };
}

const session = (id: string, role: string) => ({ id, role, agent: `fake-${role}`, harness: 'fake', model: '', profile: '', status: 'running', state: 'idle', line: '', waiting: '', ref: `ref-${id}`, attach: null, external: false, canType: true, typed: null, release: null });
const taskView = (id: string) => ({
  id, initiative: 'demo', title: id, repo: '/r', repoKey: 'r', branch: `b-${id}`, base: 'main', template: 'pair', bridge: 3, derivedFrom: null,
  stage: '', next: '', who: 'author', state: 'live', sessions: [session(`${id}.author`, 'author'), session(`${id}.reviewer`, 'reviewer')], thread: [], peek: '', error: null,
});
const item = (kind: string, key: string, taskId: string, command: string | null) => ({ key, kind, initiative: 'Demo', task: taskId, text: '', action: '', at: null, ago: '', idle: false, act: { command, run: command ? null : 'x' } });
const BOARD = {
  at: '', client: null, idleAfter: 30,
  streams: [{ id: 'demo', name: 'Demo', client: 'acme', goal: '', progress: '', delivery: true, scope: [], tasks: ['demo.1', 'demo.2'] }],
  tasks: [taskView('demo.1'), taskView('demo.2')],
  attention: [
    item('converged', 'converged:demo.2:3', 'demo.2', 'ack demo.2'),
    item('close-left', 'close-left:demo.0.author:L4', 'demo.0', 'close demo.0'),
    item('typed', 'typed:demo.1.reviewer:000-hook.json', 'demo.1', 'release demo.1.reviewer'),
  ],
  repos: [], counts: { decisions: 0, attention: 3, idle: 0, typed: 1, live: 4 },
};

function withBoard(): Page {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(BOARD)};`);
  return p;
}

test('a command without a target acts on the attention item in view, not on a task opened before', () => {
  const p = withBoard();
  // Open demo.1 at session level, then switch to attention and focus demo.2's item.
  p.run("runCommand(':e demo.1'); runCommand(':attention'); S.focus = 0;");
  assert.equal(p.run('S.level'), 2, 'the zoom level of the other mode is left as it was');
  p.run("runCommand(':ack');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'ack', args: ['demo.2'] });
  p.run("runCommand(':cap 7');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'cap', args: ['demo.2', '7'] });
  p.run("runCommand(':verdict 3 findings');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'verdict', args: ['demo.2', '3', 'findings'] });
  // A typed hold's item names the session to release.
  p.run("S.focus = 2; runCommand(':release');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'release', args: ['demo.1.reviewer'] });
  // Back in workstreams at session level, the opened task is the target again.
  p.run("runCommand(':e demo.1'); runCommand(':ack');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'ack', args: ['demo.1'] });
  // In the repository list nothing is focused that a command could act on.
  p.run("runCommand(':repos'); runCommand(':ack');");
  assert.equal(p.sent.length, 5);
  assert.match(String(p.run('S.msg')), /^E471: name the task/);
});

test('the close an item offers for a closed task reaches the server, by a and Enter', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); runCommand(':attention'); S.focus = 1;");
  // a puts the item's command on the command line; Enter runs it after y.
  p.run("key('a');");
  assert.equal(p.run('S.cmd'), 'close demo.0');
  p.run('const line = S.cmd; S.cmd = null; runCommand(line);');
  assert.match(String(p.run('S.confirm && S.confirm.text')), /^Close demo\.0\?/);
  p.run('S.confirm.run();');
  assert.deepEqual(p.sent.at(-1), { cmd: 'close', args: ['demo.0'] });
  // Named explicitly, with flags, from anywhere.
  p.run("runCommand(':streams'); runCommand(':close demo.0 --force'); S.confirm.run();");
  assert.deepEqual(p.sent.at(-1), { cmd: 'close', args: ['demo.0', '--force'] });
  p.run("runCommand(':close demo.0 --abandon --reason=gave up on it'); S.confirm.run();");
  assert.deepEqual(p.sent.at(-1), { cmd: 'close', args: ['demo.0', '--abandon', '--reason=gave up on it'] });
  // Flags alone act on the focused task.
  p.run("runCommand(':attention'); S.focus = 0; runCommand(':close --force'); S.confirm.run();");
  assert.deepEqual(p.sent.at(-1), { cmd: 'close', args: ['demo.2', '--force'] });
});

test('an unknown command gets a vim-style error, and agent signals are not commands', () => {
  const p = withBoard();
  for (const c of ['bogus', 'submit', 'ask', 'derive', 'done']) {
    p.run(`runCommand(':${c} x');`);
    assert.equal(p.run('S.msg'), `E492: Not a console command: ${c}`);
  }
  assert.equal(p.sent.length, 0);
});
