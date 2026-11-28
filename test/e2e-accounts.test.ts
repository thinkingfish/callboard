// Walkthrough 8, simulated: three contexts, a removed session, a same-named impostor.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { AUTHOR_STD, rows, setup, type Env } from './helpers.ts';

const envs: Env[] = [];
after(() => envs.forEach((e) => e.cleanup()));

test('contexts stay visible after a session disappears; a same-named session gets no client handoff', () => {
  const e = setup();
  envs.push(e);
  const reviewerAsks = [{ match: 'Review request', do: [{ ask: 'Which retry budget does the client want?' }] }];
  const own = e.profile('own', { author: AUTHOR_STD, reviewer: reviewerAsks });
  const acme = e.profile('acme', { author: AUTHOR_STD, reviewer: reviewerAsks });
  const bolt = e.profile('bolt', { author: AUTHOR_STD, reviewer: reviewerAsks });
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  for (const [client, prof] of [['own', own], ['acme', acme], ['bolt', bolt]] as const) {
    e.cb('client', 'set', client, '--fake', prof);
    e.cb('initiative', 'add', client, '--client', client, '--name', `Work for ${client}`, '--goal', `Goal ${client}`, '--repo', e.repo);
    e.cb('task', 'add', client, '--repo', e.repo, '--branch', `feat/${client}`);
    e.cb('plan', `${client}.1`, '--template', 'fakepair');
    e.cb('delivery', 'on', client);
    e.cb('start', `${client}.1`);
  }
  e.tickUntil(() => rows(e, "SELECT 1 FROM questions WHERE status = 'open'").length === 3, 60000);
  const status = e.cb('status');
  for (const c of ['own', 'acme', 'bolt']) assert.match(status, new RegExp(`Work for ${c}`));
  assert.equal((e.cb('attention').match(/\[decision\]/g) ?? []).length, 3);

  // Remove the acme sessions and run Callboard from a shell pointed at another login.
  const acmeSessions = e.sessions().filter((s) => s.includes('-acme-'));
  for (const s of acmeSessions) execFileSync('tmux', ['kill-session', '-t', `=${s}`]);
  const r = e.cbRaw({ CLAUDE_CONFIG_DIR: own, CODEX_HOME: own, FAKE_PROFILE: own }, 'tick');
  assert.equal(r.status, 0);
  const after = e.cb('status', '--client', 'acme');
  assert.match(after, /offline\/exited, seen \d+s ago/);
  assert.match(e.cb('attention'), /\[decision\][^\n]*acme\.1/);

  // A different session reuses the acme reviewer's tmux name.
  const reviewerRef = acmeSessions.find((s) => s.includes('reviewer'))!;
  execFileSync('tmux', ['new-session', '-d', '-s', reviewerRef, 'sleep', '300']);
  const qid = rows<{ id: number }>(e, "SELECT id FROM questions WHERE task_id = 'acme.1'")[0]!.id;
  e.cb('answer', `Q${qid}`, 'Per operation.');
  for (let i = 0; i < 3; i++) e.cb('tick');
  const h = rows<{ status: string; hold_reason: string }>(e, "SELECT status, hold_reason FROM handoffs WHERE kind = 'answer'");
  assert.equal(h.length, 1);
  assert.equal(h[0]!.status, 'pending');
  assert.match(h[0]!.hold_reason, /offline/);
  assert.equal(rows(e, "SELECT 1 FROM participants WHERE id = 'acme.1.reviewer' AND status = 'running'").length, 0);
});
