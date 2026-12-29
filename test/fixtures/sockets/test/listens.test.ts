import { test } from 'node:test';
import { noSockets } from '../../../sockets.ts';
import { ran } from '../../quick/test/ran.ts';

test('a test beside it that needs no socket', () => ran('beside'));

test('a test that needs a socket', async (t) => {
  if (noSockets(t)) return;
  await ran('listens');
});
