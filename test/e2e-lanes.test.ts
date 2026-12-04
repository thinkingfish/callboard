// Agent lanes with live sessions: the briefings and prompts one workspace's
// sessions get never mention another workspace. Two workspaces, iop and customer,
// with the fake harness in tmux. The rest of the lanes, with no session, is
// in test/cli-lanes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, ROOT, rows, setup, type Cleanup, type Env } from './helpers.ts';

const CUST = { CALLBOARD_PARTICIPANT: 'custwork.1.author', CALLBOARD_TASK: 'custwork.1', CALLBOARD_LAUNCH: '2' };

/** Two workspaces: iop (initiative iopwork) and customer (initiative custwork, in its own repo). */
function twoWorkspaces(t: Cleanup): { e: Env; custRepo: string; custProfile: string; iopProfile: string } {
  const e = setup(t);
  const custRepo = join(e.dir, 'customer-repo');
  mkdirSync(custRepo);
  const git = (...a: string[]) => execFileSync('git', a, { cwd: custRepo, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.invalid');
  git('config', 'user.name', 'T');
  writeFileSync(join(custRepo, 'spec.md'), 'spec\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  execFileSync('bash', [join(ROOT, 'bridge', 'install.sh')], { cwd: custRepo, stdio: 'pipe' });
  const iopProfile = e.profile('iop', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const custProfile = e.profile('customer');
  e.cb('workspace', 'set', 'iop', '--fake', iopProfile);
  e.cb('workspace', 'set', 'customer', '--fake', custProfile);
  e.cb('initiative', 'add', 'iopwork', '--workspace', 'iop', '--name', 'Iop Work', '--goal', 'iop goal', '--repo', e.repo, '--delivery', 'off');
  e.cb('initiative', 'add', 'custwork', '--workspace', 'customer', '--name', 'Customer Initiative', '--goal', 'CUST-GOAL', '--repo', custRepo, '--delivery', 'off');
  e.cb('task', 'add', 'iopwork', '--repo', e.repo, '--branch', 'feat/iop', '--title', 'Iop task', '--brief', 'Write the draft.');
  e.cb('task', 'add', 'custwork', '--repo', custRepo, '--branch', 'feat/cust-secret', '--title', 'CUST-TITLE', '--brief', 'CUST-BRIEF');
  e.cb('template', 'set', 'fakepair', '--author', 'fake', '--reviewer', 'fake');
  e.cb('plan', 'iopwork.1', '--template', 'fakepair');
  e.cb('plan', 'custwork.1', '--template', 'fakepair');
  e.cb('pref', 'set', '--workspace', 'customer', 'notes', 'CUST-PREF');
  e.cb('pref', 'set', '--initiative', 'custwork', 'commit.trailer', 'CUST-TRAILER');
  return { e, custRepo, custProfile, iopProfile };
}

/** Identifiers of customer's work that no iop session may see. */
function customerIds(custRepo: string, custProfile: string): RegExp[] {
  const lit = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return [/customer/i, /custwork/, /CUST-/, /cust-secret/, /cust-derived/, lit(custRepo), lit(custProfile)];
}

/** Every prompt the fake harness recorded under a profile. */
function prompts(profile: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, f.name);
      if (f.isDirectory()) walk(p);
      else if (f.name.endsWith('.jsonl')) {
        for (const l of readFileSync(p, 'utf8').split('\n').filter(Boolean)) out.push((JSON.parse(l) as { prompt: string }).prompt);
      }
    }
  };
  walk(join(profile, 'projects'));
  return out;
}

test('briefings and prompts to one workspace\'s sessions never mention another workspace', async (t) => {
  const { e, custRepo, custProfile, iopProfile } = twoWorkspaces(t);
  assert.equal(e.cbRaw(CUST, 'ask', '--task', 'custwork.1', 'CUST-QUESTION?').status, 0);
  e.cb('delivery', 'on', 'iopwork');
  e.cb('start', 'iopwork.1');
  await e.tickUntil('convergence of iopwork.1', () => rows(e, "SELECT 1 FROM predictions WHERE task_id = 'iopwork.1' AND next = 'converged'").length > 0);
  const got = prompts(iopProfile);
  assert.ok(got.filter((p) => /^\[callboard launch L\d+\]\nYou are the/.test(p)).length === 2, 'both briefings were recorded');
  assert.ok(got.some((p) => p.startsWith('[callboard handoff H')), 'handoff prompts were recorded');
  for (const p of got) for (const id of customerIds(custRepo, custProfile)) assert.doesNotMatch(p, id);
  // What Callboard stored as sent says the same.
  for (const h of rows<{ prompt: string }>(e, "SELECT prompt FROM handoffs WHERE task_id = 'iopwork.1'")) {
    for (const id of customerIds(custRepo, custProfile)) assert.doesNotMatch(h.prompt, id);
  }
});
