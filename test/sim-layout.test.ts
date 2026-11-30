// layoutPanes over a grid of pane-area sizes, pane counts, pane mixes, and
// options (deterministic simulation, step 1). The sizes sit on each side of
// the thresholds: one, two, and three panes at the minimum width, the maximum
// width, and the rows that fit at the minimum height.
//
// The property as first stated, "every pane within its width range, or the
// pane area scrolls", is wrong for a short last row. Shortest break: a 179×32
// area with three items. Two fit side by side; the third gets the second row
// to itself, 179 cells wide, over the maximum of 120, and nothing scrolls.
// The pane-geometry rule asks for this ("When the last row is short, its
// panes share the full width"), so the check allows it for the last row only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutPanes, type Layout, type LayoutInput, type LayoutRule, type PaneSpec } from '../src/core/layout.ts';

const MIN_COL = 60;
const MAX_COL = 120;
const MIN_ROW = 16;

/** Widths around each threshold (one pane at the minimum, two, three; the maximum) and the sizes the developer uses. */
const WIDTHS = [1, 20, 47, 59, 60, 61, 90, 119, 120, 121, 179, 180, 181, 239, 240, 241, 300, 361, 488];
const HEIGHTS = [1, 15, 16, 17, 31, 32, 33, 40, 64, 107];
const COUNTS = Array.from({ length: 14 }, (_, i) => i);
const RULES: LayoutRule[] = ['auto', 'grid', 'rows', 'columns'];
/** All items; one wide session pane among items; every pane a session as wide as a terminal. */
const MIXES: Record<string, (n: number) => PaneSpec[]> = {
  items: (n) => Array.from({ length: n }, () => ({ kind: 'item' })),
  'one session': (n) => Array.from({ length: n }, (_, i) => (i === 0 ? { kind: 'session', minCol: 85 } : { kind: 'thread' })),
  sessions: (n) => Array.from({ length: n }, () => ({ kind: 'session', minCol: 205, maxCol: 220 })),
};

interface Violation { input: string; detail: string }

function check(input: LayoutInput, l: Layout): string | null {
  const W = input.width, H = input.height;
  const shown = input.only && input.panes.length ? [input.focus ?? 0] : input.panes.map((_, i) => i);
  const n = shown.length;
  if (!n) return l.cells.every((c) => c === null) ? null : 'cells with no panes';
  // Well formed: each shown pane has a cell; each row's spans fill the tracks without gap or overlap.
  for (let i = 0; i < input.panes.length; i++) if ((l.cells[i] !== null) !== shown.includes(i)) return `pane ${i} ${l.cells[i] ? 'placed but not shown' : 'shown but not placed'}`;
  const rows = new Map<number, { col: number; span: number }[]>();
  for (const c of l.cells) if (c) rows.set(c.row, [...(rows.get(c.row) ?? []), c]);
  if (rows.size !== l.rows) return `${rows.size} rows used, ${l.rows} reported`;
  for (const [r, cs] of rows) {
    cs.sort((a, b) => a.col - b.col);
    let at = 0;
    for (const c of cs) {
      if (c.col !== at || c.span < 1) return `row ${r} has a gap or overlap`;
      at += c.span;
    }
    if (at !== l.cols) return `row ${r} spans ${at} of ${l.cols} tracks`;
  }
  // Each pane's width range, as the function states it: never under its
  // minimum (capped at the area), never over its maximum but in a short last
  // row, which shares the full width. Plain columns only keep the minimum.
  const scrollbarCut = l.scroll === 'y' ? Math.max(0, Math.ceil(input.scrollbar ?? 0)) : 0;
  const area = W - (scrollbarCut && W - scrollbarCut >= 1 ? scrollbarCut : 0);
  const A = l.width ?? area;
  const rule = input.rule ?? 'auto';
  for (const i of shown) {
    const p = input.panes[i]!;
    const c = l.cells[i]!;
    const w = (c.span * A) / l.cols;
    const lo = Math.min(area, Math.max(MIN_COL, input.equal ? 0 : p.minCol ?? 0));
    const hi = Math.max(lo, input.equal ? MAX_COL : p.maxCol ?? MAX_COL);
    if (rule === 'columns') {
      if (w < Math.min(area, MIN_COL) - 1 - 1e-9) return `columns: pane ${i} is ${w.toFixed(1)} wide, under ${Math.min(area, MIN_COL)}`;
      continue;
    }
    if (w < lo - 1 - 1e-9) return `pane ${i} is ${w.toFixed(1)} wide, under its minimum ${lo}`;
    const stretched = c.row === l.rows - 1 && rows.get(c.row)!.length < l.perRow;
    if (w > hi + 1 + 1e-9 && !stretched) return `pane ${i} is ${w.toFixed(1)} wide, over its maximum ${hi}`;
  }
  // Rows: at the minimum height and scrolling exactly when they do not fit.
  if (rule !== 'columns') {
    const fits = H / l.rows >= MIN_ROW;
    if (fits && l.scroll === 'y') return `${l.rows} rows fit in ${H} lines, but the area scrolls`;
    if (!fits && (l.scroll !== 'y' || l.rowHeight !== MIN_ROW)) return `${l.rows} rows do not fit in ${H} lines, but scroll is ${l.scroll} and the row height ${l.rowHeight}`;
  }
  if (l.cells[shown.includes(input.focus ?? 0) ? input.focus ?? 0 : shown[0]!]?.row !== l.focusRow) return `focusRow ${l.focusRow} is not the focused pane's row`;
  if (rule === 'grid' && l.perRow > Math.ceil(Math.sqrt(n))) return `grid puts ${l.perRow} in a row, over the square root of ${n}`;
  if (rule === 'rows' && l.perRow !== 1) return 'rows puts two panes in a row';
  if (rule === 'columns' && l.rows !== 1) return 'columns makes more than one row';
  return null;
}

test('layoutPanes: every pane within its width range, rows at least the minimum height or scrolling, over a grid of sizes', (t) => {
  let checked = 0;
  const bad = new Map<string, Violation & { count: number }>();
  for (const width of WIDTHS) for (const height of HEIGHTS) for (const n of COUNTS) for (const [mix, panes] of Object.entries(MIXES)) for (const rule of RULES)
    for (const only of [false, true]) for (const equal of [false, true]) for (const scrollbar of [0, 1]) {
      const input: LayoutInput = { width, height, panes: panes(n), rule, only, equal, scrollbar, focus: n ? n - 1 : 0 };
      let l: Layout;
      let why: string | null;
      try {
        l = layoutPanes(input);
        why = check(input, l);
        // Deterministic: checked for the auto rule only, to keep the run short.
        if (!why && rule === 'auto' && JSON.stringify(layoutPanes(input)) !== JSON.stringify(l)) why = 'not deterministic';
      } catch (e) {
        why = `threw: ${(e as Error).message}`;
      }
      checked++;
      if (!why) continue;
      const kind = why.replace(/[\d.]+/g, '#');
      const prev = bad.get(kind);
      if (prev) prev.count++;
      else bad.set(kind, { input: `${width}×${height}, ${n} ${mix}, ${rule}${only ? ', only' : ''}${equal ? ', equal' : ''}${scrollbar ? ', scrollbar' : ''}`, detail: why, count: 1 });
    }
  t.diagnostic(`${checked} layouts checked`);
  // One example of each kind of violation, with how many layouts show it.
  assert.deepEqual([...bad.values()], []);
});
