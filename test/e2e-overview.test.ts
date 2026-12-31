// A stack's overview through real sessions of the fake harness: one starts for
// it once the plan is still, or one on standby takes it, and what it hands in
// is what the developer reads (docs/journal/2026-12-30-stack-briefings.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { advance, basicInitiative, rows, setup, type Env } from './helpers.ts';
import { page } from './overviews.ts';

const WRITE = {
  match: 'Write the overview O\\d+ of the stack', do: [
    { write: { file: '{overview-file}', text: page(['demo.1', 'demo.2']) } },
    { cb: ['stack', 'submit', '--from', '{reading}', '--why', 'It is the first.', '--file', '{overview-file}'] },
  ],
};
const KEEP = { match: 'Check the overview O\\d+ of the stack', do: [{ cb: ['stack', 'same', '--from', '{reading}'] }] };

function plannedStack(e: Env, standby: '0' | '1', rules: unknown[] = [WRITE, KEEP]): void {
  const prof = e.profile('acme');
  writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify(rules));
  basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'fake');
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.standby', standby);
  e.cb('task', 'add', 'demo', '--repo', e.repo, '--branch', 'feat/two', '--title', 'Second task', '--brief', 'Go on.', '--after', 'demo.1');
}

const versions = (e: Env) => rows<{ n: number; written_by: string }>(e, 'SELECT n, written_by FROM overview_versions');
const answered = (e: Env) => rows(e, "SELECT 1 FROM events WHERE kind = 'overview-answered'").length;
const launches = (e: Env) => rows<{ participant_id: string }>(e, "SELECT participant_id FROM launches WHERE participant_id LIKE 'advisor-acme%.advisor' ORDER BY id").map((l) => l.participant_id);

test('a session starts for the overview of a planned stack, writes it, and goes over it again when the developer asks', async (t) => {
  const e = setup(t);
  plannedStack(e, '0');
  e.cb('tick');
  assert.equal(launches(e).length, 0);
  advance(e, 11 * 60_000);
  await e.tickUntil('the overview written', () => versions(e).length === 1);
  assert.equal(launches(e).length, 1);
  assert.match(e.cb('stack', 'show', 'demo.2'), /Overview O1, version 1, written .* by fake-advisor\.[\s\S]*Work that builds on other work starts/);
  e.cb('stack', 'ask', 'demo.2');
  await e.tickUntil('its second answer', () => answered(e) === 2);
  assert.equal(versions(e).length, 1, 'it still holds');
});

test('a session on standby takes the overview, with none started for it', async (t) => {
  const e = setup(t);
  plannedStack(e, '1');
  // Nobody is on standby until the workspace's advisor has had work: a question about an idea.
  e.cb('idea', 'add', 'Later', '--workspace', 'acme');
  e.cb('advisor', 'consult', 'idea:I1', 'Why?');
  const standby = () => rows<{ participant: string }>(e, "SELECT participant FROM advisor_sessions WHERE item = 'standby' AND launch_id IS NOT NULL")[0]?.participant;
  await e.tickUntil('a session on standby', () => /1 on standby/.test(e.cb('advisor', 'status', '--workspace', 'acme')) && !!standby());
  const waiting = standby()!;
  advance(e, 11 * 60_000);
  await e.tickUntil('the overview written', () => versions(e).length === 1);
  assert.equal(versions(e)[0]!.written_by, waiting);
  assert.equal(launches(e).filter((p) => p === waiting).length, 1);
});

test("a question on the task an overview's session reads is answered while that session is still at the overview", async (t) => {
  const e = setup(t);
  // The gate never opens: whatever waited for the overview would wait for good.
  plannedStack(e, '0', [
    { match: 'Write the overview O\\d+ of the stack', do: [{ gate: 'never' }] },
    { match: 'about the brief of task demo\\.1|\\(question C1\\)', do: [{ cb: ['advisor', 'reply', 'C1', 'Because the plan says so.'] }] },
  ]);
  e.cb('tick');
  advance(e, 11 * 60_000);
  await e.tickUntil("the session at the overview", () => rows(e, "SELECT 1 FROM handoffs WHERE kind = 'advisor-overview' AND status = 'sent'").length === 1);
  e.cb('advisor', 'consult', 'brief:demo.1', 'Why?');
  await e.tickUntil('the answer', () => rows(e, "SELECT 1 FROM advisor_consults WHERE status = 'answered'").length === 1);
  assert.equal(versions(e).length, 0);
  assert.equal(launches(e).length >= 2, true, 'a fresh session took the question');
});
