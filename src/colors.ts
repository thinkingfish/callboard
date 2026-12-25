// Each workspace's color in the console. One is picked when the workspace is
// set up and kept with it (clients.color), so it stays the same whatever
// workspaces come and go; the developer's workspace.color goes before it.
import type { DB } from './db.ts';
import { isWorkspaceColor, pickColor, type TakenColor, type WorkspaceColor } from './core/colors.ts';

interface Row {
  name: string;
  color?: string | null;
  set: string | null;
}

/** Each workspace's color picked for it and the one it shows, oldest workspace first. One with none kept yet gets here the one assignColors would keep. */
function readColors(db: DB): Map<string, { auto: WorkspaceColor; shown: WorkspaceColor; kept: boolean }> {
  const rows = db.prepare(`SELECT c.*, p.value AS "set" FROM clients c
    LEFT JOIN prefs p ON p.layer = 'client' AND p.scope = c.name AND p.key = 'workspace.color' ORDER BY c.rowid`).all() as unknown as Row[];
  const setOn = (r: Row) => (isWorkspaceColor(r.set) ? r.set : null);
  const taken: TakenColor[] = rows.map((r) => ({ auto: r.color ?? null, shown: setOn(r) ?? r.color ?? null }));
  return new Map(rows.map((r, i) => {
    const kept = isWorkspaceColor(r.color);
    const auto = isWorkspaceColor(r.color) ? r.color : pickColor(taken);
    const shown = setOn(r) ?? auto;
    taken[i] = { auto, shown };
    return [r.name, { auto, shown, kept }];
  }));
}

/** The color each workspace shows, by name. */
export function workspaceColors(db: DB): Map<string, WorkspaceColor> {
  return new Map([...readColors(db)].map(([name, x]) => [name, x.shown]));
}

/** Picks and keeps a color for each workspace that has none: one just set up, or from before workspaces had colors. */
export function assignColors(db: DB): void {
  const missing = () => db.prepare('SELECT 1 FROM clients WHERE color IS NULL LIMIT 1').get() !== undefined;
  if (!missing()) return;
  // Read again inside the write transaction: another process may have just done it.
  db.exec('BEGIN IMMEDIATE');
  try {
    const keep = db.prepare('UPDATE clients SET color = ? WHERE name = ?');
    for (const [name, x] of readColors(db)) if (!x.kept) keep.run(x.auto, name);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
