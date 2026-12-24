// workspace.color on the command line: the color a workspace got by itself,
// one the developer sets, and one that is refused.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.ts';

test('a workspace gets a color when it is set up; pref set changes it, refuses one not in the palette, and says when two look alike', (t) => {
  const e = setup(t);
  e.cb('workspace', 'set', 'globex', '--fake', e.dir);
  e.cb('workspace', 'set', 'acme', '--fake', e.dir);
  const color = (w: string) => /^ {2}workspace\.color +(.*)$/m.exec(e.cb('pref', 'show', '--workspace', w))![1]!;
  const picked = /^(\w+) {2}\(picked automatically\)$/;
  const [globex, acme] = [picked.exec(color('globex'))![1]!, picked.exec(color('acme'))![1]!];
  assert.notEqual(globex, acme);
  // Set again, a workspace keeps its color.
  e.cb('workspace', 'set', 'globex', '--fake', e.dir);
  assert.equal(picked.exec(color('globex'))![1], globex);

  const set = e.cb('pref', 'set', '--workspace', 'globex', 'workspace.color', 'pink');
  assert.match(set, /^workspace\.color set on workspace globex: pink$/m);
  assert.match(set, /console/);
  assert.doesNotMatch(set, /briefing|another workspace/);
  assert.equal(color('globex'), 'pink  (workspace globex)');
  // Two that look the same: allowed, and said.
  assert.match(e.cb('pref', 'set', '--workspace', 'globex', 'workspace.color', acme), /another workspace is .* too/i);
  const bad = e.cbRaw({}, 'pref', 'set', '--workspace', 'globex', 'workspace.color', 'mauve');
  assert.notEqual(bad.status, 0);
  assert.match(bad.out, /workspace\.color is blue, .*, not "mauve"/);
  assert.match(e.cb('pref', 'unset', '--workspace', 'globex', 'workspace.color'), /console/);
  assert.equal(picked.exec(color('globex'))![1], globex);
});
