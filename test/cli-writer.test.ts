// The writer's commands as its session runs them outside a lane, where the
// command checks the request itself before it is spooled: what only origin
// can say does not stop one while origin cannot be reached.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.ts';
import { addIdea, labelIdea } from '../src/ideas.ts';
import { run } from '../src/store.ts';
import { githubRead, gotNoAnswer } from '../src/github.ts';
import { collectIdeas, ensureWriter } from '../src/writer.ts';
import { REASON_LIMIT } from '../src/core/writer.ts';
import { advance, basicInitiative, rows, setup } from './helpers.ts';

test('writer task --branch goes to the spool while origin cannot be reached, and the pass waits for origin; a branch known to be taken is refused at once', async (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'writer.harness', 'fake');
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    labelIdea(db, addIdea(db, 'acme', { title: 'Explain the setup', initiative: 'demo' }), ['docs']);
    collectIdeas(db, 'acme');
    const p = ensureWriter(db, 'acme');
    const at = '2026-12-01T09:00:00.000Z';
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, requested_at, started_at) VALUES (901, ?, 'confirmed', 'r1', ?, ?)", p.id, at, at);
    run(db, "UPDATE writer_inputs SET status = 'working', started_at = ?, launch_id = 901 WHERE id = 1", at);
    run(db, 'INSERT INTO writer_sessions (launch_id, input_id) VALUES (901, 1)');
  } finally {
    db.close();
  }
  // origin has both branches; only the first was ever fetched.
  const origin = join(e.dir, 'writer-origin.git');
  e.git('init', '-q', '--bare', origin);
  if (e.git('remote').split('\n').includes('origin')) e.git('remote', 'remove', 'origin');
  e.git('remote', 'add', 'origin', origin);
  for (const b of ['docs/fetched', 'docs/unfetched']) e.git('push', '-q', 'origin', `main:refs/heads/${b}`);
  e.git('update-ref', '-d', 'refs/remotes/origin/docs/unfetched');
  const down = join(e.dir, 'upload-pack-down');
  writeFileSync(down, "#!/bin/sh\necho 'ssh: connect to host github.com port 22: Connection timed out' >&2\nexit 1\n");
  chmodSync(down, 0o755);
  e.git('config', 'remote.origin.uploadpack', down);
  const brief = join(e.dir, 'brief.md');
  writeFileSync(brief, '# Explain the setup\n\nSay how to install it.\n');
  const task = (branch: string) => e.cbRaw({ CALLBOARD_PARTICIPANT: 'writer-acme.writer', CALLBOARD_TASK: 'writer-acme', CALLBOARD_LAUNCH: '901' },
    'writer', 'task', 'W1', '--brief-file', brief, '--repo', e.repo, '--reader', 'a new user who installs it', '--branch', branch);
  const refused = () => rows<{ reason: string }>(e, 'SELECT reason FROM rejected_signals').map((r) => r.reason);
  const waits = () => rows(e, "SELECT 1 FROM settings WHERE key LIKE 'signal-waits:%'").length;

  const known = task('docs/fetched');
  assert.equal(known.status, 2, known.out);
  assert.match(known.out, /--branch docs\/fetched exists already/);

  // An origin that says nothing at all: the command's own time limit, 15 seconds, ends the question.
  const silent = join(e.dir, 'upload-pack-silent');
  writeFileSync(silent, '#!/bin/sh\nexec sleep 16\n');
  chmodSync(silent, 0o755);
  e.git('config', 'remote.origin.uploadpack', silent);
  const timedOut = task('docs/unfetched');
  assert.equal(timedOut.status, 0, timedOut.out);
  assert.match(timedOut.out, /origin has not said whether it has the branch docs\/unfetched.*10 minutes at most/s);
  for (const f of readdirSync(join(e.home, 'spool'))) rmSync(join(e.home, 'spool', f), { recursive: true });
  e.git('config', 'remote.origin.uploadpack', down);

  const r = task('docs/unfetched');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /origin has not said whether it has the branch docs\/unfetched.*waits/s);
  await e.tickUntil('the signal waits for origin', () => waits() === 1);
  assert.deepEqual(refused(), []);
  e.git('config', '--unset', 'remote.origin.uploadpack');
  advance(e, 1000);
  await e.tickUntil("origin's answer", () => waits() === 0);
  assert.match(refused().join('\n'), /--branch docs\/unfetched exists already/);
});

test('writer close refuses a reason that is too long itself, and sends nothing; one at the limit is sent (I512)', (t) => {
  const e = setup(t);
  basicInitiative(e, { profileDir: e.profile('acme') });
  e.cb('pref', 'set', '--workspace', 'acme', 'writer.harness', 'fake');
  const db = openDb(join(e.home, 'callboard.db'));
  try {
    ensureWriter(db, 'acme');
  } finally {
    db.close();
  }
  const spool = () => (existsSync(join(e.home, 'spool')) ? readdirSync(join(e.home, 'spool')).filter((f) => f.endsWith('.json')) : []);
  const close = (because: string) => e.cbRaw({ CALLBOARD_PARTICIPANT: 'writer-acme.writer', CALLBOARD_TASK: 'writer-acme', CALLBOARD_LAUNCH: '901' }, 'writer', 'close', 'W1', '--because', because);
  const long = close('x'.repeat(REASON_LIMIT + 1));
  assert.equal(long.status, 2, long.out);
  assert.match(long.out, new RegExp(`the reason is ${REASON_LIMIT + 1} characters; the limit is ${REASON_LIMIT}\\. Shorten it`));
  assert.deepEqual(spool(), []);
  // Counted as it is kept: on one line.
  const atLimit = close(`  ${'x'.repeat(REASON_LIMIT - 2)}  \n y `);
  assert.equal(atLimit.status, 0, atLimit.out);
  assert.equal(spool().length, 1);
});

test('a read that runs out of time outside a pass got no answer, whether or not it said anything first', () => {
  for (const script of ['exec sleep 5', 'echo "warning: slow" >&2; exec sleep 5']) {
    assert.throws(() => githubRead({ file: 'sh', args: ['-c', script], limitMs: 1000 }), (e: Error) => {
      assert.equal(e.message, 'sh did not answer in 1 seconds');
      return gotNoAnswer(e);
    });
  }
});
