// The console's pane geometry (src/core/layout.ts) at the sizes the
// developer uses: a 1440×900 laptop, a 4K screen, and a phone, with 1, 2, 3,
// 4, 6, 9, and 13 panes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { type Layout, type PaneSpec, layoutPanes } from '../src/core/layout.ts';

// Window sizes in CSS pixels, as cells of the console's 13px monospace font
// (7.83px a cell, 18.85px a line), less the page's padding and border
// (18px across) and the tab line, status line, command line, and key bar
// (about 140px down).
const cells = (w: number, h: number) => ({ width: Math.floor((w - 18) / 7.83), height: Math.floor((h - 140) / 18.85) });
const LAPTOP = cells(1440, 900);
const UHD = cells(3840, 2160);
const PHONE = cells(390, 844);

const items = (n: number, kind: PaneSpec['kind'] = 'item'): PaneSpec[] => Array.from({ length: n }, () => ({ kind }));

/** Each shown pane's width in cells, from its span of the tracks over the width the panes take. */
function widths(l: Layout, area: number): number[] {
  const w = l.width ?? area;
  return l.cells.filter((c) => c !== null).map((c) => (c!.span * w) / l.cols);
}

/** Every row's spans add up to the tracks, and no two panes overlap. */
function wellFormed(l: Layout): void {
  const byRow = new Map<number, { col: number; span: number }[]>();
  for (const c of l.cells) if (c) byRow.set(c.row, [...(byRow.get(c.row) ?? []), c]);
  assert.equal(byRow.size, l.rows);
  for (const [row, cs] of byRow) {
    cs.sort((a, b) => a.col - b.col);
    let at = 0;
    for (const c of cs) {
      assert.equal(c.col, at, `row ${row} has no gap or overlap`);
      assert.ok(c.span >= 1);
      at += c.span;
    }
    assert.equal(at, l.cols, `row ${row} fills the width`);
  }
}

test('the sizes in cells', () => {
  assert.deepEqual(LAPTOP, { width: 181, height: 40 });
  assert.deepEqual(UHD, { width: 488, height: 107 });
  assert.deepEqual(PHONE, { width: 47, height: 37 });
});

test('a laptop: one pane capped at the maximum width, three side by side, six as 3×2, thirteen scrolling', () => {
  const expect: Record<number, { label: string; rows: number; scroll: string }> = {
    1: { label: 'one pane', rows: 1, scroll: 'none' },
    2: { label: 'columns 2', rows: 1, scroll: 'none' },
    3: { label: 'columns 3', rows: 1, scroll: 'none' },
    4: { label: 'grid 2×2', rows: 2, scroll: 'none' },
    6: { label: 'grid 3×2', rows: 2, scroll: 'none' },
    9: { label: 'grid 3×3, scrolls down', rows: 3, scroll: 'y' },
    13: { label: 'grid 3×5, scrolls down', rows: 5, scroll: 'y' },
  };
  for (const [n, want] of Object.entries(expect)) {
    const l = layoutPanes({ ...LAPTOP, panes: items(Number(n)) });
    wellFormed(l);
    assert.deepEqual({ label: l.label, rows: l.rows, scroll: l.scroll }, want, `${n} panes`);
    for (const w of widths(l, LAPTOP.width)) assert.ok(w >= 60, `${n} panes: no column narrower than 60 (${w})`);
    if (l.scroll === 'y') assert.equal(l.rowHeight, 16, `${n} panes: rows at the minimum height`);
    else assert.ok(LAPTOP.height / l.rows >= 16, `${n} panes: rows share the height`);
  }
  assert.equal(layoutPanes({ ...LAPTOP, panes: items(1) }).width, 120, 'one pane is capped at 120');
  // Thirteen: four full rows of three, and the last pane alone across the width.
  const l13 = layoutPanes({ ...LAPTOP, panes: items(13) });
  assert.deepEqual(l13.cells.at(-1), { col: 0, row: 4, span: l13.cols });
  assert.deepEqual(l13.cells.slice(0, 3), [{ col: 0, row: 0, span: 1 }, { col: 1, row: 0, span: 1 }, { col: 2, row: 0, span: 1 }]);
});

test('a 4K screen: a few panes are capped and centred; many panes share rows without scrolling', () => {
  const one = layoutPanes({ ...UHD, panes: items(1) });
  assert.equal(one.width, 120);
  const three = layoutPanes({ ...UHD, panes: items(3) });
  assert.equal(three.label, 'columns 3');
  assert.equal(three.width, 360, 'three columns of 120, not of 162');
  for (const n of [2, 4, 6]) {
    const l = layoutPanes({ ...UHD, panes: items(n) });
    assert.equal(l.label, `columns ${n}`);
    for (const w of widths(l, UHD.width)) assert.ok(w >= 60 && w <= 120, `${n} panes: ${w}`);
  }
  const nine = layoutPanes({ ...UHD, panes: items(9) });
  assert.equal(nine.label, 'grid 5×2');
  const thirteen = layoutPanes({ ...UHD, panes: items(13) });
  wellFormed(thirteen);
  assert.equal(thirteen.label, 'grid 7×2');
  assert.equal(thirteen.scroll, 'none');
  for (const w of widths(thirteen, UHD.width)) assert.ok(w >= 60);
});

test('a phone: one column as wide as the screen, panes at the minimum height, scrolling', () => {
  for (const n of [1, 2, 3, 4, 6, 9, 13]) {
    const l = layoutPanes({ ...PHONE, panes: items(n) });
    wellFormed(l);
    assert.equal(l.perRow, 1, `${n} panes`);
    assert.equal(l.width, null, 'narrower than the minimum: the full width');
    assert.equal(l.scroll, n * 16 > PHONE.height ? 'y' : 'none', `${n} panes`);
  }
  assert.equal(layoutPanes({ ...PHONE, panes: items(13) }).label, 'rows 13, scrolls down');
});

test("a session pane asks for its terminal's width, capped at the pane area", () => {
  const session = (cols: number): PaneSpec => ({ kind: 'session', minCol: cols + 5 });
  // On 4K both mirrors fit side by side, unwrapped, with the thread beside them.
  const uhd = layoutPanes({ ...UHD, panes: [session(200), session(200), { kind: 'thread' }] });
  wellFormed(uhd);
  assert.equal(uhd.label, 'columns 3');
  assert.deepEqual(widths(uhd, UHD.width).map((w) => w >= 205), [true, true, false]);
  assert.ok(widths(uhd, UHD.width)[2]! >= 60);
  // Wider terminals no longer fit three across: the thread takes the next row.
  const wide = layoutPanes({ ...UHD, panes: [session(230), session(230), { kind: 'thread' }] });
  wellFormed(wide);
  assert.equal(wide.rows, 2);
  assert.deepEqual(wide.cells[2], { col: 0, row: 1, span: wide.cols });
  // On a laptop each mirror takes the width.
  const lap = layoutPanes({ ...LAPTOP, panes: [session(200), session(200), { kind: 'thread' }] });
  assert.equal(lap.label, 'rows 3, scrolls down');
  // A narrower terminal fits beside the thread.
  const narrow = layoutPanes({ ...UHD, panes: [session(100), { kind: 'thread' }] });
  assert.equal(narrow.label, 'columns 2');
  assert.ok(widths(narrow, UHD.width)[0]! >= 105);
  // Equal sizes ignore the session's width.
  const eq = layoutPanes({ ...LAPTOP, panes: [session(200), session(200), { kind: 'thread' }], equal: true });
  assert.equal(eq.label, 'columns 3');
});

test('a mix of widths shares one row when finer tracks fit it', () => {
  const l = layoutPanes({ width: 330, height: 40, panes: [{ kind: 'session', minCol: 204 }, { kind: 'item' }, { kind: 'item' }] });
  wellFormed(l);
  assert.equal(l.rows, 1);
  const w = widths(l, 330);
  assert.ok(w[0]! >= 204 && w[1]! >= 60 && w[2]! >= 60, String(w));
});

test('the rules: columns fill the width, rows stack, grid stays square', () => {
  const cols1 = layoutPanes({ ...UHD, panes: items(1), rule: 'columns' });
  assert.equal(cols1.width, null, 'one pane in columns fills the space');
  const cols13 = layoutPanes({ ...LAPTOP, panes: items(13), rule: 'columns' });
  assert.equal(cols13.label, 'columns 13, scrolls sideways');
  assert.equal(cols13.width, 13 * 60, 'columns never narrower than the minimum');
  const rows3 = layoutPanes({ ...LAPTOP, panes: items(3), rule: 'rows' });
  assert.equal(rows3.label, 'rows 3, scrolls down');
  assert.equal(rows3.width, 120);
  const grid3 = layoutPanes({ ...LAPTOP, panes: items(3), rule: 'grid' });
  assert.equal(grid3.label, 'grid 2×2');
  assert.deepEqual(grid3.cells.at(-1), { col: 0, row: 1, span: grid3.cols }, 'the last row shares the full width');
  assert.equal(layoutPanes({ ...UHD, panes: items(9), rule: 'grid' }).label, 'grid 3×3');
});

test('only shows the focused pane; focusRow follows focus; nothing to lay out is no layout', () => {
  const l = layoutPanes({ ...LAPTOP, panes: items(6), focus: 4, only: true });
  assert.equal(l.label, 'only');
  assert.deepEqual(l.cells.map((c) => c !== null), [false, false, false, false, true, false]);
  assert.equal(l.width, 120);
  assert.equal(layoutPanes({ ...LAPTOP, panes: items(13), focus: 12 }).focusRow, 4);
  assert.equal(layoutPanes({ ...LAPTOP, panes: [] }).label, 'no panes');
});

test('the function stands alone, so the page can run its source', () => {
  // The console serves layoutPanes.toString() to the page: it must refer to nothing outside itself.
  const ctx = vm.createContext({});
  vm.runInContext(layoutPanes.toString(), ctx);
  const got = vm.runInContext(`JSON.stringify(layoutPanes(${JSON.stringify({ ...LAPTOP, panes: items(6) })}))`, ctx) as string;
  assert.deepEqual(JSON.parse(got), JSON.parse(JSON.stringify(layoutPanes({ ...LAPTOP, panes: items(6) }))));
});

test('scrolling down, a scrollbar takes its width before the columns are chosen', () => {
  // 181 cells hold three columns of 60; 179, left by a 2-cell scrollbar, hold two.
  const l = layoutPanes({ ...LAPTOP, panes: items(13), scrollbar: 2 });
  assert.equal(l.label, 'grid 2×7, scrolls down');
  for (const w of widths(l, LAPTOP.width - 2)) assert.ok(w >= 60);
  // No scrolling, no scrollbar: six panes keep three columns.
  assert.equal(layoutPanes({ ...LAPTOP, panes: items(6), scrollbar: 2 }).label, 'grid 3×2');
});

test('capping the width keeps each pane inside its own range: a 200-column session beside its thread on 4K', () => {
  // Round 1 of review: the cap shrank two equal tracks to 162.5 each, wrapping the mirror.
  const l = layoutPanes({ width: 488, height: 107, panes: [{ kind: 'session', minCol: 205 }, { kind: 'thread' }] });
  wellFormed(l);
  assert.equal(l.width, 325);
  // To within a cell: the mirror no narrower than 205, the thread no wider than 120.
  const [mirror, thread] = widths(l, 488);
  assert.ok(mirror! >= 205 && mirror! < 206, `the mirror is ${mirror} wide`);
  assert.ok(thread! > 119 && thread! <= 120, `the thread is ${thread} wide`);
  // Two mirrors and a thread on 4K: both mirrors at 205, the thread takes the rest.
  const three = layoutPanes({ ...UHD, panes: [{ kind: 'session', minCol: 205 }, { kind: 'session', minCol: 205 }, { kind: 'thread' }] });
  wellFormed(three);
  assert.equal(three.width, null);
  const w = widths(three, UHD.width);
  assert.ok(w[0]! >= 205 && w[1]! >= 205 && w[2]! >= 60, String(w));
});

test('across sizes and mixes of panes, no pane is narrower than its minimum and every row fills the width', () => {
  const kinds: PaneSpec[][] = [
    items(5), items(7),
    [{ kind: 'session', minCol: 205 }, { kind: 'thread' }],
    [{ kind: 'session', minCol: 105 }, { kind: 'session', minCol: 105 }, { kind: 'thread' }],
    [{ kind: 'item', minCol: 100 }, ...items(4)],
    [{ kind: 'session', minCol: 85 }, ...items(3), { kind: 'item', minCol: 100 }],
  ];
  for (const width of [47, 120, 181, 250, 330, 488, 700]) {
    for (const panes of kinds) {
      for (const rule of ['auto', 'grid', 'rows'] as const) {
        const l = layoutPanes({ width, height: 60, panes, rule });
        wellFormed(l);
        const area = l.width ?? width;
        const w = widths(l, width);
        panes.forEach((p, i) => {
          const min = Math.min(width, Math.max(60, p.minCol ?? 0));
          assert.ok(w[i]! >= min - 1e-9, `${rule} at ${width}: pane ${i} is ${w[i]} wide, under ${min} (${JSON.stringify(l.cells)})`);
        });
        assert.ok(area <= width, `${rule} at ${width}: the panes fit the area`);
      }
    }
  }
});

/** Panes in groups, n of each, as attention's sections give them. */
const groups = (...ns: number[]): PaneSpec[] => ns.flatMap((n, g) => Array.from({ length: n }, () => ({ kind: 'item' as const, group: `g${g}` })));

test('groups: each starts a new row, and a short row keeps its panes as wide as a full row\'s', () => {
  // A laptop: 2 + 4 + 1 panes take four rows, as few as any packing gives; the four go two and two, not three and one.
  const l = layoutPanes({ ...LAPTOP, panes: groups(2, 4, 1) });
  assert.deepEqual(l.cells.map((c) => c!.row), [0, 0, 1, 1, 2, 2, 3]);
  assert.equal(l.perRow, 2);
  // Every pane spans the same tracks as a pane of a full row, from the left; the last group's one pane leaves the rest of its row empty.
  const w = widths(l, LAPTOP.width);
  for (const x of w) assert.ok(Math.abs(x - w[0]!) < 1e-9, `every pane as wide as a full row's (${w.join(', ')})`);
  assert.deepEqual(l.cells[6], { col: 0, row: 3, span: l.cols / 2 });
  // No two panes overlap, and no row is wider than the tracks.
  for (let r = 0; r < l.rows; r++) {
    const cs = l.cells.filter((c) => c!.row === r).map((c) => c!);
    let at = 0;
    for (const c of cs) { assert.equal(c.col, at); at += c.span; }
    assert.ok(at <= l.cols);
  }
  // Without groups the same seven panes pack into three rows, the last stretched across.
  const plain = layoutPanes({ ...LAPTOP, panes: items(7) });
  wellFormed(plain);
  assert.equal(plain.rows, 3);
  assert.equal(plain.cells[6]!.span, plain.cols);
  // One group packs as no groups do, but its short last row is not stretched either.
  const one = layoutPanes({ ...LAPTOP, panes: groups(7) });
  assert.deepEqual(one.cells.slice(0, 6), plain.cells.slice(0, 6));
  assert.deepEqual(one.cells[6], { col: 0, row: 2, span: 1 });
});

test('groups: a wide pane in its own group keeps its width, and the others still line up', () => {
  // A PR body (100 wide at least) above three items: it spans what it needs, not the whole row.
  const panes: PaneSpec[] = [{ kind: 'item', minCol: 100, group: 'a' }, ...groups(0, 3)];
  const l = layoutPanes({ ...LAPTOP, panes });
  const w = widths(l, LAPTOP.width);
  assert.deepEqual(l.cells.map((c) => c!.row), [0, 1, 1, 1]);
  assert.ok(w[0]! >= 100 && w[0]! < LAPTOP.width - 30, `the wide pane is ${w[0]} wide, not the row's ${LAPTOP.width}`);
  for (const x of w.slice(1)) assert.ok(x >= 60);
});

test('groups: under columns, each group is a row of columns; under rows, a pane a row', () => {
  const cols = layoutPanes({ ...LAPTOP, rule: 'columns', panes: groups(2, 3) });
  assert.deepEqual(cols.cells.map((c) => c!.row), [0, 0, 1, 1, 1]);
  assert.equal(cols.scroll, 'none', 'three columns of 60 fit a laptop');
  const rows = layoutPanes({ ...LAPTOP, rule: 'rows', panes: groups(2, 3) });
  assert.deepEqual(rows.cells.map((c) => c!.row), [0, 1, 2, 3, 4]);
});

test('groups under columns keep the minimum row height: five rows in 30 lines scroll down, and sideways too when a row is too wide', () => {
  // 40 lines less five headings of two: 30 lines for five rows.
  const tall = layoutPanes({ width: 200, height: 30, minRow: 18, rule: 'columns', panes: groups(1, 1, 1, 1, 1) });
  assert.deepEqual({ rows: tall.rows, scroll: tall.scroll, rowHeight: tall.rowHeight, label: tall.label }, { rows: 5, scroll: 'y', rowHeight: 18, label: 'rows 5, scrolls down' });
  const both = layoutPanes({ width: 100, height: 30, minRow: 18, rule: 'columns', panes: groups(3, 1) });
  assert.deepEqual({ scroll: both.scroll, rowHeight: both.rowHeight, width: both.width, label: both.label }, { scroll: 'both', rowHeight: 18, width: 180, label: 'grid 3×2, scrolls down and sideways' });
  // Plain columns are one row and still take whatever height there is.
  const plain = layoutPanes({ width: 200, height: 10, rule: 'columns', panes: items(3) });
  assert.deepEqual({ scroll: plain.scroll, rowHeight: plain.rowHeight }, { scroll: 'none', rowHeight: null });
});

test('a taller minimum row: a long list scrolls rather than squeezes', () => {
  const l = layoutPanes({ ...LAPTOP, minRow: 18, panes: groups(3, 3) });
  assert.equal(l.rows, 2);
  assert.equal(l.scroll, 'none', 'two rows of 20 lines fit 40');
  const many = layoutPanes({ ...LAPTOP, height: LAPTOP.height - 6, minRow: 18, panes: groups(2, 5, 6) });
  assert.equal(many.scroll, 'y');
  assert.equal(many.rowHeight, 18);
});
