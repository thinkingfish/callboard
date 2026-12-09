// callboard agents with the fake harness: the session's row from its
// transcript and process tree, background work in agents, status, and idle
// turns, and a --workspace view that never shows another workspace's profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, agentDid, basicInitiative, rows, setup } from './helpers.ts';

test('agents lists a session with its type, state, context, and memory; background work shows in agents and status, and holds the session back from attention while it makes progress; another workspace sees none of it', async (t) => {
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
  e.cb('workspace', 'set', 'other', '--fake', other);
  e.cb('initiative', 'add', 'oth', '--workspace', 'other', '--name', 'Other work', '--repo', e.repo);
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
  assert.match(out, /profile-acme \(fake; workspace acme\) · 1 running\n {4}measured by Callboard, not the provider's quota \(the test harness reports none\)\n {4}last 5 hours: Callboard's sessions used 42k tokens \(demo\.1 42k\)/);
  assert.match(out, /profile-other \(fake; workspace other\) · 0 running/, 'the full view shows every workspace');
  assert.match(e.cb('status'), /fake · running\/idle · waiting on background work: while \[ ! -e /);

  // A --workspace view shows that workspace's profiles only.
  const scoped = e.cb('agents', '--workspace', 'other');
  assert.doesNotMatch(scoped, /profile-acme|demo\.1/);
  assert.match(scoped, /No running sessions\./);
  assert.match(scoped, /profile-other \(fake; workspace other\)/);
  assert.match(e.cb('agents', '--workspace', 'acme', '--state', 'idle'), /demo\.1\.author/, 'idle includes idle on background work');
  assert.doesNotMatch(e.cb('agents', '--workspace', 'acme', '--state', 'working'), /demo\.1\.author/);
  assert.match(e.cbRaw({}, 'agents', '--sort', 'size').out, /--sort takes task, state, profile, context, age/);

  // usage: the reply's tokens, read from the session's transcript, attributed to the task, role, and phase, and costed once priced.
  // The pivot, the export, and coverage are usage.test.ts's; the command's refusals, cli-usage.test.ts's.
  const use = e.cb('usage', '--by', 'phase', '--by', 'role');
  assert.match(use, /\nTotal: no price · 1 call · 42k tokens\nBy profile: \S+profile-acme no price\n─+\n +share .*\n {2}implementation +— +no price +1 +42k\n {4}author +— +no price +1 +42k\n/);
  assert.match(e.cb('config', 'set', 'price', 'fake-opus', 'input=4', 'cache-read=0.2', 'cache-write-1h=8', 'output=20'),
    /callboard usage estimates fake-opus at input \$4 · cache read \$0\.2 · cache write 1h \$8 · output \$20 per million tokens/);
  // The reply: 2 input, 40000 cache read, 2000 cache writes (1-hour in a session), 300 output.
  assert.match(e.cb('config', 'show'), /\nprice fake-opus: input \$4 · cache read \$0\.2 · cache write 1h \$8 · output \$20 per million tokens \(set by you on \d{4}-\d\d-\d\d\)/);
  assert.match(e.cb('usage', '--by', 'model'), /\n {2}fake-opus +100% +~\$0\.03 +1 +42k +cache write 1h 53% · cache read 27% · output 20% · input <1%/);
  const csv = e.cb('usage', 'export', '--csv').split('\n').filter(Boolean);
  assert.equal(csv.length, 1 + 4, 'a header, then one row per class the reply used');
  assert.match(e.cb('config', 'unset', 'price', 'fake-opus'), /fake-opus has no price: callboard usage shows its tokens with no cost/);
  assert.match(e.cb('usage', '--workspace', 'other'), /workspace other · by task\n.*\n\n {2}No calls recorded in this range\./);

  // Idle on its turn while that work runs: waiting, not listed for the developer.
  // A run that crosses midnight since the session went idle shows the time with its date.
  const waiting = e.cb('attention');
  // Attention gives it one line; status lists it, and says the sleep loop only polls.
  assert.match(waiting, /\n1 session waits on its own work: see callboard status/);
  assert.doesNotMatch(waiting, /while \[ ! -e /);
  assert.match(e.cb('status'), /\n {4}Waiting fake-author, idle on its turn since (?:\d{4}-\d\d-\d\d )?\d\d:\d\d, is waiting on background work: while \[ ! -e .* \(polling\), /);
  // A sleep loop only polls, which is no progress: past idle-after, it may wait for what never comes, and is listed.
  advance(e, 31 * 60_000);
  const att = e.cb('attention');
  assert.doesNotMatch(att, /waits on its own work/);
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
