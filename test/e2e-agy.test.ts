// A workspace's advisor on agy (the Antigravity CLI), with the fake harness
// drawing agy's screens and running the hooks file its lane provides: it
// starts in a lane of its own whether or not lanes.enabled is on, with its
// permission checks off; it briefs, answers the developer's question, reports
// idle, and closes; and where its lane cannot start, it never starts at all.
// The parts that start no session are in test/cli-agy.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readlinkSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from '../src/spawn.ts';
import { bwrapStatus, keyringStatus } from '../src/lanes.ts';
import { briefSteps } from './briefing-fixtures.ts';
import { MEMORY_MAKER, advance, agentDid, agentEvents, basicInitiative, fakeAgy, rows, seededConverged, setup, type Env } from './helpers.ts';

const bw = bwrapStatus();
const kr = keyringStatus();
const cannot = 'problem' in bw ? `bubblewrap cannot run lanes here: ${bw.problem}` : 'problem' in kr && /xdg-dbus-proxy/.test(kr.problem) ? kr.problem : false;

/** The workspace's profile for its fake sessions, which is also agy's here: the advisor's rules are read from it. */
function profile(e: Env): string {
  const prof = e.profile('acme');
  writeFileSync(join(prof, 'advisor.script.json'), JSON.stringify([
    {
      match: 'You are briefing the developer', do: [
        ...briefSteps(),
        { cb: ['advisor', 'propose', '--task', '{task}', '--kind', 'asks', '--topic', 'retries', '--because', 'the briefing on {task}', 'Asks first how a retry limit was chosen.'] },
      ],
    },
    { match: 'about your briefing on task demo\\.1 \\(question C1\\)', do: [{ cb: ['advisor', 'reply', 'C1', 'Three tries matched the old workspace [author].'] }] },
  ]));
  writeFileSync(join(prof, 'memory-maker.script.json'), JSON.stringify(MEMORY_MAKER));
  return prof;
}

/** The keyring proxies whose socket is in a scratch under dir: each runs in its socket's directory. */
function proxiesUnder(dir: string): string[] {
  const r = spawnSync('pgrep', ['-f', '^\\S*xdg-dbus-proxy \\S+ callboard-keyring\\.bus '], { encoding: 'utf8' });
  return (r.stdout ?? '').split('\n').filter(Boolean).filter((pid) => {
    try {
      return readlinkSync(`/proc/${pid}/cwd`).startsWith(`${dir}/`);
    } catch {
      return false;
    }
  });
}

const advisorLaunches = (e: Env) => rows<{ id: number; status: string }>(e, "SELECT id, status FROM launches WHERE participant_id = 'advisor-acme.advisor' ORDER BY id");
const events = (e: Env, kind: string, participant = 'advisor-acme.advisor') => rows<{ detail: string }>(e, 'SELECT detail FROM events WHERE kind = ? AND participant_id = ? ORDER BY id', kind, participant).map((x) => x.detail);

test('an advisor on agy starts in a lane of its own with lanes off and its permission checks off, briefs, answers a question, reports idle, and closes', { skip: cannot }, async (t) => {
  const e = setup(t);
  const prof = profile(e);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  await fakeAgy(t, e, prof);
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  seededConverged(e, { task }).start('author');

  // Idle as well as done: its Stop hook ends the briefing's turn, and a pass between that hook and the redraw still reads its screen as working.
  await e.tickUntil('the briefing written, its turn over, and its session idle', () => rows(e,
    "SELECT 1 FROM briefings b JOIN participants p ON p.id = b.advisor WHERE b.status = 'written' AND b.done_at IS NOT NULL AND p.state = 'idle'").length > 0);
  const [b] = rows<{ checkout: string }>(e, 'SELECT checkout FROM briefings WHERE task_id = ?', task);
  const [l] = advisorLaunches(e);
  assert.equal(l!.status, 'confirmed');
  assert.match(e.cb('pref', 'show', '--workspace', 'acme'), /lanes\.enabled +off/);
  assert.match(events(e, 'launch-requested')[0]!, new RegExp(`^L${l!.id} advisor agy under ${prof} in workspace acme's lane as `));
  // Confirmed by agy's own SessionStart, naming a transcript under its profile.
  assert.match(events(e, 'launch-confirmed')[0]!, new RegExp(`harness wrote transcript ${prof}/antigravity-cli/brain/`));
  // What agy was given, and where it ran: in the lane, its checks off, its hooks from the lane, in the advisor's checkout, the keyring through the proxy.
  const [args] = agentEvents(prof).filter((x) => x.event === 'agy-args' && x.role === 'advisor');
  assert.ok(args, 'the fake agy recorded its arguments');
  assert.equal(args!.detail, `skip-permissions add-dir=/~callboard trusted=${b!.checkout},/~callboard lane=acme bus=unix:path=/tmp/callboard-keyring.bus cwd=${b!.checkout} hooks=/~callboard`);
  // Its lane writes, under the task's repository, its checkout alone: not the repository's git metadata (objects, refs, review threads, check records), not the checkout's own git directory, not the PR bodies beside it.
  const [lt] = rows<{ temp_dir: string }>(e, "SELECT temp_dir FROM launches WHERE participant_id = 'advisor-acme.advisor'");
  const options = readFileSync(join(lt!.temp_dir, 'bwrap.args'), 'utf8').split('\0');
  const writable = options.flatMap((o, i) => (/^--bind(-try)?$/.test(o) ? [options[i + 1]!] : []));
  const repo = realpathSync(e.repo);
  assert.deepEqual(writable.filter((x) => x === repo || x.startsWith(`${repo}/`)), [realpathSync(b!.checkout)]);
  // No session is kept on standby: its lane, fixed when it starts, would not bind the checkout of the work it took.
  assert.deepEqual(rows<{ participant_id: string }>(e, "SELECT participant_id FROM launches WHERE participant_id LIKE 'advisor-acme%' AND participant_id != 'advisor-acme-memory.advisor'").map((x) => x.participant_id), ['advisor-acme.advisor']);
  assert.match(e.cb('advisor', 'status', '--workspace', 'acme'), /none kept on standby in its lane/);

  // The memory-maker runs on agy too, in a lane of its own, and writes the advisor's proposal.
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  assert.match(e.cb('advisor', 'memory', '--workspace', 'acme'), /- N1 \[retries\] Asks first how a retry limit was chosen\./);
  assert.deepEqual(rows<{ participant_id: string }>(e, 'SELECT l.participant_id FROM advisor_memory_log m JOIN launches l ON l.id = m.launch_id').map((r) => r.participant_id), ['advisor-acme-memory.advisor']);
  assert.match(events(e, 'launch-requested', 'advisor-acme-memory.advisor')[0]!, /^L\d+ advisor agy under .* in workspace acme's lane as /);

  // The developer's question goes to the session that wrote the briefing, which agy takes in as a prompt and answers.
  e.cb('advisor', 'consult', `briefing:${task}`, 'Why three tries and not five?');
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  assert.equal(advisorLaunches(e).length, 1, 'the same session answered');
  const [h] = rows<{ status: string; id: number }>(e, "SELECT id, status FROM handoffs WHERE kind = 'advisor-consult'");
  assert.equal(h!.status, 'sent');
  // Its receipt came from agy's first model call of the turn, carrying the prompt's nonce.
  assert.equal(agentDid(prof, 'prompt', { role: 'advisor', detail: `[callboard handoff H${h!.id}]` }), 1);
  assert.ok(rows(e, "SELECT 1 FROM hook_events WHERE harness = 'agy' AND event = 'UserPromptSubmit' AND payload LIKE ?", `%[callboard handoff H${h!.id}]%`).length > 0, 'the receipt is recorded');

  // Close ends the advisor's session, as it does on every harness, and the keyring proxy, which runs beside bwrap rather than in it, ends with it.
  const scratch = join(e.dir, 'scratch');
  assert.ok(proxiesUnder(scratch).length > 0, 'the keyring proxy runs while the session does');
  const closed = e.cb('close', task, '--force');
  assert.match(closed, /advisor-acme\.advisor: session ended; it served demo\.1/);
  assert.deepEqual(advisorLaunches(e).map((x) => x.status), ['ended']);
  // With passes: the memory-maker, which has a proxy of its own, is ended by the pass that finds it idle with no proposal waiting, not by close.
  await e.tickUntil('the keyring proxies to end', () => proxiesUnder(scratch).length === 0);
});

/** A workspace whose advisor runs on agy, with what its lane needs changed by env, and a converged task to brief. */
async function refusedSetup(t: Parameters<typeof setup>[0], env: Record<string, string>): Promise<Env> {
  const e = setup(t);
  const prof = profile(e);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  await fakeAgy(t, e, prof);
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  for (const [k, v] of Object.entries(env)) e.env[k] = v.replace('{dir}', e.dir);
  seededConverged(e, { task });
  return e;
}

test('without bubblewrap, an advisor on agy never starts: the launch is refused, saying what to do', { skip: cannot }, async (t) => {
  const e = await refusedSetup(t, { CALLBOARD_BWRAP: '{dir}/no-bwrap' });
  await e.tickUntil('the advisor refused', () => events(e, 'launch-blocked').length > 0);
  assert.match(events(e, 'launch-blocked')[0]!, /^advisor: agy runs only in a lane of its own, with its permission checks off, but bubblewrap is not installed \(CALLBOARD_BWRAP names .*no-bwrap, which does not exist\); install it \(on Ubuntu: sudo apt install bubblewrap\)\. Fix that, or run the advisor on another harness: callboard pref set --workspace acme advisor.harness codex$/);
  assert.deepEqual(advisorLaunches(e), [], 'nothing was started');
});

test('without the keyring proxy, an advisor on agy never starts: the launch is refused, saying what to do', { skip: cannot }, async (t) => {
  const e = await refusedSetup(t, { CALLBOARD_DBUS_PROXY: '{dir}/no-proxy' });
  await e.tickUntil('the advisor refused', () => events(e, 'launch-blocked').length > 0);
  assert.match(events(e, 'launch-blocked')[0]!, /^advisor: agy runs only in a lane of its own, with its permission checks off, but xdg-dbus-proxy is not installed \(CALLBOARD_DBUS_PROXY names .*no-proxy, which does not exist\), and agy reaches its login in your keyring only through it; install it \(on Ubuntu: sudo apt install xdg-dbus-proxy\)\. Fix that, or run the advisor on another harness: callboard pref set --workspace acme advisor.harness codex$/);
  assert.deepEqual(advisorLaunches(e), [], 'nothing was started');
});

test('with a session bus address whose socket is gone, an advisor on agy never starts: the launch is refused, saying what to do', { skip: cannot }, async (t) => {
  const e = await refusedSetup(t, { DBUS_SESSION_BUS_ADDRESS: 'unix:path={dir}/stale-bus' });
  await e.tickUntil('the advisor refused', () => events(e, 'launch-blocked').length > 0);
  assert.match(events(e, 'launch-blocked')[0]!, /^advisor: agy runs only in a lane of its own, with its permission checks off, but the D-Bus session bus that DBUS_SESSION_BUS_ADDRESS names is not there \(no socket at .*\/stale-bus\), and agy reads its login from your keyring over it; run Callboard's watcher from your desktop session, or set DBUS_SESSION_BUS_ADDRESS for it\. Fix that, or run the advisor on another harness: callboard pref set --workspace acme advisor\.harness codex$/);
  assert.deepEqual(advisorLaunches(e), [], 'nothing was started');
});

/** A converged task to brief, in a workspace whose advisor runs on agy, with files (name to text) in agy's profile first. */
async function agyBriefs(t: Parameters<typeof setup>[0], files: Record<string, string>): Promise<{ e: Env; prof: string; task: string }> {
  const e = setup(t);
  const prof = profile(e);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(prof, name), text);
  const task = basicInitiative(e, { profileDir: prof });
  e.cb('pref', 'set', 'lanes.scratch', join(e.dir, 'scratch'));
  await fakeAgy(t, e, prof);
  e.cb('pref', 'set', '--workspace', 'acme', 'advisor.harness', 'agy');
  seededConverged(e, { task });
  return { e, prof, task };
}

/** Every hook agy has: a session that drops them all is one whose hooks agy never runs (1.6.4, when its first message went out before its experiments came). */
const NO_HOOKS = 'SessionStart,UserPromptSubmit,PostToolUse,Stop';
const NO_MODEL = 'failed to construct executor: plan model not specified; you must specify a valid model';

test('an advisor on agy whose hooks never run is confirmed from its transcript, its slot frees once its turn ends, and it answers your next question', { skip: cannot }, async (t) => {
  const { e, prof, task } = await agyBriefs(t, { 'advisor.drop': NO_HOOKS });
  await e.tickUntil('the briefing written', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written'").length > 0);
  assert.equal(rows(e, "SELECT 1 FROM hook_events WHERE participant_id = 'advisor-acme.advisor'").length, 0, 'no hook ran');
  advance(e, 61_000);
  await e.tickUntil('the late launch confirmed', () => advisorLaunches(e)[0]!.status === 'confirmed');
  assert.match(events(e, 'launch-unconfirmed')[0]!, /no startup confirmation/);
  assert.match(events(e, 'launch-confirmed')[0]!, /found transcript .*\/antigravity-cli\/brain\/.* carrying \[callboard launch L\d+\] \(startup acknowledgment was missing\)/);
  await e.tickUntil('its slot free', () => rows(e, "SELECT 1 FROM briefings WHERE done_at IS NOT NULL").length > 0);
  assert.match(e.cb('advisor', 'status', '--workspace', 'acme'), /L\d+ confirmed, idle .*serving the briefing on demo\.1; attach/);

  // It still takes a prompt, whose receipt and turn's end are read from the transcript too.
  e.cb('advisor', 'consult', `briefing:${task}`, 'Why three tries and not five?');
  await e.tickUntil('the answer to C1', () => rows(e, "SELECT 1 FROM advisor_consults WHERE id = 1 AND status = 'answered'").length > 0);
  await e.tickUntil('its turn over again', () => rows(e, "SELECT 1 FROM participants WHERE id = 'advisor-acme.advisor' AND state = 'idle'").length > 0);
  const [h] = rows<{ id: number; received_at: string | null }>(e, "SELECT id, received_at FROM handoffs WHERE kind = 'advisor-consult'");
  assert.ok(h!.received_at, 'its receipt is recorded');
  assert.equal(agentDid(prof, 'prompt', { role: 'advisor', detail: `[callboard handoff H${h!.id}]` }), 1);
  assert.equal(advisorLaunches(e).length, 1, 'the same session answered');
});

test("an advisor on agy that fails at startup is ended and its briefing starts again in a fresh session after a pause", { skip: cannot }, async (t) => {
  const { e, prof } = await agyBriefs(t, { 'advisor.startup-error': NO_MODEL });
  await e.tickUntil('the startup error shown', () => agentDid(prof, 'startup-error', { role: 'advisor' }) === 1);
  rmSync(join(prof, 'advisor.startup-error'));
  await e.tickUntil('the failure taken in', () => events(e, 'advisor-down').length === 1);
  advance(e, 5 * 60_000);
  await e.tickUntil('the briefing written by a fresh session', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written'").length > 0);
  assert.equal(advisorLaunches(e).length, 2);
  assert.match(events(e, 'launch-failed')[0]!, /it did not start: failed to construct executor: plan model not specified/);
  assert.equal(e.sessions().filter((s) => /advisor-acme-advisor/.test(s)).length, 1, 'the failed session is ended');
});

test('when the fresh sessions fail at startup too, status and attention say so with what to run, the slot is free, and advisor restart tries again', { skip: cannot }, async (t) => {
  const { e, prof } = await agyBriefs(t, { 'advisor.startup-error': NO_MODEL });
  for (const [n, pause] of [[1, 5], [2, 30], [3, 120], [4, 24 * 60]] as const) {
    await e.tickUntil(`failure ${n}`, () => events(e, 'advisor-down').length === n);
    e.cb('tick');
    assert.equal(advisorLaunches(e).length, n, 'it is not started over and over');
    if (n < 4) assert.doesNotMatch(e.cb('attention'), /\[advisor-waiting\]/);
    advance(e, pause * 60_000);
  }
  e.cb('tick');
  assert.equal(advisorLaunches(e).length, 4);
  const cause = 'failed to construct executor: plan model not specified; you must specify a valid model\\)';
  const status = e.cb('advisor', 'status', '--workspace', 'acme');
  assert.match(status, new RegExp(`the advisor's sessions do not start, 4 times in a row \\(the last, L\\d+: ${cause}\\. To try again: callboard advisor restart --workspace acme`));
  assert.match(status, /pool: 0 serving/);
  assert.doesNotMatch(status, /is writing/);
  const item = e.cb('attention');
  assert.equal(item.match(/\[advisor-waiting\]/g)?.length, 1);
  assert.match(item, new RegExp(`does not start, 4 times in a row \\(the last, L\\d+: ${cause}, so your briefing on demo\\.1 waits`));
  assert.match(item, /callboard advisor restart --workspace acme/);

  rmSync(join(prof, 'advisor.startup-error'));
  e.cb('advisor', 'restart', '--workspace', 'acme');
  await e.tickUntil('the briefing written after the restart', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written'").length > 0);
});

test('an advisor launch that gives no sign it runs is given up after ten minutes, and its briefing starts again in a fresh session after a pause', { skip: cannot }, async (t) => {
  // Neither a hook, nor a transcript, nor an error it shows; and it submits nothing.
  const { e, prof } = await agyBriefs(t, { 'advisor.drop': `${NO_HOOKS},transcript`, 'advisor.script.json': '[]' });
  await e.tickUntil('its turn over', () => agentDid(prof, 'turn-end', { role: 'advisor' }) === 1);
  advance(e, 61_000);
  e.cb('tick');
  assert.equal(advisorLaunches(e)[0]!.status, 'unconfirmed');
  rmSync(join(prof, 'advisor.drop'));
  profile(e);
  advance(e, 10 * 60_000);
  await e.tickUntil('it given up', () => events(e, 'advisor-down').length === 1);
  advance(e, 5 * 60_000);
  await e.tickUntil('the briefing written by a fresh session', () => rows(e, "SELECT 1 FROM briefings WHERE status = 'written'").length > 0);
  assert.match(events(e, 'launch-failed')[0]!, /it did not start: no sign that it runs 1\dm after it was launched/);
  assert.equal(advisorLaunches(e).length, 2);
});

test("a memory-maker whose first turn ends in agy's survey: the survey is skipped and the proposal settled; while it stays, status and attention say what holds the proposal", { skip: cannot }, async (t) => {
  const { e, prof } = await agyBriefs(t, { 'memory-maker.survey': 'stays' });
  await e.tickUntil('the survey over its input box', () => agentDid(prof, 'survey', { role: 'memory-maker' }) === 1);
  const mm = 'advisor-acme-memory.advisor';
  await e.tickUntil('Skip pressed', () => events(e, 'survey-skipped', mm).length === 1);
  for (let i = 0; i < 3; i++) e.cb('tick');
  assert.equal(events(e, 'survey-skipped', mm).length, 1, 'not on every pass');
  assert.equal(rows(e, "SELECT 1 FROM handoffs WHERE kind = 'memory-proposals'").length, 0);
  assert.match(e.cb('advisor', 'status', '--workspace', 'acme'), /1 proposal waits: .*agy's survey covers its input box/);
  assert.doesNotMatch(e.cb('agents'), /bwrap|xdg-dbus-proxy/, "the lane's own processes are not its background work");
  assert.doesNotMatch(e.cb('attention'), /advisor's memory/);
  advance(e, 2 * 3_600_000 + 60_000);
  assert.match(e.cb('attention'), /\[advisor-waiting\] Advisor for acme[^\n]*\n {3}1 proposal for the advisor's memory waits, the oldest for 2h.*agy's survey covers its input box/);
  // One that a key ends, as agy's does: the next press is due by now.
  writeFileSync(join(prof, 'memory-maker.survey'), '');
  await e.tickUntil('the memory update', () => rows(e, 'SELECT 1 FROM advisor_memory_log').length === 1);
  assert.equal(agentDid(prof, 'survey-skipped', { role: 'memory-maker' }), 1);
  assert.doesNotMatch(e.cb('attention'), /advisor's memory/);
});
