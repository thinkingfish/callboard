// predict, checked on every sequence of thread and task events up to a bound
// (deterministic simulation, step 1). The generator is test/sim/events.ts and
// the properties are test/sim/predict-props.ts. The bound is 6 events, or
// CALLBOARD_SIM_BOUND (npm run sim:core runs a deeper one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAll, PROPERTIES } from './sim/predict-props.ts';
import { SKIP_RULES } from './sim/events.ts';

const raw = process.env['CALLBOARD_SIM_BOUND'];
const bound = raw ? Number(raw) : 6;
if (!Number.isInteger(bound) || bound < 0) throw new Error(`CALLBOARD_SIM_BOUND is a whole number, not "${raw}"`);

const report = checkAll(bound);

test(`enumerates every sequence up to ${bound} events`, (t) => {
  t.diagnostic(`${report.sequences} sequences in ${report.ms} ms: ${Object.entries(report.byConfig).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  t.diagnostic(`events skipped, by rule: ${Object.entries(report.skipped).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  assert.ok(report.sequences > 0);
  // Every skip rule is one the generator uses.
  for (const rule of Object.keys(SKIP_RULES)) assert.ok(report.skipped[rule as keyof typeof SKIP_RULES] > 0 || bound < 3, `skip rule ${rule} never applied`);
});

for (const prop of PROPERTIES) {
  test(`${prop.name}: ${prop.why}`, () => {
    const v = report.shortest[prop.name];
    assert.equal(v, null, v ? `${report.count[prop.name]} sequences break it; the shortest (${v.config}): ${v.seq}\n${v.detail}` : '');
  });
}
