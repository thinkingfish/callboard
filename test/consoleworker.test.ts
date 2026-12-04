// The console's workers read each job in one snapshot (src/consoleworker.ts):
// a commit by another connection during a board build cannot make a board
// that is half before it and half after.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { getSetting, openDb, openDbReadOnly, setSetting } from '../src/db.ts';
import { inSnapshot } from '../src/consoleworker.ts';
import { tempDir } from './helpers.ts';

test('a job reads one snapshot: a commit between two of its reads shows only after it ends, whether it returns or throws', (t) => {
  const path = join(tempDir(t), 'callboard.db');
  const writer = openDb(path);
  const reader = openDbReadOnly(path);
  t.after(() => {
    reader.close();
    writer.close();
  });
  setSetting(writer, 'probe', 'before');

  // As a pass would commit between a board's read of attention and its read of the sessions.
  const seen = inSnapshot(reader, () => {
    const first = getSetting(reader, 'probe', '');
    setSetting(writer, 'probe', 'after');
    return [first, getSetting(reader, 'probe', '')];
  });
  assert.deepEqual(seen, ['before', 'before']);
  assert.equal(reader.isTransaction, false, 'the snapshot is released');
  assert.equal(getSetting(reader, 'probe', ''), 'after');

  // A build that fails releases its snapshot too, so the next one sees the database as it is then.
  assert.throws(() => inSnapshot(reader, () => {
    getSetting(reader, 'probe', '');
    throw new Error('the build failed');
  }), /the build failed/);
  assert.equal(reader.isTransaction, false);
  setSetting(writer, 'probe', 'later');
  assert.equal(inSnapshot(reader, () => getSetting(reader, 'probe', '')), 'later');
});
