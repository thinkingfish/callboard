// callboard cleanup temp and the temp directory of a running session, with no
// session started: the launch is a row. What the sweep lists, and the
// command's other refusals, are in e2e-resources.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { run } from '../src/store.ts';
import { basicInitiative, setup } from './helpers.ts';

test('cleanup temp refuses a running session\'s temp directory, what holds it, and what lies inside it, also by a link, and names the session', (t) => {
  const e = setup(t);
  const task = basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('plan', task, '--template', 'fakepair');
  const tmp = join(e.dir, 'tmp');
  const live = join(tmp, 'sessions', 'live');
  const beside = join(tmp, 'sessions', 'live-not');
  for (const d of [join(live, 'scratch'), beside, join(tmp, 'other')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(live, 'scratch', 'kept'), 'x');
  const db = openDb(join(e.home, 'callboard.db'));
  const launched = (dir: string) => {
    run(db, "INSERT INTO launches (participant_id, adapter_ref, status, requested_at, temp_dir) VALUES ('demo.1.author', 'cb-no-such', 'confirmed', '2026-12-01T09:00:00.000Z', ?)", dir);
    run(db, "UPDATE participants SET status = 'running' WHERE id = 'demo.1.author'");
  };
  t.after(() => db.close());
  launched(live);

  const refused = (path: string) => {
    const r = e.cbRaw({}, 'cleanup', 'temp', path);
    assert.notEqual(r.status, 0, `${path}: ${r.out}`);
    assert.match(r.out, /demo\.1\.author/, path);
    assert.ok(existsSync(join(live, 'scratch', 'kept')), path);
  };
  refused(join(live, 'scratch'));
  refused(live);
  refused(join(tmp, 'sessions'));
  // By a link to it, through a link above it, and a link that is itself among the session's files.
  symlinkSync(join(live, 'scratch'), join(tmp, 'to-scratch'));
  symlinkSync(join(tmp, 'sessions'), join(tmp, 'to-sessions'));
  symlinkSync(join(tmp, 'other'), join(live, 'out'));
  refused(join(tmp, 'to-scratch'));
  refused(join(tmp, 'to-sessions', 'live', 'scratch'));
  refused(join(live, 'out'));
  assert.ok(existsSync(join(live, 'out')));
  // The launch recorded the directory by a link.
  launched(join(tmp, 'to-sessions', 'live'));
  refused(join(live, 'scratch'));
  // What holds a link on the recorded path: without it the session loses its directory, though the files stay. The second link is reached through the first.
  for (const d of ['holder', 'hop']) mkdirSync(join(tmp, d));
  symlinkSync(join(tmp, 'sessions'), join(tmp, 'hop', 'on'));
  symlinkSync(join('..', 'hop', 'on'), join(tmp, 'holder', 'link'));
  launched(join(tmp, 'holder', 'link', 'live'));
  for (const d of ['holder', 'hop', join('holder', 'link'), join('hop', 'on'), 'sessions']) {
    refused(join(tmp, d));
    assert.ok(existsSync(join(tmp, 'holder', 'link', 'live', 'scratch', 'kept')), d);
  }
  // A name that only starts the same is another directory.
  assert.match(e.cb('cleanup', 'temp', beside), /^removed /);
  assert.ok(!existsSync(beside));
});
