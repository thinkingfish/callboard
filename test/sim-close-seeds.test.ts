// Seeds that close and reopen the task at any moment (test/sim/closing.ts),
// beside the named scenarios of sim-close.test.ts. Of seeds 2 to 37, these
// two ran to a close and took, between them, every action it adds: reopen, park, abandon, a merge
// by hand, an acknowledgment, an exit of a left session, a turn of a
// session's own, a watcher pass inside a close, and a close by the watcher.
// Seed 129 closes the task while its PR text waits for the advisor, and passes
// go on past the wait's limit.
// npm run sim -- --closing --seeds N explores more.
import { test } from 'node:test';
import { closingFor } from './sim/closing.ts';
import { runSim } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';

for (const seed of [5, 15, 129]) {
  test(`closing seed ${seed}: a close is safe, and every other invariant holds, after every event`, (t) => {
    judge(t, runSim(closingFor(seed)));
  });
}
