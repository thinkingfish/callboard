// The console page's own script, run in a VM with a small DOM stand-in, so
// command dispatch is tested without a browser: which target a command acts
// on when it names none, and that an offered command reaches the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PAGE_PATH, pageSource } from '../src/console.ts';
import { WORKSPACE_COLORS } from '../src/core/colors.ts';
import { actionSteps } from '../src/core/attention.ts';
import { docAnswer } from '../src/core/document.ts';

class Node {}
class El extends Node {
  tagName = '';
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  className = '';
  textContent = '';
  hidden = true;
  disabled = false;
  readOnly = false;
  value = '';
  children: El[] = [];
  parent: El | null = null;
  get parentNode(): El | null { return this.parent; }
  get childNodes(): El[] { return this.children; }
  get nodeType(): number { return this.tagName === '#text' ? 3 : 1; }
  #top = 0;
  height = 200;
  append(...kids: unknown[]): void {
    for (const k of kids) {
      if (!(k instanceof El)) continue;
      // As in a browser, a node has one parent: appending it elsewhere moves it.
      if (k.parent) { k.parent.children.splice(k.parent.children.indexOf(k), 1); El.detached(k); }
      k.parent = this;
      this.children.push(k);
      // A pane body's content is what it was drawn with; a redraw draws a new body.
      if (k.className === 'pane-body') k.height = El.content[this.dataset['key'] ?? ''] ?? 200;
    }
  }
  replaceChildren(...kids: unknown[]): void {
    for (const k of this.children) { k.parent = null; El.detached(k); }
    this.children = [];
    this.append(...kids);
  }
  insertBefore(k: El, before: El | null): void {
    this.append(k);
    const at = before ? this.children.indexOf(before) : -1;
    if (at >= 0) this.children.splice(at, 0, this.children.pop()!);
  }
  after(): void {}
  remove(): void {}
  setAttribute(k: string, v: string): void { this.attrs[k] = String(v); }
  /** All the text under this element, as a browser's textContent. */
  get text(): string { return this.tagName === '#text' || !this.children.length ? this.textContent : this.children.map((k) => k.text).join(''); }
  /** This element and every element under it. */
  all(): El[] { return [this, ...this.children.flatMap((k) => k.all())]; }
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
    const want = sel.slice(1).split('.');
    const walk = (e: El): void => { for (const k of e.children) { const has = k.className.split(' '); if (want.every((c) => has.includes(c))) out.push(k); walk(k); } };
    walk(this);
    return out;
  }
  closest(): null { return null; }
  /** What scrollIntoView brought into view, in order, while a test records it: a pane's key, else the class. */
  static scrolled: string[] | null = null;
  scrollIntoView(): void { El.scrolled?.push(this.dataset['key'] ?? this.className); }
  /** The element focused last, as document.activeElement. */
  static focused: El | null = null;
  focus(): void { El.focused = this; }
  blur(): void { if (El.focused === this) El.focused = null; }
  /** As in a browser, the focus leaves an element taken out of its parent, even one put back at once. */
  static detached(k: El): void { if (k.contains(El.focused)) El.focused = null; }
  /** A text box's caret and selection, as setSelectionRange leaves them. */
  selectionStart = 0;
  selectionEnd = 0;
  setSelectionRange(start: number, end: number): void { this.selectionStart = start; this.selectionEnd = end; }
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

interface Store {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** A browser's localStorage, in memory. */
function memoryStore(): Store & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, String(v)), removeItem: (k) => void data.delete(k) };
}

interface Page {
  run: (code: string) => unknown;
  sent: { cmd: string; args: string[] }[];
  /** The page's selection; tests set it. */
  selection: { isCollapsed: boolean; anchorNode: unknown; focusNode: unknown; anchorOffset?: number; focusOffset?: number };
  /** document's own listeners, by event type. */
  doc: El;
  panes: () => El[];
  byId: (id: string) => El;
  /** How often the page reloaded itself, or its Reload button did. */
  reloads: () => number;
  /** URLs the page fetched. */
  fetched: string[];
}

/** A stand-in EventSource: tests fire its events. */
class FakeEvents {
  static all: FakeEvents[] = [];
  url: string;
  readyState = 0;
  closed = false;
  listeners: Record<string, ((e: unknown) => void)[]> = {};
  constructor(url: string) {
    this.url = url;
    FakeEvents.all.push(this);
  }
  addEventListener(type: string, fn: (e: unknown) => void): void { (this.listeners[type] ??= []).push(fn); }
  fire(type: string, e: unknown = {}): void { for (const fn of this.listeners[type] ?? []) fn(e); }
  close(): void { this.closed = true; this.readyState = 2; }
}

interface LoadOpts {
  storage?: Store | 'throws';
  /** The tab's sessionStorage, which a reload keeps: none by default. */
  tab?: Store;
  reply?: { ok: boolean; output?: string; error?: string };
  visible?: boolean;
  /** The page's query string: with a token, the page connects. */
  search?: string;
  /** Answers the page's fetches; by default every fetch fails. */
  fetch?: (url: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => Promise<unknown>;
  /** The version the page says served it (PAGE_VERSION); none by default. */
  version?: { commit: string; changed: boolean; page: string; id: string };
  /** Actions go through the page's own runAction, to the fetch above, rather than being captured. */
  realActions?: boolean;
  /** Stop after the script ran in the head, before the document is parsed (DOMContentLoaded). */
  beforeReady?: boolean;
}

/** Loads the page script; actions are captured instead of posted, and answered by reply. */
function loadPage(o: LoadOpts = {}): Page & { timers: (() => void)[]; ready: () => void } {
  El.content = {};
  const html = pageSource(o.version ?? null);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const byId: Record<string, El> = {};
  const fetched: string[] = [];
  const doc = new El();
  const selection = {
    isCollapsed: true, anchorNode: null as unknown, focusNode: null as unknown, anchorOffset: 0, focusOffset: 0,
    setBaseAndExtent(a: unknown, ao: number, f: unknown, fo: number): void { Object.assign(selection, { isCollapsed: a === f && ao === fo, anchorNode: a, anchorOffset: ao, focusNode: f, focusOffset: fo }); },
  };
  let reloads = 0;
  // The script runs in the head, as in a browser: until the document is parsed, <html> is all there is.
  const document = {
    readyState: 'loading', documentElement: new El(),
    getSelection: () => selection,
    getElementById: (id: string) => (document.readyState === 'loading' ? null : (byId[id] ??= new El())), createElement: (tag: string) => Object.assign(new El(), { tagName: tag.toUpperCase() }),
    createTextNode: (t: string) => Object.assign(new El(), { tagName: '#text', textContent: String(t) }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: (t: string, fn: (e: unknown) => void) => doc.addEventListener(t, fn), activeElement: null, visibilityState: o.visible ? 'visible' : 'hidden',
  };
  const timers: (() => void)[] = [];
  FakeEvents.all = [];
  const ctx = vm.createContext({
    // The style of <html>, as far as the page reads it: the theme's variables.
    getComputedStyle: () => ({ getPropertyValue: (k: string) => themes().blocks[document.documentElement.dataset['theme'] ?? 'dark']![k.slice(2)] ?? '' }),
    document, Node, URLSearchParams, CSS: { escape: (s: string) => s }, navigator: {}, location: { search: o.search ?? '', reload: () => { reloads++; } },
    setInterval: () => 0, setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; }, clearTimeout: () => {}, EventSource: FakeEvents, console, AbortController,
    fetch: (url: string, init?: { method?: string; body?: string; signal?: AbortSignal }) => { fetched.push(String(url)); return o.fetch ? o.fetch(String(url), init) : Promise.reject(new Error('no network in tests')); },
  });
  // Browser storage, which the page must manage without: a store, one that throws, or none.
  if (o.storage === 'throws') {
    Object.defineProperty(ctx, 'localStorage', { get: () => { throw new Error('SecurityError: storage is blocked'); } });
  } else if (o.storage) ctx['localStorage'] = o.storage;
  if (o.tab) ctx['sessionStorage'] = o.tab;
  vm.runInContext(script, ctx);
  const ready = () => { document.readyState = 'interactive'; doc.fire('DOMContentLoaded'); };
  if (!o.beforeReady) ready();
  const sent: Page['sent'] = [];
  // Copied into this realm, so deepEqual compares plain arrays.
  ctx['capture'] = (cmd: string, args: string[]) => {
    sent.push({ cmd: String(cmd), args: Array.from(args, String) });
    return Promise.resolve(o.reply ?? { ok: true, output: 'done' });
  };
  if (!o.realActions) vm.runInContext('runAction = (cmd, args) => capture(cmd, args);', ctx);
  return { run: (code) => vm.runInContext(code, ctx), ready, sent, fetched, selection, reloads: () => reloads, doc, timers, panes: () => byId['panes']!.children.filter((e) => e.className !== 'section-head'), byId: (id) => (byId[id] ??= new El()) };
}

const session = (id: string, role: string) => ({ id, role, agent: `fake-${role}`, harness: 'fake', model: '', profile: '', status: 'running', state: 'idle', line: '', waiting: '', ref: `ref-${id}`, attach: null, external: false, canType: true, typed: null, release: null });
const taskView = (id: string) => ({
  id, initiative: 'demo', word: 'running', queue: { place: null, stack: null, needs: null }, title: id, repo: '/r', repoKey: 'r', branch: `b-${id}`, base: 'main', template: 'pair', bridge: 3, derivedFrom: null,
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

test(':hold and :unhold act on the named task, or the one in view', () => {
  const p = withBoard();
  p.run("runCommand(':hold demo.1');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['hold', 'demo.1'] });
  p.run("runCommand(':e demo.1'); runCommand(':unhold');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['unhold', 'demo.1'] });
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
  for (const c of ['bogus', 'submit', 'ask', 'derive']) {
    p.run(`runCommand(':${c} x');`);
    assert.equal(p.run('S.msg'), `E492: Not a console command: ${c}`);
  }
  // :done marks an idea done; the agent's done signal is not a console command.
  p.run("runCommand(':done x');");
  assert.equal(p.run('S.msg'), 'E488: :done takes an idea, such as :done I3, or acts on the one picked in the ideas view');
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
  const waiting = (id: string, state: string, stage: string) => ({ ...taskView(id), state, word: state, who: state, stage, next: `nobody yet: the task is ${state}`, sessions: [] });
  const board = {
    ...BOARD,
    streams: [{ ...BOARD.streams[0]!, tasks: ['demo.1', 'demo.3', 'demo.4'] }],
    tasks: [taskView('demo.1'), waiting('demo.3', 'queued', 'queued after demo.1'), waiting('demo.4', 'planned', 'planned, not started')],
    attention: [],
  };
  p.run(`B = ${JSON.stringify(board)};`);
  const text = (e: El): string => e.textContent + e.children.map(text).join('');
  const rows = (p.run('streamPane(B.streams[0]).body().flat(Infinity)') as El[]).filter((e) => e && has(e, 'row'));
  const shown = rows.map((r) => ({ key: text(r.children[0]!), keyTone: r.children[0]!.className, value: text(r.children[1]!), tone: r.children[1]!.className }));
  assert.deepEqual(JSON.parse(JSON.stringify(shown.slice(-3))), [
    { key: '● 1', keyTone: 'k go', value: 'running', tone: 'v ' },
    { key: '○ 3', keyTone: 'k dim', value: 'queuedqueued after demo.1', tone: 'v dim' },
    { key: '○ 4', keyTone: 'k dim', value: 'plannedplanned, not started', tone: 'v dim' },
  ]);
});

/** demo.3 on demo.2 on demo.1, which is running; demo.4 alone and ready. */
const STACK_BOARD = {
  ...BOARD, attention: [],
  streams: [{ ...BOARD.streams[0]!, tasks: ['demo.3', 'demo.2', 'demo.1', 'demo.4'], groups: [['demo.3', 'demo.2', 'demo.1'], ['demo.4']], queue: '2 places; next to start: demo.4 four' }],
  tasks: [
    { ...taskView('demo.1'), word: 'running', next: 'fake-author is working', queue: { place: null, stack: 'bottom of 3, merges first; below demo.2', needs: null } },
    { ...taskView('demo.2'), state: 'queued', word: 'queued', stage: 'queued after demo.1', sessions: [], queue: { place: '1st in the queue, with its stack', stack: '2nd of 3 from the bottom; above demo.1, below demo.3', needs: null } },
    { ...taskView('demo.3'), state: 'queued', word: 'held', stage: 'queued after demo.2, held', sessions: [], queue: { place: '1st in the queue, with its stack', stack: 'top of 3; above demo.2', needs: 'demo.9, in another stack' } },
    { ...taskView('demo.4'), state: 'queued', word: 'ready', stage: 'queued, ready', sessions: [], queue: { place: '2nd in the queue; next to start', stack: null, needs: null } },
  ],
};

test('a workstream draws a stack as one list, top first, each row led by its state in words', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(STACK_BOARD)};`);
  p.run("runCommand(':streams'); render();");
  const pane = p.panes()[0]!;
  const [stack, ...others] = pane.querySelectorAll('.stack');
  assert.ok(stack && !others.length, 'one stack; a task alone is not one');
  assert.deepEqual([stack.attrs['role'], stack.attrs['aria-label']], ['list', 'Stack of 3, merges from the bottom up: demo.1, demo.2, demo.3']);
  const items = stack.children.filter((x) => x.attrs['role'] === 'listitem');
  assert.deepEqual(items.map((x) => x.children[0]!.text), ['○ 3', '○ 2', '● 1']);
  assert.deepEqual(items.map((x) => x.querySelector('.state')!.text), ['held', 'queued', 'running']);
  assert.match(items[0]!.text, /needs demo\.9, in another stack/);
  assert.match(stack.text, /merges from the bottom up$/);
  assert.match(pane.text, /2 places; next to start: demo\.4 four/);
  assert.match(pane.text, /○ 4ready/);
});

test("a stack's note is laid out as its tasks are, so it starts where their text starts", () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(STACK_BOARD)};`);
  p.run("runCommand(':streams'); render();");
  const stack = p.panes()[0]!.querySelector('.stack')!;
  const foot = stack.children.at(-1)!;
  const classes = (e: El): string[] => e.className.split(' ').filter(Boolean);
  assert.ok(classes(foot).includes('row'), 'a row, as each task is');
  assert.deepEqual(foot.children.map((c) => [classes(c)[0], c.text]), [['k', ''], ['v', 'merges from the bottom up']]);
  assert.deepEqual([foot.attrs['role'], foot.children[0]!.attrs['role']], [undefined, undefined], 'not a list item');

  const css = /<style>([\s\S]*?)<\/style>/.exec(pageSource())![1]!;
  assert.doesNotMatch(css, /\.stack-foot(?: \.k)? \{[^}]*font-size/, "the empty column keeps the tasks' font, which its ch width is measured in");
  assert.match(css, /\.stack-foot \.v \{[^}]*font-size: 11px;/);
  assert.match(css, /\.stack \.row:not\(\.last, \.stack-foot\)::before/, 'the line ends at the last task');
  assert.match(css, /\.stack \.row\.last \{ padding-bottom: 0; \}/, 'closer to the last task than to what follows the stack');
});

test('a state only color set apart has a word of its own', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...STACK_BOARD, tasks: STACK_BOARD.tasks.map((t) => (t.id === 'demo.1' ? { ...t, state: 'you' } : t)) })};`);
  p.run("runCommand(':streams'); render();");
  assert.match(p.panes()[0]!.text, /◆ 1needs you/);
});

test('inside a workstream each task says its place, its stack, and its other needs', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(STACK_BOARD)};`);
  p.run("runCommand(':e demo'); render();");
  const panes = p.panes().map((x) => x.text);
  assert.match(panes[0]!, /queue1st in the queue, with its stackstacktop of 3; above demo\.2needsdemo\.9, in another stack/);
  assert.doesNotMatch(panes[3]!, /stacktop|needs/);
});

test(':move moves the task named, or the one in view', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(STACK_BOARD)};`);
  p.run("runCommand(':e demo'); S.focus = 3; runCommand(':move first');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['move', 'demo.4', 'first'] });
  p.run("runCommand(':move behind demo.3');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['move', 'demo.4', 'behind', 'demo.3'] });
  p.run("runCommand(':move demo.2 before demo.4');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['move', 'demo.2', 'before', 'demo.4'] });
  const n = p.sent.length;
  for (const bad of [':move', ':move demo.2', ':move sideways', ':move behind', ':move demo.2 first demo.4']) p.run(`runCommand('${bad}');`);
  assert.equal(p.sent.length, n);
  assert.deepEqual(JSON.parse(JSON.stringify(p.run("names('move', ['move', 'demo.2', ''])"))), ['first', 'last', 'before', 'behind']);
});

test(':initiative edits the name and the goal of the workstream in view', async () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(STACK_BOARD)};`);
  p.run("runCommand(':streams'); runCommand(':initiative');");
  const all = p.byId('dialog').all();
  const field = (label: string) => all.find((x) => x.attrs['aria-label'] === label)!;
  field('Name of demo').value = 'Standing queue';
  field('Goal of demo').value = '';
  all.find((x) => x.tagName.toLowerCase() === 'button' && x.text === 'Save')!.fire('click');
  await new Promise((ok) => setImmediate(ok));
  assert.deepEqual(p.sent.at(-1), { cmd: 'initiative', args: ['edit', 'demo', '--name=Standing queue', '--goal='] });
});

// ---------------------------------------------------------------- questions: the rendered body, the dialog, the conversation

const ALLOWED = new Set(['#text', 'DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'CODE', 'PRE', 'STRONG', 'EM', 'A', 'SPAN', 'BR', 'HR', 'BLOCKQUOTE', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD']);

function render(p: Page, md: string): El {
  p.run(`globalThis.__md = ${JSON.stringify(md)};`);
  return p.run('MD.render(globalThis.__md)') as El;
}

test('the Markdown renderer draws headings, lists, code, tables, and links that open in a new tab', () => {
  const p = loadPage();
  const el = render(p, [
    '## Summary', '', 'Adds **bold**, *em*, `code`, and [docs](https://example.com/a_b).', 'Second line.', '',
    '- one', '- two', '  - nested', '- [x] done', '', '1. first', '2. second', '',
    '```ts', 'const x = "<b>";', '```', '', '| a | b |', '|---|:-:|', '| 1 | 2 \\| 3 |', '', '> quoted', '', '---', 'see https://example.org/x.',
  ].join('\n'));
  const tags = el.all().map((e) => e.tagName);
  for (const t of ['H2', 'STRONG', 'EM', 'CODE', 'A', 'BR', 'UL', 'OL', 'LI', 'PRE', 'TABLE', 'TH', 'TD', 'BLOCKQUOTE', 'HR']) assert.ok(tags.includes(t), `renders ${t}`);
  const links = el.all().filter((e) => e.tagName === 'A');
  assert.deepEqual(links.map((a) => a.attrs['href']), ['https://example.com/a_b', 'https://example.org/x']);
  for (const a of links) {
    assert.equal(a.attrs['target'], '_blank');
    assert.equal(a.attrs['rel'], 'noopener noreferrer');
  }
  assert.equal(el.all().find((e) => e.tagName === 'PRE')!.text, 'const x = "<b>";');
  assert.deepEqual(el.all().filter((e) => e.tagName === 'TD').map((e) => e.text), ['1', '2 | 3']);
  assert.equal(el.all().filter((e) => e.tagName === 'UL').length, 2, 'the nested list is its own list');
  assert.match(el.text, /☑ done/);
});

test('hostile Markdown stays text: no markup, no script links, no event handlers, and no input takes long', () => {
  const p = loadPage();
  const hostile = [
    '<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<a href="javascript:alert(1)">x</a>',
    '[click](javascript:alert(1))', '[click](JaVaScRiPt:alert(1))', '[data](data:text/html;base64,PHNjcmlwdD4=)', '[vb](vbscript:msgbox)',
    '![img](javascript:alert(1))', '<javascript:alert(1)>', '[q](https://a.example/"onmouseover="alert(1))', '[sp](https://a.example/ onclick=alert(1))',
    '<https://ok.example/"><script>>', '`<iframe src=x>`', '# <h1 onclick=x>', '| <b>x</b> | y |', '|---|---|', '| <i>1</i> | 2 |',
    '&lt;script&gt; &amp;', '**<u>bold</u>**', '\\<script\\>',
  ].join('\n\n');
  const el = render(p, hostile);
  for (const e of el.all()) {
    assert.ok(ALLOWED.has(e.tagName), `no ${e.tagName} element`);
    for (const k of Object.keys(e.attrs)) assert.ok(!/^on/i.test(k), `no ${k} attribute`);
    if (e.tagName === 'A') assert.match(e.attrs['href']!, /^(https?:\/\/|mailto:)[^\s"<>']+$/, 'a link goes only to http(s) or mailto');
  }
  // What looked like markup is there to read, as text.
  for (const t of ['<script>alert(1)</script>', '<img src=x onerror=alert(1)>', '<iframe src=x>', '&lt;script&gt; &amp;', '<u>bold</u>', '<b>x</b>']) assert.ok(el.text.includes(t), `shows ${t}`);
  // A link whose target is not allowed shows its label and its target, unlinked.
  assert.ok(el.text.includes('click (javascript:alert(1))'));
  assert.ok(el.text.includes('image: img (javascript:alert(1))'));
  // The page never parses document text as HTML.
  assert.doesNotMatch(readFileSync(PAGE_PATH, 'utf8'), /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

  // Inputs built to make a naive parser rescan the rest of the text: each draws in well under a second.
  const big = 64 * 1024;
  for (const [name, text] of [
    ['open brackets', '['.repeat(big)], ['links never closed', '[a]('.repeat(big / 4)], ['autolinks never closed', '<'.repeat(big)],
    ['emphasis never closed', '**a '.repeat(big / 4)], ['backticks', '`a'.repeat(big / 2)], ['underscores', '_a'.repeat(big / 2)],
    ['nested lists', Array.from({ length: 2000 }, (_, i) => `${' '.repeat(i % 40)}- x`).join('\n')], ['quotes', '> '.repeat(big / 2)],
    ['urls', 'http://'.repeat(big / 7)], ['table', `| a |\n|---|\n${'| x |\n'.repeat(big / 6)}`],
  ] as const) {
    const start = performance.now();
    render(p, text);
    assert.ok(performance.now() - start < 1000, `${name}: ${Math.round(performance.now() - start)}ms`);
  }
});

const DOC = '## What\n\nAdds the answer dialog.\n\n## Why\n\nThe body was a path.\n';
const prItem = (id: number, kind: 'pr-body' | 'plain') => ({
  ...item('decision', `decision:Q${id}`, 'demo.1', `answer Q${id} `), text: `Q${id} from fake-author: ...`,
  question: { id, kind, text: kind === 'pr-body' ? 'PR body ready for b-demo.1: the answer dialog' : 'Per request or per operation?', asker: 'demo.1.author', doc: kind === 'pr-body' ? { path: `/home/cb/documents/Q${id}/v1-agent.md`, source: '/w/pr.md', text: DOC } : null },
});
const QBOARD = { ...BOARD, attention: [BOARD.attention[0], prItem(7, 'pr-body'), prItem(8, 'plain')] };

function withQuestions(o: Parameters<typeof loadPage>[0] = {}): Page {
  const p = loadPage(o);
  p.run(`B = ${JSON.stringify(QBOARD)}; runCommand(':attention'); S.focus = 1; render();`);
  return p;
}
const dialog = (p: Page) => p.byId('dialog');
const button = (p: Page, label: string) => dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.text === label);
const areas = (p: Page) => dialog(p).all().filter((e) => e.tagName === 'TEXTAREA');
function type(area: El, text: string): void {
  area.value = text;
  area.fire('input');
}
const keydown = (p: Page, key: string, target: El | null = null) => {
  for (const fn of p.doc.listeners['keydown'] ?? []) fn({ key, target, preventDefault() {} });
};
const settle = () => new Promise((r) => setTimeout(r, 0));

const messageItem = {
  ...item('message', 'message:X3', 'demo.1', 'message deliver X3'), text: 'X3 from fake-author (author on demo.1) to demo.2.author (codex-author, author on demo.2): ...',
  message: { id: 3, from: 'fake-author (author on demo.1)', to: 'demo.2.author', toAgent: 'codex-author', toState: 'working', text: 'Rebase feat/two onto **feat/demo**.', senderClosed: false },
};

test("a message's pane shows who sent it, where it goes, and its text rendered; a opens the dialog, which delivers it, edited, or declines it with a reason", async () => {
  const p = loadPage({ reply: { ok: true, output: 'X3 waits for demo.2.author' } });
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [messageItem] })}; runCommand(':attention'); S.focus = 0; render();`);
  const pane = p.panes()[0]!;
  assert.match(pane.text, /\[message\] demo\.1/);
  assert.match(pane.text, /fromfake-author \(author on demo\.1\)/);
  assert.match(pane.text, /todemo\.2\.author \(codex-author\), working/);
  assert.equal(pane.all().find((e) => e.className === 'md')!.all().filter((e) => e.tagName === 'STRONG').map((e) => e.text).join(), 'feat/demo');
  assert.match(pane.text, /a → deliver it, edited if you like, or decline it/);

  // Unchanged, Deliver sends the sender's text.
  p.run("key('a');");
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /X3 · relay fake-author's message to demo\.2\.author/);
  button(p, 'Deliver')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'message', args: ['deliver', 'X3'] });
  assert.equal(dialog(p).hidden, true);

  // Edited, it sends your text.
  p.run("key('a');");
  type(areas(p)[0]!, 'Rebase feat/two onto the new feat/demo.');
  button(p, 'Deliver')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'message', args: ['deliver', 'X3', '--text=Rebase feat/two onto the new feat/demo.'] });

  // Declined, with your reason.
  p.run("key('a');");
  const reason = dialog(p).all().find((e) => e.tagName === 'INPUT')!;
  reason.value = 'Not needed yet';
  button(p, 'Decline')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'message', args: ['decline', 'X3', 'Not needed yet'] });
});

test("a PR-body question's pane shows its summary, its task, the path as a detail, and the body rendered", () => {
  const p = withQuestions();
  const pane = p.panes()[1]!;
  assert.equal(pane.dataset['key'], 'att:decision:Q7');
  assert.match(pane.text, /\[PR body\] demo\.1/);
  assert.match(pane.text, /PR body ready for b-demo\.1: the answer dialog/);
  // The task's row: its ID (this board names no task), then its title.
  assert.match(pane.text, /taskdemo\.1demo\.1/);
  const detail = pane.all().find((e) => e.className === 'detail')!;
  assert.match(detail.text, /\/home\/cb\/documents\/Q7\/v1-agent\.md · copied from \/w\/pr\.md/);
  const md = pane.all().find((e) => e.className === 'md')!;
  assert.deepEqual(md.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['What', 'Why']);
});

test('two questions with the same body each show it', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: [prItem(7, 'pr-body'), prItem(9, 'pr-body')] })}; runCommand(':attention'); render();`);
  assert.deepEqual(p.panes().map((pane) => pane.all().filter((e) => e.className === 'md').length), [1, 1]);
  assert.deepEqual(p.panes().map((pane) => pane.all().filter((e) => e.tagName === 'H2').length), [2, 2]);
});

test('a opens the dialog; Approve answers "open it", and with your edits sends your body', async () => {
  const p = withQuestions();
  p.run("key('a');");
  assert.equal(dialog(p).hidden, false);
  const [body, comment] = areas(p);
  assert.equal(body!.value, DOC, 'the editor holds the stored copy');
  assert.equal(comment!.value, '');
  assert.equal(body!.dataset['edit'], '', "the page's keys leave the text box alone");

  // Approve, unchanged.
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve'] });
  assert.equal(dialog(p).hidden, true);

  // Approve, edited: the body goes with it; the edits view shows the edit.
  p.run('convos.length = 0; S.focus = 1;');
  p.run("key('a');");
  const [body2] = areas(p);
  const edited = DOC.replace('The body was a path.', 'The body was only a path.');
  type(body2!, edited);
  keydown(p, 'Escape', body2!); // leaves the text box, not the dialog
  assert.equal(dialog(p).hidden, false);
  keydown(p, 'e', dialog(p).children[0]!);
  const diff = dialog(p).all().find((e) => e.className === 'diff')!;
  assert.equal(diff.hidden, false);
  assert.deepEqual(diff.all().filter((e) => e.className === 'del' || e.className === 'add').map((e) => e.text), ['− The body was a path.', '+ The body was only a path.']);
  assert.ok(dialog(p).text.includes('your edits: 1 line removed, 1 added'));
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', `--body=${edited}`] });
});

/** Q7's item, with where its PR stands and what the approval may do with it. */
const withPr = (pr: { line: string; choice: { ready: boolean; opens: boolean } | null }): Page => {
  const p = loadPage();
  const i = prItem(7, 'pr-body');
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: [{ ...i, question: { ...i.question, pr } }] })}; runCommand(':attention'); render(); key('a');`);
  return p;
};
const radios = (p: Page) => dialog(p).all().filter((e) => e.tagName === 'INPUT' && e.attrs['type'] === 'radio') as (El & { checked?: boolean })[];

test('the approval dialog says where the PR stands and offers ready or draft, the default picked; the choice goes with Approve, and with the command it gives', async () => {
  const line = 'PR #7 is open as a draft with placeholder text (checks failing).';
  const p = withPr({ line, choice: { ready: true, opens: false } });
  assert.ok(dialog(p).text.includes(line));
  assert.deepEqual(radios(p).map((r) => [r.parent!.text.trim(), !!r.checked]), [['Mark it ready for review', true], ['Keep it a draft', false]]);
  p.run("runAction = (cmd, args) => capture(cmd, args).then(() => ({ ok: false, output: 'the database is locked' }));");
  const [ready, draft] = radios(p);
  ready!.checked = false; // as a browser does within one named group
  draft!.checked = true;
  draft!.fire('change');
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', '--draft'] });
  assert.match(String(p.run('retryText(DLG)')), /callboard answer Q7 --approve --draft\.$/);
  assert.equal(ready!.disabled, false);

  const kept = withPr({ line: 'PR #7 is open as a draft.', choice: { ready: false, opens: false } });
  assert.deepEqual(radios(kept).map((r) => !!r.checked), [false, true]);
  button(kept, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(kept.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', '--draft'] });

  const none = withPr({ line: 'No PR is open yet.', choice: { ready: true, opens: true } });
  assert.deepEqual(radios(none).map((r) => r.parent!.text.trim()), ['Open it ready for review', 'Open it as a draft']);
  button(none, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(none.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', '--ready'] });

  // Ready already: nothing to choose, and no flag.
  const done = withPr({ line: 'PR #7 is open for review (checks passing).', choice: null });
  assert.equal(radios(done).length, 0);
  button(done, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(done.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve'] });
});

test('a question that asks again after an approval that did not go: the form starts from the text, the comment, and the choice you gave, and Approve names the commit it shows (I508)', async () => {
  const p = loadPage();
  const i = prItem(7, 'pr-body');
  const mine = DOC.replace('The body was a path.', 'The body was only a path.');
  const commit = 'a'.repeat(40);
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: [{ ...i, question: { ...i.question, pr: { line: 'No PR is open yet.', choice: { ready: true, opens: true } }, commit, again: { body: mine, comment: 'Thanks', ready: false } } }] })}; runCommand(':attention'); render(); key('a');`);
  assert.deepEqual(areas(p).slice(0, 2).map((x) => x.value), [mine, 'Thanks']);
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', '--comment=Thanks', `--body=${mine}`, '--draft', `--commit=${commit}`] });
});

test('Send comment answers with the comment, and with your edited body when you changed it', async () => {
  const p = withQuestions();
  p.run("key('a');");
  const [body, comment] = areas(p);
  assert.equal(button(p, 'Send comment')!.disabled, true, 'nothing to send yet');
  type(comment!, 'Say why in one sentence.');
  assert.equal(button(p, 'Send comment')!.disabled, false);
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--comment=Say why in one sentence.'] });

  p.run('convos.length = 0; S.focus = 1;');
  p.run("key('a');");
  const [body2, comment2] = areas(p);
  type(body2!, `${DOC}\nMore.\n`);
  type(comment2!, 'Also shorten it.');
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--comment=Also shorten it.', `--body=${DOC}\nMore.\n`] });
  void body;
});

test('a plain question gets the comment box only', async () => {
  const p = withQuestions();
  p.run("S.focus = 2; key('a');");
  assert.equal(areas(p).length, 1);
  assert.equal(button(p, 'Approve'), undefined);
  type(areas(p)[0]!, 'per request');
  button(p, 'Send answer')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q8', '--comment=per request'] });
});

for (const storage of ['localStorage', 'blocked storage'] as const) {
  test(`Esc and Cancel close the dialog and keep both drafts (${storage})`, async () => {
    const store = memoryStore();
    const p = withQuestions({ storage: storage === 'localStorage' ? store : 'throws' });
    p.run("key('a');");
    let [body, comment] = areas(p);
    type(body!, 'my body');
    type(comment!, 'my comment');
    // Esc in a text box leaves the box; Esc again closes the dialog.
    keydown(p, 'Escape', comment!);
    assert.equal(dialog(p).hidden, false);
    keydown(p, 'Escape', dialog(p).children[0]!);
    assert.equal(dialog(p).hidden, true);
    assert.equal(p.sent.length, 0, 'closing sends nothing');
    if (storage === 'localStorage') assert.deepEqual(JSON.parse(store.data.get('callboard.answer.Q7')!), { body: 'my body', comment: 'my comment' });

    p.run("key('a');");
    [body, comment] = areas(p);
    assert.equal(body!.value, 'my body');
    assert.equal(comment!.value, 'my comment');
    type(comment!, 'my comment, revised');
    button(p, 'Cancel')!.fire('click');
    assert.equal(dialog(p).hidden, true);
    p.run("key('a');");
    assert.equal(areas(p)[1]!.value, 'my comment, revised');

    // A sent answer leaves no draft behind.
    button(p, 'Send comment')!.fire('click');
    await settle();
    if (storage === 'localStorage') assert.equal(store.data.has('callboard.answer.Q7'), false);
    p.run('convos.length = 0; S.focus = 1;');
    p.run("key('a');");
    assert.equal(areas(p)[0]!.value, DOC);
  });
}

test('a failed answer keeps the dialog open with the error', async () => {
  const p = withQuestions({ reply: { ok: false, output: 'Q7 was already answered at 10:00 through Callboard' } });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /Q7 was already answered/);
});

// The code change GET /api/diff returns for Q7: one source file, a lockfile, and a file the cut left out.
const CHANGE = {
  ok: true, question: 7, task: 'demo.1', repo: '/r', recorded: true, round: 3, missing: null,
  commit: 'c0ffee1234567890', base: 'main', baseRefs: ['main'], mergeBase: 'ba5e001234567890', cut: true, command: 'git -C /r diff ba5e00123456 c0ffee123456',
  files: [
    { path: 'src/a.ts', from: null, status: 'modified', added: 1, removed: 1, binary: false, generated: false, cut: false,
      header: ['diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts'], lines: ['@@ -1 +1 @@', '-old line', '+new line', ' same'] },
    { path: 'package-lock.json', from: null, status: 'modified', added: 2, removed: 0, binary: false, generated: true, cut: false,
      header: ['diff --git a/package-lock.json b/package-lock.json'], lines: ['@@ -1 +1,3 @@', '+{', '+}'] },
    { path: 'big.txt', from: null, status: 'added', added: 9000, removed: 0, binary: false, generated: false, cut: true, header: [], lines: null },
  ],
};
const answering = (change: unknown) => (url: string) => Promise.resolve({ json: () => Promise.resolve(url.startsWith('/api/diff') ? change : { ok: false }) });
const views = (p: Page, label?: string) => {
  const ed = dialog(p).all().find((e) => e.className === 'editor' && (!label || e.children[0]!.children[0]!.text === label))!;
  const pressed = ed.all().filter((e) => e.tagName === 'BUTTON' && e.attrs['aria-pressed'] === 'true').map((e) => e.text);
  const shown = ed.children.slice(1).filter((e) => !e.hidden).map((e) => e.tagName === 'TEXTAREA' ? 'edit' : e.className);
  return { pressed, shown };
};

test('in the approval dialog p, d, and e each show one view, i goes back, and the text, cursor, and draft stay', async () => {
  const store = memoryStore();
  const p = withQuestions({ storage: store, fetch: answering(CHANGE) });
  p.run("key('a');");
  const [body] = areas(p);
  const at: number[][] = [];
  Object.assign(body!, { setSelectionRange: (a: number, b: number) => at.push([a, b]) });
  // The body opens rendered, with the focus on it, so the dialog's keys work at once; i edits it.
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.equal(El.focused, dialog(p).all().find((e) => e.className === 'preview'));
  keydown(p, 'i', El.focused);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(El.focused, body);
  // No edits yet: e shows nothing, and its button is hidden.
  keydown(p, 'e', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(button(p, 'edits')!.hidden, true);

  const edited = `${DOC}\n## Testing\n\nUnsaved line.\n`;
  type(body!, edited);
  Object.assign(body!, { selectionStart: 12, selectionEnd: 15 });
  keydown(p, 'Escape', body!);
  assert.equal(button(p, 'edits')!.hidden, false);

  // p: the body as edited, rendered; p again: the editor.
  keydown(p, 'p', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  const preview = dialog(p).all().find((e) => e.className === 'preview')!;
  assert.deepEqual(preview.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['What', 'Why', 'Testing'], 'the unsaved edit is rendered');
  keydown(p, 'p', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.deepEqual(at, [[12, 15]], 'the cursor is put back');

  // d: the code change, read once from the console.
  keydown(p, 'd', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['diff'], shown: ['codediff'] });
  assert.deepEqual(p.fetched.filter((u) => u.startsWith('/api/diff')), ['/api/diff?question=7']);
  // e from the diff: your edits, not the diff.
  keydown(p, 'e', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edits'], shown: ['diff'] });
  keydown(p, 'd', dialog(p).children[0]!);
  keydown(p, 'i', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(p.fetched.filter((u) => u.startsWith('/api/diff')).length, 1, 'the change is read once per dialog');

  // Nothing was lost on the way: the text and the kept draft.
  assert.equal(body!.value, edited);
  assert.equal(JSON.parse(store.data.get('callboard.answer.Q7')!).body, edited);
  // Undoing your edits while they show goes back to the editor.
  keydown(p, 'e', dialog(p).children[0]!);
  button(p, 'undo my edits')!.fire('click');
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  // Undone from the preview: the preview shows the body you would approve.
  type(body!, edited);
  keydown(p, 'p', dialog(p).children[0]!);
  button(p, 'undo my edits')!.fire('click');
  assert.equal(body!.value, DOC);
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(preview.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['What', 'Why'], 'the preview follows the undo');
  assert.match(dialog(p).text, /The body opens rendered, as GitHub shows it\. In the dialog: i edits it, p shows it rendered again[\s\S]*d shows the code change it describes[\s\S]*e shows your edits/);
});

/** The editor's note that its text is a draft kept from before, or null when it shows none. */
const keptNote = (p: Page) => dialog(p).all().find((e) => e.tagName === 'SPAN' && e.text === 'unsaved edits, kept from when you last had this open' && !e.hidden) ?? null;
const rendered = (p: Page, tag: string) => dialog(p).all().find((e) => e.className === 'preview')!.all().filter((e) => e.tagName === tag).map((e) => e.text);

test('a body you edited and left unsent opens rendered again, edits included, with a note that they are unsaved', () => {
  const p = withQuestions({ storage: memoryStore() });
  p.run("key('a');");
  assert.equal(keptNote(p), null, 'the stored body: nothing unsaved');
  keydown(p, 'i', El.focused);
  type(areas(p)[0]!, `${DOC}\n## Testing\n\nUnsaved line.\n`);
  button(p, 'Cancel')!.fire('click');
  p.run("key('a');");
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(rendered(p, 'H2'), ['What', 'Why', 'Testing'], 'your edits are rendered');
  assert.ok(keptNote(p), 'the note says they are unsaved');
  // Undone, nothing is unsaved any more.
  button(p, 'undo my edits')!.fire('click');
  assert.equal(keptNote(p), null);
  assert.deepEqual(rendered(p, 'H2'), ['What', 'Why']);
});

test("the diff view names the commit and its base, lists the files with counts, and collapses lockfiles; a missing commit is said instead", async () => {
  const p = withQuestions({ fetch: answering(CHANGE) });
  p.run("key('a');");
  keydown(p, 'd', dialog(p).children[0]!);
  await settle();
  await settle();
  const view = dialog(p).all().find((e) => e.className === 'codediff')!;
  assert.match(view.text, /demo\.1 at commit c0ffee1234 \(review converged at round 3\), against main from their merge base ba5e001234/);
  assert.match(view.text, /3 files changed, \+9003 −1/);
  assert.match(view.text, /too large to show in full[\s\S]*run: git -C \/r diff ba5e00123456 c0ffee123456/);
  const files = view.all().filter((e) => e.tagName === 'DETAILS');
  assert.deepEqual(files.map((f) => f.attrs['open'] !== undefined), [true, false, true], 'the lockfile starts collapsed');
  const a = files[0]!;
  assert.deepEqual(a.all().find((e) => e.className === 'diff')!.all().filter((e) => e.className === 'add' || e.className === 'del').map((e) => `${e.className} ${e.text}`), ['del -old line', 'add +new line']);
  assert.ok(a.all().some((e) => e.className === 'hdr' && e.text === 'diff --git a/src/a.ts b/src/a.ts'), 'the file header');
  assert.match(files[2]!.text, /Not shown: the change was cut off before this file\. To read all of it, run: git -C \/r diff ba5e00123456 c0ffee123456 -- big\.txt/);

  const gone = withQuestions({ fetch: answering({ ok: true, question: 7, task: 'demo.1', recorded: true, round: 3, commit: 'c0ffee1234567890', missing: 'Commit c0ffee123456 is not in /r, so its change cannot be shown. Its branch may have been deleted.' }) });
  gone.run("key('a');");
  keydown(gone, 'd', dialog(gone).children[0]!);
  await settle();
  await settle();
  const said = dialog(gone).all().find((e) => e.className === 'codediff')!;
  assert.match(said.text, /^Commit c0ffee123456 is not in \/r, so its change cannot be shown/);
  assert.equal(said.all().filter((e) => e.tagName === 'DETAILS').length, 0);
});

test("a queued task's brief dialog opens the brief rendered, edits with i, and shows your edits with e, as the approval dialog does", () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...BOARD, tasks: [{ ...BOARD.tasks[0], brief: '# Brief\n\nWrite it.\n' }, BOARD.tasks[1]] })}; openBrief('demo.1');`);
  const [area, ask] = areas(p);
  assert.equal(ask!.attrs['data-ask'], 'brief:demo.1');
  assert.equal(ask!.attrs['rows'], '5', 'the ask box beside the brief is five lines tall too');
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(rendered(p, 'H1'), ['Brief']);
  assert.match(dialog(p).text, /The brief opens rendered\. In the dialog: i edits it, p shows it rendered again/);
  keydown(p, 'i', El.focused);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  type(area!, '# Brief\n\nWrite it well.\n');
  keydown(p, 'Escape', area!);
  keydown(p, 'e', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edits'], shown: ['diff'] });
  keydown(p, 'i', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(area!.value, '# Brief\n\nWrite it well.\n');
  // p from the text box's dialog: rendered as edited.
  keydown(p, 'p', dialog(p).children[0]!);
  assert.deepEqual(rendered(p, 'P'), ['Write it well.']);

  // Closed unsaved, it opens again rendered, with your edits and the note; saved, the note goes.
  button(p, 'Cancel')!.fire('click');
  p.run("openBrief('demo.1');");
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(rendered(p, 'P'), ['Write it well.']);
  assert.ok(keptNote(p));
  button(p, 'undo my edits')!.fire('click');
  assert.equal(keptNote(p), null);

  // Emptied and closed unsaved: it opens rendered too, saying it is empty, with the note; i, where the focus is, edits it.
  keydown(p, 'i', El.focused);
  type(areas(p)[0]!, '  \n');
  button(p, 'Cancel')!.fire('click');
  p.run("openBrief('demo.1');");
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.equal(dialog(p).all().find((e) => e.className === 'preview')!.text, 'Empty: i or the edit button writes it.');
  assert.ok(keptNote(p));
  keydown(p, 'i', El.focused);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(areas(p)[0]!.value, '  \n');
});

test("after you answer, the pane becomes the asker's session; held, it stays until you leave attention or the task moves on", async () => {
  const p = withQuestions();
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  // At once, before the board updates: the pane is the author's session, with its box to type into.
  let pane = p.panes()[1]!;
  assert.equal(pane.dataset['key'], 'convo:Q7');
  assert.match(pane.text, /You approved the body \(Q7\)/);
  assert.ok(pane.all().some((e) => e.dataset['say'] === 'demo.1.author'), 'the input box');
  assert.match(pane.text, /release button that appears here, or :release/);
  assert.equal(p.run('focusedSession()'), 'demo.1.author');
  assert.equal(p.run('focusedTask()'), 'demo.1');

  // The board without the question, the session typed into: the session keeps the
  // question's place, and says how to hand it back here.
  const answered = { ...QBOARD, attention: [QBOARD.attention[0], QBOARD.attention[2]] };
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'review converged at round 2', sessions: [{ ...BOARD.tasks[0]!.sessions[0], typed: { at: '2026-11-29T10:00:00Z', event: 'UserPromptSubmit' } }, BOARD.tasks[0]!.sessions[1]] }, BOARD.tasks[1]] })});`);
  pane = p.panes()[1]!;
  assert.equal(pane.dataset['key'], 'convo:Q7');
  assert.equal(p.panes()[2]!.dataset['key'], 'att:decision:Q8');
  assert.ok(pane.all().some((e) => e.tagName === 'BUTTON' && e.text === 'release'));
  assert.match(pane.text, /You typed into this session at/);
  // A delegate's typing is said to be the delegate's.
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'review converged at round 2', sessions: [{ ...BOARD.tasks[0]!.sessions[0], typed: { at: '2026-11-29T10:00:00Z', event: 'UserPromptSubmit' }, typedBy: 'claude-lead' }, BOARD.tasks[0]!.sessions[1]] }, BOARD.tasks[1]] })});`);
  assert.match(p.panes()[1]!.text, /claude-lead typed into this session at .*until claude-lead releases it, or you do/);

  // The task moves to another stage: the pane goes, held or not.
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'agent review: 3 round(s), 2 by the reviewer', sessions: [{ ...BOARD.tasks[0]!.sessions[0], typed: { at: '2026-11-29T10:00:00Z', event: 'UserPromptSubmit' } }, BOARD.tasks[0]!.sessions[1]] }, BOARD.tasks[1]] })});`);
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['att:converged:demo.2:3', 'att:decision:Q8']);

  // Zoomed to that pane alone, its screen is still read.
  const p3 = withQuestions({ visible: true });
  p3.run("key('a');");
  button(p3, 'Approve')!.fire('click');
  await settle();
  p3.fetched.length = 0;
  p3.run("key('o'); pollScreens();");
  assert.deepEqual(p3.fetched, ['/api/screen?participant=demo.1.author']);

  // Leaving the attention view ends it too.
  const p2 = withQuestions();
  p2.run("key('a');");
  button(p2, 'Approve')!.fire('click');
  await settle();
  p2.run("key('Tab'); runCommand(':attention'); render();");
  assert.ok(!p2.panes().some((e) => e.dataset['key'] === 'convo:Q7'));
});

// ---------------------------------------------------------------- layout, folds, and the connection

/** The page's pane area as a 1440×900 laptop gives it (src/core/layout.ts's tests): 181 characters by 40 lines. */
const LAPTOP = "viewport = () => ({ width: 181, height: 40 });";
const grid = (p: Page) => {
  const root = p.byId('panes');
  return {
    columns: root.style['gridTemplateColumns'], rows: root.style['gridTemplateRows'], width: root.style['width'],
    cells: p.panes().map((e) => `${e.style['gridColumn']} @${e.style['gridRow']}`),
    status: String(p.run('L && L.label')),
  };
};
const manyItems = (n: number) => Array.from({ length: n }, (_, i) => item('converged', `converged:demo.${i + 10}:1`, `demo.${i + 10}`, `ack demo.${i + 10}`));

test(':layout and = change the grid, and this browser remembers the choice', () => {
  const store = memoryStore();
  const p = loadPage({ storage: store });
  p.run(`${LAPTOP} B = ${JSON.stringify({ ...BOARD, attention: manyItems(6) })}; runCommand(':attention'); render();`);
  // Six items on a laptop: a 3×2 grid, not six slivers.
  let g = grid(p);
  assert.equal(g.status, 'grid 3×2');
  assert.equal(g.columns, 'repeat(3, minmax(0, 1fr))');
  assert.equal(g.rows, 'repeat(2, minmax(0, 1fr))');
  assert.deepEqual(g.cells, ['1 / span 1 @1', '2 / span 1 @1', '3 / span 1 @1', '1 / span 1 @2', '2 / span 1 @2', '3 / span 1 @2']);
  assert.ok(p.byId('status').text.includes('grid 3×2'), 'the status line names the layout');

  // j and k move between rows, under the focused pane.
  p.run("S.focus = 1; key('j');");
  assert.equal(p.run('S.focus'), 4);
  p.run("key('j');");
  assert.equal(p.run('S.focus'), 4, 'no row below');
  assert.match(String(p.run('S.msg')), /last row/);
  p.run("key('k');");
  assert.equal(p.run('S.focus'), 1);

  p.run("runCommand(':layout columns'); render();");
  g = grid(p);
  assert.equal(g.status, 'columns 6, scrolls sideways');
  assert.match(g.columns!, /^repeat\(6, minmax\([\d.]+px, 1fr\)\)$/, 'columns no narrower than the minimum, scrolling sideways');
  assert.ok(p.byId('status').text.includes(':layout columns'));
  assert.deepEqual(JSON.parse(store.data.get('callboard.view')!), { rule: 'columns', equal: false, open: [], openRepos: [] });

  p.run("runCommand(':layout rows'); render();");
  assert.equal(grid(p).status, 'rows 6, scrolls down');
  assert.match(grid(p).rows!, /^repeat\(6, [\d.]+px\)$/, 'rows at the minimum height');
  p.run("runCommand(':layout sideways');");
  assert.match(String(p.run('S.msg')), /^E475/);
  p.run("runCommand(':layout auto'); render();");
  assert.equal(grid(p).status, 'grid 3×2');

  // Zoomed into a task, the session mirrors take their terminal's width: on a laptop, a row each.
  p.run("runCommand(':e demo.1'); render();");
  g = grid(p);
  assert.equal(g.status, 'rows 3, scrolls down');
  // = gives every pane the same size: three columns again.
  p.run("key('='); render();");
  g = grid(p);
  assert.equal(g.status, 'columns 3');
  assert.ok(p.byId('status').text.includes('equal sizes'));
  assert.equal(JSON.parse(store.data.get('callboard.view')!).equal, true);
  // Terminals 80 columns wide fit side by side without =, and the thread takes the row below.
  p.run("key('='); screenCols['demo.1.author'] = 80; screenCols['demo.1.reviewer'] = 80; render();");
  assert.equal(grid(p).status, 'grid 2×2');
  assert.deepEqual(grid(p).cells, ['1 / span 1 @1', '2 / span 1 @1', '1 / span 2 @2']);

  // One pane alone is capped at 120 characters and centred, unless you chose columns.
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: manyItems(1) })}; runCommand(':attention'); render();`);
  assert.equal(grid(p).status, 'one pane');
  assert.match(grid(p).width!, /^[\d.]+px$/);
  p.run("runCommand(':layout columns'); render();");
  assert.equal(grid(p).width, '', 'columns fill the space');

  // Another page in this browser starts with the same choice; with storage blocked, the page works without it.
  const again = loadPage({ storage: store });
  assert.equal(again.run('P.rule'), 'columns');
  const blocked = loadPage({ storage: 'throws' });
  blocked.run(`${LAPTOP} B = ${JSON.stringify(BOARD)}; runCommand(':layout grid'); key('=');`);
  assert.equal(blocked.run('P.rule'), 'grid');
});

test('thirteen items on a laptop scroll, no column narrower than 60 characters, the last across the width', () => {
  const p = loadPage();
  p.run(`${LAPTOP} B = ${JSON.stringify({ ...BOARD, attention: manyItems(13) })}; runCommand(':attention'); render();`);
  const g = grid(p);
  assert.equal(g.status, 'grid 3×5, scrolls down');
  assert.equal(g.cells.at(-1), '1 / span 3 @5');
  assert.match(g.rows!, /^repeat\(5, 339\.3px\)$/, 'attention\'s shortest pane: 18 lines of 18.85px each');
  assert.equal(p.byId('panes').className, 'panes spaced', 'attention spaces its panes out');
  // The other views keep their density: panes 16 lines at the shortest, a line between them.
  p.run(`B = ${JSON.stringify({ ...BOARD, streams: Array.from({ length: 13 }, (_, i) => ({ ...BOARD.streams[0], id: `s${i}`, name: `S${i}` })) })}; runCommand(':streams'); render();`);
  assert.equal(p.byId('panes').className, 'panes');
  assert.match(grid(p).rows!, /^repeat\(5, 301\.6px\)$/);
});

/** An attention item under its section, as the board gives it. */
const inSection = (section: string, kind: string, key: string, taskId: string) => ({ ...item(kind, key, taskId, null), section });
const heads = (p: Page) => p.byId('panes').children.filter((e) => e.className === 'section-head');

test('attention lists its items under a heading for each section, with its count; an empty section is not shown; } and { go between sections', () => {
  const p = loadPage();
  // In attention's own order, which puts a stopped session before what converged.
  const attention = [
    inSection('wrong', 'stopped', 'stopped:demo.1.author:3', 'demo.1'),
    inSection('pr-body', 'decision', 'decision:Q1', 'demo.1'),
    inSection('question', 'decision', 'decision:Q2', 'demo.2'),
    inSection('finished', 'converged', 'converged:demo.2:3', 'demo.2'),
    inSection('finished', 'converged', 'converged:demo.3:1', 'demo.3'),
  ];
  p.run(`${LAPTOP} B = ${JSON.stringify({ ...BOARD, attention })}; runCommand(':attention'); render();`);
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['att:decision:Q1', 'att:decision:Q2', 'att:converged:demo.2:3', 'att:converged:demo.3:1', 'att:stopped:demo.1.author:3']);
  assert.deepEqual(heads(p).map((e) => e.text), ['PR bodies to approve(1)', 'Questions for you(1)', 'Finished work to read(2)', 'Something looks wrong(1)'], 'no Housekeeping: nothing is in it');
  assert.equal(heads(p)[0]!.attrs['role'], 'heading');
  // Each section starts a row, under its heading's own row of the grid; the four rows of panes do not fit 40 lines at 18, so they scroll.
  const g = grid(p);
  assert.equal(g.status, 'grid 2×4, scrolls down');
  assert.equal(g.rows, '37.7px 339.3px 37.7px 339.3px 37.7px 339.3px 37.7px 339.3px');
  assert.deepEqual(heads(p).map((e) => e.style['gridRow']), ['1', '3', '5', '7']);
  assert.deepEqual(g.cells.map((c) => c.split(' @')[1]), ['2', '4', '6', '6', '8']);
  // A section's short row keeps its pane as wide as the panes of a full one.
  assert.deepEqual(g.cells.map((c) => c.split(' @')[0]), ['1 / span 1', '1 / span 1', '1 / span 1', '2 / span 1', '1 / span 1']);

  // } and { go to the first item of the next or previous section.
  p.run("key('}');");
  assert.equal(p.run('S.focus'), 1);
  assert.equal(p.run('S.msg'), 'Questions for you: 1 item');
  p.run("key('}'); key('}');");
  assert.equal(p.run('S.focus'), 4);
  p.run("key('}');");
  assert.equal(p.run('S.focus'), 4);
  assert.equal(p.run('S.msg'), 'this is the last section');
  p.run("S.focus = 3; key('{');");
  assert.equal(p.run('S.focus'), 1, 'from the second finished item to the questions');
  p.run("key('{'); key('{');");
  assert.equal(p.run('S.focus'), 0);
  assert.equal(p.run('S.msg'), 'this is the first section');
  // j and k go from one section to the next; h and l too.
  p.run("key('j');");
  assert.equal(p.run('S.focus'), 1);
  p.run("key('j'); key('l'); key('j');");
  assert.equal(p.run('S.focus'), 4);
  // o shows one pane, with no heading; outside attention, } says where it works.
  p.run("key('o');");
  assert.equal(heads(p).length, 0);
  p.run("key('o'); runCommand(':streams'); key('}');");
  assert.match(String(p.run('S.msg')), /^\} and \{ move between the sections of attention/);
  assert.equal(heads(p).length, 0);
});

test('sessions waiting on work they started fold into one dimmed pane, last in attention; a delegated one shows in the delegated view only; each task shows as waiting', () => {
  const p = loadPage();
  const wait = (task: string, delegates: string[]) => ({
    key: `waiting:${task}:${task}.author`, initiative: 'Demo', task, name: '', participant: `${task}.author`, who: 'fake-author', since: '', ago: '42m ago',
    text: 'waiting for a test run: 3 runs ahead, 42m 05s so far', delegates, section: 'waiting', attach: `tmux attach -t '=ref-${task}'`, read: `tmux capture-pane -p -J -S -80 -t '=ref-${task}:'`,
  });
  const board = {
    ...BOARD, waitingAfter: 120,
    tasks: [{ ...taskView('demo.1'), state: 'waiting' }, taskView('demo.2'), taskView('demo.3')],
    attention: [inSection('wrong', 'stopped', 'stopped:demo.2.author:3', 'demo.2')],
    waiting: [wait('demo.1', ['claude-lead']), wait('demo.3', []), wait('demo.4', [])],
    counts: { ...BOARD.counts, attention: 1, delegated: 1, waiting: 2 },
  };
  p.run(`${LAPTOP} B = ${JSON.stringify(board)}; runCommand(':attention'); render();`);
  // The two undelegated sessions, in one pane; the delegated one is in the delegated count, not here.
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['att:stopped:demo.2.author:3', 'wait:fold']);
  assert.deepEqual(heads(p).map((e) => e.text), ['Something looks wrong(1)', 'Waiting on work they started(2)']);
  const pane = p.run('panesNow()[1]') as { title: string; tone: string; body: () => unknown[] };
  assert.equal(pane.title, '2 sessions wait on their own work');
  assert.equal(pane.tone, 'dim');
  const text = (e: unknown): string => (e instanceof El ? e.textContent + e.children.map(text).join('') : Array.isArray(e) ? e.map(text).join('') : '');
  const body = text(pane.body());
  assert.match(body, /demo\.3fake-author: waiting for a test run: 3 runs ahead, 42m 05s so far/);
  assert.match(body, /demo\.4fake-author/);
  assert.doesNotMatch(body, /demo\.1/);
  assert.match(body, /once it has waited 120 min \(callboard config set waiting-after <minutes>\)/);
  // Each row says how to look at its session without taking over.
  assert.match(body, /tmux capture-pane -p -J -S -80 -t '=ref-demo\.3:'/);
  assert.match(body, /tmux capture-pane -p -J -S -80 -t '=ref-demo\.4:'/);
  // a shows those commands, one per session.
  p.run("S.focus = 1; key('a');");
  assert.match(String(p.run('S.msg')), /look at the sessions without taking over: demo\.3: tmux capture-pane -p -J -S -80 -t '=ref-demo\.3:'; demo\.4: tmux capture-pane -p -J -S -80 -t '=ref-demo\.4:'/);
  // The tab counts what needs you, not what waits.
  assert.equal((p.run("tabLabel('attention')") as { text: string }).text, 'attention (1)');
  // The delegated view: the waiting session of the delegated task, a pane of its own, with how to look at it.
  p.run("runCommand(':delegated'); render();");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['wait:waiting:demo.1:demo.1.author']);
  const held = p.run('panesNow()[0]') as { title: string; body: () => unknown[] };
  assert.equal(held.title, '[waiting] demo.1');
  assert.match(text(held.body()), /delegated to claude-lead/);
  p.run("S.focus = 0; key('a');");
  assert.match(String(p.run('S.msg')), /tmux capture-pane -p -J -S -80 -t '=ref-demo\.1:'/);
  // Its task, dimmed with the waiting glyph.
  assert.equal(p.run("GLYPH['waiting'] + ' ' + STATE_TONE['waiting']"), '◔ dim');
  // :delegated counts a waiting session as a session the delegate follows, not an item to take back.
  p.run("runCommand(':delegated');");
  assert.equal(p.run('S.msg'), '1 session of a delegated task waits on work it started, which its delegate follows');
  p.run("B.waiting = [B.waiting[0], " + JSON.stringify(wait('demo.5', ['claude-lead'])) + ", ...B.waiting.slice(1)]; runCommand(':delegated');");
  assert.equal(p.run('S.msg'), '2 sessions of delegated tasks wait on work they started, which their delegates follow');
  p.run("B.waiting = B.waiting.filter((w) => w.task !== 'demo.5');");
  // With only a delegated one waiting, attention has no waiting pane at all.
  p.run("B.waiting = B.waiting.slice(0, 1); runCommand(':attention'); render();");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['att:stopped:demo.2.author:3']);
  // With one undelegated session, its pane's a shows that session's command, and Enter opens its task.
  p.run("B.waiting = [B.waiting[0], " + JSON.stringify(wait('demo.3', [])) + "]; render(); S.focus = 1; key('a');");
  assert.match(String(p.run('S.msg')), /^look at the session without taking over: tmux capture-pane -p -J -S -80 -t '=ref-demo\.3:'/);
  assert.equal(typeof (p.run('panesNow()[1].enter') as unknown), 'function');
  // With no session to look at, a says whose.
  p.run("B.waiting[1].read = null; B.waiting[1].attach = null; render(); S.focus = 1; key('a');");
  assert.equal(p.run('S.msg'), 'fake-author has no session to look at');
  p.run("B.waiting.push(Object.assign({}, B.waiting[1], { task: 'demo.4', key: 'waiting:demo.4:demo.4.author' })); render(); S.focus = 1; key('a');");
  assert.equal(p.run('S.msg'), 'none of these waiting agents has a session to look at');
});

test('a long list of attention items scrolls, keeping the focused pane, and its section\'s heading, in view as j and k move', (t) => {
  const p = loadPage();
  const attention = [
    ...Array.from({ length: 6 }, (_, i) => inSection('question', 'decision', `decision:Q${i + 1}`, 'demo.1')),
    ...Array.from({ length: 7 }, (_, i) => inSection('finished', 'converged', `converged:demo.${i + 10}:1`, `demo.${i + 10}`)),
  ];
  p.run(`${LAPTOP} B = ${JSON.stringify({ ...BOARD, attention })}; runCommand(':attention'); render();`);
  assert.equal(grid(p).status, 'grid 3×5, scrolls down');
  El.scrolled = [];
  t.after(() => { El.scrolled = null; });
  const keys = (n: number) => `att:${n < 6 ? `decision:Q${n + 1}` : `converged:demo.${n + 4}:1`}`;
  // Down a row at a time: each pane j lands on is brought into view; the first row of a section brings its heading first.
  for (const [want, revealed] of [[3, [keys(3)]], [6, ['section-head', keys(6)]], [9, [keys(9)]], [12, [keys(12)]]] as const) {
    El.scrolled = [];
    p.run("key('j');");
    assert.equal(p.run('S.focus'), want);
    assert.deepEqual(El.scrolled, revealed, `j to pane ${want + 1}`);
  }
  p.run("key('j');");
  assert.match(String(p.run('S.msg')), /last row/);
  // And back up.
  El.scrolled = [];
  p.run("key('k'); key('k'); key('k');");
  assert.equal(p.run('S.focus'), 3);
  assert.deepEqual(El.scrolled, [keys(9), 'section-head', keys(6), keys(3)]);
  // A board update does not move the view while focus stays where it is.
  El.scrolled = [];
  p.run('render();');
  assert.deepEqual(El.scrolled, []);
});

const QUIET = (id: string, closed: number) => ({ id, name: `${id} name`, client: 'acme', goal: '', progress: '', delivery: false, scope: [], tasks: [], closed, last: '2026-11-27T10:00:00Z', lastAgo: '2d ago', quiet: true });
const FOLD_BOARD = { ...BOARD, streams: [{ ...BOARD.streams[0]!, closed: 0, last: '', lastAgo: '', quiet: false }, QUIET('old', 3), QUIET('older', 1)] };

test('quiet workstreams fold into one pane at the end; zo opens them, zc folds one, and a new task unfolds it', () => {
  const store = memoryStore();
  const p = loadPage({ storage: store });
  p.run(`${LAPTOP} B = ${JSON.stringify(FOLD_BOARD)}; render();`);
  const keys = () => p.panes().map((e) => e.dataset['key']);
  assert.deepEqual(keys(), ['stream:demo', 'fold:quiet']);
  const fold = p.panes()[1]!;
  assert.match(fold.text, /2 quiet workstreams/);
  assert.match(fold.text, /old name.*last activity 2d ago · 3 closed tasks/);
  assert.match(fold.text, /older name.*1 closed task(?!s)/);
  // The fold is one pane to the layout.
  assert.equal(p.run('L.cells.length'), 2);
  assert.equal(grid(p).status, 'columns 2');

  // zo on the fold shows its workstreams as panes.
  p.run("S.focus = 1; key('z'); key('o');");
  assert.deepEqual(keys(), ['stream:demo', 'stream:old', 'stream:older']);
  assert.equal(p.run('S.focus'), 1, 'focus on the first one shown');
  assert.deepEqual(JSON.parse(store.data.get('callboard.view')!).open, ['old', 'older']);
  // zc on one folds it again; the other stays shown.
  p.run("key('z'); key('c');");
  assert.deepEqual(keys(), ['stream:demo', 'stream:older', 'fold:quiet']);
  // A busy workstream does not fold.
  p.run("S.focus = 0; key('z'); key('c');");
  assert.match(String(p.run('S.msg')), /demo has an open task or an item that needs you, so it stays open/);
  // zM folds all, zR opens all, za toggles; :fold and :unfold name one.
  p.run("key('z'); key('M');");
  assert.deepEqual(keys(), ['stream:demo', 'fold:quiet']);
  p.run("key('z'); key('R');");
  assert.deepEqual(keys(), ['stream:demo', 'stream:old', 'stream:older']);
  p.run("S.focus = 2; key('z'); key('a');");
  assert.deepEqual(keys(), ['stream:demo', 'stream:old', 'fold:quiet']);
  p.run("runCommand(':fold old'); render();");
  assert.deepEqual(keys(), ['stream:demo', 'fold:quiet']);
  p.run("runCommand(':unfold older'); render();");
  assert.deepEqual(keys(), ['stream:demo', 'stream:older', 'fold:quiet']);
  p.run("runCommand(':fold all'); render();");
  assert.deepEqual(keys(), ['stream:demo', 'fold:quiet']);
  p.run("key('z'); key('x');");
  assert.match(String(p.run('S.msg')), /zx is not a console key/);

  // A task opens in old: it is busy, so it shows by itself, where it belongs.
  const busy = { ...FOLD_BOARD, streams: [FOLD_BOARD.streams[0], { ...QUIET('old', 3), tasks: ['old.4'], quiet: false }, FOLD_BOARD.streams[2]], tasks: [...BOARD.tasks, { ...taskView('old.4'), initiative: 'old' }] };
  p.run(`applyBoard(${JSON.stringify(busy)});`);
  assert.deepEqual(keys(), ['stream:demo', 'stream:old', 'fold:quiet']);
  assert.match(p.panes()[2]!.text, /1 quiet workstream(?!s)/);
  // An attention item on a quiet workstream unfolds it the same way: the board marks it not quiet.
  p.run(`applyBoard(${JSON.stringify({ ...FOLD_BOARD, streams: [FOLD_BOARD.streams[0], FOLD_BOARD.streams[1], { ...QUIET('older', 1), quiet: false }] })});`);
  assert.deepEqual(keys(), ['stream:demo', 'stream:older', 'fold:quiet']);

  // Folds are in the lists of workstreams and repositories only.
  p.run("runCommand(':attention'); key('z'); key('o');");
  assert.equal(String(p.run('S.msg')), 'folds are in the lists of workstreams and repositories: :1 or :4 shows one');
});

/** The notice in the workspace bar: whether it shows, its short text, its full text, and what a screen reader was told last. */
const notice = (p: Page) => ({
  shown: !p.byId('notice').hidden, short: p.byId('notice-short').text, open: !p.byId('notice').hidden && !p.byId('notice-full').hidden,
  full: p.byId('notice-text').text, said: p.byId('notice-said').text, reload: !p.byId('notice-reload').hidden,
});
/** The panes as drawn, to tell that nothing was laid out or drawn again. */
const drawn = (p: Page) => ({ panes: p.panes(), layout: p.run('L') });

test('a refused event stream shows a short notice in the workspace bar and dims the board; reconnecting clears it, and no pane is drawn again', async () => {
  const p = loadPage({ search: '?token=t0', fetch: async () => ({ status: 403 }) });
  const es = p.run('ES') as FakeEvents;
  assert.match(es.url, /token=t0/);
  es.fire('open');
  p.run(`applyBoard(${JSON.stringify(BOARD)});`);
  assert.equal(notice(p).shown, false);
  const before = drawn(p);
  // The console restarted with a new token: the stream is refused, and the browser stops trying.
  es.readyState = 2;
  es.fire('error');
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(notice(p).shown, true);
  assert.equal(notice(p).short, '⚠ connection lost');
  assert.match(notice(p).full, /^This page lost its connection; what you see may be out of date\. Callboard refused its token.*Open the URL callboard console printed\./);
  assert.equal(notice(p).said, notice(p).full, 'a screen reader hears all of it');
  assert.match(p.byId('status').text, /⇅ lost/, 'as wide as "⇅ live", so the status line does not wrap and move the panes');
  assert.equal(p.byId('app').className, 'app lost');
  assert.ok(p.fetched.includes('/api/board'));
  // The page tries again later; a stream that opens clears the notice.
  assert.equal(p.timers.length, 1);
  p.timers[0]!();
  const again = p.run('ES') as FakeEvents;
  assert.notEqual(again, es);
  again.fire('open');
  assert.equal(notice(p).shown, false);
  assert.equal(notice(p).said, '');
  assert.equal(p.byId('app').className, 'app');

  // The console stopped: the browser keeps trying by itself, and the notice says so.
  again.fire('error');
  assert.equal(notice(p).shown, true);
  assert.match(notice(p).full, /reconnects by itself once callboard console is running again/);
  assert.deepEqual(drawn(p), before, 'the notice came, changed, and went, and the panes stayed as they were');
  again.fire('board', { data: JSON.stringify(BOARD) });
  assert.equal(notice(p).shown, false);
});

test('an old board, a failed build, or a stopped worker shows in the workspace bar, the most serious in short and all of them in full; the board is not dimmed', () => {
  const p = loadPage({ search: '?token=t0' });
  const es = p.run('ES') as FakeEvents;
  es.fire('open');
  const state = (s: object) => es.fire('state', { data: JSON.stringify({ building: null, age: null, error: null, restarted: null, ...s }) });
  // Before any board, the page says it is connecting: no notice about a board it does not have.
  state({ age: 40 });
  assert.equal(notice(p).shown, false);
  es.fire('board', { data: JSON.stringify(BOARD) });
  assert.equal(notice(p).short, '⚠ board 40s old');
  assert.equal(notice(p).full, 'This board is from 40s ago. No newer one has come since. Your actions still go through.');
  const before = drawn(p);
  const said = notice(p).said;
  state({ age: 250, building: 130 });
  assert.equal(notice(p).short, '⚠ board 4 min old');
  assert.match(notice(p).full, /^This board is from 4 min ago\. Callboard has been building a newer one for 2 min, and the page shows it as soon as it is done\. Your actions still go through\.$/);
  assert.equal(notice(p).said, said, 'an age that only grew is not read out again');
  assert.equal(p.byId('app').className, 'app', 'an old board is still the board: it is not dimmed');
  // A failed build, and a worker that stopped.
  state({ age: 40, error: 'database is locked', restarted: 'it exited with code 1' });
  assert.equal(notice(p).short, '⚠ no new board');
  assert.equal(notice(p).full, "This board is from 40s ago. Callboard could not build a newer one: database is locked. It tries again by itself. The console's board worker stopped (it exited with code 1), and Callboard started it again.");
  assert.equal(notice(p).said, notice(p).full, 'something new is read out');
  state({ age: 10, restarted: 'it exited with code 1' });
  assert.equal(notice(p).short, '⚠ worker stopped');
  assert.deepEqual(drawn(p), before, 'no pane was drawn again');
  // The newer board came: the notice goes.
  state({});
  assert.equal(notice(p).shown, false);
  // A build that is only slow says nothing.
  state({ building: 12 });
  assert.equal(notice(p).shown, false);
  // A board that is itself an error says so in the panes; the notice does not repeat it.
  state({ error: 'no such table: tasks' });
  es.fire('board', { data: JSON.stringify({ error: 'cannot build the board: no such table: tasks' }) });
  assert.equal(notice(p).shown, false);
  // A lost connection says that instead.
  es.fire('board', { data: JSON.stringify(BOARD) });
  assert.equal(notice(p).shown, true);
  es.fire('error');
  assert.equal(notice(p).short, '⚠ connection lost');
  assert.match(notice(p).full, /^This page lost its connection/);
});

test('the notice opens in full by a click, by !, and by :notice, and Esc closes it before anything else', () => {
  const p = onBoard(ONE_WS, { search: '?token=t0' });
  p.run("key('!');");
  assert.match(String(p.run('S.msg')), /^no notice/);
  assert.equal(notice(p).open, false);
  p.run("applyState({ building: null, age: 40, error: null, restarted: null });");
  assert.equal(notice(p).open, false, 'only the short text, until asked');
  assert.equal(p.byId('notice-short').attrs['aria-expanded'], 'false');
  p.byId('notice-short').fire('click');
  assert.equal(notice(p).open, true);
  assert.equal(p.byId('notice-short').attrs['aria-expanded'], 'true');
  p.byId('notice-short').fire('click');
  assert.equal(notice(p).open, false);
  // By keyboard: from a task's sessions, Esc closes the notice and stays where you are.
  p.run("openTask('demo.1', 'streams'); render(); key('!');");
  assert.equal(notice(p).open, true);
  assert.equal(El.focused, p.byId('notice-short'), 'the focus is on it, so a screen reader reads it');
  p.run("key('Escape');");
  assert.equal(notice(p).open, false);
  assert.equal(p.run('S.level'), 2);
  p.run("runCommand(':notice');");
  assert.equal(notice(p).open, true);
  // Enter and space on a button of the notice are the button's, not the board's.
  const target = Object.assign(new El(), { closest: (q: string) => (q === '.notice' ? {} : null) });
  let prevented = false;
  p.doc.fire('keydown', { key: 'Enter', target, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, false);
  // It goes: nothing stays open, and the next one starts closed.
  p.run("applyState({ building: null, age: null, error: null, restarted: null }); applyState({ building: null, age: 40, error: null, restarted: null });");
  assert.equal(notice(p).open, false);
  assert.match(html(), /<tr><td>!<\/td><td>[^<]*notice/);
});

test('a notice closed again leaves the keys to the board, and its Reload button is in reach of Tab', () => {
  const p = onBoard(ONE_WS, { search: '?token=t0', version: V1 });
  const short = p.byId('notice-short'), reload = p.byId('notice-reload');
  for (const b of [short, reload]) (b as unknown as { closest: (q: string) => unknown }).closest = (q) => (q === '.notice' ? p.byId('notice') : null);
  // A key goes to the element that has the focus; Enter on a button clicks it unless the page prevents that.
  const press = (key: string, shiftKey = false) => {
    let prevented = false;
    const target = El.focused;
    p.doc.fire('keydown', { key, shiftKey, target, preventDefault: () => { prevented = true; } });
    if (key === 'Enter' && target && !prevented) target.fire('click');
  };
  El.focused = null;
  p.run("applyState({ building: null, age: 40, error: null, restarted: null });");
  for (const close of ['Escape', '!', 'Enter', 'click']) {
    p.run("S.mode = 'streams'; S.level = 0; S.focus = 0; render();");
    press('!');
    assert.equal(notice(p).open, true);
    if (close === 'click') short.fire('click'); else press(close);
    assert.equal(notice(p).open, false, close);
    assert.equal(El.focused, null, `${close} gives the focus back`);
    press('Enter');
    assert.equal(notice(p).open, false, `Enter after ${close} is the board's`);
    assert.equal(p.run('S.level'), 1, `Enter after ${close} opens the workstream`);
  }
  // Any other key is the board's, and so is the next Enter.
  p.run("S.mode = 'streams'; S.level = 0; S.focus = 0; render();");
  press('!'); press('Tab');
  assert.equal(p.run('S.mode'), 'attention');
  assert.equal(El.focused, null);
  press('!');
  assert.equal(notice(p).open, false);
  // With a Reload button, Tab goes to it and Shift+Tab back, and past them to the views.
  p.run(`S.server = { version: ${JSON.stringify(V2)} }; S.mode = 'streams'; render(); renderNotice();`);
  assert.equal(reload.hidden, false);
  press('!');
  assert.equal(El.focused, short);
  press('Tab');
  assert.equal(El.focused, reload);
  assert.equal(p.run('S.mode'), 'streams');
  press('Tab', true);
  assert.equal(El.focused, short);
  press('Tab'); press('Tab');
  assert.equal(p.run('S.mode'), 'attention');
  assert.equal(El.focused, null);
});

test('the workspace bar keeps its height: the notice is out of its flow, in room the name never takes, and stands out from every workspace color', () => {
  const page = html();
  const css = /<style>([\s\S]*?)<\/style>/.exec(page)![1]!;
  // In the bar, not a section of its own below it.
  const bar = /<div class="workspace[\s\S]*?\n {2}<\/div>/.exec(page)![0];
  assert.match(bar, /id="workspace-name"/);
  assert.match(bar, /id="notice"/);
  assert.doesNotMatch(page, /id="banner"/);
  assert.match(css, /\.notice \{[^}]*position: absolute;/);
  assert.match(css, /\.workspace \{[^}]*padding: 3px calc\(14px \+ var\(--notice-room\)\) 3px 14px;/, 'the room is kept whether or not a notice shows');
  assert.match(css, /\.notice-full \{[^}]*position: absolute;/);
  // A screen reader hears it: the live region is there before anything is said in it.
  assert.match(page, /<div class="said" id="notice-said" role="alert"><\/div>/);
  // Its fill is the text color of the workspace colors, which each of them carries at 4.5:1 or more.
  assert.match(css, /\.notice button \{[^}]*color: var\(--notice\); background: var\(--ws-text\);/);
  for (const [t, v] of Object.entries(themes().blocks)) {
    const r = contrast(v['notice']!, v['ws-text']!);
    assert.ok(r >= 4.5, `${t}: the notice's text is ${r.toFixed(2)}:1`);
  }
});

test('an all-workspaces console has the same bar, and shows the notice in it', () => {
  const p = onBoard(ALL_WS, { search: '?token=t0' });
  p.run("applyState({ building: null, age: 40, error: null, restarted: null });");
  assert.equal(p.byId('workspace-name').text, 'All workspaces');
  assert.equal(notice(p).short, '⚠ board 40s old');
});

test('a board that could not be built shows its error to a returning viewer with open workstreams and repositories, and the next board renders as usual', () => {
  for (const mode of ['streams', 'repos', 'attention', 'agents', 'ideas', 'delegated']) {
    const store = memoryStore();
    store.setItem('callboard.view', JSON.stringify({ rule: 'auto', equal: false, open: ['demo'], openRepos: ['r'] }));
    const p = loadPage({ storage: store, search: '?token=t0' });
    p.run(`S.mode = ${JSON.stringify(mode)};`);
    const es = p.run('ES') as FakeEvents;
    es.fire('open');
    es.fire('board', { data: JSON.stringify({ error: 'cannot build the board: no such table: tasks' }) });
    assert.match(p.byId('panes').text, /cannot build the board: no such table: tasks/, mode);
    assert.equal(String(p.run('S.conn')), 'live');
    assert.equal(store.data.get('callboard.view'), JSON.stringify({ rule: 'auto', equal: false, open: ['demo'], openRepos: ['r'] }), 'an error board leaves the saved choices alone');
    es.fire('board', { data: JSON.stringify(BOARD) });
    assert.doesNotMatch(p.byId('panes').text, /cannot build the board/, mode);
    if (mode === 'streams') assert.equal(String(p.run('panesNow().map((x) => x.key).join("|")')), 'stream:demo', mode);
  }
});

test('after you answer, - returns from the conversation to the list, first turning off o', async () => {
  const p = withQuestions();
  p.run(LAPTOP);
  const keys = () => p.panes().map((e) => e.dataset['key']);
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.equal(p.panes()[1]!.dataset['key'], 'convo:Q7');
  // The conversation spans its row; the other items stay in the grid, and k and j reach them.
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify(L.cells.map((c) => c !== null))'))), [true, true, true]);
  p.run("key('k');");
  assert.equal(p.run('S.focus'), 0);
  p.run("key('j');");
  assert.equal(p.run('S.focus'), 1);
  assert.match(p.panes()[1]!.text, /- goes back to the list/);

  // With o on, - first shows every pane again; the conversation stays.
  p.run("key('o');");
  assert.deepEqual(keys(), ['convo:Q7']);
  p.run("key('-');");
  assert.equal(p.run('S.only'), false);
  assert.deepEqual(keys(), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  // Then - closes it. The board has not caught up yet, so Q7 is still an item there: focus goes to the one after it.
  p.run("key('-');");
  assert.deepEqual(keys(), ['att:converged:demo.2:3', 'att:decision:Q7', 'att:decision:Q8']);
  assert.equal(p.run('S.focus'), 2);
  assert.match(String(p.run('S.msg')), /closed the conversation with demo\.1\.author \(Q7\); back to the list/);
  // On a pane that is no conversation, there is nothing to zoom out of.
  p.run("key('-');");
  assert.match(String(p.run('S.msg')), /^nothing to zoom out of/);

  // Once the board has the answer, the item that follows takes the conversation's place, and focus.
  // A draft in the session's box keeps the conversation open until then.
  const q = withQuestions();
  q.run("key('a');");
  button(q, 'Approve')!.fire('click');
  await settle();
  q.run("drafts['demo.1.author'] = 'one more thing';");
  q.run(`applyBoard(${JSON.stringify({ ...QBOARD, attention: [QBOARD.attention[0], QBOARD.attention[2]] })});`);
  assert.equal(q.panes()[1]!.dataset['key'], 'convo:Q7');
  q.run("key('Backspace');");
  assert.deepEqual(q.panes().map((e) => e.dataset['key']), ['att:converged:demo.2:3', 'att:decision:Q8']);
  assert.equal(q.run('S.focus'), 1);
  // A conversation last in the list leaves focus on the last item.
  q.run("S.focus = 1; key('a');");
  type(areas(q)[0]!, 'per request');
  button(q, 'Send answer')!.fire('click');
  await settle();
  q.run(`applyBoard(${JSON.stringify({ ...QBOARD, attention: [QBOARD.attention[0]] })});`);
  assert.deepEqual(q.panes().map((e) => e.dataset['key']), ['att:converged:demo.2:3', 'convo:Q8']);
  q.run("key('-');");
  assert.deepEqual(q.panes().map((e) => e.dataset['key']), ['att:converged:demo.2:3']);
  assert.equal(q.run('S.focus'), 0);
});

/** QBOARD once Q7 is answered, with the author's session typed into (held) or not. */
const answeredBoard = (held: boolean, attention = [QBOARD.attention[0], QBOARD.attention[2]]) => ({
  ...QBOARD, attention,
  tasks: [{ ...BOARD.tasks[0], sessions: [{ ...BOARD.tasks[0]!.sessions[0], typed: held ? { at: '2026-12-01T10:00:00Z', event: 'UserPromptSubmit' } : null }, BOARD.tasks[0]!.sessions[1]] }, BOARD.tasks[1]],
});
async function answerQ7(o: Parameters<typeof loadPage>[0] = {}): Promise<Page> {
  const p = withQuestions(o);
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.equal(p.panes()[1]!.dataset['key'], 'convo:Q7');
  return p;
}
const paneKeys = (p: Page) => p.panes().map((e) => e.dataset['key']);

test('a conversation closes by itself once its question is answered and the session released, and focus goes to the next item', async () => {
  const p = await answerQ7();
  // Answered, and held: it stays, through any number of boards.
  p.run(`applyBoard(${JSON.stringify(answeredBoard(true))});`);
  p.run(`applyBoard(${JSON.stringify(answeredBoard(true))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  // Released: the next board closes it, focus goes to the item that followed it, and the status line says so.
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'att:decision:Q8']);
  assert.equal(p.run('S.focus'), 1);
  assert.equal(p.run('S.msg'), 'Q7 answered and released: back to attention');

  // Released while the question is still open: it waits for the answer to reach the board.
  const q = await answerQ7();
  q.run(`applyBoard(${JSON.stringify(answeredBoard(true, QBOARD.attention))});`);
  q.run(`applyBoard(${JSON.stringify(answeredBoard(false, QBOARD.attention))});`);
  assert.deepEqual(paneKeys(q), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  q.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(q), ['att:converged:demo.2:3', 'att:decision:Q8']);
  assert.equal(q.run('S.msg'), 'Q7 answered and released: back to attention');

  // Never typed into: it closes as soon as the board has the answer. Last in the list, focus goes to the top.
  const r = await answerQ7();
  r.run(`applyBoard(${JSON.stringify(answeredBoard(false, [QBOARD.attention[0]]))});`);
  assert.deepEqual(paneKeys(r), ['att:converged:demo.2:3']);
  assert.equal(r.run('S.focus'), 0);
  assert.equal(r.run('S.msg'), 'Q7 answered: back to attention');
});

test('a conversation stays while you are typing in it, while it holds a draft, and after you send until the hold shows', async () => {
  // Focus in its box.
  const p = await answerQ7();
  p.run("document.activeElement = { dataset: { say: 'demo.1.author' } };");
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  p.run('document.activeElement = null;');
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'att:decision:Q8']);

  // A draft in its box, focused or not.
  const q = await answerQ7();
  q.run("drafts['demo.1.author'] = 'and the retries?';");
  q.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(q), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  q.run("drafts['demo.1.author'] = '';");
  q.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(q), ['att:converged:demo.2:3', 'att:decision:Q8']);

  // A message sent: the hold it makes reaches the board later, and the pane waits for it, then for the release.
  const r = await answerQ7({ fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, detail: 'sent' }) }) });
  r.run("sendTyped(task('demo.1').sessions[0], { value: 'and the retries?' }, 'the release button');");
  await settle();
  await settle();
  r.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(r), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  r.run(`applyBoard(${JSON.stringify(answeredBoard(true))});`);
  assert.deepEqual(paneKeys(r), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  r.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(r), ['att:converged:demo.2:3', 'att:decision:Q8']);
  assert.equal(r.run('S.msg'), 'Q7 answered and released: back to attention');
});

test('each message sent keeps the conversation until its own hold shows, after an earlier hold and release too', async () => {
  const p = await answerQ7({ fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, detail: 'sent' }) }) });
  // Typed into, then released with a follow-up drafted: the draft keeps it.
  p.run(`applyBoard(${JSON.stringify(answeredBoard(true))});`);
  p.run("drafts['demo.1.author'] = 'and the retries?';");
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  // The draft sent: a board before the new hold keeps it, though a hold was seen before.
  p.run("sendTyped(task('demo.1').sessions[0], { value: drafts['demo.1.author'] }, 'the release button');");
  await settle();
  await settle();
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8']);
  p.run(`applyBoard(${JSON.stringify(answeredBoard(true))});`);
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'att:decision:Q8']);
});

test('focus stays on the pane you were on when the same board closes a conversation and drops another item', async () => {
  const q9 = prItem(9, 'plain');
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: [...QBOARD.attention, q9] })}; runCommand(':attention'); S.focus = 1; render();`);
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  p.run('S.focus = 2; render();');
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'convo:Q7', 'att:decision:Q8', 'att:decision:Q9']);
  // One board drops the converged item, has Q7's answer, and no hold: focus stays on Q8.
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false, [QBOARD.attention[2], q9]))});`);
  assert.deepEqual(paneKeys(p), ['att:decision:Q8', 'att:decision:Q9']);
  assert.equal(p.run('S.focus'), 0);
  assert.equal(p.run('S.msg'), 'Q7 answered: back to attention');

  // Focused on the conversation, with the item after it dropped too: focus goes to the first pane still shown after it.
  const r = loadPage();
  r.run(`B = ${JSON.stringify({ ...QBOARD, attention: [...QBOARD.attention, q9] })}; runCommand(':attention'); S.focus = 1; render();`);
  r.run("key('a');");
  button(r, 'Approve')!.fire('click');
  await settle();
  assert.equal(r.run('S.focus'), 1);
  r.run(`applyBoard(${JSON.stringify(answeredBoard(false, [QBOARD.attention[0], q9]))});`);
  assert.deepEqual(paneKeys(r), ['att:converged:demo.2:3', 'att:decision:Q9']);
  assert.equal(r.run('S.focus'), 1);
});

test('a kept conversation stays in its place among sections when its question leaves the board', async () => {
  // Made in the order Q1 (a plain question), Q2, Q3 (PR bodies): shown Q2, Q3, then Q1.
  const qs = [{ ...prItem(1, 'plain'), section: 'question' }, { ...prItem(2, 'pr-body'), section: 'pr-body' }, { ...prItem(3, 'pr-body'), section: 'pr-body' }];
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: qs })}; runCommand(':attention'); S.focus = 1; render();`);
  assert.deepEqual(paneKeys(p), ['att:decision:Q2', 'att:decision:Q3', 'att:decision:Q1']);
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(paneKeys(p), ['att:decision:Q2', 'convo:Q3', 'att:decision:Q1']);
  // Q3 answered and its session typed into: the conversation keeps its place, and focus stays on it.
  p.run(`applyBoard(${JSON.stringify(answeredBoard(true, [qs[0], qs[1]]))});`);
  assert.deepEqual(paneKeys(p), ['att:decision:Q2', 'convo:Q3', 'att:decision:Q1']);
  assert.equal(p.run('S.focus'), 1);
});

test('a conversation that closes by itself leaves focus on the pane you are on', async () => {
  const p = await answerQ7();
  p.run("S.focus = 2; render();");
  p.run(`applyBoard(${JSON.stringify(answeredBoard(false))});`);
  assert.deepEqual(paneKeys(p), ['att:converged:demo.2:3', 'att:decision:Q8']);
  assert.equal(p.run('S.focus'), 1, 'still on Q8');
});

// ---------------------------------------------------------------- numbered views, and Esc

test(':1 to :7 open the numbered views, Tab cycles through all seven, and bare digits still move between panes', () => {
  const p = withBoard();
  p.run(`B.ideas = []; B.counts.proposed = 0;`);
  p.run("runCommand(':2');");
  assert.equal(p.run('S.mode'), 'attention');
  p.run("runCommand(':3');");
  assert.equal(p.run('S.mode'), 'agents');
  p.run("runCommand(':4');");
  assert.equal(p.run('S.mode'), 'repos');
  p.run("runCommand(':5');");
  assert.equal(p.run('S.mode'), 'ideas');
  p.run("runCommand(':6');");
  assert.equal(p.run('S.mode'), 'delegated');
  p.run("runCommand(':7');");
  assert.equal(p.run('S.mode'), 'health');
  p.run("runCommand(':1');");
  assert.equal(p.run('S.mode'), 'streams');
  p.run("runCommand(':8');");
  assert.match(String(p.run('S.msg')), /^E492: :1 to :7 open a view: :1 workstreams, :2 attention, :3 agents, :4 repositories, :5 ideas, :6 delegated, :7 console health/);
  // The shadow view is gone, and so is its command.
  p.run("runCommand(':shadow');");
  assert.equal(p.run('S.msg'), 'E492: Not a console command: shadow');
  // Tab: workstreams → attention → agents → repositories → ideas → delegated → console health → workstreams.
  const seen = [];
  for (let i = 0; i < 7; i++) { p.run("key('Tab');"); seen.push(p.run('S.mode')); }
  assert.deepEqual(seen, ['attention', 'agents', 'repos', 'ideas', 'delegated', 'health', 'streams']);
  // The tabs are in the same order, each led by the command that opens it, set as a key; the help names each view the same way.
  const tabs = p.byId('tabs').children.slice(0, 7);
  assert.deepEqual(tabs.map((t) => t.text), [':1 workstreams', ':2 attention (3)', ':3 agents', ':4 repositories', ':5 ideas', ':6 delegated', ':7 console health']);
  assert.deepEqual(tabs.map((t) => [t.children[0]!.className, t.children[0]!.text]), [1, 2, 3, 4, 5, 6, 7].map((n) => ['key', `:${n}`]));
  // A click on a tab still opens its view.
  tabs[3]!.fire('click');
  assert.equal(p.run('S.mode'), 'repos');
  p.run("runCommand(':1'); render();");
  assert.equal(p.byId('help-cycle').textContent, 'workstreams → attention → agents → repositories → ideas → delegated → console health');
  assert.equal(p.byId('help-jump').textContent, ':1 to :7');
  // A bare digit focuses a pane, as before.
  p.run("runCommand(':2'); render(); key('3');");
  assert.equal(p.run('S.mode'), 'attention');
  assert.equal(p.run('S.focus'), 2);
  assert.equal(p.sent.length, 0);
});

test('Shift+Tab goes to the previous view, from the first to the last, and resets what Tab resets', () => {
  const p = withBoard();
  p.run(`B.ideas = []; B.counts.proposed = 0;`);
  const shiftTab = () => { for (const fn of p.doc.listeners['keydown'] ?? []) fn({ key: 'Tab', shiftKey: true, target: null, preventDefault() {} }); };
  p.run("runCommand(':1'); render();");
  // From the first view, Shift+Tab wraps to the last; from any other, it lands on the one before.
  const seen = [];
  for (let i = 0; i < 7; i++) { shiftTab(); seen.push(p.run('S.mode')); }
  assert.deepEqual(seen, ['health', 'delegated', 'ideas', 'repos', 'agents', 'attention', 'streams']);
  // It resets the level, the focus, and the search, as Tab does.
  p.run("runCommand(':4'); render(); S.focus = 1; S.only = true; S.search = 'x'; S.searching = true;");
  shiftTab();
  assert.equal(p.run('S.mode'), 'agents');
  assert.equal(p.run('JSON.stringify([S.level, S.focus, S.only, S.search, S.searching])'), '[0,0,false,null,false]');
  // Tab without Shift still goes forward.
  p.run("key('Tab');");
  assert.equal(p.run('S.mode'), 'repos');
  // The help names Shift+Tab beside Tab.
  assert.match(pageSource(), /<tr><td>Tab, Shift\+Tab<\/td><td>Cycle through the views, forward with Tab and back with Shift\+Tab: /);
});

test("the page's help and key hints name no view or key that is gone", () => {
  const html = pageSource();
  assert.doesNotMatch(html, /shadow(?!:|\s*\{|-)/i, 'nothing names the shadow view (box-shadow is CSS)');
  assert.doesNotMatch(html, /\/api\/shadow|predictions to judge/);
  // Each view the help names by number names it by the number its tab shows.
  const views = JSON.parse(/const VIEWS = (\[.*?\]);/.exec(html)![1]!) as { mode: string }[];
  for (const m of html.matchAll(/<span class="vk" data-view="(\w+)">:(\d)<\/span>/g)) {
    assert.equal(views.findIndex((v) => v.mode === m[1]) + 1, Number(m[2]), `the help's :${m[2]} for ${m[1]}`);
  }
  assert.match(html, /<td>- Backspace Esc<\/td><td>Zoom out one level\./);
  assert.match(html, /<button data-key="-"><kbd>-<\/kbd> <kbd>Esc<\/kbd> zoom out<\/button>/);
});

test('Esc zooms out one level at a time, as - does, and does nothing at the top level', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); render();");
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify([S.mode, S.level])'))), ['streams', 2]);
  // A text box first: the session's input box. Esc leaves the box; the level stays.
  const box = p.panes().flatMap((e) => e.all()).find((e) => e.dataset['say'] === 'demo.1.author')!;
  keydown(p, 'Escape', box);
  assert.equal(p.run('S.level'), 2);
  keydown(p, 'Escape');
  assert.equal(p.run('S.level'), 1);
  keydown(p, 'Escape');
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify([S.mode, S.level])'))), ['streams', 0]);
  p.run("say('a message');");
  keydown(p, 'Escape');
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify([S.mode, S.level, S.focus, S.msg])'))), ['streams', 0, 0, ''], 'the top level: nothing to leave, only the message clears');
  // - still says when there is nothing to zoom out of in attention; Esc stays quiet.
  p.run("runCommand(':attention'); S.focus = 0; render();");
  keydown(p, '-');
  assert.match(String(p.run('S.msg')), /^nothing to zoom out of/);
  keydown(p, 'Escape');
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify([S.mode, S.focus, S.msg])'))), ['attention', 0, '']);
});

test('Esc closes one layer per press: a text box, then a dialog, then search, the command line, or help, then a zoom level', () => {
  // Attention, with o showing only the focused question: the zoom level Esc leaves last.
  const p = withQuestions();
  p.run("key('o');");
  assert.equal(p.run('S.only'), true);
  p.run("key('a');");
  assert.equal(dialog(p).hidden, false);
  const [body] = areas(p);
  keydown(p, 'Escape', body!);
  assert.equal(dialog(p).hidden, false, 'the text box first');
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.equal(dialog(p).hidden, true, 'then the dialog');
  assert.equal(p.run('S.only'), true, 'and nothing under it');
  // Help.
  keydown(p, '?');
  assert.equal(p.byId('help').hidden, false);
  keydown(p, 'Escape');
  assert.equal(p.byId('help').hidden, true);
  assert.equal(p.run('S.only'), true);
  // The command line: its own box takes the Esc.
  keydown(p, ':');
  assert.equal(p.run('S.cmd'), '');
  p.run("cmdKey({ key: 'Escape', target: { value: ':', blur() {} }, preventDefault() {} });");
  assert.equal(p.run('S.cmd'), null);
  assert.equal(p.run('S.only'), true);
  // Then the level: every pane again.
  keydown(p, 'Escape');
  assert.equal(p.run('S.only'), false);
  assert.equal(p.run('S.msg'), 'every pane shown again');

  // Search, in repositories, with help open over it: help, then search, then the level (none here).
  const r = withBoard();
  r.run("runCommand(':repos'); render(); key('/'); S.searching = false; key('?');");
  assert.ok(r.run('S.search'));
  keydown(r, 'Escape');
  assert.equal(r.byId('help').hidden, true);
  assert.ok(r.run('S.search'), 'help first');
  keydown(r, 'Escape');
  assert.equal(r.run('S.search'), null);
  assert.equal(r.run('S.msg'), 'search closed');
  keydown(r, 'Escape');
  assert.deepEqual(JSON.parse(String(r.run('JSON.stringify([S.mode, S.level])'))), ['repos', 0]);
});

/** An item a delegate holds, as the board carries it. */
const held = (task: string, agent: string, o: { near?: boolean; leftMin?: number; note?: string | null; takeRef?: string } = {}) => ({
  ...item('converged', `converged:${task}:1`, task, `ack ${task}`), text: `${task} converged at round 1.`,
  delegated: { agent, kind: 'converged', note: o.note === undefined ? 'drafting the PR body' : o.note, noteAt: null, quietMin: 1, stale: false, leftMin: o.leftMin ?? 29, near: !!o.near, command: `callboard ack ${task} --as ${agent}` },
  delegatedLabel: `delegated to ${agent}`,
  notes: o.note === null ? [] : [{ text: o.note ?? 'drafting the PR body', ago: '1m ago' }, { text: 'reading the thread', ago: '9m ago' }],
  takeRef: o.takeRef ?? task,
});

function withDelegated(): Page {
  const p = loadPage();
  const board = {
    ...BOARD,
    attention: [BOARD.attention[0], held('demo.1', 'lead'), held('demo.2', 'codex-lead', { near: true, leftMin: 3, note: null }), held('demo.3', 'lead', { takeRef: 'converged:demo.3:1' })],
    counts: { ...BOARD.counts, attention: 1, delegated: 3, nearStale: 1 },
    delegatedSummary: '2 delegated to codex-lead, 1 to lead (1 comes back to you within 3 min)',
  };
  p.run(`B = ${JSON.stringify(board)};`);
  return p;
}

test('attention shows delegated items in a banner below its panes, not a pane, which opens the delegated view', () => {
  const p = withDelegated();
  p.run("runCommand(':attention'); render();");
  assert.equal(String(p.run('panesNow().map((x) => x.key).join("|")')), 'att:converged:demo.2:3', 'your item only: the banner is no pane');
  const bar = p.byId('delegated-bar');
  assert.equal(bar.hidden, false);
  const btn = bar.children[0]!;
  assert.equal(btn.text, '⚠ 2 delegated to codex-lead, 1 to lead (1 comes back to you within 3 min): see :6');
  assert.equal(btn.className, 'hold');
  // j and k stay on your items.
  p.run("key('j');");
  assert.equal(p.run('S.focus'), 0);
  // With none coming back soon, no ⚠.
  p.run("B.attention.forEach((i) => { if (i.delegated) i.delegated.near = false; }); B.delegatedSummary = '2 delegated to codex-lead, 1 to lead'; render();");
  assert.equal(p.byId('delegated-bar').children[0]!.text, '2 delegated to codex-lead, 1 to lead: see :6');
  // A click opens the delegated view, where the banner is gone.
  p.byId('delegated-bar').children[0]!.fire('click');
  assert.equal(p.run('S.mode'), 'delegated');
  assert.equal(p.byId('delegated-bar').hidden, true);
  // Nothing delegated: no banner in attention either.
  p.run("runCommand(':attention'); B.delegatedSummary = null; render();");
  assert.equal(p.byId('delegated-bar').hidden, true);
});

test('the delegated view lists each held item grouped by delegate, and its tab counts them with a sign when one comes back soon', () => {
  const p = withDelegated();
  p.run("runCommand(':6'); render();");
  assert.equal(p.run('S.mode'), 'delegated');
  assert.match(String(p.run('S.msg')), /^3 items your delegates hold, 1 coming back to you soon/);
  assert.equal(String(p.run('panesNow().map((x) => x.title + " " + x.tag).join("|")')),
    '[converged] demo.2 codex-lead · back to you in 3 min|[converged] demo.1 lead · back to you in 29 min|[converged] demo.3 lead · back to you in 29 min');
  const text = p.byId('panes').text;
  assert.match(text, /drafting the PR body/);
  assert.match(text, /codex-lead has posted no status yet/);
  assert.match(text, /in 3 min, unless codex-lead posts a status \(soon\)/);
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify(tabLabel("delegated"))'))), { key: ':6', text: 'delegated (3 ⚠)', title: '1 delegated item comes back to you soon, unless the delegate posts a status' });
  p.run('B.counts.nearStale = 0;');
  assert.deepEqual(JSON.parse(String(p.run('JSON.stringify(tabLabel("delegated"))'))), { key: ':6', text: 'delegated (3)', title: '' });
});

test('a on a delegated item shows its notes and the command it would run; :take takes it back', () => {
  const p = withDelegated();
  p.run("runCommand(':delegated'); S.focus = 1; key('a');");
  assert.equal(p.run('S.msg'), 'lead would run: callboard ack demo.1 --as lead · to take it back: :take demo.1');
  assert.equal(p.run('S.out'), 'lead\'s latest statuses on demo.1, newest first:\n  "drafting the PR body" (1m ago)\n  "reading the thread" (9m ago)');
  assert.equal(p.sent.length, 0, 'a only shows');
  p.run("runCommand(':take');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'take', args: ['demo.1'] });
  // A task with more than one held item is taken back by the item's key.
  p.run("S.focus = 2; runCommand(':take');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'take', args: ['converged:demo.3:1'] });
  p.run("runCommand(':take demo.2');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'take', args: ['demo.2'] });
  // Outside the delegated view, :take needs a name: the command line stays open for it.
  p.run("runCommand(':attention'); S.focus = 0; runCommand(':take');");
  assert.equal(p.sent.length, 3);
  assert.equal(p.run('S.cmd'), 'take ');
  assert.match(String(p.run('S.cmdHint')), /^name the item, or focus one in the delegated view \(:6\) \(Tab completes\)$/);
});

test('a on a [round-changed] item puts :ack for its task on the command line', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [item('round-changed', 'round-changed:E7', 'demo.1', 'ack demo.1')] })};`);
  p.run("runCommand(':attention'); S.focus = 0; key('a');");
  assert.equal(p.run('S.cmd'), 'ack demo.1');
});

// ---------------------------------------------------------------- new tasks from the repositories view

const NO_PRS = (note: string) => ({ yours: { status: 'unavailable', note, prs: [] }, review: { status: 'unavailable', note, prs: [] } });
const repoView = (key: string, o: Record<string, unknown> = {}) => ({
  key, path: `/w/${key}`, name: key, remote: null, initiatives: ['demo'], bridge: 3, tasks: [], worktrees: [], sessions: [],
  primary: { branch: 'main', dirty: 0, paths: [], warning: null, error: null }, prs: NO_PRS('no remote'),
  defaultBranch: 'main', quiet: false, ...o,
});
const NEW_BOARD = {
  ...BOARD,
  streams: [
    { ...BOARD.streams[0], quiet: false },
    { id: 'ops', name: 'Ops', client: 'acme', goal: '', progress: '', delivery: false, scope: [], tasks: [], quiet: true },
  ],
  tasks: BOARD.tasks.map((t) => ({ ...t, ownTitle: t.title, brief: null })),
  repos: [repoView('app'), repoView('lib', { initiatives: ['demo', 'ops'] }), repoView('old', { quiet: true, initiatives: [] })],
  templates: [
    { name: 'pair', shape: 'pair', roles: 'author claude, reviewer codex', labels: ['author', 'reviewer'], docs: false },
    { name: 'solo', shape: 'solo', roles: 'worker claude', labels: ['worker'], docs: false },
    { name: 'docs', shape: 'pair', roles: 'author codex, editor (reviewer) claude', labels: ['author', 'editor'], docs: true },
  ],
  clients: [{ name: 'acme', profiles: [{ harness: 'claude', profile: '/p/claude' }, { harness: 'codex', profile: '/p/codex' }] }],
};

/** A page on the repositories view; /api/branch answers from `taken` (branch → where it exists), /api/repos from `hits`. */
function withRepos(o: { taken?: Record<string, string>; hits?: unknown[]; board?: unknown; storage?: Store; tab?: Store; reload?: boolean } = {}) {
  const asked: string[] = [];
  const p = loadPage({
    storage: o.storage, tab: o.tab,
    fetch: (url) => {
      asked.push(url);
      const u = new URL(url, 'http://x');
      let body: unknown = { ok: false, error: 'no' };
      if (u.pathname === '/api/branch') {
        const name = u.searchParams.get('name') || (u.searchParams.get('taskname') || '').toLowerCase().split(/\W+/).filter(Boolean).slice(0, 4).join('-')
          || (u.searchParams.get('title') || '').toLowerCase().split(/\W+/).filter(Boolean).slice(0, 3).join('-') || 'demo-3';
        body = { ok: true, name, suggested: !u.searchParams.get('name'), valid: !name.startsWith('-'), where: o.taken?.[name] ?? null, remoteChecked: true };
      } else if (u.pathname === '/api/repos') {
        const q = u.searchParams.get('q') ?? '';
        body = { ok: true, roots: ['/w'], results: (o.hits ?? []).filter((h) => (h as { name: string }).name.includes(q)) };
      }
      return Promise.resolve({ json: () => Promise.resolve(body) });
    },
  });
  if (!o.reload) p.run(`B = ${JSON.stringify(o.board ?? NEW_BOARD)}; S.mode = 'repos';`);
  // task add prints the ID it made and what the task is shown as, as the CLI does; plan prints the plan.
  p.run(`const flag = (args, k) => (args.find((a) => a.startsWith('--' + k + '=')) || '').slice(k.length + 3);
  runAction = (cmd, args) => { capture(cmd, args); return Promise.resolve(
    cmd === 'task' && args[0] === 'add' ? { ok: true, output: 'task demo.3 added in /w/app (branch ' + flag(args, 'branch') + '; review bridge v3)\\ndemo.3 shows as "' + (flag(args, 'name') || flag(args, 'title') || flag(args, 'branch')) + '" beside its ID' }
    : cmd === 'plan' ? { ok: true, output: 'Launch plan for demo.3\\nAUTHOR  demo.3.author  [planned]\\n  workspace profile   /p/claude' }
    : { ok: true, output: 'done' }); };`);
  // A page loaded again: its place comes back with the first board.
  if (o.reload && o.board !== null) apply(p, o.board ?? NEW_BOARD);
  return Object.assign(p, { asked });
}

const setField = (p: Page, name: string, value: string) => p.run(`DLG.fields.${name}.value = ${JSON.stringify(value)};`);

test('quiet repositories fold into one pane at the end, and zo shows them', () => {
  const p = withRepos();
  p.run('render();');
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['repo:app', 'repo:lib', 'fold:repos']);
  assert.match(p.panes()[2]!.text, /1 quiet repository/);
  p.run("S.focus = 2; key('z'); key('o');");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['repo:app', 'repo:lib', 'repo:old']);
  p.run("key('z'); key('c');");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['repo:app', 'repo:lib', 'fold:repos']);
  // A repository unfolds by itself once it has a task: the board stops calling it quiet.
  p.run("B.repos[2].quiet = false; render();");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['repo:app', 'repo:lib', 'repo:old']);
});

test('a repository pane shows your pull requests and those you review in two sections, each with its count, state, and cut', () => {
  const pr = (number: number, o: Record<string, unknown> = {}) => ({ number, title: `PR ${number}`, branch: `b${number}`, draft: false, ci: 'passing', url: `https://github.com/o/r/pull/${number}`, task: null, ...o });
  const more = 'https://github.com/o/r/pulls?q=is%3Apr%20is%3Aopen%20author%3A%40me';
  const board = (prs: unknown) => ({ ...NEW_BOARD, repos: [repoView('app', { prs })] });
  const p = withRepos({ board: board({
    yours: { status: 'ok', note: 'from gh 3s ago', prs: [pr(7, { task: 'demo.1' }), pr(5, { draft: true })], more: [more] },
    review: { status: 'error', note: 'gh pr list failed: HTTP 502', prs: [] },
  }) });
  p.run('render();');
  const text = p.panes()[0]!.text;
  assert.match(text, /yours \(2\+\)from gh 3s ago#7PR 7 · b7 · demo\.1 · CI passing#5PR 5 · b5 · draft · CI passingshowing 2; more on GitHub: the search/);
  assert.match(text, /to reviewgh pr list failed: HTTP 502/);
  const links = p.panes()[0]!.all().filter((x) => x.tagName === 'A').map((x) => x.attrs['href']);
  assert.ok(links.includes(more), links.join(' '));
  assert.ok(p.panes()[0]!.all().some((x) => x.className === 'bad' && x.text === 'gh pr list failed: HTTP 502'));

  // Empty, and loading: each section says so by itself.
  p.run(`B = ${JSON.stringify(board({ yours: { status: 'ok', note: 'no open PRs of yours (from gh 1s ago)', prs: [] }, review: { status: 'loading', note: 'asking gh', prs: [] } }))}; render();`);
  assert.match(p.panes()[0]!.text, /yours \(0\)no open PRs of yours \(from gh 1s ago\)to reviewasking gh/);
  // No GitHub remote: one line for both.
  p.run(`B = ${JSON.stringify(board(NO_PRS('github.com is not where origin is')))}; render();`);
  assert.match(p.panes()[0]!.text, /pull requestsgithub\.com is not where origin is/);
  assert.doesNotMatch(p.panes()[0]!.text, /yours|to review/);
});

test('n on a repository opens the new-task form; it refuses a missing brief and a branch that exists, then adds, plans, and starts', async () => {
  const p = withRepos({ taken: { 'adds-the-form': 'on origin' } });
  p.run("render(); S.focus = 0; key('n');");
  await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'new');
  // No brief yet: nothing to render, so the brief is the text box to write it in.
  assert.equal(p.run('DLG.fields.brief.view()'), 'edit');
  assert.equal(p.run('DLG.fields.ini.value'), 'demo', 'the one initiative that uses the repository is chosen');
  assert.match(p.byId('dialog').text, /Its sessions run as workspace acme, under: claude \/p\/claude, codex \/p\/codex/);
  assert.equal(p.run('DLG.fields.base.value'), 'main');
  assert.equal(p.run('DLG.fields.tpl.value'), 'pair');
  setField(p, 'title', 'Adds the form');
  await p.run('DLG.checkBranch()');
  assert.equal(p.run('DLG.fields.branch.value'), 'adds-the-form', 'named from the title');

  // No brief: nothing runs.
  await p.run('DLG.submit()');
  assert.equal(p.run('DLG.err.textContent'), 'Write the brief: the author reads only the brief, the title, and the files it names.');
  assert.equal(p.sent.length, 0);
  // A branch that exists: nothing runs.
  p.run("DLG.fields.brief.set('Build the form.');");
  await p.run('DLG.submit()');
  assert.match(String(p.run('DLG.err.textContent')), /^adds-the-form already exists on origin: name a new branch/);
  assert.equal(p.sent.length, 0);

  // A free name, typed: task add, then plan, then the plan and the three choices.
  p.run("DLG.fields.branch.value = 'adds-the-form-2'; DLG.NT.branchEdited = true;");
  p.run("DLG.fields.after.value = 'demo.1';");
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent, [
    { cmd: 'task', args: ['add', 'demo', '--repo=/w/app', '--branch=adds-the-form-2', '--base=main', '--template=pair', '--hold=yes', '--brief=Build the form.', '--title=Adds the form', '--after=demo.1'] },
    { cmd: 'plan', args: ['demo.3', '--template=pair'] },
  ]);
  assert.equal(p.run('DLG.kind'), 'plan');
  const text = p.byId('dialog').text;
  assert.match(text, /demo\.3 Adds the form added · review the launch plan/, 'named from task add\'s reply, before the board has the task');
  assert.match(text, /workspace profile {3}\/p\/claude/);
  assert.match(text, /Until you choose, it is held, so no delegate starts it\. Queue releases it \(callboard task unhold\), planned and waiting for demo\.1, then \[ready\] once demo\.1 closes or merges: start it with :start demo\.3, or a delegate with ready may/);
  assert.match(text, /Hold leaves it planned and held: not \[ready\], and no delegate starts it, until you release it with :unhold demo\.3/);
  // Start now runs callboard start, through the action list.
  const start = p.byId('dialog').all().find((e) => e.tagName === 'BUTTON' && e.text === 'Start now')!;
  start.fire('click');
  await settle(); await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'start', args: ['demo.3'] });
  assert.equal(p.run('DLG'), null);
  assert.equal(p.run('S.msg'), 'started demo.3');
});

test('the task is added held; Queue releases it through task unhold, Hold leaves it held, and Discard removes it through task discard', async () => {
  for (const how of ['Queue', 'Hold', 'Discard']) {
    const p = withRepos();
    p.run("render(); S.focus = 0; key('n');");
    await settle();
    p.run("DLG.fields.brief.set('Do it.'); DLG.fields.branch.value = 'b1'; DLG.NT.branchEdited = true;");
    await p.run('DLG.submit()');
    p.byId('dialog').all().find((e) => e.tagName === 'BUTTON' && e.text === how)!.fire('click');
    await settle(); await settle();
    assert.equal(p.run('DLG'), null);
    assert.ok((p.sent[0]!.args as string[]).includes('--hold=yes'), 'added held, so no delegate starts it while you read the plan');
    if (how === 'Queue') {
      assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['unhold', 'demo.3'] });
      assert.equal(p.run('S.msg'), 'demo.3 planned and queued, [ready]: :start demo.3 starts it, or a delegate with ready may. :hold demo.3 keeps it back');
    } else if (how === 'Hold') {
      assert.equal(p.sent.length, 2, 'nothing after the plan: it is already held');
      assert.equal(p.run('S.msg'), 'demo.3 planned and held: :unhold demo.3 releases it');
    } else {
      assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['discard', 'demo.3'] });
      assert.equal(p.run('S.msg'), 'discarded demo.3');
    }
  }
});

test('a repository used by two workspaces\' initiatives makes you pick, showing the profiles each binds; a new initiative names its workspace', async () => {
  const board = {
    ...NEW_BOARD,
    streams: [NEW_BOARD.streams[0], { ...NEW_BOARD.streams[1], client: 'globex' }],
    clients: [...NEW_BOARD.clients, { name: 'globex', profiles: [{ harness: 'claude', profile: '/g/claude' }] }],
  };
  const p = withRepos({ board });
  p.run("render(); S.focus = 1; key('n');");
  await settle();
  assert.equal(p.run('DLG.fields.ini.value'), '', 'nothing is chosen for you');
  const opts = (p.run('DLG.fields.ini.children.map((o) => o.text).join("|")') as string).split('|');
  assert.deepEqual(opts, [
    'choose: the initiative decides the workspace and its profiles',
    'demo · Demo · workspace acme (claude /p/claude, codex /p/codex)',
    'ops · Ops · workspace globex (claude /g/claude)',
    'a new initiative…',
  ]);
  p.run("DLG.fields.brief.set('x'); DLG.fields.branch.value = 'b'; DLG.NT.branchEdited = true;");
  await p.run('DLG.submit()');
  assert.equal(p.run('DLG.err.textContent'), 'Choose the initiative: it decides the workspace, and so the profiles the sessions run under.');
  // A new initiative: its workspace, then task add in it.
  p.run("DLG.fields.ini.value = '+new'; DLG.fields.newId.value = 'hub'; DLG.fields.newName.value = 'Hub';");
  await p.run('DLG.submit()');
  assert.equal(p.run('DLG.err.textContent'), 'Choose the new initiative\'s workspace: its profiles run the sessions.');
  p.run("DLG.fields.newWorkspace.value = 'globex';");
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent[0], { cmd: 'initiative', args: ['add', 'hub', '--workspace=globex', '--name=Hub', '--repo=/w/lib'] });
  assert.equal(p.sent[1]!.args[1], 'hub');
});

test('a new-task draft saved before workspaces were called that keeps the workspace it chose', async () => {
  const board = {
    ...NEW_BOARD,
    streams: [NEW_BOARD.streams[0], { ...NEW_BOARD.streams[1], client: 'globex' }],
    clients: [...NEW_BOARD.clients, { name: 'globex', profiles: [{ harness: 'claude', profile: '/g/claude' }] }],
  };
  const store = memoryStore();
  // The earlier page kept the new initiative's workspace as newClient.
  store.setItem('callboard.new./w/lib.form', JSON.stringify({ ini: '+new', newId: 'hub', newName: 'Hub', newGoal: '', newClient: 'globex' }));
  const p = withRepos({ board, storage: store });
  p.run("render(); S.focus = 1; key('n');");
  await settle();
  assert.deepEqual([p.run('DLG.fields.ini.value'), p.run('DLG.fields.newWorkspace.value')], ['+new', 'globex']);
});

test('the form keeps its draft across a reload, and drops it once the task is added', async () => {
  const store = memoryStore();
  const p = withRepos({ storage: store });
  p.run("render(); S.focus = 0; key('n');");
  await settle();
  p.run("DLG.fields.brief.area.value = 'Half a brief'; DLG.fields.brief.area.fire('input'); DLG.fields.title.value = 'A title'; DLG.fields.title.fire('input'); closeDialog();");
  const q = withRepos({ storage: store });
  q.run("render(); S.focus = 0; key('n');");
  await settle();
  assert.equal(q.run('DLG.fields.brief.value()'), 'Half a brief');
  assert.equal(q.run('DLG.fields.title.value'), 'A title');
  q.run("DLG.fields.branch.value = 'b'; DLG.NT.branchEdited = true;");
  await q.run('DLG.submit()');
  assert.equal([...store.data.keys()].filter((k) => k.startsWith('callboard.new.')).length, 0);
});

test(':brief edits a queued task\'s brief through task brief, and says where to go once it has started; :title edits the title', async () => {
  const board = {
    ...NEW_BOARD, streams: [{ ...NEW_BOARD.streams[0], tasks: ['demo.1', 'demo.2', 'demo.3'] }, NEW_BOARD.streams[1]],
    tasks: [...NEW_BOARD.tasks, { ...taskView('demo.3'), state: 'queued', sessions: [], ownTitle: '', title: 'b-demo.3', brief: 'Old brief.' }],
  };
  const p = withRepos({ board });
  p.run("runCommand(':brief demo.3');");
  assert.equal(p.run('DLG.kind'), 'brief');
  const save = () => p.byId('dialog').all().find((e) => e.tagName === 'BUTTON' && e.text === 'Save')!;
  save().fire('click');
  await settle();
  assert.match(p.byId('dialog').text, /Nothing changed\./);
  p.run("(() => { const a = $('dialog').children[0].all().find((x) => x.className === 'editor').children[1]; a.value = 'New brief.'; a.fire('input'); })();");
  save().fire('click');
  await settle(); await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['brief', 'demo.3', '--brief=New brief.'] });
  assert.equal(p.run('DLG'), null);
  // A started task's brief is the exchange's: it opens to read, from the server, with the advisor beside it.
  p.run("runCommand(':brief demo.1');");
  await settle(); await settle();
  assert.ok(p.fetched.some((u) => u === '/api/brief?task=demo.1'), 'read from the server');
  assert.equal(p.run('DLG'), null, 'not opened when the read fails');
  assert.match(String(p.run('S.msg')), /^E: /);
  // :title with text runs at once; without, it opens a box.
  p.run("runCommand(':title demo.1 Writes the draft');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['title', 'demo.1', 'Writes the draft'] });
  p.run("runCommand(':title demo.3');");
  assert.equal(p.run('DLG.kind'), 'title');
  // a on a queued task's pane opens its brief.
  p.run("closeDialog(); runCommand(':e demo'); render(); S.focus = 2; key('a');");
  assert.equal(p.run('DLG.kind'), 'brief');
});

test('/ searches repositories; space marks results, and n with a docs template writes to the first and tracks the rest', async () => {
  const hit = (name: string, o: Record<string, unknown> = {}) => ({ path: `/w/${name}`, name, initiatives: [], known: false, remote: null, there: true, bridge: 3, defaultBranch: 'main', prs: NO_PRS(''), ...o });
  const p = withRepos({ hits: [hit('guide'), hit('lib', { initiatives: [{ id: 'demo', client: 'acme', active: true }], known: true }), hit('tools')] });
  p.run("render(); key('/');");
  await settle(); await settle();
  assert.equal(p.run('S.searching'), true);
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['hit:/w/guide', 'hit:/w/lib', 'hit:/w/tools']);
  assert.match(p.panes()[1]!.text, /demo · workspace acme/);
  assert.ok(p.asked.includes('/api/repos?q='));
  // Enter leaves the bar for the results; space marks.
  p.run("S.searching = false; S.focus = 0; key(' '); S.focus = 2; key(' ');");
  assert.equal(p.run('S.search.marked.join(",")'), '/w/guide,/w/tools');
  p.run("key('n');");
  await settle();
  assert.equal(p.run('DLG.kind'), 'new');
  // No initiative uses /w/guide: every one in view is offered.
  assert.deepEqual((p.run('DLG.fields.ini.children.map((o) => o.attrs.value).join("|")') as string).split('|'), ['', 'demo', 'ops', '+new']);
  p.run("DLG.fields.tpl.value = 'docs'; DLG.fields.ini.value = 'demo'; DLG.fields.brief.set('Write the guide.'); DLG.fields.branch.value = 'guide'; DLG.NT.branchEdited = true;");
  assert.equal(p.run('DLG.fields.tracks.value()'), '/w/tools');
  await p.run('DLG.submit()');
  assert.equal(p.run('DLG.err.textContent'), 'A docs task names its readers: write at least one, with what they want to do.');
  p.run("DLG.fields.readers.set('Operators: run the tool');");
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent[0]!.args, ['add', 'demo', '--repo=/w/guide', '--branch=guide', '--base=main', '--template=docs', '--hold=yes', '--brief=Write the guide.', '--track=/w/tools', '--reader=Operators: run the tool']);
  assert.equal(p.sent.filter((x) => x.cmd === 'task').length, 1, 'one docs task');
  // Esc on the plan is Queue; then Esc closes the search.
  p.run("closeDialog(); key('Escape');");
  assert.equal(p.run('S.search'), null);
});

test('with a pair template, n on several marked results adds one task in each', async () => {
  const hit = (name: string) => ({ path: `/w/${name}`, name, initiatives: [{ id: 'demo', client: 'acme', active: true }], known: true, remote: null, there: true, bridge: 3, defaultBranch: name === 'b' ? 'trunk' : 'main', prs: NO_PRS('') });
  const p = withRepos({ hits: [hit('a'), hit('b')] });
  p.run("render(); key('/');");
  await settle(); await settle();
  p.run("S.searching = false; S.focus = 0; key(' '); S.focus = 1; key(' '); key('n');");
  await settle();
  p.run("DLG.fields.brief.set('Bump it.'); DLG.fields.branch.value = 'bump'; DLG.NT.branchEdited = true;");
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent.filter((x) => x.cmd === 'task').map((x) => [x.args[2], x.args[4]]), [['--repo=/w/a', '--base=main'], ['--repo=/w/b', '--base=trunk']]);
});

test('a session pane names its harness and state, not its profile', () => {
  const p = withBoard();
  p.run("runCommand(':e demo.1'); render();");
  assert.deepEqual(String(p.run('panesNow().slice(0, 2).map((x) => x.tag).join("|")')), 'fake · idle|fake · idle');
});

const agentRow = (id: string, o: Record<string, unknown> = {}) => ({
  id, task: id.split('.').slice(0, 2).join('.'), role: id.split('.')[2], label: id.split('.')[2], agent: `agent-${id}`, client: 'acme',
  harness: 'claude', model: 'claude-opus-5-5', effort: 'high', profile: '~/.claude', state: 'working', stateText: 'running/working',
  since: '2026-11-30T10:00:00Z', sinceAgo: '5m ago', background: null, context: { used: 42005, window: 200000, assumed: true, pct: 21 }, used: 74157,
  launchedAt: '2026-11-30T09:00:00Z', launchedAgo: '1h ago', lastAt: null, lastAgo: '', rss: 512 * 1024 ** 2, done: false, attach: null, standing: null, ...o,
});
const AGENTS = {
  sessions: [
    agentRow('demo.1.author', { state: 'background', stateText: 'running/idle · waiting on background work: npm run check, 3m 10s', context: { used: 180000, window: 200000, assumed: false, pct: 90 } }),
    agentRow('demo.1.reviewer', { harness: 'codex', model: 'gpt-6-astra', effort: 'default', profile: '~/.codex', state: 'permission', stateText: 'waiting for permission' }),
    agentRow('demo.2.author', { state: 'exited', stateText: 'exited', done: true }),
  ],
  hidden: 0, readAt: '2026-11-30T10:05:00Z', readAgo: '10s ago',
  profiles: [
    { harness: 'claude', profile: '~/.claude', path: '/h/.claude', clients: ['acme'], source: "measured by Callboard, not the provider's quota: Claude Code reports its limits to the status line only for a subscription, after a reply, and none has yet",
      reportedAt: null, reportedAgo: '', running: 1, windows: [{ key: 'last-5h', label: 'last 5 hours', usedPct: null, minutes: 300, resetsAt: null, source: 'callboard', stale: false, resets: '', share: { total: 74157, tasks: [{ task: 'demo.1', tokens: 74157 }] } }] },
    { harness: 'codex', profile: '~/.codex', path: '/h/.codex', clients: ['acme'], source: 'reported by Codex in its session logs', reportedAt: '2026-11-30T10:00:00Z', reportedAgo: '5m ago', running: 1,
      windows: [{ key: 'codex:primary', label: 'weekly', usedPct: 32, minutes: 10080, resetsAt: '2026-12-04T00:00:00Z', source: 'provider', stale: false, resets: 'resets in 3d', share: { total: 0, tasks: [] } }] },
  ],
};

const testRun = (o: Record<string, unknown>) => ({
  pid: 100, state: 'waiting', workspace: 'acme', position: null, ahead: null, passing: 0, held: null, lane: null, coreMin: null, unlisted: false, movable: false, place: '', waitsFor: '', task: null, taskName: null, role: null, dir: null, commit: null, kind: 'full suite',
  forMs: 120_000, waitedMs: null, why: null, leftMs: null, usualMs: null, first: null, ...o,
});
const TESTS = {
  runs: [
    testRun({ pid: 0, state: 'running', unlisted: true, kind: 'it holds the quick place' }),
    testRun({ pid: 101, state: 'running', task: 'demo.1', taskName: 'demo.1', role: 'reviewer', commit: 'abcdef1234567', forMs: 300_000, leftMs: 600_000, usualMs: 900_000 }),
    testRun({ pid: 105, position: 1, ahead: 0, lane: 'fast', coreMin: 22.04, usualMs: 300_000, place: 'next, once the quick run in progress ends', task: 'demo.1', taskName: 'demo.1', role: 'author', kind: 'quick check' }),
    testRun({ pid: 102, lane: 'slow', coreMin: 37.6, position: 1, ahead: 0, place: 'next, once the machine has room', task: 'demo.2', taskName: 'demo.2', role: 'author', why: 'at most 1 at once (CALLBOARD_TEST_SLOTS)', waitsFor: 'full suite (not of this workspace), about 8m left', first: { by: 'claude-lead', at: 1 } }),
    testRun({ pid: 103, lane: 'slow', position: 2, ahead: 1, movable: true, place: 'after 1 run', task: 'demo.1', taskName: 'demo.1', role: 'author', kind: '2 files named', why: '1 earlier run waiting first' }),
    testRun({ pid: 104, state: 'quick', task: 'demo.1', taskName: 'demo.1', role: 'author', kind: 'quick check' }),
  ],
  counts: { running: 3, fast: 1, slow: 4, quick: 1 }, others: { running: 1, waiting: 2, quick: 0 }, load: '', newWaitMs: 1_800_000, pending: [],
};

test('the agents view lists the test queue, and a waiting run\'s first button, or :tests first, moves it to the head', () => {
  const p = withBoard();
  p.run(`B.agents = ${JSON.stringify(AGENTS)}; B.tests = ${JSON.stringify(TESTS)};`);
  p.run("runCommand(':agents'); render();");
  const pane = p.panes().find((e) => e.dataset['key'] === 'agents:tests')!;
  assert.ok(pane, 'a test queue pane');
  assert.match(pane.text, /test queue3 running \(1 not of this workspace\) · 5 waiting \(2 not of this workspace\) · 1 outside/);
  assert.match(pane.text, /running \(2 of 3\)a run in a sandbox, not listed: it holds the quick place.*demo\.1 reviewer: full suite at abcdef12, running 5m, about 10m left/);
  assert.match(pane.text, /waiting in the fast lane, in order \(1\)1\. demo\.1 author: quick check, waiting 2m, about 22 core-minutes, usually 5m · next, once the quick run in progress ends/);
  assert.match(pane.text, /waiting in the slow lane, in order \(2\)1\. demo\.2 author: full suite, waiting 2m, about 37\.6 core-minutes · next, once the machine has room · moved first by claude-lead/);
  assert.match(pane.text, /pid 102 · why: at most 1 at once \(CALLBOARD_TEST_SLOTS\); in progress: full suite \(not of this workspace\), about 8m left/);
  assert.match(pane.text, /2\. demo\.1 author: 2 files named, waiting 2m · after 1 run first/);
  assert.match(pane.text, /outside the queue, by an older test runner \(1\)demo\.1 author: quick check/);
  assert.match(pane.text, /Not of this workspace, so not listed: 1 running, 2 waiting\./);
  assert.match(pane.text, /A new full run's wait: about 30m\./);
  // With none of the workspace's in progress, it does not say that nothing runs.
  const alone = withBoard();
  alone.run(`B.agents = ${JSON.stringify(AGENTS)}; B.tests = ${JSON.stringify({ ...TESTS, runs: [], counts: { running: 1, fast: 0, slow: 0, quick: 0 }, others: { running: 1, waiting: 0, quick: 0 } })};`);
  alone.run("runCommand(':agents'); render();");
  const theirs = alone.panes().find((e) => e.dataset['key'] === 'agents:tests')!;
  assert.match(theirs.text, /test queue1 running \(not of this workspace\) · 0 waiting/);
  assert.doesNotMatch(theirs.text, /No run in progress/);
  const buttons = pane.all().filter((e) => e.tagName === 'BUTTON' && e.text === 'first');
  assert.equal(buttons.length, 1, 'only a run that a run goes before has one');
  buttons[0]!.fire('click', { stopPropagation: () => {} });
  assert.deepEqual(p.sent.at(-1), { cmd: 'tests', args: ['first', '103'] });
  p.run("runCommand(':tests first demo.2 --undo');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'tests', args: ['first', 'demo.2', '--undo'] });
  p.run("runCommand(':tests last demo.2');");
  assert.match(String(p.run('S.msg')), /^E471: :tests first TASK\|PID \[--undo\]/);
});

test('a PR in the merge line says how it stands in the workstream row and the task pane, and the first button, or :merge first, moves it', () => {
  const p = loadPage();
  const merge = (place: number, kind: string, text: string) => ({ state: 'converged', word: 'to merge', next: 'yours: merge', merge: { place, kind, text } });
  const tasks = [
    { ...taskView('demo.1'), ...merge(1, 'next', 'merging next · CI on current main') },
    { ...taskView('demo.2'), ...merge(2, 'behind', 'behind #1 · stacked on it') },
    { ...taskView('demo.3'), merge: null, state: 'converged', word: 'converged', next: 'yours: read the PR text' },
  ];
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [], streams: [{ ...BOARD.streams[0]!, tasks: ['demo.1', 'demo.2', 'demo.3'] }], tasks })};`);
  p.run("runCommand(':streams'); render();");
  const rows = p.panes()[0]!.text;
  assert.match(rows, /to merge.*merging next · CI on current main.*to merge.*behind #1 · stacked on it.*converged.*yours: read the PR text/);
  const firstOf = (id: string) => {
    const pane = p.panes().find((e) => e.dataset['key'] === `task:${id}`)!;
    return { text: pane.text, buttons: pane.all().filter((e) => e.tagName === 'BUTTON' && e.text === 'first') };
  };
  p.run("S.level = 1; S.stream = 'demo'; render();");
  const top = firstOf('demo.1');
  assert.match(top.text, /merging next · CI on current main/);
  assert.equal(top.buttons.length, 0, 'the first one has nowhere to go');
  const second = firstOf('demo.2');
  assert.match(second.text, /behind #1 · stacked on it/);
  assert.equal(second.buttons.length, 1);
  second.buttons[0]!.fire('click', { stopPropagation: () => {} });
  assert.deepEqual(p.sent.at(-1), { cmd: 'merge', args: ['first', 'demo.2'] });
  p.run("runCommand(':merge first demo.1');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'merge', args: ['first', 'demo.1'] });
  p.run("runCommand(':merge last demo.1');");
  assert.match(String(p.run('S.msg')), /^E471: :merge first \[TASK\]/);
  assert.deepEqual(Array.from(p.run("names('merge', ['merge', 'first', ''])") as string[]), ['demo.1', 'demo.2']);
});

test('the agents view: a row per running session, the ended left out until :agents all, and a pane per profile', () => {
  const p = withBoard();
  p.run(`B.agents = ${JSON.stringify(AGENTS)};`);
  p.run("runCommand(':agents'); render();");
  assert.equal(p.run('S.mode'), 'agents');
  const panes = p.panes();
  assert.deepEqual(panes.map((e) => e.dataset['key']), ['agents:sessions', 'agents:usage', 'agents:profile:claude:/h/.claude', 'agents:profile:codex:/h/.codex']);
  const table = panes[0]!.text;
  assert.match(table, /demo\.1 author.*claude · claude-opus-5-5effort high~\/\.claude.*running\/idle · waiting on background work: npm run check, 3m 10s/);
  assert.match(table, /180k \/ 200k · 90%/);
  assert.match(table, /demo\.1 reviewer.*codex · gpt-6-astraeffort default~\/\.codex.*waiting for permission/);
  assert.doesNotMatch(table, /demo\.2/, 'an exited session is left out');
  assert.match(table, /1 ended session not shown: :agents all lists them\./);
  assert.match(panes[2]!.text, /measured by Callboard, not the provider's quota/);
  assert.match(panes[2]!.text, /Callboard: 74k tokens · demo\.1 74k/);
  assert.match(panes[3]!.text, /weekly32% used · resets in 3d/);
  assert.equal(p.byId('tabs').children[2]!.text, ':3 agents (2)');

  p.run("runCommand(':agents all'); render();");
  assert.match(p.panes()[0]!.text, /demo\.2 author/);
  p.run("runCommand(':sort state'); render();");
  assert.match(p.panes()[0]!.text, /reviewer[\s\S]*demo\.1 author[\s\S]*demo\.2 author/, 'waiting for permission first, exited last');
  p.run("runCommand(':filter profile=~/.codex'); render();");
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['agents:sessions', 'agents:usage', 'agents:profile:codex:/h/.codex']);
  assert.doesNotMatch(p.panes()[0]!.text, /demo\.1 author/);
  p.run("runCommand(':filter state=idle'); render();");
  assert.match(p.panes()[0]!.text, /demo\.1 author/, 'idle also matches idle on background work');
  p.run("runCommand(':filter state=asleep');");
  assert.match(String(p.run('S.msg')), /^E475: state is one of working, idle/);
  p.run("runCommand(':filter'); runCommand(':sort size');");
  assert.match(String(p.run('S.msg')), /^E475: :sort takes task\|state\|profile\|context\|age/);
  assert.equal(p.run('focusedTask()'), null, 'no command acts on a task from here unless it names one');
  assert.equal(p.sent.length, 0);
});

/** The standing sessions, as the agents view gets them: two advisors, the memory-maker, the writer, an advisor with no session, and a closed task's. */
const STANDING = {
  ...AGENTS,
  sessions: [
    agentRow('demo.1.author'),
    agentRow('advisor-acme-1.advisor', { task: 'advisor-acme-1', role: 'advisor', label: 'advisor · demo.1', agent: 'claude-advisor', state: 'idle', stateText: 'running/idle', attach: 'tmux attach -t =cb-adv-1',
      standing: { kind: 'advisor', client: 'acme', task: 'demo.1', item: 'briefing:demo.1', doing: 'it is writing the briefing on demo.1', since: '2026-11-30T10:00:00Z', sinceAgo: '4m ago' } }),
    agentRow('advisor-acme-2.advisor', { task: 'advisor-acme-2', role: 'advisor', label: 'advisor · standby', agent: 'claude-advisor-2', state: 'idle', stateText: 'running/idle', attach: 'tmux attach -t =cb-adv-2',
      standing: { kind: 'standby', client: 'acme', since: '2026-11-30T09:00:00Z', sinceAgo: '1h ago', held: null } }),
    agentRow('advisor-acme-mm.advisor', { task: 'advisor-acme-mm', role: 'advisor', label: 'memory-maker', agent: 'claude-memory', attach: 'tmux attach -t =cb-mm',
      standing: { kind: 'memory-maker', client: 'acme', waiting: ['P4, from claude-advisor\'s own inference: add project [tests] the e2e tests use a fake harness. Because: the briefing on demo.1'],
        changes: ['2h ago: N2 added: Yao reads diffs first. Because: P3'], notes: 2, changeCount: 3 } }),
    agentRow('writer-acme.writer', { task: 'writer-acme', role: 'writer', label: 'writer', agent: 'claude-writer', attach: 'tmux attach -t =cb-writer', standing: { kind: 'writer', client: 'acme' } }),
    agentRow('advisor-acme-3.advisor', { task: 'advisor-acme-3', role: 'advisor', label: 'advisor', agent: 'claude-advisor-3', state: 'exited', stateText: 'exited', done: true }),
    agentRow('demo.9.author', { state: 'exited', stateText: 'exited', done: true }),
  ],
};
const WRITER = {
  client: 'acme', on: true, agent: 'claude-writer', session: 'claude-writer (writer-acme.writer): L9 started, idle, with no input; attach: tmux attach -t =cb-writer', live: true,
  queue: [{ id: 'W2', kind: 'request', status: 'tasked', line: 'W2 your request "the lanes guide", 2026-11-30 09:00: started demo.2 (agent review)', idea: null, task: 'demo.2', stage: 'agent review', reason: null, at: '' }],
  decided: [{ id: 'W1', kind: 'idea', status: 'tasked', line: 'W1 idea I3 "the setup page", 2026-11-29 09:00: started demo.0', idea: 'I3', task: 'demo.0', stage: 'merged', reason: null, at: '' }],
  started: [
    { id: 'W1', kind: 'idea', status: 'tasked', line: '', idea: 'I3', task: 'demo.0', stage: 'merged', reason: null, at: '' },
    { id: 'W2', kind: 'request', status: 'tasked', line: '', idea: null, task: 'demo.2', stage: 'agent review', reason: null, at: '' },
  ],
  tracked: [], notes: 1,
};
const agentTrs = (p: Page) => p.panes()[0]!.all().filter((e) => e.tagName === 'TR' && e.className.split(' ').includes('agent'));
const ev = () => ({ stopPropagation: () => {}, preventDefault: () => {} });

test('the agents view: a row of an advisor, the memory-maker, or the writer opens its pane; an ordinary task\'s row opens the task', () => {
  const p = withBoard();
  p.run(`B.agents = ${JSON.stringify(STANDING)}; B.writers = [${JSON.stringify(WRITER)}];`);
  p.run("runCommand(':agents all'); render();");
  const titles = agentTrs(p).map((e) => e.attrs['title']);
  // Sorted by task: the advisors' tasks, then demo.1 and demo.9, then the writer's.
  assert.deepEqual(titles, [
    'A click, or Enter, opens this advisor\'s pane: the task it serves, what it does there, since when, and how to attach; in a terminal: tmux attach -t =cb-adv-1',
    'A click, or Enter, opens this advisor\'s pane: on standby since when, and how to attach; in a terminal: tmux attach -t =cb-adv-2',
    'This advisor has no session now: a click says how to see the pool',
    'A click, or Enter, opens the memory-maker\'s pane: the proposals waiting for it, the last changes it made, and the memory; in a terminal: tmux attach -t =cb-mm',
    'A click, or Enter, opens demo.1',
    'demo.9 is closed: there is nothing to open',
    'A click, or Enter, moves to the writer\'s pane: its queue, the docs tasks it started, and how to attach; in a terminal: tmux attach -t =cb-writer',
  ]);
  const rowOf = (taskId: string) => agentTrs(p).find((e) => e.text.startsWith(`${taskId} `))!;

  // An advisor serving a task: the task (a link), what it does, since when, and how to attach.
  rowOf('advisor-acme-1').fire('click', ev());
  let keys = p.panes().map((e) => e.dataset['key']);
  assert.deepEqual(keys.slice(0, 3), ['agents:sessions', 'agents:session:advisor-acme-1.advisor', 'agents:usage']);
  assert.equal(p.run('S.focus'), 1, 'the pane opened is focused');
  let pane = p.panes()[1]!.text;
  assert.match(pane, /claude-advisor · advisor · acme/);
  assert.match(pane, /servesdemo\.1/);
  assert.match(pane, /doingit is writing the briefing on demo\.1/);
  assert.match(pane, /since4m ago/);
  assert.match(pane, /attachtmux attach -t =cb-adv-1/);
  // b reads the task it serves with the advisor beside it; a opens the task.
  assert.equal(p.run('focusedPane().asks'), 'demo.1');
  p.run("key('a');");
  assert.deepEqual([p.run('S.mode'), p.run('S.task'), p.run('S.level')], ['streams', 'demo.1', 2]);

  // :usage, with the advisor's pane open, focuses the usage pane, and Enter zooms into it; leaving the zoom focuses it again.
  p.run("runCommand(':agents'); render(); runCommand(':usage'); render();");
  assert.equal(p.panes()[Number(p.run('S.focus'))]!.dataset['key'], 'agents:usage');
  p.run("key('Enter');");
  assert.equal(p.run('S.level'), 1, 'zoomed into the usage pane');
  p.run("S.use.steps = []; key('Escape');");
  assert.deepEqual([p.run('S.level'), p.panes()[Number(p.run('S.focus'))]!.dataset['key']], [0, 'agents:usage']);

  // From the sessions pane, by keys alone: j picks the next row (the advisor on standby), and Enter opens its pane.
  p.run("runCommand(':agents'); render();");
  assert.equal(p.run('focusedPane().key'), 'agents:sessions');
  assert.match(agentTrs(p).find((e) => e.className.includes('pick'))!.text, /^advisor-acme-1 /, 'the row clicked last is picked');
  p.run("key('j');");
  assert.match(agentTrs(p).find((e) => e.className.includes('pick'))!.text, /^advisor-acme-2 /);
  p.run("key('Enter');");
  pane = p.panes()[1]!.text;
  assert.equal(p.panes()[1]!.dataset['key'], 'agents:session:advisor-acme-2.advisor');
  assert.match(pane, /standbyits notes loaded, no case/);
  assert.match(pane, /since1h ago/);
  assert.match(pane, /attachtmux attach -t =cb-adv-2/);
  // Esc closes it, and the view is as it was.
  p.run("key('Escape');");
  keys = p.panes().map((e) => e.dataset['key']);
  assert.deepEqual(keys.slice(0, 2), ['agents:sessions', 'agents:usage']);
  assert.equal(p.run('S.focus'), 0);

  // The memory-maker: the proposals waiting, the last changes, a link to the memory.
  rowOf('advisor-acme-mm').fire('click', ev());
  pane = p.panes()[1]!.text;
  assert.match(pane, /claude-memory · memory-maker · acme/);
  assert.match(pane, /proposals waiting \(1\)P4, from claude-advisor's own inference/);
  assert.match(pane, /last changes \(1 of 3\)2h ago: N2 added/);
  assert.match(pane, /memory2 notes, each change with the proposals behind it/);
  assert.match(pane, /attachtmux attach -t =cb-mm/);
  assert.ok(p.panes()[1]!.all().some((e) => e.tagName === 'BUTTON' && e.text === '2 notes, each change with the proposals behind it'), 'the memory is a link');

  // The writer: its pane, already in the view, with the docs tasks it started.
  rowOf('writer-acme').fire('click', ev());
  const at = Number(p.run('S.focus'));
  assert.equal(p.panes()[at]!.dataset['key'], 'agents:writer:acme');
  assert.equal(p.run('S.ag.open'), null, 'the advisor pane before it closed');
  pane = p.panes()[at]!.text;
  assert.match(pane, /sessionclaude-writer \(writer-acme\.writer\).*attach: tmux attach -t =cb-writer/);
  assert.match(pane, /docs tasks it started \(2\)demo\.0 \(closed\) · merged · for W1demo\.2 · agent review · for W2/);

  // An advisor with no session, and a closed task's row, say so.
  rowOf('advisor-acme-3').fire('click', ev());
  assert.match(String(p.run('S.msg')), /^claude-advisor-3 has no session now: callboard advisor status --workspace acme shows the pool/);
  rowOf('demo.9').fire('click', ev());
  assert.equal(p.run('S.msg'), 'demo.9 is closed');
  // An ordinary task's row opens its task, as before.
  rowOf('demo.1').fire('click', ev());
  assert.deepEqual([p.run('S.mode'), p.run('S.task')], ['streams', 'demo.1']);
  assert.equal(p.sent.length, 0);
});

test('the agents view scrolls to the row j and k pick, and leaves the view to the pane Enter opens', (t) => {
  const p = withBoard();
  // 65 characters by 24 lines: the sessions and the writer's pane cannot both fit, so the panes scroll.
  p.run(`viewport = () => ({ width: 65, height: 24 }); B.agents = ${JSON.stringify(STANDING)}; B.writers = [${JSON.stringify(WRITER)}];`);
  p.run("runCommand(':agents all'); render();");
  assert.notEqual(p.run('L.scroll'), 'none', 'the panes scroll');
  El.scrolled = [];
  t.after(() => { El.scrolled = null; });
  // j moves the pick down to the writer's row, the last, and each move brings the row into view.
  for (let i = 0; i < 6; i++) p.run("key('j')");
  assert.ok(agentTrs(p).at(-1)!.className.split(' ').includes('pick'), 'the writer\'s row is picked');
  assert.ok(El.scrolled.length >= 6 && El.scrolled.every((s) => s === 'agent pick'), `j reveals the picked row: ${El.scrolled.join(', ')}`);
  // Enter moves to the writer's pane, which keeps the view: the sessions' row is not scrolled back.
  El.scrolled = [];
  p.run("key('Enter')");
  assert.equal(p.run('focusedPane().key'), 'agents:writer:acme');
  assert.deepEqual(El.scrolled, ['agents:writer:acme'], 'only the writer\'s pane is brought into view');
});

/** A usage group as /api/usage gives it. */
const usageRow = (keys: string[], cost: number, share: number | null, o: Record<string, unknown> = {}) => ({
  keys, calls: 2, tokens: 31252, byClass: {}, cost, costByClass: {}, unpriced: 0, turns: 0, hits: 0, coverage: null, value: cost, share,
  classes: cost ? 'cache write 1h 42% · cache read 32% · output 26%' : '', cells: [], ...o,
});
/** A report as /api/usage gives it: by phase, then role. */
const USAGE = {
  estimate: true, by: ['phase', 'role'], cols: null, colKeys: [], measure: 'cost', top: null, where: {}, skill: null, perSkill: false,
  since: '2026-11-23T12:00:00.000Z', until: null, client: null, pricesAsOf: '2026-11-30', readAt: '2026-11-30T10:05:00Z',
  total: usageRow([], 0.15, 1, { calls: 6, unpriced: 30400 }),
  rows: [usageRow(['implementation'], 0.019, 0.13), usageRow(['implementation', 'author'], 0.019, 0.13),
    usageRow(['follow-up'], 0, null, { unpriced: 30400 }), usageRow(['follow-up', 'reviewer'], 0, null, { unpriced: 30400 })],
  values: { role: ['author', 'reviewer'], phase: ['implementation', 'follow-up'] }, noPrice: ['gpt-6-astra-mini'], prices: [],
  profiles: [usageRow(['~/.claude'], 0.12, 0.8, { calls: 4 }), usageRow(['~/.codex'], 0.03, 0.2, { calls: 2, unpriced: 30400 })],
};
/** The same use by role, with token class across. */
const cell = (calls: number, cost: number) => usageRow([], cost, null, { calls, tokens: calls * 1000 });
const PIVOT = {
  ...USAGE, by: ['role'], cols: 'class', colKeys: ['input', 'output'],
  total: usageRow([], 0.15, 1, { calls: 6, cells: [cell(6, 0.05), cell(4, 0.1)] }),
  rows: [usageRow(['author'], 0.1, 0.66, { cells: [cell(4, 0.03), cell(3, 0.07)] }), usageRow(['reviewer'], 0.05, 0.33, { cells: [cell(2, 0.02), cell(1, 0.03)] })],
};

test('the agents view\'s usage pane: estimated cost and share by what :usage chooses, read again when the choice changes', async () => {
  const asked: string[] = [];
  const p = loadPage({ fetch: (url) => { asked.push(url); return Promise.resolve({ json: () => Promise.resolve(url.startsWith('/api/usage?') ? { ok: true, usage: USAGE } : { ok: false, error: 'no' }) }); } });
  p.run(`B = ${JSON.stringify(BOARD)}; B.agents = ${JSON.stringify(AGENTS)};`);
  p.run("runCommand(':agents'); render();");
  assert.deepEqual(asked, ['/api/usage?rows=task&measure=cost&since=7d'], 'cost by task over the last week at first');
  assert.match(p.panes()[1]!.text, /Reading the usage…/);
  await settle();
  p.run('render();');
  const pane = p.panes()[1]!;
  assert.match(pane.text, /usage and estimated costestimated cost by task · last 7d/);
  // The grand total is the pane's heading, the measure first, each profile's share under it, then a rule, then the table.
  const kids = pane.querySelector('.pane-body')!.children;
  const place = (c: string) => kids.findIndex((e) => e.className.split(' ').includes(c));
  assert.deepEqual([place('crumb'), place('use-total'), place('use-profiles'), place('sep'), kids.findIndex((e) => e.tagName === 'TABLE')], [0, 1, 2, 3, 4]);
  assert.equal(kids[1]!.text, 'est. cost ~$0.15 · 6 calls · 31k tokens (no price for 30k tokens)');
  assert.equal(p.run("useTotalText({ calls: 1, tokens: 42000, cost: 0, unpriced: 42000 }, 'cost').join('')"), 'no price · 1 call · 42k tokens', 'as callboard usage\'s title');
  assert.equal(p.run("useTotalText({ calls: 2, tokens: 50000, cost: 1, unpriced: 40000 }, 'cost').join('')"), 'est. cost ~$1.00 · 2 calls · 50k tokens (no price for 40k tokens)', 'a partly priced total says what its estimate leaves out');
  assert.equal(kids[1]!.children[0]!.attrs['title'], '30k tokens with no price are left out of this estimate', 'and its figure\'s tooltip, as the cost cell\'s');
  assert.equal(kids[2]!.text, 'by profile: ~/.claude ~$0.12 (80%) · ~/.codex ~$0.03 (20%)');
  assert.doesNotMatch(kids[4]!.text, /total/, 'no row named total in the table');
  assert.match(pane.text, /implementation 13%~\$0\.019231kcache write 1h 42% · cache read 32% · output 26%/);
  assert.match(pane.text, /reviewer —no price231k/, 'no price: no share and no cost, its tokens shown');
  assert.match(pane.text, /Costs are estimates from list prices per token class, not a bill/);
  assert.match(pane.text, /No price for gpt-6-astra-mini: their tokens show, with no cost\./);
  p.run('render();');
  assert.equal(asked.length, 1, 'not read again within 30 s for the same choice');

  p.run("runCommand(':usage by=phase,role since=30d per=week');");
  assert.equal(asked[1], '/api/usage?rows=week,phase,role&measure=cost&since=30d', 'by is rows; per puts the period first');
  assert.equal(p.run('S.focus'), 1, 'the usage pane in focus');
  assert.match(String(p.run('S.msg')), /^usage estimated cost by week, then phase, then role · last 30d/);
  p.run("runCommand(':usage rows=phase,size');");
  assert.match(String(p.run('S.msg')), /^E475: rows is one or more of task, initiative/);
  p.run("runCommand(':usage since=yesterday');");
  assert.match(String(p.run('S.msg')), /^E475: since is 1d, 7d, 30d, all/);
  p.run("runCommand(':usage rows=role cols=role');");
  assert.match(String(p.run('S.msg')), /^E475: role is in the rows and the columns/);
  p.run("runCommand(':usage measure=money');");
  assert.match(String(p.run('S.msg')), /^E475: measure is cost, tokens, calls, coverage/);
  // client, the name the workspace dimension had, chooses the same pivot.
  p.run("runCommand(':usage'); runCommand(':usage rows=workspace,role cols=model workspace=acme');");
  const now = p.run('JSON.stringify(S.use)');
  p.run("runCommand(':usage'); runCommand(':usage rows=client,role cols=client workspace=acme');");
  assert.match(String(p.run('S.msg')), /^E475: workspace is in the rows and the columns/);
  p.run("runCommand(':usage rows=client,role cols=model client=acme');");
  assert.equal(p.run('JSON.stringify(S.use)'), now);
  // Only a dimension's name is read that way: a value is kept as typed, and a workspace may be named client.
  p.run("runCommand(':usage'); runCommand(':usage workspace=client task=client,example');");
  assert.equal(p.run('JSON.stringify(S.use.steps)'), JSON.stringify([[['workspace', ['client']], ['task', ['client', 'example']]]]));
  await settle();
  p.run("runCommand(':usage');");
  assert.equal(asked.at(-1), '/api/usage?rows=task&measure=cost&since=7d', ':usage alone goes back to cost by task over the last 7 days');
  assert.equal(p.sent.length, 0);
});

test('the usage pane as a pivot: a column across, Enter zooms in, the cursor drills into a cell, and Esc or - backs out one filter at a time', async () => {
  const asked: string[] = [];
  const p = loadPage({ fetch: (url) => { asked.push(url); return Promise.resolve({ json: () => Promise.resolve({ ok: true, usage: url.includes('cols=class') ? PIVOT : USAGE }) }); } });
  p.run(`B = ${JSON.stringify(BOARD)}; B.agents = ${JSON.stringify(AGENTS)};`);
  p.run("runCommand(':usage rows=role cols=class'); render();");
  assert.equal(asked.at(-1), '/api/usage?rows=role&cols=class&measure=cost&since=7d');
  await settle();
  p.run('render();');
  assert.match(p.panes()[1]!.text, /inputoutputtotal/, 'the column values, then the total');
  // Across a column, the heading leads with the measure, and the table keeps its total row, set apart: bold, with a rule under it.
  assert.equal(p.panes()[1]!.querySelector('.use-total')!.text, 'est. cost ~$0.15 · 6 calls · 31k tokens');
  const trs = p.panes()[1]!.all().filter((e) => e.tagName === 'TR');
  assert.deepEqual(trs.map((e) => e.className), ['', 'use total', 'use', 'use'], 'the header, the total row, then the rows');
  assert.match(p.panes()[1]!.text, /author~\$0\.03~\$0\.07~\$0\.1/);
  assert.match(p.panes()[1]!.text, /Enter zooms in to drill down/);

  keydown(p, 'Enter');
  assert.deepEqual([p.run('S.level'), p.panes().map((e) => e.dataset['key'])], [1, ['agents:usage']], 'zoomed into the pane alone');
  assert.match(p.panes()[0]!.text, /j k rows · h l columns · Enter drills into the cell · Esc or - backs out/);
  const picked = () => p.panes()[0]!.all().filter((e) => e.tagName === 'TD' && /\bpick\b/.test(e.className)).map((e) => e.text);
  assert.deepEqual(picked(), ['~$0.05'], 'the total row\'s first column');
  keydown(p, 'j');
  keydown(p, 'l');
  keydown(p, 'l');
  assert.deepEqual(picked(), ['~$0.1'], 'author, the total column, last');
  keydown(p, 'l');
  assert.match(String(p.run('S.msg')), /this is the total, the last column/);
  keydown(p, 'h');
  keydown(p, 'h');
  keydown(p, 'h');
  assert.deepEqual(picked(), ['~$0.03'], 'author, input: h stops at the first column');
  keydown(p, 'Enter');
  assert.equal(asked.at(-1), '/api/usage?rows=role&cols=class&measure=cost&since=7d&where=role%3Dauthor&where=class%3Dinput', 'its row and column become filters');
  await settle();
  p.run('render();');
  assert.match(p.panes()[0]!.text, /all › role=author, class=input {2}\(Esc or - backs out\)/);
  assert.match(String(p.byId('crumbs').text), /agents › usage: estimated cost by role across class · last 7d · where role=author · class=input/);
  // A filter typed on the command line is a step too, and completes from the slice's values.
  assert.equal(p.run("complete('usage phase=fo')"), 'usage phase=follow-up ');
  assert.equal(p.run("complete('usage rows=role,ph')"), 'usage rows=role,phase ');
  assert.equal(p.run("complete('usage measure=cov')"), 'usage measure=coverage ');
  p.run("runCommand(':usage phase=review 1');");
  assert.match(asked.at(-1)!, /&where=phase%3Dreview%201$/, 'a word with no = continues the value');
  assert.equal(p.run('S.level'), 1, 'still zoomed in');
  keydown(p, '-');
  await settle();
  assert.match(asked.at(-1)!, /where=class%3Dinput$/, '- backs out the last filter');
  keydown(p, 'Escape');
  await settle();
  assert.equal(asked.at(-1), '/api/usage?rows=role&cols=class&measure=cost&since=7d', 'Esc backs out the drill');
  assert.equal(p.run('S.level'), 1);
  keydown(p, 'Escape');
  assert.deepEqual([p.run('S.level'), p.run('S.focus')], [0, 1], 'with no filter left, Esc leaves the zoom, the usage pane in focus');
  // The total row with the total column is the whole slice: nothing to drill into.
  keydown(p, 'Enter');
  keydown(p, 'l');
  keydown(p, 'l');
  keydown(p, 'Enter');
  assert.match(String(p.run('S.msg')), /the total is the whole slice already/);
  keydown(p, 'm');
  await settle();
  assert.match(asked.at(-1)!, /measure=tokens/, 'm changes the measure');
  keydown(p, 'r');
  assert.equal(p.run('S.cmd'), 'usage rows=role', 'r opens :usage to change the rows');
  p.run("runCommand(':usage clear');");
  assert.equal(p.run('S.use.steps.length'), 0);
  assert.equal(p.sent.length, 0);
});

test('the usage pane\'s total is its heading, the zoomed cursor\'s first row, and a task named total is a row like any other', async () => {
  const asked: string[] = [];
  const BY_TASK = { ...USAGE, by: ['task'], rows: [usageRow(['total'], 0.1, 0.66, { calls: 4 }), usageRow(['b.2'], 0.05, 0.33)] };
  const p = loadPage({ fetch: (url) => { asked.push(url); return Promise.resolve({ json: () => Promise.resolve({ ok: true, usage: BY_TASK }) }); } });
  p.run(`B = ${JSON.stringify(BOARD)}; B.agents = ${JSON.stringify(AGENTS)};`);
  p.run("runCommand(':usage'); render();");
  await settle();
  p.run('render();');
  const table = () => p.panes().find((e) => e.dataset['key'] === 'agents:usage')!.all().find((e) => e.tagName === 'TABLE')!;
  assert.match(table().text, /^share.*total 66%~\$0\.1431k/, 'the task named total, a row of the table under the heading');
  keydown(p, 'Enter');
  const heading = () => p.panes()[0]!.querySelector('.use-total')!;
  const picked = () => p.panes()[0]!.all().filter((e) => /\bpick\b/.test(e.className)).map((e) => e.text);
  assert.match(heading().className, /\bcur\b/, 'the cursor starts on the heading');
  assert.deepEqual(picked(), ['est. cost ~$0.15']);
  keydown(p, 'k');
  assert.match(String(p.run('S.msg')), /this is the first row/);
  keydown(p, 'Enter');
  assert.match(String(p.run('S.msg')), /the total is the whole slice already/, 'drilling into the heading, as into the total row before');
  keydown(p, 'j');
  assert.doesNotMatch(heading().className, /\bcur\b/);
  assert.deepEqual(picked(), ['~$0.1'], 'j moves to the task named total');
  keydown(p, 'Enter');
  assert.equal(asked.at(-1), '/api/usage?rows=task&measure=cost&since=7d&where=task%3Dtotal', 'which drills like any task');
});

test('a drill never widens the slice: a cell under an "other" row, or in an "other" column, is several values and is not drilled into', () => {
  const p = withBoard();
  const R = { by: ['task', 'model'], cols: 'class', colKeys: ['input', 'other'] };
  const line = (keys: string[]) => JSON.stringify({ row: { keys } });
  const filters = (keys: string[], col: number) => p.run(`JSON.stringify(cellFilters(${JSON.stringify(R)}, ${line(keys)}, ${col}))`);
  assert.equal(filters(['a.1', 'opus'], 0), '[["task",["a.1"]],["model",["opus"]],["class",["input"]]]');
  assert.equal(filters(['a.1', 'opus'], 2), '[["task",["a.1"]],["model",["opus"]]]', 'the total column adds no column filter');
  assert.equal(filters(['other', 'opus'], 0), 'null', 'under a folded task: model=opus alone would add the top task');
  assert.equal(filters(['a.1', 'opus'], 1), 'null', 'an "other" column: the row alone would add every class');
  assert.equal(filters([], 2), '[]', 'the total');
  p.run(`USE = { key: useKey(), read: Date.now(), error: null, report: ${JSON.stringify({ ...PIVOT, by: ['task'], rows: [usageRow(['other'], 0.1, 0.6, { cells: [cell(1, 0.1), cell(1, 0)] })] })} };`);
  p.run('usageDrill(1, 0);');
  assert.match(String(p.run('S.msg')), /"other" is several values: :usage top=none shows them/);
  assert.equal(p.run('S.use.steps.length'), 0);
});

test('a session pane says when an idle session waits on background work', () => {
  const p = withBoard();
  p.run("B.tasks[0].sessions[0].background = 'waiting on background work: npm run check, 3m 10s';");
  p.run("openTask('demo.1', 'streams'); render();");
  const pane = p.panes()[0]!;
  assert.match(pane.text, /idle · waiting on background work: npm run check, 3m 10s/);
});

// ---------------------------------------------------------------- ideas

const ideaView = (n: number, o: Record<string, unknown> = {}) => ({
  id: `I${n}`, n, client: 'acme', initiative: 'ops', title: `Idea ${n}`, labels: [], status: 'open', shown: 'open', progress: '',
  blockerKind: 'none', blockerRef: null, blocker: null, blockerLabel: '', firstDiscussed: '2026-11-01', source: null, proposedBy: null,
  dropReason: null, parent: null, children: [], tasks: [], brief: null, briefPath: null, hasBrief: false, updatedAt: 't0', answers: [], ...o,
});
/** In the board's order: proposed first, then newest first discussed. */
const IDEAS = [
  ideaView(5, { status: 'proposed', shown: 'proposed', proposedBy: 'fake-reviewer', title: 'Pages the list', firstDiscussed: '2026-11-29', source: 'proposed by fake-reviewer (reviewer on demo.1)', hasBrief: true }),
  ideaView(4, { shown: 'in progress', progress: '2 tasks: 1 merged, 1 running', title: 'Shows ideas in the console', labels: ['console', 'soon'], firstDiscussed: '2026-11-20',
    blockerKind: 'task', blockerRef: 'demo.2', blockerLabel: 'waits on demo.2', hasBrief: true, initiative: 'demo',
    tasks: [{ id: 'demo.1', title: 'Shows ideas in the console', name: 'Shows ideas', tagline: 'Shows ideas in the console', stage: 'merged', closed: true }, { id: 'demo.2', title: 'Filters the ideas', name: 'Filters', tagline: '', stage: 'running', closed: false }] }),
  ideaView(3, { title: 'Keeps ideas in Callboard', firstDiscussed: '2026-11-10', blockerKind: 'decision', blocker: 'which table', blockerLabel: 'needs you', briefPath: '/w/design.md', hasBrief: true, labels: ['soon'] }),
  ideaView(2, { status: 'done', shown: 'done', firstDiscussed: '2026-11-05' }),
  ideaView(1, { status: 'dropped', shown: 'dropped', dropReason: 'not needed', firstDiscussed: '2026-11-01' }),
];

/** A page on the ideas view; /api/idea answers with the brief, /api/branch as for the new-task form. */
function withIdeas(o: { storage?: Store; tab?: Store; reload?: boolean } = {}) {
  const board = { ...NEW_BOARD, ideas: IDEAS, counts: { ...NEW_BOARD.counts, proposed: 1 } };
  const p = withRepos({ ...o, board: o.reload ? null : board });
  const briefs: Record<string, string> = { I4: '# Ideas tab\n\n- a table\n- filters', I5: 'Page it.' };
  // The page's realm has no URL: the query is read with URLSearchParams.
  p.run(`fetch = (url) => { asked.push(url); const [path, query] = url.split('?'); const u = new URLSearchParams(query || ''); const id = u.get('id');
    const body = path === '/api/idea' ? { ok: true, idea: { ...(B.ideas || []).find((x) => x.id === id), brief: ${JSON.stringify(briefs)}[id] || null } }
      : path === '/api/branch' ? { ok: true, name: u.get('name') || 'shows-ideas-in', suggested: true, valid: true, where: null, remoteChecked: true }
      : { ok: false, error: 'no' };
    return Promise.resolve({ json: () => Promise.resolve(body) }); }; var asked = [];`);
  if (o.reload) p.run(`B = null; applyBoard(${JSON.stringify(board)});`);
  else p.run("runCommand(':ideas'); render();");
  return p;
}

const rowsOf = (p: Page) => p.byId('panes').all().filter((e) => e.tagName === 'TR' && e.dataset['idea']).map((e) => e.dataset['idea']);

test('the ideas view: a table of the proposed and open ideas, proposed first and marked; A adds done and dropped; :filter narrows it; the tab shows no count', async () => {
  const p = withIdeas();
  assert.equal(p.run('S.mode'), 'ideas');
  assert.deepEqual(rowsOf(p), ['I5', 'I4', 'I3']);
  const text = p.byId('panes').text;
  assert.match(text, /labelsidtitlestatusblockerfirst discussedsource/);
  assert.match(text, /—I5Pages the list◇ proposed by fake-reviewer—2026-11-29proposed by fake-reviewer \(reviewer on demo\.1\)/);
  assert.match(text, /consolesoonI4Shows ideas in the consolein progress2 tasks: 1 merged, 1 runningwaits on demo\.22026-11-20—/);
  assert.match(text, /soonI3Keeps ideas in Callboardopenneeds you2026-11-10/);
  assert.match(text, /2 done or dropped ideas not shown: A shows them\./);
  assert.equal(p.byId('tabs').children[4]!.text, ':5 ideas', 'the tab counts neither proposals nor ideas that need you');
  p.run("key('A');");
  assert.deepEqual(rowsOf(p), ['I5', 'I4', 'I3', 'I2', 'I1']);
  p.run("key('A');");
  p.run("runCommand(':filter label=soon'); render();");
  assert.deepEqual(rowsOf(p), ['I4', 'I3']);
  p.run("runCommand(':filter blocker=decision'); render();");
  assert.deepEqual(rowsOf(p), ['I3']);
  p.run("runCommand(':filter status=in-progress'); render();");
  assert.deepEqual(rowsOf(p), ['I4']);
  p.run("runCommand(':filter status=dropped'); render();");
  assert.deepEqual(rowsOf(p), ['I1']);
  p.run("runCommand(':filter status=later');");
  assert.match(String(p.run('S.msg')), /^E475: status is one of proposed, open, in-progress, done, dropped/);
  p.run("runCommand(':filter'); render();");
  assert.deepEqual(rowsOf(p), ['I5', 'I4', 'I3']);
  // Ideas are not in attention.
  p.run("runCommand(':attention'); render();");
  assert.doesNotMatch(p.byId('panes').text, /Pages the list/);
});

test('the picked idea shows its brief rendered, or its document\'s path, with its tasks; j and k move the pick', async () => {
  const p = withIdeas();
  await settle(); await settle();
  assert.equal(p.run('S.ideas.pick'), 'I5');
  let detail = p.panes()[1]!;
  assert.match(detail.text, /I5 · Pages the list/);
  assert.match(detail.text, /proposed by fake-reviewer: a accepts it, x drops it/);
  p.run("key('j');");
  await settle(); await settle();
  p.run('render();');
  detail = p.panes()[1]!;
  assert.equal(p.run('S.ideas.pick'), 'I4');
  assert.match(detail.text, /progress2 tasks: 1 merged, 1 running/);
  assert.match(detail.text, /blockerwaits on demo\.2/);
  assert.match(detail.text, /tasks \(2\)demo\.1Shows ideas · mergedShows ideas in the consoledemo\.2Filters · running/, 'the tagline under the name when it says more');
  // The brief, drawn by the Markdown renderer.
  const md = detail.all().find((e) => e.className === 'md')!;
  assert.ok(md, 'the brief is rendered');
  assert.ok(md.all().some((e) => e.tagName === 'H1' && e.text === 'Ideas tab'));
  assert.ok(md.all().some((e) => e.tagName === 'LI' && e.text === 'filters'));
  p.run("key('j'); render();");
  assert.match(p.panes()[1]!.text, /The brief is the document at \/w\/design\.md/);
  p.run("key('j');");
  assert.equal(p.run('S.msg'), 'this is the last idea');
  const asked = p.run('asked') as string[];
  assert.ok(asked.some((u) => u.startsWith('/api/idea?id=I4')));
  assert.ok(!asked.some((u) => u.startsWith('/api/idea?id=I3')), 'a document brief is not fetched');
});

test('the ideas view\'s keys run callboard idea: accept, drop with a reason, done, reopen, labels, split, and edit', async () => {
  const p = withIdeas();
  await settle();
  // a accepts the proposed idea in focus.
  p.run("key('a');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['accept', 'I5'] });
  // x asks for the reason first.
  p.run("key('x');");
  assert.equal(p.run('DLG.kind'), 'idea');
  await p.run('DLG.save()');
  assert.equal(p.run('DLG.err.textContent'), 'Say why it is dropped.');
  p.run("DLG.input.value = 'folded into I4';");
  await p.run('DLG.save()');
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['drop', 'I5', '--reason=folded into I4'] });
  assert.equal(p.run('DLG'), null);
  // D asks, then marks it done.
  p.run("S.ideas.pick = 'I3'; key('D');");
  assert.match(String(p.run('S.confirm.text')), /^Mark I3 done\? Closed tasks never do it for you/);
  p.run('S.confirm.run();');
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['done', 'I3'] });
  // L: labels as words; new ones are added and removed ones taken off.
  p.run("S.ideas.pick = 'I4'; key('L');");
  assert.equal(p.run('DLG.input.value'), 'console soon');
  p.run("DLG.input.value = 'soon testing';");
  await p.run('DLG.save()');
  assert.deepEqual(p.sent.slice(-2), [{ cmd: 'idea', args: ['label', 'I4', 'testing'] }, { cmd: 'idea', args: ['label', 'I4', 'console', '--remove'] }]);
  // s: one stage per line.
  p.run("key('s');");
  p.run("DLG.input.set('The table\\n\\nThe filters\\n');");
  await p.run('DLG.save()');
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['split', 'I4', 'The table', 'The filters'] });
  // e: only what changed; the brief reaches the server whole.
  await settle(); await settle();
  p.run("key('e');");
  assert.equal(p.run('DLG.kind'), 'idea-edit');
  // The brief opens rendered, with the focus on it, so i, pressed where the focus is, edits it; p renders it again, and t goes to the title.
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(rendered(p, 'H1'), ['Ideas tab']);
  assert.match(dialog(p).text, /A written brief opens rendered, with the focus on it: i edits it, p shows it rendered again/);
  assert.equal(El.focused, dialog(p).all().find((e) => e.className === 'preview'));
  keydown(p, 'i', El.focused);
  assert.deepEqual(views(p), { pressed: ['edit'], shown: ['edit'] });
  assert.equal(El.focused, areas(p)[0]);
  keydown(p, 'Escape', El.focused);
  keydown(p, 'p', dialog(p).children[0]!);
  assert.deepEqual(views(p), { pressed: ['preview'], shown: ['preview'] });
  keydown(p, 't', dialog(p).children[0]!);
  assert.equal(El.focused, p.run('DLG.fields.title'));
  await p.run('DLG.save()');
  assert.equal(p.run('DLG.err.textContent'), 'Nothing changed.');
  p.run("DLG.fields.title.value = 'Shows your ideas in the console'; DLG.fields.kind.value = 'decision'; DLG.fields.what.value = 'which order'; DLG.fields.brief.set('# Ideas tab\\n\\nWith filters.');");
  p.run("DLG.fields.ref.disabled = true;");
  await p.run('DLG.save()');
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['edit', 'I4', '--title=Shows your ideas in the console', '--blocker-kind=decision', '--blocker=which order', '--brief=# Ideas tab\n\nWith filters.'] });
  // R reopens a done or dropped idea.
  p.run("key('A'); S.ideas.pick = 'I1'; key('R');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['reopen', 'I1'] });
});

test('e waits for the idea\'s brief before it opens the edit form, even when a newer read replaces the one it waits on', async () => {
  const p = withIdeas();
  await settle(); await settle();
  // Each read of an idea waits until the test answers it.
  p.run(`IDEA = null; var gates = []; fetch = (url) => { asked.push(url); const id = new URLSearchParams(url.split('?')[1] || '').get('id');
    return new Promise((resolve) => gates.push(() => resolve({ json: () => Promise.resolve({ ok: true, idea: { ...B.ideas.find((x) => x.id === id), brief: '# Ideas tab' } }) }))); };`);
  p.run("S.ideas.pick = 'I4'; key('e');");
  assert.equal(p.run('DLG'), null, 'no form while the brief is being read');
  assert.equal(p.run('S.msg'), "reading I4's brief…");
  // A board push reads it again; the first answer is then stale.
  const before = p.run('gates.length') as number;
  p.run('loadIdea(true);');
  assert.equal(p.run('gates.length'), before + 1);
  p.run('gates.slice(0, -1).forEach((g) => g());');
  await settle(); await settle();
  assert.equal(p.run('DLG'), null, 'a stale answer opens nothing');
  p.run('gates.at(-1)();');
  await settle(); await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'idea-edit');
  assert.equal(p.run('DLG.fields.brief.value()'), '# Ideas tab');
  p.run("DLG.fields.title.value = 'Shows your ideas';");
  await p.run('DLG.save()');
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['edit', 'I4', '--title=Shows your ideas'] }, 'saved, and the brief is unchanged');
});

test('q opens the new-task form from the picked idea, prefilled, and adds the task linked to it', async () => {
  const p = withIdeas();
  // I4's initiative uses two repositories: q opens the command line at :queue I4, which Tab completes.
  p.run("S.ideas.pick = 'I4'; key('q');");
  assert.equal(p.run('S.cmd'), 'queue I4 ');
  assert.equal(p.run('complete("queue I4 a")'), 'queue I4 app ');
  p.run("runCommand(':queue I4 app');");
  await settle(); await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'new');
  assert.match(p.byId('dialog').text, /New task in app from I4/);
  assert.equal(p.run('DLG.fields.ini.value'), 'demo', 'the idea\'s initiative');
  assert.equal(p.run('DLG.fields.title.value'), 'Shows ideas in the console');
  assert.equal(p.run('DLG.fields.brief.value()'), '# Ideas tab\n\n- a table\n- filters');
  // The idea's brief opens rendered, with the focus on it; i there writes it, p renders it again.
  assert.deepEqual(views(p, 'Brief'), { pressed: ['preview'], shown: ['preview'] });
  assert.deepEqual(rendered(p, 'H1'), ['Ideas tab']);
  assert.equal(El.focused, dialog(p).all().find((e) => e.className === 'preview'));
  keydown(p, 'i', El.focused);
  assert.deepEqual(views(p, 'Brief'), { pressed: ['edit'], shown: ['edit'] });
  keydown(p, 'p', dialog(p).children[0]!);
  assert.deepEqual(views(p, 'Brief'), { pressed: ['preview'], shown: ['preview'] });
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent[0], { cmd: 'task', args: ['add', 'demo', '--repo=/w/app', '--branch=shows-ideas-in', '--base=main', '--template=pair', '--hold=yes', '--brief=# Ideas tab\n\n- a table\n- filters', '--idea=I4', '--title=Shows ideas in the console'] });
  p.run("closeDialog();");
  // A document brief: left empty, task add reads the document; I3's initiative, ops, uses one repository.
  p.sent.length = 0;
  p.run("S.ideas.pick = 'I3'; key('q');");
  await settle(); await settle();
  assert.match(p.byId('dialog').text, /New task in lib from I3/);
  assert.equal(p.run('DLG.fields.ini.value'), 'ops');
  assert.equal(p.run('DLG.problem()'), null, 'no brief needed: the document is the brief');
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent[0]!.args.filter((a) => /^--(brief|idea)/.test(a)), ['--idea=I3']);
  // A proposed idea is accepted first.
  p.run("closeDialog(); S.ideas.pick = 'I5'; key('q');");
  assert.equal(p.run('S.msg'), 'I5 is proposed: a accepts it first');
});

test('a opens the answer dialog only on an open idea that needs you: the question, the idea, and Answer, which runs idea answer', async () => {
  const store = memoryStore();
  const p = withIdeas({ storage: store });
  await settle();
  // A proposed idea is still accepted; an idea blocked on a task gets no dialog.
  p.run("key('a');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['accept', 'I5'] });
  p.run("S.ideas.pick = 'I4'; key('a');");
  assert.equal(p.run('DLG'), null);
  assert.match(String(p.run('S.msg')), /^I4: q queues a task from it/);
  p.sent.length = 0;

  p.run("S.ideas.pick = 'I3'; render();");
  assert.match(p.panes()[1]!.text, /blockerneeds you: which table \(a answers it\)/);
  assert.match(p.panes()[1]!.text, /keysa answer or drop · q queue a task/);
  p.run("key('a');");
  assert.equal(p.run('DLG.kind'), 'idea-answer');
  const text = dialog(p).text;
  assert.match(text, /^acme workspaceI3 · needs you: which tableKeeps ideas in Callboardfirst discussed 2026-11-10 · soonNo task from it yet\.briefThe brief is the document at \/w\/design\.md\./);
  // Your answer, and beside it the advisor's box for a question about the idea.
  assert.equal(areas(p).length, 2);
  assert.equal(areas(p)[1]!.attrs['data-ask'], 'idea:I3');
  assert.equal(areas(p)[1]!.attrs['rows'], '5', 'the ask box is five lines tall in every dialog');
  assert.equal(areas(p)[0]!.dataset['edit'], '', "the page's keys leave the box alone");
  for (const b of ['Answer', 'Answer and queue', 'Drop']) assert.equal(button(p, b)!.disabled, true, `${b}: nothing written yet`);
  type(areas(p)[0]!, 'One table, with a labels table beside it.');
  for (const b of ['Answer', 'Answer and queue', 'Drop']) assert.equal(button(p, b)!.disabled, false);

  // Esc leaves the box, then closes the dialog; the draft stays, here and in localStorage.
  keydown(p, 'Escape', areas(p)[0]!);
  assert.equal(dialog(p).hidden, false);
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.sent.length, 0, 'closing sends nothing');
  assert.equal(JSON.parse(store.data.get('callboard.answer.I3') ?? 'null'), 'One table, with a labels table beside it.');
  p.run("key('a');");
  assert.equal(areas(p)[0]!.value, 'One table, with a labels table beside it.');
  button(p, 'Cancel')!.fire('click');
  assert.equal(dialog(p).hidden, true);
  p.run("key('a');");
  // i and c go back to the box, as in the PR-body dialog.
  assert.equal(p.run("DLG.keys({ key: 'c', preventDefault() {} })"), true);

  button(p, 'Answer')!.fire('click');
  await settle();
  assert.deepEqual(p.sent, [{ cmd: 'idea', args: ['answer', 'I3', 'One table, with a labels table beside it.', '--question=which table'] }], 'with the question it shows');
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('DLG'), null);
  assert.equal(store.data.has('callboard.answer.I3'), false, 'an answer sent leaves no draft');
});

test('Answer and queue answers, then opens the new-task form from the idea, linked to it', async () => {
  const p = withIdeas();
  p.run("S.ideas.pick = 'I3'; key('a');");
  type(areas(p)[0]!, 'Yes: one table.');
  button(p, 'Answer and queue')!.fire('click');
  await settle(); await settle(); await settle();
  assert.deepEqual(p.sent[0], { cmd: 'idea', args: ['answer', 'I3', 'Yes: one table.', '--question=which table'] });
  assert.equal(p.run('DLG.kind'), 'new');
  assert.match(dialog(p).text, /New task in lib from I3/);
  assert.equal(p.run('DLG.fields.title.value'), 'Keeps ideas in Callboard');
  await p.run('DLG.submit()');
  assert.ok(p.sent[1]!.args.includes('--idea=I3'), JSON.stringify(p.sent[1]));
});

test('Drop needs a reason, which becomes the drop reason; a refusal keeps the dialog open with the error', async () => {
  const p = withIdeas();
  p.run("S.ideas.pick = 'I3'; key('a');");
  await p.run("submitIdeaAnswer('drop')");
  assert.equal(p.run('DLG.err.textContent'), 'Write why you drop I3 first: the reason is kept with it.');
  await p.run("submitIdeaAnswer('answer')");
  assert.equal(p.run('DLG.err.textContent'), 'Write your answer first.');
  assert.equal(p.sent.length, 0);
  type(areas(p)[0]!, 'Folded into I4.');
  p.run("runAction = (cmd, args) => { capture(cmd, args); return Promise.resolve({ ok: false, output: 'I3 is dropped already: x' }); };");
  button(p, 'Drop')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['drop', 'I3', '--reason=Folded into I4.', '--question=which table'] });
  assert.equal(dialog(p).hidden, false);
  assert.equal(p.run('DLG.err.textContent'), 'I3 is dropped already: x');
  assert.equal(button(p, 'Drop')!.disabled, false, 'it can be tried again');
  p.run('runAction = (cmd, args) => capture(cmd, args);');
  button(p, 'Drop')!.fire('click');
  await settle();
  assert.equal(dialog(p).hidden, true);
});

test('the answer dialog waits for a written brief and renders it, with the tasks so far and your earlier answers; the pane lists them too', async () => {
  const p = withIdeas();
  p.run(`Object.assign(B.ideas.find((x) => x.id === 'I4'), { blockerKind: 'decision', blocker: 'which order', blockerLabel: 'needs you',
    answers: [{ at: 't', when: '2026-11-29 10:00', question: 'which tab it goes after', answer: 'After repositories.\\nBefore agents.' }] });
    IDEA = null;`);
  p.run("S.ideas.pick = 'I4'; key('a');");
  assert.equal(p.run('DLG'), null, 'no dialog while the brief is being read');
  await settle(); await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'idea-answer');
  const d = dialog(p);
  assert.match(d.text, /^acme workspaceI4 · needs you: which order/);
  assert.match(d.text, /tasks so far \(2\)demo\.1Shows ideas · mergedShows ideas in the consoledemo\.2Filters · running/);
  assert.match(d.text, /your answers \(1\)2026-11-29 10:00you were asked: which tab it goes afterAfter repositories\.\nBefore agents\./);
  assert.ok(d.all().some((e) => e.tagName === 'H1' && e.text === 'Ideas tab'), 'the brief is rendered');
  p.run('closeDialog(); render();');
  assert.match(p.panes()[1]!.text, /your answers \(1\)2026-11-29 10:00you were asked: which tab it goes afterAfter repositories\./);
  // Its question changed somewhere else while the dialog is open: it says so, sends nothing, and keeps the draft.
  p.run("key('a');");
  type(areas(p)[0]!, 'By age.');
  p.run("applyBoard({ ...B, ideas: B.ideas.map((x) => (x.id === 'I4' ? { ...x, blocker: 'which tab it goes after' } : x)) });");
  assert.match(String(p.run('DLG.err.textContent')), /^I4's question changed; it now reads: which tab it goes after\. Cancel closes this and keeps your draft/);
  for (const b of ['Answer', 'Answer and queue', 'Drop']) assert.equal(button(p, b)!.disabled, true, `${b}: the dialog's question is stale`);
  await p.run("submitIdeaAnswer('answer')");
  await p.run("submitIdeaAnswer('drop')");
  assert.equal(p.sent.length, 0, 'a stale answer or drop is never sent');
  button(p, 'Cancel')!.fire('click');
  p.run("key('a');");
  assert.match(dialog(p).text, /^acme workspaceI4 · needs you: which tab it goes after/, 'a opens it again with the new question');
  assert.equal(areas(p)[0]!.value, 'By age.');
  // Answered somewhere else: the same.
  p.run("applyBoard({ ...B, ideas: B.ideas.map((x) => (x.id === 'I4' ? { ...x, blockerKind: 'none', blocker: null } : x)) });");
  assert.match(String(p.run('DLG.err.textContent')), /^I4 needs you no longer: it was answered, edited, or dropped somewhere else/);
  assert.equal(button(p, 'Answer')!.disabled, true);
});

test('a command that needs one more argument keeps the command line open, with the hint under it, where Tab completes', () => {
  const p = withIdeas();
  // q with two repositories: the key opens the line, and does not type itself into it.
  let prevented = false;
  p.run("S.ideas.pick = 'I4';");
  for (const fn of p.doc.listeners['keydown'] ?? []) fn({ key: 'q', target: null, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(p.run('S.cmd'), 'queue I4 ');
  const hint = () => p.byId('cmd').all().find((e) => e.className === 'hint dim')?.text ?? null;
  assert.equal(hint(), 'I4 can go in app, lib: name the repository (Tab completes)');
  assert.equal(p.run('S.msg'), '', 'the hint is not left in the message line');
  // Typed on the line: Enter on :queue I4 alone stops at the same place, with the line open again.
  p.run("S.cmd = null; render(); runCommand(':queue I4'); render();");
  assert.equal(p.run('S.cmd'), 'queue I4 ');
  assert.equal(hint(), 'I4 can go in app, lib: name the repository (Tab completes)');
  // Esc closes the line, and the hint goes with it.
  p.run("cmdKey({ key: 'Escape', target: { value: ':queue I4 ', blur() {} }, preventDefault() {} });");
  assert.equal(p.run('S.cmd'), null);
  assert.equal(hint(), null);
  assert.doesNotMatch(p.byId('cmd').text, /Tab completes/);
  // An idea command with no idea named, outside the ideas view, asks for one the same way.
  p.run("runCommand(':streams'); runCommand(':label'); render();");
  assert.equal(p.run('S.cmd'), 'label ');
  assert.equal(hint(), 'name the idea, such as I3 (Tab completes)');
  // A wrong name is an error, with the line closed and no Tab hint.
  p.run("S.cmd = null; runCommand(':queue I4 nope'); render();");
  assert.equal(p.run('S.msg'), 'E94: no repository nope in view');
  assert.equal(p.run('S.cmd'), null);
});

test('Tab completes idea IDs for each idea command, then a repository after :queue I<n> and labels in use after :label I<n>', () => {
  const p = withIdeas();
  const c = (line: string) => p.run(`complete(${JSON.stringify(line)})`);
  const pool = (line: string) => JSON.parse(String(p.run(`JSON.stringify(names(${JSON.stringify(line.split(' ')[0])}, ${JSON.stringify(line.split(' '))}))`))) as string[];
  // Each command offers the ideas it can act on: I5 proposed, I4 and I3 open, I2 done, I1 dropped.
  assert.deepEqual(pool('accept '), ['I5']);
  assert.deepEqual(pool('done '), ['I4', 'I3']);
  assert.deepEqual(pool('drop '), ['I5', 'I4', 'I3']);
  assert.deepEqual(pool('reopen '), ['I2', 'I1']);
  assert.deepEqual(pool('split '), ['I5', 'I4', 'I3']);
  assert.deepEqual(pool('label '), ['I5', 'I4', 'I3', 'I2', 'I1']);
  assert.ok(['I5', 'I4', 'I3', 'I2', 'I1'].every((id) => pool('edit ').includes(id)), ':edit takes any idea');
  assert.equal(c('accept I'), 'accept I5 ');
  assert.equal(c('reopen I1'), 'reopen I1 ');
  // :queue: open ideas, then the picked idea's repositories (I5 is picked: proposed, so none);
  // after an idea, that idea's repositories.
  assert.deepEqual(pool('queue '), ['I4', 'I3']);
  p.run("S.ideas.pick = 'I4';");
  assert.deepEqual(pool('queue '), ['I4', 'I3', 'app', 'lib']);
  assert.deepEqual(pool('queue I4 '), ['app', 'lib']);
  assert.deepEqual(pool('queue I3 '), ['lib'], "I3's initiative, ops, uses lib only");
  assert.equal(c('queue I3 '), 'queue I3 lib ');
  assert.deepEqual(pool('queue I4 app '), []);
  // :label I<n>: every label in use, less those already typed.
  assert.deepEqual(pool('label I3 '), ['console', 'soon']);
  assert.equal(c('label I3 soon c'), 'label I3 soon console ');
  assert.deepEqual(pool('label I3 soon '), ['console']);
});

test(':accept, :done, :drop, :reopen, :label, :split, and :e I<n> do what the ideas view\'s keys do, for the named idea', async () => {
  const p = withIdeas();
  p.run("runCommand(':accept I5');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['accept', 'I5'] });
  p.run("runCommand(':accept I4');");
  assert.equal(p.run('S.msg'), 'I4 is open: only a proposed idea is accepted');
  p.run("runCommand(':done I4'); S.confirm.run();");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['done', 'I4'] });
  p.run("runCommand(':drop I3 not worth it now');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['drop', 'I3', '--reason=not worth it now'] });
  p.run("runCommand(':label I3 console later');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['label', 'I3', 'console', 'later'] });
  // From another view, a done idea: the ideas view opens with it picked, done and dropped shown.
  p.run("runCommand(':streams'); runCommand(':reopen I2');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'idea', args: ['reopen', 'I2'] });
  assert.equal(p.run('S.mode'), 'ideas');
  assert.equal(p.run('S.ideas.pick'), 'I2');
  assert.equal(p.run('S.ideas.all'), true);
  // Without text, the dialogs the keys open.
  p.run("runCommand(':split I3');");
  assert.match(p.byId('dialog').text, /^acme workspaceI3 · split into stages/);
  p.run("closeDialog(); runCommand(':label I4');");
  assert.match(p.byId('dialog').text, /^acme workspaceI4 · labels/);
  p.run("closeDialog(); runCommand(':drop');");
  assert.match(p.byId('dialog').text, /^acme workspaceI4 · drop/, 'no idea named: the one picked last, by :label I4');
  p.run("closeDialog(); runCommand(':e I3');");
  await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'idea-edit');
  p.run("closeDialog(); runCommand(':done I9');");
  assert.equal(p.run('S.msg'), 'E94: no idea I9 in view');
});

// ---------------------------------------------------------------- a solo task's report: the dialog

const REPORT_MD = '## Done\n\nRotated the keys with `rotate.sh`; see [the runbook](https://example.com/run).\n\n- one\n- two\n';
const reportView = (id: number, o: Record<string, unknown> = {}) => ({
  id, task: 'solo.1', title: 'Rotate the keys', name: 'key rotation', worker: 'fake-worker',
  attach: { command: "tmux attach -t '=cb-solo-1-worker'", note: 'worker fake-worker\'s session' }, outcome: 'done', at: '', when: '14:02',
  state: 'not acknowledged yet', acked: false, superseded: false, text: REPORT_MD, cut: 0, ...o,
});
const soloTask = (reports: ReturnType<typeof reportView>[]) => ({
  ...taskView('solo.1'), title: 'Rotate the keys', name: 'key rotation', template: 'solo', state: 'finished', who: 'finished', sessions: [session('solo.1.worker', 'worker')],
  thread: reports.map((r) => ({ label: `R${r.id}`, text: 'report from the worker', tone: 'go', at: null, report: r })),
});
function withReport(o: Parameters<typeof loadPage>[0] = {}, reports = [reportView(2)]) {
  const p = loadPage(o);
  const finished = { ...item('finished', 'finished:solo.1:R2', 'solo.1', 'ack solo.1'), text: 'Task solo.1 finished', action: 'read it in the console…', report: reports.at(-1) };
  p.run(`B = ${JSON.stringify({ ...BOARD, streams: [{ ...BOARD.streams[0]!, tasks: ['solo.1'] }], tasks: [soloTask(reports)], attention: [finished] })}; runCommand(':attention'); S.focus = 0; render();`);
  return p;
}

test('a on a [finished] item opens the report rendered, with its header; Acknowledge runs callboard ack and closes the dialog', async () => {
  const p = withReport();
  assert.match(p.panes()[0]!.text, /a → read the report, then acknowledge it or close the task/);
  p.run("key('a');");
  assert.equal(dialog(p).hidden, false);
  assert.equal(p.run('DLG.kind'), 'report');
  const d = dialog(p);
  assert.match(d.text, /R2 · report on solo\.1 key rotation/);
  for (const [k, v] of [['task', 'solo.1 key rotationRotate the keys'], ['worker', 'fake-worker'], ['outcome', 'done'], ['when', '14:02'], ['state', 'not acknowledged yet']]) {
    assert.ok(d.all().some((e) => e.className === 'row' && e.text === `${k}${v}`), `the header shows ${k}: ${v}`);
  }
  // The report itself, as Markdown: a heading, code, a link that opens in a new tab, a list.
  const md = d.all().find((e) => e.className === 'md')!;
  assert.deepEqual(md.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['Done']);
  assert.deepEqual(md.all().filter((e) => e.tagName === 'CODE').map((e) => e.text), ['rotate.sh']);
  assert.equal(md.all().find((e) => e.tagName === 'A')!.attrs['href'], 'https://example.com/run');
  assert.equal(md.all().filter((e) => e.tagName === 'LI').length, 2);
  assert.equal(button(p, 'Acknowledge')!.disabled, false);
  button(p, 'Acknowledge')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'ack', args: ['solo.1', '--report=R2'] }, 'bound to the report read');
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('DLG'), null);
});

test('Close the task runs callboard close; a refusal keeps the dialog open with the error; Cancel changes nothing', async () => {
  const p = withReport({ reply: { ok: false, error: 'solo.1 has a session that is still working' } });
  p.run("key('a');");
  button(p, 'Close the task')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'close', args: ['solo.1', '--report=R2'] });
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).all().find((e) => e.className === 'err bad')!.text, /still working/);
  button(p, 'Cancel')!.fire('click');
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.sent.length, 1);
});

test("the report's row in the task's timeline opens the dialog, and a on the thread opens the latest; a superseded report offers neither button", () => {
  const p = withReport({}, [reportView(1, { superseded: true, state: 'superseded when the task reopened at 13:00' }), reportView(2, { acked: true, state: 'acknowledged at 14:10 by callboard ack' })]);
  p.run("runCommand(':e solo.1'); render();");
  const thread = p.panes().at(-1)!;
  assert.equal(thread.dataset['key'], 'thread:solo.1');
  assert.match(thread.text, /a opens report R2/);
  const row1 = thread.all().find((e) => e.className === 'row clickable' && e.text.startsWith('R1'))!;
  row1.fire('click', { stopPropagation() {} });
  assert.equal(p.run('DLG.rep.id'), 1);
  assert.match(dialog(p).text, /superseded when the task reopened at 13:00/);
  assert.deepEqual([button(p, 'Acknowledge')!.disabled, button(p, 'Close the task')!.disabled], [true, true]);
  p.run('closeDialog();');
  // a, with the thread pane focused: the latest report, acknowledged already, so only Close is offered.
  p.run(`S.focus = ${p.panes().length - 1}; key('a');`);
  assert.equal(p.run('DLG.rep.id'), 2);
  assert.deepEqual([button(p, 'Acknowledge')!.disabled, button(p, 'Close the task')!.disabled], [true, false]);
  assert.match(dialog(p).text, /acknowledged at 14:10 by callboard ack/);
});

test('a board refresh while the dialog is open: acknowledged elsewhere leaves Close; a later report, a reopen, or a close leaves neither, and says why', () => {
  const p = withReport();
  p.run("key('a');");
  const buttons = () => [button(p, 'Acknowledge')!.disabled, button(p, 'Close the task')!.disabled];
  const stale = () => dialog(p).all().find((e) => e.className === 'hold')!.text;
  const refresh = (reports: ReturnType<typeof reportView>[] | null) => p.run(`applyBoard(${JSON.stringify({
    ...BOARD, streams: [{ ...BOARD.streams[0]!, tasks: reports ? ['solo.1'] : [] }], tasks: reports ? [soloTask(reports)] : [], attention: [],
  })});`);
  assert.deepEqual(buttons(), [false, false]);
  // Acknowledged in a terminal: the state says so, and only Close is left.
  refresh([reportView(2, { acked: true, state: 'acknowledged at 14:10 by callboard ack' })]);
  assert.match(dialog(p).text, /acknowledged at 14:10 by callboard ack/);
  assert.deepEqual(buttons(), [true, false]);
  assert.equal(stale(), '');
  // The task reopened and its worker sent R3: R2 is not what either button would act on.
  refresh([reportView(2, { superseded: true, state: 'superseded when the task reopened at 14:20' }), reportView(3)]);
  assert.deepEqual(buttons(), [true, true]);
  assert.match(stale(), /^R3 came after this report: read it before you acknowledge or close/);
  // Reopened, no new report yet.
  refresh([reportView(2, { superseded: true, state: 'superseded when the task reopened at 14:20' })]);
  assert.deepEqual(buttons(), [true, true]);
  assert.match(stale(), /reopened since: its worker is working again/);
  // Closed somewhere else.
  refresh(null);
  assert.deepEqual(buttons(), [true, true]);
  assert.match(stale(), /solo\.1 is not open any more/);
  assert.equal(p.sent.length, 0);
});

test('a report the board cut short says how to read all of it', () => {
  const p = withReport({}, [reportView(2, { cut: 5000 })]);
  p.run("key('a');");
  assert.match(dialog(p).text, /goes on for 5000 more characters\. To read all of it, run: callboard report show solo\.1/);
});

// ---------------------------------------------------------------- task names beside IDs, and the attach command in attention's dialogs

const NAMED = {
  ...BOARD,
  tasks: BOARD.tasks.map((t) => ({ ...t, name: t.id === 'demo.1' ? 'advisor console' : 'lanes', ownName: t.id === 'demo.1' ? 'advisor console' : '', title: `Tagline of ${t.id}.` })),
  // demo.0 is closed: only the board's names know it.
  names: { 'demo.0': 'old work', 'demo.1': 'advisor console', 'demo.2': 'lanes' },
};
/** A pane's title row: [number, ID part, name, tag], as text. */
const titleRow = (pane: El) => pane.children[0]!.children.map((e) => ({ cls: e.className, text: e.text }));

test('every pane that names a task shows its name after the ID, set apart; the ID never shrinks, the name gives way first', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(NAMED)}; runCommand(':attention'); render();`);
  const heads = p.panes().map(titleRow);
  // Attention: the kind and ID, then the name, dim and apart; a closed task's name comes from the board's names.
  assert.deepEqual(heads.map((h) => h.slice(1, 3).map((x) => x.text)), [
    ['[typed] demo.1', 'advisor console'], ['[close-left] demo.0', 'old work'], ['[converged] demo.2', 'lanes'],
  ].sort((a, b) => heads.findIndex((h) => h[1]!.text === a[0]) - heads.findIndex((h) => h[1]!.text === b[0])));
  for (const h of heads) {
    assert.match(h[1]!.cls, /\bname id\b/, 'the ID part does not shrink');
    assert.equal(h[2]!.cls, 'sub', 'the name is apart, and the part that is cut');
  }
  // The CSS: the ID part never shrinks, the name is cut with an ellipsis before the tag gives way.
  const css = /<style>([\s\S]*?)<\/style>/.exec(pageSource())![1]!;
  assert.match(css, /\.pane-title \.ids \{ flex: none; \}/);
  assert.match(css, /\.pane-title \.kind \{[^}]*text-overflow: ellipsis;/, 'the kind is cut after the name and the tag, before any number');
  assert.match(css, /\.pane-title \.sub \{[^}]*text-overflow: ellipsis;[^}]*flex: 0 10000 auto;/);
  assert.match(css, /\.pane-title \{[^}]*white-space: nowrap;/, 'one line');

  // The workstream's rows, the task pane and its thread pane, the crumbs, and the status line.
  p.run("runCommand(':streams'); render();");
  const stream = p.panes()[0]!;
  assert.match(stream.text, /● 1running · advisor console/);
  assert.match(stream.text, /● 2running · lanes/);
  p.run("S.stream = 'demo'; S.level = 1; render();");
  const taskHead = p.panes().map(titleRow).find((h) => h[1]!.text === 'demo.1')!;
  assert.deepEqual(taskHead.slice(1).map((x) => x.text), ['demo.1', 'advisor console', 'pair · b-demo.1']);
  assert.match(p.panes().find((e) => e.dataset['key'] === 'task:demo.1')!.text, /Tagline of demo\.1\./, 'the tagline stays in the task pane');
  p.run("openTask('demo.1', 'streams'); render();");
  const shown = p.panes().map(titleRow);
  assert.ok(shown.some((h) => h[1]!.text === 'thread · demo.1' && h[2]!.text === 'advisor console'));
  assert.match(p.byId('crumbs').text, /demo\.1 advisor console/);
  p.run('S.focus = 2; render();');
  assert.match(p.byId('status').text, /thread · demo\.1 advisor console/, 'the status line names the focused pane, with its name');
});

test('repository rows, idea task rows, agents rows, usage labels, and the brief and title dialogs name the task too', () => {
  const p = loadPage();
  const board = {
    ...NAMED,
    repos: [{ key: 'app', path: '/w/app', name: 'app', remote: null, initiatives: ['demo'], bridge: 3, worktrees: [], sessions: [], quiet: false, defaultBranch: 'main',
      primary: { branch: 'main', dirty: 0, paths: [], warning: null, error: null },
      prs: { yours: { status: 'ok', note: '', prs: [{ number: 9, title: 'Lanes', branch: 'b-demo.2', draft: false, ci: 'passing', url: '', task: 'demo.2' }] }, review: { status: 'ok', note: '', prs: [] } },
      tasks: [{ id: 'demo.2', initiative: 'demo', title: 'Tagline of demo.2.', name: '', branch: 'b-demo.2', state: 'live', next: 'author', template: 'pair' }] }],
    tasks: NAMED.tasks.map((t) => ({ ...t, brief: 'A brief.', ownTitle: t.title })),
  };
  p.run(`B = ${JSON.stringify(board)}; runCommand(':repos'); render();`);
  const repo = p.panes()[0]!.text;
  assert.match(repo, /● demo\.2lanes · b-demo\.2 · pair · demo/);
  assert.match(repo, /#9Lanes · b-demo\.2 · demo\.2 lanes/);
  assert.equal(p.run("useLabel('task', 'demo.0')"), 'demo.0 old work');
  assert.equal(p.run("useLabel('task', 'other')"), 'other');
  p.run("openBrief('demo.1');");
  assert.equal(dialog(p).children[0]!.children.find((e) => e.tagName === 'H2')!.text, 'demo.1 advisor console · edit the brief');
});

const PR = (n: number, word = '') => ({ url: `https://github.com/acme/demo/pull/${n}`, ref: `#${n}${word ? ` ${word}` : ''}` });
/** demo.1 has a draft PR and a question; demo.2 a merged PR; a delegate's question names no task. */
const NUMBERED = {
  ...NAMED,
  tasks: NAMED.tasks.map((t) => ({ ...t, brief: 'A brief.', ownTitle: t.title, pr: t.id === 'demo.1' ? { summary: 'PR #198 draft', ...PR(198, 'draft') } : { summary: 'PR #7 merged', ...PR(7, 'merged') } })),
  attention: [
    { ...item('decision', 'decision:Q306', 'demo.1', 'answer Q306 '), ref: 'Q306', pr: PR(198, 'draft') },
    { ...item('decision', 'decision:Q9', '-', 'answer Q9 '), ref: 'Q9', pr: null },
    { ...item('signal-rejected', 'signal-rejected:S12', 'demo.2', null), ref: 'S12', pr: PR(7, 'merged') },
    { ...item('watcher', 'watcher:never', '-', null), ref: null, pr: null },
  ],
};
/** A pane's heading: its kind and numbers, as text. */
const headOf = (p: Page, key: string) => p.panes().find((e) => e.dataset['key'] === key)!.children[0]!.children[1]!;

test("a heading shows a task's ID, its question's or item's number, and its PR's number, equally easy to see; the PR's is a link that opens nothing else", () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(NUMBERED)}; runCommand(':attention'); render();`);
  assert.equal(headOf(p, 'att:decision:Q306').text, '[decision] demo.1 · Q306 · #198 draft');
  assert.equal(headOf(p, 'att:decision:Q9').text, '[decision] Q9', 'no task: its number alone');
  assert.equal(headOf(p, 'att:signal-rejected:S12').text, '[signal-rejected] demo.2 · S12 · #7 merged');
  assert.equal(headOf(p, 'att:watcher:never').text, '[watcher]');
  // All the numbers are in the part that is never cut, none dimmed.
  const ids = headOf(p, 'att:decision:Q306').querySelector('.ids')!;
  assert.equal(ids.text, 'demo.1 · Q306 · #198 draft');
  assert.ok(!ids.all().some((e) => /dim|tname/.test(e.className)));
  const link = ids.all().find((e) => e.tagName === 'A')!;
  assert.equal(link.attrs['href'], 'https://github.com/acme/demo/pull/198');
  assert.equal(link.attrs['target'], '_blank');
  for (const type of ['click', 'dblclick']) {
    let stopped = false;
    link.fire(type, { stopPropagation: () => { stopped = true; } });
    assert.ok(stopped, `a ${type} on the number stays with it`);
  }
  assert.equal(p.run('S.mode'), 'attention');
  // The pane's name for a screen reader, and the status line, have them too.
  assert.equal(p.panes().find((e) => e.dataset['key'] === 'att:decision:Q306')!.attrs['aria-label'], '[decision] demo.1 · Q306 · #198 draft advisor console');
  p.run("S.focus = panesNow().findIndex((x) => x.key === 'att:decision:Q306'); render();");
  assert.match(p.byId('status').text, /\[decision\] demo\.1 · Q306 · #198 draft advisor console/);

  // The workstream's list, the task's pane, its thread, and the crumbs.
  p.run("runCommand(':streams'); render();");
  assert.match(p.panes()[0]!.text, /● 1running · #198 draft advisor console/);
  assert.match(p.panes()[0]!.text, /● 2running · #7 merged lanes/);
  p.run("S.stream = 'demo'; S.level = 1; render();");
  assert.equal(headOf(p, 'task:demo.1').text, 'demo.1 · #198 draft');
  p.run("openTask('demo.1', 'streams'); render();");
  assert.equal(headOf(p, 'thread:demo.1').text, 'thread · demo.1 · #198 draft');
  assert.match(p.byId('crumbs').text, /demo\.1 · #198 draft · advisor console/);
  // Dialogs' titles.
  p.run("openBrief('demo.1');");
  assert.equal(dialog(p).children[0]!.children.find((e) => e.tagName === 'H2')!.text, 'demo.1 · #198 draft · advisor console · edit the brief');
  // A URL that is not https is no link.
  p.run(`B.tasks[0].pr.url = 'javascript:alert(1)'; closeDialog(); render();`);
  assert.equal(headOf(p, 'thread:demo.1').all().some((e) => e.tagName === 'A'), false);
});

test('the delegated tab and the repositories view show the numbers too', () => {
  const p = loadPage();
  const held = { agent: 'lead', waits: null, leftMin: 9, near: false, note: '', until: null, stale: false, command: 'x' };
  const board = {
    ...NUMBERED, attention: [{ ...NUMBERED.attention[0]!, delegated: held, notes: [], takeRef: 'demo.1' }],
    repos: [{ key: 'app', path: '/w/app', name: 'app', remote: null, initiatives: ['demo'], bridge: 3, worktrees: [], sessions: [], quiet: false, defaultBranch: 'main',
      primary: { branch: 'main', dirty: 0, paths: [], warning: null, error: null },
      prs: { yours: { status: 'unavailable', note: 'n', prs: [] }, review: { status: 'unavailable', note: 'n', prs: [] } },
      tasks: [{ id: 'demo.2', initiative: 'demo', title: 'T', name: '', branch: 'b-demo.2', state: 'live', next: 'author', template: 'pair' }] }],
  };
  p.run(`B = ${JSON.stringify(board)}; runCommand(':delegated'); render();`);
  assert.equal(headOf(p, 'del:decision:Q306').text, '[decision] demo.1 · Q306 · #198 draft');
  p.run("runCommand(':repos'); render();");
  assert.match(p.panes()[0]!.text, /● demo\.2#7 merged lanes · b-demo\.2/);
});

test(':e finds a task by its PR\'s number or a question\'s', () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify(NUMBERED)};`);
  p.run("runCommand(':e #198');");
  assert.equal(p.run('S.level + S.task'), '2demo.1');
  p.run("runCommand(':streams'); runCommand(':e q306');");
  assert.equal(p.run('S.level + S.task'), '2demo.1');
  // A question of no open task: its item in attention.
  p.run("runCommand(':e Q9');");
  assert.equal(p.run('S.mode'), 'attention');
  assert.equal(p.run('panesNow()[S.focus].key'), 'att:decision:Q9');
  p.run("runCommand(':e #19');");
  assert.equal(p.run('S.msg'), 'E94: no open task here has PR #19');
  p.run("runCommand(':e Q5');");
  assert.equal(p.run('S.msg'), 'E94: no open question Q5 here');
  // Two repositories can each have a #198: it names them rather than pick one.
  p.run("runCommand(':streams'); B.tasks[1].pr.ref = '#198 merged'; runCommand(':e #198');");
  assert.equal(p.run('S.level'), 0);
  assert.equal(p.run('S.msg'), 'PR #198 is in more than one repository: :e demo.1 or :e demo.2 opens its task');
  assert.equal(p.run("complete('e Q3')"), 'e Q306 ');
});

test(':e opens a workstream or repository whose name reads like a number, and says where the PR or question of that number is', () => {
  const p = loadPage();
  const at = () => p.run('`${S.mode} ${S.level} ${S.repo}`');
  p.run(`B = ${JSON.stringify(NUMBERED)}; B.repos = ['q123', '#123', 'Q306', 'Q9', '#198'].map((key) => ({ key, prs: [], worktrees: [] }));`);
  // No question or PR has the number.
  for (const name of ['q123', '#123']) {
    p.run(`S.msg = ''; runCommand(':e ${name}');`);
    assert.equal(at(), `repos 1 ${name}`);
    assert.equal(p.run('S.msg'), '');
  }
  // One has it too: the name opens, and the message says how to reach the other.
  for (const [name, says] of [['Q306', 'question Q306 is another: :e demo.1 opens its task'], ['Q9', 'question Q9 is another: it is in :attention'], ['#198', 'PR #198 is another: :e demo.1 opens its task']]) {
    p.run(`S.msg = ''; runCommand(':e ${name}');`);
    assert.equal(at(), `repos 1 ${name}`);
    assert.equal(p.run('S.msg'), says);
  }
});

test("an initiative's title line counts its open tasks, what they are doing, and its closed ones", () => {
  const p = loadPage();
  const counts = [['running', 9], ['queued', 7]];
  const heads = (s: object) => {
    p.run(`B = ${JSON.stringify({ ...BOARD, streams: [{ ...BOARD.streams[0], ...s }] })}; render();`);
    return p.panes()[0]!.children[0]!.children.map((e) => ({ cls: e.className, text: e.text }));
  };
  const head = heads({ closed: 220, counts, tasks: Array.from({ length: 16 }, (_, i) => `demo.${i + 1}`) });
  assert.deepEqual(head.slice(1, 5), [
    { cls: 'name id ', text: 'demo' }, { cls: 'count', text: '16 open' }, { cls: 'parts', text: '· 9 running, 7 queued' }, { cls: 'closed', text: '· 220 closed' },
  ]);
  const none = heads({ closed: 3, counts: [], tasks: [] });
  assert.deepEqual(none.slice(2, 4).map((x) => x.text), ['0 open', '· 3 closed']);
  assert.deepEqual(heads({ closed: 0, counts: [['running', 2]] }).map((x) => x.cls).filter((x) => x === 'closed'), []);
  const css = /<style>([\s\S]*?)<\/style>/.exec(html())![1]!;
  assert.match(css, /\.pane-title \.count \{ flex: none; \}/);
});

test(':name names a task through task name, or opens a box; the new-task form takes a name and names the branch from it', async () => {
  const p = withRepos({ board: { ...NEW_BOARD, tasks: NEW_BOARD.tasks.map((t) => ({ ...t, name: t.id, ownName: '' })) } });
  p.run("runCommand(':name demo.1 advisor console');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['name', 'demo.1', 'advisor console'] });
  p.run("runCommand(':name demo.2');");
  assert.equal(p.run('DLG.kind'), 'name');
  assert.match(dialog(p).text, /demo\.2 demo\.2 · edit the name/);
  const input = dialog(p).all().find((e) => e.tagName === 'INPUT')!;
  input.value = 'x'.repeat(33);
  dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.text === 'Save')!.fire('click');
  await settle();
  assert.match(dialog(p).text, /The name is 33 characters: keep it to two to four words, at most 32\./);
  input.value = '  lanes  ';
  dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.text === 'Save')!.fire('click');
  await settle(); await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['name', 'demo.2', 'lanes'] });
  assert.equal(p.run('DLG'), null);

  p.run("render(); S.focus = 0; key('n');");
  await settle(); await settle();
  setField(p, 'title', 'Shows each task by name beside its ID');
  setField(p, 'tname', 'task names');
  await p.run('DLG.checkBranch()');
  assert.equal(p.run('DLG.fields.branch.value'), 'task-names', 'named from the name, not the title');
  assert.match(p.byId('dialog').text, /named from the name; free here and on origin/);
  p.run("DLG.fields.brief.set('Name the tasks.');");
  await p.run('DLG.submit()');
  assert.deepEqual(p.sent.find((x) => x.args[0] === 'add')!.args.filter((a) => /^--(name|title|branch)=/.test(a)),
    ['--branch=task-names', '--title=Shows each task by name beside its ID', '--name=task names']);
  // The named task's reply still gives the form its ID, so it plans the task; the plan's heading names it, though the board has no row for it yet.
  assert.deepEqual(p.sent.at(-1), { cmd: 'plan', args: ['demo.3', '--template=pair'] });
  assert.equal(p.run('DLG.kind'), 'plan');
  assert.equal(dialog(p).children[0]!.children.find((e) => e.tagName === 'H2')!.text, 'demo.3 task names added · review the launch plan');
});

/** A question or report board whose asker's or worker's session is live, or has ended. */
const attachOf = (live: boolean, who: string, part: string) => (live
  ? { command: `tmux attach -t '=cb-${part.replace(/\./g, '-')}'`, note: `${who}'s session` }
  : { command: null, note: `${who}'s session has ended (ended), so there is nothing to attach to; to start it again: callboard retry ${part}` });

for (const live of [true, false]) {
  test(`a question's dialog shows, beside the task's ID and name, ${live ? 'the command to attach to the asker\'s session, with copy' : 'that the asker\'s session has ended, instead of a command'}`, async () => {
    const copied: string[] = [];
    const p = loadPage();
    p.run('navigator.clipboard = { writeText: (t) => { globalThis.__copied.push(t); return Promise.resolve(); } };');
    p.run(`globalThis.__copied = [];`);
    const q = prItem(8, 'plain');
    const board = { ...NAMED, attention: [{ ...q, question: { ...q.question, attach: attachOf(live, 'author fake-author', 'demo.1.author') } }] };
    p.run(`B = ${JSON.stringify(board)}; runCommand(':attention'); S.focus = 0; render(); key('a');`);
    assert.equal(p.run('DLG.kind'), 'answer');
    const d = dialog(p).children[0]!;
    const h2 = d.children.findIndex((e) => e.tagName === 'H2');
    assert.equal(d.children[h2]!.text, 'Q8 · answer fake-author on demo.1 advisor console');
    const line = d.children[h2 + 1]!;
    assert.match(line.className, /\battach\b/);
    if (live) {
      assert.equal(line.all().find((e) => e.tagName === 'CODE')!.text, "tmux attach -t '=cb-demo-1-author'");
      assert.match(line.text, /^author fake-author's session: /);
      line.all().find((e) => e.tagName === 'BUTTON' && e.text === 'copy')!.fire('click', { stopPropagation() {} });
      await settle();
      copied.push(...(p.run('globalThis.__copied') as string[]));
      assert.deepEqual(copied, ["tmux attach -t '=cb-demo-1-author'"]);
      assert.match(line.text, /copied$/);
    } else {
      assert.equal(line.all().find((e) => e.tagName === 'CODE'), undefined, 'no dead command');
      assert.match(line.text, /author fake-author's session has ended \(ended\), so there is nothing to attach to; to start it again: callboard retry demo\.1\.author/);
    }
  });

  test(`a report's dialog shows ${live ? 'the command to attach to the worker\'s session' : 'that the worker\'s session has ended'} under its heading`, () => {
    const p = withReport({}, [reportView(2, { attach: attachOf(live, 'worker fake-worker', 'solo.1.worker') })]);
    p.run("key('a');");
    const d = dialog(p).children[0]!;
    const h2 = d.children.findIndex((e) => e.tagName === 'H2');
    assert.equal(d.children[h2]!.text, 'R2 · report on solo.1 key rotation');
    const line = d.children[h2 + 1]!;
    if (live) assert.equal(line.all().find((e) => e.tagName === 'CODE')!.text, "tmux attach -t '=cb-solo-1-worker'");
    else assert.match(line.text, /^worker fake-worker's session has ended \(ended\).*callboard retry solo\.1\.worker$/);
  });
}

test('an open dialog keeps its attach line current: a session that ends, a task that closes, or a question that goes, takes the command away and keeps your draft', () => {
  // The report dialog.
  const p = withReport({}, [reportView(2)]);
  p.run("key('a');");
  const line = () => dialog(p).all().find((e) => /\battach\b/.test(e.className))!;
  const copy = () => line().all().find((e) => e.tagName === 'BUTTON' && e.text === 'copy');
  assert.ok(copy(), 'live: the command and its copy button');
  const refresh = (reports: ReturnType<typeof reportView>[] | null) => p.run(`applyBoard(${JSON.stringify({
    ...BOARD, streams: [{ ...BOARD.streams[0]!, tasks: reports ? ['solo.1'] : [] }], tasks: reports ? [soloTask(reports)] : [], attention: [],
  })});`);
  refresh([reportView(2, { attach: attachOf(false, 'worker fake-worker', 'solo.1.worker') })]);
  assert.equal(copy(), undefined);
  assert.match(line().text, /^worker fake-worker's session has ended \(ended\)/);
  refresh([reportView(2)]);
  assert.ok(copy(), 'started again: offered again');
  refresh(null);
  assert.equal(copy(), undefined);
  assert.equal(line().text, "solo.1 is not open any more, so its worker's session is not offered here");

  // The question dialog: the comment you were writing stays.
  const q = loadPage();
  const item = prItem(8, 'plain');
  const withAttach = (live: boolean) => ({ ...NAMED, attention: [{ ...item, question: { ...item.question, attach: attachOf(live, 'author fake-author', 'demo.1.author') } }] });
  q.run(`B = ${JSON.stringify(withAttach(true))}; runCommand(':attention'); S.focus = 0; render(); key('a');`);
  const qline = () => dialog(q).all().find((e) => /\battach\b/.test(e.className))!;
  type(areas(q)[0]!, 'Per request.');
  q.run(`applyBoard(${JSON.stringify(withAttach(false))});`);
  assert.match(qline().text, /author fake-author's session has ended/);
  assert.equal(qline().all().find((e) => e.tagName === 'BUTTON'), undefined);
  q.run(`applyBoard(${JSON.stringify({ ...NAMED, attention: [] })});`);
  assert.equal(qline().text, 'Q8 is no longer open, so its asker\'s session is not offered here any more');
  assert.equal(areas(q)[0]!.value, 'Per request.', 'the draft is untouched');
});

test(':name and :title with a task ID that is closed or mistyped change nothing and say why; they never fall back to the task in view', () => {
  // An initiative's ID may hold dots (the new-initiative form takes them), so ops.eu.3 is a task ID too.
  const tasks = NEW_BOARD.tasks.map((t) => ({ ...t, name: t.id, ownName: '' }));
  const p = withRepos({ board: { ...NEW_BOARD, tasks: [...tasks, { ...tasks[0]!, id: 'ops.eu.3', name: 'ops.eu.3' }], names: { 'demo.0': 'old work' } } });
  p.run("runCommand(':e demo.1');");
  for (const cmd of ['name', 'title']) {
    const before = p.sent.length;
    for (const missing of ['demo.9', 'ops.eu.9']) {
      p.run(`runCommand(':${cmd} ${missing} lanes');`);
      assert.equal(p.sent.length, before, `:${cmd} sends nothing for ${missing}, which is not there`);
      assert.match(String(p.run('S.msg')), new RegExp(`^E474: no open task ${missing.replace(/\./g, '\\.')}, so nothing was changed`));
    }
    p.run(`runCommand(':${cmd} demo.0 lanes');`);
    assert.equal(p.sent.length, before);
    assert.match(String(p.run('S.msg')), new RegExp(`^E474: demo\\.0 is closed: :${cmd} changes open tasks only; in a terminal: callboard task ${cmd} demo\\.0`));
    // An open task named by ID gets the text, with demo.1 still in view.
    p.run(`runCommand(':${cmd} ops.eu.3 Update access');`);
    assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: [cmd, 'ops.eu.3', 'Update access'] });
  }
  // Without an ID, the text is for the task in view.
  p.run("runCommand(':name lanes and bubblewrap');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: ['name', 'demo.1', 'lanes and bubblewrap'] });
  // A first word the board's names map inherits from Object is an ordinary word, not a closed task.
  for (const cmd of ['name', 'title']) {
    p.run(`runCommand(':${cmd} constructor cleanup');`);
    assert.deepEqual(p.sent.at(-1), { cmd: 'task', args: [cmd, 'demo.1', 'constructor cleanup'] });
  }
});

// ---------------------------------------------------------------- the advisor beside what you read

const BRIEFING_MD = '## Where I disagree\n\nThree tries is too few.\n\n## The bigger picture\n\nA budget per operation comes next.';
const briefed = (o: Record<string, unknown> = {}) => ({
  id: 3, round: 2, commit: 'abcdef1234567', status: 'written', line: 'briefing ready; it asked the author 2 questions: callboard briefing show demo.2',
  text: BRIEFING_MD, questions: 2, bySection: [['Judgment calls', 2]], written: '5m ago', read: false, advisor: 'fake-advisor',
  nothing: false, offered: true, comment: null, points: [], look: null, askable: false, unread: [], left: 'text' in o ? o.text : BRIEFING_MD, stand: null, ...o,
});
const consult = (id: number, o: Record<string, unknown> = {}) => ({
  id, question: 'Why three tries?', status: 'answered', answer: 'The **old** client retried three times.', reason: null, asked: '2m ago', answered: '1m ago',
  advisor: 'fake-advisor', askedAuthor: 1, ...o,
});
const NO_ADVICE = { consults: {}, checks: {} };

function withBriefing(o: { read?: boolean } = {}): Page {
  const p = loadPage();
  const board = { ...BOARD, tasks: [taskView('demo.1'), { ...taskView('demo.2'), state: 'converged', briefing: briefed({ read: !!o.read }) }], advice: NO_ADVICE };
  p.run(`B = ${JSON.stringify(board)}; runCommand(':attention'); S.focus = 0; render();`);
  return p;
}

test('b on a [converged] item opens the briefing, rendered with its round and questions, the advisor beside it; each opening counts as a read', async () => {
  const p = withBriefing();
  assert.match(p.panes()[0]!.text, /briefingb reads it, with the advisor beside it/);
  p.run("key('b');");
  assert.equal(p.run('DLG.kind'), 'briefing');
  const d = dialog(p);
  assert.match(d.text, /^acme workspacedemo\.2 · your briefing from the advisor/);
  assert.ok(d.all().some((e) => e.className === 'row' && e.text === 'round2 · commit abcdef1234'));
  assert.ok(d.all().some((e) => e.className === 'row' && e.text === 'questionsit asked the author 2 questions: Judgment calls 2'));
  assert.deepEqual(d.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['demo.2 · your briefing from the advisor', 'Where I disagree', 'The bigger picture']);
  await settle();
  assert.deepEqual(p.sent, [{ cmd: 'briefing', args: ['read', 'demo.2', 'B3'] }], 'the read is recorded, of the briefing shown');
  // One box, for a question to the advisor about this briefing.
  assert.equal(areas(p).length, 1);
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'briefing:demo.2');
  assert.equal(areas(p)[0]!.attrs['rows'], '5');
  assert.match(d.text, /No questions to the advisor about it yet\./);
  // A board refresh while it is open redraws it: not another read.
  const refreshed = (o: Record<string, unknown>) =>
    JSON.stringify({ ...BOARD, tasks: [taskView('demo.1'), { ...taskView('demo.2'), state: 'converged', briefing: briefed({ read: true, ...o }) }], advice: NO_ADVICE });
  p.run(`applyBoard(${refreshed({})});`);
  await settle();
  assert.equal(p.sent.length, 1, 'a refresh is not a read');
  // A later convergence's briefing, first shown while the dialog is open, is read then.
  p.run(`applyBoard(${refreshed({ id: 4, round: 3 })});`);
  await settle();
  assert.deepEqual(p.sent, [{ cmd: 'briefing', args: ['read', 'demo.2', 'B3'] }, { cmd: 'briefing', args: ['read', 'demo.2', 'B4'] }]);
  // Read before: opening it again is another read, which counts. :briefing opens it too.
  const q = withBriefing({ read: true });
  q.run("runCommand(':briefing demo.2');");
  await settle();
  assert.equal(q.run('DLG.kind'), 'briefing');
  assert.deepEqual(q.sent, [{ cmd: 'briefing', args: ['read', 'demo.2', 'B3'] }]);
});

test("b from an attention item shows that item's session under the heading, for the briefing and for the brief, and keeps it current", async () => {
  const live = attachOf(true, 'author fake-author', 'demo.2.author');
  const ended = attachOf(false, 'author fake-author', 'demo.2.author');
  const conv = (attach: unknown) => ({ ...item('converged', 'converged:demo.2:3', 'demo.2', 'ack demo.2'), attach });
  const board = (attach: unknown, o: { briefing?: boolean; brief?: string | null } = {}) => ({
    ...BOARD, names: { 'demo.2': 'retry limits' }, advice: NO_ADVICE,
    tasks: [taskView('demo.1'), { ...taskView('demo.2'), name: 'retry limits', state: 'converged', brief: o.brief === undefined ? null : o.brief, briefing: o.briefing === false ? null : briefed({ read: true }) }],
    attention: attach === undefined ? [] : [conv(attach)],
  });
  const lineAfterHeading = (p: Page) => {
    const d = dialog(p).children[0]!;
    const h2 = d.children.findIndex((e) => e.tagName === 'H2');
    return { heading: d.children[h2]!.text, line: d.children[h2 + 1]! };
  };

  // The briefing: the author's session, live, then ended, then the item gone once acknowledged.
  const p = loadPage();
  p.run(`B = ${JSON.stringify(board(live))}; runCommand(':attention'); S.focus = 0; render(); key('b');`);
  assert.equal(p.run('DLG.kind'), 'briefing');
  let { heading, line } = lineAfterHeading(p);
  assert.equal(heading, 'demo.2 retry limits · your briefing from the advisor');
  assert.match(line.className, /\battach\b/);
  assert.equal(line.all().find((e) => e.tagName === 'CODE')!.text, "tmux attach -t '=cb-demo-2-author'");
  p.run(`applyBoard(${JSON.stringify(board(ended))});`);
  ({ line } = lineAfterHeading(p));
  assert.equal(line.all().find((e) => e.tagName === 'CODE'), undefined, 'no dead command');
  assert.match(line.text, /^author fake-author's session has ended \(ended\).*callboard retry demo\.2\.author$/);
  p.run(`applyBoard(${JSON.stringify(board(undefined))});`);
  ({ line } = lineAfterHeading(p));
  assert.match(line.text, /^The attention item this opened from is gone/);

  // The brief, before any session starts (no briefing yet): the same line.
  const q = loadPage();
  q.run(`B = ${JSON.stringify(board(ended, { briefing: false, brief: '# Brief' }))}; runCommand(':attention'); S.focus = 0; render(); key('b');`);
  assert.equal(q.run('DLG.kind'), 'brief');
  ({ heading, line } = lineAfterHeading(q));
  assert.equal(heading, 'demo.2 retry limits · edit the brief');
  assert.match(line.text, /^author fake-author's session has ended/);
  q.run(`applyBoard(${JSON.stringify(board(live, { briefing: false, brief: '# Brief' }))});`);
  ({ line } = lineAfterHeading(q));
  assert.equal(line.all().find((e) => e.tagName === 'CODE')!.text, "tmux attach -t '=cb-demo-2-author'");

  // The brief of a task that has started, read from the server.
  const r = loadPage();
  r.run(`B = ${JSON.stringify(board(live, { briefing: false, brief: null }))}; fetch = () => Promise.resolve({ json: () => Promise.resolve({ ok: true, title: 't', brief: '# Brief' }) }); runCommand(':attention'); S.focus = 0; render(); key('b');`);
  await settle(); await settle(); await settle();
  assert.equal(r.run('DLG.kind'), 'brief-read');
  ({ heading, line } = lineAfterHeading(r));
  assert.equal(heading, 'demo.2 retry limits · the brief');
  assert.equal(line.all().find((e) => e.tagName === 'CODE')!.text, "tmux attach -t '=cb-demo-2-author'");

  // A board that comes while the brief is read: the dialog opens with that board's line, never the one from before.
  const w = loadPage();
  w.run(`B = ${JSON.stringify(board(live, { briefing: false, brief: null }))}; var release; fetch = () => new Promise((ok) => { release = () => ok({ json: () => Promise.resolve({ ok: true, title: 't', brief: '# Brief' }) }); }); runCommand(':attention'); S.focus = 0; render(); key('b');`);
  await settle();
  w.run(`applyBoard(${JSON.stringify(board(ended, { briefing: false, brief: null }))});`);
  w.run('release();');
  await settle(); await settle(); await settle();
  assert.equal(w.run('DLG.kind'), 'brief-read');
  ({ line } = lineAfterHeading(w));
  assert.equal(line.all().find((e) => e.tagName === 'CODE'), undefined, 'the ended session: no command');
  assert.match(line.text, /^author fake-author's session has ended/);
  // And when the item went in the meantime.
  const g = loadPage();
  g.run(`B = ${JSON.stringify(board(live, { briefing: false, brief: null }))}; var release; fetch = () => new Promise((ok) => { release = () => ok({ json: () => Promise.resolve({ ok: true, title: 't', brief: '# Brief' }) }); }); runCommand(':attention'); S.focus = 0; render(); key('b');`);
  await settle();
  g.run(`applyBoard(${JSON.stringify(board(undefined, { briefing: false, brief: null }))});`);
  g.run('release();');
  await settle(); await settle(); await settle();
  ({ line } = lineAfterHeading(g));
  assert.match(line.text, /^The attention item this opened from is gone/);

  // A queued task with no roles planned: its [ready] item's line says so (the board's note), and b shows it.
  const n = loadPage();
  const none = { command: null, note: 'demo.2 has no session yet, so there is nothing to attach to; to give it one: callboard plan demo.2, then callboard start demo.2' };
  n.run(`B = ${JSON.stringify({ ...board(undefined, { briefing: false, brief: '# Brief' }), attention: [{ ...item('ready', 'ready:demo.2', 'demo.2', 'start demo.2'), attach: none }] })}; runCommand(':attention'); S.focus = 0; render(); key('b');`);
  assert.equal(n.run('DLG.kind'), 'brief');
  ({ line } = lineAfterHeading(n));
  assert.equal(line.text, none.note);

  // Opened from a task, not an item: no line.
  const t = loadPage();
  t.run(`B = ${JSON.stringify(board(live))}; runCommand(':briefing demo.2');`);
  ({ line } = lineAfterHeading(t));
  assert.doesNotMatch(line.className, /\battach\b/);
});

test('the briefing pane asks the advisor from the start: with no briefing, while one is on its way, and after one; and asks for one when none is coming', async () => {
  const p = loadPage();
  const board = (briefing: unknown) => JSON.stringify({ ...BOARD, tasks: [taskView('demo.1'), { ...taskView('demo.2'), state: 'converged', briefing }], advice: NO_ADVICE });
  const pane = () => dialog(p).all().find((e) => e.attrs['aria-label'] === 'The briefing on demo.2')!;
  p.run(`B = ${board(null)}; runCommand(':briefing demo.2');`);
  assert.equal(p.run('DLG.kind'), 'briefing', 'it opens with no briefing');
  assert.equal(pane().text, 'No briefing on demo.2. Ask the advisor beside this, or ask for a briefing.');
  const box = areas(p).find((e) => e.attrs['data-ask'] === 'briefing:demo.2')!;
  assert.ok(box, 'the ask box is there');
  assert.equal(button(p, 'Ask for a briefing')!.hidden, false);
  button(p, 'Ask for a briefing')!.fire('click');
  await settle();
  assert.deepEqual(p.sent, [{ cmd: 'briefing', args: ['ask', 'demo.2'] }]);
  // On its way: the same box, what it waits for, and no second request.
  type(box, 'Why three');
  p.run(`applyBoard(${board(briefed({ status: 'briefing', text: null, line: 'the advisor is reading the change', written: '', offered: false }))});`);
  assert.equal(pane().text, 'the advisor is reading the change');
  assert.equal(button(p, 'Ask for a briefing')!.hidden, true);
  assert.ok(dialog(p).contains(box));
  assert.equal(box.value, 'Why three');
  // Written: nothing to ask for, unless a later round converged without one.
  p.run(`applyBoard(${board(briefed())});`);
  assert.equal(button(p, 'Ask for a briefing')!.hidden, true);
  p.run(`applyBoard(${board(briefed({ askable: true }))});`);
  assert.equal(button(p, 'Ask for a briefing')!.hidden, false);
  p.run(`applyBoard(${board(briefed({ status: 'failed', text: null, line: 'the briefing failed: x', askable: true }))});`);
  assert.equal(button(p, 'Ask for a briefing')!.hidden, false);
});

test('Ask for a briefing that is refused says why in the pane', async () => {
  const p = loadPage({ reply: { ok: false, output: 'the advisor is off for this work' } });
  p.run(`B = ${JSON.stringify({ ...BOARD, advice: NO_ADVICE })}; runCommand(':briefing demo.2');`);
  button(p, 'Ask for a briefing')!.fire('click');
  await settle(); await settle();
  assert.match(dialog(p).all().find((e) => e.attrs['role'] === 'alert' && e.text)!.text, /the advisor is off for this work/);
});

test('Ask sends your question about what you read through advisor consult; the answer shows beside it once the board has it', async () => {
  const p = withBriefing({ read: true });
  p.run("key('b');");
  const ask = button(p, 'Ask')!;
  assert.equal(ask.disabled, true, 'nothing written yet');
  type(areas(p)[0]!, 'Why three tries?');
  assert.equal(ask.disabled, false);
  ask.fire('click');
  await settle(); await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'advisor', args: ['consult', 'briefing:demo.2', '--question=Why three tries?'] });
  assert.equal(areas(p)[0]!.value, '', 'the box is emptied once asked');
  // The board brings the question, waiting, then the answer, rendered, with who answered and what it asked the author.
  const board = (c: unknown) => JSON.stringify({ ...BOARD, tasks: [taskView('demo.1'), { ...taskView('demo.2'), state: 'converged', briefing: briefed({ read: true }) }], advice: { consults: { 'briefing:demo.2': [c] }, checks: {} } });
  p.run(`applyBoard(${board(consult(1, { status: 'waiting', answer: null, answered: '', reason: null, askedAuthor: 0 }))});`);
  assert.match(dialog(p).text, /C1 · you asked 2m agoWhy three tries\?waiting for fake-advisor/);
  p.run(`applyBoard(${board(consult(1))});`);
  const entry = dialog(p).all().find((e) => e.dataset['consult'] === 'C1')!;
  assert.match(entry.text, /Why three tries\?The old client retried three times\.fake-advisor answered 1m ago, after asking the author 1 question/);
  assert.ok(entry.all().some((e) => e.tagName === 'STRONG' && e.text === 'old'), 'the answer is rendered as Markdown');
});

test("the PR-body dialog shows what the advisor says above the body, and names the comment that goes with Approve; an edited body you approve waits for the advisor's check, its findings show, and Approve anyway sends --anyway", async () => {
  const p = loadPage({ reply: { ok: true, output: 'your version of the body is saved as /h/documents/Q7/v2-developer.md\nQ7: the advisor checks your body before it goes to the author (K1).' } });
  const tasks = [{ ...taskView('demo.1'), briefing: briefed({ read: true }) }, taskView('demo.2')];
  const board = (checks: unknown, attention = QBOARD.attention) => JSON.stringify({ ...QBOARD, attention, tasks, advice: { consults: {}, checks } });
  p.run(`B = ${board({})}; runCommand(':attention'); S.focus = 1; render(); $('dialog').scrollTop = 172; key('a');`);
  const d = dialog(p);
  assert.ok(d.children[0]!.className.includes('wide'));
  // It opens at the top, with the focus on the briefing, so the keyboard scrolls it; i still edits the body.
  const briefingBox = d.all().find((e) => e.attrs['aria-label'] === 'The briefing on demo.1')!;
  assert.equal(El.focused, briefingBox);
  assert.equal(p.run("$('dialog').scrollTop"), 0);
  keydown(p, 'i', briefingBox);
  assert.equal(El.focused, areas(p)[0]);
  assert.match(d.text, /what the advisor saysround 2 · commit abcdef1234Where I disagree/);
  assert.match(d.text, /Approve also posts the advisor's briefing B3, above, as a comment on the PR, where anyone who can read the repository sees it\./);
  // The briefing first, full width and on its own scroll; then the body, with the advisor's hold line and panel beside it.
  const top = d.all().find((e) => e.className === 'briefing-top')!;
  const cols = d.all().find((e) => e.className === 'beside')!;
  assert.equal(top.hidden, false);
  assert.equal(top.parent, cols.parent, 'the briefing is not in a column: it spans the dialog');
  assert.ok(top.parent!.children.indexOf(top) < top.parent!.children.indexOf(cols), 'the briefing comes before the body');
  assert.ok(top.all().some((e) => e.className === 'report' && e.attrs['tabindex'] === '0'), 'the briefing scrolls with the keyboard');
  assert.ok(cols.children[0]!.all().some((e) => e.attrs['aria-label'] === 'PR body'), 'the body, in the left column');
  assert.ok(cols.children[1]!.all().some((e) => e.attrs['data-ask'] === 'pr-body:Q7'), 'the advisor, beside the body');
  const [body, , ask] = areas(p);
  assert.equal(ask!.attrs['data-ask'], 'pr-body:Q7', 'the advisor, for this PR body');
  assert.equal(ask!.attrs['rows'], '5');
  assert.equal(button(p, 'Approve anyway')!.hidden, true, 'no check yet');

  // Approve with your edits: the advisor checks them first, so the dialog stays.
  const edited = DOC.replace('The body was a path.', 'It is fully tested.');
  type(body!, edited);
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', `--body=${edited}`, '--briefing=B3'] });
  assert.equal(dialog(p).hidden, false);
  assert.equal(p.run('DLG.checking'), true);
  p.run(`applyBoard(${board({ Q7: { id: 1, status: 'waiting', reason: null, findings: null, items: [], version: 2, decision: null, asked: 'now' } })});`);
  assert.match(dialog(p).text, /The advisor is checking your body \(v2, K1, asked now\)\. If it finds nothing, your approval goes to fake-author at once\./);
  p.run(`applyBoard(${board({ Q7: { id: 1, status: 'findings', reason: null, findings: '-', items: [{ kind: 'overstated', text: '"fully tested": one test covers it.' }], version: 2, decision: null, asked: '1m ago' } })});`);
  assert.match(dialog(p).text, /The advisor's check of your body v2 found 1 thing to look at \(K1\)\. Fix the body and Approve again, or Approve anyway, which is recorded\.\[overstated\] "fully tested": one test covers it\./);
  assert.equal(button(p, 'Approve anyway')!.hidden, false);

  // Approve anyway: your body, past the check.
  p.run("runAction = (cmd, args) => capture(cmd, args).then(() => ({ ok: true, output: 'approved without the advisor\\'s check K1 and its finding; that is recorded\\nQ7 answered' }));");
  button(p, 'Approve anyway')!.fire('click');
  await settle(); await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', `--body=${edited}`, '--anyway', '--briefing=B3'] });
  assert.equal(p.run('DLG'), null);
});

/** QBOARD with demo.1's briefing, and Q7's line on where the advisor stands. */
const approval = (briefing: unknown, line: string | null, o: Record<string, unknown> = {}) => JSON.stringify({
  ...QBOARD, attention: (QBOARD.attention as { question?: { id: number } }[]).map((i) => i.question?.id === 7 ? { ...i, question: { ...i.question, advisor: line } } : i),
  tasks: [{ ...taskView('demo.1'), briefing, ...o }, taskView('demo.2')], advice: NO_ADVICE,
});
const LOOK = { id: 7, question: 7, findings: '[overstated] The TL;DR says "never"; one path still does. `a.ts:3`', read: false };

test("the PR-body dialog has one line on where the advisor stands, and a box only when it says something: one that comes while the dialog is open shows, and is what Approve names", async () => {
  const p = loadPage();
  p.run(`B = ${approval(null, null)}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  const d = dialog(p);
  const top = d.all().find((e) => e.className === 'briefing-top')!;
  const line = d.all().find((e) => e.className.includes('advisor-line'))!;
  const posts = d.all().find((e) => e.className.includes('posts-line'))!;
  assert.deepEqual([top.hidden, line.hidden, posts.hidden], [true, true, true], 'no advisor on this work: nothing about it but the box to ask it');
  assert.ok(areas(p).some((e) => e.attrs['data-ask'] === 'pr-body:Q7'));
  assert.equal(El.focused, d.all().find((e) => e.className === 'preview'), 'the body opens rendered, with the focus on it');

  p.run(`applyBoard(${approval(briefed({ status: 'briefing', text: null, offered: false }), 'The advisor is still reading the change; approving does not wait for it.')});`);
  assert.equal(line.text, 'The advisor is still reading the change; approving does not wait for it.');
  assert.deepEqual([top.hidden, line.hidden, posts.hidden], [true, false, true]);

  // Nothing to add: the line says so. No box, no read to count, nothing to post.
  p.run(`applyBoard(${approval(briefed({ text: 'The advisor has nothing to add.', nothing: true, offered: false }), 'The advisor has nothing to add.')});`);
  assert.equal(line.text, 'The advisor has nothing to add.');
  assert.deepEqual([top.hidden, posts.hidden], [true, true]);
  assert.deepEqual(p.sent, []);

  p.run(`applyBoard(${approval(briefed(), 'The advisor disagrees with the PR on something.')});`);
  assert.deepEqual([top.hidden, posts.hidden], [false, false]);
  assert.match(top.text, /^what the advisor saysround 2 · commit abcdef1234Where I disagree/);
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', '--briefing=B3'] });
});

test("the PR-body dialog shows what became of each of the advisor's points, records the read of the look they came from, and shows the comment when fixed points are left out of it", () => {
  const p = loadPage();
  const points = [
    { name: 'B3.1', text: 'Three tries is too few.', words: 'The author fixed it in commit abcdef1234: five now.', standing: 'fixed' },
    { name: 'K6.1', text: '[overstated] "fully tested"', words: 'The author kept it: three runs.', standing: 'kept' },
  ];
  const stand = { open: 0, top: 'Nothing the advisor said is still open: 2 settled.', settled: '2 settled (1 fixed, 1 kept), 0 open' };
  p.run(`B = ${approval(briefed({ points, stand, comment: '<!-- callboard briefing B3 -->\nOnly the second point.' }), 'The author answered its 2 points first.')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  const text = dialog(p).text;
  assert.match(text, /2 settled \(1 fixed, 1 kept\), 0 open\s*B3\.1\s*Three tries is too few\.\s*The author fixed it in commit abcdef1234: five now\.\s*K6\.1\s*\[overstated\] "fully tested"\s*The author kept it: three runs\./);
  assert.match(text, /The points the author fixed are left out: the comment is shown below the points\./);
  assert.match(text, /the comment, as Approve posts it\s*Only the second point\./);
  assert.doesNotMatch(text, /<!--/);
  assert.ok(p.sent.some((x) => x.cmd === 'briefing' && x.args[0] === 'read' && x.args.includes('K6')), JSON.stringify(p.sent));
});

for (const where of ['the PR-body dialog', 'the briefing pane']) {
  test(`${where} says first how much of what the advisor said is open, then shows that, and folds what is settled below it`, () => {
    const p = loadPage();
    const points = [
      { name: 'B3.1', text: 'Three tries is too few.', words: 'fixed in abcdef1234: five now', standing: 'fixed' },
      { name: 'K6.1', text: '[wrong] The old limit.', words: 'open: the author says it is fixed, but not in this text: renamed', standing: 'open', on: 'on the text of Q5 at commit 1234567890, which Q7 replaced; 1 commit came after it' },
    ];
    const unread = [{ ref: 'K7', title: 'what it found on the text of Q5 at commit abcdef1234, which Q7 replaced; 2 commits came after it, and the author has not answered it (K7)', text: '- K7.1 [not fixed] "fully tested"' }];
    const stand = { open: 2, top: 'Of what the advisor said, 2 open, 1 settled.', settled: '1 settled (1 fixed, 0 kept), 2 open' };
    const b = briefed({ points, unread, stand, left: '## The bigger picture\n\nA budget per operation comes next.', comment: 'A budget per operation comes next.' });
    p.run(`B = ${approval(b, 'x')}; ${where === 'the briefing pane' ? "runCommand(':briefing demo.1');" : "runCommand(':attention'); S.focus = 1; render(); key('a');"}`);
    const text = dialog(p).text;
    const at = ['Of what the advisor said, 2 open', 'A budget per operation', 'on the text of Q5 at commit 1234567890', '[wrong] The old limit.', 'what it found on the text of Q5 at commit abcdef1234', '1 settled (1 fixed, 0 kept), 2 open', 'Three tries is too few.'].map((x) => text.indexOf(x));
    assert.ok(at.every((x, i) => x >= 0 && (!i || x > at[i - 1]!)), `${at.join(' ')}\n${text}`);
    assert.equal(text.split('Three tries is too few').length, 2, 'once, among the settled ones');
    const fold = () => dialog(p).all().find((e) => e.className === 'settled')! as El & { open?: boolean };
    assert.ok(!fold().open, 'folded');
    // A board refresh draws the dialog anew: a fold you opened stays open.
    fold().open = true;
    fold().fire('toggle');
    p.run(`applyBoard(${approval(b, 'x')});`);
    assert.ok(fold().open);
    // The author answers the finding while the dialog is open: it is among the settled ones alone.
    const answered = { ...b, unread: [], points: [...points, { name: 'K7.1', text: '[not fixed] "fully tested"', words: 'kept: three runs', standing: 'kept' }] };
    p.run(`applyBoard(${approval(answered, 'x')});`);
    assert.doesNotMatch(dialog(p).text, /has not answered it/);
  });
}

test('a briefing that would not go on the PR is shown, and Approve names none', async () => {
  const p = loadPage();
  p.run(`B = ${approval(briefed({ offered: false }), 'The advisor disagrees.')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  assert.equal(dialog(p).all().find((e) => e.className === 'briefing-top')!.hidden, false);
  assert.equal(dialog(p).all().find((e) => e.className.includes('posts-line'))!.hidden, true);
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve'] });
});

test('a comment that asks for changes names no briefing', async () => {
  const p = loadPage();
  p.run(`B = ${approval(briefed({ read: true }), 'x')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  type(areas(p)[1]!, 'Say it shorter.');
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--comment=Say it shorter.'] });
});

test("the PR-body dialog records one read of what it shows: the briefing, and what the advisor found in the PR's text, each when it first shows", () => {
  const p = loadPage({});
  const reads = () => p.sent.filter((x: { cmd: string }) => x.cmd === 'briefing').map((x: { args: string[] }) => x.args.join(' '));
  p.run(`B = ${approval(briefed(), 'x')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  assert.deepEqual(reads(), ['read demo.1 B3']);
  p.run(`applyBoard(${approval(briefed(), 'x')});`);
  assert.equal(reads().length, 1, 'a board refresh redraws the same briefing, which is no new read');
  p.run(`applyBoard(${approval(briefed({ look: LOOK }), 'x')});`);
  assert.deepEqual(reads(), ['read demo.1 B3', 'read demo.1 K7'], 'the findings alone: the briefing was counted');
  assert.match(dialog(p).all().find((e) => e.className === 'briefing-top')!.text, /what it found in the PR's text \(K7\)\[overstated\] The TL;DR says "never"; one path still does\./);
  // Findings with a briefing that has nothing to add: the box holds the findings alone.
  const q = loadPage({});
  q.run(`B = ${approval(briefed({ nothing: true, offered: false, text: 'The advisor has nothing to add.', look: LOOK }), 'x')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  const top = dialog(q).all().find((e) => e.className === 'briefing-top')!;
  assert.equal(top.hidden, false);
  assert.doesNotMatch(top.text, /nothing to add/);
  assert.deepEqual(q.sent.at(-1), { cmd: 'briefing', args: ['read', 'demo.1', 'K7'] });
  // A look at an earlier question's text is not about this one.
  const r = loadPage({});
  r.run(`B = ${approval(briefed({ look: { ...LOOK, question: 5 } }), 'x')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  assert.doesNotMatch(dialog(r).text, /what it found/);
});

test("the PR-body dialog shows a finding on the text this one replaced, records its read, and keeps it while the dialog is open", () => {
  const p = loadPage();
  const K6 = { ref: 'K6', title: "what it found in the PR's text for Q5, which you have not read (K6)", text: '- [overstated] "fully tested"' };
  p.run(`B = ${approval(briefed({ nothing: true, offered: false, unread: [K6] }), 'x')}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  const top = dialog(p).all().find((e) => e.className === 'briefing-top')!;
  assert.equal(top.hidden, false);
  assert.match(top.text, /for Q5, which you have not read \(K6\)\[overstated\] "fully tested"/);
  p.run(`applyBoard(${approval(briefed({ nothing: true, offered: false }), 'x')});`);
  assert.equal(top.hidden, false);
  assert.match(top.text, /fully tested/, 'read, so gone from the board, but still before you');
  assert.deepEqual(p.sent.map((x: { args: string[] }) => x.args.join(' ')), ['read demo.1 K6']);
});

test("the briefing pane shows what the advisor found in the PR's text under the briefing, and one read counts both", async () => {
  const p = loadPage();
  p.run(`B = ${approval(briefed({ look: LOOK }), 'x')}; runCommand(':briefing demo.1');`);
  await settle();
  assert.match(dialog(p).text, /A budget per operation comes next\.what it found in the PR's text \(K7\)\[overstated\]/);
  assert.deepEqual(p.sent, [{ cmd: 'briefing', args: ['read', 'demo.1', 'B3', 'K7'] }]);
});

test('the briefing pane shows an earlier disagreement you have not read, records its read, and keeps it while the pane is open', async () => {
  const p = loadPage();
  const B1 = { ref: 'B1', title: 'an earlier briefing you have not read (B1, on round 1)', text: '- A cold start waits longer.' };
  p.run(`B = ${approval(briefed({ nothing: true, text: 'Nothing to add.', unread: [B1] }), 'x')}; runCommand(':briefing demo.1');`);
  await settle();
  assert.match(dialog(p).text, /Nothing to add\.an earlier briefing you have not read \(B1, on round 1\)A cold start waits longer\./);
  assert.deepEqual(p.sent.map((x: { args: string[] }) => x.args.join(' ')), ['read demo.1 B3', 'read demo.1 B1']);
  p.run(`applyBoard(${approval(briefed({ nothing: true, text: 'Nothing to add.' }), 'x')});`);
  assert.match(dialog(p).text, /A cold start waits longer\./, 'read, so gone from the board, but still before you');
  assert.equal(p.sent.length, 2);
});

test('with nothing found, the approval goes by itself: the dialog closes and says so', async () => {
  const p = loadPage({ reply: { ok: true, output: 'Q7: the advisor checks your body before it goes to the author (K1).' } });
  const board = (attention: unknown, thread: unknown[] = []) => JSON.stringify({ ...QBOARD, attention, tasks: [{ ...taskView('demo.1'), thread }, taskView('demo.2')], advice: { consults: {}, checks: {} } });
  p.run(`B = ${board(QBOARD.attention)}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  type(areas(p)[0]!, DOC.replace('path', 'file'));
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.equal(p.run('DLG.checking'), true);
  p.run(`applyBoard(${board([QBOARD.attention[0], QBOARD.attention[2]], [{ label: 'Q7', status: 'answered', text: 'PR body ready', answer: 'open it. Use the body at /h/documents/Q7/v2-developer.md' }])});`);
  assert.equal(p.run('DLG'), null);
  assert.equal(p.run('convos.length'), 0, 'the question is answered: no conversation stays for it');
  assert.equal(String(p.run('S.msg')), "Q7: you approved your edited body, which the advisor's check found nothing in; it went to demo.1's author.");
});

test('a question gone from the board while the advisor checks your edit, with the review thread unreadable: the dialog stays and claims nothing, until the board says what became of it (I508)', async () => {
  const gone = [QBOARD.attention[0], QBOARD.attention[2]];
  const edited = DOC.replace('path', 'file');
  const start = async () => {
    const storage = memoryStore();
    const p = loadPage({ storage, reply: { ok: true, output: 'Q7: the advisor checks your body before it goes to the author (K1).' } });
    const show = (attention: unknown, thread: unknown[] = [], commit = 'a'.repeat(40)) => JSON.stringify({
      ...QBOARD, attention: (attention as { question?: { id: number } }[]).map((i) => (i.question?.id === 7 ? { ...i, question: { ...i.question, commit } } : i)),
      tasks: [{ ...taskView('demo.1'), thread }, taskView('demo.2')], advice: { consults: {}, checks: {} },
    });
    p.run(`B = ${show(QBOARD.attention)}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
    type(areas(p)[0]!, edited);
    button(p, 'Approve')!.fire('click');
    await settle();
    p.run(`applyBoard(${show(gone)});`);
    assert.equal(p.run('DLG && DLG.kind'), 'answer');
    assert.match(dialog(p).text, /Q7 is not open now, and the board cannot say what became of it: your approval may not have gone\. Your text is kept\./);
    assert.match([...storage.data.values()].join(), /The body was a file/);
    assert.doesNotMatch(String(p.run('S.msg')), /it went to/);
    return { p, show };
  };
  // Readable again: it had gone.
  const sent = await start();
  sent.p.run(`applyBoard(${sent.show(gone, [{ label: 'Q7', status: 'answered', text: 'x', answer: 'open it. Use the body at /h/documents/Q7/v2-developer.md' }])});`);
  assert.equal(sent.p.run('DLG'), null);
  assert.match(String(sent.p.run('S.msg')), /it went to demo\.1's author/);
  // Open again, for the same revision: nothing to say. For a newer one: this form is for the older.
  const same = await start();
  same.p.run(`applyBoard(${same.show(QBOARD.attention)});`);
  assert.doesNotMatch(dialog(same.p).text, /cannot say|newer revision/);
  const newer = await start();
  newer.p.run(`applyBoard(${newer.show(QBOARD.attention, [], 'b'.repeat(40))});`);
  assert.match(dialog(newer.p).text, /Q7 asks again, for a newer revision than this form shows: close this and open Q7 again to approve that one\. Your text is kept\./);
});

test('the command to send a failed approval again from a terminal names the commit the form showed (I508)', async () => {
  const p = loadPage();
  const i = prItem(7, 'pr-body');
  p.run(`B = ${JSON.stringify({ ...QBOARD, attention: [{ ...i, question: { ...i.question, commit: 'a'.repeat(40) } }] })}; runCommand(':attention'); render(); key('a');`);
  p.run("runAction = (cmd, args) => capture(cmd, args).then(() => ({ ok: false, output: 'the database is locked' }));");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.match(String(p.run('retryText(DLG)')), /callboard answer Q7 --approve --commit a{10}\.$/);
});

test('a newer revision that goes to review while the advisor checks your edit: the dialog stays, with your text, and says the approval did not go (I508)', async () => {
  const storage = memoryStore();
  const p = loadPage({ storage, reply: { ok: true, output: 'Q7: the advisor checks your body before it goes to the author (K1).' } });
  const board = (attention: unknown, tasks = QBOARD.tasks) => JSON.stringify({ ...QBOARD, attention, tasks, advice: { consults: {}, checks: {} } });
  p.run(`B = ${board(QBOARD.attention)}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  const edited = DOC.replace('path', 'file');
  type(areas(p)[0]!, edited);
  button(p, 'Approve')!.fire('click');
  await settle();
  const waiting = [{ ...taskView('demo.1'), thread: [{ label: 'Q7', status: 'waiting', text: 'Approve?' }] }, taskView('demo.2')];
  p.run(`applyBoard(${board([QBOARD.attention[0], QBOARD.attention[2]], waiting as never)});`);
  assert.equal(p.run('DLG && DLG.kind'), 'answer');
  assert.match(dialog(p).text, /Your approval did not go: a newer revision is under review\. Q7 comes back to you for that one once its review converges\. Your text is kept\./);
  assert.equal(areas(p)[0]!.value, edited);
  assert.match([...storage.data.values()].join(), /The body was a file/);
  assert.doesNotMatch(String(p.run('S.msg')), /it went to/);
});

test('a report shows the advisor beside it, and its pane lists your questions about it', () => {
  const p = withReport();
  p.run(`B.advice = ${JSON.stringify({ consults: { 'report:R2': [consult(4)] }, checks: {} })}; render();`);
  assert.match(p.panes()[0]!.text, /the advisor \(1\)C4 · you asked 2m agoWhy three tries\?/);
  p.run("key('a');");
  assert.equal(areas(p).length, 1);
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'report:R2');
  assert.equal(areas(p)[0]!.attrs['rows'], '5');
  assert.ok(dialog(p).all().some((e) => e.dataset['consult'] === 'C4'));
  // i writes a question for the advisor.
  assert.equal(p.run("DLG.keys({ key: 'i', preventDefault() {} })"), true);
});

const HOLD = {
  advisor: 'fake-advisor', live: true, item: 'briefing:demo.1',
  read: ['your briefing B3 on round 2, which it wrote', 'the case at round 2, commit abcdef1234: the brief, the diff, the review thread, your questions and answers on the task, and its reports'],
};

test('a question whose task an advisor has taken in: its pane says so, and its dialog shows which advisor holds it, what it read, and how to ask it', async () => {
  const p = loadPage();
  const board = (advisor: unknown) => JSON.stringify({ ...QBOARD, tasks: [{ ...taskView('demo.1'), advisor }, taskView('demo.2')], advice: NO_ADVICE });
  p.run(`B = ${board(HOLD)}; runCommand(':attention'); S.focus = 2; render();`);
  assert.match(p.panes()[2]!.text, /advisorfake-advisor has taken in demo\.1: a, then ask it beside your answer/);
  p.run("key('a');");
  const d = dialog(p);
  assert.ok(d.children[0]!.className.includes('wide'));
  assert.ok(d.all().some((e) => e.className === 'row' && e.text === 'holds itfake-advisor, on demo.1 now: your question goes to it'));
  assert.deepEqual(d.all().filter((e) => e.tagName === 'UL' && e.className === 'read').flatMap((e) => e.children.map((x) => x.text)), HOLD.read);
  assert.ok(d.all().some((e) => e.tagName === 'CODE' && e.text === 'callboard advisor consult briefing:demo.1 "<question>"'));
  // Your answer, and beside it the panel for that advisor.
  const [answer, ask] = areas(p);
  assert.equal(answer!.attrs['data-ask'], undefined);
  assert.equal(ask!.attrs['data-ask'], 'briefing:demo.1');
  type(ask!, 'Did the author test the retry cap?');
  button(p, 'Ask')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'advisor', args: ['consult', 'briefing:demo.1', '--question=Did the author test the retry cap?'] });
  // A board refresh: the session moved on, so the next question goes to a fresh one.
  p.run(`applyBoard(${board({ ...HOLD, live: false })});`);
  assert.ok(dialog(p).all().some((e) => e.className === 'row' && e.text === 'holds itfake-advisor; its session has moved on, so your question goes to a fresh advisor session, which reads the same case and the notes'));
});

test('a question whose task no advisor has taken in: neither its pane nor its dialog says anything of the advisor, and opening it asks nothing', async () => {
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...QBOARD, tasks: [{ ...taskView('demo.1'), advisor: null }, taskView('demo.2')], advice: NO_ADVICE })}; runCommand(':attention'); S.focus = 2; render();`);
  assert.doesNotMatch(p.panes()[2]!.text, /advisor/);
  p.run("key('a');");
  await settle();
  const d = dialog(p);
  assert.equal(d.children[0]!.className.includes('wide'), false);
  assert.doesNotMatch(d.text, /advisor/);
  assert.equal(areas(p).length, 1);
  assert.deepEqual(p.sent, [], 'opening the dialog starts nothing');
});

test("a report and a PR body whose task an advisor has taken in show it above the panel; without one, only the panel", () => {
  const holdOf = (p: Page) => dialog(p).all().find((e) => e.className === 'hold-block')!;
  // A report: solo.1 has an advisor that answered a question of yours on it.
  const r = withReport();
  r.run(`B.tasks[0].advisor = ${JSON.stringify({ ...HOLD, live: false, item: 'brief:solo.1', read: ['your 1 question to it on this task (C4), all answered'] })}; render();`);
  assert.match(r.panes()[0]!.text, /fake-advisor has taken in solo\.1: a, then ask it beside the report/);
  r.run("key('a');");
  assert.equal(holdOf(r).hidden, false);
  assert.match(holdOf(r).text, /it readyour 1 question to it on this task \(C4\), all answered/);
  assert.ok(holdOf(r).all().some((e) => e.tagName === 'CODE' && e.text === 'callboard advisor consult report:R2 "<question>"'));
  const bare = withReport();
  bare.run("key('a');");
  assert.equal(holdOf(bare).hidden, true);
  assert.equal(holdOf(bare).text, '');
  assert.equal(areas(bare)[0]!.attrs['data-ask'], 'report:R2', 'the panel stays, as beside every report');
  // A PR body: your briefing above the body, and the advisor that briefed demo.1 beside it, above the panel.
  const p = loadPage();
  p.run(`B = ${JSON.stringify({ ...QBOARD, tasks: [{ ...taskView('demo.1'), briefing: briefed({ read: true }), advisor: HOLD }, taskView('demo.2')], advice: NO_ADVICE })}; runCommand(':attention'); S.focus = 1; render(); key('a');`);
  assert.match(dialog(p).text, /what the advisor saysround 2.*the advisor on this taskholds itfake-advisor, on demo\.1 now/);
  assert.ok(holdOf(p).all().some((e) => e.tagName === 'CODE' && e.text === 'callboard advisor consult pr-body:Q7 "<question>"'));
});

test('a board refresh leaves a focused ask box, its text, and its caret alone, in every dialog that holds an ask panel', async () => {
  const briefedBoard = { ...BOARD, tasks: [taskView('demo.1'), { ...taskView('demo.2'), state: 'converged', briefing: briefed({ read: true }) }], advice: NO_ADVICE };
  const qBoard = { ...QBOARD, tasks: [{ ...taskView('demo.1'), briefing: briefed({ read: true }), advisor: HOLD }, taskView('demo.2')], advice: NO_ADVICE };
  const queued = { ...BOARD, tasks: [{ ...BOARD.tasks[0], brief: '# Brief\n\nWrite it.\n' }, BOARD.tasks[1]], advice: NO_ADVICE };
  const briefFetch = () => Promise.resolve({ json: () => Promise.resolve({ ok: true, title: 't', brief: '# Brief' }) });
  const opens: [string, () => Promise<Page>][] = [
    ['briefing:demo.2', async () => { const p = withBriefing({ read: true }); p.run("key('b');"); return p; }],
    ['report:R2', async () => { const p = withReport(); p.run(`B.advice = ${JSON.stringify(NO_ADVICE)}; key('a');`); return p; }],
    ['pr-body:Q7', async () => { const p = loadPage(); p.run(`B = ${JSON.stringify(qBoard)}; runCommand(':attention'); S.focus = 1; render(); key('a');`); return p; }],
    ['briefing:demo.1', async () => { const p = loadPage(); p.run(`B = ${JSON.stringify(qBoard)}; runCommand(':attention'); S.focus = 2; render(); key('a');`); return p; }],
    ['idea:I3', async () => { const p = withIdeas(); await settle(); p.run("S.ideas.pick = 'I3'; render(); key('a');"); return p; }],
    ['idea:I3', async () => { const p = withIdeas(); await settle(); p.run("S.ideas.pick = 'I3'; render(); key('b');"); return p; }],
    ['brief:demo.1', async () => { const p = loadPage(); p.run(`B = ${JSON.stringify(queued)}; openBrief('demo.1');`); return p; }],
    ['brief:demo.2', async () => { const p = loadPage({ fetch: briefFetch }); p.run(`B = ${JSON.stringify(briefedBoard)}; openBriefRead('demo.2');`); await settle(); await settle(); return p; }],
  ];
  for (const [key, open] of opens) {
    const p = await open();
    const kind = String(p.run('DLG && DLG.kind'));
    const box = areas(p).find((e) => e.attrs['data-ask'] === key);
    assert.ok(box, `${kind}: the ask box for ${key}`);
    box.focus();
    type(box, 'Why three');
    box.setSelectionRange(4, 9);
    p.run('applyBoard(JSON.parse(JSON.stringify(B)));');
    assert.equal(p.run('DLG && DLG.kind'), kind, `${kind}: the dialog stays open`);
    assert.ok(dialog(p).contains(box), `${kind}: the same box is still in the dialog`);
    assert.equal(El.focused, box, `${kind}: the box keeps the focus across a board refresh`);
    assert.equal(box.value, 'Why three', `${kind}: its text`);
    assert.deepEqual([box.selectionStart, box.selectionEnd], [4, 9], `${kind}: its caret and selection`);
  }
});

test(':advisor free <session> runs advisor free, and says what is missing without one', () => {
  const p = withBoard();
  p.run("runCommand(':advisor free advisor-acme.advisor');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'advisor', args: ['free', 'advisor-acme.advisor'] });
  p.run("runCommand(':advisor free');");
  assert.match(String(p.run('S.msg')), /name the advisor session to free/);
  assert.equal(p.sent.length, 1);
});

test("b in ideas asks the advisor about the picked idea; its pane lists what you asked", async () => {
  const p = withIdeas();
  await settle();
  p.run(`S.ideas.pick = 'I3'; B.advice = ${JSON.stringify({ consults: { 'idea:I3': [consult(5, { question: 'One table or two?' })] }, checks: {} })}; render();`);
  assert.match(p.panes()[1]!.text, /the advisor \(1\)C5 · you asked 2m agoOne table or two\?/);
  assert.match(p.panes()[1]!.text, /b ask the advisor/);
  p.run("key('b');");
  assert.equal(p.run('DLG.kind'), 'ask');
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'idea:I3');
  type(areas(p)[0]!, 'Is it worth it?');
  button(p, 'Ask')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'advisor', args: ['consult', 'idea:I3', '--question=Is it worth it?'] });
});

test(':memory shows what the advisor remembers, by kind, and each change with what prompted it, newest first; it has nothing to edit', async () => {
  const p = withBoard();
  const memory = {
    client: 'acme',
    notes: [{ id: 1, kind: 'asks', heading: 'What the developer asks first', topic: 'retries', text: 'Asks how a limit was chosen.', updated: '' }],
    log: [
      { id: 2, note: 1, action: 'change', before: 'asks [retries] Asks about limits.', after: 'asks [retries] Asks how a limit was chosen.', because: 'the developer said so', task: null, during: 'answering your questions about idea I2', at: '2026-12-01T10:00:00Z' },
      { id: 1, note: 1, action: 'add', before: null, after: 'asks [retries] Asks about limits.', because: 'the briefing on demo.1', task: 'demo.1', during: 'writing briefing B1 on demo.1', at: '2026-12-01T09:00:00Z' },
    ],
  };
  // A change made on a task names it as everywhere else, with its name.
  p.run(`B.clients = [{ name: 'acme', profiles: [] }]; B.names = { 'demo.1': 'advisor console' }; var asked = []; fetch = (url) => { asked.push(url); return Promise.resolve({ json: () => Promise.resolve({ ok: true, memory: ${JSON.stringify(memory)} }) }); };`);
  p.run("runCommand(':memory');");
  await settle(); await settle(); await settle();
  assert.deepEqual(Array.from(p.run('asked') as string[]), ['/api/memory?workspace=acme']);
  assert.equal(p.run('DLG.kind'), 'memory');
  const d = dialog(p);
  assert.match(d.text, /^acme workspaceacme · what the advisor remembers/);
  assert.ok(d.all().some((e) => e.className === 'row' && e.text === 'N1[retries] Asks how a limit was chosen.'));
  const changes = d.all().filter((e) => e.className === 'change').map((e) => e.text);
  assert.equal(changes.length, 2);
  assert.match(changes[0]!, /N1 changed− asks \[retries\] Asks about limits\.\+ asks \[retries\] Asks how a limit was chosen\.becausethe developer said soduringanswering your questions about idea I2/);
  assert.match(changes[1]!, /N1 added · demo\.1 advisor console\+ asks \[retries\] Asks about limits\.becausethe briefing on demo\.1duringwriting briefing B1 on demo\.1/);
  assert.equal(areas(p).length, 0, 'read only');
  // With several workspaces and none in view, it asks which.
  const q = withBoard();
  q.run("B.clients = [{ name: 'acme', profiles: [] }, { name: 'beta', profiles: [] }]; runCommand(':memory');");
  assert.match(String(q.run('S.msg')), /^E471: name the workspace: :memory <workspace> \(acme, beta\)/);
});

// ---------------------------------------------------------------- the dialog while its answer goes, and console health

/** A console the test answers by hand: each action waits for the test's reply; a cancel and the health view answer at once. */
function handConsole(health: unknown = null, o: { cancel?: (id: string, known: boolean) => Promise<unknown> } = {}) {
  const actions: { id: string; cmd: string; args: string[]; reply: (r: unknown) => void; fail: (e: Error) => void; unreadable: () => void; aborted: boolean }[] = [];
  const cancels: string[] = [];
  const answer = (r: unknown) => Promise.resolve({ json: () => Promise.resolve(r) });
  const fetch = (url: string, init?: { body?: string; signal?: AbortSignal }) => {
    if (url === '/api/action') {
      const body = JSON.parse(init!.body!) as { id: string; cmd: string; args: string[] };
      return new Promise((ok, fail) => {
        const a = {
          ...body, reply: (r: unknown) => ok({ json: () => Promise.resolve(r) }), fail, aborted: false,
          // The headers came, and the connection dropped in the body.
          unreadable: () => ok({ status: 200, json: () => Promise.reject(new Error('network error')) }),
        };
        init!.signal?.addEventListener('abort', () => { a.aborted = true; fail(new Error('The operation was aborted')); });
        actions.push(a);
      });
    }
    if (url === '/api/cancel') {
      const { id } = JSON.parse(init!.body!) as { id: string };
      cancels.push(id);
      const known = !!actions.find((a) => a.id === id && !a.aborted) && heard.has(id);
      if (o.cancel) return o.cancel(id, known).then((r) => ({ json: () => Promise.resolve(r) }));
      return answer({ ok: true, id, state: known ? 'queued' : 'not-received' });
    }
    if (url.startsWith('/api/health')) return answer(health);
    return Promise.reject(new Error('no network in tests'));
  };
  /** The ids the test has told the page the console has (by an action event), which a default cancel answers as known. */
  const heard = new Set<string>();
  return { actions, cancels, fetch, heard };
}

/** The console's word on an action, as its action event carries it. */
const actEvent = (id: string, state: string, waits: unknown[] = [], more: Record<string, unknown> = {}) => ({
  id, command: 'callboard answer Q7 --approve', target: 'Q7', state, receivedAt: 1000, startedAt: state === 'queued' ? null : 1100, finishedAt: null,
  pid: 77, exit: null, waits, output: '', stopping: null, now: 200_000, ...more,
});
const progressText = (p: Page) => dialog(p).all().find((e) => e.className === 'progress hold')!.text;

test('while your answer goes, the dialog says what it waits on, and closes once the console says it succeeded, before its reply', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  assert.deepEqual([a.cmd, a.args], ['answer', ['Q7', '--approve']]);
  assert.ok(a.id, 'the page names the action');
  assert.equal(progressText(p), 'Sending… 0s');
  assert.equal(button(p, 'Approve')!.disabled, true);
  assert.equal(button(p, 'Cancel')!.disabled, false);

  // No word from the console for a while: the dialog says where to look.
  p.run('DLG.track.sent = Date.now() - 12000; trackAction(DLG, null);');
  assert.match(progressText(p), /^Sending… 12s\. The console has not said it received it: it may be busy \(:7 console health shows what it is doing\), or this browser may be holding the request behind others to the console\. Cancel stops it\.$/);
  // Queued behind an answer sent before on the same question.
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'queued', [{ kind: 'queue', since: 1000, until: null, detail: 'callboard answer Q7 "--comment=first"', behind: 'x' }]))});`);
  assert.match(progressText(p), /^Queued… 12s: waiting for callboard answer Q7 "--comment=first", which you sent before on this question, to finish first\.$/);
  // Its command waits for the tick lock, and the dialog names who holds it, and for how long.
  const lock = { kind: 'tick-lock', since: 1100, until: null, detail: "callboard process 42 (a watcher's pass)", holder: { pid: 42, what: "a watcher's pass", since: 200_000 - 125_000 } };
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'running', [{ kind: 'queue', since: 1000, until: 1100, detail: 'x' }, lock]))});`);
  assert.match(progressText(p), /^Waiting for the tick lock… 12s\. It is held by callboard process 42 \(a watcher's pass\) for 2m 05s; your answer is recorded once it lets go\. :7 console health shows more\.$/);
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'running'))});`);
  assert.equal(progressText(p), 'The console runs callboard answer Q7 --approve… 12s');
  // The console says it succeeded: the dialog closes, though the reply has not come.
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'done', [], { exit: 0, output: 'Q7 answered; Callboard delivers it to the asker when that session is idle' }))});`);
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('convos.length'), 1, "the asker's session takes the item's place");
  // The reply that comes later changes nothing.
  a.reply({ ok: true, id: a.id, state: 'done', output: 'Q7 answered' });
  await settle();
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('convos.length'), 1);
});

test("when the console's reply is lost, the dialog closes once the board shows your answer recorded, and says so", async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /The console's reply did not arrive, so this page cannot tell yet whether your answer was recorded\. It watches the board: once the board shows Q7 answered, this closes by itself\. If the board still shows it open, press Approve to send it again, or run in a terminal: callboard answer Q7 --approve\./);
  assert.equal(button(p, 'Approve')!.disabled, false, 'you can send it again');
  // A board with Q7 still open changes nothing.
  p.run(`applyBoard(${JSON.stringify(QBOARD)});`);
  assert.equal(dialog(p).hidden, false);
  // One with Q7 answered: the dialog closes, and says why.
  const answered = {
    ...QBOARD, attention: [QBOARD.attention[0], QBOARD.attention[2]],
    tasks: QBOARD.tasks.map((t) => (t.id === 'demo.1' ? { ...t, thread: [{ label: 'Q7', text: 'PR body ready (answered via callboard)', tone: 'dim', at: null, status: 'answered', answer: 'open it' }] } : t)),
  };
  p.run(`applyBoard(${JSON.stringify(answered)});`);
  assert.equal(dialog(p).hidden, true);
  // The asker's session took the item's place, and with the question answered, the conversation closed too: it says so last.
  assert.match(String(p.run('S.msg')), /^Q7 answered/);

  // Recorded before the reply was lost: it closes at once.
  p.run(`B = ${JSON.stringify(QBOARD)}; convos.length = 0; S.focus = 2; render(); key('a');`);
  type(areas(p)[0]!, 'per request');
  button(p, 'Send answer')!.fire('click');
  await settle();
  p.run(`B.tasks[0].thread = [{ label: 'Q8', text: 'x', tone: 'dim', at: null, status: 'answered', answer: 'per request' }];`);
  srv.actions[1]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.equal(dialog(p).hidden, true);
  assert.match(String(p.run('S.msg')), /^Q8: The console's reply was lost, but the board shows your answer recorded\.$/);
});

test('a failure or a timeout keeps the dialog open, says what failed, and how to send it again', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.reply({ ok: false, id: srv.actions[0]!.id, state: 'timed-out', output: 'callboard answer Q7 --approve did not finish within 5 min, so the console stopped it.' });
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.equal(progressText(p), '', 'nothing goes any more');
  assert.match(dialog(p).text, /callboard answer Q7 --approve did not finish within 5 min, so the console stopped it\. The board shows whether your answer was recorded; if Q7 is still open, press Approve to send it again, or run in a terminal: callboard answer Q7 --approve\./);
  // A refusal says the console's words.
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[1]!.reply({ ok: false, id: srv.actions[1]!.id, state: 'refused', error: 'no question Q7' });
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /no question Q7/);
});

test("Cancel while the answer goes: one the console has, it cancels; one it confirms it has not received, the page stops waiting for, and the console refuses", async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  const [, comment] = areas(p);
  type(comment!, 'keep this');
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  srv.heard.add(a.id);
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'queued', [{ kind: 'queue', since: 1000, until: null, detail: 'callboard answer Q7 --approve', behind: 'x' }]))});`);
  button(p, 'Cancel')!.fire('click');
  await settle();
  assert.deepEqual(srv.cancels, [a.id]);
  assert.equal(dialog(p).hidden, false, 'Cancel cancels the answer, not the dialog');
  assert.match(progressText(p), /^Cancelling… \d+s$/);
  a.reply({ ok: false, id: a.id, state: 'cancelled', output: 'cancelled before its command started; nothing was run' });
  await settle();
  assert.match(dialog(p).text, /Cancelled: cancelled before its command started; nothing was run\. Your drafts are kept: Press Approve to send it again, or answer it in a terminal with callboard answer\./);
  assert.equal(areas(p)[1]!.value, 'keep this');

  // Not received yet, as the console confirms: the page stops waiting for the request, and the console refuses it if it comes.
  button(p, 'Approve')!.fire('click');
  await settle();
  const b = srv.actions[1]!;
  button(p, 'Cancel')!.fire('click');
  await settle();
  await settle();
  assert.equal(b.aborted, true);
  assert.deepEqual(srv.cancels, [a.id, b.id]);
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /Cancelled before the console received it: it refuses it if it still comes, so nothing was sent\. Your drafts are kept: Press Approve to send it again/);
  assert.equal(button(p, 'Approve')!.disabled, false);
  // With nothing going, Cancel closes the dialog, as always.
  button(p, 'Cancel')!.fire('click');
  assert.equal(dialog(p).hidden, true);
});

const V1 = { commit: 'aaaaaaaaaaaa', changed: false, page: '111111111111', id: 'aaaaaaaaaaaa:111111111111' };
const V2 = { commit: 'bbbbbbbbbbbb', changed: true, page: '222222222222', id: 'bbbbbbbbbbbb+:222222222222' };

test('a console restarted with another Callboard: the notice says to reload this page, and the health tab warns', () => {
  const p = loadPage({ version: V1, search: '?token=t' });
  p.run(`B = ${JSON.stringify(BOARD)}; render();`);
  const es = FakeEvents.all.at(-1)!;
  es.fire('hello', { data: JSON.stringify({ version: V1, startedAt: 1, pid: 10 }) });
  assert.equal(notice(p).shown, false, 'the same Callboard: nothing to say');
  assert.equal(p.byId('tabs').children[6]!.text, ':7 console health');
  // The console restarts with another, and the stream reconnects.
  es.fire('hello', { data: JSON.stringify({ version: V2, startedAt: 2, pid: 11 }) });
  assert.equal(notice(p).short, '⚠ page outdated');
  assert.match(notice(p).full, /^This page is older than the console\. The console was restarted with Callboard bbbbbbbbbbbb with changes not committed, page 222222222222; this page came from Callboard aaaaaaaaaaaa, page 111111111111\. Reload it to use the console's page: until then, what you do here may not work as it shows\. You come back to where you are, with what you typed\.$/);
  assert.equal(notice(p).reload, true, 'Reload is beside it, one press away');
  // With an old board too, the short text says the more serious, and the full text both.
  p.run("applyState({ building: null, age: 40, error: null, restarted: null });");
  assert.equal(notice(p).short, '⚠ page outdated');
  assert.match(notice(p).full, /^This page is older.*This board is from 40s ago\./);
  assert.equal(p.byId('tabs').children[6]!.text, ':7 console health ⚠');
  // A page served with no version (a test's) never says so.
  const q = loadPage({ search: '?token=t' });
  FakeEvents.all.at(-1)!.fire('hello', { data: JSON.stringify({ version: V2, startedAt: 2, pid: 11 }) });
  assert.equal(notice(q).shown, false);
});

test('the console health view: the server and whether this page came from it, the actions and what each waited on, the requests and hold-ups, and the watcher and tick lock', async () => {
  const now = 10_000_000;
  const health = {
    ok: true, now,
    server: { pid: 4242, startedAt: now - 3_725_000, version: V2, node: 'v22.18.0', client: 'acme', pages: 5 },
    board: { building: null, lastBuild: { at: now - 2000, ms: 1200 }, error: null, restarted: null },
    requests: { inFlight: [{ route: 'GET /api/health', since: now }, { route: 'GET /api/screen', since: now - 30_000 }], slow: [{ route: 'GET /api/diff', since: now - 60_000, ms: 2400, status: 200 }] },
    stalls: [{ at: now - 60_000, ms: 242_000, during: ['GET /api/screen (took 4m 02s)'] }],
    actions: [
      { ...actEvent('a2', 'running', [{ kind: 'tick-lock', since: now - 125_000, until: null, detail: "callboard process 42 (a watcher's pass)", holder: { pid: 42, what: "a watcher's pass", since: now - 300_000 } }]), receivedAt: now - 126_000, startedAt: now - 126_000 },
      { ...actEvent('a1', 'done', [{ kind: 'queue', since: now - 200_000, until: now - 197_000, detail: 'callboard ack demo.1', behind: 'a0' }]), receivedAt: now - 200_000, startedAt: now - 197_000, finishedAt: now - 196_500, exit: 0, output: 'Q7 answered; Callboard delivers it' },
      { ...actEvent('a0', 'refused'), command: 'callboard bogus', target: '', startedAt: null, finishedAt: now - 300_000, output: 'the console does not run "bogus"' },
    ],
    watcher: { pid: null, lastPass: new Date(now - 600_000).toISOString(), intervalS: 3, stale: true, sessions: 2, why: "The watcher is not running: the last pass was at 10:00. To start it: callboard watch --interval 3" },
    tickLock: { pid: 42, what: "a watcher's pass", since: now - 300_000, stuck: true, text: "callboard process 42 (a watcher's pass)" },
    waiting: 1,
  };
  const srv = handConsole(health);
  const p = loadPage({ version: V1, fetch: srv.fetch });
  p.run(`B = ${JSON.stringify(BOARD)}; S.server = { version: ${JSON.stringify(V2)} }; runCommand(':health'); render();`);
  assert.equal(p.run('S.mode'), 'health');
  await settle();
  await settle();
  const panes = p.panes();
  assert.deepEqual(panes.map((x) => x.dataset['key']), ['health:server', 'health:actions', 'health:requests', 'health:watcher']);
  const [server, actions, requests, watcher] = panes.map((x) => x.text);
  assert.match(server!, /pid 4242 · up 1h 02m/);
  assert.match(server!, /runsCallboard bbbbbbbbbbbb with changes not committed, page 222222222222/);
  assert.match(server!, /this pageCallboard aaaaaaaaaaaa, page 111111111111: older than the console\. Reload this page to use the console's\./);
  assert.match(server!, /With 5 open, a request can wait in the browser before it reaches the console: close the console tabs you do not use\./);
  assert.match(server!, /boardbuilt \d\d:\d\d:\d\d, in 1\.2s/);
  assert.match(actions!, /1 in flight · 2 ended/);
  assert.match(actions!, /callboard answer Q7 --approve running for 2m 06s/);
  assert.match(actions!, /waiting 2m 05s so far for the tick lock, held by callboard process 42 \(a watcher's pass\)/);
  assert.match(actions!, /done in 3\.5s.*started \+3\.0s · finished \+3\.5s.*queued 3\.0s behind callboard ack demo\.1, sent before it on the same item→ Q7 answered; Callboard delivers it/);
  assert.match(actions!, /callboard bogus not run.*→ the console does not run "bogus"/);
  assert.match(requests!, /for 4m 02s, while serving GET \/api\/screen \(took 4m 02s\)/);
  assert.match(requests!, /GET \/api\/screen for 30s/);
  assert.match(requests!, /GET \/api\/diff took 2\.4s \(200\)/);
  assert.match(watcher!, /watchernot running/);
  assert.match(watcher!, /last pass\d\d:\d\d:\d\d, 10m 00s ago; a pass every 3s/);
  assert.match(watcher!, /The watcher is not running: the last pass was at 10:00\. To start it: callboard watch --interval 3/);
  assert.match(watcher!, /tick lockheld by callboard process 42 \(a watcher's pass\) for 5m 00s/);
  assert.match(watcher!, /If process 42 is stuck: kill 42/);
  assert.match(watcher!, /1 command waits for the tick lock/);

  // The console's word on an action shows at once, without waiting for the next read.
  p.run(`applyAction(${JSON.stringify({ ...actEvent('a3', 'queued'), command: 'callboard park demo.1', receivedAt: now })});`);
  assert.match(p.panes()[1]!.text, /callboard park demo\.1 queued for 0ms/);
  // A console that does not answer: the view says so, and keeps what it said last.
  p.run("HEALTH.error = 'no answer'; renderPanes();");
  assert.match(p.panes()[0]!.text, /The console did not answer the last read \(no answer\)/);
});

test('a cancel the console does not confirm changes nothing: the dialog says your answer may still go, and waits for its outcome', async () => {
  let cancelReply: () => Promise<unknown> = () => Promise.reject(new Error('Failed to fetch'));
  const srv = handConsole(null, { cancel: () => cancelReply() });
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  // No word on it yet, and the cancel fails: the approval may already be running.
  button(p, 'Cancel')!.fire('click');
  await settle();
  await settle();
  assert.equal(a.aborted, false, 'the page keeps waiting for the reply');
  assert.match(dialog(p).text, /The cancel did not reach the console, so your answer may still go: this waits for the console's word on it\./);
  assert.equal(button(p, 'Approve')!.disabled, true);
  assert.doesNotMatch(dialog(p).text, /Cancelled/);
  assert.equal(p.run('MINE.size'), 1, 'it still follows the attempt');
});

test('a cancel the console answers with how the action already ended settles it, though neither its reply nor its word came', async () => {
  let cancelReply: (id: string) => unknown = () => null;
  const srv = handConsole(null, { cancel: (id) => Promise.resolve(cancelReply(id)) });
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  // It failed; the reply and the event are held up somewhere: the cancel's answer says how it ended.
  cancelReply = (id) => ({ ok: true, id, state: 'failed', detail: 'it had already ended: failed', action: { ok: false, id, state: 'failed', command: 'callboard answer Q7 --approve', output: 'Q7 was already answered at 10:00' } });
  button(p, 'Cancel')!.fire('click');
  await settle();
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.equal(progressText(p), '');
  assert.match(dialog(p).text, /Q7 was already answered at 10:00/);
  assert.equal(button(p, 'Approve')!.disabled, false, 'the outcome is in: you can send it again');
  assert.equal(p.run('MINE.size'), 0);
  // Its reply, late, changes nothing.
  a.reply({ ok: true, id: a.id, state: 'done', output: 'Q7 answered' });
  await settle();
  assert.equal(dialog(p).hidden, false);

  // Done: the dialog closes, and says the cancel came too late.
  button(p, 'Approve')!.fire('click');
  await settle();
  cancelReply = (id) => ({ ok: true, id, state: 'done', detail: 'it had already ended: done', action: { ok: true, id, state: 'done', command: 'callboard answer Q7 --approve', output: 'Q7 answered' } });
  button(p, 'Cancel')!.fire('click');
  await settle();
  await settle();
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('S.msg'), 'Q7: Your cancel came too late: your answer went.');
  assert.equal(p.run('MINE.size'), 0);
});

test('a cancel the console confirms it never received settles the dialog, even when the request had already failed', async () => {
  let release: (r: unknown) => void = () => {};
  const srv = handConsole(null, { cancel: () => new Promise((ok) => (release = ok)) });
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  type(areas(p)[1]!, 'keep this');
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  button(p, 'Cancel')!.fire('click');
  await settle();
  // The request fails while the cancel is on its way: for now, the outcome is unknown.
  a.fail(new Error('Failed to fetch'));
  await settle();
  assert.match(dialog(p).text, /The console's reply did not arrive/);
  release({ ok: true, id: a.id, state: 'not-received', detail: 'the console has not received it; if it comes, it is refused, not run' });
  await settle();
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.doesNotMatch(dialog(p).text, /did not arrive/);
  assert.match(dialog(p).text, /Cancelled before the console received it: it refuses it if it still comes, so nothing was sent\. Your drafts are kept/);
  assert.equal(areas(p)[1]!.value, 'keep this');
  assert.equal(p.run('MINE.size'), 0);
});

test('the page lets go of an attempt it no longer follows: one the board shows answered, and one whose dialog you closed', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.unreadable();
  await settle();
  await settle();
  assert.equal(p.run('MINE.size'), 1, 'a lost reply: it still listens for the console\'s word');
  const answered = { ...QBOARD, tasks: QBOARD.tasks.map((t) => (t.id === 'demo.1' ? { ...t, thread: [{ label: 'Q7', text: 'x', tone: 'dim', at: null, status: 'answered', answer: 'open it' }] } : t)) };
  p.run(`applyBoard(${JSON.stringify(answered)});`);
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('MINE.size'), 0, 'the board confirmed it');
  p.run(`applyAction(${JSON.stringify(actEvent(srv.actions[0]!.id, 'done'))});`);
  assert.equal(p.run('Object.keys(ACTS).length'), 0);

  // Lost, and you close the dialog without waiting for the board.
  p.run(`B = ${JSON.stringify(QBOARD)}; convos.length = 0; S.focus = 2; render(); key('a');`);
  type(areas(p)[0]!, 'per request');
  button(p, 'Send answer')!.fire('click');
  await settle();
  srv.actions[1]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.equal(p.run('MINE.size'), 1);
  button(p, 'Cancel')!.fire('click');
  assert.equal(dialog(p).hidden, true);
  assert.equal(p.run('MINE.size'), 1, 'its outcome is still unknown');
  p.run(`applyBoard(${JSON.stringify({ ...QBOARD, attention: QBOARD.attention.slice(0, 2) })});`);
  assert.equal(p.run('MINE.size'), 0, 'its question is gone: nothing more to hear');
  p.run(`applyAction(${JSON.stringify(actEvent(srv.actions[1]!.id, 'done'))});`);
  assert.equal(p.run('Object.keys(ACTS).length'), 0);
});

test("a lost reply whose task has left the board is not taken for an answer: the dialog keeps your drafts and says the outcome is unknown", async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  type(areas(p)[1]!, 'my note');
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.fail(new Error('Failed to fetch'));
  await settle();
  // demo.1 closed: closed tasks are not on the board, and its item is gone with it.
  const closed = { ...QBOARD, tasks: QBOARD.tasks.filter((t) => t.id !== 'demo.1'), attention: [QBOARD.attention[0]] };
  p.run(`applyBoard(${JSON.stringify(closed)});`);
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /The console's reply did not arrive, so this page cannot tell yet whether your answer was recorded\. demo\.1 is no longer on the board \(it may have closed\), so the board cannot tell either: your drafts are kept\. In a terminal, callboard attention shows whether Q7 still waits for you\./);
  assert.equal(areas(p)[1]!.value, 'my note');
  assert.equal(p.run('convos.length'), 0);
});

test("the console's word that an action failed or timed out settles it at once; a late reply to that attempt changes nothing", async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  const a = srv.actions[0]!;
  p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'timed-out', [], { output: 'callboard answer Q7 --approve did not finish within 5 min, so the console stopped it.' }))});`);
  assert.equal(button(p, 'Approve')!.disabled, false, 'the outcome is in: you can send it again');
  assert.equal(progressText(p), '');
  assert.match(dialog(p).text, /did not finish within 5 min, so the console stopped it\. The board shows whether your answer was recorded; if Q7 is still open, press Approve to send it again/);
  assert.equal(p.run('Object.keys(ACTS).length'), 0, 'its events are let go once it settles');
  // A new attempt; then the first attempt's reply comes, late: it neither closes the dialog nor settles the new one.
  button(p, 'Approve')!.fire('click');
  await settle();
  const b = srv.actions[1]!;
  a.reply({ ok: true, id: a.id, state: 'done', output: 'Q7 answered' });
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.equal(button(p, 'Approve')!.disabled, true, 'the new attempt still goes');
  // Failed, and on a third attempt refused: each settles with the console's words.
  p.run(`applyAction(${JSON.stringify(actEvent(b.id, 'failed', [], { output: 'Q7 was already answered at 10:00' }))});`);
  assert.match(dialog(p).text, /Q7 was already answered at 10:00/);
  assert.equal(button(p, 'Approve')!.disabled, false);
  button(p, 'Approve')!.fire('click');
  await settle();
  p.run(`applyAction(${JSON.stringify(actEvent(srv.actions[2]!.id, 'refused', [], { output: 'no question Q7' }))});`);
  assert.match(dialog(p).text, /no question Q7/);
  assert.equal(button(p, 'Approve')!.disabled, false);
});

test('a reply whose body could not be read is a lost reply: the board showing the answer recorded closes the dialog', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.unreadable();
  await settle();
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /The console's reply did not arrive/);
  const answered = { ...QBOARD, tasks: QBOARD.tasks.map((t) => (t.id === 'demo.1' ? { ...t, thread: [{ label: 'Q7', text: 'x', tone: 'dim', at: null, status: 'answered', answer: 'open it' }] } : t)) };
  p.run(`applyBoard(${JSON.stringify(answered)});`);
  assert.equal(dialog(p).hidden, true);
});

// ---------------------------------------------------------------- a comment is never lost without a word

const asked = (status: string, id = 7, answer?: string) => ({ label: `Q${id}`, text: `PR body ready (${status})`, tone: 'dim', at: null, status, ...(answer === undefined ? {} : { answer }) });
/** QBOARD with these attention items, and these question rows in demo.1's timeline. */
const qboard = (attention: unknown[], rows: unknown[]) => ({ ...QBOARD, attention, tasks: QBOARD.tasks.map((t) => (t.id === 'demo.1' ? { ...t, thread: rows } : t)) });
const others = [QBOARD.attention[0], QBOARD.attention[2]];
/** What Callboard records for an approval of your edited body. */
const EDITED_APPROVAL = docAnswer({ approve: true, comment: '', edited: { path: '/h/documents/Q7/v2-developer.md', base: '/h/documents/Q7/v1-agent.md', summary: '1 line removed, 1 added' } });
/** Q7 withdrawn, and the same PR body asked again as Q9. */
const REASKED = qboard([...others, prItem(9, 'pr-body')], [asked('withdrawn'), asked('open', 9)]);
const apply = (p: Page, b: unknown) => p.run(`applyBoard(${JSON.stringify(b)});`);
const focusOn = (p: Page, key: string) => p.run(`S.focus = panesNow().findIndex((x) => x.key === 'att:${key}'); render();`);
const paneOf = (p: Page, key: string) => p.panes().find((e) => e.dataset['key'] === `att:${key}`)!.text;
/** Q7's dialog open with a comment typed, and the console a test answers by hand. */
function commenting(o: LoadOpts = {}): { srv: ReturnType<typeof handConsole>; p: Page } {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch, ...o });
  p.run("key('a');");
  type(areas(p)[1]!, 'Use a timestamp.');
  return { srv, p };
}

test('a comment reaches the console even when the page cannot redraw itself, and its outcome still shows', async () => {
  // As on a board that could not be built, with the conversation of a question you answered before still open.
  const { srv, p } = commenting();
  p.run("convos.push({ qid: 5, key: 'decision:Q5', task: 'demo.1', participant: 'demo.1.author', at: 0, did: 'sent a comment', stage: null, held: false, awaiting: false });");
  apply(p, { error: 'cannot build the board: database is locked' });
  assert.match(p.byId('panes').text, /database is locked/, 'the page says why there is no board');
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(srv.actions.map((a) => a.args), [['Q7', '--comment=Use a timestamp.']]);

  // Whatever else stops a redraw: the comment goes, and a failure shows in the dialog with the text kept.
  const other = commenting();
  other.p.run("panesNow = () => { throw new Error('a pane that cannot be drawn'); };");
  button(other.p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(other.srv.actions.map((a) => a.args), [['Q7', '--comment=Use a timestamp.']]);
  assert.match(String(other.p.run('S.msg')), /could not redraw itself \(a pane that cannot be drawn\): reload it/);
  other.srv.actions[0]!.reply({ ok: false, state: 'failed', output: 'the database is locked' });
  await settle();
  assert.match(dialog(other.p).text, /the database is locked/);
  assert.equal(button(other.p, 'Send comment')!.disabled, false, 'you can send it again');
  assert.equal(areas(other.p)[1]!.value, 'Use a timestamp.');
});

test('Esc while your comment goes: the item says it is on its way, a shows it again, and a failure says so and keeps the text', async () => {
  const { srv, p } = commenting();
  button(p, 'Send comment')!.fire('click');
  await settle();
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.equal(dialog(p).hidden, true);
  assert.match(paneOf(p, 'decision:Q7'), /your comment is on its way: a shows how it stands/);
  // a opens the same dialog, still following it.
  p.run("key('a');");
  assert.match(progressText(p), /^Sending… \d+s$/);
  assert.equal(button(p, 'Send comment')!.disabled, true, 'it is not sent twice');
  keydown(p, 'Escape', dialog(p).children[0]!);

  // The console refuses it.
  srv.actions[0]!.reply({ ok: false, state: 'failed', output: 'the database is locked' });
  await settle();
  assert.equal(p.run('S.msg'), 'Q7: your comment did not go: the database is locked. It is kept: a on Q7 opens it, to send again.');
  assert.match(paneOf(p, 'decision:Q7'), /not sentyour comment did not go: the database is locked\. a opens it, to send again/);
  assert.equal(p.run('AWAY.size'), 0);
  p.run("say(''); key('a');");
  assert.match(dialog(p).text, /Your comment did not go: the database is locked\./);
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');
  assert.equal(button(p, 'Send comment')!.disabled, false);

  // The request never got there: nobody can tell, and the item and the dialog say so until the board does.
  button(p, 'Send comment')!.fire('click');
  await settle();
  keydown(p, 'Escape', dialog(p).children[0]!);
  srv.actions[1]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.match(String(p.run('S.msg')), /^Q7: the console's reply did not arrive, so this page cannot tell yet whether your comment was recorded\./);
  assert.match(paneOf(p, 'decision:Q7'), /this page cannot tell whether your comment was recorded: a shows what it knows/);
  p.run("key('a');");
  assert.match(dialog(p).text, /The console's reply did not arrive/);
  assert.equal(button(p, 'Send comment')!.disabled, false);
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.equal(p.run('MINE.size'), 1, 'closed with its outcome unknown: still followed');
  assert.match(paneOf(p, 'decision:Q7'), /this page cannot tell whether your comment was recorded: a shows what it knows/);
});

test('an approval that fails after you closed its dialog stays on the item, until you send again', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  keydown(p, 'Escape', dialog(p).children[0]!);
  srv.actions[0]!.reply({ ok: false, state: 'failed', output: 'the database is locked' });
  await settle();
  p.run("key('l'); key('h');");
  assert.match(paneOf(p, 'decision:Q7'), /not sentyour approval did not go: the database is locked\. a opens it, to send again/);
  p.run("key('a');");
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.doesNotMatch(dialog(p).text, /did not go/);
  srv.actions[1]!.reply({ ok: true, state: 'done', output: 'Q7 answered' });
  await settle();
  assert.equal(p.run('Object.keys(NOT_SENT).length'), 0);
});

test('Esc while your comment goes, and it goes: the page says so and keeps no draft, by its reply, its event, or the board', async () => {
  for (const how of ['reply', 'event', 'board'] as const) {
    const store = memoryStore();
    const { srv, p } = commenting({ storage: store });
    button(p, 'Send comment')!.fire('click');
    await settle();
    keydown(p, 'Escape', dialog(p).children[0]!);
    const a = srv.actions[0]!;
    assert.equal(store.data.has('callboard.answer.Q7'), true);
    if (how === 'reply') a.reply({ ok: true, state: 'done', output: 'Q7 answered' });
    else if (how === 'event') p.run(`applyAction(${JSON.stringify(actEvent(a.id, 'done', [], { output: 'Q7 answered' }))});`);
    else {
      a.fail(new Error('Failed to fetch'));
      await settle();
      apply(p, qboard(others, [asked('answered', 7, 'Use a timestamp.')]));
    }
    await settle();
    assert.equal(p.run('S.msg'), 'Q7: your comment went.', how);
    assert.equal(store.data.has('callboard.answer.Q7'), false, how);
    assert.equal(p.run('AWAY.size + MINE.size'), 0, how);
    assert.equal(dialog(p).hidden, true, how);
  }
});

test('a comment typed and not sent shows on its item, also after a reload', () => {
  const store = memoryStore();
  const { p } = commenting({ storage: store });
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.match(paneOf(p, 'decision:Q7'), /you wrote a comment that Callboard has not recorded: a opens it, to send/);
  assert.doesNotMatch(paneOf(p, 'decision:Q8'), /has not recorded/);
  const again = withQuestions({ storage: store });
  assert.match(paneOf(again, 'decision:Q7'), /you wrote a comment that Callboard has not recorded/);
});

test('a PR body asked again while its dialog is open: the dialog says so, keeps your comment, and takes it to the new question', async () => {
  const store = memoryStore();
  const { srv, p } = commenting({ storage: store });
  apply(p, REASKED);
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /Q7 was replaced: fake-author asks for this PR body again as Q9\. Nothing here was recorded; your comment goes with you to Q9\./);
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');
  // Sent to the old question all the same, it reaches the console, which refuses it.
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(srv.actions[0]!.args, ['Q7', '--comment=Use a timestamp.']);
  srv.actions[0]!.reply({ ok: false, state: 'failed', output: 'Q7 withdrawn: Q9 replaces its PR body. Nothing was recorded' });
  await settle();
  assert.match(dialog(p).text, /Q9 replaces its PR body\. Nothing was recorded/);
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');

  button(p, 'Open Q9')!.fire('click');
  assert.match(dialog(p).text, /^acme workspaceQ9 · approve the PR body/);
  assert.match(dialog(p).text, /Your comment is from Q7, which this question replaced: it was not recorded\./);
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');
  assert.equal(store.data.has('callboard.answer.Q7'), false, 'moved, not copied');
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(srv.actions[1]!.args, ['Q9', '--comment=Use a timestamp.']);
});

test('a PR body asked again that waits for its review: the dialog says when it comes, and your comment is in it then', () => {
  const { p } = commenting();
  apply(p, qboard(others, [asked('withdrawn'), asked('waiting', 9)]));
  assert.match(dialog(p).text, /Q7 was replaced: fake-author asks for this PR body again as Q9, which comes to you once its review converges\. Nothing here was recorded; your comment goes with you to Q9\./);
  assert.equal(button(p, 'Open Q9'), undefined, 'there is nothing to open yet');
  keydown(p, 'Escape', dialog(p).children[0]!);
  apply(p, REASKED);
  assert.match(paneOf(p, 'decision:Q9'), /you wrote a comment that Callboard has not recorded/);
  focusOn(p, 'decision:Q9');
  p.run("key('a');");
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');
});

test("while the advisor checks your edited body, a re-ask or the approval never takes a comment you have not sent", async () => {
  const start = async () => {
    const { srv, p } = commenting();
    type(areas(p)[1]!, '');
    type(areas(p)[0]!, DOC.replace('path', 'file'));
    button(p, 'Approve')!.fire('click');
    await settle();
    srv.actions[0]!.reply({ ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' });
    await settle();
    assert.equal(p.run('DLG.checking'), true);
    type(areas(p)[1]!, 'Use a timestamp.');
    return p;
  };
  const replaced = await start();
  apply(replaced, REASKED);
  assert.equal(dialog(replaced).hidden, false);
  assert.match(dialog(replaced).text, /Q7 was replaced: .* Your edits to the body stay here: copy what you need before you close this\./);
  assert.doesNotMatch(String(replaced.run('S.msg')), /you approved/);
  assert.equal(areas(replaced)[1]!.value, 'Use a timestamp.');

  const approved = await start();
  apply(approved, qboard(others, [asked('answered', 7, EDITED_APPROVAL)]));
  assert.match(String(approved.run('S.msg')), /^Q7: you approved your edited body/);
  assert.equal(dialog(approved).hidden, false, 'the comment you wrote since is still here');
  assert.match(dialog(approved).text, /Q7 is no longer open: it was answered\./);
  assert.equal(areas(approved)[1]!.value, 'Use a timestamp.');
});

/** Q7's edited body approved and with the advisor, then a comment typed and sent. */
async function commentOverCheck(): Promise<{ srv: ReturnType<typeof handConsole>; p: Page }> {
  const { srv, p } = commenting();
  type(areas(p)[1]!, '');
  type(areas(p)[0]!, DOC.replace('path', 'file'));
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.reply({ ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' });
  await settle();
  type(areas(p)[1]!, 'Use a timestamp.');
  button(p, 'Send comment')!.fire('click');
  await settle();
  return { srv, p };
}

test("a question answered by another answer of yours does not count a lost comment as sent: the text stays, in the dialog or on a pane of its own", async () => {
  const cleared = qboard(others, [asked('answered', 7, EDITED_APPROVAL)]);
  for (const closed of [false, true]) {
    for (const boardFirst of [false, true]) {
      const how = `${closed ? 'closed' : 'open'}, ${boardFirst ? 'board first' : 'failure first'}`;
      const { srv, p } = await commentOverCheck();
      if (closed) keydown(p, 'Escape', dialog(p).children[0]!);
      if (boardFirst) apply(p, cleared);
      srv.actions[1]!.fail(new Error('Failed to fetch'));
      await settle();
      if (!boardFirst) apply(p, cleared);
      assert.doesNotMatch(String(p.run('S.msg')), /your comment went/, how);
      if (closed) {
        assert.equal(dialog(p).hidden, true, how);
        assert.equal(p.run('S.msg'), 'Q7: your comment was not recorded: Q7 was answered with another answer. What you wrote is kept in a pane here.', how);
        const left = () => p.panes().find((e) => e.dataset['key'] === 'left:Q7');
        assert.match(left()!.text, /Your comment was not recorded: Q7 was answered with another answer\..*Use a timestamp\./, how);
        apply(p, cleared);
        assert.ok(left(), `${how}: it stays on the next board`);
        p.run("S.focus = panesNow().findIndex((x) => x.key === 'left:Q7'); key('a');");
        assert.equal(areas(p)[1]!.value, 'Use a timestamp.', how);
        assert.match(dialog(p).text, /Your comment was not recorded: Q7 was answered with another answer\. Copy what you still need before you close this\./, how);
        button(p, 'Cancel')!.fire('click');
        assert.equal(left(), undefined, `${how}: you have seen it`);
      } else {
        assert.equal(dialog(p).hidden, false, how);
        assert.equal(areas(p)[1]!.value, 'Use a timestamp.', how);
        assert.match(dialog(p).text, /The board shows Q7 answered with another answer, so your comment was not recorded: copy what you still need before you close this\./, how);
      }
    }
  }
});

test('a lost approval or comment, with or without an edited body, is known by the answer Callboard recorded', async () => {
  const edited = { path: '/h/v2.md', base: '/h/v1.md', summary: '1 line added' };
  for (const approve of [true, false]) {
    for (const edit of [true, false]) {
      for (const comment of approve ? ['', 'Keep  it\nshort.'] : ['Keep  it\nshort.']) {
        for (const mine of [true, false]) {
          const how = JSON.stringify({ approve, edit, comment, mine });
          const { srv, p } = commenting();
          type(areas(p)[1]!, comment);
          if (edit) type(areas(p)[0]!, `${DOC}More.\n`);
          button(p, approve ? 'Approve' : 'Send comment')!.fire('click');
          await settle();
          srv.actions[0]!.fail(new Error('Failed to fetch'));
          await settle();
          const answer = docAnswer(mine ? { approve, comment, edited: edit ? edited : null } : { approve, comment: 'Another note.', edited: edit ? edited : null });
          apply(p, qboard(others, [asked('answered', 7, answer)]));
          // The recorded text names an edited body's file, not what it holds: the dialog stays, and says so.
          assert.equal(dialog(p).hidden, mine && !edit, how);
          if (edit && mine) assert.match(dialog(p).text, /The board shows Q7 answered with a body you edited, saved at \/h\/v2\.md, and this page cannot tell whether that is the version here: copy what you still need before you close this\./, how);
        }
      }
    }
  }
});

test('an answer Callboard takes for a repeat keeps the note or the edits it did not record', async () => {
  const { srv, p } = commenting();
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.reply({ ok: true, state: 'done', output: "Q7 was already answered at 10:00 through Callboard: 'open it'" });
  await settle();
  assert.equal(dialog(p).hidden, false);
  assert.match(dialog(p).text, /Q7 was already answered at 10:00 through Callboard: 'open it'\. What you wrote with this approval was not recorded\./);
  assert.equal(areas(p)[1]!.value, 'Use a timestamp.');

  // A comment sent again with an edit to the body: the comment alone was recorded.
  const again = commenting();
  type(areas(again.p)[0]!, `${DOC}More.\n`);
  button(again.p, 'Send comment')!.fire('click');
  await settle();
  again.srv.actions[0]!.reply({ ok: true, state: 'done', output: "Q7 was already answered at 10:00 through Callboard: 'Use a timestamp.'" });
  await settle();
  assert.equal(dialog(again.p).hidden, false);
  assert.match(dialog(again.p).text, /: 'Use a timestamp\.'\. Your edits to the body were not recorded\./);
  assert.equal(areas(again.p)[0]!.value, `${DOC}More.\n`);
});

test('while an answer goes the text boxes are read only; text written after a lost reply survives the old text being recorded', async () => {
  const { srv, p } = commenting();
  const locked = () => areas(p).slice(0, 2).map((a) => a.readOnly);
  button(p, 'Send comment')!.fire('click');
  await settle();
  assert.deepEqual(locked(), [true, true]);
  srv.actions[0]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.deepEqual(locked(), [false, false]);
  type(areas(p)[1]!, 'A new thought.');
  // The old text was recorded after all.
  p.run(`applyAction(${JSON.stringify(actEvent(srv.actions[0]!.id, 'done', [], { output: 'Q7 answered' }))});`);
  for (let i = 0; i < 2; i++) {
    assert.equal(dialog(p).hidden, false);
    assert.equal(areas(p)[1]!.value, 'A new thought.');
    assert.match(dialog(p).text, /Your comment went, as you sent it\. What you wrote since was not recorded: copy what you still need before you close this\./);
    apply(p, qboard(others, [asked('answered', 7, 'Use a timestamp.')]));
  }
});

test('text that changed in the draft while an answer went is kept when the answer is recorded after Esc', async () => {
  // As from the same question open in another tab, which shares the draft.
  const { srv, p } = commenting();
  button(p, 'Send comment')!.fire('click');
  await settle();
  keydown(p, 'Escape', dialog(p).children[0]!);
  p.run("saveDraft(7, { body: null, comment: 'A new thought.' });");
  srv.actions[0]!.reply({ ok: true, state: 'done', output: 'Q7 answered' });
  await settle();
  assert.equal(p.run('S.msg'), 'Q7: your comment went, as you sent it. What you wrote since was not recorded. What you wrote is kept in a pane here.');
  apply(p, qboard(others, [asked('answered', 7, 'Use a timestamp.')]));
  assert.match(p.panes().find((e) => e.dataset['key'] === 'left:Q7')!.text, /Your comment went, as you sent it\. What you wrote since was not recorded.*A new thought\./);
});

test('a body you edited, lost after Esc with its question gone, stays in a pane too', async () => {
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  p.run("key('a');");
  const edited = `${DOC}More.\n`;
  type(areas(p)[0]!, edited);
  button(p, 'Approve')!.fire('click');
  await settle();
  keydown(p, 'Escape', dialog(p).children[0]!);
  srv.actions[0]!.fail(new Error('Failed to fetch'));
  await settle();
  apply(p, REASKED);
  assert.equal(p.run('S.msg'), 'Q7: your approval was not recorded: Q7 was withdrawn. What you wrote is kept in a pane here.');
  assert.match(p.panes().find((e) => e.dataset['key'] === 'left:Q7')!.text, /Your approval was not recorded: Q7 was withdrawn\..*It holds the body as you edited it\./);
  p.run("S.focus = panesNow().findIndex((x) => x.key === 'left:Q7'); key('a');");
  assert.equal(areas(p)[0]!.value, edited);
  assert.match(dialog(p).text, /Copy what you still need before you close this\./);
});

const leftOf = (p: Page) => p.panes().find((e) => e.dataset['key'] === 'left:Q7');
const openLeft = (p: Page) => p.run("S.focus = panesNow().findIndex((x) => x.key === 'left:Q7'); key('a');");

test('the same comment sent twice with different edits to the body, both replies lost: the later edit stays, with the dialog open or closed', async () => {
  for (const closed of [false, true]) {
    const { srv, p } = commenting();
    for (const [i, more] of ['A.\n', 'B.\n'].entries()) {
      type(areas(p)[0]!, DOC + more);
      button(p, 'Send comment')!.fire('click');
      await settle();
      if (closed && i === 1) keydown(p, 'Escape', dialog(p).children[0]!);
      srv.actions[i]!.fail(new Error('Failed to fetch'));
      await settle();
    }
    const first = docAnswer({ approve: false, comment: 'Use a timestamp.', edited: { path: '/h/v2.md', base: '/h/v1.md', summary: '1 line added' } });
    apply(p, qboard(others, [asked('answered', 7, first)]));
    if (closed) {
      assert.match(leftOf(p)!.text, /Your comment may not have been recorded: Q7 was answered with a body you edited, saved at \/h\/v2\.md, and this page cannot tell whether that is the version here\..*It holds the body as you edited it\./);
      openLeft(p);
    }
    assert.equal(dialog(p).hidden, false);
    assert.equal(areas(p)[0]!.value, `${DOC}B.\n`);
  }
});

test('an edited body left on a replaced question stays in its pane after its comment moves to the new one', async () => {
  for (const pending of [false, true]) {
    const { srv, p } = commenting();
    const edited = `${DOC}More.\n`;
    type(areas(p)[0]!, edited);
    button(p, 'Send comment')!.fire('click');
    await settle();
    keydown(p, 'Escape', dialog(p).children[0]!);
    const lose = async () => { srv.actions[0]!.fail(new Error('Failed to fetch')); await settle(); };
    if (!pending) await lose();
    apply(p, REASKED);
    focusOn(p, 'decision:Q9');
    p.run("key('a');");
    assert.equal(areas(p)[1]!.value, 'Use a timestamp.', 'the comment moved');
    assert.equal(areas(p)[0]!.value, DOC, 'the new body is as asked');
    keydown(p, 'Escape', dialog(p).children[0]!);
    if (pending) await lose();
    assert.ok(leftOf(p), `the old body is still there (${pending ? 'reply lost after' : 'reply lost before'})`);
    openLeft(p);
    assert.equal(areas(p)[0]!.value, edited);
    assert.equal(areas(p)[1]!.value, '', 'the comment is with Q9 now');
    button(p, 'Cancel')!.fire('click');
    assert.equal(leftOf(p), undefined);
    assert.match(paneOf(p, 'decision:Q9'), /you wrote a comment that Callboard has not recorded/);
  }
});

test('a comment that did not go, its dialog then closed, stays in a pane when an earlier approval answers the question', async () => {
  const cleared = qboard(others, [asked('answered', 7, EDITED_APPROVAL)]);
  const ends: Record<string, (srv: ReturnType<typeof handConsole>) => void> = {
    'reply lost': (srv) => srv.actions[1]!.fail(new Error('Failed to fetch')),
    failed: (srv) => srv.actions[1]!.reply({ ok: false, state: 'failed', output: 'the database is locked' }),
    'timed out': (srv) => srv.actions[1]!.reply({ ok: false, state: 'timed-out', output: 'it did not finish within 5 min' }),
  };
  for (const [how, end] of Object.entries(ends)) {
    for (const by of ['Esc', 'Cancel']) {
      const { srv, p } = await commentOverCheck();
      end(srv);
      await settle();
      if (by === 'Esc') keydown(p, 'Escape', dialog(p).children[0]!);
      else button(p, 'Cancel')!.fire('click');
      assert.equal(dialog(p).hidden, true, `${how}, ${by}`);
      apply(p, cleared);
      assert.match(leftOf(p)!.text, /Use a timestamp\./, `${how}, ${by}`);
    }
  }
  // Typed while the advisor checks, and the dialog closed before it was sent.
  const { srv, p } = await commentOverCheck();
  srv.actions[1]!.reply({ ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' });
  await settle();
  type(areas(p)[1]!, 'One more thing.');
  keydown(p, 'Escape', dialog(p).children[0]!);
  assert.match(paneOf(p, 'decision:Q7'), /not sentyour comment was not sent\. a opens it/);
  apply(p, cleared);
  assert.match(leftOf(p)!.text, /Your comment was not sent\..*One more thing\./);
});

test('an answer that timed out and was recorded after all leaves no pane and no draft, with the dialog open, closed, or opened again', async () => {
  for (const closed of ['', 'closed', 'opened again']) {
    const store = memoryStore();
    const { srv, p } = commenting({ storage: store });
    button(p, 'Send comment')!.fire('click');
    await settle();
    srv.actions[0]!.reply({ ok: false, state: 'timed-out', output: 'it did not finish within 5 min' });
    await settle();
    if (closed) keydown(p, 'Escape', dialog(p).children[0]!);
    if (closed === 'opened again') p.run("key('a');");
    assert.equal(areas(p).length ? areas(p)[1]!.value : 'Use a timestamp.', 'Use a timestamp.');
    apply(p, qboard(others, [asked('answered', 7, 'Use a timestamp.')]));
    assert.equal(dialog(p).hidden, true, closed);
    assert.equal(leftOf(p), undefined);
    assert.equal(store.data.has('callboard.answer.Q7'), false);
  }
});

test('an edited approval that timed out: once its question is answered, the dialog cannot tell, and does not say it was lost', async () => {
  const { srv, p } = commenting();
  type(areas(p)[0]!, `${DOC}More.\n`);
  button(p, 'Approve')!.fire('click');
  await settle();
  srv.actions[0]!.reply({ ok: false, state: 'timed-out', output: 'it did not finish within 5 min' });
  await settle();
  const answer = docAnswer({ approve: true, comment: 'Use a timestamp.', edited: { path: '/h/v2.md', base: '/h/v1.md', summary: '1 line added' } });
  apply(p, qboard(others, [asked('answered', 7, answer)]));
  assert.match(dialog(p).text, /Q7 is no longer open: it was answered with a body you edited, saved at \/h\/v2\.md, and this page cannot tell whether that is the version here\. Copy what you still need before you close this\./);
  assert.doesNotMatch(dialog(p).text, /was not recorded/);
});

test('a comment moved to a PR body asked again moves on when that one is replaced too, across a reload', () => {
  const store = memoryStore();
  const { p } = commenting({ storage: store });
  apply(p, REASKED);
  button(p, 'Open Q9')!.fire('click');
  // Reloaded with the dialog open: nothing was typed or closed since.
  const again = withQuestions({ storage: store });
  apply(again, qboard([...others, prItem(10, 'pr-body')], [asked('withdrawn'), asked('withdrawn', 9), asked('open', 10)]));
  focusOn(again, 'decision:Q10');
  again.run("key('a');");
  assert.equal(areas(again)[1]!.value, 'Use a timestamp.');
});

test('an edited approval with the advisor when its question is replaced, or answered otherwise: it did not go, and the body stays', async () => {
  const edited = DOC.replace('path', 'file');
  const ends = { withdrawn: REASKED, answered: qboard(others, [asked('answered', 7, 'from a terminal')]), cleared: qboard(others, [asked('answered', 7, EDITED_APPROVAL)]) };
  for (const [end, after] of Object.entries(ends)) {
    for (const closed of ['', 'while it went', 'while it was checked']) {
      const how = `${end}, closed ${closed || 'never'}`;
      const srv = handConsole();
      const p = withQuestions({ realActions: true, fetch: srv.fetch });
      p.run("key('a');");
      type(areas(p)[0]!, edited);
      button(p, 'Approve')!.fire('click');
      await settle();
      if (closed === 'while it went') keydown(p, 'Escape', dialog(p).children[0]!);
      srv.actions[0]!.reply({ ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' });
      await settle();
      if (closed === 'while it was checked') keydown(p, 'Escape', dialog(p).children[0]!);
      assert.doesNotMatch(paneOf(p, 'decision:Q7'), /not sent/, how);
      apply(p, after);
      if (end === 'cleared') {
        assert.equal(dialog(p).hidden, true, how);
        assert.equal(leftOf(p), undefined, how);
        continue;
      }
      assert.doesNotMatch(String(p.run('S.msg')), /you approved/, how);
      if (closed) {
        assert.match(leftOf(p)!.text, end === 'withdrawn' ? /Your approval did not go: Q7 was withdrawn while the advisor checked your body\./ : /Your approval did not go: Q7 was answered with another answer while the advisor checked your body\./, how);
        openLeft(p);
      }
      assert.equal(dialog(p).hidden, false, how);
      assert.equal(areas(p)[0]!.value, edited, how);
    }
  }
});

test('two tries that differ only in indentation, both replies lost: the first one recorded is not taken for the second', async () => {
  const code = (pad: string) => `if ok:\n    send()\n${pad}close()`;
  for (const approve of [false, true]) {
    for (const recordedPad of ['', '    ']) {
      const { srv, p } = commenting();
      for (const [i, pad] of ['', '    '].entries()) {
        type(areas(p)[1]!, code(pad));
        button(p, approve ? 'Approve' : 'Send comment')!.fire('click');
        await settle();
        srv.actions[i]!.fail(new Error('Failed to fetch'));
        await settle();
      }
      apply(p, qboard(others, [asked('answered', 7, docAnswer({ approve, comment: code(recordedPad), edited: null }))]));
      const how = JSON.stringify({ approve, recordedPad });
      assert.equal(dialog(p).hidden, recordedPad !== '', how);
      if (!recordedPad) assert.equal(areas(p)[1]!.value, code('    '), how);
    }
  }
});

test("a dialog closed and opened again while the advisor checks keeps a comment you type in it when the check clears", async () => {
  const cleared = qboard(others, [asked('answered', 7, EDITED_APPROVAL)]);
  for (const closedAgain of [false, true]) {
    const srv = handConsole();
    const p = withQuestions({ realActions: true, fetch: srv.fetch });
    p.run("key('a');");
    type(areas(p)[0]!, DOC.replace('path', 'file'));
    button(p, 'Approve')!.fire('click');
    await settle();
    srv.actions[0]!.reply({ ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' });
    await settle();
    keydown(p, 'Escape', dialog(p).children[0]!);
    p.run("key('a');");
    type(areas(p)[1]!, 'One more thing.');
    if (closedAgain) keydown(p, 'Escape', dialog(p).children[0]!);
    apply(p, cleared);
    assert.equal(dialog(p).hidden, closedAgain);
    if (closedAgain) openLeft(p);
    assert.equal(areas(p)[1]!.value, 'One more thing.');
  }
});

test('another dialog that opens over an answer on its way closes it as Esc does: it is followed, and what it holds is kept', async () => {
  const { srv, p } = commenting();
  button(p, 'Send comment')!.fire('click');
  await settle();
  p.run("showDialog({ kind: 'other', el: h('div', { class: 'dialog' }, 'other'), keep: () => {} });");
  assert.equal(p.run('AWAY.size'), 1);
  assert.equal(dialog(p).text, 'Workspace not knownother', 'the new dialog shows');
  srv.actions[0]!.fail(new Error('Failed to fetch'));
  await settle();
  assert.equal(dialog(p).text, 'Workspace not knownother');
  p.run('closeDialog(); render();');
  assert.match(paneOf(p, 'decision:Q7'), /this page cannot tell whether your comment was recorded/);
});

/** A small seeded generator (mulberry32): the same seed, the same run. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * One run of the answer dialog in a random order: you type, send, approve,
 * close, and open again; the console records, refuses, loses replies, or runs
 * too long; the advisor's check clears; a terminal answers; the PR body is
 * asked again. Returns what ended nowhere. What you sent last is to be
 * recorded, on the page, or shown to you as left before you closed it; and
 * a dialog that closes by itself is to hold nothing that was not recorded.
 */
async function lostIn(seed: number): Promise<string[]> {
  const rnd = random(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const srv = handConsole();
  const p = withQuestions({ realActions: true, fetch: srv.fetch });
  const log: string[] = [];
  type Sent = { approve: boolean; comment: string; body: string | null };
  const q = { recorded: null as Sent | null, checking: null as Sent | null, gone: false };
  const wrote = { comment: '', body: '' };
  const sent = new Set<string>();
  const seen = new Set<string>();
  let n = 0;
  let done = 0;
  /** Whether the last board the page has shows Q7 open. */
  let open = true;
  const shown = () => !dialog(p).hidden;
  const isQ7 = () => shown() && /^Q7 /.test(dialog(p).text);
  const answer = (a: Sent) => docAnswer({ approve: a.approve, comment: a.comment, edited: a.body === null ? null : { path: '/h/v.md', base: '/h/v1.md', summary: '1 line added' } });
  const board = () => {
    apply(p, q.recorded ? qboard(others, [asked('answered', 7, answer(q.recorded))]) : q.gone ? REASKED : qboard(QBOARD.attention, [asked('open')]));
    open = !q.recorded && !q.gone;
  };
  const close = (how: 'Esc' | 'Cancel') => {
    if (!isQ7()) return;
    if (!open) for (const x of areas(p).slice(0, 2)) seen.add(x.value);
    if (how === 'Esc') keydown(p, 'Escape', dialog(p).children[0]!);
    else if (!areas(p)[1]!.readOnly) button(p, 'Cancel')!.fire('click');
  };
  const send = (label: string) => {
    const b = isQ7() ? button(p, label) : undefined;
    if (!b || b.disabled) return;
    for (const x of areas(p).slice(0, 2)) sent.add(x.value);
    b.fire('click');
  };
  const write = (i: 0 | 1) => {
    const a = isQ7() ? areas(p)[i]! : undefined;
    if (!a || a.readOnly) return;
    // Comments that differ only in how far a line is indented: to a reader, not the same.
    const text = i ? `if ok:\n  send()\n${' '.repeat(++n)}close()` : `${DOC}edit ${++n}\n`;
    wrote[i ? 'comment' : 'body'] = text;
    type(a, text);
  };
  const serve = (how: string) => {
    const a = srv.actions[done];
    if (!a) return;
    done++;
    if (how === 'dropped') return a.fail(new Error('Failed to fetch'));
    const flag = (f: string) => a.args.find((x) => x.startsWith(`--${f}=`))?.slice(f.length + 3);
    const given: Sent = { approve: a.args.includes('--approve'), comment: flag('comment') ?? '', body: flag('body') ?? null };
    let r: Record<string, unknown>;
    if (q.gone) r = { ok: false, state: 'failed', output: 'Q7 withdrawn: Q9 replaces its PR body. Nothing was recorded' };
    else if (q.recorded) {
      const was = answer(q.recorded);
      const same = (given.approve ? 'open it' : given.comment) === was;
      r = { ok: same, state: same ? 'done' : 'failed', output: `Q7 was already answered at 10:00 through Callboard: '${was}'${same ? '' : '. Your new answer was not recorded.'}` };
    } else if (given.approve && given.body !== null) {
      q.checking = given;
      r = { ok: true, state: 'done', output: 'Q7: the advisor checks your body before it goes to the author (K1).' };
    } else {
      q.recorded = given;
      r = { ok: true, state: 'done', output: 'Q7 answered' };
    }
    if (how === 'reply lost') a.fail(new Error('Failed to fetch'));
    else if (how === 'timed out') a.reply({ ok: false, state: 'timed-out', output: 'it did not finish within 5 min' });
    else a.reply(r);
  };
  const idle = () => isQ7() && !areas(p)[1]!.readOnly;
  const can = (label: string) => isQ7() && !button(p, label)!.disabled;
  const waiting = () => done < srv.actions.length;
  const settled = () => !!q.recorded || q.gone;
  // Each step with when it can do something: a step that cannot is not picked, so a short run goes far.
  const steps: Record<string, [() => boolean, () => void]> = {
    'write a comment': [idle, () => write(1)], 'edit the body': [idle, () => write(0)],
    'send the comment': [() => can('Send comment'), () => send('Send comment')], approve: [() => can('Approve'), () => send('Approve')],
    Esc: [isQ7, () => close('Esc')], Cancel: [idle, () => close('Cancel')],
    open: [() => !shown() && open, () => { focusOn(p, 'decision:Q7'); p.run("key('a');"); }],
    reply: [waiting, () => serve('reply')], 'reply lost': [waiting, () => serve('reply lost')], dropped: [waiting, () => serve('dropped')], 'timed out': [waiting, () => serve('timed out')],
    board: [() => open && settled(), board], 'check clears': [() => !!q.checking && !settled(), () => { q.recorded = q.checking; }],
    terminal: [() => !settled() && rnd() < 0.2, () => { q.recorded = { approve: false, comment: 'from a terminal', body: null }; }],
    'asked again': [() => !settled() && rnd() < 0.2, () => { q.gone = true; }],
  };
  steps['open']![1]();
  for (let i = 0; i < 25; i++) {
    const now = Object.keys(steps).filter((k) => steps[k]![0]());
    if (!now.length) break;
    const step = pick(now);
    log.push(step);
    const before = isQ7() ? areas(p).slice(0, 2).map((x) => x.value).filter((x) => x && x !== DOC) : [];
    steps[step]![1]();
    await settle();
    if (before.length && !shown() && step !== 'Esc' && step !== 'Cancel') {
      const gone = before.filter((x) => x !== q.recorded?.comment && x !== q.recorded?.body && x !== q.checking?.body && x !== q.checking?.comment);
      if (gone.length) return [`seed ${seed}: closed by itself with ${JSON.stringify(gone)} after ${log.join(', ')}`];
    }
  }
  while (done < srv.actions.length) { serve('dropped'); await settle(); }
  board();
  board();
  // Where each text you sent last can be: recorded, in the dialog, in the draft of a question still open, in Q7's own pane, or with Q9.
  const held = new Set<string>(seen);
  if (q.recorded) { held.add(q.recorded.comment); if (q.recorded.body !== null) held.add(q.recorded.body); }
  const inBoxes = () => { for (const x of areas(p).slice(0, 2)) held.add(x.value); };
  if (shown()) inBoxes();
  if (shown()) keydown(p, 'Escape', dialog(p).children[0]!);
  if (open) { focusOn(p, 'decision:Q7'); p.run("key('a');"); inBoxes(); }
  else {
    if (leftOf(p)) { openLeft(p); inBoxes(); keydown(p, 'Escape', dialog(p).children[0]!); }
    if (q.gone) { focusOn(p, 'decision:Q9'); p.run("key('a');"); inBoxes(); }
  }
  const lost = [wrote.comment, wrote.body].filter((x) => x && sent.has(x) && !held.has(x));
  return lost.length ? [`seed ${seed}: ${JSON.stringify(lost)} after ${log.join(', ')}`] : [];
}

test('in any order of sends, closes, lost replies, and answers from elsewhere, what you sent is recorded, or still on the page until you have seen it was not', async () => {
  const lost: string[] = [];
  const seeds = Number(process.env['CALLBOARD_TEST_DIALOG_SEEDS'] ?? 200);
  for (let seed = 1; seed <= seeds; seed++) lost.push(...await lostIn(seed));
  assert.deepEqual(lost, []);
});

test("a session's next screen read waits until the last one's body is read and shown", async () => {
  const bodies: (() => void)[] = [];
  const p = loadPage({
    visible: true,
    fetch: (url) => (url.startsWith('/api/screen') ? Promise.resolve({ json: () => new Promise((ok) => bodies.push(() => ok({ ok: true, text: 'screen', cols: null }))) }) : Promise.reject(new Error('no network'))),
  });
  p.run(`B = ${JSON.stringify(BOARD)}; runCommand(':e demo.1'); render();`);
  const reads = () => p.fetched.filter((u) => u === '/api/screen?participant=demo.1.author').length;
  p.run('pollScreens();');
  await settle();
  p.run('pollScreens();');
  await settle();
  assert.equal(reads(), 1, 'its headers came; its body has not');
  bodies.shift()!();
  await settle();
  await settle();
  p.run('pollScreens();');
  assert.equal(reads(), 2);
});

test("the page keeps the console's word only on its own actions in flight", () => {
  const p = withQuestions({ realActions: true, fetch: handConsole().fetch });
  for (let i = 0; i < 1000; i++) p.run(`applyAction(${JSON.stringify(actEvent(`other-${i}`, 'done'))});`);
  assert.equal(p.run('Object.keys(ACTS).length'), 0, "another tab's actions are not kept");
});

test("a pane body's scrolled rows stop short of the pane's border, in every view", () => {
  // A scroller clips at its padding edge: vertical padding on the scrolling body would let a cut
  // row slide under it to the border. The space above and below is a transparent border instead.
  const css = /<style>([\s\S]*?)<\/style>/.exec(pageSource())![1]!.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]*\.pane-body)\s*\{([^}]*)\}/g)].map((m) => [m[1]!.trim(), m[2]!] as const);
  const base = rules.find(([sel]) => sel === '.pane-body');
  assert.ok(base, 'the shared rule for every pane body');
  assert.match(base[1], /overflow: auto;/, 'the body is the scroller');
  assert.match(base[1], /border-block: \d+px solid transparent;/);
  for (const [sel, body] of rules) {
    const pad = /padding: ([^;]*);/.exec(body);
    if (pad) assert.match(pad[1]!, /^0 \S+$/, `${sel}: no vertical padding on the scroller`);
  }
  assert.ok(rules.some(([sel, body]) => sel === '.panes.spaced .pane-body' && /border-block-width: \d+px;/.test(body)), "attention's wider spacing is border too");
});

test("the delegated view shows each delegate's standing instructions in a pane after its items; a puts the revoke on the command line", () => {
  const p = loadPage();
  const pane = {
    agent: 'claude-lead', client: 'acme', ended: 2, openNotes: 3, handoff: 'callboard delegate handoff claude-lead',
    instructions: [{ ref: 'G4', kind: 'grant', topic: 'Merging', text: 'Merge once CI passes.', source: 'merge when green', sourceOn: '2026-12-04', end: 'for demo.2 only', uses: 'used 7 times, last 2026-12-12 on demo.2' }],
  };
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [], standing: [pane] })}; runCommand(':delegated'); render();`);
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['standing:acme:claude-lead']);
  const shown = p.panes()[0]!.text;
  assert.match(shown, /Standing instructions: claude-lead/);
  assert.match(shown, /G4\[grant\] Merging: Merge once CI passes\./);
  assert.match(shown, /From the developer, 2026-12-04: "merge when green" · for demo\.2 only · used 7 times, last 2026-12-12 on demo\.2/);
  assert.match(shown, /2 no longer in force: callboard instruction list --agent claude-lead --all/);
  assert.match(shown, /3 open working notes/);
  assert.match(shown, /callboard delegate handoff claude-lead/);
  p.run("S.focus = 0; key('a');");
  assert.equal(p.run('S.cmd'), 'instruction end G4 ');
  // With nothing held, the view's line says the delegate has instructions.
  p.run("runCommand(':delegated');");
  assert.equal(p.run('S.msg'), 'Nothing is delegated right now; claude-lead has 1 standing instruction in force, below');
  // A delegate with none in force: its pane says so, and a says what to run.
  p.run(`B.standing = [${JSON.stringify({ ...pane, instructions: [], ended: 0 })}]; render(); S.focus = 0; key('a');`);
  assert.match(p.panes()[0]!.text, /No standing instructions in force/);
  assert.match(String(p.run('S.msg')), /callboard instruction add --agent claude-lead/);
});

test("a delegate's question that names no task opens a dialog with its files rendered, and says the delegate reads the answer in its handoff", async () => {
  const p = loadPage();
  const q = {
    ...item('decision', 'decision:Q9', '-', 'answer Q9 '), initiative: 'Delegate claude-lead of acme', text: 'Q9 from claude-lead, delegate in acme: Add the brief?',
    question: { id: 9, kind: 'plain', text: 'Add the brief?', asker: null, doc: null, delegate: 'claude-lead', handoff: 'callboard delegate handoff --as claude-lead --workspace acme',
      files: [{ source: '/w/brief.md', path: '/home/cb/documents/Q9/files/1-brief.md', text: '# The brief\n\nAdd it.' }],
      attach: { command: null, note: 'claude-lead is a delegate of workspace acme, not a session Callboard launched' } },
  };
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [q] })}; runCommand(':attention'); S.focus = 0; render(); key('a');`);
  const text = dialog(p).all().map((e) => e.text).join('\n');
  assert.match(text, /Q9 · answer claude-lead/);
  assert.match(text, /\/w\/brief\.md/);
  assert.ok(dialog(p).all().some((e) => e.tagName === 'H1' && e.text === 'The brief'), 'the file is rendered');
  assert.match(text, /claude-lead reads your answer in its handoff \(callboard delegate handoff --as claude-lead --workspace acme\)/);
  assert.doesNotMatch(text, /runs outside Callboard/);
  type(areas(p)[0]!, 'Yes, add it.');
  button(p, 'Send answer')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q9', '--comment=Yes, add it.'] });
  await settle();
  assert.match(String(p.run('S.msg')), /^Q9 answered\. claude-lead reads your answer in its handoff \(callboard delegate handoff --as claude-lead --workspace acme\)\.$/);
});

// ---------------------------------------------------------------- the daily digest

const digestView = (o: Record<string, unknown> = {}) => ({
  id: 4, client: 'acme', day: '2026-12-15', read: false,
  markdown: '## Merged or closed\n\n- demo.2 "Lanes docs" merged and closed: PR #7\n\n## Did the docs help?\n\nNothing waits on it.',
  docs: [{ task: 'demo.2', title: 'Lanes docs', read: null }, { task: 'demo.3', title: 'More docs', read: 'yes' }], ...o,
});
function withDigest(o: Parameters<typeof loadPage>[0] = {}) {
  const p = loadPage(o);
  const dig = { ...item('digest', 'digest:D4', '-', null), initiative: 'Digest for acme', text: 'Your digest for workspace acme for 2026-12-15: 2 tasks merged or closed.', action: 'callboard digest show D4; or skip it: callboard digest skip D4', digest: digestView() };
  p.run(`B = ${JSON.stringify({ ...BOARD, attention: [dig] })}; runCommand(':attention'); S.focus = 0; render();`);
  return p;
}

test('a on a [digest] item opens the digest, which records your read; Record sends every docs answer you chose in one digest helped', async () => {
  const p = withDigest({ reply: { ok: true, output: 'D4: recorded 2 reads' } });
  assert.match(p.panes()[0]!.text, /a → read the digest, and say whether its docs helped if you like/);
  p.run("key('a');");
  assert.equal(p.run('DLG.kind'), 'digest');
  const d = dialog(p);
  assert.match(d.text, /^acme workspaceD4 · your digest for acme, 2026-12-15/);
  assert.deepEqual(d.all().find((e) => e.className === 'md')!.all().filter((e) => e.tagName === 'H2').map((e) => e.text), ['Merged or closed', 'Did the docs help?']);
  assert.deepEqual(p.sent, [{ cmd: 'digest', args: ['read', 'D4'] }], 'opening it is your read');
  const record = button(p, 'Record')!;
  assert.equal(record.disabled, true, 'nothing chosen yet');
  const answer = (task: string, v: string) => d.all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-task'] === task && e.text === v)!;
  assert.equal(answer('demo.3', 'yes').className, 'chosen', 'a read already recorded shows as chosen');
  answer('demo.2', 'partly').fire('click');
  answer('demo.3', 'no').fire('click');
  assert.equal(record.disabled, false);
  record.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'digest', args: ['helped', 'D4', 'demo.2=partly', 'demo.3=no'] });
  assert.equal(dialog(p).hidden, true, 'recorded, the dialog closes');
});

test(':digest opens the digest attention lists, and :digest skip D<n> leaves it unread', () => {
  const p = withDigest();
  p.run("runCommand(':digest');");
  assert.equal(p.run('DLG.kind'), 'digest');
  p.run('closeDialog();');
  p.run("runCommand(':digest skip D4');");
  assert.deepEqual(p.sent.at(-1), { cmd: 'digest', args: ['skip', 'D4'] });
});

// ---------------------------------------------------------------- themes

const html = () => readFileSync(PAGE_PATH, 'utf8');
const themeOf = (p: Page) => p.run('document.documentElement.dataset.theme');

test('the page script runs in the head, before the styles, and touches no element until the document is parsed', () => {
  const page = html();
  const head = page.slice(0, page.indexOf('</head>'));
  assert.ok(head.includes('<script>'), 'the script is in the head');
  assert.ok(head.indexOf('<script>') < head.indexOf('<style>'), 'before the styles, so the theme is set before the first paint');
  assert.equal(page.split('<script>').length, 2, 'one script, the one the server gives its nonce');
  // In the head, getElementById finds nothing (the harness returns null): any element the script reached for would throw here.
  const p = loadPage({ beforeReady: true, storage: memoryStore() });
  assert.equal(p.byId('tabs').children.length, 0, 'the tabs wait for the document');
  p.ready();
  assert.ok(p.byId('tabs').children.length > 0, 'and are drawn once it is parsed');
});

test('the theme you chose is set on <html> before the document is parsed', () => {
  const store = memoryStore();
  store.setItem('callboard.theme', 'solarized-light');
  const p = loadPage({ beforeReady: true, storage: store });
  assert.equal(themeOf(p), 'solarized-light');
  // Nothing stored, something unknown stored, or storage blocked: the default.
  assert.equal(themeOf(loadPage({ beforeReady: true, storage: memoryStore() })), 'dark');
  const odd = memoryStore();
  odd.setItem('callboard.theme', 'neon');
  assert.equal(themeOf(loadPage({ beforeReady: true, storage: odd })), 'dark');
  assert.equal(themeOf(loadPage({ beforeReady: true, storage: 'throws' })), 'dark');
});

test(':theme and T change the theme, and this browser remembers the choice', () => {
  const store = memoryStore();
  const p = loadPage({ storage: store });
  p.run(`B = ${JSON.stringify(BOARD)}; render();`);
  p.run("runCommand(':theme');");
  assert.match(String(p.run('S.msg')), /^theme dark\b.*solarized-light.*solarized-dark/);

  p.run("runCommand(':theme solarized-light');");
  assert.equal(themeOf(p), 'solarized-light');
  assert.equal(store.data.get('callboard.theme'), 'solarized-light');
  p.run("runCommand(':theme neon');");
  assert.match(String(p.run('S.msg')), /^E475: :theme takes dark, solarized-light, or solarized-dark, not neon/);
  assert.equal(themeOf(p), 'solarized-light', 'an unknown name changes nothing');

  // T steps through the three in turn.
  p.run("key('T');");
  assert.equal(themeOf(p), 'solarized-dark');
  assert.match(String(p.run('S.msg')), /theme solarized-dark/);
  p.run("key('T');");
  assert.equal(themeOf(p), 'dark');
  p.run("key('T');");
  assert.equal(themeOf(p), 'solarized-light');
  assert.equal(store.data.get('callboard.theme'), 'solarized-light');

  assert.equal(p.run("complete('theme sol')"), 'theme solarized-');
  assert.equal(p.run("complete('theme solarized-d')"), 'theme solarized-dark ');
  assert.equal(p.run("complete('the')"), 'theme ');

  // Another page in this browser starts with it; with storage blocked, the theme still changes for this page.
  assert.equal(themeOf(loadPage({ storage: store })), 'solarized-light');
  const blocked = loadPage({ storage: 'throws' });
  blocked.run("runCommand(':theme solarized-dark');");
  assert.equal(themeOf(blocked), 'solarized-dark');
  blocked.run("key('T');");
  assert.equal(themeOf(blocked), 'dark');
});

test('the help lists T and :theme', () => {
  const page = html();
  assert.match(page, /<tr><td>T<\/td><td>[^<]*theme/);
  assert.match(page, /<tr><td>:theme dark\|solarized-light\|solarized-dark<\/td>/);
});

/** The page's style sheet: each theme's variables, and the rest of it. */
function themes(): { blocks: Record<string, Record<string, string>>; rest: string } {
  const css = /<style>([\s\S]*?)<\/style>/.exec(html())![1]!;
  const blocks: Record<string, Record<string, string>> = {};
  const rest = css.replace(/:root(?:\[data-theme="([a-z-]+)"\])?\s*\{([^}]*)\}/g, (_m, name: string | undefined, body: string) => {
    const vars: Record<string, string> = {};
    for (const [, k, v] of body.matchAll(/--([a-z-]+):\s*([^;]+);/g)) if (k !== 'mono') vars[k!] = v!.trim();
    blocks[name ?? 'dark'] = vars;
    return '';
  });
  return { blocks, rest };
}

test('every color is a theme variable, and each theme sets the same variables', () => {
  const { blocks, rest } = themes();
  assert.deepEqual(Object.keys(blocks).sort(), ['dark', 'solarized-dark', 'solarized-light']);
  const literal = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;
  assert.deepEqual(rest.match(literal) ?? [], [], 'no color written outside the theme blocks');
  const names = Object.keys(blocks['dark']!).sort();
  for (const v of ['notice', 'strike', 'scrim']) assert.ok(names.includes(v), `--${v} is a variable`);
  for (const [t, vars] of Object.entries(blocks)) assert.deepEqual(Object.keys(vars).sort(), names, `${t} sets every variable`);
});

/** WCAG contrast of two #rrggbb colors, unrounded. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('in every theme, text is at least 4.5:1 on every surface it is drawn on', () => {
  const { blocks } = themes();
  // Text in each of these colors is drawn on each of these backgrounds: panes, the page, wells (screens, editors, diffs), and
  // --sel (the status bar, a selected tab, a focused pane's title, picked table rows); the notice's text on its fill; and the
  // status bar's mode, and a pressed button, in --bg on an accent.
  const pairs: [string, string][] = [];
  for (const fg of ['fg', 'dim', 'focus', 'go', 'hold', 'bad']) for (const bg of ['bg', 'pane', 'well', 'sel']) pairs.push([fg, bg]);
  pairs.push(['notice', 'ws-text'], ['bg', 'focus'], ['bg', 'go'], ['bg', 'hold']);
  // Today's dark palette is kept as it is, with its one shortfall.
  const known = new Set(['dark: dim on sel']);
  const low: string[] = [];
  for (const [t, v] of Object.entries(blocks)) {
    for (const [fg, bg] of pairs) {
      const r = contrast(v[fg]!, v[bg]!);
      if (r < 4.5 && !known.has(`${t}: ${fg} on ${bg}`)) low.push(`${t}: ${fg} on ${bg} is ${r.toFixed(3)}:1`);
    }
  }
  assert.deepEqual(low, []);
});

test('in every theme, each workspace color and the neutral one carry their text at 4.5:1 or more', () => {
  const { blocks } = themes();
  for (const [t, v] of Object.entries(blocks)) {
    const fills = Object.keys(v).filter((k) => k.startsWith('ws-') && k !== 'ws-text').map((k) => k.slice(3));
    assert.deepEqual(fills.sort(), [...WORKSPACE_COLORS, 'neutral'].sort(), `${t} has the palette's colors and no other`);
    for (const x of fills) {
      const r = contrast(v['ws-text']!, v[`ws-${x}`]!);
      assert.ok(r >= 4.5, `${t}: text on ${x} is ${r.toFixed(2)}:1`);
    }
  }
  // Each fill is a class of its own, and its text always the color checked here, never one dimmed.
  const css = /<style>([\s\S]*?)<\/style>/.exec(html())![1]!;
  for (const x of [...WORKSPACE_COLORS, 'neutral']) assert.match(css, new RegExp(`\\.ws-${x} \\{ background: var\\(--ws-${x}\\); \\}`));
  assert.match(css, /\.ws \{ color: var\(--ws-text\);/);
});

// ---------------------------------------------------------------- which workspace this console is for

const WS_CLIENTS = [{ name: 'acme', color: 'teal', profiles: [] }, { name: 'globex', color: 'orange', profiles: [] }];
/** Every workspace's console: demo is acme's, other is globex's. */
const ALL_WS = {
  ...BOARD, clients: WS_CLIENTS,
  streams: [BOARD.streams[0], { ...BOARD.streams[0], id: 'other', name: 'Other', client: 'globex', tasks: ['other.1'] }],
  tasks: [...BOARD.tasks, { ...taskView('other.1'), initiative: 'other', ownTitle: 'T', ownName: '', brief: 'b' }],
};
const ONE_WS = { ...BOARD, client: 'acme', clients: [WS_CLIENTS[0]] };
const onBoard = (board: unknown, o: LoadOpts = {}) => { const p = loadPage(o); p.run(`applyBoard(${JSON.stringify(board)});`); return p; };
const iconOf = (p: Page) => decodeURIComponent(p.byId('icon').attrs['href']!.replace('data:image/svg+xml,', ''));
const has = (e: El, cls: string) => e.className.split(' ').includes(cls);
const strip = (p: Page) => p.byId('dialog').querySelector('.dialog-ws')!;

test('the banner, the tab title, and the icon name the workspace, in its color', () => {
  const p = onBoard(ONE_WS);
  const b = p.byId('workspace');
  assert.match(p.byId('workspace-name').text, /^acme/);
  assert.ok(has(b, 'ws') && has(b, 'ws-teal'), b.className);
  assert.equal(p.run('document.title'), 'acme · Callboard');
  const icon = iconOf(p);
  assert.ok(icon.includes(`fill="${themes().blocks['dark']!['ws-teal']}"`), icon);
  assert.match(icon, />A<\/text>/);
  // A color changed with workspace.color shows with the next board.
  p.run(`applyBoard(${JSON.stringify({ ...ONE_WS, clients: [{ ...WS_CLIENTS[0], color: 'pink' }] })});`);
  assert.ok(has(b, 'ws-pink') && !has(b, 'ws-teal'), b.className);
  assert.ok(iconOf(p).includes(themes().blocks['dark']!['ws-pink']!));
});

test('a console for every workspace says so, in the neutral color', () => {
  const p = onBoard(ALL_WS);
  assert.equal(p.byId('workspace-name').text, 'All workspaces');
  assert.ok(has(p.byId('workspace'), 'ws-neutral'));
  assert.equal(p.run('document.title'), 'All workspaces · Callboard');
  assert.ok(iconOf(p).includes(themes().blocks['dark']!['ws-neutral']!));
  assert.doesNotMatch(iconOf(p), /<text/, 'no letter, which would read as a workspace\'s');
});

test('the banner stays through every view, a lost connection, and a board that could not be built', () => {
  const p = onBoard(ONE_WS);
  const said = () => { assert.match(p.byId('workspace-name').text, /^acme/); assert.equal(p.run('document.title'), 'acme · Callboard'); };
  for (const v of p.run('VIEWS.map((x) => x.mode)') as string[]) { p.run(`S.mode = '${v}'; S.level = 0; render();`); said(); }
  p.run("setConn('reconnecting');"); said();
  p.run("applyBoard({ error: 'no' });"); said();
});

test('a workspace name is text wherever it goes, whatever it holds, and an unknown color is the neutral one', () => {
  const name = '<b>&"x';
  const p = onBoard({ ...ONE_WS, client: name, clients: [{ name, color: 'plaid', profiles: [] }] });
  assert.ok(p.byId('workspace-name').text.startsWith(name));
  assert.ok(has(p.byId('workspace'), 'ws-neutral'));
  assert.match(iconOf(p), />&lt;<\/text>/);
  // A console started for a workspace nobody set up still says which it was asked for.
  assert.match(onBoard({ ...ONE_WS, client: 'nobody', clients: [] }).byId('workspace-name').text, /^nobody/);
});

test('a dialog that acts says the workspace it acts in, in its color', () => {
  const one = onBoard(ONE_WS);
  one.run("openTitle('demo.1');");
  assert.match(strip(one).text, /^acme/);
  assert.ok(has(strip(one), 'ws-teal'));
  assert.equal((one.run('DLG.el') as El).attrs['aria-describedby'], strip(one).attrs['id'], 'and it is read out with the dialog');

  // In every workspace's console, the workspace of what the dialog is about.
  const all = onBoard(ALL_WS);
  for (const [id, name, color] of [['demo.1', 'acme', 'teal'], ['other.1', 'globex', 'orange']] as const) {
    for (const open of ['openTitle', 'openName', 'openBrief']) {
      all.run(`${open}('${id}');`);
      assert.match(strip(all).text, new RegExp(`^${name}`), `${open} ${id}`);
      assert.ok(has(strip(all), `ws-${color}`));
      all.run('closeDialog();');
    }
  }
});

test('the approval, report, idea, message, and digest dialogs each name their workspace in an all-workspaces console', () => {
  const p = onBoard(ALL_WS);
  const named = (code: string) => {
    p.run(code);
    const s = strip(p);
    assert.match(s.text, /^globex/, code);
    assert.ok(has(s, 'ws-orange'), code);
    p.run("if (DLG) { DLG = null; $('dialog').replaceChildren(); }");
  };
  const at = { command: null, note: '' };
  // A question's item carries its workspace: its task may be closed, or none at all.
  named(`openDialog(${JSON.stringify({ ...item('decision', 'decision:Q1', '-', null), workspace: 'globex', question: { id: 1, kind: 'plain', title: '', text: 'q', asker: null, delegate: 'lead', handoff: 'x', files: [], doc: null, attach: at } })});`);
  named(`openReport(${JSON.stringify({ id: 1, task: 'other.1', outcome: 'done', markdown: '', text: '', attach: at })});`);
  named(`messageDialog(${JSON.stringify({ id: 1, from: 'other.1.author', to: 'other.1.reviewer', toAgent: 'x', toState: 'idle', text: 't' })});`);
  named(`openDigest(${JSON.stringify({ id: 1, client: 'globex', day: 'd', docs: [], markdown: '' })});`);
  for (const f of ['dropIdeaDialog', 'labelIdeaDialog', 'splitIdeaDialog', 'editIdea', 'openIdeaAnswer', 'openIdeaAsk']) {
    named(`${f}(${JSON.stringify({ id: 'I3', client: 'globex', title: 't', labels: [], tasks: [], answers: [], firstDiscussed: '2026-12-01', status: 'open', hasBrief: false, blocker: 'b', blockerKind: 'decision' })});`);
  }
});

test('a y/n question about a close, a start, a park, or delivery says the workspace beside it', () => {
  const p = onBoard(ALL_WS);
  for (const c of [':close other.1', ':start other.1', ':park other.1', ':delivery on other']) {
    p.run(`runCommand('${c}'); renderCmd();`);
    const chip = p.byId('cmd').querySelector('.ws');
    assert.ok(chip, c);
    assert.equal(chip.text, 'globex', c);
    assert.ok(has(chip, 'ws-orange'), c);
    p.run('S.confirm = null;');
  }
  const one = onBoard(ONE_WS);
  one.run("runCommand(':close demo.1'); renderCmd();");
  assert.equal(one.byId('cmd').querySelector('.ws')!.text, 'acme');
});

test('the new-task form says the workspace its initiative gives, and changes with it', () => {
  const p = onBoard({ ...ALL_WS, templates: NEW_BOARD.templates, repos: [] });
  p.run("openNewTask([{ name: 'r', path: '/r', key: 'r', initiatives: [] }]);");
  assert.ok(has(strip(p), 'ws-neutral'));
  assert.match(strip(p).text, /choose the initiative/i);
  p.run("DLG.fields.ini.value = 'other'; DLG.fields.ini.fire('change');".replace(/fire\('change'\)/, "fire('change', {})"));
  assert.match(strip(p).text, /^globex/);
  assert.ok(has(strip(p), 'ws-orange'));
  // A restarted console whose first board fails, with the form open: the error shows, and the form keeps its workspace.
  p.run("applyBoard({ error: 'no' });");
  assert.match(strip(p).text, /^globex/);
  assert.ok(has(strip(p), 'ws-orange'));
  // Its workstream gone from the board since: the choice still says whose it is.
  p.run(`applyBoard(${JSON.stringify({ ...ALL_WS, streams: [ALL_WS.streams[0]], tasks: BOARD.tasks })});`);
  assert.match(strip(p).text, /^globex/);
});

for (const [what, failed] of [['a plan', false], ['a plan after a task that failed to add', true]] as const) {
  test(`${what} says the workspace its tasks were added in, whatever the form's selectors say by then`, async () => {
    const p = withRepos({ board: { ...NEW_BOARD, clients: WS_CLIENTS, streams: [NEW_BOARD.streams[0], ALL_WS.streams[1]] } });
    p.run(`applyBoard(B); openNewTask([{ name: 'app', path: '/w/app', key: 'app', initiatives: [] }, { name: 'lib', path: '/w/lib', key: 'lib', initiatives: [] }]);`);
    p.run("DLG.fields.ini.value = 'demo'; DLG.fields.tpl.value = 'pair'; DLG.fields.brief.set('Do it.'); DLG.fields.title.value = 'A task'; DLG.fields.branch.value = 'feat-x'; DLG.NT.branchEdited = true; DLG.fields.ini.fire('change', {});");
    // Each command waits until the test lets it go.
    p.run(`globalThis.held = []; globalThis.ran = []; runAction = (cmd, args) => { ran.push([cmd, ...args].join(' ')); return new Promise((ok) => held.push(ok)); };`);
    p.run('DLG.submit();');
    const locked = () => p.run('[DLG.fields.ini, DLG.fields.newId, DLG.fields.newWorkspace].map((x) => x.disabled).join()');
    assert.equal(locked(), 'true,true,true', 'the choice of workspace cannot change from the submit on, the branch check included');
    await settle(); await settle();
    // Even set some other way, the strip and the plan stay with what was sent.
    p.run("DLG.fields.ini.value = 'other'; DLG.fields.ini.fire('change', {});");
    assert.match(strip(p).text, /^acme/);
    const next = async (r: unknown) => { p.run(`held.shift()(${JSON.stringify(r)});`); await settle(); await settle(); };
    await next({ ok: true, output: 'task demo.3 added in /w/app' });
    await next({ ok: true, output: 'the plan' });
    await next(failed ? { ok: false, error: 'no such branch' } : { ok: true, output: 'task demo.4 added in /w/lib' });
    if (!failed) await next({ ok: true, output: 'the plan' });
    assert.equal(p.run('DLG.kind'), 'plan');
    assert.match(strip(p).text, /^acme/);
    assert.ok(has(strip(p), 'ws-teal'));
    for (const c of (p.run('ran.join("\\n")') as string).split('\n').filter((x) => x.startsWith('task add'))) assert.match(c, /^task add demo /);
  });
}

test('a new initiative goes to the workspace chosen when the form was sent, and a refusal gives the choice back', async () => {
  const p = withRepos({ board: { ...NEW_BOARD, clients: WS_CLIENTS } });
  p.run(`applyBoard(B); openNewTask([{ name: 'app', path: '/w/app', key: 'app', initiatives: [] }]);`);
  p.run("DLG.fields.ini.value = '+new'; DLG.fields.newId.value = 'hub'; DLG.fields.newName.value = 'Hub'; DLG.fields.newWorkspace.value = 'globex'; DLG.fields.tpl.value = 'pair'; DLG.fields.brief.set('Do it.'); DLG.fields.title.value = 'A task'; DLG.fields.branch.value = 'feat-x'; DLG.NT.branchEdited = true;");
  p.run(`globalThis.held = []; globalThis.ran = []; runAction = (cmd, args) => { ran.push([cmd, ...args].join(' ')); return new Promise((ok) => held.push(ok)); };`);
  p.run("DLG.submit(); DLG.fields.newWorkspace.value = 'acme';");
  await settle(); await settle();
  assert.match(String(p.run('ran[0]')), /^initiative add hub --workspace=globex /);
  p.run("held.shift()({ ok: false, error: 'no' });");
  await settle(); await settle();
  assert.equal(p.run('DLG.kind'), 'new');
  assert.equal(p.run('DLG.fields.ini.disabled || DLG.fields.newWorkspace.disabled'), false);
  assert.match(strip(p).text, /^acme/, 'and the strip follows it again');
});

test('where an all-workspaces view names a workspace, it is in that workspace\'s color; a workspace\'s own console repeats it in plain text', () => {
  const p = onBoard(ALL_WS);
  p.run("S.mode = 'streams'; S.level = 0; render();");
  const chips = p.panes().map((e) => e.querySelector('.ws')).filter((e) => e !== null);
  assert.deepEqual(chips.map((e) => [e.text, e.className]), [['acme', 'ws ws-chip ws-teal'], ['globex', 'ws ws-chip ws-orange']]);
  // The usage pane's rows by workspace; "other" is several, so it has no color.
  assert.equal((p.run("useLabelEl('workspace', 'globex')") as El).className, 'ws ws-chip ws-orange');
  assert.equal(p.run("useLabelEl('workspace', 'other')"), 'other');
  // A pane titled with a workspace: its name in the title, once.
  p.run("panesNow = () => [{ key: 'x', kind: 'item', title: 'writer · globex', ws: 'globex', body: () => [] }]; renderPanes();");
  const name = p.panes()[0]!.querySelector('.name')!;
  assert.equal(name.text, 'writer · globex');
  assert.equal(name.querySelector('.ws')!.text, 'globex');
  const one = onBoard(ONE_WS);
  one.run("S.mode = 'streams'; S.level = 0; render();");
  assert.equal(one.panes()[0]!.querySelector('.ws'), null);
  assert.match(one.panes()[0]!.text, /acme · delivery ON/);
});

// ---------------------------------------------------------------- what a redraw, a reconnect, and a reload keep

/** Attention with these items, each a [converged] one of its own task. */
const listOf = (...ids: string[]) => ({ ...BOARD, attention: ids.map((id) => item('converged', `converged:${id}:1`, id, `ack ${id}`)) });
const focused = (p: Page) => p.run('(focusedPane() || {}).key');
/** The browser tab a page runs in: a reload loads the page again with the same storage. */
const tabOf = () => ({ storage: memoryStore(), tab: memoryStore() });

test('new state keeps the item you selected selected, wherever it now stands, and the keys act on it', () => {
  const p = loadPage();
  apply(p, listOf('demo.1', 'demo.2', 'demo.3'));
  p.run("runCommand(':attention'); S.focus = 1; render();");
  apply(p, listOf('demo.9', 'demo.8', 'demo.1', 'demo.2', 'demo.3'));
  assert.equal(focused(p), 'att:converged:demo.2:1');
  p.run("key('a');");
  assert.equal(p.run('S.cmd'), 'ack demo.2');
  p.run('S.cmd = null;');
  // Gone: the next one, and with none after it the one before.
  apply(p, listOf('demo.9', 'demo.1', 'demo.3'));
  assert.equal(focused(p), 'att:converged:demo.3:1');
  apply(p, listOf('demo.9', 'demo.1'));
  assert.equal(focused(p), 'att:converged:demo.1:1');
});

test('a redraw that waits for marked text still moves the selection with its item', () => {
  const p = loadPage();
  apply(p, listOf('demo.1', 'demo.2'));
  p.run("runCommand(':attention'); S.focus = 1; render();");
  const body = p.panes()[1]!.querySelector('.pane-body');
  Object.assign(p.selection, { isCollapsed: false, anchorNode: body, focusNode: body });
  apply(p, listOf('demo.9', 'demo.1', 'demo.2'));
  assert.equal(p.panes().length, 2, 'not drawn yet');
  assert.equal(focused(p), 'att:converged:demo.2:1');
});

test('a console that restarts keeps the selection, in sight, also when its first board could not be built', (t) => {
  const p = loadPage({ search: '?token=t' });
  const send = (b: unknown) => FakeEvents.all.at(-1)!.fire('board', { data: JSON.stringify(b) });
  send(listOf('demo.1', 'demo.2', 'demo.3'));
  p.run("runCommand(':attention'); S.focus = 2; render();");
  FakeEvents.all.at(-1)!.fire('error');
  FakeEvents.all.at(-1)!.fire('open');
  send({ error: 'the database is locked' });
  p.run('render();');
  p.run(LAPTOP);
  El.scrolled = [];
  t.after(() => { El.scrolled = null; });
  send(listOf('demo.9', 'demo.8', 'demo.7', 'demo.6', 'demo.5', 'demo.4', 'demo.1', 'demo.2', 'demo.3'));
  assert.equal(focused(p), 'att:converged:demo.3:1');
  assert.deepEqual(El.scrolled, ['att:converged:demo.3:1']);
});

test('the idea you picked stays picked through a board that could not be built; once it is gone, the nearest one is', () => {
  const p = loadPage();
  const board = (...ns: number[]) => ({ ...NEW_BOARD, ideas: ns.map((n) => ideaView(n)) });
  apply(p, board(5, 4, 3, 2));
  p.run("runCommand(':ideas'); render(); key('j'); key('j');");
  assert.equal(p.run('S.ideas.pick'), 'I3');
  apply(p, { error: 'the database is locked' });
  p.run('render();');
  apply(p, board(6, 5, 4, 3, 2));
  assert.equal(p.run('S.ideas.pick'), 'I3');
  apply(p, board(6, 5, 4, 2));
  assert.equal(p.run('S.ideas.pick'), 'I2');
});

test('the session you picked in agents, and the row in usage, stay picked when their order changes', async () => {
  const p = loadPage();
  const rows = [agentRow('demo.1.author'), agentRow('demo.2.author'), agentRow('demo.3.author')];
  const board = (xs: unknown[]) => ({ ...BOARD, agents: { ...AGENTS, sessions: xs } });
  apply(p, board(rows));
  p.run("runCommand(':agents'); render(); key('j');");
  const was = p.run('pickedAgentRow().id');
  apply(p, board([agentRow('demo.0.author'), ...rows]));
  assert.equal(p.run('pickedAgentRow().id'), was);
  await settle();
  // Usage, zoomed: the cursor's row by what it names.
  const usage = (...names: string[]) => JSON.stringify({ ok: true, usage: { ...USAGE, rows: names.map((n) => usageRow([n], 1, 0.5)) } });
  p.run(`var next = ${usage('demo.1', 'demo.2')}; getJson = () => Promise.resolve(next);`);
  p.run("USE = null; S.level = 1; S.focus = 0; render();");
  await settle();
  p.run("S.use.cur.r = 2; render();");
  p.run(`next = ${usage('demo.7', 'demo.1', 'demo.2')}; loadUsage(false);`);
  await settle();
  assert.equal(p.run('useLines(USE.report)[S.use.cur.r].row.keys[0]'), 'demo.2');
});

test('a browser reload comes back to the same view with the same item selected and in sight', (t) => {
  const tab = tabOf();
  const p = loadPage(tab);
  apply(p, listOf('demo.1', 'demo.2', 'demo.3'));
  p.run("runCommand(':attention'); S.focus = 1; render();");
  const q = loadPage(tab);
  q.run(LAPTOP);
  El.scrolled = [];
  t.after(() => { El.scrolled = null; });
  apply(q, listOf('demo.9', ...Array.from({ length: 12 }, (_, i) => `demo.${i + 20}`), 'demo.1', 'demo.2'));
  assert.equal(q.run('S.mode'), 'attention');
  assert.equal(focused(q), 'att:converged:demo.2:1');
  assert.deepEqual(El.scrolled, ['att:converged:demo.2:1']);
  // Gone since: the nearest.
  const r = loadPage(tab);
  apply(r, listOf('demo.1', 'demo.3'));
  assert.equal(focused(r), 'att:converged:demo.1:1');
  // Another tab starts afresh.
  const other = loadPage({ storage: tab.storage, tab: memoryStore() });
  apply(other, listOf('demo.1'));
  assert.equal(other.run('S.mode'), 'streams');
});

test('a reload inside a task comes back to its sessions; when it closed meanwhile, to the task nearest it', () => {
  const tab = tabOf();
  const p = loadPage(tab);
  apply(p, BOARD);
  p.run("runCommand(':e demo.1'); S.focus = 1; render();");
  const q = loadPage(tab);
  apply(q, BOARD);
  assert.deepEqual([q.run('S.level'), q.run('S.task'), focused(q)], [2, 'demo.1', 'session:demo.1.reviewer']);
  const three = { ...BOARD, streams: [{ ...BOARD.streams[0]!, tasks: ['demo.0', 'demo.1', 'demo.2'] }], tasks: [taskView('demo.0'), taskView('demo.1'), taskView('demo.2')] };
  apply(q, three);
  apply(q, { ...three, streams: [{ ...three.streams[0]!, tasks: ['demo.0', 'demo.2'] }], tasks: [taskView('demo.0'), taskView('demo.2')] });
  assert.deepEqual([q.run('S.level'), focused(q)], [1, 'task:demo.2']);
});

test('a page without storage, or with a place it cannot read, opens as it does the first time', () => {
  const tab = memoryStore();
  tab.setItem('callboard.place', '{"S":{"mode":"nope"},"here":7}');
  const p = loadPage({ tab });
  apply(p, BOARD);
  assert.equal(p.run('S.mode'), 'streams');
  assert.equal(p.panes().length, 1);
});

/** Marks text in an element, from the first to the last character of what it names. */
function mark(p: Page, el: El, text: string): void {
  const node = el.all().find((e) => e.tagName === '#text' && e.textContent.includes(text))!;
  const at = node.textContent.indexOf(text);
  Object.assign(p.selection, { isCollapsed: false, anchorNode: node, anchorOffset: at, focusNode: node, focusOffset: at + text.length });
}
const marked = (p: Page) => (p.selection.isCollapsed || !(p.selection.anchorNode instanceof El) ? null
  : p.selection.anchorNode.textContent.slice(p.selection.anchorOffset, p.selection.focusOffset));

test('text you marked stays marked when a pane, the message line, or a dialog is drawn again, unless that line changed', () => {
  const p = withBriefing();
  p.run("runCommand(':e demo.1'); render();");
  mark(p, p.panes()[0]!, 'fake-author');
  const node = p.selection.anchorNode;
  p.run("key('l');");
  assert.notEqual(p.selection.anchorNode, node, 'the pane was drawn again');
  assert.ok(p.byId('panes').contains(p.selection.anchorNode));
  assert.equal(marked(p), 'fake-author');
  // The message line.
  p.run("say('callboard park demo.1 --now', 'go'); renderCmd();");
  mark(p, p.byId('cmd'), 'park demo.1');
  p.run('renderCmd();');
  assert.ok(p.byId('cmd').contains(p.selection.anchorNode));
  assert.equal(marked(p), 'park demo.1');
  p.run("say('something else', 'go'); renderCmd();");
  assert.equal(p.byId('cmd').contains(p.selection.anchorNode), false, 'that line changed');
});

test('what you typed to a session is there after a reload, and gone once it is sent', async () => {
  const tab = tabOf();
  const box = (p: Page) => p.byId('panes').all().find((e) => e.dataset['say'] === 'demo.1.author')!;
  const p = loadPage(tab);
  apply(p, BOARD);
  p.run("runCommand(':e demo.1'); render();");
  box(p).fire('input', { target: { value: 'try the other lock' } });
  const q = loadPage({ ...tab, fetch: () => Promise.resolve({ json: () => Promise.resolve({ ok: true, detail: 'sent' }) }) });
  apply(q, BOARD);
  assert.equal(box(q).value, 'try the other lock');
  q.run("sendTyped(task('demo.1').sessions[0], { value: 'try the other lock' }, null);");
  await settle(); await settle();
  assert.equal([...tab.storage.data.keys()].some((k) => k.includes('demo.1.author')), false);
});

const input = (p: Page, label: string) => dialog(p).all().find((e) => e.attrs['aria-label'] === label)!;

test('a reload opens the title, name, and workstream dialogs again with what you typed; Cancel keeps it, undo drops it', async () => {
  for (const [cmd, label, start] of [['title demo.1', 'Title of demo.1', 'demo.1'], ['name demo.1', 'Name of demo.1', ''], ['initiative demo', 'Goal of demo', '']] as const) {
    const tab = tabOf();
    const board = { ...BOARD, tasks: BOARD.tasks.map((t) => ({ ...t, ownTitle: t.id, ownName: '' })) };
    const p = loadPage(tab);
    apply(p, board);
    p.run(`runCommand(':${cmd}'); render();`);
    type(input(p, label), 'half a thought');
    const q = loadPage(tab);
    apply(q, board);
    assert.equal(dialog(q).hidden, false, `${cmd}: opened again`);
    assert.equal(input(q, label).value, 'half a thought');
    assert.match(dialog(q).text, /unsaved edits, kept/);
    button(q, 'Cancel')!.fire('click');
    q.run(`runCommand(':${cmd}'); render();`);
    assert.equal(input(q, label).value, 'half a thought', 'Cancel keeps it');
    button(q, 'undo my edits')!.fire('click');
    assert.equal(input(q, label).value, start);
    // Closed before a reload: it stays closed.
    button(q, 'Cancel')!.fire('click');
    const r = loadPage(tab);
    apply(r, board);
    assert.equal(r.run('DLG'), null);
    // Saved: no draft is left.
    r.run(`runCommand(':${cmd}'); render();`);
    type(input(r, label), 'done');
    button(r, 'Save')!.fire('click');
    await settle();
    assert.deepEqual([...tab.storage.data.keys()].filter((k) => !k.endsWith('.view')), []);
  }
});

test('a reload opens the idea dialogs again with what you typed', async () => {
  for (const [k, kind, label] of [['e', 'idea-edit', 'Title'], ['x', 'idea', 'Why I4 is dropped'], ['L', 'idea', 'Labels of I4'], ['s', 'idea', 'Stages']] as const) {
    const tab = tabOf();
    const p = withIdeas(tab);
    p.run("S.ideas.pick = 'I4'; loadIdea(); render();");
    await settle(); await settle();
    p.run(`key('${k}');`);
    await settle();
    type(input(p, label), 'half a thought');
    const q = withIdeas({ ...tab, reload: true });
    await settle(); await settle(); await settle();
    assert.equal(q.run('DLG && DLG.kind'), kind, k);
    assert.equal(input(q, label).value, 'half a thought');
  }
});

test('an idea form keeps only what you changed, so a value changed elsewhere since is not put back', async () => {
  const tab = tabOf();
  const p = withIdeas(tab);
  p.run("S.ideas.pick = 'I3'; key('e');");
  type(input(p, 'Source'), 'a talk');
  p.run('closeDialog(); render();');
  p.run("ideaById('I3').title = 'Renamed elsewhere'; key('e');");
  assert.deepEqual([input(p, 'Title').value, input(p, 'Source').value], ['Renamed elsewhere', 'a talk']);
});

test('a reload opens the answer, message, report, and digest dialogs again, with what you typed or chose', async () => {
  const again = (tab: ReturnType<typeof tabOf>, board: unknown) => { const q = loadPage(tab); apply(q, board); return q; };
  const open = (board: unknown, focus: number, o: ReturnType<typeof tabOf>) => { const p = loadPage(o); apply(p, board); p.run(`runCommand(':attention'); S.focus = ${focus}; key('a');`); return p; };
  let tab = tabOf();
  const choose = { ...QBOARD, attention: QBOARD.attention.map((i) => (i === QBOARD.attention[1] ? { ...prItem(7, 'pr-body'), question: { ...prItem(7, 'pr-body').question, pr: { line: '', choice: { ready: true, opens: true } } } } : i)) };
  const asking = open(choose, 1, tab);
  type(areas(asking)[1]!, 'say why');
  const [ready, draft] = radios(asking);
  ready!.checked = false;
  draft!.checked = true;
  draft!.fire('change');
  let q = again(tab, choose);
  assert.equal(q.run('DLG.kind'), 'answer');
  assert.equal(areas(q)[1]!.value, 'say why');
  assert.deepEqual(radios(q).map((x) => x.checked), [false, true], 'the draft you chose, not the default');
  // Its question gone: no dialog, and the page says so.
  q = again(tab, BOARD);
  assert.equal(q.run('DLG'), null);
  assert.match(String(q.run('S.msg')), /not on the board any more/);

  tab = tabOf();
  const relay = { ...BOARD, attention: [messageItem] };
  let p = open(relay, 0, tab);
  type(areas(p)[0]!, 'Rebase onto main.');
  type(input(p, 'Why you decline it'), 'later');
  q = again(tab, relay);
  assert.deepEqual([areas(q)[0]!.value, input(q, 'Why you decline it').value], ['Rebase onto main.', 'later']);

  tab = tabOf();
  p = withReport(tab);
  const reports = JSON.parse(String(p.run('JSON.stringify(B)')));
  p.run("key('a');");
  q = again(tab, reports);
  assert.deepEqual([q.run('DLG.kind'), q.run('DLG.rep.id')], ['report', 2]);

  tab = tabOf();
  p = withDigest(tab);
  const digests = JSON.parse(String(p.run('JSON.stringify(B)')));
  p.run("key('a');");
  dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.text === 'partly')!.fire('click');
  q = again(tab, digests);
  assert.equal(q.run('DLG.kind'), 'digest');
  assert.ok(dialog(q).all().some((e) => e.text === 'partly' && e.className === 'chosen'), 'your choice, not recorded yet');
  assert.equal(button(q, 'Record')!.disabled, false);
});

test('a reload opens what you were reading with the advisor again: a briefing, a brief, an idea, the memory, and an idea to answer or queue', async () => {
  const board = { ...NEW_BOARD, ideas: IDEAS, advice: NO_ADVICE, tasks: [...NEW_BOARD.tasks, { ...taskView('demo.7'), brief: 'the brief', briefing: briefed() }] };
  const fetch = (url: string) => Promise.resolve({ json: () => Promise.resolve(url.startsWith('/api/idea') ? { ok: true, idea: { ...IDEAS[1], brief: 'b' } } : url.startsWith('/api/memory') ? { ok: true, memory: { notes: [], log: [] } } : { ok: false, error: 'no' }) });
  for (const [cmd, kind] of [['briefing demo.7', 'briefing'], ['brief demo.7', 'brief'], ['memory acme', 'memory'], ['advisor I4', 'ask'], ["", 'idea-answer'], ['queue I4 app', 'new']] as const) {
    const tab = tabOf();
    const p = loadPage({ ...tab, fetch });
    apply(p, board);
    p.run("runCommand(':ideas'); render();");
    p.run(cmd ? `runCommand(':${cmd}'); render();` : "S.ideas.pick = 'I3'; key('a');");
    await settle(); await settle(); await settle();
    assert.equal(p.run('DLG && DLG.kind'), kind, `${kind}: opens`);
    const text = dialog(p).text;
    const q = loadPage({ ...tab, fetch });
    apply(q, board);
    await settle(); await settle(); await settle();
    assert.equal(q.run('DLG && DLG.kind'), kind, `${kind}: opens again`);
    assert.equal(dialog(q).text, text);
  }
});

test('a reload opens the new-task form again, for the repository or the idea it was for', async () => {
  const tab = tabOf();
  const p = withRepos({ ...tab });
  p.run("render(); S.focus = 0; key('n');");
  await settle();
  p.run("DLG.fields.title.value = 'A title'; DLG.fields.title.fire('input');");
  const q = withRepos({ ...tab, reload: true });
  await settle();
  assert.equal(q.run('DLG && DLG.kind'), 'new');
  assert.equal(q.run('DLG.fields.title.value'), 'A title');
});

test('a reload at the launch plan offers its choices again, while the task has not started', async () => {
  const tab = tabOf();
  const p = withRepos({ ...tab });
  p.run("render(); S.focus = 0; key('n');");
  await settle();
  p.run("DLG.fields.title.value = 'T'; DLG.fields.brief.set('b');");
  await p.run('DLG.submit()');
  assert.equal(p.run('DLG.kind'), 'plan');
  const ids = JSON.parse(String(p.run('JSON.stringify(DLG.ids)'))) as string[];
  const board = { ...NEW_BOARD, tasks: [...NEW_BOARD.tasks, ...ids.map((id) => ({ ...taskView(id), sessions: [], state: 'planned' }))] };
  const q = withRepos({ ...tab, reload: true, board });
  assert.equal(q.run('DLG && DLG.kind'), 'plan');
  button(q, 'Hold')!.fire('click');
  assert.equal(q.run('DLG'), null);
  assert.match(String(q.run('S.msg')), /planned and held/);
});

test('a dialog open on a page older than the console offers Reload itself, since it covers the notice', () => {
  const p = loadPage({ version: V1, search: '?token=t' });
  apply(p, QBOARD);
  p.run("runCommand(':attention'); S.focus = 1; key('a');");
  assert.equal(button(p, 'Reload'), undefined);
  p.run(`applyHello({ version: ${JSON.stringify(V2)} });`);
  assert.match(dialog(p).text, /This page is older than the console/);
  button(p, 'Reload')!.fire('click');
  assert.equal(p.reloads(), 1);
});

test('a page older than the console reloads by itself, once, and only while nothing is open, typed, marked, or on its way', async () => {
  const start = (tab = tabOf()) => {
    const p = loadPage({ ...tab, version: V1, search: '?token=t' });
    apply(p, QBOARD);
    p.run("runCommand(':attention'); S.focus = 1; render();");
    p.run(`applyHello({ version: ${JSON.stringify(V2)} }); TOUCHED = 0;`);
    return p;
  };
  const tab = tabOf();
  const p = start(tab);
  // Just used: it waits.
  p.run('TOUCHED = Date.now(); reloadWhenIdle();');
  assert.equal(p.reloads(), 0);
  p.run('TOUCHED = 0; reloadWhenIdle();');
  assert.equal(p.reloads(), 1);
  // The page that came back is still not the console's: it does not go round in circles.
  const q = start(tab);
  q.run('reloadWhenIdle();');
  assert.equal(q.reloads(), 0);
  for (const [what, code] of [['a dialog', "key('a');"], ['the command line', "S.cmd = '';"], ['a y/n question', "S.confirm = { text: 'x', run() {} };"], ['the search', 'S.searching = true;'],
    ['a draft to a session shown', "runCommand(':e demo.1'); drafts['demo.1.author'] = 'x'; render();"], ['an action on its way', 'RUNNING = 1;']] as const) {
    const r = start();
    r.run(`${code} reloadWhenIdle();`);
    assert.equal(r.reloads(), 0, what);
  }
  const m = start();
  m.selection.isCollapsed = false;
  m.run('reloadWhenIdle();');
  assert.equal(m.reloads(), 0, 'marked text');
  // Without the tab's storage it could neither come back to the same place nor know it had reloaded.
  const none = loadPage({ version: V1, search: '?token=t' });
  apply(none, QBOARD);
  none.run(`applyHello({ version: ${JSON.stringify(V2)} }); TOUCHED = 0; reloadWhenIdle();`);
  assert.equal(none.reloads(), 0);
});

// ---------------------------------------------------------------- opening a task from where it is shown

/** A click on a pane, as the browser reports it to the panes' listener. */
const clickPane = (p: Page, key: string, o: Record<string, unknown> = {}): void => {
  const pane = p.panes().find((e) => e.dataset['key'] === key)!;
  p.byId('panes').fire('click', { button: 0, detail: 1, target: { closest: (q: string) => (q === '.pane' ? pane : null) }, ...o });
};
const at = (p: Page) => [p.run('S.mode'), p.run('S.level'), focused(p)];
const taskRowOf = (p: Page, id: string) => p.byId('panes').all().find((e) => e.dataset['task'] === id)!;

test('in workstreams a click goes in as Enter does: a workstream to its tasks, a task to its sessions; a task\'s row opens the task at once', () => {
  const p = loadPage();
  apply(p, BOARD);
  clickPane(p, 'stream:demo');
  assert.deepEqual(at(p), ['streams', 1, 'task:demo.1']);
  clickPane(p, 'task:demo.2');
  assert.deepEqual(at(p), ['streams', 2, 'session:demo.2.author']);
  // Inside the task a click only moves the focus, and Esc goes back out.
  clickPane(p, 'thread:demo.2');
  assert.deepEqual(at(p), ['streams', 2, 'thread:demo.2']);
  p.run("key('Escape'); key('Escape');");
  assert.equal(p.run('S.level'), 0);
  const row = taskRowOf(p, 'demo.2');
  assert.match(row.className, /clickable/);
  assert.match(row.attrs['title']!, /opens demo\.2/);
  let stopped = 0;
  row.fire('click', { stopPropagation: () => { stopped++; }, detail: 1, target: { closest: () => null } });
  assert.equal(stopped, 1, "not the workstream's click too");
  assert.deepEqual([...at(p), p.run('S.task')], ['streams', 2, 'session:demo.2.author', 'demo.2']);
});

test('a click that opens nothing: the end of a text selection, a link in a row, and the second click of a double click', () => {
  const p = loadPage();
  apply(p, BOARD);
  const row = taskRowOf(p, 'demo.2');
  p.selection.isCollapsed = false;
  row.fire('click', { stopPropagation: () => {}, detail: 1, target: { closest: () => null } });
  clickPane(p, 'stream:demo');
  assert.equal(p.run('S.level'), 0, 'selecting text');
  p.selection.isCollapsed = true;
  row.fire('click', { stopPropagation: () => {}, detail: 1, target: { closest: (q: string) => (q.includes('a') ? row : null) } });
  assert.equal(p.run('S.level'), 0, 'a link');
  clickPane(p, 'stream:demo');
  clickPane(p, 'task:demo.1', { detail: 2 });
  p.byId('panes').fire('dblclick', { target: { closest: () => p.panes()[0] } });
  assert.equal(p.run('S.level'), 1, 'one level for a double click');
});

test('in repositories a click on a repository goes to its tasks, and on a task to its sessions, there', () => {
  const p = loadPage();
  const board = { ...NEW_BOARD, tasks: [{ ...taskView('demo.1'), repo: '/w/app', repoKey: 'app' }],
    repos: NEW_BOARD.repos.map((r) => (r.key === 'app' ? { ...r, quiet: false, tasks: [{ id: 'demo.1', initiative: 'demo', title: 't', name: 'n', branch: 'b', state: 'live', next: '', template: 'pair' }] } : r)) };
  apply(p, board);
  p.run("runCommand(':repos'); render();");
  clickPane(p, 'repo:app');
  assert.deepEqual(at(p), ['repos', 1, 'task:demo.1']);
  p.run("key('Escape');");
  taskRowOf(p, 'demo.1').fire('click', { stopPropagation: () => {}, detail: 1, target: { closest: () => null } });
  assert.deepEqual(at(p), ['repos', 2, 'session:demo.1.author']);
  // Attention keeps its click: it moves the focus.
  p.run("runCommand(':attention'); render();");
  clickPane(p, 'att:close-left:demo.0.author:L4');
  assert.deepEqual(at(p), ['attention', 2, 'att:close-left:demo.0.author:L4']);
});

test('a on a finished or no-go task in workstreams opens its latest report, to read before you acknowledge it', () => {
  for (const state of ['finished', 'no-go']) {
    const p = withReport({}, [reportView(1, { superseded: true }), reportView(2)]);
    p.run(`runCommand(':ws'); key('Enter'); B.tasks[0].state = '${state}'; key('a');`);
    assert.equal(p.run('S.cmd'), null);
    assert.deepEqual([p.run('DLG && DLG.kind'), p.run('DLG && DLG.rep.id')], ['report', 2]);
  }
  // A converged pair task has no report: its ack is on the command line, as before.
  const p = withBoard();
  p.run("B.tasks[0].state = 'converged'; runCommand(':ws'); key('Enter'); key('a');");
  assert.equal(p.run('S.cmd'), 'ack demo.1');
});

test("from the writer's pane in agents, j and k pick a docs task it started that is open, and Enter opens it; the writer row's message says 1 returns to the sessions", () => {
  const p = withBoard();
  const writer = { ...WRITER, started: [...WRITER.started, { ...WRITER.started[1]!, id: 'W3', task: 'demo.1' }] };
  p.run(`B.agents = ${JSON.stringify(STANDING)}; B.writers = [${JSON.stringify(writer)}]; runCommand(':agents'); render();`);
  agentTrs(p).find((e) => e.text.startsWith('writer-acme '))!.fire('click', ev());
  assert.equal(p.run('S.msg'), "the writer's pane for acme: Enter opens the docs task picked, and 1 returns to the sessions");
  const pane = () => p.panes()[Number(p.run('S.focus'))]!;
  const picked = () => pane().all().filter((e) => e.className === 'start pick').map((e) => e.text);
  assert.deepEqual(picked().map((x) => x.split(' ')[0]), ['demo.2'], 'the closed one is not offered');
  p.run("key('j');");
  assert.deepEqual(picked().map((x) => x.split(' ')[0]), ['demo.1']);
  p.run("key('k'); key('j'); key('Enter');");
  assert.deepEqual([p.run('S.mode'), p.run('S.level'), p.run('S.task')], ['streams', 2, 'demo.1']);
  // 1 does go back to the sessions.
  p.run("runCommand(':agents'); render();");
  agentTrs(p).find((e) => e.text.startsWith('writer-acme '))!.fire('click', ev());
  p.run("key('1');");
  assert.equal(focused(p), 'agents:sessions');
});

test('the answer dialog says to type at once, since its box has the focus, and how to come back to it', () => {
  const p = withQuestions();
  p.run("S.focus = 2; key('a');");
  assert.equal(El.focused, areas(p)[0]);
  assert.match(dialog(p).text, /Type your answer in the box\. After Esc, i or c returns to it\./);
  assert.doesNotMatch(dialog(p).text, /i or c edits your answer/);
});

test("a question from the writer, or another session with no pane here, names it and says the answer is typed into its session; one from outside says to reply there too", async () => {
  const asks = (o: Record<string, unknown>) => ({ ...item('decision', 'decision:Q9', 'writer-acme', 'answer Q9 '), question: { ...prItem(9, 'plain').question, asker: 'writer-acme.writer', agent: 'claude-writer', outside: false, ...o } });
  const open = (o: Record<string, unknown>) => { const p = loadPage(); p.run(`B = ${JSON.stringify({ ...BOARD, attention: [asks(o)] })}; runCommand(':attention'); S.focus = 0; render(); key('a');`); return p; };
  const p = open({});
  assert.match(dialog(p).text, /Q9 · answer claude-writer on/);
  assert.match(dialog(p).text, /Send answer types your answer into claude-writer's session\./);
  assert.doesNotMatch(dialog(p).text, /outside Callboard/);
  type(areas(p)[0]!, 'Per request.');
  button(p, 'Send answer')!.fire('click');
  await settle(); await settle();
  assert.match(String(p.run('S.msg')), /^Q9 answered: Callboard types it into claude-writer's session\./);
  assert.deepEqual(p.panes().map((e) => e.dataset['key']), ['att:decision:Q9'], 'no conversation is promised');
  const q = open({ asker: null, agent: 'my-codex', outside: true });
  assert.match(dialog(q).text, /my-codex runs outside Callboard, so also reply in its terminal/);
  assert.doesNotMatch(dialog(q).text, /types your answer into/);
});

test("an attention item's actions show one to a line in the console, each command whole, with then and or beside them", () => {
  const p = loadPage();
  const action = "inspect: tmux attach -t '=x'; then callboard launch abandon L4; or callboard retry demo.1.author";
  const steps = [{ how: '', text: "inspect: tmux attach -t '=x'" }, { how: 'then', text: 'callboard launch abandon L4' }, { how: 'or', text: 'callboard retry demo.1.author' }];
  const odd = { ...item('launch-unconfirmed', 'launch-unconfirmed:L4', 'demo.1', null), action, steps, act: { command: null, run: action } };
  const ack = { ...item('round-changed', 'round-changed:demo.2', 'demo.2', 'ack demo.2'), action: 'callboard ack demo.2; or leave it', steps: [{ how: '', text: 'callboard ack demo.2' }, { how: 'or', text: 'leave it' }] };
  apply(p, { ...BOARD, attention: [odd, ack] });
  p.run("runCommand(':attention'); render();");
  const rows = (i: number) => p.panes()[i]!.all().filter((e) => has(e, 'row')).map((e) => e.children.map((k) => k.text)).filter(([k]) => ['run', 'cli', 'then', 'or', 'act'].includes(k!));
  assert.deepEqual(rows(0), [['run', "inspect: tmux attach -t '=x'"], ['then', 'callboard launch abandon L4'], ['or', 'callboard retry demo.1.author']], 'once, not under run and cli both');
  assert.deepEqual(rows(1), [['act', 'a → :ack demo.2'], ['cli', 'callboard ack demo.2'], ['or', 'leave it']]);
  // a on one the console cannot run shows the steps the same way.
  p.run("S.focus = 0; key('a');");
  assert.equal(p.run('S.msg'), 'run in a terminal:');
  assert.equal(p.run('S.out'), "inspect: tmux attach -t '=x'\nthen callboard launch abandon L4\nor callboard retry demo.1.author");
});

test('a question stands in a box of its own, in its pane and its dialog, with its context below it; the one-line summary is the question', () => {
  const plain = prItem(8, 'plain');
  const body = prItem(7, 'pr-body');
  const context = 'Two callers retry today.\n\n- one\n- two';
  const asks = { from: 'Q8 from fake-author, blocking task demo.1', question: 'Per request or per operation?', rest: [context] };
  const board = { ...QBOARD, attention: [{ ...plain, asks, question: { ...plain.question, context } }, { ...body, question: { ...body.question, context: 'It took two rounds.' } }] };
  const p = loadPage();
  p.run(`B = ${JSON.stringify(board)}; runCommand(':attention'); S.focus = 0; render();`);
  const kids = (el: El) => el.all().filter((x) => x.className === 'question').map((x) => x.text);
  const pane = p.panes().find((x) => x.dataset['key'] === 'att:decision:Q8')!;
  assert.deepEqual(kids(pane), ['Per request or per operation?']);
  assert.match(pane.text, /blocking task demo\.1Per request or per operation\?Two callers retry today\./);
  assert.ok(pane.all().some((x) => x.tagName === 'LI' && x.text === 'one'), 'the context is rendered');
  focusOn(p, 'decision:Q8');
  p.run("key('a');");
  assert.deepEqual(kids(dialog(p)), ['Per request or per operation?']);
  assert.match(dialog(p).text, /Per request or per operation\?Two callers retry today\./);
  p.run('closeDialog(); render();');
  const pr = p.panes().find((x) => x.dataset['key'] === 'att:decision:Q7')!;
  assert.equal(pr.querySelector('.summary')!.text, 'PR body ready for b-demo.1: the answer dialog');
  assert.match(pr.text, /It took two rounds\./);
});

test('the message box keeps what you typed in it through a redraw, whatever another tab typed, and when storage takes no more', () => {
  const storage = memoryStore();
  const open = (o: LoadOpts): Page => { const p = loadPage(o); apply(p, BOARD); p.run("runCommand(':e demo.1'); render();"); return p; };
  const box = (p: Page) => p.byId('panes').all().find((e) => e.dataset['say'] === 'demo.1.author')!;
  const say = (p: Page, text: string): void => { box(p).fire('input', { target: { value: text } }); };
  const [one, two] = [open({ storage }), open({ storage })];
  say(one, 'first');
  say(two, 'second');
  apply(one, BOARD);
  assert.equal(box(one).value, 'first');
  // Emptied here, it stays empty here, and the other tab's draft is still kept.
  say(one, '');
  apply(one, BOARD);
  assert.equal(box(one).value, '');
  assert.equal(box(open({ storage })).value, 'second');
  // A longer text that storage refuses, after a shorter one it took.
  const own = memoryStore();
  const full = { ...own, setItem: (k: string, v: string) => { if (v.length > 12) throw new Error('QuotaExceededError'); own.setItem(k, v); } };
  const p = open({ storage: full });
  say(p, 'short');
  say(p, 'short, and much longer');
  apply(p, BOARD);
  assert.equal(box(p).value, 'short, and much longer');
  // Sent, or emptied, nothing of it comes back after a reload.
  say(p, '');
  assert.equal(box(open({ storage: full })).value, '');
});

test('a dialog that stays open after its action failed is opened again by a reload, before any other board came', async () => {
  const fetch = () => Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'the console is stopping' }) });
  for (const [cmd, label, kind] of [['title demo.1', 'Title of demo.1', 'title'], ['name demo.1', 'Name of demo.1', 'name'], ['initiative demo', 'Name of demo', 'initiative'], ['drop I3', 'Why I3 is dropped', 'idea'], ['edit I3', 'Title', 'idea-edit']] as const) {
    const tab = tabOf();
    const board = { ...BOARD, ideas: IDEAS, tasks: BOARD.tasks.map((t) => ({ ...t, ownTitle: t.id, ownName: '' })) };
    const p = loadPage({ ...tab, fetch, realActions: true });
    apply(p, board);
    p.run(`runCommand(':${cmd}'); render();`);
    type(input(p, label), 'half a thought');
    button(p, kind === 'idea' ? 'Drop' : 'Save')!.fire('click');
    const kept = () => JSON.parse(tab.tab.data.get('callboard.place')!).dialog;
    assert.equal(kept(), null, `${kind}: not while it is on its way`);
    await settle(); await settle();
    for (const f of p.timers.splice(0)) f();
    assert.match(dialog(p).text, /the console is stopping/);
    const q = loadPage(tab);
    apply(q, board);
    assert.equal(q.run('DLG && DLG.kind'), kind);
    assert.equal(input(q, label).value, 'half a thought');
  }
});

test('n in a repository search a reload brought back waits for its results, and says so when they could not be read', async () => {
  const tab = tabOf();
  const hits = [{ path: '/w/app', name: 'app', initiatives: [], defaultBranch: 'main', bridge: 3, remote: null, there: true, prs: NO_PRS('none') }];
  const p = withRepos({ ...tab, hits });
  p.run("S.search = null; render(); key('/');");
  await settle(); await settle();
  p.run("S.searching = false; render(); key(' ');");
  assert.equal(p.run('S.search.marked.length'), 1);
  let answer: (v: unknown) => void = () => {};
  const again = (): Page => {
    const q = loadPage({ ...tab, fetch: (url) => (url.startsWith('/api/repos') ? new Promise((r) => { answer = (v) => r({ json: () => Promise.resolve(v) }); }) : Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'no' }) })) });
    apply(q, NEW_BOARD);
    return q;
  };
  const q = again();
  q.run("key('n');");
  assert.match(String(q.run('S.msg')), /still being read/);
  answer({ ok: true, roots: ['/w'], results: hits });
  await settle(); await settle();
  q.run("key('n');");
  assert.equal(q.run('DLG && DLG.kind'), 'new');
  q.run('closeDialog(); render();');
  const r = again();
  answer({ ok: false, error: 'the disk is gone' });
  await settle(); await settle();
  r.run("key('n');");
  assert.match(String(r.run('S.msg')), /could not be read: the disk is gone.*\/ tries again/);
  assert.match(r.byId('panes').text, /could not be read: the disk is gone/);
});

test('a reload opens the digest you had open again, though opening it was your read and took its item off the board', async () => {
  const served = (dg: unknown) => (url: string) => Promise.resolve({ json: () => Promise.resolve(url === '/api/digest?id=4' && dg ? { ok: true, digest: dg } : { ok: false, error: 'no digest D4 for workspace acme' }) });
  const tab = tabOf();
  const p = withDigest(tab);
  p.run("key('a');");
  dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.text === 'partly')!.fire('click');
  // The board as it is once the read is recorded: nothing waits.
  const after = { ...BOARD, attention: [] };
  apply(p, after);
  assert.equal(p.run('DLG.kind'), 'digest', 'it stays open');
  const read = digestView({ read: true });
  const q = loadPage({ ...tab, fetch: served(read) });
  apply(q, after);
  await settle(); await settle();
  assert.equal(q.run('DLG && DLG.kind'), 'digest');
  assert.ok(dialog(q).all().some((e) => e.text === 'partly' && e.className === 'chosen'), 'your choice, not recorded yet');
  assert.equal(button(q, 'Record')!.disabled, false);
  assert.deepEqual(q.sent, [], 'it is read already');
  // Closed with a choice not recorded, the page says how to come back to it, and :digest D4 does.
  button(q, 'Close')!.fire('click');
  assert.match(String(q.run('S.msg')), /D4.*not recorded.*:digest D4 opens it again/);
  q.run("runCommand(':digest D4');");
  await settle(); await settle();
  assert.equal(q.run('DLG && DLG.kind'), 'digest');
  button(q, 'Record')!.fire('click');
  await settle();
  assert.deepEqual(q.sent.at(-1), { cmd: 'digest', args: ['helped', 'D4', 'demo.2=partly'] });
  // One the console does not have.
  const r = loadPage({ fetch: served(null) });
  apply(r, after);
  r.run("runCommand(':digest D4');");
  await settle(); await settle();
  assert.equal(r.run('DLG'), null);
  assert.match(String(r.run('S.msg')), /no digest D4 for workspace acme/);
});

test('a page does not reload itself while text it holds is not what storage has: a message to a session in another view, and a draft storage refused', () => {
  const start = (tab: { storage: Store; tab: Store }): Page => {
    const p = loadPage({ ...tab, version: V1, search: '?token=t' });
    apply(p, QBOARD);
    p.run("runCommand(':e demo.1'); render();");
    return p;
  };
  const say = (p: Page, text: string): void => { p.byId('panes').all().find((e) => e.dataset['say'] === 'demo.1.author')!.fire('input', { target: { value: text } }); };
  const reloads = (p: Page): number => {
    p.run(`runCommand(':attention'); render(); applyHello({ version: ${JSON.stringify(V2)} }); TOUCHED = 0; reloadWhenIdle();`);
    return p.reloads();
  };
  const tab = tabOf();
  const one = start(tab);
  say(one, 'first');
  const two = start({ storage: tab.storage, tab: memoryStore() });
  say(two, 'second');
  assert.equal(reloads(one), 0, 'a reload would put "second" in its place');
  assert.equal(reloads(two), 1, 'its own text is the one kept');
  // The same for text a reload brought back, which this page never wrote itself.
  const three = tabOf();
  say(start(three), 'first');
  const back = start(three);
  say(start({ storage: three.storage, tab: memoryStore() }), 'second');
  assert.equal(reloads(back), 0, 'still holds "first"');
  back.run("runCommand(':e demo.1'); render();");
  say(back, '');
  assert.equal(reloads(back), 1);
  // Emptied here: it holds no text to lose.
  one.run("runCommand(':e demo.1'); render();");
  say(one, '');
  assert.equal(reloads(one), 1);
  // Storage takes no more: any form's draft is this page's alone.
  const own = memoryStore();
  const full = { ...own, setItem: (k: string, v: string) => { if (k.startsWith('callboard.answer')) throw new Error('QuotaExceededError'); own.setItem(k, v); } };
  const p = start({ storage: full, tab: memoryStore() });
  p.run("runCommand(':attention'); S.focus = 1; key('a');");
  type(areas(p)[1]!, 'a comment');
  p.run('closeDialog(); render();');
  assert.equal(reloads(p), 0);
});

/** An answer the test gives an action when it likes. */
function heldAction(p: Page): (r: unknown) => Promise<void> {
  p.run('var answer = null; runAction = (cmd, args) => { capture(cmd, args); return new Promise((r) => { answer = r; }); };');
  return async (r) => { p.run(`answer(${JSON.stringify(r)});`); await settle(); await settle(); };
}

test("a digest's answers are fixed while they are recorded; refused, they can be changed, and closed meanwhile, only what was not recorded is kept", async () => {
  const tab = tabOf();
  const read = (p: Page, v: string) => dialog(p).all().find((e) => e.tagName === 'BUTTON' && e.attrs['data-task'] === 'demo.2' && e.text === v)!;
  const p = withDigest(tab);
  p.run("key('a');");
  const reply = heldAction(p);
  read(p, 'yes').fire('click');
  button(p, 'Record')!.fire('click');
  assert.equal(read(p, 'partly').disabled, true);
  read(p, 'partly').fire('click');
  assert.equal(read(p, 'yes').className, 'chosen', 'what was sent still shows');
  await reply({ ok: false, error: 'the lock is held' });
  assert.equal(read(p, 'partly').disabled, false);
  read(p, 'partly').fire('click');
  button(p, 'Record')!.fire('click');
  assert.deepEqual(p.sent.at(-1), { cmd: 'digest', args: ['helped', 'D4', 'demo.2=partly'] });
  // Closed while it goes: nothing says it was not recorded, and once it is, nothing is kept.
  p.run('closeDialog();');
  assert.doesNotMatch(String(p.run('S.msg')), /not recorded/);
  assert.ok([...tab.storage.data.keys()].includes('callboard.digest.D4'), 'kept until it is known');
  await reply({ ok: true, output: 'done' });
  assert.equal([...tab.storage.data.keys()].includes('callboard.digest.D4'), false);
});

test('a dialog whose save is on its way takes no more typing, which would go with its draft; a refusal gives the boxes back', async () => {
  const board = { ...BOARD, ideas: IDEAS, attention: [messageItem], tasks: BOARD.tasks.map((t) => ({ ...t, brief: 'the brief', state: 'queued', ownTitle: t.id, ownName: '' })) };
  for (const [cmd, label, send] of [['title demo.1', 'Title of demo.1', 'Save'], ['name demo.1', 'Name of demo.1', 'Save'], ['initiative demo', 'Goal of demo', 'Save'], ['drop I3', 'Why I3 is dropped', 'Drop'],
    ['split I3', 'Stages', 'Split'], ['edit I3', 'Source', 'Save'], ['brief demo.1', 'Brief', 'Save'], ['', "X3's text", 'Deliver'], ['', 'Why you decline it', 'Decline']] as const) {
    const p = loadPage();
    apply(p, board);
    p.run(cmd ? `runCommand(':${cmd}'); render();` : "runCommand(':attention'); S.focus = 0; render(); key('a');");
    const reply = heldAction(p);
    type(input(p, label), 'half a thought');
    button(p, send)!.fire('click');
    assert.equal(input(p, label).readOnly, true, `${label}: on its way`);
    await reply({ ok: false, error: 'no' });
    assert.equal(input(p, label).readOnly, false, `${label}: refused`);
  }
});

test('an idea answered after you closed its dialog keeps no draft of the answer', async () => {
  const tab = tabOf();
  const p = loadPage(tab);
  apply(p, { ...BOARD, ideas: IDEAS });
  p.run("runCommand(':ideas'); S.ideas.pick = 'I3'; render(); key('a');");
  const reply = heldAction(p);
  type(areas(p)[0]!, 'the second one');
  button(p, 'Answer')!.fire('click');
  assert.equal(areas(p)[0]!.readOnly, true);
  p.run('closeDialog();');
  await reply({ ok: true, output: 'done' });
  assert.equal([...tab.storage.data.keys()].includes('callboard.answer.I3'), false);
});

test("a PR body written for an earlier commit, whose approval did not go, says so apart from the question in its pane and dialog; its steps give the whole command, and a clean check has no row", () => {
  const command = "callboard answer Q7 --approve --body '/home/yao'\\''s/v2.md' --anyway";
  const written = `Its text was written for commit aaaaaaaaaa. To approve that text now: ${command}`;
  const body = prItem(7, 'pr-body');
  const steps = actionSteps(`approve your edited text: ${command}; or read the body in callboard console and press a`);
  const board = { ...QBOARD, attention: [{ ...body, steps, question: { ...body.question, context: 'It took two rounds.', written } }], advice: { consults: {}, checks: { Q7: { id: 1, status: 'clean', reason: null, findings: null, items: [], version: 2, decision: null, asked: '1m ago' } } } };
  const p = loadPage();
  apply(p, board);
  p.run("runCommand(':attention'); render();");
  const pane = p.panes()[0]!;
  assert.deepEqual(pane.all().filter((x) => x.className === 'hold' && x.text === written).length, 1);
  assert.equal(pane.querySelector('.summary')!.text, 'PR body ready for b-demo.1: the answer dialog');
  const rows = pane.all().filter((x) => has(x, 'row')).map((x) => x.children.map((k) => k.text));
  assert.ok(!rows.some(([k]) => k === 'check'), 'a clean check is no news');
  assert.deepEqual(rows.filter(([k]) => k === 'cli' || k === 'or'), [['cli', `approve your edited text: ${command}`], ['or', 'read the body in callboard console and press a']]);
  p.run("S.focus = 0; key('a');");
  assert.deepEqual(dialog(p).all().filter((x) => x.className === 'question').map((x) => x.text), ['PR body ready for b-demo.1: the answer dialog']);
  assert.ok(dialog(p).all().some((x) => x.className === 'hold' && x.text === written));
});

test("what one tab sends takes away its own draft alone: another tab's, written before the send or while it goes, stays", async () => {
  const board = { ...BOARD, attention: [{ ...item('digest', 'digest:D4', '-', null), digest: digestView() }], tasks: BOARD.tasks.map((t) => ({ ...t, brief: 'the brief', state: 'queued', ownTitle: t.id })) };
  const pick = (p: Page, v: string): void => dialog(p).all().find((e) => e.attrs['data-task'] === 'demo.2' && e.text === v)!.fire('click');
  // A dialog of each kind of draft: a digest's choices, a one-line box, and an editor.
  for (const [cmd, write, send, own, theirs, key, kept] of [
    ['digest D4', pick, 'Record', 'yes', 'partly', 'callboard.digest.D4', { 'demo.2': 'partly' }],
    ['title demo.1', (p: Page, v: string) => type(input(p, 'Title of demo.1'), v), 'Save', 'mine', 'theirs', 'callboard.title.demo.1', { title: 'theirs' }],
    ['brief demo.1', (p: Page, v: string) => type(input(p, 'Brief'), v), 'Save', 'mine', 'theirs', 'callboard.brief.demo.1', 'theirs'],
  ] as const) {
    for (const before of [true, false]) {
      const storage = memoryStore();
      const [a, b] = [loadPage({ storage }), loadPage({ storage })];
      for (const p of [a, b]) { apply(p, board); p.run(`runCommand(':${cmd}'); render();`); }
      const reply = heldAction(a);
      write(a, own);
      if (before) write(b, theirs);
      button(a, send)!.fire('click');
      if (!before) write(b, theirs);
      await reply({ ok: true, output: 'done' });
      assert.deepEqual(JSON.parse(storage.data.get(key) ?? 'null'), kept, `${cmd}, written ${before ? 'before' : 'after'} the send`);
    }
  }
});

test('what you typed in New task in one tab stays when another tab, where you typed nothing, looks a branch up, adds its task, or closes its form (I513)', async () => {
  for (const act of ['DLG.submit()', 'DLG.checkBranch()', 'closeDialog()']) {
    const storage = memoryStore();
    const [a, b] = [withRepos({ storage }), withRepos({ storage })];
    for (const p of [a, b]) {
      p.run("render(); S.focus = 0; key('n');");
      await settle();
      await settle();
    }
    a.run("DLG.fields.title.value = 'Old'; DLG.fields.title.fire('input'); DLG.fields.brief.set('the brief');");
    await settle();
    b.run("closeDialog(); render(); S.focus = 0; key('n');");
    await settle();
    await settle();
    b.run("DLG.fields.title.value = 'New'; DLG.fields.title.fire('input'); closeDialog();");
    await a.run(act);
    await settle();
    const [form] = [...storage.data].filter(([k]) => k.startsWith('callboard.new.') && k.endsWith('.form')).map(([, v]) => JSON.parse(v) as { title: string });
    assert.equal(form?.title, 'New', act);
  }
});

test('a question to the advisor typed in a dialog opened again while the first one goes is kept; the box takes no typing meanwhile, and a refusal gives it back', async () => {
  const storage = memoryStore();
  const p = loadPage({ storage });
  apply(p, { ...BOARD, ideas: IDEAS, advice: NO_ADVICE });
  p.run("runCommand(':advisor I3'); render();");
  const box = (): El => areas(p)[0]!;
  const reply = heldAction(p);
  type(box(), 'first');
  button(p, 'Ask')!.fire('click');
  assert.equal(box().readOnly, true);
  await reply({ ok: false, error: 'no' });
  assert.deepEqual([box().readOnly, box().value], [false, 'first']);
  button(p, 'Ask')!.fire('click');
  p.run("closeDialog(); runCommand(':advisor I3'); render();");
  type(box(), 'second');
  await reply({ ok: true, output: 'C1 asked' });
  assert.equal(box().value, 'second');
  assert.equal(JSON.parse(storage.data.get('callboard.ask.idea:I3') ?? 'null'), 'second');
});

test('a new task written while an earlier one is added keeps its form and its draft; the earlier plan comes up once that dialog closes, also after a reload', async () => {
  const tab = tabOf();
  const p = withRepos({ ...tab });
  p.run("render(); S.focus = 0; key('n');");
  await settle();
  const fill = (title: string): void => { p.run(`DLG.fields.title.value = '${title}'; DLG.fields.title.fire('input'); DLG.fields.brief.set('${title} brief');`); };
  fill('One');
  // The plan waits; task add answers at once.
  p.run("var planned = null; const run0 = runAction; runAction = (cmd, args) => cmd === 'plan' ? new Promise((r) => { planned = () => run0(cmd, args).then(r); }) : run0(cmd, args);");
  p.run('var going = DLG.submit();');
  assert.equal(p.run('DLG.fields.title.readOnly && DLG.fields.brief.area.readOnly && DLG.fields.tpl.disabled'), true, 'on its way');
  await settle(); await settle(); await settle();
  p.run("closeDialog(); render(); S.focus = 0; key('n');");
  await settle();
  fill('Two');
  p.run('planned();');
  await settle(); await settle(); await settle();
  assert.deepEqual([p.run('DLG.kind'), p.run('DLG.fields.title.value')], ['new', 'Two'], 'your form stays');
  const stored = () => [...tab.storage.data].filter(([k]) => k.startsWith('callboard.new.')).map(([, v]) => v).join();
  assert.match(stored(), /"title":"Two"/);
  assert.match(stored(), /Two brief/);
  assert.match(String(p.run('S.msg')), /demo\.3 .*plan shows once you close this dialog/);
  // A reload keeps both.
  const board = { ...NEW_BOARD, tasks: [...NEW_BOARD.tasks, { ...taskView('demo.3'), sessions: [], state: 'planned' }] };
  const q = withRepos({ ...tab, reload: true, board });
  await settle();
  for (const x of [p, q]) {
    assert.deepEqual([x.run('DLG.kind'), x.run('DLG.fields.title.value')], ['new', 'Two']);
    button(x, 'Cancel')!.fire('click');
    assert.deepEqual([x.run('DLG && DLG.kind'), JSON.parse(String(x.run('JSON.stringify(DLG && DLG.ids)')))], ['plan', ['demo.3']]);
    assert.match(dialog(x).text, /Launch plan for demo\.3/);
  }
});

test('a new-task form whose add is refused takes typing again', async () => {
  const p = withRepos({});
  p.run("render(); S.focus = 0; key('n');");
  await settle();
  p.run("DLG.fields.title.value = 'T'; DLG.fields.brief.set('b');");
  const reply = heldAction(p);
  p.run('var going = DLG.submit();');
  await settle(); await settle();
  assert.equal(p.run('DLG.fields.title.readOnly && DLG.fields.brief.area.readOnly && DLG.fields.tpl.disabled'), true);
  await reply({ ok: false, error: 'the branch is taken' });
  assert.equal(p.run('DLG.fields.title.readOnly || DLG.fields.brief.area.readOnly || DLG.fields.tpl.disabled'), false);
  assert.equal(p.run('DLG.fields.title.value'), 'T');
});

test('the message box takes no typing while a message goes, through redraws too, nor sends it twice; it is empty once sent, and a refusal gives the text back', async () => {
  let answer: (v: unknown) => void = () => {};
  let posts = 0;
  const p = loadPage({ fetch: (url) => { if (!url.startsWith('/api/type')) return Promise.reject(new Error('no')); posts++; return new Promise((r) => { answer = (v) => r({ json: () => Promise.resolve(v) }); }); } });
  apply(p, BOARD);
  p.run("runCommand(':e demo.1'); render();");
  const box = () => p.byId('panes').all().find((e) => e.dataset['say'] === 'demo.1.author')!;
  const send = () => box().parent!.fire('submit', { preventDefault() {} });
  box().value = 'first';
  box().fire('input', { target: { value: 'first' } });
  send();
  assert.equal(box().readOnly, true);
  apply(p, BOARD);
  assert.deepEqual([box().readOnly, box().value], [true, 'first'], 'drawn again meanwhile');
  send();
  assert.equal(posts, 1);
  answer({ ok: false, error: 'the screen cannot be shown' });
  await settle(); await settle(); await settle();
  assert.deepEqual([box().readOnly, box().value], [false, 'first']);
  send();
  apply(p, BOARD);
  answer({ ok: true, detail: 'sent' });
  await settle(); await settle(); await settle();
  assert.deepEqual([box().readOnly, box().value], [false, '']);
  apply(p, BOARD);
  assert.equal(box().value, '');
  box().fire('input', { target: { value: 'a follow-up' } });
  apply(p, BOARD);
  assert.equal(box().value, 'a follow-up');
});

test("a draft storage refuses is the page's own: it opens again with it, and sending it takes away what this form had stored, never another tab's", async () => {
  const board = { ...BOARD, attention: [{ ...item('digest', 'digest:D4', '-', null), digest: digestView() }], tasks: BOARD.tasks.map((t) => ({ ...t, brief: 'the brief', state: 'queued', ownTitle: t.id })) };
  const long = 'a text longer than storage takes';
  for (const [cmd, label, key, shown] of [['brief demo.1', 'Brief', 'callboard.brief.demo.1', (v: string) => v], ['title demo.1', 'Title of demo.1', 'callboard.title.demo.1', (v: string) => ({ title: v })]] as const) {
    const store = memoryStore();
    const full = { ...store, setItem: (k: string, v: string) => { if (v.includes(long)) throw new Error('QuotaExceededError'); store.setItem(k, v); } };
    const open = (storage: Store): Page => { const p = loadPage({ storage }); apply(p, board); p.run(`runCommand(':${cmd}'); render();`); return p; };
    const again = (p: Page): void => { p.run(`closeDialog(); runCommand(':${cmd}'); render();`); };
    const stored = () => JSON.parse(store.data.get(key) ?? 'null');
    // Another tab wrote between the short draft and the refused one.
    const [a, b] = [open(full), open(store)];
    type(input(a, label), 'short');
    type(input(b, label), 'theirs');
    type(input(a, label), long);
    const reply = heldAction(a);
    button(a, 'Save')!.fire('click');
    await reply({ ok: true, output: 'done' });
    assert.deepEqual(stored(), shown('theirs'), `${cmd}: the other tab's stays`);
    // One tab: the longer text is what opens again, and the shorter one goes with it once it is sent.
    store.data.clear();
    const p = open(full);
    type(input(p, label), 'short');
    type(input(p, label), long);
    again(p);
    assert.equal(input(p, label).value, long, `${cmd}: opened again`);
    assert.deepEqual(stored(), shown('short'));
    const send = heldAction(p);
    button(p, 'Save')!.fire('click');
    await send({ ok: true, output: 'done' });
    assert.equal(stored(), null, `${cmd}: nothing older is left`);
    p.run(`runCommand(':${cmd}'); render();`);
    assert.notEqual(input(p, label).value, long, `${cmd}: nor in the page`);
    // Refused, then short enough again: storage has it, and the page no longer waits to reload over it.
    type(input(p, label), long);
    assert.equal(p.run('Drafts.allStored()'), false);
    type(input(p, label), 'short');
    assert.deepEqual([p.run('Drafts.allStored()'), stored()], [true, shown('short')]);
  }
});

test('while two forms of one page hold drafts of the same thing, the first one sent leaves the second, though storage refused it', async () => {
  const store = memoryStore();
  const p = loadPage({ storage: { ...store, setItem: (k: string, v: string) => { if (v.includes('second')) throw new Error('QuotaExceededError'); store.setItem(k, v); } } });
  apply(p, { ...BOARD, ideas: IDEAS, advice: NO_ADVICE });
  p.run("runCommand(':advisor I3'); render();");
  type(areas(p)[0]!, 'first');
  const reply = heldAction(p);
  button(p, 'Ask')!.fire('click');
  p.run("closeDialog(); runCommand(':advisor I3'); render();");
  type(areas(p)[0]!, 'second');
  await reply({ ok: true, output: 'C1 asked' });
  assert.equal(store.data.has('callboard.ask.idea:I3'), false, 'the first went');
  p.run("closeDialog(); runCommand(':advisor I3'); render();");
  assert.equal(areas(p)[0]!.value, 'second');
});

// ---------------------------------------------------------------- a stack's overview

const DRAWN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>steal()</script><rect width="10" height="10"/></svg>';
const stackAnswer = (o: Record<string, unknown> = {}) => ({
  ok: true, stack: {
    id: 'O1', task: 'demo.1', place: 'In the stack, 1 of 2: adds "queue"; later "branch" (not started).', order: ['main', '└─ demo.1  queue   PR #7 open   ← this PR', '   └─ demo.2  branch  not started'],
    version: 2, written: '3m ago by fake-advisor', text: '## What it is for\n\nWork starts early.\n\n## The finished design\n\n```\nqueue (demo.1) -> branch (demo.2)\n```\n', svg: null, work: null, changed: null, ...o,
  },
});
const stacked = (o: { answer?: unknown; changed?: boolean; version?: number | null } = {}): Page => {
  const p = loadPage({ fetch: (url) => Promise.resolve({ json: () => Promise.resolve(url.startsWith('/api/stack') ? (typeof o.answer === 'function' ? o.answer() : o.answer ?? stackAnswer()) : { ok: false }) }) });
  const tasks = [{ ...taskView('demo.1'), stack: { id: 'O1', place: `In the stack, 1 of 2: adds "queue"; later "branch" (not started). Overview${o.changed ? ', changed since you read it' : ''}: s`, version: o.version === undefined ? 2 : o.version, changed: !!o.changed } }, taskView('demo.3')];
  p.run(`B = ${JSON.stringify({ ...QBOARD, tasks })}; runCommand(':attention'); S.focus = 1; render();`);
  return p;
};
const stackEl = (p: Page) => dialog(p).all().find((e) => e.className === 'stack-view')!;

test('the PR text\'s question says its place in the stack, and s opens the overview there and goes back, with the edits kept', async () => {
  const p = stacked();
  p.run("key('a');");
  assert.match(dialog(p).text, /In the stack, 1 of 2: adds "queue"/);
  const [body] = areas(p);
  type(body!, 'my edits');
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.deepEqual(views(p).pressed, ['stack']);
  assert.deepEqual(p.fetched.filter((u) => u.startsWith('/api/stack')), ['/api/stack?task=demo.1']);
  assert.match(stackEl(p).text, /← this PR/);
  assert.match(stackEl(p).text, /Work starts early\./);
  assert.match(stackEl(p).text, /queue \(demo\.1\) -> branch \(demo\.2\)/);
  assert.deepEqual(p.sent.at(-1), { cmd: 'stack', args: ['read', 'demo.1', 'O1', '2'] }, 'opening it is your read of that version');
  keydown(p, 's', dialog(p).children[0]!);
  assert.equal(body!.value, 'my edits');
  assert.equal(stackEl(p).hidden, true);
});

test('a drawing is an image, never part of the page, at its full size too', async () => {
  const p = stacked({ answer: stackAnswer({ svg: DRAWN }) });
  p.run("key('a');");
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  const all = () => stackEl(p).all();
  const check = () => {
    const imgs = all().filter((e) => e.tagName === 'IMG');
    assert.equal(imgs.length, 1);
    assert.match(imgs[0]!.attrs['src']!, /^data:image\/svg\+xml;charset=utf-8,%3Csvg/);
    assert.ok(!all().some((e) => ['SVG', 'IFRAME', 'OBJECT', 'EMBED', 'SCRIPT'].includes(e.tagName)));
  };
  check();
  all().find((e) => e.tagName === 'BUTTON' && e.text === 'full size')!.fire('click');
  check();
});

test('a changed overview opens with what changed since you read it', async () => {
  const changed = { since: 1, whys: ['demo.2 dropped its own queue.'], changes: [{ section: 'What it is for', lines: [{ sign: '-', text: 'Work waits.' }, { sign: '+', text: 'Work starts early.' }] }], svg: null, drawn: false };
  const p = stacked({ changed: true, answer: stackAnswer({ changed }) });
  p.run("key('a');");
  assert.match(dialog(p).text, /Overview, changed since you read it/);
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  const text = stackEl(p).text;
  assert.ok(text.indexOf('demo.2 dropped its own queue.') < text.indexOf('← this PR'), 'the change comes first');
  assert.match(text, /− Work waits\.\+ Work starts early\./);
});

test('before the first version, the view says when one comes, and records no read; one that cannot be read is asked for again', async () => {
  const p = stacked({ version: null, answer: stackAnswer({ version: null, text: null, work: 'It is due; an advisor session takes it next' }) });
  p.run("key('a');");
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.match(stackEl(p).text, /not written yet\. It is due/);
  assert.match(stackEl(p).text, /← this PR/, 'the order shows all the same');
  assert.equal(p.sent.length, 0);
  const bad = stacked({ answer: { ok: false, error: 'no such stack' } });
  bad.run("key('a');");
  keydown(bad, 's', dialog(bad).children[0]!);
  await settle();
  assert.match(stackEl(bad).text, /no such stack/);
  keydown(bad, 's', dialog(bad).children[0]!);
  keydown(bad, 's', dialog(bad).children[0]!);
  await settle();
  assert.equal(bad.fetched.filter((u) => u.startsWith('/api/stack')).length, 2);
});

test(':stack opens the overview on its own with the advisor beside it, asks for an update, and says so for a task in none', async () => {
  const p = stacked();
  p.run("runCommand(':stack demo.1');");
  await settle();
  assert.match(stackEl(p).text, /Work starts early\./);
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'overview:O1');
  button(p, 'Ask for an update')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'stack', args: ['ask', 'demo.1'] });
  button(p, 'Close')!.fire('click');
  p.run("runCommand(':stack demo.3');");
  assert.equal(dialog(p).hidden, true);
});

test("s on a task, or on an item of one, opens its stack's overview, and says so where there is none", async () => {
  const p = stacked();
  p.run("key('s');");
  await settle();
  assert.match(stackEl(p).text, /Work starts early\./);
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'overview:O1');
  const none = withQuestions();
  none.run("key('s');");
  assert.equal(dialog(none).hidden, true);
  assert.match(none.run('S.msg') as string, /^demo\.\d+ is in no stack: /);
});

test("the briefing pane says the task's place in its stack, with a briefing or without one, and s opens the overview", async () => {
  const p = stacked();
  p.run("runCommand(':briefing demo.1');");
  assert.match(dialog(p).text, /In the stack, 1 of 2: adds "queue"; later "branch" \(not started\)\. Overview: s/);
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.match(stackEl(p).text, /Work starts early\./);
  p.run("closeDialog(); runCommand(':briefing demo.3');");
  assert.doesNotMatch(dialog(p).text, /In the stack/);
});

/** The board as it is after a pass: demo.1's stack note changed in these fields. */
const passed = (p: Page, o: Record<string, unknown>) => p.run(`Object.assign(B.tasks[0].stack, ${JSON.stringify(o)}); DLG.refreshAdvice();`);

test('shown again after a merge, the overview has the order as it stands, and still what changed since you read it', async () => {
  const changed = { since: 1, whys: ['demo.2 dropped its own queue.'], changes: [], svg: null, drawn: false };
  let served = stackAnswer({ changed });
  const p = stacked({ changed: true, answer: () => served });
  p.run("key('a');");
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  keydown(p, 's', dialog(p).children[0]!);
  // Read by now, so the console no longer says what changed.
  served = stackAnswer({ order: ['main', '└─ demo.1  queue   merged, PR #7   ← this PR'], changed: null });
  passed(p, { state: 'merged' });
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.match(stackEl(p).text, /merged, PR #7/);
  assert.doesNotMatch(stackEl(p).text, /PR #7 open/);
  assert.match(stackEl(p).text, /demo\.2 dropped its own queue\./);
  assert.equal(p.sent.filter((x) => x.cmd === 'stack').length, 1, 'one read of one version');
});

test('another overview that took the place of the one shown is read, and asked about, though its version is the same', async () => {
  let served = stackAnswer();
  const p = stacked({ answer: () => served });
  p.run("runCommand(':stack demo.1');");
  await settle();
  type(areas(p)[0]!, 'why two?');
  served = stackAnswer({ id: 'O2', text: '## What it is for\n\nBoth stacks are one.\n' });
  passed(p, { id: 'O2' });
  await settle();
  assert.match(stackEl(p).text, /Both stacks are one\./);
  assert.doesNotMatch(stackEl(p).text, /Work starts early/);
  assert.deepEqual(p.sent.filter((x) => x.cmd === 'stack').map((x) => x.args), [['read', 'demo.1', 'O1', '2'], ['read', 'demo.1', 'O2', '2']]);
  assert.equal(areas(p)[0]!.attrs['data-ask'], 'overview:O2');
  assert.equal(areas(p)[0]!.value, 'why two?', 'what you were writing is kept');
});

/** A page whose next answer of the overview comes when the test lets it. */
const slowStack = (answer: unknown) => {
  const waiting: (() => void)[] = [];
  const p = stacked({ changed: true, answer: () => new Promise((ok) => { waiting.push(() => ok(answer)); }) });
  return { p, come: async () => { for (const go of waiting.splice(0)) go(); await settle(); }, reads: () => p.sent.filter((x) => x.cmd === 'stack').length };
};
const CHANGED = stackAnswer({ changed: { since: 1, whys: ['demo.2 dropped its own queue.'], changes: [], svg: null, drawn: false } });

test('an overview that comes when its dialog is closed is not read', async () => {
  const { p, come, reads } = slowStack(CHANGED);
  p.run("runCommand(':stack demo.1');");
  await settle();
  p.run('closeDialog(); render();');
  await come();
  assert.equal(reads(), 0);
  p.run("runCommand(':stack demo.1');");
  await settle();
  await come();
  assert.equal(reads(), 1);
});

test('an overview that comes when you are back at the PR text is read once you show it', async () => {
  const { p, come, reads } = slowStack(CHANGED);
  p.run("key('a');");
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  keydown(p, 's', dialog(p).children[0]!);
  await come();
  assert.equal(stackEl(p).hidden, true);
  assert.equal(reads(), 0);
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.match(stackEl(p).text, /demo\.2 dropped its own queue\./);
  assert.equal(reads(), 1);
  assert.equal(p.fetched.filter((u) => u.startsWith('/api/stack')).length, 1);
  keydown(p, 's', dialog(p).children[0]!);
  keydown(p, 's', dialog(p).children[0]!);
  await settle();
  assert.equal(reads(), 1, 'once');
});

test('a task in no stack has no line, no button, and no key for one in its question', () => {
  const p = withQuestions();
  p.run("key('a');");
  assert.doesNotMatch(dialog(p).text, /In the stack/);
  assert.equal(button(p, 'stack'), undefined);
  keydown(p, 's', dialog(p).children[0]!);
  assert.equal(p.fetched.some((u) => u.startsWith('/api/stack')), false);
});

test('the comment is said to leave out points about the stack, where it leaves any out', () => {
  const p = withQuestions();
  const b = { id: 4, round: 1, commit: 'c0ffee1234', status: 'written', line: '', text: '## Where I disagree\n\n- [stack] x\n- y\n', questions: 0, bySection: [], written: '', read: true, advisor: null, nothing: false, offered: true, comment: '## Where I disagree\n\n- y\n', points: [], look: null, askable: false, unread: [], forDocs: null, left: '- y', stand: null };
  p.run(`B.tasks = ${JSON.stringify([{ ...taskView('demo.1'), briefing: b }])}; key('a');`);
  assert.match(dialog(p).text, /The points the author fixed, and those about the stack, are left out/);
});
