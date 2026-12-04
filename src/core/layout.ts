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
//
// Panes may come in groups (attention's sections, each under a heading the
// page draws): a group starts a new row, and a group's last row, when it is
// short, keeps its panes at the width they have in a full row rather than
// stretching them across, so the panes of every group line up.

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
  /** The group it belongs to: panes of one group come together, and a new group starts a new row. */
  group?: string;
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
  /** Column tracks. A row's panes span tracks that add up to this, so every row fills the width, except a group's short last row. */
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
  /** both: grouped columns too wide for the area and with more rows than fit its height. */
  scroll: 'none' | 'x' | 'y' | 'both';
  /** The focused pane's row, to keep in view when the pane area scrolls. */
  focusRow: number;
  /** For the status line: "columns 3", "grid 3×2", "rows 4", "one pane", or "only". */
  label: string;
}

export function layoutPanes(input: LayoutInput): Layout {
  const first = arrange(input);
  // Scrolling down, the scrollbar takes its width from the panes: lay them out in what is left.
  const bar = Math.max(0, Math.ceil(input.scrollbar ?? 0));
  return (first.scroll === 'y' || first.scroll === 'both') && bar > 0 && input.width - bar >= 1 ? arrange({ ...input, width: input.width - bar }) : first;

  function arrange(input: LayoutInput): Layout {
    const MIN_COL = 60;
    const MAX_COL = 120;
    const MIN_ROW = 16;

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

    const groupOf = (k: number) => input.panes[shown[k]!]!.group;
    const grouped = shown.some((_, k) => groupOf(k) !== undefined);
    /** Whether the k-th shown pane starts a group other than the one before it. */
    const starts = (k: number) => k > 0 && groupOf(k) !== groupOf(k - 1);

    /** The panes in rows when the width is cut into c tracks: each spans enough tracks for its minimum, in order; a group starts a new row. */
    const pack = (c: number): { k: number; span: number }[][] => {
      const track = W / c;
      const out: { k: number; span: number }[][] = [];
      let cur: { k: number; span: number }[] = [];
      let used = 0;
      for (let k = 0; k < n; k++) {
        const span = Math.min(c, Math.max(1, Math.ceil(lo[k]! / track - 1e-9)));
        if ((used + span > c || starts(k)) && cur.length) {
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
    if (rule === 'columns') {
      // Side by side, a row for each group.
      rows = [];
      shown.forEach((_, k) => (k === 0 || starts(k) ? rows.push([{ k, span: 1 }]) : rows.at(-1)!.push({ k, span: 1 })));
    } else if (rule === 'rows') {
      rows = shown.map((_, k) => [{ k, span: 1 }]);
    } else {
      // The fewest rows, packed at the fewest tracks that give them. More
      // tracks than panes only help a mix of widths, where finer tracks fit
      // wide and narrow panes into one row. The widths themselves are shared
      // out below, once the width the panes take is known.
      const most = rule === 'grid' ? Math.ceil(Math.sqrt(n)) : Math.min(W, Math.max(n, 4 * n));
      rows = pack(1);
      for (let t = 2; t <= most; t++) {
        const r = pack(t);
        if (r.length < rows.length) {
          rows = r;
        }
      }
    }

    const R = rows.length;
    const perRow = Math.max(...rows.map((r) => r.length));
    const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

    // The width the panes take, A. Columns fill the area, or overflow it
    // rather than go under the minimum. Otherwise no row is wider than its
    // panes' maxima add up to: the area narrows and the panes stay readable.
    let width: number | null = null;
    let scroll: Layout['scroll'] = 'none';
    let rowHeight: number | null = null;
    let A = W;
    if (rule === 'columns') {
      const need = perRow * Math.min(W, minCol);
      if (need > W) {
        A = need;
        width = need;
        scroll = 'x';
      }
    } else {
      const widest = Math.max(...rows.map((r) => sum(r.map((p) => hi[p.k]!))));
      if (widest < W) {
        A = widest;
        width = widest;
      }
    }

    // Each pane's width in A. Columns are equal. Otherwise each pane gets
    // its minimum, then what is left goes to the panes below their maximum,
    // in proportion to the room they have, and what is left after that (a
    // short row stretched across the width) goes to every pane equally.
    // With groups, a short row takes only its share of the width, as many
    // panes' worth of it as it has, so its panes are as wide as a full row's.
    const want = rows.map((r) => {
      if (rule === 'columns') return r.map(() => A / r.length);
      const w = r.map((p) => lo[p.k]!);
      const room = r.map((p) => hi[p.k]! - lo[p.k]!);
      let extra = (grouped ? Math.min(A, (A * r.length) / perRow) : A) - sum(w);
      const roomy = sum(room);
      if (roomy > 0 && extra > 0) {
        const g = Math.min(extra, roomy);
        room.forEach((x, j) => (w[j]! += (g * x) / roomy));
        extra -= g;
      }
      if (extra > 0) w.forEach((_, j) => (w[j]! += extra / r.length));
      return w;
    });

    // The fewest column tracks that give every pane its width to within a
    // cell, and never under its minimum. A track per cell always does, so
    // the search ends there at the latest.
    const spansAt = (t: number): number[][] | null => {
      const out: number[][] = [];
      for (let i = 0; i < rows.length; i++) {
        const w = want[i]!;
        const units = w.map((x) => (x * t) / A);
        const spans = units.map((u) => Math.floor(u + 1e-9));
        const order = units.map((u, j) => ({ j, f: u - spans[j]! })).sort((a, b) => b.f - a.f);
        // The tracks this row takes: all of them, unless it is a group's short row.
        const take = Math.min(t, Math.round(sum(units)));
        for (let left = take - sum(spans), k = 0; left > 0; left--, k++) spans[order[k % order.length]!.j]! += 1;
        for (let j = 0; j < spans.length; j++) {
          const got = (spans[j]! * A) / t;
          if (spans[j]! < 1 || Math.abs(got - w[j]!) > 1 + 1e-9) return null;
          if (rule !== 'columns' && got < lo[rows[i]![j]!.k]! - 1e-9) return null;
        }
        out.push(spans);
      }
      return out;
    };
    const last = Math.max(1, Math.ceil(A));
    let tracks = 1;
    let spans = spansAt(1);
    while (!spans && tracks < last) spans = spansAt(++tracks);
    if (!spans) {
      // Unreachable with whole-cell widths; a fallback that still fills every row.
      spans = rows.map((r) => r.map((_, j) => (j === r.length - 1 ? tracks - (r.length - 1) : 1)));
    }
    rows.forEach((r, row) => {
      let col = 0;
      r.forEach((p, j) => {
        const span = spans![row]![j]!;
        cells[shown[p.k]!] = { col, row, span };
        col += span;
      });
    });

    // Plain columns are one row and fill the height; grouped columns are a row for each group.
    if ((rule !== 'columns' || R > 1) && H / R < minRow) {
      rowHeight = minRow;
      scroll = scroll === 'x' ? 'both' : 'y';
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
    else if (scroll === 'both') label += ', scrolls down and sideways';
    return { rule, cols: tracks, rows: R, perRow, cells, width, rowHeight, scroll, focusRow, label };
  }
}
