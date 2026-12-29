// The pause points of src/faults.ts, in one process: a test sets a hook that
// runs at the point, instead of the files a spawned command waits on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onPausePoint, pausePoint } from '../src/faults.ts';

test('a hook set on the pause points runs at each, until it is taken away', () => {
  const at: string[] = [];
  onPausePoint((p) => at.push(p));
  try {
    pausePoint('close-checked');
    assert.deepEqual(at, ['close-checked']);
  } finally {
    onPausePoint(null);
  }
  pausePoint('close-checked');
  assert.deepEqual(at, ['close-checked'], 'no hook, no wait, nothing done');
});
