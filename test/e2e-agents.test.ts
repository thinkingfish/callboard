// callboard agents with the fake harness: the session's row from its
// transcript and process tree, background work in agents, status, and idle
// turns, and a --client view that never shows another client's profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, agentDid, basicInitiative, rows, setup } from './helpers.ts';

test('agents lists a session with its type, state, context, and memory; background work shows in agents and status, and holds the session back from attention while it makes progress; another client sees none of it', async (t) => {
  const e = setup(t);
  const stop = join(e.dir, 'stop-background');
  const work = `while [ ! -e ${stop} ]; do sleep 0.2; done`;
  const prof = e.profile('acme', {
    author: [{ match: 'You are the author', do: [
      { usage: { input: 2, cacheRead: 40000, cacheCreate: 2000, output: 300, model: 'fake-opus', effort: 'high' } },
      { background: work },
    ] }],
  });
  const task = basicInitiative(e, { profileDir: prof });
  const other = e.profile('other');
  e.cb('client', 'set', 'other', '--fake', other);
  e.cb('initiative', 'add', 'oth', '--client', 'other', '--name', 'Other work', '--repo', e.repo);
  e.cb('plan', task, '--template', 'fakepair', '--role', 'author');
  e.cb('start', task);
  const author = `${task}.author`;
  // Its turn's end, not only idle: SessionStart alone reads as idle before the briefing's turn begins.
  await e.tickUntil('the author idle after its reply', () => agentDid(prof, 'turn-end', { role: 'author' }) >= 1
    && rows<{ state: string }>(e, 'SELECT state FROM participants WHERE id = ?', author)[0]?.state === 'idle');
  // The watcher reads a transcript at most every 30 s on its clock: the next read takes in the reply.
  advance(e, 31_000);
  e.cb('tick');

  const out = e.cb('agents');
  assert.match(out, new RegExp(`${author.replaceAll('.', '\\.')} {2}\\S+ \\(author\\)`));
  assert.match(out, /type {5}fake · fake-opus · effort high · \S*profile-acme/);
  assert.match(out, /state {4}running\/idle · waiting on background work: while \[ ! -e .*, \d+s · since /);
  assert.match(out, /context {2}█{2}░{8} 42k of 200k \(assumed\) \(21%\) · 42k tokens used in the session/);
  assert.match(out, /age {6}launched \d+s ago · last active \d+s ago · memory [\d.]+ [KMG]iB/);
  assert.match(out, /profile-acme \(fake; client acme\) · 1 running\n {4}measured by Callboard, not the provider's quota \(the test harness reports none\)\n {4}last 5 hours: Callboard's sessions used 42k tokens \(demo\.1 42k\)/);
  assert.match(out, /profile-other \(fake; client other\) · 0 running/, 'the full view shows every client');
  assert.match(e.cb('status'), /fake · running\/idle · waiting on background work: while \[ ! -e /);

  // A --client view shows that client's profiles only.
  const scoped = e.cb('agents', '--client', 'other');
  assert.doesNotMatch(scoped, /profile-acme|demo\.1/);
  assert.match(scoped, /No running sessions\./);
  assert.match(scoped, /profile-other \(fake; client other\)/);
  assert.match(e.cb('agents', '--client', 'acme', '--state', 'idle'), /demo\.1\.author/, 'idle includes idle on background work');
  assert.doesNotMatch(e.cb('agents', '--client', 'acme', '--state', 'working'), /demo\.1\.author/);
  assert.match(e.cbRaw({}, 'agents', '--sort', 'size').out, /--sort takes task, state, profile, context, age/);

  // usage: the reply's tokens, attributed to the task, role, and phase; its model has no price until you give it one.
  const use = e.cb('usage', '--by', 'phase', '--by', 'role');
  assert.match(use, /by phase, then role\nCosts are estimates from list prices per token class, not a bill/);
  assert.match(use, /\n {2}total +— +no price +1 +42k\n {2}implementation +— +no price +1 +42k\n {4}author +— +no price +1 +42k\n/);
  assert.match(use, /No price for fake-opus: their tokens show, with no cost/);
  assert.match(e.cbRaw({}, 'config', 'set', 'price', 'fake-opus', 'inputs=4').out, /config set price: "inputs=4": a price is one of input, cache-read/);
  assert.match(e.cb('config', 'set', 'price', 'fake-opus', 'input=4', 'cache-read=0.2', 'cache-write-1h=8', 'output=20'),
    /callboard usage estimates fake-opus at input \$4 · cache read \$0\.2 · cache write 1h \$8 · output \$20 per million tokens/);
  assert.match(e.cb('config', 'show'), /\nprice fake-opus: input \$4 · cache read \$0\.2 · cache write 1h \$8 · output \$20 per million tokens \(set by you on \d{4}-\d\d-\d\d\)/);
  // The reply: 2 input, 40000 cache read, 2000 cache writes (1-hour in a session), 300 output.
  assert.match(e.cb('usage', '--by', 'model'), /\n {2}fake-opus +100% +~\$0\.03 +1 +42k +cache write 1h 53% · cache read 27% · output 20% · input <1%/);
  const json = JSON.parse(e.cb('usage', '--by', 'task', '--per', 'day', '--json')) as { estimate: boolean; total: { cost: number; calls: number }; rows: { keys: string[] }[] };
  assert.equal(json.estimate, true);
  assert.equal(Math.round(json.total.cost * 1e6), 30008);
  assert.deepEqual(json.rows.map((r) => r.keys.length), [1, 2], 'a day, then the task in it');
  // The pivot: token class across, filtered, in tokens.
  assert.match(e.cb('usage', '--rows', 'role', '--cols', 'class', '--measure', 'tokens', '--where', 'harness=fake'),
    /^Use in tokens · everything recorded · by role · across class · where harness=fake\n\n {10}input +cache-read +cache-write-1h +output +total\n {2}total +2 +40k +2k +300 +42k\n {2}author +2 +40k +2k +300 +42k\n$/);
  assert.match(e.cb('usage', '--rows', 'role', '--where', 'harness=codex'), /\n {2}No calls recorded in this range\./);
  const csv = e.cb('usage', 'export', '--csv').split('\n').filter(Boolean);
  assert.equal(csv[0], 'at,call,task,initiative,client,role,agent,profile,harness,model,template,phase,subagent,turn,prompt,round,skills,day,week,class,tokens,est_cost_usd');
  assert.equal(csv.length, 1 + 4, 'one row per class the reply used');
  assert.match(csv.find((l) => l.includes(',output,'))!, /,demo\.1,demo,acme,author,[^,]+,[^,]+,fake,fake-opus,[^,]*,implementation,main session,demo\.1\.author#1,launch,none,,\d{4}-\d\d-\d\d,\d{4}-\d\d-\d\d,output,300,0\.006$/);
  // Coverage: the author's turn invoked no skill, and --list-missing names it.
  assert.match(e.cb('usage', '--measure', 'coverage', '--rows', 'role,phase', '--where', 'skill=pr-guide'),
    /^Skill coverage of pr-guide [\s\S]*\n {2}author +0% +0 of 1\n {4}implementation +0% +0 of 1/m);
  assert.match(e.cb('usage', '--list-missing', 'pr-guide'), /Turns that did not invoke pr-guide · everything recorded: 1 of 1\n\n {2}task +role +phase +round +prompt +started +ended +turn\n {2}demo\.1 +author +implementation +none +launch /);
  assert.match(e.cbRaw({}, 'usage', '--measure', 'coverage').out, /coverage needs a skill: put skill in the rows or columns/);
  assert.match(e.cbRaw({}, 'usage', '--measure', 'coverage', '--rows', 'model', '--where', 'skill=x').out, /coverage counts turns, which have no model/);
  assert.match(e.cbRaw({}, 'usage', '--cols', 'size').out, /--cols takes task, initiative/);
  assert.match(e.cbRaw({}, 'usage', '--where', 'size=3').out, /"size" is not a dimension/);
  assert.match(e.cbRaw({}, 'usage', 'export').out, /usage: usage export --csv\|--json/);
  assert.match(e.cb('config', 'unset', 'price', 'fake-opus'), /fake-opus has no price: callboard usage shows its tokens with no cost/);
  assert.match(e.cbRaw({}, 'usage', '--by', 'size').out, /--by takes task, initiative, client, role, agent, profile, harness, model, template, phase, subagent/);
  assert.match(e.cbRaw({}, 'usage', '--since', 'last week').out, /"last week" is not a time/);
  assert.match(e.cb('usage', '--client', 'other'), /client other · by task\n.*\n\n {2}No calls recorded in this range\./);

  // Idle on its turn while that work runs: waiting, not listed for the developer.
  const waiting = e.cb('attention');
  assert.match(waiting, /\nWaiting on work they started \(1\)\n- {2}Initiative demo · demo\.1 .*fake-author, idle on its turn since \S+\n {3}waiting on background work: while \[ ! -e /);
  assert.match(e.cb('status'), /\n {4}Waiting fake-author, idle on its turn since \S+, is waiting on background work: while \[ ! -e /);
  // A sleep loop uses next to no CPU time: past idle-after with no progress the watcher saw, it may be hung, and is listed.
  advance(e, 31 * 60_000);
  const att = e.cb('attention');
  assert.doesNotMatch(att, /Waiting on work they started/);
  assert.match(att, /\[stopped\] Initiative demo · demo\.1/);

  // The work ends: plain idle again.
  writeFileSync(stop, '');
  await e.tickUntil('the background command to end', () => !/waiting on background work/.test(e.cb('status')));
  // Its briefing asked for a submission and none came: listed as stopped without a signal, not as an idle turn.
  const after = e.cb('attention');
  // The clock moves on past the stop: near midnight it is another day, and the time shows its date.
  assert.match(after, /\[stopped\] Initiative demo · demo\.1[\s\S]*stopped on its turn at (?:\d{4}-\d\d-\d\d )?\d\d:\d\d after Callboard's briefing, with no submission/);
  assert.doesNotMatch(after, /has been idle on its turn/);
  assert.ok(existsSync(stop));
});
