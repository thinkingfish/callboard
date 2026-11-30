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
  tagName = '';
  attrs: Record<string, string> = {};
  dataset: Record<string, string> = {};
  style: Record<string, string> = {};
  className = '';
  textContent = '';
  hidden = true;
  disabled = false;
  value = '';
  children: El[] = [];
  parent: El | null = null;
  #top = 0;
  height = 200;
  append(...kids: unknown[]): void {
    for (const k of kids) {
      if (!(k instanceof El)) continue;
      // As in a browser, a node has one parent: appending it elsewhere moves it.
      if (k.parent) k.parent.children.splice(k.parent.children.indexOf(k), 1);
      k.parent = this;
      this.children.push(k);
      // A pane body's content is what it was drawn with; a redraw draws a new body.
      if (k.className === 'pane-body') k.height = El.content[this.dataset['key'] ?? ''] ?? 200;
    }
  }
  replaceChildren(...kids: unknown[]): void {
    for (const k of this.children) k.parent = null;
    this.children = [];
    this.append(...kids);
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
  selection: { isCollapsed: boolean; anchorNode: unknown; focusNode: unknown };
  /** document's own listeners, by event type. */
  doc: El;
  panes: () => El[];
  byId: (id: string) => El;
  /** URLs the page fetched. */
  fetched: string[];
}

/** Loads the page script; actions are captured instead of posted, and answered by reply. */
function loadPage(o: { storage?: Store | 'throws'; reply?: { ok: boolean; output?: string; error?: string }; visible?: boolean } = {}): Page {
  El.content = {};
  const html = readFileSync(PAGE_PATH, 'utf8');
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1]!;
  const byId: Record<string, El> = {};
  const fetched: string[] = [];
  const doc = new El();
  const selection: Page['selection'] = { isCollapsed: true, anchorNode: null, focusNode: null };
  const document = {
    getSelection: () => selection,
    getElementById: (id: string) => (byId[id] ??= new El()), createElement: (tag: string) => Object.assign(new El(), { tagName: tag.toUpperCase() }),
    createTextNode: (t: string) => Object.assign(new El(), { tagName: '#text', textContent: String(t) }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener: (t: string, fn: (e: unknown) => void) => doc.addEventListener(t, fn), activeElement: null, visibilityState: o.visible ? 'visible' : 'hidden',
  };
  const ctx = vm.createContext({
    document, Node, URLSearchParams, CSS: { escape: (s: string) => s }, navigator: {}, location: { search: '' },
    setInterval: () => 0, EventSource: class {}, console,
    fetch: (url: string) => { fetched.push(String(url)); return Promise.reject(new Error('no network in tests')); },
  });
  // Browser storage, which the page must manage without: a store, one that throws, or none.
  if (o.storage === 'throws') {
    Object.defineProperty(ctx, 'localStorage', { get: () => { throw new Error('SecurityError: storage is blocked'); } });
  } else if (o.storage) ctx['localStorage'] = o.storage;
  vm.runInContext(script, ctx);
  const sent: Page['sent'] = [];
  // Copied into this realm, so deepEqual compares plain arrays.
  ctx['capture'] = (cmd: string, args: string[]) => {
    sent.push({ cmd: String(cmd), args: Array.from(args, String) });
    return Promise.resolve(o.reply ?? { ok: true, output: 'done' });
  };
  vm.runInContext('runAction = (cmd, args) => capture(cmd, args);', ctx);
  return { run: (code) => vm.runInContext(code, ctx), sent, fetched, selection, doc, panes: () => [...byId['panes']!.children], byId: (id) => (byId[id] ??= new El()) };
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

test("a PR-body question's pane shows its summary, its task, the path as a detail, and the body rendered", () => {
  const p = withQuestions();
  const pane = p.panes()[1]!;
  assert.equal(pane.dataset['key'], 'att:decision:Q7');
  assert.match(pane.text, /\[PR body\] demo\.1/);
  assert.match(pane.text, /PR body ready for b-demo\.1: the answer dialog/);
  assert.match(pane.text, /demo\.1 "demo\.1"/);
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

  // Approve, edited: the body goes with it; the diff shows the edit.
  p.run('convos.length = 0; S.focus = 1;');
  p.run("key('a');");
  const [body2] = areas(p);
  const edited = DOC.replace('The body was a path.', 'The body was only a path.');
  type(body2!, edited);
  keydown(p, 'Escape', body2!); // leaves the text box, not the dialog
  assert.equal(dialog(p).hidden, false);
  keydown(p, 'd', dialog(p).children[0]!);
  const diff = dialog(p).all().find((e) => e.className === 'diff')!;
  assert.equal(diff.hidden, false);
  assert.deepEqual(diff.all().filter((e) => e.className === 'del' || e.className === 'add').map((e) => e.text), ['− The body was a path.', '+ The body was only a path.']);
  assert.ok(dialog(p).text.includes('your edits: 1 line removed, 1 added'));
  button(p, 'Approve')!.fire('click');
  await settle();
  assert.deepEqual(p.sent.at(-1), { cmd: 'answer', args: ['Q7', '--approve', `--body=${edited}`] });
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

test("after you answer, the pane becomes the asker's session until you leave attention or the task moves on", async () => {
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

  // The board without the question: the session keeps the question's place.
  const answered = { ...QBOARD, attention: [QBOARD.attention[0], QBOARD.attention[2]] };
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'review converged at round 2' }, BOARD.tasks[1]] })});`);
  pane = p.panes()[1]!;
  assert.equal(pane.dataset['key'], 'convo:Q7');
  assert.equal(p.panes()[2]!.dataset['key'], 'att:decision:Q8');
  // A typed-into session says how to hand it back here.
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'review converged at round 2', sessions: [{ ...BOARD.tasks[0]!.sessions[0], typed: { at: '2026-11-29T10:00:00Z', event: 'UserPromptSubmit' } }, BOARD.tasks[0]!.sessions[1]] }, BOARD.tasks[1]] })});`);
  assert.ok(p.panes()[1]!.all().some((e) => e.tagName === 'BUTTON' && e.text === 'release'));

  // The task moves to another stage: the pane goes.
  p.run(`applyBoard(${JSON.stringify({ ...answered, tasks: [{ ...BOARD.tasks[0], stage: 'agent review: 3 round(s), 2 by the reviewer' }, BOARD.tasks[1]] })});`);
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
