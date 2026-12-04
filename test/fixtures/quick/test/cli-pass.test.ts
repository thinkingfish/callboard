import { failingWhen } from './ran.ts';

// Its test is written in ran.ts, as the simulator's seed tests are written in
// test/sim/seeds.ts: a failure must still count against this file's tier.
failingWhen('a CLI file', 'cli', 'RUNNER_FAIL_CLI');
