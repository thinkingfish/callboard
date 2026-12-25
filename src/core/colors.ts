// The colors a workspace can have in the console: its banner, its tab's
// icon, and wherever a view names it. The page's style sheet gives each its
// value (--ws-<color>), checked for contrast in every theme.

/** workspace.color's values, in the order they are given out: those next to each other here look least alike. */
export const WORKSPACE_COLORS = ['blue', 'orange', 'green', 'pink', 'teal', 'brown', 'purple', 'olive'] as const;
export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

export const isWorkspaceColor = (v: unknown): v is WorkspaceColor => (WORKSPACE_COLORS as readonly unknown[]).includes(v);

/** One workspace's colors: the one picked for it, and the one it shows, which the developer may have set. */
export interface TakenColor {
  auto: string | null;
  shown: string | null;
}

/**
 * The color for a new workspace, given the others': the first in the palette
 * that none shows or would go back to; with none left, the first that the
 * fewest show. It never reads a name, so a workspace's color says nothing
 * about what the others are called.
 */
export function pickColor(taken: readonly TakenColor[]): WorkspaceColor {
  const free = WORKSPACE_COLORS.find((x) => !taken.some((t) => t.auto === x || t.shown === x));
  if (free) return free;
  const shows = (x: string) => taken.filter((t) => t.shown === x).length;
  return WORKSPACE_COLORS.reduce((best, x) => (shows(x) < shows(best) ? x : best));
}
