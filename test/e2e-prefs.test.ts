// Developer preferences reach sessions: in the briefing at launch, and a
// change made after launch with each session's next handoff, once. Another
// workspace's preferences never appear. Fake harness in tmux.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUTHOR_STD, REVIEWER_STD, basicInitiative, rows, setup } from './helpers.ts';


/** Every prompt the fake harness recorded under a profile, in order per session. */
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

test('briefings carry the preferences; a later change rides each session\'s next handoff once; other workspaces\' never appear', async (t) => {
  const e = setup(t);
  const prof = e.profile('acme', { author: AUTHOR_STD, reviewer: REVIEWER_STD });
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('workspace', 'set', 'other', '--fake', e.profile('other'));
  e.cb('pref', 'set', 'skills.pr-body', 'pr-guide');
  e.cb('pref', 'set', '--workspace', 'acme', 'commit.trailer', 'Co-Authored-By: T <t@example.invalid>');
  e.cb('pref', 'set', '--workspace', 'other', 'notes', 'OTHER-WORKSPACE-ONLY');

  // Agents cannot change preferences, and the refusal changes nothing.
  const refused = e.cbRaw({ CALLBOARD_PARTICIPANT: `${task}.author` }, 'pref', 'set', 'push.policy', 'allowed');
  assert.equal(refused.status, 2);
  assert.match(refused.out, /pref set: this is the developer's action; raise it with callboard ask --task demo\.1/);
  assert.match(e.cb('pref', 'show'), /push\.policy\s+ask\s+\(default\)/);

  // Shadow first, so the sessions start and the author submits before anything is delivered.
  e.cb('plan', task, '--template', 'fakepair');
  e.cb('start', task);
  await e.tickUntil('both sessions running and the first submission', () => rows(e, "SELECT 1 FROM participants WHERE status = 'running'").length === 2 && rows(e, 'SELECT 1 FROM submissions').length === 1);
  const launched = rows<{ prefs: string }>(e, 'SELECT prefs FROM launches ORDER BY id');
  assert.equal(launched.length, 2);
  for (const l of launched) {
    assert.match(l.prefs, /For PR bodies, use the pr-guide skill\./);
    assert.match(l.prefs, /End every commit message with:\n {4}Co-Authored-By: T <t@example\.invalid>/);
  }
  const briefings = prompts(prof).filter((p) => /^\[callboard launch L\d+\]\nYou are the/.test(p));
  assert.equal(briefings.length, 2);
  for (const b of briefings) assert.ok(b.includes(launched[0]!.prefs), 'the briefing carries the section recorded for its launch');
  assert.match(e.cb('pref', 'show', '--for', task), /fake-author \(author\) has these\.\n {2}fake-reviewer \(reviewer\) has these\./);

  // A preference set after both sessions started.
  e.cb('pref', 'set', '--initiative', 'demo', 'notes', 'NOTE-AFTER-START');
  const show = e.cb('pref', 'show', '--for', task);
  assert.match(show, /notes\s+NOTE-AFTER-START\s+\(initiative demo\)/);
  assert.match(show, /commit\.trailer\s+Co-Authored-By: T <t@example\.invalid>\s+\(workspace acme\)/);
  assert.match(show, /A change reaches a session already running only through its next handoff prompt\./);
  assert.match(show, /fake-reviewer \(reviewer\) has older ones; its next handoff prompt carries these\./);
  // A manual relay in shadow mode carries it too.
  assert.match(e.cb('relay', 'show', task), /These replace any you received before:\nDeveloper preferences[\s\S]*NOTE-AFTER-START/);

  e.cb('delivery', 'on', 'demo');
  await e.tickUntil('convergence', () => rows(e, "SELECT 1 FROM predictions WHERE next = 'converged'").length > 0);
  // The exchange's own handoffs; what the author is told after convergence is e2e-followup's.
  const hs = rows<{ id: number; kind: string; prefs: string | null }>(e, "SELECT id, kind, prefs FROM handoffs WHERE kind IN ('first-review', 'findings', 're-review', 'catch-up') ORDER BY id");
  assert.deepEqual(hs.map((h) => h.kind), ['first-review', 'findings', 're-review']);
  // Each session gets the change with its first handoff after it, and not again.
  assert.match(hs[0]!.prefs ?? '', /NOTE-AFTER-START/);
  assert.match(hs[1]!.prefs ?? '', /NOTE-AFTER-START/);
  assert.equal(hs[2]!.prefs, null);
  const shown = e.cb('handoff', 'show', `H${hs[0]!.id}`);
  assert.match(shown, /The developer's preferences for this task have changed\. These replace any you received before:\nDeveloper preferences/);
  assert.match(shown, /- Notes:\n {4}NOTE-AFTER-START\n-----/);
  // What the sessions received is what Callboard recorded.
  const got = prompts(prof);
  assert.equal(got.filter((p) => p.includes('NOTE-AFTER-START')).length, 2);
  assert.ok(got.some((p) => p.startsWith(`[callboard handoff H${hs[0]!.id}]`) && p.endsWith('NOTE-AFTER-START')));
  assert.match(e.cb('pref', 'show', '--for', task), /fake-author \(author\) has these\.\n {2}fake-reviewer \(reviewer\) has these\./);

  // Another workspace's preference is in no briefing, handoff, or view of this workspace.
  for (const p of got) assert.doesNotMatch(p, /OTHER-WORKSPACE-ONLY/);
  assert.doesNotMatch(e.cb('pref', 'show', '--for', task), /OTHER-WORKSPACE-ONLY/);
  assert.doesNotMatch(e.cb('pref', 'show', '--workspace', 'acme'), /OTHER-WORKSPACE-ONLY/);
  assert.doesNotMatch(e.cb('log', task), /OTHER-WORKSPACE-ONLY/);
});
