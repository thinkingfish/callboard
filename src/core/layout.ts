// Pane geometry: where each pane of the console goes, in character cells.
//
// The web console (console.html) and the planned tmux-pane board share this
// one function. It is pure: no DOM, no I/O. The console serves it to the page
// as the function's own source (Function.prototype.toString, after Node has
// stripped the types), so layoutPanes must stay self-contained: every helper
// and default lives inside it, and it refers to nothing outside.
//
// The rule: column widths have a comfortable range and rows a minimum useful
// height. Prefer the fewest rows whose columns stay at or above their minimum
// width and whose rows stay at or above the minimum height. When none fits,
// keep the widths, give every row the minimum height, and let the pane area
// scroll. Columns never go above the maximum width either: the pane area
// narrows instead, unless the developer chose plain columns.

/** What a pane shows; each kind may ask for its own width range. */
export type PaneKind = 'session' | 'thread' | 'item' | 'repo' | 'stream' | 'task';

/**
 * auto: the rule above. columns: every pane side by side, filling the width.
 * rows: every pane full width, one above the other. grid: as auto, but no
 * more panes in a row than the square root of their count, rounded up.
 */
export type LayoutRule = 'auto' | 'columns' | 'rows' | 'grid';

export interface PaneSpec {
  kind: PaneKind;
  /** The narrowest this pane is comfortable at, in cells; never below the general minimum. */
  minCol?: number;
  /** The widest this pane is comfortable at, in cells. */
  maxCol?: number;
}

export interface LayoutInput {
  /** The pane area, in character cells and lines. */
  width: number;
  height: number;
  panes: PaneSpec[];
  focus?: number;
  /** Show only the focused pane. */
  only?: boolean;
  rule?: LayoutRule;
  /** Equal sizes: ignore each pane's own width range. */
  equal?: boolean;
  minCol?: number;
  maxCol?: number;
  minRow?: number;
  /** The cells a vertical scrollbar takes from the width when the pane area scrolls down. */
  scrollbar?: number;
}

/** A pane's place: its first column track, its row, and how many tracks it spans (all zero-based but span). */
export interface Cell {
  col: number;
  row: number;
  span: number;
}

export interface Layout {
  rule: LayoutRule;
  /** Column tracks. A row's panes span tracks that add up to this, so every row fills the width. */
  cols: number;
  rows: number;
  /** The most panes in one row. */
  perRow: number;
  /** Each pane's place, by its index in the input; null for a pane not shown (only). */
  cells: (Cell | null)[];
  /** The width the panes take, in cells, when it is not the pane area's: less centres them, more scrolls sideways. */
  width: number | null;
  /** Each row's height, in lines, when the rows do not share the height: the pane area then scrolls down. */
  rowHeight: number | null;
  scroll: 'none' | 'x' | 'y';
  /** The focused pane's row, to keep in view when the pane area scrolls. */
  focusRow: number;
  /** For the status line: "columns 3", "grid 3×2", "rows 4", "one pane", or "only". */
  label: string;
}

export function layoutPanes(input: LayoutInput): Layout {
  const first = arrange(input);
  // Scrolling down, the scrollbar takes its width from the panes: lay them out in what is left.
  const bar = Math.max(0, Math.ceil(input.scrollbar ?? 0));
  return first.scroll === 'y' && bar > 0 && input.width - bar >= 1 ? arrange({ ...input, width: input.width - bar }) : first;

  function arrange(input: LayoutInput): Layout {
    const MIN_COL = 60;
    const MAX_COL = 120;
    const MIN_ROW = 16;
    /** Above this many tracks, a short row gives its last pane what is left rather than share exactly. */
    const MAX_TRACKS = 720;

    const rule: LayoutRule = input.rule === 'columns' || input.rule === 'rows' || input.rule === 'grid' ? input.rule : 'auto';
    const W = Math.max(1, Math.floor(input.width) || 1);
    const H = Math.max(1, Math.floor(input.height) || 1);
    const minCol = Math.max(1, input.minCol ?? MIN_COL);
    const maxCol = Math.max(minCol, input.maxCol ?? MAX_COL);
    const minRow = Math.max(1, input.minRow ?? MIN_ROW);
    const total = input.panes.length;
    const focus = Math.max(0, Math.min(input.focus ?? 0, total - 1));
    const shown = input.only && total ? [focus] : input.panes.map((_, i) => i);
    const n = shown.length;
    const cells: (Cell | null)[] = input.panes.map(() => null);
    if (!n) return { rule, cols: 0, rows: 0, perRow: 0, cells, width: null, rowHeight: null, scroll: 'none', focusRow: 0, label: 'no panes' };

    // Each shown pane's width range: never narrower than the general minimum
    // unless the pane area is, and never wider at its maximum than its minimum.
    const lo = shown.map((i) => {
      const p = input.panes[i]!;
      return Math.min(W, Math.max(minCol, input.equal ? 0 : p.minCol ?? 0));
    });
    const hi = shown.map((i, k) => {
      const p = input.panes[i]!;
      return Math.max(lo[k]!, input.equal ? maxCol : p.maxCol ?? maxCol);
    });

    /** The panes in rows when the width is cut into c tracks: each spans enough tracks for its minimum, in order. */
    const pack = (c: number): { k: number; span: number }[][] => {
      const track = W / c;
      const out: { k: number; span: number }[][] = [];
      let cur: { k: number; span: number }[] = [];
      let used = 0;
      for (let k = 0; k < n; k++) {
        const span = Math.min(c, Math.max(1, Math.ceil(lo[k]! / track - 1e-9)));
        if (used + span > c && cur.length) {
          out.push(cur);
          cur = [];
          used = 0;
        }
        cur.push({ k, span });
        used += span;
      }
      if (cur.length) out.push(cur);
      return out;
    };

    let rows: { k: number; span: number }[][];
    let c: number;
    if (rule === 'columns') {
      c = n;
      rows = [shown.map((_, k) => ({ k, span: 1 }))];
    } else if (rule === 'rows') {
      c = 1;
      rows = shown.map((_, k) => [{ k, span: 1 }]);
    } else {
      // The fewest rows; among those, the fewest tracks. More tracks than panes
      // only help a mix of widths, where finer tracks fit wide and narrow panes
      // into one row.
      const most = rule === 'grid' ? Math.ceil(Math.sqrt(n)) : Math.min(W, Math.max(n, 4 * n));
      c = 1;
      rows = pack(1);
      for (let t = 2; t <= most; t++) {
        const r = pack(t);
        if (r.length < rows.length) {
          rows = r;
          c = t;
        }
      }
    }

    // A row whose spans fall short of the tracks (the last row, or one ended by
    // a pane too wide to join it) shares the full width among its panes, in
    // proportion to their spans. The tracks become a common multiple of every
    // row's sum, so each row's spans add up to it exactly.
    const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
    let tracks = c;
    for (const r of rows) {
      const s = r.reduce((x, p) => x + p.span, 0);
      const next = (tracks / gcd(tracks, s)) * s;
      if (next > MAX_TRACKS) {
        tracks = c;
        break;
      }
      tracks = next;
    }
    rows.forEach((r, row) => {
      const s = r.reduce((x, p) => x + p.span, 0);
      let col = 0;
      r.forEach((p, j) => {
        const span = j === r.length - 1 ? tracks - col : Math.max(1, Math.round((p.span * tracks) / s));
        cells[shown[p.k]!] = { col, row, span };
        col += span;
      });
    });

    const R = rows.length;
    const perRow = Math.max(...rows.map((r) => r.length));
    let width: number | null = null;
    let scroll: Layout['scroll'] = 'none';
    let rowHeight: number | null = null;
    if (rule === 'columns') {
      // Side by side, filling the width; when that would make columns too narrow, wider than the area.
      const need = n * Math.min(W, minCol);
      if (need > W) {
        width = need;
        scroll = 'x';
      }
    } else {
      // No row wider than its panes' maxima add up to: the area narrows and the panes stay readable.
      const widest = Math.max(...rows.map((r) => r.reduce((x, p) => x + hi[p.k]!, 0)));
      if (widest < W) width = widest;
    }
    if (rule !== 'columns' && H / R < minRow) {
      rowHeight = minRow;
      scroll = 'y';
    }

    const focusRow = cells[focus]?.row ?? 0;
    let label: string;
    if (input.only) label = 'only';
    else if (n === 1) label = 'one pane';
    else if (R === 1) label = `columns ${n}`;
    else if (perRow === 1) label = `rows ${R}`;
    else label = `grid ${perRow}×${R}`;
    if (scroll === 'y') label += ', scrolls down';
    else if (scroll === 'x') label += ', scrolls sideways';
    return { rule, cols: tracks, rows: R, perRow, cells, width, rowHeight, scroll, focusRow, label };
  }
}
