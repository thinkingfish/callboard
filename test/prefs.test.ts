// Developer preferences without tmux: the key list and its checks, layer
// precedence, client isolation, the event log, and the briefing section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREF_KEYS, prefKey, renderPrefs, resolvePrefs, type PrefRow } from '../src/core/prefs.ts';
import { briefing, type TaskCtx } from '../src/core/prompts.ts';
import { openDb, now } from '../src/db.ts';
import { prefsFor, prefsForTask, setPref, unsetPref } from '../src/prefs.ts';
import { all, q, run } from '../src/store.ts';

test('the keys are one list; unknown keys and bad values are refused with the reason', () => {
  assert.deepEqual(PREF_KEYS.map((k) => k.key), [
    'skills.pr-body', 'skills.prose', 'skills.journal', 'skills.review', 'skills.diagram',
    'commit.trailer', 'pr.footer', 'push.policy', 'notes',
  ]);
  assert.throws(() => prefKey('skills.testing'), /unknown preference skills\.testing; the keys are skills\.pr-body/);
  assert.throws(() => prefKey('push'), /unknown preference push/);
  const check = (k: string, v: string) => prefKey(k).check(v);
  assert.equal(check('skills.pr-body', ' pr-guide '), 'pr-guide');
  assert.equal(check('skills.diagram', 'skills-mcp:architecture-diagram'), 'skills-mcp:architecture-diagram');
  assert.throws(() => check('skills.prose', 'technical prose'), /one skill name/);
  assert.equal(check('commit.trailer', 'Co-Authored-By: A <a@x>  \r\nSigned-off-by: B\n\n'), 'Co-Authored-By: A <a@x>\nSigned-off-by: B');
  assert.throws(() => check('pr.footer', 'one\ntwo'), /pr\.footer is one line/);
  assert.throws(() => check('pr.footer', '   '), /needs a value; to remove it, use callboard pref unset/);
  assert.throws(() => check('notes', 'beep\u0007'), /control characters/);
  assert.throws(() => check('notes', 'x'.repeat(1001)), /1001 characters; the limit is 1000/);
  assert.equal(check('push.policy', 'allowed'), 'allowed');
  assert.throws(() => check('push.policy', 'always'), /ask or allowed/);
});

test('the most specific layer wins; push.policy defaults to ask', () => {
  const rows: PrefRow[] = [
    { layer: 'repo', scope: '/r', key: 'notes', value: 'repo notes' },
    { layer: 'global', scope: '', key: 'notes', value: 'global notes' },
    { layer: 'client', scope: 'acme', key: 'notes', value: 'client notes' },
    { layer: 'initiative', scope: 'demo', key: 'skills.prose', value: 'technical-prose' },
    { layer: 'global', scope: '', key: 'skills.prose', value: 'other-prose' },
  ];
  const eff = resolvePrefs(rows);
  const get = (k: string) => eff.find((e) => e.key === k)!;
  assert.deepEqual(get('notes'), { key: 'notes', value: 'repo notes', from: 'repo /r' });
  assert.deepEqual(get('skills.prose'), { key: 'skills.prose', value: 'technical-prose', from: 'initiative demo' });
  assert.deepEqual(get('push.policy'), { key: 'push.policy', value: 'ask', from: 'default' });
  assert.deepEqual(get('pr.footer'), { key: 'pr.footer', value: null, from: null });
});

function twoClients() {
  const db = openDb(':memory:');
  for (const c of ['acme', 'other']) {
    run(db, 'INSERT INTO clients (name) VALUES (?)', c);
    run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', `${c}-ini`, c, c, now());
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', `${c}-ini.1`, `${c}-ini`, `/repos/${c}`, 'b', now());
  }
  return db;
}

test("a client's preferences never reach another client's tasks; each change is an event", () => {
  const db = twoClients();
  setPref(db, { layer: 'global', scope: '' }, 'skills.pr-body', 'pr-guide');
  setPref(db, { layer: 'client', scope: 'acme', }, 'notes', 'ACME-ONLY');
  setPref(db, { layer: 'initiative', scope: 'other-ini' }, 'push.policy', 'allowed');
  setPref(db, { layer: 'repo', scope: '/repos/acme' }, 'pr.footer', 'Footer for acme repo');
  const acme = prefsForTask(db, q.task(db, 'acme-ini.1')!);
  const other = prefsForTask(db, q.task(db, 'other-ini.1')!);
  const v = (eff: typeof acme, k: string) => eff.find((e) => e.key === k)!.value;
  assert.equal(v(acme, 'notes'), 'ACME-ONLY');
  assert.equal(v(other, 'notes'), null);
  assert.equal(v(acme, 'push.policy'), 'ask');
  assert.equal(v(other, 'push.policy'), 'allowed');
  assert.equal(v(acme, 'pr.footer'), 'Footer for acme repo');
  assert.equal(v(other, 'pr.footer'), null);
  assert.equal(v(other, 'skills.pr-body'), 'pr-guide');
  assert.doesNotMatch(renderPrefs(other), /ACME-ONLY/);
  assert.equal(prefsFor(db, { client: 'other' }).find((e) => e.key === 'notes')!.value, null);

  // Setting a key again replaces it; unset falls back to the next layer.
  setPref(db, { layer: 'client', scope: 'acme' }, 'skills.pr-body', 'acme-pr');
  assert.equal(v(prefsForTask(db, q.task(db, 'acme-ini.1')!), 'skills.pr-body'), 'acme-pr');
  assert.equal(unsetPref(db, { layer: 'client', scope: 'acme' }, 'skills.pr-body'), true);
  assert.equal(unsetPref(db, { layer: 'client', scope: 'acme' }, 'skills.pr-body'), false);
  assert.equal(v(prefsForTask(db, q.task(db, 'acme-ini.1')!), 'skills.pr-body'), 'pr-guide');
  assert.throws(() => setPref(db, { layer: 'global', scope: '' }, 'skills.testing', 'x'), /unknown preference/);
  assert.throws(() => unsetPref(db, { layer: 'global', scope: '' }, 'skills.testing'), /unknown preference/);

  const events = all<{ kind: string; detail: string; task_id: string | null }>(db, "SELECT kind, detail, task_id FROM events WHERE kind LIKE 'pref-%' ORDER BY id");
  assert.deepEqual(events.map((e) => `${e.kind} ${e.detail}`), [
    'pref-set skills.pr-body set on global: "pr-guide"',
    'pref-set notes set on client acme: "ACME-ONLY"',
    'pref-set push.policy set on initiative other-ini: "allowed"',
    'pref-set pr.footer set on repo /repos/acme: "Footer for acme repo"',
    'pref-set skills.pr-body set on client acme: "acme-pr"',
    'pref-unset skills.pr-body unset on client acme',
  ]);
  // Not tied to a task, so no task's log shows another client's change.
  assert.ok(events.every((e) => e.task_id === null));
});

const ctx = (prefs: PrefRow[]): TaskCtx => ({
  taskId: 'demo.1', title: 'T', initiative: 'Demo', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs(prefs),
});
const part = (role: 'author' | 'reviewer' | 'worker') => ({ role, agentName: `claude-${role}`, worktree: '/w', context: [] });

test('every briefing carries the Developer preferences in effect, and the worker guardrail follows push.policy', () => {
  const set: PrefRow[] = [
    { layer: 'global', scope: '', key: 'skills.pr-body', value: 'pr-guide' },
    { layer: 'global', scope: '', key: 'skills.journal', value: 'engineering-journal' },
    { layer: 'global', scope: '', key: 'commit.trailer', value: 'Co-Authored-By: A <a@x>\nSigned-off-by: B' },
    { layer: 'global', scope: '', key: 'pr.footer', value: 'Generated with care' },
    { layer: 'global', scope: '', key: 'notes', value: 'Run npm run check first.' },
  ];
  const section = renderPrefs(resolvePrefs(set));
  assert.equal(section, [
    'Developer preferences (set by the developer for this task):',
    '- For PR bodies, use the pr-guide skill.',
    '- For engineering journal entries, use the engineering-journal skill.',
    '- End every commit message with:',
    '    Co-Authored-By: A <a@x>',
    '    Signed-off-by: B',
    '- End every PR body with:',
    '    Generated with care',
    '- Ask the developer with callboard ask before every push, and wait for the answer.',
    '- Notes:',
    '    Run npm run check first.',
  ].join('\n'));
  for (const role of ['author', 'reviewer', 'worker'] as const) {
    const text = briefing(ctx(set), part(role));
    assert.ok(text.includes(`\n${section}\n`), `${role} briefing carries the section`);
  }
  // The reviewer's last line stays the ready instruction.
  assert.match(briefing(ctx(set), part('reviewer')), /Reply only with the word ready\.$/);
  // With nothing set, the default push policy is still stated.
  assert.match(briefing(ctx([]), part('author')), /Developer preferences \(set by the developer for this task\):\n- Ask the developer with callboard ask before every push/);

  const allowed: PrefRow[] = [{ layer: 'global', scope: '', key: 'push.policy', value: 'allowed' }];
  const w = briefing(ctx(allowed), part('worker'));
  assert.match(w, /- You may push without asking the developer first\./);
  assert.match(w, /Anything else that leaves this machine \(a publish, a message\) needs callboard ask/);
  assert.doesNotMatch(w, /\(a push, a publish, a message\)/);
  assert.match(briefing(ctx([]), part('worker')), /Anything that leaves this machine \(a push, a publish, a message\) needs callboard ask/);
});
