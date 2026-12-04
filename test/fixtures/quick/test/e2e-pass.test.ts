import { test } from 'node:test';
import { ran } from './ran.ts';

test('an end-to-end file that passes', () => ran('e2e-pass'));
