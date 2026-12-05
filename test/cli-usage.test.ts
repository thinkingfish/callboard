// callboard usage's own argument checks, with no session: what the CLI
// refuses before any report runs. The report, the pivot, and the export are
// usage.test.ts's; a session's tokens reaching them is e2e-agents.test.ts's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup } from './helpers.ts';

test('usage refuses an export with no format, an unknown dimension, a coverage with no skill or by model, and a time it cannot read; config refuses an unknown price class', (t) => {
  const e = setup(t);
  const refused = (...args: string[]) => {
    const r = e.cbRaw({}, ...args);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.out}`);
    return r.out;
  };
  assert.match(refused('usage', 'export'), /usage: usage export --csv\|--json/);
  assert.match(refused('usage', '--cols', 'size'), /--cols takes task, initiative/);
  assert.match(refused('usage', '--by', 'size'), /--by takes task, initiative, workspace, role, agent, profile, harness, model, template, phase, subagent/);
  assert.match(refused('usage', '--where', 'size=3'), /"size" is not a dimension/);
  assert.match(refused('usage', '--measure', 'coverage'), /coverage needs a skill: put skill in the rows or columns/);
  assert.match(refused('usage', '--measure', 'coverage', '--rows', 'model', '--where', 'skill=x'), /coverage counts turns, which have no model/);
  assert.match(refused('usage', '--since', 'last week'), /"last week" is not a time/);
  assert.match(refused('config', 'set', 'price', 'fake-opus', 'inputs=4'), /config set price: "inputs=4": a price is one of input, cache-read/);
  // With a format, the export runs: a header and no rows.
  assert.equal(e.cb('usage', 'export', '--csv').split('\n')[0], 'at,call,task,initiative,workspace,role,agent,profile,harness,model,template,phase,subagent,turn,prompt,round,skills,day,week,class,tokens,est_cost_usd');
});
