// Each workspace's color: picked for it once and kept, different from the
// other workspaces' while the palette lasts, and the developer's to change
// (workspace.color). A workspace's own board says its color and nothing of
// how it was picked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { assignColors, workspaceColors } from '../src/colors.ts';
import { pickColor, WORKSPACE_COLORS } from '../src/core/colors.ts';
import { prefKey } from '../src/core/prefs.ts';
import { openDb, type DB } from '../src/db.ts';
import { setPref, unsetPref } from '../src/prefs.ts';
import { run } from '../src/store.ts';
import { tempDir } from './helpers.ts';

const add = (db: DB, ...names: string[]) => { for (const n of names) { run(db, 'INSERT INTO clients (name) VALUES (?)', n); assignColors(db); } };
const colors = (db: DB) => Object.fromEntries(workspaceColors(db));
const own = (scope: string) => ({ layer: 'client' as const, scope });

test('the pick is the first color no workspace has or shows, then the one fewest show', () => {
  const [a, b, c] = WORKSPACE_COLORS;
  assert.equal(pickColor([]), a);
  assert.equal(pickColor([{ auto: a, shown: a }]), b);
  // One that shows another color still has its own to go back to: neither is given out.
  assert.equal(pickColor([{ auto: a, shown: b }]), c);
  const all = WORKSPACE_COLORS.map((x) => ({ auto: x, shown: x }));
  assert.equal(pickColor(all), a, 'the palette used up, it starts again');
  assert.equal(pickColor([...all, { auto: a, shown: a }]), b);
  // Every color kept by a workspace, but one shown by none: that one.
  assert.equal(pickColor(all.map((x) => (x.auto === c ? { auto: c, shown: a } : x))), c);
});

test('workspaces get different colors while the palette lasts, whatever they are called', (t) => {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  const names = WORKSPACE_COLORS.map((_, i) => `w${i}`);
  add(db, ...names);
  assert.equal(new Set(Object.values(colors(db))).size, WORKSPACE_COLORS.length);
  add(db, 'one-more');
  assert.ok(WORKSPACE_COLORS.includes(colors(db)['one-more'] as never), 'past the palette, a color is shared');
  // The order they were added decides, never a name: a color says nothing of what the others are called.
  const other = openDb(join(tempDir(t), 'callboard.db'));
  add(other, ...names.map((n) => `z-${n}`));
  assert.deepEqual(Object.values(colors(other)), names.map((n) => colors(db)[n]));
  db.close();
  other.close();
});

test('a color stays the same when the database is opened again and when workspaces come and go', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  let db = openDb(path);
  add(db, 'globex', 'acme');
  const was = colors(db);
  db.close();
  db = openDb(path);
  assert.deepEqual(colors(db), was);
  add(db, 'aaa');
  run(db, "DELETE FROM clients WHERE name = 'globex'");
  assert.equal(colors(db)['acme'], was['acme']);
  assert.notEqual(colors(db)['aaa'], was['acme']);
  db.close();
});

test('workspaces from before colors get one each when the database is opened', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE clients (name TEXT PRIMARY KEY, claude_profile TEXT, codex_profile TEXT, fake_profile TEXT); INSERT INTO clients (name) VALUES ('globex'), ('acme')");
  old.close();
  const db = openDb(path);
  assert.deepEqual(colors(db), { globex: WORKSPACE_COLORS[0], acme: WORKSPACE_COLORS[1] });
  assert.deepEqual(db.prepare('SELECT color FROM clients ORDER BY rowid').all().map((r) => r['color']), [WORKSPACE_COLORS[0], WORKSPACE_COLORS[1]], 'and they are kept');
  db.close();
});

test('workspace.color overrides the pick, on a workspace only, and unset goes back to it', (t) => {
  const db = openDb(join(tempDir(t), 'callboard.db'));
  add(db, 'globex', 'acme');
  const was = colors(db);
  setPref(db, own('globex'), 'workspace.color', ' purple ');
  assert.deepEqual(colors(db), { ...was, globex: 'purple' });
  // One added now takes neither the color globex shows nor the one it would go back to.
  add(db, 'new');
  assert.ok(!['purple', was['globex'], was['acme']].includes(colors(db)['new']!));
  unsetPref(db, own('globex'), 'workspace.color');
  assert.equal(colors(db)['globex'], was['globex']);
  assert.throws(() => setPref(db, { layer: 'global', scope: '' }, 'workspace.color', 'blue'), /workspace\.color is set only on a workspace layer: .*pref set --workspace <workspace> workspace\.color/);
  db.close();
});

test('workspace.color takes a color of the palette, and a refusal names them', () => {
  for (const x of WORKSPACE_COLORS) assert.equal(prefKey('workspace.color').check(x), x);
  assert.equal(prefKey('workspace.color').default, null);
  for (const bad of ['mauve', '#ff0000', 'neutral', '']) {
    assert.throws(() => prefKey('workspace.color').check(bad), (e: Error) => e.message.startsWith('workspace.color is ') && WORKSPACE_COLORS.every((x) => e.message.includes(x)) && e.message.endsWith(`not "${bad}"`));
  }
});
