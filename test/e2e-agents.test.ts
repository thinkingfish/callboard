// callboard agents with the fake harness: the session's row from its
// transcript and process tree, background work in agents, status, and idle
// turns, and a --client view that never shows another client's profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, rows, setup } from './helpers.ts';

test('agents lists a session with its type, state, context, and memory; background work shows in agents, status, and idle turns; another client sees none of it', (t) => {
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
  e.tickUntil(() => rows<{ state: string }>(e, 'SELECT state FROM participants WHERE id = ?', author)[0]?.state === 'idle');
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

  // Idle past idle-after: listed, as waiting on that work.
  advance(e, 31 * 60_000);
  const att = e.cb('attention');
  assert.match(att, /has been idle on its turn since \S+, waiting on background work: while \[ ! -e .*\. It goes on once that finishes, so it may not be stuck/);

  // The work ends: plain idle again.
  writeFileSync(stop, '');
  const end = Date.now() + 10_000;
  while (/waiting on background work/.test(e.cb('status')) && Date.now() < end) e.cb('tick');
  assert.doesNotMatch(e.cb('status'), /waiting on background work/);
  assert.match(e.cb('attention'), /has been idle on its turn since \S+ with no new round or signal/);
  assert.ok(existsSync(stop));
});
