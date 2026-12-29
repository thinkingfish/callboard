import { failingWhen } from '../../quick/test/ran.ts';

failingWhen('a unit test that needs no socket', 'unit', 'RUNNER_FAIL_UNIT');
