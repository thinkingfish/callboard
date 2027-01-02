// One whole run with silence in npm test (test/sim/silence.ts), run twice:
// the processes that stand in for slow calls are real, and may not decide
// anything. Its tmux stops, and the watcher looks for it in two wrong places;
// its GitHub acts on a call that had died. npm run sim -- --silence explores
// more, and the scenarios are in test/sim-silence.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFor, runSim } from './sim/scheduler.ts';
import { judge } from './sim/seeds.ts';
import { withSilence } from './sim/silence.ts';

test('silence seed 11: every rule holds after every event, and the log replays as the same run', (t) => {
  const cfg = withSilence(configFor(11));
  const a = runSim(cfg);
  judge(t, a);
  for (const k of ['tmux-stopped', 'tmux-late', 'tmux-nowhere', 'tmux-elsewhere', 'github-gone']) assert.ok(a.kinds[`sim:${k}`], `no ${k}`);
  const b = runSim(cfg, { replay: a.log });
  assert.deepEqual([b.log, b.kinds, b.outcome], [a.log, a.kinds, a.outcome]);
});
