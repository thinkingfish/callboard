// An optional check outside `npm test`: real pane rectangles in headless
// Chromium at a laptop's window (1440×900) and a 4K one (3840×2160).
//
//   node test/layout.chromium.ts [path-to-chromium]
//
// It starts a console on a Callboard home of its own, opens the page over the
// DevTools protocol, hands it boards with 1 to 13 attention items, and
// measures each pane's rectangle, with the margin attention spaces it out
// by, in characters of the page's font. It exits
// non-zero when a rule fails: three panes side by side and six as 3×2 on the
// laptop, thirteen in a scrolling grid with no column under 60 characters,
// and one pane on 4K no wider than 120, or filling the width with columns.
//
// It also opens a stack's overview whose drawing is a hostile SVG, fitted and
// at full size: nothing in it may run or ask for anything, though the same
// file opened by itself does both.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = mkdtempSync(join(tmpdir(), 'cb-chromium-'));
process.env['CALLBOARD_HOME'] = join(home, 'home');
const { startConsole } = await import('../src/console.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const consoleHandle = await startConsole({ port: 0 });
const debugPort = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(process.argv[2] ?? 'chromium-browser', [
  '--headless=new', `--remote-debugging-port=${debugPort}`, `--user-data-dir=${join(home, 'chrome')}`, '--no-first-run', '--disable-gpu', 'about:blank',
], { stdio: 'ignore' });

let failures = 0;
try {
  let ws: WebSocket | null = null;
  for (let i = 0; i < 100 && !ws; i++) {
    try {
      const pages = (await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
      const pg = pages.find((x) => x.type === 'page');
      if (pg) ws = new WebSocket(pg.webSocketDebuggerUrl);
    } catch {
      /* not up yet */
    }
    if (!ws) await sleep(200);
  }
  if (!ws) throw new Error('Chromium did not start');
  const sock = ws;
  await new Promise((r) => sock.addEventListener('open', r));
  let id = 0;
  const wait = new Map<number, (j: { result: { result: { value?: unknown } } }) => void>();
  sock.addEventListener('message', (m) => {
    const j = JSON.parse(String(m.data));
    if (j.id && wait.has(j.id)) { wait.get(j.id)!(j); wait.delete(j.id); }
  });
  const send = (method: string, params = {}) => new Promise<{ result: { result: { value?: unknown } } }>((r) => { const n = ++id; wait.set(n, r); sock.send(JSON.stringify({ id: n, method, params })); });
  const ev = async <T>(expr: string): Promise<T> => (await send('Runtime.evaluate', { expression: expr, returnByValue: true })).result.result.value as T;

  const size = async (width: number, height: number) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400); // the page lays out again 150 ms after a resize
  };
  await size(1440, 900);
  await send('Page.navigate', { url: consoleHandle.url });
  for (let i = 0; i < 50 && !(await ev<boolean>('typeof B !== "undefined" && !!B')); i++) await sleep(100);
  // From here the page shows only the boards this check gives it.
  await ev('ES && ES.close(); 1');

  const item = (n: number) => ({ key: `converged:demo.${n}:1`, kind: 'converged', section: 'finished', initiative: 'Demo', task: `demo.${n}`, text: `demo.${n} converged`, action: '', at: null, ago: '', idle: false, act: { command: `ack demo.${n}`, run: null }, question: null });
  const board = (n: number) => ({ at: '', client: null, idleAfter: 30, streams: [], tasks: [], repos: [], attention: Array.from({ length: n }, (_, i) => item(i + 1)), counts: { decisions: 0, attention: n, idle: 0, typed: 0, live: 0 }, health: null });

  interface Shot { label: string; ch: number; heads: string[]; area: { w: number; h: number; scrollH: number }; panes: { x: number; y: number; w: number; h: number }[] }
  const shot = async (n: number, rule = 'auto'): Promise<Shot> => {
    await ev(`P.rule = ${JSON.stringify(rule)}; applyBoard(${JSON.stringify(board(n))}); S.mode = 'attention'; S.focus = 0; S.only = false; render(); 1`);
    await sleep(50);
    return JSON.parse(await ev<string>(`JSON.stringify((() => {
      const root = document.getElementById('panes');
      const r0 = root.getBoundingClientRect();
      const ch = metrics().ch;
      return {
        label: L.label, ch,
        heads: [...root.querySelectorAll('.section-head')].map((h) => h.textContent),
        area: { w: +(r0.width / ch).toFixed(1), h: Math.round(r0.height), scrollH: root.scrollHeight },
        panes: [...root.querySelectorAll('.pane')].map((p) => { const r = p.getBoundingClientRect(); const m = getComputedStyle(p); const w = r.width + parseFloat(m.marginLeft) + parseFloat(m.marginRight); return { x: Math.round(r.left - r0.left), y: Math.round(r.top - r0.top + root.scrollTop), w: +(w / ch).toFixed(1), h: Math.round(r.height) }; }),
      };
    })())`));
  };
  const check = (ok: boolean, what: string, s: Shot) => {
    // Every shot is of the shipped view: its one section under its heading, with the count (set apart by the heading's gap, not a space).
    ok &&= s.heads.length === 1 && s.heads[0] === `Finished work to read(${s.panes.length})`;
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}: ${s.label}; headings ${JSON.stringify(s.heads)}; widths ${s.panes.map((p) => p.w).join(' ')} ch; rows at ${[...new Set(s.panes.map((p) => p.y))].join(' ')} px; area ${s.area.w} ch, ${s.area.h} of ${s.area.scrollH} px tall`);
  };
  const rows = (s: Shot) => new Set(s.panes.map((p) => p.y)).size;

  console.log('laptop, 1440×900');
  let s = await shot(3);
  check(rows(s) === 1 && s.panes.every((p) => p.w >= 60), 'three panes side by side', s);
  s = await shot(6);
  check(rows(s) === 2 && s.panes.filter((p) => p.y === s.panes[0]!.y).length === 3, 'six panes as 3×2', s);
  s = await shot(13);
  check(s.area.scrollH > s.area.h && s.panes.every((p) => p.w >= 60), 'thirteen panes scroll, none under 60 characters', s);
  s = await shot(1);
  check(s.panes[0]!.w <= 121, 'one pane, capped at 120', s);

  console.log('4K, 3840×2160');
  await size(3840, 2160);
  s = await shot(1);
  check(s.panes[0]!.w <= 121, 'one pane, capped at 120', s);
  s = await shot(1, 'columns');
  check(s.panes[0]!.w > 400, 'one pane with :layout columns fills the width', s);
  s = await shot(3);
  check(rows(s) === 1 && s.panes.every((p) => p.w <= 121), 'three panes, each capped at 120', s);
  s = await shot(13);
  check(s.area.scrollH <= s.area.h + 1 && s.panes.every((p) => p.w >= 60), 'thirteen panes fit without scrolling', s);

  console.log("a stack's drawing that would run and fetch");
  const asked: string[] = [];
  let hostile = '';
  const trap = createServer((req, res) => {
    asked.push(req.url!);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'image/svg+xml');
    res.end(req.url === '/alone.svg' ? hostile : '<svg xmlns="http://www.w3.org/2000/svg"/>');
  });
  await new Promise<void>((r) => trap.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(trap.address() as { port: number }).port}`;
  hostile = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 400 200" onload="fetch('${at}/onload')">` +
    `<style>@import url('${at}/import.css'); rect { fill: url('${at}/fill.svg#a'); }</style><script>window.RAN = 1; if (window.top) window.top.RAN = 1; fetch('${at}/script');</script>` +
    `<rect width="400" height="200"/><image href="${at}/image.png" width="9" height="9"/><use xlink:href="${at}/use.svg#a"/>` +
    `<foreignObject width="99" height="99"><img xmlns="http://www.w3.org/1999/xhtml" src="${at}/foreign.png"/></foreignObject></svg>`;
  const answer = { ok: true, stack: { id: 'O1', task: 'demo.1', place: '', order: ['main'], version: 1, written: '', text: '## The finished design', svg: hostile, work: null, changed: null } };
  const withStack = { ...board(1), tasks: [{ id: 'demo.1', initiative: 'demo', title: 'x', sessions: [], thread: [], stack: { id: 'O1', place: 'In the stack. Overview: s', version: 1, changed: false } }] };
  await ev(`applyBoard(${JSON.stringify(withStack)}); getJson = async () => (${JSON.stringify(answer)}); runAction = async () => ({ ok: true }); openStack('demo.1'); 1`);
  await sleep(1000);
  await ev("[...document.querySelectorAll('.stack-view button')].find((b) => b.textContent === 'full size').click(); 1");
  await sleep(500);
  const drawn = await ev<boolean>("(() => { const i = document.querySelector('.stack-view img'); return !!i && i.complete && i.getBoundingClientRect().width > 100; })()");
  const inert = !(await ev<boolean>('!!window.RAN')) && asked.length === 0;
  await send('Page.navigate', { url: `${at}/alone.svg` });
  await sleep(1000);
  const bites = asked.includes('/script') && asked.includes('/onload') && asked.includes('/image.png');
  for (const [ok, what] of [[drawn, 'it is drawn'], [inert, 'nothing in it ran, and it asked for nothing'], [bites, `opened by itself it does both (${asked.length} requests)`]] as const) {
    if (!ok) failures++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  }
  trap.close();
  sock.close();
} finally {
  chrome.kill();
  await consoleHandle.close();
  await sleep(300);
  rmSync(home, { recursive: true, force: true });
}
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
