// Developer preferences without tmux: the key list and its checks, layer
// precedence, workspace isolation, the event log, and the briefing section.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PREF_KEYS, prefKey, renderPrefs, resolvePrefs, type PrefRow } from '../src/core/prefs.ts';
import { briefing, type TaskCtx } from '../src/core/prompts.ts';
import { openDb, now } from '../src/db.ts';
import { maxRoundsCommand, prefsFor, prefsForTask, roundCapFor, roundCapSource, setPref, shellWord, unsetPref } from '../src/prefs.ts';
import { execFileSync } from '../src/spawn.ts';
import { prefsReceived } from '../src/engine.ts';
import { all, q, run } from '../src/store.ts';

test('the keys are one list; unknown keys and bad values are refused with the reason', () => {
  assert.deepEqual(PREF_KEYS.map((k) => k.key), [
    'skills.pr-body', 'skills.prose', 'skills.journal', 'skills.review', 'skills.diagram', 'skills.comments', 'skills.page',
    'commit.trailer', 'pr.footer', 'pr.draft-at-convergence', 'check.full', 'push.policy', 'notes', 'privacy.names', 'review.max-rounds',
    'resources.min-available', 'resources.max-sessions', 'resources.max-pressure', 'resources.reserve', 'resources.cleanup-size',
    'advisor', 'advisor.harness', 'advisor.model', 'advisor.max-sessions', 'advisor.standby', 'writer', 'writer.harness', 'writer.model', 'briefing.depth', 'sessions.keep-days', 'digest.at', 'delivery.default', 'repos.roots', 'workspace.color', 'lanes.enabled', 'lanes.shared', 'lanes.paths', 'lanes.env', 'lanes.scratch',
  ]);
  assert.equal(prefKey('briefing.depth').default, 'normal');
  assert.equal(prefKey('briefing.depth').check(' deep '), 'deep');
  assert.throws(() => prefKey('briefing.depth').check('brief'), /briefing\.depth is short, normal, deep, not "brief"/);
  assert.equal(prefKey('advisor.max-sessions').default, '3');
  // The writer is off until the developer turns it on for a workspace, and runs on Codex unless told otherwise.
  assert.equal(prefKey('writer').default, 'off');
  assert.equal(prefKey('writer.harness').default, 'codex');
  assert.throws(() => prefKey('writer').check('maybe'));
  assert.equal(prefKey('advisor.max-sessions').check(' 02 '), '2');
  for (const bad of ['0', '11', 'two', '1.5']) assert.throws(() => prefKey('advisor.max-sessions').check(bad), /advisor\.max-sessions is a number from 1 to 10/);
  // Publishing before an approval is off until the developer turns it on for one workspace or repository.
  assert.equal(prefKey('pr.draft-at-convergence').default, 'off');
  assert.throws(() => prefKey('pr.draft-at-convergence').check('yes'), /pr\.draft-at-convergence is on or off, not "yes"/);
  // A new initiative is delivered unless the developer says shadow.
  assert.equal(prefKey('delivery.default').default, 'on');
  assert.equal(prefKey('delivery.default').check(' shadow '), 'shadow');
  assert.throws(() => prefKey('delivery.default').check('off'), /delivery\.default is on or shadow, not "off"/);
  assert.equal(prefKey('advisor').default, 'on');
  assert.equal(prefKey('advisor.harness').default, 'codex');
  assert.throws(() => prefKey('advisor').check('sometimes'), /advisor is on or off/);
  assert.throws(() => prefKey('advisor.harness').check('gemini'), /advisor\.harness is codex, claude, fake/);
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
  // Sizes are stored in one form, in binary units.
  assert.equal(check('resources.min-available', '4g'), '4GiB');
  assert.equal(check('resources.min-available', ' 512 MiB '), '512MiB');
  assert.equal(check('resources.min-available', '1.5GiB'), '1.5GiB');
  assert.equal(check('resources.cleanup-size', '2048M'), '2GiB');
  assert.equal(check('repos.roots', ' ~/workspace , /srv/git '), '~/workspace,/srv/git');
  assert.throws(() => check('repos.roots', 'workspace'), /not an absolute path or one under ~/);
  assert.throws(() => check('resources.min-available', 'lots'), /a size such as 4GiB or 512MiB/);
  assert.throws(() => check('resources.min-available', '0'), /more than zero/);
  assert.equal(check('resources.max-sessions', '8'), '8');
  assert.throws(() => check('resources.max-sessions', '0'), /at least 1/);
  assert.equal(check('resources.max-pressure', '35'), '35%');
  assert.equal(check('resources.max-pressure', '12.5%'), '12.5%');
  assert.throws(() => check('resources.max-pressure', '120%'), /at most 100/);
  assert.equal(check('review.max-rounds', ' 12 '), '12');
  for (const bad of ['0', '-1', '2.5', 'ten', '10000']) assert.throws(() => check('review.max-rounds', bad), /whole number of reviewer rounds, at least 1/);
});

test('the most specific layer wins; push.policy defaults to ask', () => {
  const rows: PrefRow[] = [
    { layer: 'repo', scope: '/r', key: 'notes', value: 'repo notes' },
    { layer: 'global', scope: '', key: 'notes', value: 'global notes' },
    { layer: 'client', scope: 'acme', key: 'notes', value: 'workspace notes' },
    { layer: 'initiative', scope: 'demo', key: 'skills.prose', value: 'technical-prose' },
    { layer: 'global', scope: '', key: 'skills.prose', value: 'other-prose' },
  ];
  const eff = resolvePrefs(rows);
  const get = (k: string) => eff.find((e) => e.key === k)!;
  assert.deepEqual(get('notes'), { key: 'notes', value: 'repo notes', from: 'repo /r' });
  assert.deepEqual(get('skills.prose'), { key: 'skills.prose', value: 'technical-prose', from: 'initiative demo' });
  assert.deepEqual(get('push.policy'), { key: 'push.policy', value: 'ask', from: 'default' });
  assert.deepEqual(get('pr.footer'), { key: 'pr.footer', value: null, from: null });
  assert.deepEqual(get('resources.min-available'), { key: 'resources.min-available', value: '4GiB', from: 'default' });
  assert.deepEqual(get('resources.max-sessions'), { key: 'resources.max-sessions', value: null, from: null });
  assert.deepEqual(get('review.max-rounds'), { key: 'review.max-rounds', value: '10', from: 'default' });
});

function twoWorkspaces() {
  const db = openDb(':memory:');
  for (const c of ['acme', 'other']) {
    run(db, 'INSERT INTO clients (name) VALUES (?)', c);
    run(db, 'INSERT INTO initiatives (id, name, client, created_at) VALUES (?, ?, ?, ?)', `${c}-ini`, c, c, now());
    run(db, 'INSERT INTO tasks (id, initiative_id, repo, branch, created_at) VALUES (?, ?, ?, ?, ?)', `${c}-ini.1`, `${c}-ini`, `/repos/${c}`, 'b', now());
  }
  return db;
}

test("a workspace's preferences never reach another workspace's tasks; each change is an event", () => {
  const db = twoWorkspaces();
  setPref(db, { layer: 'global', scope: '' }, 'skills.pr-body', 'pr-guide');
  setPref(db, { layer: 'client', scope: 'acme', }, 'notes', 'ACME-ONLY');
  setPref(db, { layer: 'initiative', scope: 'other-ini' }, 'push.policy', 'allowed');
  setPref(db, { layer: 'repo', scope: '/repos/acme', client: 'acme' }, 'pr.footer', 'Footer for acme repo');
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
  assert.doesNotMatch(renderPrefs(other, { journal: true }), /ACME-ONLY/);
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
    'pref-set notes set on workspace acme: "ACME-ONLY"',
    'pref-set push.policy set on initiative other-ini: "allowed"',
    'pref-set pr.footer set on repo /repos/acme of workspace acme: "Footer for acme repo"',
    'pref-set skills.pr-body set on workspace acme: "acme-pr"',
    'pref-unset skills.pr-body unset on workspace acme',
  ]);
  // Not tied to a task, so no task's log shows another workspace's change.
  assert.ok(events.every((e) => e.task_id === null));
});

const ctx = (prefs: PrefRow[]): TaskCtx => ({
  taskId: 'demo.1', title: 'T', initiative: 'Demo', goal: '', branch: 'feat/x', base: 'main', brief: 'Do it.', prefs: resolvePrefs(prefs), journal: true,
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
  const section = renderPrefs(resolvePrefs(set), { journal: true });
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

test('receipt follows the launch a handoff was sent to, not when its send was confirmed', () => {
  const db = twoWorkspaces();
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('acme-ini.1.reviewer', 'acme-ini.1', 'reviewer', 'fake', '/w', 'fake-reviewer', 'running')");
  const p = q.participant(db, 'acme-ini.1.reviewer')!;
  const launch = (id: number, prefs: string | null, at: string) =>
    run(db, "INSERT INTO launches (id, participant_id, status, adapter_ref, prefs, requested_at) VALUES (?, ?, 'confirmed', ?, ?, ?)", id, p.id, `ref-L${id}`, prefs, at);
  const handoff = (id: number, launchId: number, prefs: string, sendingAt: string, sentAt: string) =>
    run(db, `INSERT INTO handoffs (id, task_id, trigger_key, kind, to_participant, branch, base_round, prompt, status, prefs, launch_id, created_at, sending_at, sent_at)
             VALUES (?, 'acme-ini.1', ?, 're-review', ?, 'b', 0, 'p', 'sent', ?, ?, ?, ?, ?)`, id, `t${id}`, p.id, prefs, launchId, sendingAt, sendingAt, sentAt);

  // Launch 1 got ASK and a handoff carrying ASK2. Callboard stopped mid-send;
  // launch 2 started with ALLOWED; recovery then confirmed the old send later.
  launch(1, 'ASK', '2026-11-29T00:00:00Z');
  handoff(1, 1, 'ASK2', '2026-11-29T00:01:00Z', '2026-11-29T00:03:00Z');
  assert.equal(prefsReceived(db, p), 'ASK2');
  launch(2, 'ALLOWED', '2026-11-29T00:02:00Z');
  assert.equal(prefsReceived(db, p), 'ALLOWED', 'the replacement session has what its briefing carried');

  // Within one launch the latest send attempt wins: H3 was resent after H2 went out.
  handoff(2, 2, 'B', '2026-11-29T00:05:00Z', '2026-11-29T00:05:01Z');
  handoff(3, 2, 'C', '2026-11-29T00:06:00Z', '2026-11-29T00:06:01Z');
  assert.equal(prefsReceived(db, p), 'C');
  run(db, "UPDATE handoffs SET sending_at = '2026-11-29T00:04:00Z' WHERE id = 3");
  assert.equal(prefsReceived(db, p), 'B');

  // A session with no launch from Callboard has received none.
  run(db, "INSERT INTO participants (id, task_id, role, harness, worktree, agent_name, status) VALUES ('acme-ini.1.author', 'acme-ini.1', 'author', 'fake', '/w', 'ext', 'external')");
  assert.equal(prefsReceived(db, q.participant(db, 'acme-ini.1.author')!), null);
});

test("a task's reviewer-round cap: its own, else review.max-rounds on the most specific layer, else 10; another workspace's never applies", () => {
  const db = twoWorkspaces();
  const acme = () => roundCapFor(db, q.task(db, 'acme-ini.1')!);
  const other = () => roundCapFor(db, q.task(db, 'other-ini.1')!);
  assert.deepEqual(acme(), { cap: 10, from: 'default' });
  setPref(db, { layer: 'global', scope: '' }, 'review.max-rounds', '7');
  assert.deepEqual(acme(), { cap: 7, from: 'pref', layer: 'global', scope: '' });
  setPref(db, { layer: 'repo', scope: '/repos/acme', client: 'acme' }, 'review.max-rounds', '9');
  setPref(db, { layer: 'client', scope: 'acme' }, 'review.max-rounds', '8');
  assert.deepEqual(acme(), { cap: 9, from: 'pref', layer: 'repo', scope: '/repos/acme', repo: { path: '/repos/acme', client: 'acme' } });
  assert.deepEqual(other(), { cap: 7, from: 'pref', layer: 'global', scope: '' });
  run(db, "UPDATE tasks SET cap = 3 WHERE id = 'acme-ini.1'");
  assert.deepEqual(acme(), { cap: 3, from: 'task' });

  assert.equal(roundCapSource({ cap: 3, from: 'task' }), 'set for this task with callboard cap');
  assert.equal(roundCapSource({ cap: 10, from: 'default' }), 'the default of review.max-rounds');
  assert.equal(roundCapSource({ cap: 7, from: 'pref', layer: 'global', scope: '' }), 'review.max-rounds, set globally');
  assert.equal(roundCapSource({ cap: 8, from: 'pref', layer: 'client', scope: 'acme' }), 'review.max-rounds on workspace acme');
  // The command sets the preference on the layer the value came from.
  assert.equal(maxRoundsCommand({ cap: 3, from: 'task' }).command, 'callboard pref set review.max-rounds <reviewer rounds>');
  assert.deepEqual(maxRoundsCommand({ cap: 8, from: 'pref', layer: 'client', scope: 'acme' }),
    { command: 'callboard pref set --workspace acme review.max-rounds <reviewer rounds>', reaches: "workspace acme's tasks" });
  assert.deepEqual(maxRoundsCommand({ cap: 9, from: 'pref', layer: 'repo', scope: 'github.com/acme/demo', repo: { path: '/repos/acme', client: 'acme' } }),
    { command: 'callboard pref set --workspace acme --repo /repos/acme review.max-rounds <reviewer rounds>', reaches: "workspace acme's tasks in github.com/acme/demo" });
});

test('the suggested review.max-rounds command survives the shell for any repository path', () => {
  for (const scope of ['/repos/acme', '/tmp/my repo', "/tmp/it's $HOME `x` *", '/tmp/a\\b"c']) {
    const { command } = maxRoundsCommand({ cap: 9, from: 'pref', layer: 'repo', scope: 'github.com/acme/demo', repo: { path: scope, client: 'acme' } });
    // The developer replaces the placeholder and runs it; printf stands in for callboard.
    const line = command.replace('<reviewer rounds>', '11').replace(/^callboard /, "printf '%s\\n' ");
    const argv = execFileSync('sh', ['-c', line], { encoding: 'utf8' }).split('\n').slice(0, -1);
    assert.deepEqual(argv, ['pref', 'set', '--workspace', 'acme', '--repo', scope, 'review.max-rounds', '11'], command);
  }
  assert.equal(shellWord('/repos/acme'), '/repos/acme', 'a plain path stays as it is');
});

test('review.max-rounds is never part of a briefing', () => {
  const eff = resolvePrefs([{ layer: 'global', scope: '', key: 'review.max-rounds', value: '4' }]);
  assert.doesNotMatch(renderPrefs(eff, { journal: true }), /max-rounds|reviewer rounds/);
});
