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
  children: El[] = [];
  parent: El | null = null;
  #top = 0;
  height = 200;
  append(...kids: unknown[]): void {
    for (const k of kids) {
      if (!(k instanceof El)) continue;
      k.parent = this;
      this.children.push(k);
      // A pane body's content is what it was drawn with; a redraw draws a new body.
      if (k.className === 'pane-body') k.height = El.content[this.dataset['key'] ?? ''] ?? 200;
    }
  }
  replaceChildren(): void { for (const k of this.children) k.parent = null; this.children = []; }
  after(): void {}
  remove(): void {}
  setAttribute(): void {}
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.listeners[type] ??= []).push(fn); }
  fire(type: string, e: unknown = {}): void { for (const fn of this.listeners[type] ?? []) fn(e); }
  contains(n: unknown): boolean {
    for (let e = n instanceof El ? n : null; e; e = e.parent) if (e === this) return true;
    return false;
  }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  querySelectorAll(sel: string): El[] {
    if (!sel.startsWith('.')) return [];
    const out: El[] = [];
    const walk = (e: El): void => { for (const k of e.children) { if (k.className.split(' ').includes(sel.slice(1))) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
  closest(): null { return null; }
  focus(): void {}
  blur(): void {}
  setSelectionRange(): void {}
  // A stand-in for layout: a pane body's text wraps to more lines the more
  // panes share the row, and the browser clamps scrollTop to what fits.
  // `content` sets the height, per pane in the row, of pane bodies drawn
  // from then on, by pane key.
  static content: Record<string, number> = {};
  get clientHeight(): number { return 100; }
  get scrollHeight(): number {
    const row = this.parent?.parent;
    return row ? this.height * row.children.length : 0;
  }
  get scrollTop(): number { return this.#top; }
  set scrollTop(v: number) { this.#top = Math.max(0, Math.min(v, this.scrollHeight - this.clientHeight)); }
}

interface Page {
  run: (code: string) => unknown;
  sent: { cmd: string; args: string[] }[];
  /** The page's selection; tests set it. */
  selection: { isCollapsed: boolean; anchorNode: unknown; focusNode: unknown };
  /** document's own listeners, by event type. */
  doc: El;
  panes: () => El[];
}

/** Loads the page script; actions are captured instead of posted. */
function loadPage(): Page {
  El.content = {};
  const html = readFileSync(PAGE_PATH, 'utf8');
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const byId: Record<string, El> = {};
  const doc = new El();
  const selection: Page['selection'] = { isCollapsed: true, anchorNode: null, focusNode: null };
  const document = {
    getSelection: () => selection,
    getElementById: (id: string) => (byId[id] ??= new El()), createElement: () => new El(), createTextNode: (t: string) => Object.assign(new El(), { textContent: String(t) }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: (t: string, fn: (e: unknown) => void) => doc.addEventListener(t, fn), activeElement: null, visibilityState: 'hidden',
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
  return { run: (code) => vm.runInContext(code, ctx), sent, selection, doc, panes: () => [...byId['panes']!.children] };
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

test('a redraw keeps each pane where it was, and a pane at the end stays at the end', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); render();");
  const tops = (): number[] => JSON.parse(String(p.run("JSON.stringify($('panes').querySelectorAll('.pane-body').map((b) => b.scrollTop))")));
  const n = tops().length;
  assert.ok(n >= 3, `zoomed into a task shows its sessions and thread side by side (${n} panes)`);
  // Every pane at the end, except the second, which is part way down.
  p.run("$('panes').querySelectorAll('.pane-body').forEach((b, i) => { b.scrollTop = i === 1 ? 150 : b.scrollHeight; });");
  const end = 200 * n - 100;
  assert.deepEqual(tops(), Array.from({ length: n }, (_, i) => (i === 1 ? 150 : end)));
  // Leaving a pane redraws them all. Restored one at a time while the row was
  // still filling, the first panes were clamped to a single pane's height.
  p.run("key('l');");
  assert.equal(p.run('S.focus'), 1);
  assert.deepEqual(tops(), Array.from({ length: n }, (_, i) => (i === 1 ? 150 : end)));
});

test('a pane whose content fit stays at the top when it grows, so an expanded row stays in view', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); render();");
  const thread = "$('panes').querySelectorAll('.pane-body').at(-1)";
  // The thread fits in its pane (3 panes of 20 is 60 of 100): nothing to scroll.
  El.content['thread:demo.1'] = 20;
  p.run('renderPanes();');
  assert.equal(p.run(`${thread}.scrollHeight <= ${thread}.clientHeight && ${thread}.scrollTop === 0`), true);
  // Clicking a round expands it and redraws; the pane now overflows.
  El.content['thread:demo.1'] = 200;
  p.run('renderPanes();');
  assert.equal(p.run(`${thread}.scrollHeight > ${thread}.clientHeight`), true);
  assert.equal(p.run(`${thread}.scrollTop`), 0);
});

test('a selection in a pane survives the click that ends it and a board event, until it clears', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); render();");
  const root = (): El => p.run("$('panes')") as El;
  const click = (pane: El, type = 'click'): void => root().fire(type, { button: 0, target: { closest: (q: string) => (q === '.pane' ? pane : null) } });
  const before = p.panes();
  assert.ok(before.length >= 2);
  const board = JSON.stringify(BOARD);

  // Text selected in the first pane: the click that ends the drag lands on the second.
  const body = before[0]!.querySelector('.pane-body');
  Object.assign(p.selection, { isCollapsed: false, anchorNode: body, focusNode: body });
  click(before[1]!);
  assert.equal(p.run('S.focus'), 0, 'the click that ends a selection does not move focus');
  assert.deepEqual(p.panes(), before, 'nor redraw the panes');
  // A board event waits while the selection is in a pane.
  p.run(`applyBoard(${board});`);
  assert.deepEqual(p.panes(), before);
  // Clearing the selection runs the redraw that waited.
  p.selection.isCollapsed = true;
  p.doc.fire('selectionchange');
  const after = p.panes();
  assert.notEqual(after[0], before[0]);

  // A plain click moves focus; one on the pane already focused redraws nothing.
  click(after[1]!);
  assert.equal(p.run('S.focus'), 1);
  const focused = p.panes();
  assert.notEqual(focused[0], after[0]);
  click(focused[1]!);
  assert.deepEqual(p.panes(), focused);

  // A drag in a pane holds a board redraw until the button is released.
  click(focused[0]!, 'mousedown');
  p.run(`applyBoard(${board});`);
  assert.deepEqual(p.panes(), focused);
  p.doc.fire('mouseup');
  assert.notEqual(p.panes()[0], focused[0]);
});

test('the workstreams view shows queued and planned tasks dimmed, with what they wait for', () => {
  const p = loadPage();
  const waiting = (id: string, state: string, stage: string) => ({ ...taskView(id), state, who: state, stage, next: `nobody yet: the task is ${state}`, sessions: [] });
  const board = {
    ...BOARD,
    streams: [{ ...BOARD.streams[0]!, tasks: ['demo.1', 'demo.3', 'demo.4'] }],
    tasks: [taskView('demo.1'), waiting('demo.3', 'queued', 'queued after demo.1'), waiting('demo.4', 'planned', 'planned, not started')],
    attention: [],
  };
  p.run(`B = ${JSON.stringify(board)};`);
  const text = (e: El): string => e.textContent + e.children.map(text).join('');
  const rows = (p.run('streamPane(B.streams[0]).body().flat(Infinity)') as El[]).filter((e) => e && e.className === 'row');
  const shown = rows.map((r) => ({ key: text(r.children[0]!), keyTone: r.children[0]!.className, value: text(r.children[1]!), tone: r.children[1]!.className }));
  assert.deepEqual(JSON.parse(JSON.stringify(shown.slice(-3))), [
    { key: '● 1', keyTone: 'k go', value: '', tone: 'v ' },
    { key: '○ 3', keyTone: 'k dim', value: 'queued after demo.1', tone: 'v dim' },
    { key: '○ 4', keyTone: 'k dim', value: 'planned, not started', tone: 'v dim' },
  ]);
});
