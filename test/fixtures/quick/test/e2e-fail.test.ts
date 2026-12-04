import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ran } from './ran.ts';

test('an end-to-end file that fails', async () => {
  await ran('e2e-fail');
  assert.fail('this file fails on purpose');
});
